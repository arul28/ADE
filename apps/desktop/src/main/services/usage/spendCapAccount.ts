/**
 * This machine's half of the spend cap's counted dollars (ADE-233).
 *
 * - **Report.** Each finished pay-per-use chat turn of a GitHub project
 *   (`turnSpendUsd`) goes to the account server (`POST /account/spend`). A
 *   correction (a ledger amendment that changes the cost) goes again under
 *   the same turn key, and the server replaces the figure. Turns not yet
 *   accepted are kept in `<adeHome>/usage/spend-cap-turns.json`, so a restart
 *   or a server outage loses none. A failure retries with a growing wait
 *   (30 s to 15 min); nothing runs while nothing is waiting.
 * - **Totals.** A check reads the server's sums for the project and the
 *   account, at most once a minute per project and day, and adds this
 *   machine's own turns the answer could not include yet (not accepted, or
 *   accepted after the read began). With no answer (offline, signed in
 *   elsewhere, an older server), the last answer plus own turns stands; with
 *   none at all, own turns alone. The server never blocks work: a failed read
 *   is never "over the cap".
 * - **Account.** Rows belong to the signed-in account. Another account (or
 *   signing out) drops them: they are never sent under another person.
 *
 * One instance per DAEX home, installed by the brain (`installSpendCapAccount`).
 * The chat service hands it turns through `noteSpendCapTurn`.
 */

import fs from "node:fs";
import path from "node:path";
import type {
  AccountSpendReport,
  AccountSpendReportResult,
  AccountSpendSums,
  AccountSpendTotals,
} from "../../../../../account-directory/src/cloud/contract";
import { ACCOUNT_SPEND_MAX_AGE_MS, ACCOUNT_SPEND_MAX_TURNS_PER_REPORT } from "../../../../../account-directory/src/cloud/contract";
import { roundUsd, turnSpendUsd } from "../../../shared/spendCap";
import type { AdeTurnUsageAmendment, AdeTurnUsageRecord } from "../../../shared/types/turnUsage";

