import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentChatSessionSummary,
  GitCommitSummary,
  GitHubPrListItem,
  GitUpstreamSyncStatus,
  LaneSummary,
  OpenProjectBinding,
  OperationRecord,
  PrCheck,
  PrFile,
  PrReview,
  PrStatus,
  PrSummary,
  TerminalSessionSummary,
} from "../../../../shared/types";
import { getGitHubSnapshotCoalesced } from "../../../lib/prReadCache";
import { listSessionsCached } from "../../../lib/sessionListCache";
import { selectActiveProjectRoot, useAppStore } from "../../../state/appStore";
import { useActiveRepositoryReader } from "../../../state/repositoryScope";
import { cacheScopePin } from "../../../lib/tabBindingKey";
import { buildLanePrsByLaneId } from "../../terminals/useLanePrs";
import { readLaneSyncStatusShared } from "../laneGitListCache";
import { setBounded } from "../../../../shared/boundedMap";
import { useGatedReadEffect } from "../../app/pageReadGate";
import {
  deleteAccountOwnedKeys,
  isReadStillOwned,
  registerAccountOwnedCache,
  useAccountOwnedReadEpoch,
} from "../../../state/accountOwnedCaches";
import { accountReadStamp, type AccountReadStamp } from "../../../state/accountScopedStorage";
import {
  EMPTY_LANE_GITHUB_PR_ROWS,
  EMPTY_LANE_PR_ROWS,
  laneGithubPrRowsByPin,
  lanePrRowsByPin,
  revalidateLanePrRows,
  pinReadTicket,
  usePinKeyedCachedState,
} from "../lanePinKeyedState";
import {
  normalizeProvider,
  parseCoAuthorProvider,
  providerFromCoAuthors,
  selectLaneCommits,
  type LaneHistoryPr,
  type LaneHistorySession,
} from "./laneHistoryModel";

/* ───────────────────────── PRs ───────────────────────── */

function prKey(pr: { repoOwner: string; repoName: string; githubPrNumber: number }): string {
  return `${pr.repoOwner.toLowerCase()}/${pr.repoName.toLowerCase()}#${pr.githubPrNumber}`;
}

function toHistoryPr(pr: PrSummary, github: GitHubPrListItem | undefined): LaneHistoryPr {
  return {
    key: prKey(pr),
    linkedPrId: pr.unmapped ? null : pr.id,
    number: pr.githubPrNumber,
    repoOwner: pr.repoOwner,
    repoName: pr.repoName,
    title: pr.title,
    state: pr.state,
    createdAt: github?.createdAt ?? pr.createdAt,
    updatedAt: pr.updatedAt,
    mergedAt: pr.mergedAt ?? github?.mergedAt ?? null,
    mergedBy: pr.mergedBy ?? github?.mergedBy ?? null,
    author: github?.author ?? null,
    // GitHub-only rows carry no check or review data; say so instead of "none".
    checksStatus: pr.unmapped ? null : pr.checksStatus,
    reviewStatus: pr.unmapped ? null : pr.reviewStatus,
    mergeConflicts: pr.mergeConflicts ?? null,
    additions: github?.additions ?? (pr.unmapped ? null : pr.additions),
    deletions: github?.deletions ?? (pr.unmapped ? null : pr.deletions),
  };
}

function githubOnlyHistoryPr(item: GitHubPrListItem): LaneHistoryPr {
  return {
    key: prKey(item),
    linkedPrId: item.linkedPrId,
    number: item.githubPrNumber,
    repoOwner: item.repoOwner,
    repoName: item.repoName,
    title: item.title,
    state: item.isDraft ? "draft" : item.state,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    mergedAt: item.mergedAt ?? null,
    mergedBy: item.mergedBy ?? null,
    author: item.author,
    checksStatus: null,
    reviewStatus: null,
    mergeConflicts: null,
    additions: item.additions ?? null,
    deletions: item.deletions ?? null,
  };
}

const NO_GITHUB_PRS: GitHubPrListItem[] = [];