type Logger = {
  info: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

export type SpendCapAccountApi = {
  reportSpendTurns(report: AccountSpendReport): Promise<AccountSpendReportResult | null>;
  spendTotals(args: { repoKey?: string | null; dayStart: number; weekStart: number }): Promise<AccountSpendTotals | null>;
};

export type SpendCapAccountDeps = {
  adeHome: string;
  /** The account server as the signed-in account; null signed out. */
  api: () => Promise<SpendCapAccountApi | null>;
  /** The signed-in account's user id; null signed out. */
  accountUserId: () => string | null;
  machineKey: () => string | null;
  /** The project's repository address for a turn's project root, or null (no GitHub origin). */
  repoKeyFor: (projectRoot: string) => string | null;
  logger?: Logger | null;
  now?: () => number;
};

export type SpendSumsView = { usd: number; estimated: boolean; byProvider: Record<string, { usd: number; estimated: boolean }> };

export type SpendTotalsView = {
  project: { day: SpendSumsView; week: SpendSumsView } | null;
  allProjects: { day: SpendSumsView; week: SpendSumsView };
  /** `server`: an answer from the last minute; `stale`: an older answer plus own turns; `own`: own turns only. */
  source: "server" | "stale" | "own";
  /** When the server's part was read; null with no answer. */
  asOf: number | null;
  /** Computers in the server's week answer for the project (or the account). */
  machines: number;
};

export type SpendCapAccount = {
  /** A finished turn from the ledger (or one a correction changed). Never throws. */
  noteTurn(record: AdeTurnUsageRecord): void;
  /**
   * The counted dollars since `dayStart` and `weekStart`. Reads the server
   * when its answer is older than `maxAgeMs`, waiting at most `waitMs`; never
   * throws.
   */
  totals(args: { repoKey: string | null; dayStart: number; weekStart: number; maxAgeMs?: number; waitMs?: number }): Promise<SpendTotalsView>;
  /** Sends what is waiting now. */
  flush(): Promise<void>;
  dispose(): void;
};

type KeptTurn = {
  repoKey: string;
  provider: string;
  usd: number;
  estimated: boolean;
  finishedAt: number;
  /** When the server last accepted this turn, and the figure it accepted. */
  ackedAt: number | null;
  ackedUsd: number | null;
};

type KeptTotals = { answer: AccountSpendTotals; readStartedAt: number };

type StateFile = {
  v: 1;
  account: string | null;
  turns: Record<string, KeptTurn>;
  totals: Record<string, KeptTotals>;
};

const STATE_FILE = "spend-cap-turns.json";
const MAX_KEPT_TURNS = 5_000;
const MAX_KEPT_TOTALS = 40;
const DEFAULT_MAX_AGE_MS = 60_000;
const DEFAULT_WAIT_MS = 1_500;
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;
/** A day full on the server: try again in an hour. */
const DAILY_LIMIT_RETRY_MS = 60 * 60_000;

let installed: SpendCapAccount | null = null;

/** The brain's one instance; turns go nowhere until it is installed. */
export function installSpendCapAccount(account: SpendCapAccount | null): void {
  installed?.dispose();
  installed = account;
}

export function installedSpendCapAccount(): SpendCapAccount | null {
  return installed;
}

/** A finished chat turn (or a corrected one). A no-op with nothing installed. */
export function noteSpendCapTurn(record: AdeTurnUsageRecord): void {
  installed?.noteTurn(record);
}

/** A ledger amendment for `record`: the corrected turn goes again when its cost changed. */
export function noteSpendCapAmendment(record: AdeTurnUsageRecord, patch: AdeTurnUsageAmendment["patch"]): void {
  if (!installed) return;
  if (patch.costUsd === undefined && patch.costSource === undefined && patch.apiEquivalentUsd === undefined && patch.account === undefined) return;
  installed.noteTurn({ ...record, ...patch });
}

function emptySums(): SpendSumsView {
  return { usd: 0, estimated: false, byProvider: {} };
}

function cloneSums(sums: AccountSpendSums | SpendSumsView | null | undefined): SpendSumsView {
  if (!sums) return emptySums();
  return {
    usd: sums.usd,
    estimated: sums.estimated,
    byProvider: Object.fromEntries(Object.entries(sums.byProvider).map(([provider, entry]) => [provider, { ...entry }])),
  };
}

function addTo(sums: SpendSumsView, provider: string, usd: number, estimated: boolean): void {
  if (usd === 0) return;
  sums.usd = roundUsd(sums.usd + usd);
  sums.estimated ||= estimated;
  const held = sums.byProvider[provider] ?? { usd: 0, estimated: false };
  held.usd = roundUsd(held.usd + usd);
  held.estimated ||= estimated;
  sums.byProvider[provider] = held;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readState(file: string): StateFile {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (isRecord(parsed) && parsed.v === 1 && isRecord(parsed.turns) && isRecord(parsed.totals)) {
      return {
        v: 1,
        account: typeof parsed.account === "string" ? parsed.account : null,
        turns: parsed.turns as Record<string, KeptTurn>,
        totals: parsed.totals as Record<string, KeptTotals>,
      };
    }
  } catch {
    // No file yet, or one this version can't read: start empty.
  }
  return { v: 1, account: null, turns: {}, totals: {} };
}

export function createSpendCapAccount(deps: SpendCapAccountDeps): SpendCapAccount {
  const now = deps.now ?? Date.now;
  const file = path.join(deps.adeHome, "usage", STATE_FILE);
  let state = readState(file);
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelay = RETRY_MIN_MS;
  let sending: Promise<void> | null = null;
  let disposed = false;
  const reads = new Map<string, Promise<void>>();

  const save = (): void => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), "utf8");
      fs.renameSync(tmp, file);
    } catch (error) {
      deps.logger?.warn("spend_cap.state_write_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  /**
   * The rows belong to the account that was signed in when they were kept.
   * Signed out, they wait (a sign-in as the same person sends them); another
   * account drops them, so they are never sent under another person. True
   * when an account is signed in and the rows are its own.
   */
  const ownedByCurrentAccount = (): boolean => {
    const account = deps.accountUserId();
    if (!account) return false;
    if (state.account === account) return true;
    if (state.account !== null) {
      state = { v: 1, account, turns: {}, totals: {} };
      save();
    } else {
      state.account = account;
    }
    return true;
  };

  const prune = (): void => {
    const oldest = now() - ACCOUNT_SPEND_MAX_AGE_MS;
    const entries = Object.entries(state.turns).filter(([, turn]) => turn.finishedAt >= oldest);
    entries.sort((a, b) => b[1].finishedAt - a[1].finishedAt);
    state.turns = Object.fromEntries(entries.slice(0, MAX_KEPT_TURNS));
    const totals = Object.entries(state.totals).sort((a, b) => b[1].readStartedAt - a[1].readStartedAt);
    state.totals = Object.fromEntries(totals.slice(0, MAX_KEPT_TOTALS));
  };

  const waiting = (): Array<[string, KeptTurn]> =>
    Object.entries(state.turns).filter(([, turn]) => turn.ackedAt == null || turn.ackedUsd !== turn.usd);

  const scheduleRetry = (delayMs: number): void => {
    if (disposed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void flush();
    }, delayMs);
    retryTimer.unref?.();
  };

  const sendOnce = async (): Promise<void> => {
    if (!ownedByCurrentAccount()) return;
    const pending = waiting();
    if (!pending.length) return;
    const api = await deps.api().catch(() => null);
    if (!api) return;
    let backoff: number | null = null;
    for (let start = 0; start < pending.length; start += ACCOUNT_SPEND_MAX_TURNS_PER_REPORT) {
      const batch = pending.slice(start, start + ACCOUNT_SPEND_MAX_TURNS_PER_REPORT);
      const account = state.account;
      let answer: AccountSpendReportResult | null;
      try {
        answer = await api.reportSpendTurns({
          machineKey: deps.machineKey(),
          turns: batch.map(([turnKey, turn]) => ({
            turnKey,
            repoKey: turn.repoKey,
            provider: turn.provider,
            costUsd: turn.usd,
            estimated: turn.estimated,
            finishedAt: turn.finishedAt,
          })),
        });
      } catch (error) {
        deps.logger?.info("spend_cap.report_failed", { error: error instanceof Error ? error.message : String(error), waiting: pending.length });
        backoff = retryDelay;
        retryDelay = Math.min(RETRY_MAX_MS, retryDelay * 2);
        break;
      }
      // An older server with no route: keep the turns, try again later.
      if (!answer) {
        backoff = RETRY_MAX_MS;
        break;
      }
      // The account changed while the call ran: these answers are not ours to keep.
      if (deps.accountUserId() !== account) return;
      const ackedAt = now();
      for (const result of answer.results ?? []) {
        const turn = state.turns[result.turnKey];
        if (!turn) continue;
        if (result.ok) {
          const sent = batch.find(([key]) => key === result.turnKey)?.[1];
          turn.ackedAt = ackedAt;
          turn.ackedUsd = sent?.usd ?? turn.usd;
        } else if (result.code === "daily_limit") {
          backoff = Math.max(backoff ?? 0, DAILY_LIMIT_RETRY_MS);
        } else {
          // Too old or unreadable: the server will never take it. Counted here no more.
          delete state.turns[result.turnKey];
        }
      }
      retryDelay = RETRY_MIN_MS;
    }
    prune();
    save();
    if (backoff != null) scheduleRetry(backoff);
  };

  const flush = (): Promise<void> => {
    if (sending) return sending;
    sending = sendOnce()
      .catch((error: unknown) => {
        deps.logger?.warn("spend_cap.report_crashed", { error: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => {
        sending = null;
      });
    return sending;
  };

  const totalsKey = (repoKey: string | null, dayStart: number, weekStart: number) => `${repoKey ?? ""}|${dayStart}|${weekStart}`;

  const readTotals = (repoKey: string | null, dayStart: number, weekStart: number): Promise<void> => {
    const key = totalsKey(repoKey, dayStart, weekStart);
    const held = reads.get(key);
    if (held) return held;
    const run = (async () => {
      if (!ownedByCurrentAccount()) return;
      const account = state.account;
      const api = await deps.api().catch(() => null);
      if (!api) return;
      const readStartedAt = now();
      const answer = await api.spendTotals({ repoKey, dayStart, weekStart }).catch((error: unknown) => {
        deps.logger?.info("spend_cap.totals_failed", { error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      if (!answer || deps.accountUserId() !== account) return;
      state.totals[key] = { answer, readStartedAt };
      prune();
      save();
    })().finally(() => reads.delete(key));
    reads.set(key, run);
    return run;
  };

  const view = (repoKey: string | null, dayStart: number, weekStart: number, maxAgeMs: number): SpendTotalsView => {
    // Signed out there is no account total: own turns of no account count nothing here.
    const owned = ownedByCurrentAccount();
    const kept = owned ? state.totals[totalsKey(repoKey, dayStart, weekStart)] ?? null : null;
    const answer = kept?.answer ?? null;
    const project = repoKey ? { day: cloneSums(answer?.project?.day), week: cloneSums(answer?.project?.week) } : null;
    const allProjects = { day: cloneSums(answer?.allProjects.day), week: cloneSums(answer?.allProjects.week) };
    for (const turn of owned ? Object.values(state.turns) : []) {
      if (turn.finishedAt < weekStart) continue;
      // What the server's answer could not include: a turn it had not accepted
      // when the read began, or the part a later correction added.
      const included = kept && turn.ackedAt != null && turn.ackedAt < kept.readStartedAt ? (turn.ackedUsd ?? 0) : 0;
      const extra = roundUsd(turn.usd - included);
      if (extra === 0) continue;
      const inDay = turn.finishedAt >= dayStart;
      addTo(allProjects.week, turn.provider, extra, turn.estimated);
      if (inDay) addTo(allProjects.day, turn.provider, extra, turn.estimated);
      if (project && turn.repoKey === repoKey) {
        addTo(project.week, turn.provider, extra, turn.estimated);
        if (inDay) addTo(project.day, turn.provider, extra, turn.estimated);
      }
    }
    return {
      project,
      allProjects,
      source: !kept ? "own" : now() - kept.readStartedAt <= maxAgeMs ? "server" : "stale",
      asOf: kept?.answer.asOf ?? null,
      machines: (repoKey ? answer?.project?.week.machines : answer?.allProjects.week.machines) ?? 0,
    };
  };

  return {
    noteTurn(record) {
      try {
        if (disposed || !record.projectRoot) return;
        const spend = turnSpendUsd(record);
        if (!spend) return;
        const repoKey = deps.repoKeyFor(record.projectRoot);
        if (!repoKey) return;
        if (!ownedByCurrentAccount()) return;
        const finishedAt = Date.parse(record.at);
        if (!Number.isFinite(finishedAt) || finishedAt < now() - ACCOUNT_SPEND_MAX_AGE_MS) return;
        const held = state.turns[record.key];
        state.turns[record.key] = {
          repoKey,
          provider: record.provider,
          usd: spend.usd,
          estimated: spend.estimated,
          // A correction keeps the turn's first finish time, as the server does.
          finishedAt: held?.finishedAt ?? finishedAt,
          ackedAt: held?.ackedAt ?? null,
          ackedUsd: held?.ackedUsd ?? null,
        };
        prune();
        save();
        void flush();
      } catch (error) {
        deps.logger?.warn("spend_cap.note_failed", { error: error instanceof Error ? error.message : String(error) });
      }
    },

    async totals(args) {
      const maxAgeMs = args.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
      const kept = state.totals[totalsKey(args.repoKey, args.dayStart, args.weekStart)];
      if (!kept || now() - kept.readStartedAt > maxAgeMs) {
        const read = readTotals(args.repoKey, args.dayStart, args.weekStart);
        const waitMs = args.waitMs ?? DEFAULT_WAIT_MS;
        if (waitMs > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([read, new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); })]);
          if (timer) clearTimeout(timer);
        }
      }
      return view(args.repoKey, args.dayStart, args.weekStart, maxAgeMs);
    },

    flush,

    dispose() {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    },
  };
}