/**
 * The lane's PRs from the same coalesced reads the lane badges use.
 * `current` is what the lane shows today (current branch); `all` adds the
 * lane's earlier PRs for the PR card and the activity feed.
 *
 * `foreignPrs` is set for a lane on another machine: that machine's own mapped
 * PR rows (from the cross-machine union). The tab machine's PR list and GitHub
 * snapshot are not read then — their lane links name the tab machine's lanes,
 * and a lane id can exist on both machines.
 *
 * `pin` is the tab copy's address for a lane of the tab's own copy. Null (the
 * copy is offline): no read.
 */
export function useLaneOverviewPrs(
  lane: LaneSummary | null,
  foreignPrs: PrSummary[] | null = null,
  pin: OpenProjectBinding | null = null,
  /** False while the page is parked: no read and no subscription. */
  active = true,
): { current: LaneHistoryPr[]; all: LaneHistoryPr[] } {
  const projectRoot = useAppStore(selectActiveProjectRoot);
  // The snapshot read names the lane's copy; the key keeps the old cache scope.
  const projectBindingKey = useAppStore((state) => state.projectBinding?.key ?? null);
  const pinKey = pin?.key ?? null;
  // The same two lists the lane badges read, kept per copy: a lane opened
  // again shows its PR card at once, and the reads below replace it.
  const [boundPrs, setPrs] = usePinKeyedCachedState(lanePrRowsByPin, pinKey, EMPTY_LANE_PR_ROWS);
  const [boundGithubPrs, setGithubPrs] = usePinKeyedCachedState(laneGithubPrRowsByPin, pinKey, EMPTY_LANE_GITHUB_PR_ROWS);
  const isForeign = foreignPrs != null;
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const prs = foreignPrs ?? boundPrs;
  const githubPrs = isForeign ? NO_GITHUB_PRS : boundGithubPrs;
  // Moves when this copy's data was dropped on an account change: the reads run again.
  const accountDropEpoch = useAccountOwnedReadEpoch(pinKey);

  // The reads: on open, then again only when the page's read gate says so (a
  // show after more than the fresh window), not on every show.
  useGatedReadEffect(() => {
    const tabPin = pinRef.current;
    if (isForeign || !tabPin || !window.ade?.prs) return;
    let cancelled = false;
    const readFor = pinReadTicket(tabPin.key);
    void revalidateLanePrRows({ projectRoot, pin: tabPin, bindingKey: projectBindingKey })
      .then((list) => {
        if (!cancelled) setPrs(list, readFor);
      })
      .catch(() => {});
    void getGitHubSnapshotCoalesced({}, { projectRoot, bindingKey: projectBindingKey, pin: tabPin })
      .then((snapshot) => {
        if (!cancelled) setGithubPrs(snapshot?.repoPullRequests ?? [], readFor);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // `pinKey` carries the pin's identity; an account change reads again.
  }, [isForeign, projectRoot, projectBindingKey, pinKey, accountDropEpoch], active, !isForeign && pinKey != null);

  // The PR feed: while the page is shown only (no listener while parked).
  useEffect(() => {
    const tabPin = pinRef.current;
    if (!active || isForeign || !tabPin || !window.ade?.prs) return;
    let cancelled = false;
    const unsubscribe = window.ade.prs.onEvent((event) => {
      if (event.type !== "prs-updated") return;
      const readFor = pinReadTicket(tabPin.key);
      setPrs(event.prs, readFor);
      void getGitHubSnapshotCoalesced({}, { projectRoot, bindingKey: projectBindingKey, pin: tabPin })
        .then((snapshot) => {
          if (!cancelled) setGithubPrs(snapshot?.repoPullRequests ?? [], readFor);
        })
        .catch(() => {});
    }, tabPin);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
    // `pinKey` carries the pin's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, isForeign, projectRoot, projectBindingKey, pinKey]);

  return useMemo(() => {
    if (!lane) return { current: [], all: [] };
    const githubByKey = new Map(githubPrs.map((item) => [prKey(item), item] as const));
    const current = (buildLanePrsByLaneId({ lanes: [lane], prs, githubPrs }).get(lane.id) ?? [])
      .map((pr) => toHistoryPr(pr, githubByKey.get(prKey(pr))));
    const byKey = new Map(current.map((pr) => [pr.key, pr] as const));
    for (const pr of prs) {
      if (pr.laneId !== lane.id || pr.detached) continue;
      const key = prKey(pr);
      if (!byKey.has(key)) byKey.set(key, toHistoryPr(pr, githubByKey.get(key)));
    }
    for (const item of githubPrs) {
      if (item.linkedLaneId !== lane.id) continue;
      const key = prKey(item);
      if (!byKey.has(key)) byKey.set(key, githubOnlyHistoryPr(item));
    }
    return { current, all: [...byKey.values()] };
  }, [githubPrs, lane, prs]);
}

/* ───────────────────────── Last-known detail ───────────────────────── */

/**
 * The last commits, sessions, upstream state and operations each lane showed,
 * kept across lane switches and page remounts so the overview paints them at
 * once and the reads below replace them (the `prDetailCache` pattern).
 *
 * Keyed by `${pin.key}::${laneId}` (a lane id is unique only together with its
 * machine), and each entry records what it was read for (`token`: the branch
 * key, the refresh key or the status key), so a branch change never paints the
 * old branch's rows. Memory only, a few dozen lanes.
 */
type DetailEntry<T> = { token: string; value: T };
const MAX_DETAIL_ENTRIES = 24;

function createDetailCache<T>() {
  const entries = new Map<string, DetailEntry<T>>();
  return {
    read(key: string | null, token: string): T | undefined {
      if (!key) return undefined;
      const entry = entries.get(key);
      return entry && entry.token === token ? entry.value : undefined;
    },
    /** `readFor`: the account stamp taken when the read started. */
    write(key: string, token: string, value: T, readFor: AccountReadStamp): void {
      if (!isReadStillOwned(key, readFor)) return;
      setBounded(entries, key, { token, value }, MAX_DETAIL_ENTRIES);
    },
    /** Another machine's entries (a sign-out or another account). */
    dropAccountOwned(): void {
      deleteAccountOwnedKeys(entries);
    },
  };
}

function laneDetailKey(pin: OpenProjectBinding | null, laneId: string | null): string | null {
  return pin && laneId ? `${pin.key}::${laneId}` : null;
}

const commitsCache = createDetailCache<GitCommitSummary[]>();
const sessionsCache = createDetailCache<{ chats: AgentChatSessionSummary[]; terminals: TerminalSessionSummary[] }>();
const upstreamCache = createDetailCache<GitUpstreamSyncStatus | null>();
const operationsCache = createDetailCache<OperationRecord[]>();

// A sign-out or another account: what was read through another machine's
// copy goes. The PR detail and the trailer providers are keyed by PR and by
// commit, not always by copy, so they go whole.
registerAccountOwnedCache("lanes: overview detail (commits, sessions, upstream, operations, PR detail, trailers)", () => {
  commitsCache.dropAccountOwned();
  sessionsCache.dropAccountOwned();
  upstreamCache.dropAccountOwned();
  operationsCache.dropAccountOwned();
  prDetailCache.clear();
  trailerProviderCache.clear();
});

/* ───────────────────────── Commits ───────────────────────── */

export const PRIMARY_COMMIT_PAGE = 100;
export const MAX_LANE_COMMITS = 300;
/** How many of the newest commits get their message read for trailers. */
const TRAILER_LOOKUPS = 20;

/**
 * Commits are immutable, so a sha's trailer provider never changes. Kept for
 * the whole renderer session so switching lanes back and forth reads nothing.
 */
const trailerProviderCache = new Map<string, string | null>();

export function clearTrailerProviderCacheForTest(): void {
  trailerProviderCache.clear();
}

/**
 * Loads the lane's recent commits once on mount and again only when the lane's
 * git status says the branch moved (ahead count, tip time, branch). No polling:
 * the lane status in the store is already kept fresh by the page.
 */
export function useLaneCommits(
  lane: LaneSummary | null,
  primaryLimit: number,
  /** The lane's machine. Null: no machine online, so nothing is read. */
  pin: OpenProjectBinding | null,
  /** False while the page is parked: nothing is read. */
  active = true,
): { commits: GitCommitSummary[]; trailerProviderBySha: ReadonlyMap<string, string | null>; loaded: boolean } {
  const laneId = lane?.id ?? null;
  const isPrimary = lane?.laneType === "primary";
  const ahead = Math.max(0, lane?.status?.ahead ?? 0);
  const limit = isPrimary
    ? Math.min(MAX_LANE_COMMITS, Math.max(PRIMARY_COMMIT_PAGE, primaryLimit))
    : Math.min(MAX_LANE_COMMITS, ahead);
  const branchKey = [
    pin?.key ?? "",
    laneId,
    lane?.branchRef ?? "",
    lane?.status?.headBranchRef ?? "",
    lane?.status?.lastCommitAt ?? lane?.lastCommitAt ?? "",
    ahead,
    limit,
  ].join("|");
  const detailKey = laneDetailKey(pin, laneId);
  // An account change dropped this copy's answers: the reads below run again.
  const readEpoch = useAccountOwnedReadEpoch(pin?.key);
  const keptCommits = commitsCache.read(detailKey, branchKey);
  const [commits, setCommits] = useState<GitCommitSummary[]>(() => keptCommits ?? []);
  const [loaded, setLoaded] = useState(keptCommits != null);
  const [trailerVersion, setTrailerVersion] = useState(0);

  // Declared first so a lane switch replaces the old rows before the new read:
  // with the new lane's last-known rows when it has some (same branch), else
  // with nothing. The old lane's rows are never shown for the next one.
  const pinKey = pin?.key ?? null;
  useEffect(() => {
    const kept = commitsCache.read(detailKey, branchKey);
    setLoaded(kept != null);
    setCommits(kept ?? []);
    // `detailKey` follows `laneId` and `pinKey`; `branchKey` is read at the switch only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laneId, pinKey]);

  useGatedReadEffect(() => {
    if (!laneId || !pin) return;
    if (limit <= 0) {
      setCommits([]);
      setLoaded(true);
      return;
    }
    let cancelled = false;
    const account = accountReadStamp();
    // The rows carry each commit's Co-authored-by trailers from the same
    // `git log`, so the trailer pass below reads no message for a commit whose
    // trailers name an agent.
    void window.ade.git.listRecentCommits({ laneId, limit, includeCoAuthors: true }, pin)
      .then((rows) => {
        if (cancelled || !isReadStillOwned(pin.key, account)) return;
        for (const row of rows) {
          // Only a hit is final. git reads trailers from the message's last
          // block only, so a commit without one still gets the full-message
          // read below, as before.
          const provider = row.coAuthors ? providerFromCoAuthors(row.coAuthors) : null;
          if (provider && !trailerProviderCache.has(row.sha)) trailerProviderCache.set(row.sha, provider);
        }
        const key = laneDetailKey(pin, laneId);
        if (key) commitsCache.write(key, branchKey, rows, account);
        setCommits(rows);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        // A failed read shows this branch's last-known rows, or none.
        setCommits(commitsCache.read(laneDetailKey(pin, laneId), branchKey) ?? []);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
    // branchKey carries every lane field this read depends on.
  }, [branchKey, readEpoch], active, Boolean(laneId && pin));

  // Commits whose trailers named no agent (or a host that predates trailers in
  // the commit list): read the full message of only the newest few, one at a
  // time. Older commits fall back to other signals.
  useGatedReadEffect((read) => {
    if (!laneId || !lane || !pin) return;
    const pending = selectLaneCommits(commits, lane)
      .slice(0, TRAILER_LOOKUPS)
      .filter((commit) => !trailerProviderCache.has(commit.sha));
    if (pending.length === 0) return;
    let cancelled = false;
    const account = accountReadStamp();
    void (async () => {
      for (const commit of pending) {
        // Parked part way: stop; the next show reads only the commits still unknown.
        if (cancelled || !isReadStillOwned(pin.key, account) || !read.stillShown()) return;
        const message = await window.ade.git.getCommitMessage({ laneId, commitSha: commit.sha }, pin)
          .catch(() => null);
        if (message == null || !isReadStillOwned(pin.key, account)) continue;
        trailerProviderCache.set(commit.sha, parseCoAuthorProvider(message));
      }
      if (!cancelled) setTrailerVersion((value) => value + 1);
    })();
    return () => {
      cancelled = true;
    };
    // `lane` is read only for its type and ahead count, both part of `commits`' key.
  }, [commits, laneId, pinKey, readEpoch], active, Boolean(laneId && lane && pin));

  const trailerProviderBySha = useMemo(() => {
    void trailerVersion;
    const map = new Map<string, string | null>();
    for (const commit of commits) {
      if (trailerProviderCache.has(commit.sha)) map.set(commit.sha, trailerProviderCache.get(commit.sha) ?? null);
    }
    return map;
  }, [commits, trailerVersion]);

  return { commits, trailerProviderBySha, loaded };
}

/* ───────────────────────── Sessions ───────────────────────── */

const SESSION_HISTORY_LIMIT = 200;

/** CLI titles often start with the tool's spinner glyph ("◐ Fix lanes"); drop it. */
function cleanTerminalTitle(title: string | null | undefined): string {
  return String(title ?? "").replace(/^[^\p{L}\p{N}"'#([]+/u, "").trim();
}

/** The lane's sessions reduced to what the activity feed needs. */
export function laneHistorySessionsFrom(
  laneId: string,
  chats: AgentChatSessionSummary[],
  terminals: TerminalSessionSummary[],
): LaneHistorySession[] {
  const out: LaneHistorySession[] = [];
  const seen = new Set<string>();
  for (const chat of chats) {
    if (chat.laneId !== laneId || seen.has(chat.sessionId)) continue;
    seen.add(chat.sessionId);
    out.push({
      sessionId: chat.sessionId,
      kind: "chat",
      provider: normalizeProvider(chat.provider),
      title: chat.title?.trim() || chat.goal?.trim() || null,
      startedAt: chat.startedAt,
      endedAt: chat.endedAt ?? null,
      lastActivityAt: chat.lastActivityAt ?? null,
    });
  }
  for (const session of terminals) {
    if (session.laneId !== laneId || seen.has(session.id)) continue;
    // Plain shells are not agents, and a chat's own terminals belong to the chat.
    if (!session.toolType || session.toolType === "shell" || session.chatSessionId) continue;
    seen.add(session.id);
    const chatTool = session.toolType.endsWith("-chat");
    out.push({
      sessionId: session.id,
      kind: chatTool ? "chat" : "cli",
      provider: normalizeProvider(session.toolType),
      title: cleanTerminalTitle(session.title) || session.goal?.trim() || null,
      startedAt: session.startedAt,
      endedAt: session.endedAt ?? null,
      lastActivityAt: session.endedAt ?? null,
    });
  }
  return out;
}

/**
 * The lane's chats and agent CLI sessions, as the chat summaries and the
 * terminal rows the Work tab reads its status from. Re-read when `refreshKey`
 * changes; the caller builds it from the lane's live agent roster, which
 * already listens to chat and session events, so this adds no listener.
 */
export function useLaneSessions(
  laneId: string | null,
  refreshKey: string,
  /** The lane's machine. Null: no machine online, so nothing is read. */
  pin: OpenProjectBinding | null,
  /** False while the page is parked: nothing is read. */
  active = true,
): { chats: AgentChatSessionSummary[]; terminals: TerminalSessionSummary[]; loaded: boolean } {
  const [state, setState] = useState<{
    laneId: string | null;
    pinKey: string | null;
    chats: AgentChatSessionSummary[];
    terminals: TerminalSessionSummary[];
  }>({ laneId: null, pinKey: null, chats: [], terminals: [] });
  const requestRef = useRef(0);
  const pinKey = pin?.key ?? null;
  const detailKey = laneDetailKey(pin, laneId);
  const readEpoch = useAccountOwnedReadEpoch(pin?.key);

  useGatedReadEffect(() => {
    if (!laneId || !pin) return;
    const requestId = ++requestRef.current;
    const key = detailKey;
    const account = accountReadStamp();
    void Promise.all([
      window.ade.agentChat.list({ laneId, includeArchived: true }, pin).catch(() => []),
      // The session cache is keyed for the tab's machine only.
      (cacheScopePin(pin)
        ? window.ade.sessions.list({ laneId, limit: SESSION_HISTORY_LIMIT }, pin)
        : listSessionsCached({ laneId, limit: SESSION_HISTORY_LIMIT }, undefined, pin)
      ).catch(() => []),
    ]).then(([chats, terminals]) => {
      if (requestId !== requestRef.current) return;
      if (!isReadStillOwned(pin.key, account)) return;
      if (key) sessionsCache.write(key, "", { chats, terminals }, account);
      setState({ laneId, pinKey, chats, terminals });
    });
    // `pinKey` carries the pin's identity.
  }, [laneId, pinKey, refreshKey, readEpoch], active, Boolean(laneId && pin));

  // Rows of the lane shown before are never shown for the next one: until its
  // read lands, this lane's last-known rows, or none.
  if (state.laneId !== laneId || state.pinKey !== pinKey) {
    const kept = sessionsCache.read(detailKey, "");
    return kept ? { chats: kept.chats, terminals: kept.terminals, loaded: true } : { chats: [], terminals: [], loaded: false };
  }
  return { chats: state.chats, terminals: state.terminals, loaded: true };
}

/* ───────────────────────── Upstream ───────────────────────── */

/**
 * Reads the lane's upstream state once per lane, and again after its git
 * status moves, so the status line can say what is waiting to push and pull.
 * The Git pane keeps its own, richer reads; this is a single cheap one.
 */
export function useLaneUpstream(
  lane: LaneSummary | null,
  active: boolean,
  /** The lane's machine. Null: no machine online, so nothing is read. */
  pin: OpenProjectBinding | null,
): GitUpstreamSyncStatus | null {
  const [state, setState] = useState<{ laneKey: string | null; status: GitUpstreamSyncStatus | null }>({ laneKey: null, status: null });
  const laneId = lane?.id ?? null;
  // The same key as the other detail caches: null without a pin, so a lane
  // with no machine online keeps nothing.
  const laneKey = laneDetailKey(pin, laneId);
  const readEpoch = useAccountOwnedReadEpoch(pin?.key);
  const statusKey = lane
    ? `${lane.id}:${lane.branchRef}:${lane.status.ahead}:${lane.status.behind}:${lane.status.remoteBehind}:${lane.status.dirty}:${lane.status.lastCommitAt ?? ""}`
    : "";

  const branchToken = lane?.branchRef ?? "";

  useGatedReadEffect(() => {
    if (!laneId || !pin) return;
    let cancelled = false;
    const account = accountReadStamp();
    // Shared with the Git pane's read of the same lane at the same moment
    // (`readLaneSyncStatusShared`): opening a lane asked for it twice.
    readLaneSyncStatusShared(laneId, pin)
      .then((next) => {
        if (!isReadStillOwned(pin.key, account)) return;
        if (laneKey) upstreamCache.write(laneKey, branchToken, next, account);
        if (!cancelled) setState({ laneKey, status: next });
      })
      .catch(() => { if (!cancelled) setState({ laneKey, status: null }); });
    return () => { cancelled = true; };
    // `statusKey` re-reads after a commit, pull or push changed the lane;
    // `laneKey` carries the pin's identity.
  }, [laneKey, statusKey, readEpoch], active, Boolean(laneId && pin));

  // Until this lane's read lands: its last-known state on the same branch, or none.
  return state.laneKey === laneKey ? state.status : upstreamCache.read(laneKey, branchToken) ?? null;
}

/* ───────────────────────── PR detail ───────────────────────── */

export type LanePrDetail = {
  status: PrStatus | null;
  checks: PrCheck[];
  reviews: PrReview[];
  files: PrFile[];
};

type PrDetailCacheEntry = LanePrDetail & { token: string; at: number };

/** A PR's detail stays fresh this long when nothing about it changed. */
const PR_DETAIL_FRESH_MS = 60_000;
const MAX_PR_DETAIL_CACHE = 24;
const prDetailCache = new Map<string, PrDetailCacheEntry>();

export function clearLanePrDetailCacheForTest(): void {
  prDetailCache.clear();
}

function prDetailKey(pr: LaneHistoryPr, pin: OpenProjectBinding | null): string {
  // A linked PR id is a row in one machine's database, so it is only unique
  // together with that machine.
  const id = pr.linkedPrId ?? pr.key;
  return pin && pr.linkedPrId ? `${pin.key}::${id}` : id;
}

/** Changes whenever the PR list says something about this PR moved. */
function prDetailToken(pr: LaneHistoryPr): string {
  return [pr.updatedAt, pr.state, pr.checksStatus ?? "", pr.reviewStatus ?? "", String(pr.mergeConflicts)].join("|");
}

function rememberPrDetail(key: string, entry: PrDetailCacheEntry): void {
  prDetailCache.delete(key);
  prDetailCache.set(key, entry);
  while (prDetailCache.size > MAX_PR_DETAIL_CACHE) {
    const oldest = prDetailCache.keys().next().value;
    if (!oldest) break;
    prDetailCache.delete(oldest);
  }
}

async function readPrDetail(
  pr: LaneHistoryPr,
  previous: LanePrDetail | null,
  pin: OpenProjectBinding | null,
  readerPin: OpenProjectBinding | null,
): Promise<LanePrDetail> {
  const api = window.ade.prs;
  const coords = { repoOwner: pr.repoOwner, repoName: pr.repoName, githubPrNumber: pr.number };
  // A linked id names a row on the lane's machine, so it is read there. The
  // GitHub-coordinate reads are repo-wide and go to the repository's reader copy.
  const id = pr.linkedPrId;
  const readPin = id ? pin : readerPin;
  // No copy to read from: keep what is on screen.
  if (!readPin) {
    return {
      status: previous?.status ?? null,
      checks: previous?.checks ?? [],
      reviews: previous?.reviews ?? [],
      files: previous?.files ?? [],
    };
  }
  const [status, checks, reviews, files] = await Promise.allSettled([
    id ? api.getStatus(id, readPin) : api.getStatusByGithub(coords, readPin),
    id ? api.getChecks(id, readPin) : api.getChecksByGithub(coords, readPin),
    id ? api.getReviews(id, readPin) : api.getReviewsByGithub(coords, readPin),
    id ? api.getFiles(id, readPin) : api.getFilesByGithub(coords, readPin),
  ]);
  // A read that failed keeps what was already on screen.
  return {
    status: status.status === "fulfilled" ? status.value ?? null : previous?.status ?? null,
    checks: checks.status === "fulfilled" ? checks.value ?? [] : previous?.checks ?? [],
    reviews: reviews.status === "fulfilled" ? reviews.value ?? [] : previous?.reviews ?? [],
    files: files.status === "fulfilled" ? files.value ?? [] : previous?.files ?? [],
  };
}

/**
 * Status, checks, reviews and changed files of the lane's open PR. Read once
 * when the lane is shown, and again only when the PR list reports the PR
 * changed. No polling: the PR list is already kept fresh by the PR service.
 * Switching back to a lane within a minute reuses the last read.
 */
export function useLanePrDetail(
  pr: LaneHistoryPr | null,
  active: boolean,
  /** The lane's machine. Null: no machine online, so nothing is read. */
  pin: OpenProjectBinding | null,
): { detail: LanePrDetail | null; loaded: boolean } {
  const key = pr ? prDetailKey(pr, pin) : null;
  const token = pr ? prDetailToken(pr) : "";
  const [state, setState] = useState<{ key: string | null; detail: LanePrDetail | null; loaded: boolean }>(() => {
    const cached = key ? prDetailCache.get(key) ?? null : null;
    return { key, detail: cached, loaded: cached != null };
  });
  const prRef = useRef(pr);
  prRef.current = pr;
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const readerPin = useActiveRepositoryReader(active && pr != null && !pr.linkedPrId);
  const readerPinRef = useRef(readerPin);
  readerPinRef.current = readerPin;
  const readerPinKey = readerPin?.key ?? null;
  // The copy the detail is read through: the lane's machine for a linked PR,
  // the repository's reader copy for a GitHub-only one.
  const readPinKey = pr?.linkedPrId ? pin?.key ?? null : readerPinKey;
  const readEpoch = useAccountOwnedReadEpoch(readPinKey);

  useEffect(() => {
    if (!key || !active || !window.ade?.prs) return;
    const current = prRef.current;
    if (!current) return;
    const cached = prDetailCache.get(key) ?? null;
    if (cached) setState({ key, detail: cached, loaded: true });
    if (cached && cached.token === token && Date.now() - cached.at < PR_DETAIL_FRESH_MS) return;
    let cancelled = false;
    const account = accountReadStamp();
    // `key` already carries the pin, so the ref is current for this key.
    void readPrDetail(current, cached, pinRef.current, readerPinRef.current).then((detail) => {
      // Read through another machine's copy before an account change: not this
      // account's; the drop re-runs this read (`readEpoch`).
      if (!isReadStillOwned(readPinKey, account)) return;
      rememberPrDetail(key, { ...detail, token, at: Date.now() });
      if (!cancelled) setState({ key, detail, loaded: true });
    });
    return () => {
      cancelled = true;
    };
    // `readerPinKey` re-reads a GitHub-only PR once a reader copy is online.
  }, [active, key, token, readerPinKey, readEpoch]);

  if (state.key !== key) {
    const cached = key ? prDetailCache.get(key) ?? null : null;
    return { detail: cached, loaded: cached != null };
  }
  return { detail: state.detail, loaded: state.loaded };
}

/* ───────────────────────── Operations ───────────────────────── */

const OPERATION_LIMIT = 200;

/** Push, pull, rebase and similar records for the lane, re-read when the branch moves. */
export function useLaneOperations(
  laneId: string | null,
  refreshKey: string,
  /** The lane's machine. Null: the lane has no machine online, so nothing is read. */
  pin: OpenProjectBinding | null,
  /** False while the page is parked: nothing is read. */
  active = true,
): OperationRecord[] {
  const pinKey = pin?.key ?? null;
  const detailKey = laneDetailKey(pin, laneId);
  const readEpoch = useAccountOwnedReadEpoch(pin?.key);
  const [operations, setOperations] = useState<{ key: string | null; rows: OperationRecord[] }>(() => ({
    key: detailKey,
    rows: operationsCache.read(detailKey, "") ?? [],
  }));
  useGatedReadEffect(() => {
    if (!laneId || !pin || !window.ade?.history?.listOperations) {
      setOperations({ key: detailKey, rows: [] });
      return;
    }
    let cancelled = false;
    const key = detailKey;
    const account = accountReadStamp();
    void window.ade.history.listOperations({ laneId, limit: OPERATION_LIMIT }, pin)
      .then((rows) => {
        if (!isReadStillOwned(pin.key, account)) return;
        if (key) operationsCache.write(key, "", rows, account);
        if (!cancelled) setOperations({ key, rows });
      })
      .catch(() => {
        if (!cancelled) setOperations({ key, rows: [] });
      });
    return () => {
      cancelled = true;
    };
    // `pinKey` carries the pin's identity.
  }, [laneId, pinKey, refreshKey, readEpoch], active, Boolean(laneId && pin));
  // Until this lane's read lands: its last-known records, or none (never the
  // lane shown before).
  if (operations.key !== detailKey) return operationsCache.read(detailKey, "") ?? EMPTY_OPERATIONS;
  return operations.rows;
}

const EMPTY_OPERATIONS: OperationRecord[] = [];
