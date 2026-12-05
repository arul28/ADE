/**
 * The CTO's account copy (`shared/ctoAccountCopy.ts`): written by its home
 * machine after each turn, restored by a new home when the CTO moves there.
 *
 * Who is the CTO: the account's home record (`cto.homeMachine`) names one
 * machine. That machine writes the copy and runs CTO turns; any other machine
 * that still holds a CTO thread for the repository does neither (`homeGate`).
 * So an old home that wakes after a move stays quiet instead of running a
 * second CTO next to the new one.
 *
 * The copy holds what a fresh provider thread is rebuilt from anyway: the
 * identity, the two notes files, the open-work list, the routines and the
 * last turns. A new home restores those and starts its own thread, which
 * reads the carried turns once (`carriedTail`), the same way a model switch
 * rebuilds the thread on one machine.
 *
 * The archive travels beside the copy, in vault items of its own
 * (`ctoArchiveCopySync.ts`), written by the home after the copy and taken in
 * by a new home after the notes. A home never writes over another machine's
 * archive before it has taken that one in.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  CTO_ACCOUNT_COPY_MAX_CHARS,
  CTO_ACCOUNT_COPY_TAIL_MAX_CHARS,
  CTO_ACCOUNT_COPY_VAULT_KEY,
  CTO_ACCOUNT_COPY_VAULT_KIND,
  type CtoAccountCopy,
  type CtoAccountCopyRoutine,
  type CtoAccountCopySourceChat,
  type CtoAccountCopyUndone,
  type CtoAccountCopyStory,
  type CtoAccountCopyStatus,
  type CtoAdoptAccountCopyResult,
  type CtoAdoptFromHomeHint,
} from "../../../shared/ctoAccountCopy";
import { CTO_HOME_SETTING_KEY, isCtoHomeMachineRecord, type CtoHomeMachineRecord } from "../../../shared/ctoHomeMachine";
import { CTO_USER_NOTES_MAX_BYTES, type CtoIdentity } from "../../../shared/types/cto";
import { parseFallbackChainInput, type AgentChatFallbackChainInput } from "../../../shared/chatFallbackChain";
import { ctoLegacyFallbackChainInput } from "./ctoStateService";
import { ACCOUNT_VAULT_NO_REVISION } from "../../../shared/types/accountVault";
import { writeTextAtomic } from "../shared/utils";
import { isAdeCloudComputer } from "../adeCloud/cloudComputerRules";
import type { CtoMemoryService } from "./ctoMemoryService";
import type { CtoStoryRecord } from "./ctoStory";
import { createCtoArchiveCopySync } from "./ctoArchiveCopySync";
import { BRAND } from "../../../shared/brand";
import type { BotCopyRef } from "../../../shared/botRegistry";
import type { SessionToolUse } from "../../../shared/sessionToolUse";
import type { BotCopyModels } from "../../../shared/botRestingCopy";

const ENCODED_PREFIX = "gz1:";
const SAVE_DEBOUNCE_MS = 3_000;
const SYNC_TIMEOUT_MS = 10_000;
/** After a move that couldn't read the account: how often, and how many times, to ask again. */
const ADOPT_RETRY_MS = 30_000;
const ADOPT_RETRY_ATTEMPTS = 20;
/** How fresh this machine's copy of the home record must be before it refuses a CTO turn. */
const HOME_RECHECK_MAX_AGE_MS = 15_000;

type Logger = {
  info?: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

/** The brain's account vault, narrowed to what the copy needs. */
export type CtoAccountCopyVault = {
  get(scope: string, kind: typeof CTO_ACCOUNT_COPY_VAULT_KIND, key: string): string | null;
  list(scope?: string): Array<{ kind: string; key: string; revision: string; deleted?: boolean }>;
  trySet(
    scope: string,
    kind: typeof CTO_ACCOUNT_COPY_VAULT_KIND,
    key: string,
    value: string,
    options?: { expectedRevision?: string },
  ): "queued" | "stale" | "refused";
  /** Queue a tombstone. Missing on a vault that can't remove: old archive chunks then stay. */
  tryRemove?(
    scope: string,
    kind: typeof CTO_ACCOUNT_COPY_VAULT_KIND,
    key: string,
    options?: { expectedRevision?: string },
  ): "queued" | "stale" | "refused";
  sync(options?: { maxAgeMs?: number } | null): Promise<unknown>;
};

/** The brain's account settings store, narrowed. */
export type CtoAccountCopySettings = {
  get(scope: string, key: string): unknown;
  set(scope: string, key: string, value: unknown): unknown;
  sync?(options?: { maxAgeMs?: number } | null): Promise<unknown>;
};

/** What the chat service hands the copy: the CTO thread's tail and routines. */
export type CtoAccountCopySources = {
  tail: string;
  routines: CtoAccountCopyRoutine[];
  /** The CTO chat's fallback chain as it travels (`CtoAccountCopy.fallbackChain`); null with no CTO thread. */
  fallbackChain: AgentChatFallbackChainInput | null;
  /** A DAEX Cloud home only: what screens show while it rests (`CtoAccountCopy.toolUse`, `.models`). */
  toolUse?: SessionToolUse[];
  models?: BotCopyModels | null;
  /** The scout's chat on this home, so a new home can pull the full conversation transcript. */
  sourceChat?: CtoAccountCopySourceChat | null;
};

export type CtoConversationImportResult = {
  outcome: "full" | "tail" | "none" | "already";
  imported: number;
  totalEvents: number;
  /** True when the source home or copy confirmed the scout genuinely had no messages yet. */
  confirmedEmpty?: boolean;
  /** Source computer machine key and session id that provided the imported transcript, when known. */
  sourceMachineKey?: string | null;
  sourceSessionId?: string | null;
};

export type CtoTakenCopyRecord = {
  ownerDeviceId?: string;
  savedAt?: string;
  forChosenAt?: string | null;
  takenAt?: string;
  transcript?: "full" | "tail" | "none" | "already";
  importedEvents?: number;
  sourceMachineKey?: string | null;
  sourceSessionId?: string | null;
};

export type CtoHomeGate =
  | { ok: true }
  | { ok: false; homeName: string; message: string };

export type CtoAccountCopyServiceArgs = {
  adeDir: string;
  /** Where the home and the copy are written: the repository's current address (`RepositoryKeys.write`), or null with no origin to share. */
  repoScope: () => string | null;
  /**
   * Where they are read: every address of the repository this computer
   * proved (`RepositoryKeys.read`; a rename keeps the old one). Without it,
   * `repoScope` only.
   */
  readScopes?: () => readonly string[];
  vault: CtoAccountCopyVault | null;
  settings: CtoAccountCopySettings | null;
  /**
   * DAEX Scouts: where this scout's copy lives (`botCopyRef`). Absent: the
   * CTO's legacy item (`cto` and `archive` at `repoScope`), as before. A
   * migrated CTO's ref names that same item, so it keeps writing where older
   * readers look; any other scout has its own key in scope `all`, and
   * `repoScope` should then answer the ref's scope.
   */
  copyRef?: (() => BotCopyRef | null) | null;
  /**
   * DAEX Scouts: the scout's home as a home record (`bots.home.<id>` through
   * `botHomeToCtoHomeRecord`), for a scout that is not a project's CTO.
   * Absent: `cto.homeMachine` at `repoScope`, as before. With it, `adopt`
   * writes no home: the scouts registry did.
   */
  readBotHome?: (() => CtoHomeMachineRecord | null) | null;
  /** This machine's sync device id; null before it signed in. */
  deviceId: () => string | null;
  deviceName: () => string | null;
  /** This machine's account machine key, stored in `sourceChat` so a move knows where saved chats live. */
  machineKey?: () => string | null;
  /** This machine's DAEX Cloud instance id when running on DAEX Cloud. */
  cloudInstanceId?: () => string | null;
  ctoState: {
    getIdentity: () => CtoIdentity;
    updateIdentity: (patch: Partial<Omit<CtoIdentity, "version" | "updatedAt">>) => unknown;
    /** The chain the move brought waits here until this machine's CTO chat takes it. */
    setPendingFallbackChain: (chain: AgentChatFallbackChainInput) => void;
  };
  ctoMemory: Pick<
    CtoMemoryService,
    "readNotes" | "writeNotes" | "readOpenWorkText" | "replaceOpenWorkText"
    | "readRules" | "listSkills" | "readSkill" | "writeSkillText" | "deleteSkillAsPerson"
    | "readUndone" | "replaceUndone"
  >
    & Partial<Pick<
      CtoMemoryService,
      | "skillsShared"
      | "aboutYouShared"
      | "readStory"
      | "writeStory"
      | "archiveStamp"
      | "exportArchiveForCopy"
      | "importArchiveFromCopy"
      | "readArchiveMeta"
      | "writeArchiveMeta"
    >>;
  /** The CTO thread's tail and routines, read when a copy is written. */
  readSources: () => Promise<CtoAccountCopySources>;
  /** Re-creates routines on this machine's CTO thread, replacing the ones it had. Null: the thread doesn't exist yet. */
  replaceRoutines: (routines: CtoAccountCopyRoutine[]) => Promise<boolean>;
  /** Imports the moved scout's full conversation transcript into this home's chat session. */
  importConversation?: (args: {
    copy: CtoAccountCopy;
    home: CtoHomeMachineRecord | null;
    fromHome?: CtoAdoptFromHomeHint | null;
  }) => Promise<CtoConversationImportResult>;
  /** The CTO's thread here, if any, opens a new provider thread on its next turn. */
  startFreshThread?: () => Promise<void>;
  /** Is the CTO's thread running anything? A late restore waits for it to settle. */
  threadIsBusy?: () => Promise<boolean>;
  /** How a move here landed, for product analytics (`ctoHomeProductAnalytics.ts`). */
  onMoveLanded?: (outcome: "completed" | "kept" | "failed") => void;
  logger: Logger;
  now?: () => number;
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });
}

const sameDevice = (left: string | null | undefined, right: string | null | undefined): boolean =>
  Boolean(left && right && left.trim().toLowerCase() === right.trim().toLowerCase());

/** The identity fields that travel. Account ids are this machine's own, so they stay behind. */
function portableIdentity(identity: CtoIdentity): Record<string, unknown> {
  const withoutAccount = <T extends { instanceId?: string | null } | null | undefined>(prefs: T): T => {
    if (!prefs) return prefs;
    const { instanceId: _instanceId, ...rest } = prefs;
    return rest as T;
  };
  return {
    name: identity.name,
    persona: identity.persona,
    ...(identity.systemPromptExtension !== undefined ? { systemPromptExtension: identity.systemPromptExtension } : {}),
    ...(identity.onboardingState !== undefined ? { onboardingState: identity.onboardingState } : {}),
    modelPreferences: withoutAccount(identity.modelPreferences),
    avatar: identity.avatar ?? null,
    personality: identity.personality ?? null,
    timeZone: identity.timeZone ?? null,
  };
}

/**
 * The copy as one vault value, under the relay's ceiling; null when even the
 * memory alone does not fit. `skillsLeftOut`: the skills did not fit and the
 * copy carries none, so a restore keeps the new home's skills as they are
 * (a partial list would delete the ones left out).
 */
export function encodeCtoAccountCopy(copy: CtoAccountCopy): { value: string; skillsLeftOut: boolean } | null {
  let candidate = copy;
  // A long tail is what grows past the ceiling: keep its newest half until it
  // fits. The story (at most 12k) goes only when no tail is left to cut, and
  // the skills last.
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const encoded = `${ENCODED_PREFIX}${gzipSync(Buffer.from(JSON.stringify(candidate), "utf8")).toString("base64")}`;
    if (encoded.length <= CTO_ACCOUNT_COPY_MAX_CHARS) {
      return { value: encoded, skillsLeftOut: Boolean(copy.skills?.length) && candidate.skills === undefined };
    }
    if (candidate.tail) {
      candidate = { ...candidate, tail: candidate.tail.length < 512 ? "" : candidate.tail.slice(Math.floor(candidate.tail.length / 2)) };
    } else if (candidate.models) {
      // What a resting screen shows goes before the memory a new home restores.
      candidate = { ...candidate, models: null };
    } else if (candidate.toolUse?.length) {
      candidate = { ...candidate, toolUse: [] };
    } else if (candidate.story) {
      candidate = { ...candidate, story: null };
    } else if (candidate.skills !== undefined) {
      const { skills: _skills, ...withoutSkills } = candidate;
      candidate = withoutSkills;
    } else {
      return null;
    }
  }
  return null;
}

export function decodeCtoAccountCopy(value: string | null | undefined): CtoAccountCopy | null {
  if (!value || !value.startsWith(ENCODED_PREFIX)) return null;
  try {
    const parsed = JSON.parse(gunzipSync(Buffer.from(value.slice(ENCODED_PREFIX.length), "base64")).toString("utf8")) as Partial<CtoAccountCopy>;
    if (parsed?.v !== 1 || typeof parsed.ownerDeviceId !== "string" || !parsed.ownerDeviceId.trim()) return null;
    const fallbackChain = parseFallbackChainInput(parsed.fallbackChain);
    return {
      v: 1,
      ownerDeviceId: parsed.ownerDeviceId,
      ownerName: typeof parsed.ownerName === "string" && parsed.ownerName.trim() ? parsed.ownerName : "another computer",
      savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : new Date(0).toISOString(),
      identity: parsed.identity && typeof parsed.identity === "object" ? parsed.identity as Record<string, unknown> : {},
      projectNotes: typeof parsed.projectNotes === "string" ? parsed.projectNotes : "",
      userNotes: typeof parsed.userNotes === "string" ? parsed.userNotes : "",
      openWork: typeof parsed.openWork === "string" ? parsed.openWork : null,
      ...(typeof parsed.rules === "string" ? { rules: parsed.rules } : {}),
      ...(Array.isArray(parsed.skills)
        ? {
          skills: parsed.skills.filter((skill): skill is { name: string; text: string } =>
            Boolean(skill) && typeof skill.name === "string" && typeof skill.text === "string"),
        }
        : {}),
      ...(Array.isArray(parsed.undone)
        ? {
          undone: parsed.undone.filter((item): item is CtoAccountCopyUndone =>
            Boolean(item) && typeof item.area === "string" && typeof item.op === "string" && typeof item.text === "string" && typeof item.at === "string"),
        }
        : {}),
      routines: Array.isArray(parsed.routines)
        ? parsed.routines.filter((routine): routine is CtoAccountCopyRoutine =>
          Boolean(routine) && typeof routine.prompt === "string" && typeof routine.cron === "string" && routine.cron.trim().length > 0)
        : [],
      ...(fallbackChain ? { fallbackChain } : {}),
      tail: typeof parsed.tail === "string" ? parsed.tail : "",
      story: parsed.story
        && typeof parsed.story.summary === "string"
        && parsed.story.summary.trim()
        && typeof parsed.story.coveredThrough === "string"
        ? {
          summary: parsed.story.summary,
          coveredThrough: parsed.story.coveredThrough,
          startsAt: typeof parsed.story.startsAt === "string" ? parsed.story.startsAt : parsed.story.coveredThrough,
        }
        : null,
      ...(parsed.sourceChat && typeof parsed.sourceChat === "object" && typeof (parsed.sourceChat as Record<string, unknown>).sessionId === "string" && ((parsed.sourceChat as Record<string, unknown>).sessionId as string).trim()
        ? {
          sourceChat: {
            sessionId: ((parsed.sourceChat as Record<string, unknown>).sessionId as string).trim(),
            machineKey: typeof (parsed.sourceChat as Record<string, unknown>).machineKey === "string" ? ((parsed.sourceChat as Record<string, unknown>).machineKey as string).trim() || null : null,
            cloudInstanceId: typeof (parsed.sourceChat as Record<string, unknown>).cloudInstanceId === "string" ? ((parsed.sourceChat as Record<string, unknown>).cloudInstanceId as string).trim() || null : null,
            ...(typeof (parsed.sourceChat as Record<string, unknown>).eventCount === "number" && Number.isFinite((parsed.sourceChat as Record<string, unknown>).eventCount)
              ? { eventCount: Math.max(0, Math.floor((parsed.sourceChat as Record<string, unknown>).eventCount as number)) }
              : {}),
          },
        }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Note lines of both files, this machine's first, as many of the copy's as fit. */
function mergeUserNotes(local: string, carried: string): string {
  const lines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  const merged = lines(local);
  const seen = new Set(merged);
  for (const line of lines(carried)) {
    if (seen.has(line)) continue;
    const next = [...merged, line].join("\n");
    if (Buffer.byteLength(`${next}\n`, "utf8") > CTO_USER_NOTES_MAX_BYTES) break;
    merged.push(line);
    seen.add(line);
  }
  return merged.join("\n");
}

/**
 * The story a new home starts from: the copy's summary, its tail waiting to
 * be folded. It covers through the copy's last save (never later than now):
 * this machine's turns from an earlier stay are older than that, and any it
 * ran after the move, while the copy was out of reach, are newer and get
 * folded.
 */
function storyAfterMove(copy: CtoAccountCopy, restoredAt: string): CtoStoryRecord | null {
  const summary = copy.story?.summary.trim() ? copy.story.summary : "";
  const tail = copy.tail.trim() ? copy.tail : "";
  if (!summary && !tail) return null;
  const boundary = copy.savedAt < restoredAt ? copy.savedAt : restoredAt;
  return {
    v: 1,
    summary,
    startsAt: copy.story?.startsAt ?? boundary,
    coveredThrough: boundary,
    updatedAt: restoredAt,
    model: null,
    carried: tail ? { fromName: copy.ownerName, text: tail } : null,
    movedAt: boundary,
    movedFrom: copy.story?.summary.trim() ? { coveredThrough: copy.story.coveredThrough } : null,
  };
}

export function createCtoAccountCopyService(args: CtoAccountCopyServiceArgs) {
  const { logger } = args;
  const now = () => args.now?.() ?? Date.now();
  const ctoDir = path.join(args.adeDir, "cto");
  const carriedTailPath = path.join(ctoDir, "carried-conversation.json");
  const carriedRoutinesPath = path.join(ctoDir, "carried-routines.json");
  /** The last copy from another machine this one took: its owner and when it was saved. */
  const takenCopyPath = path.join(ctoDir, "account-copy-taken.json");
  let lastWrittenHash: string | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> | null = null;
  let saveAgain = false;
  let disposed = false;

  const me = (): string | null => args.deviceId()?.trim() || null;
  /** The copy's vault key: the scout's own, or the CTO's legacy `cto`. */
  const copyKey = (): string => args.copyRef?.()?.key ?? CTO_ACCOUNT_COPY_VAULT_KEY;
  /** Skills on the scouts' shared shelf belong to the account, not to this copy. */
  const skillsTravel = (): boolean => args.ctoMemory.skillsShared !== true;
  const myName = (): string => args.deviceName()?.trim() || os.hostname();

  const scopesToRead = (scope: string): readonly string[] => {
    const read = args.readScopes?.() ?? [];
    return read.includes(scope) ? read : [scope, ...read];
  };

  /** The home record: the first proved address holding one, the current address first. */
  const readHome = (): CtoHomeMachineRecord | null => {
    if (args.readBotHome) {
      try {
        return args.readBotHome();
      } catch {
        return null;
      }
    }
    const scope = args.repoScope();
    if (!scope || !args.settings) return null;
    try {
      for (const candidate of scopesToRead(scope)) {
        const value = args.settings.get(candidate, CTO_HOME_SETTING_KEY);
        if (isCtoHomeMachineRecord(value)) return value;
      }
      return null;
    } catch {
      return null;
    }
  };

  /**
   * No home chosen, a home with no account identity (an SSH machine), or this
   * one. A machine that doesn't know its own device id yet can't be the named
   * home: it would save over the home's copy.
   */
  const homeIsHere = (record: CtoHomeMachineRecord | null): boolean => {
    if (!record || !record.deviceId) return true;
    const self = me();
    if (!self) return false;
    return sameDevice(record.deviceId, self);
  };

  /**
   * The newest copy across the repository's proved addresses (a rename keeps
   * the old one), and the revision of the row at the current address, which
   * a write there must name.
   */
  const readCopyRow = (): { copy: CtoAccountCopy | null; revision: string | null } => {
    const scope = args.repoScope();
    if (!scope || !args.vault) return { copy: null, revision: null };
    const vault = args.vault;
    try {
      let copy: CtoAccountCopy | null = null;
      let revision: string | null = null;
      for (const candidate of scopesToRead(scope)) {
        // A removed copy still has a revision, and a write must name it.
        const key = copyKey();
        const row = vault.list(candidate).find((item) =>
          item.kind === CTO_ACCOUNT_COPY_VAULT_KIND && item.key === key);
        if (candidate === scope) revision = row?.revision ?? null;
        const value = row && !row.deleted ? vault.get(candidate, CTO_ACCOUNT_COPY_VAULT_KIND, key) : null;
        const found = decodeCtoAccountCopy(value);
        if (found && (!copy || found.savedAt > copy.savedAt)) copy = found;
      }
      return { copy, revision };
    } catch (error) {
      logger.warn("cto.account_copy_read_failed", { error: error instanceof Error ? error.message : String(error) });
      return { copy: null, revision: null };
    }
  };

  /** The story as it travels: its summary only (turns a move carried here ride in the tail). */
  const readPortableStory = (): CtoAccountCopyStory | null => {
    try {
      const story = args.ctoMemory.readStory?.() ?? null;
      if (!story?.summary.trim()) return null;
      return { summary: story.summary, startsAt: story.startsAt, coveredThrough: story.coveredThrough };
    } catch (error) {
      // Saving now would replace the account's story with none: skip this
      // save (the save loop logs it) and let a later one carry the story.
      logger.warn("cto.account_copy_story_unreadable", { error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };

  const build = async (): Promise<CtoAccountCopy | null> => {
    const self = me();
    if (!self) return null;
    const sources = await args.readSources();
    const tail = sources.tail.length > CTO_ACCOUNT_COPY_TAIL_MAX_CHARS
      ? sources.tail.slice(sources.tail.length - CTO_ACCOUNT_COPY_TAIL_MAX_CHARS)
      : sources.tail;
    const sourceChat: CtoAccountCopySourceChat | null = sources.sourceChat?.sessionId
      ? {
        sessionId: sources.sourceChat.sessionId,
        machineKey: sources.sourceChat.machineKey ?? args.machineKey?.()?.trim() ?? null,
        cloudInstanceId: sources.sourceChat.cloudInstanceId ?? args.cloudInstanceId?.()?.trim() ?? (isAdeCloudComputer() ? process.env.ADE_CLOUD_INSTANCE_ID?.trim() ?? null : null),
        ...(typeof sources.sourceChat.eventCount === "number" ? { eventCount: sources.sourceChat.eventCount } : {}),
      }
      : null;
    return {
      v: 1,
      ownerDeviceId: self,
      ownerName: myName(),
      savedAt: new Date(now()).toISOString(),
      identity: portableIdentity(args.ctoState.getIdentity()),
      projectNotes: args.ctoMemory.readNotes("project"),
      userNotes: args.ctoMemory.readNotes("user"),
      openWork: args.ctoMemory.readOpenWorkText(),
      rules: readRulesForCopy(),
      // On the shared shelf, skills are the account's: the copy leaves them
      // out, so a restore keeps the shelf as it is.
      skills: skillsTravel() ? readAllSkills() : undefined,
      undone: args.ctoMemory.readUndone(),
      // Routines a move brought that have no CTO thread to land on yet.
      routines: readJson<{ routines?: CtoAccountCopyRoutine[] }>(carriedRoutinesPath)?.routines ?? sources.routines,
      tail,
      story: readPortableStory(),
      ...(sources.fallbackChain ? { fallbackChain: sources.fallbackChain } : {}),
      ...(sources.toolUse ? { toolUse: sources.toolUse } : {}),
      ...(sources.models ? { models: sources.models } : {}),
      ...(sourceChat ? { sourceChat } : {}),
    };
  };

  /**
   * Every skill, or none: a restore deletes the skills a copy leaves out, so a
   * skill that could not be read leaves the whole set out of this copy.
   */
  /**
   * Where a read fails, the copy leaves that part out: a restore keeps the
   * next home's own rules or skills then, where an empty value would wipe
   * them. Only a file or folder that is not there reads as empty.
   */
  const readableOrMissing = (target: string, read: () => unknown): boolean => {
    try {
      read();
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return true;
      logger.warn("cto.account_copy_unreadable", { part: path.basename(target), error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  const readRulesForCopy = (): string | undefined => {
    const rulesPath = path.join(ctoDir, "RULES.md");
    return readableOrMissing(rulesPath, () => fs.readFileSync(rulesPath)) ? args.ctoMemory.readRules() : undefined;
  };

  const readAllSkills = (): Array<{ name: string; text: string }> | undefined => {
    const skillsDir = path.join(ctoDir, "skills");
    if (!readableOrMissing(skillsDir, () => fs.readdirSync(skillsDir))) return undefined;
    const skills: Array<{ name: string; text: string }> = [];
    for (const summary of args.ctoMemory.listSkills()) {
      const skill = args.ctoMemory.readSkill(summary.name);
      if (!skill) {
        logger.warn("cto.account_copy_skill_unreadable", { skills: skills.length });
        return undefined;
      }
      skills.push({ name: skill.name, text: skill.text });
    }
    return skills;
  };

  const saveNow = async (reason: string): Promise<void> => {
    const scope = args.repoScope();
    const self = me();
    if (!scope || !args.vault || !self || disposed) return;
    const home = readHome();
    if (!homeIsHere(home)) return;
    const existing = readCopyRow();
    if (existing.copy && !sameDevice(existing.copy.ownerDeviceId, self)) {
      // With no home chosen yet, two machines could each think they are it:
      // write only over our own copy, never over another machine's.
      if (!home?.deviceId) return;
      // The home writes over another machine's copy only once it has taken a
      // copy since it became the home. Until then the copy is the CTO the old
      // home handed over (or kept saving before it heard of the move), and
      // this machine missed it when it moved in because its account couldn't
      // be reached: take it now, once the CTO isn't in the middle of a turn.
      if (!takenForMove(home)) {
        if (await args.threadIsBusy?.().catch(() => false)) {
          logger.info?.("cto.account_copy_late_restore_waits", { reason });
          return;
        }
        logger.info?.("cto.account_copy_late_restore", { reason, savedAt: existing.copy.savedAt });
        if (!(await restore(existing.copy, home))) return;
        lastWrittenHash = null;
      }
    }
    if (!(await writeCopyIfChanged(scope, existing, reason))) return;
    archiveSync.save(scope, self, home, reason);
  };

  /**
   * Writes the copy when it changed since this machine last wrote it, or the
   * account holds another machine's. False when it couldn't be written: the
   * archive then waits for the next save.
   */
  const writeCopyIfChanged = async (
    scope: string,
    existing: { copy: CtoAccountCopy | null; revision: string | null },
    reason: string,
  ): Promise<boolean> => {
    const copy = await build();
    if (!copy || !args.vault) return false;
    const { savedAt: _savedAt, ...stable } = copy;
    const hash = createHash("sha256").update(JSON.stringify(stable)).digest("hex");
    if (hash === lastWrittenHash && existing.copy && sameDevice(existing.copy.ownerDeviceId, copy.ownerDeviceId)) return true;
    const encodedCopy = encodeCtoAccountCopy(copy);
    if (!encodedCopy) {
      logger.warn("cto.account_copy_too_large", { reason });
      return false;
    }
    if (encodedCopy.skillsLeftOut) logger.warn("cto.account_copy_skills_left_out", { reason, skills: copy.skills?.length ?? 0 });
    const encoded = encodedCopy.value;
    const answer = args.vault.trySet(
      scope,
      CTO_ACCOUNT_COPY_VAULT_KIND,
      copyKey(),
      encoded,
      // No row here is a claim too: the account may have one this machine has
      // not pulled yet, and a blind write would replace it.
      { expectedRevision: existing.revision ?? ACCOUNT_VAULT_NO_REVISION },
    );
    if (answer !== "queued") {
      logger.warn("cto.account_copy_not_saved", { reason, answer });
      return false;
    }
    lastWrittenHash = hash;
    logger.info?.("cto.account_copy_saved", { reason, chars: encoded.length });
    return true;
  };

  /* ── The archive beside the copy (`ctoArchiveCopySync.ts`) ── */

  const archiveRef = args.copyRef?.() ?? null;
  const archiveSync = createCtoArchiveCopySync({
    vault: args.vault,
    repoScope: args.repoScope,
    keys: archiveRef ? { indexKey: archiveRef.archiveIndexKey, chunkPrefix: archiveRef.archiveChunkPrefix } : null,
    memory: args.ctoMemory,
    sameDevice,
    logger,
    now,
  });

  /** One save at a time; a request during one runs once more after it. */
  const save = (reason: string): Promise<void> => {
    if (saving) {
      saveAgain = true;
      return saving;
    }
    saving = (async () => {
      try {
        await saveNow(reason);
        while (saveAgain && !disposed) {
          saveAgain = false;
          await saveNow(reason);
        }
      } catch (error) {
        logger.warn("cto.account_copy_save_failed", { reason, error: error instanceof Error ? error.message : String(error) });
      } finally {
        saving = null;
      }
    })();
    return saving;
  };

  const noteTurnEnded = (): void => {
    if (disposed) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void save("turn_ended");
    }, SAVE_DEBOUNCE_MS);
    saveTimer.unref?.();
  };

  const homeName = (record: CtoHomeMachineRecord | null): string => record?.name?.trim() || "another computer";

  const readTakenRecord = (): CtoTakenCopyRecord | null => readJson<CtoTakenCopyRecord>(takenCopyPath);

  /** Has this machine taken a copy since it became the home in `home`? */
  const takenForMove = (home: CtoHomeMachineRecord): boolean => {
    const taken = readTakenRecord();
    return Boolean(taken && taken.forChosenAt === home.chosenAt);
  };

  /** True when the current home record on this machine has already landed its copy (or belongs to no remote move). */
  const isTakenForCurrentHome = (): boolean => {
    const home = readHome();
    if (!home || !home.deviceId || !homeIsHere(home)) return true;
    if (takenForMove(home)) return true;
    const { copy } = readCopyRow();
    return !copy || sameDevice(copy.ownerDeviceId, me());
  };

  /**
   * May a CTO turn run here? Refused only when the account names another
   * machine as home, after reading the account once more: a machine just
   * chosen may still hold the old record. If this machine was offline during a
   * move here and has not taken the old home's copy yet, land it before the turn.
   */
  const homeGate = async (ctoName: string): Promise<CtoHomeGate> => {
    const ensureMoveIn = async (record: CtoHomeMachineRecord | null): Promise<CtoHomeGate> => {
      if (!moveInLanded()) return await landMoveIn(ctoName, record);
      if (record?.deviceId && !takenForMove(record)) {
        const { copy } = readCopyRow();
        if (copy && !sameDevice(copy.ownerDeviceId, me())) {
          moveInPendingFor = record.chosenAt;
          return await landMoveIn(ctoName, record);
        }
      }
      return { ok: true };
    };
    let record = readHome();
    if (homeIsHere(record)) return await ensureMoveIn(record);
    if (args.settings?.sync) {
      await withTimeout(args.settings.sync({ maxAgeMs: HOME_RECHECK_MAX_AGE_MS }), SYNC_TIMEOUT_MS);
      record = readHome();
      if (homeIsHere(record)) return await ensureMoveIn(record);
    }
    const name = homeName(record);
    return { ok: false, homeName: name, message: `${ctoName} lives on ${name} now. Open the CTO there, or move it back here.` };
  };

  /**
   * A home record naming this machine, marked as the ADE Cloud computer it is
   * when the client that chose it (a phone, a list pick) could not tell, so
   * every surface can wake it later or make a new one.
   */
  const withOwnCloudId = (record: CtoHomeMachineRecord): CtoHomeMachineRecord => {
    if (record.cloudInstanceId || !record.deviceId || !homeIsHere(record) || !isAdeCloudComputer()) return record;
    return { ...record, cloudInstanceId: process.env.ADE_CLOUD_INSTANCE_ID!.trim() };
  };

  /** The same answer from this machine's copy of the account, without asking it again. */
  const homeIsHereNow = (): boolean => homeIsHere(readHome());

  const routineHoldReason = (): string | null => {
    if (!homeIsHereNow()) return "The CTO lives on another computer now, and its routines run there.";
    if (!moveInLanded()) return "The CTO is still arriving from its old home; its routines run once it has.";
    return null;
  };

  const writeJson = (file: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
  };

  const readJson = <T>(file: string): T | null => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as T;
    } catch {
      return null;
    }
  };

  /** Puts routines from a copy on this machine's CTO thread, now or once it exists. */
  const applyCarriedRoutines = async (): Promise<void> => {
    const pending = readJson<{ routines?: CtoAccountCopyRoutine[] }>(carriedRoutinesPath);
    if (!pending || !Array.isArray(pending.routines)) return;
    const applied = await args.replaceRoutines(pending.routines).catch((error: unknown) => {
      logger.warn("cto.account_copy_routines_failed", { error: error instanceof Error ? error.message : String(error) });
      return false;
    });
    if (applied) fs.rmSync(carriedRoutinesPath, { force: true });
  };

  /**
   * Takes a copy onto this machine. Returns null when the notes or open work couldn't
   * be written: the move is not taken then, nothing is saved over the copy, and
   * the next try restores it again.
   */
  const restore = async (
    copy: CtoAccountCopy,
    home: CtoHomeMachineRecord | null,
    fromHome?: CtoAdoptFromHomeHint | null,
  ): Promise<CtoConversationImportResult | null> => {
    // The backups travel as the CTO chat's fallback chain; a copy from an
    // older build carries its backup list instead, which becomes that chain.
    const { fallbackModels: legacyBackups, ...portable } = copy.identity;
    const identity = { ...portable } as Partial<Omit<CtoIdentity, "version" | "updatedAt">>;
    const carriedChain = copy.fallbackChain
      ?? (legacyBackups !== undefined ? ctoLegacyFallbackChainInput(legacyBackups).chain : null);
    // Account ids are this machine's own: keep the account it already picked
    // for the same provider, instead of falling back to the default one.
    const localPrefs = args.ctoState.getIdentity().modelPreferences;
    if (identity.modelPreferences && localPrefs?.instanceId && localPrefs.provider === identity.modelPreferences.provider) {
      identity.modelPreferences = { ...identity.modelPreferences, instanceId: localPrefs.instanceId };
    }
    if (Object.keys(identity).length) {
      try {
        args.ctoState.updateIdentity(identity);
      } catch (error) {
        logger.warn("cto.account_copy_identity_failed", { error: error instanceof Error ? error.message : String(error) });
        // Not taken without its main model: the staged chain is checked
        // against that model, so the next try restores the pair again.
        return null;
      }
    }
    // The chain is staged only once the main model it is checked against is
    // saved: an adoption between the two would read the old main model.
    if (carriedChain) {
      try {
        args.ctoState.setPendingFallbackChain(carriedChain);
      } catch (error) {
        logger.warn("cto.account_copy_fallback_chain_failed", { error: error instanceof Error ? error.message : String(error) });
        // Not taken without its chain: the next try restores the same copy.
        return null;
      }
    }
    const steps: Array<[string, () => void]> = [
      ["project_notes", () => args.ctoMemory.writeNotes("project", copy.projectNotes)],
      // About the person, for every project on this machine: kept, and joined.
      // Shared by every scout on the account (DAEX Scouts), they need nothing from a copy.
      ["user_notes", () => {
        if (args.ctoMemory.aboutYouShared === true) return;
        args.ctoMemory.writeNotes("user", mergeUserNotes(args.ctoMemory.readNotes("user"), copy.userNotes));
      }],
      // No open work in the copy: this machine's list is from an earlier stay, and goes.
      ["open_work", () => args.ctoMemory.replaceOpenWorkText(copy.openWork)],
      // Rules and skills travel with the CTO; a copy from an older build has
      // neither, and this machine's stay as they are.
      ["rules", () => { if (copy.rules !== undefined) args.ctoMemory.writeNotes("rules", copy.rules); }],
      ["skills", () => {
        if (!copy.skills || !skillsTravel()) return;
        const keep = new Set(copy.skills.map((skill) => skill.name));
        for (const local of args.ctoMemory.listSkills()) {
          if (!keep.has(local.name)) args.ctoMemory.deleteSkillAsPerson(local.name);
        }
        for (const skill of copy.skills) args.ctoMemory.writeSkillText({ name: skill.name, text: skill.text });
      }],
      // After the rules and skills: writing those forgives undone entries
      // they match, and the copy's list is the one that holds.
      ["undone", () => { if (copy.undone !== undefined) args.ctoMemory.replaceUndone(copy.undone); }],
      // The old home's story, with the carried turns waiting to be folded into
      // it. It covers through the move: this machine's older turns are from an
      // earlier stay, older than anything the copy holds. Required: a save
      // after a restore without it would put this machine's story in the account.
      ["story", () => args.ctoMemory.writeStory?.(storyAfterMove(copy, new Date(now()).toISOString()))],
    ];
    let complete = true;
    for (const [step, run] of steps) {
      try {
        run();
      } catch (error) {
        complete = false;
        logger.warn("cto.account_copy_restore_step_failed", { step, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (!complete) return null;
    // The archive, after the notes so the carried heat wins over the restore's
    // own writes. Not required for the move: the next save takes it in before
    // it writes this machine's archive over it.
    archiveSync.takeAfterRestore(me());
    writeJson(carriedTailPath, {
      fromName: copy.ownerName,
      savedAt: copy.savedAt,
      restoredAt: new Date(now()).toISOString(),
      tail: copy.tail,
    });
    writeJson(carriedRoutinesPath, { routines: copy.routines });
    let imported: CtoConversationImportResult = { outcome: "none", imported: 0, totalEvents: 0 };
    if (args.importConversation) {
      try {
        imported = await args.importConversation({ copy, home, fromHome });
        // Once the full verbatim transcript lives in this home's chat session,
        // the 24 KB text tail is redundant and would duplicate/truncate context.
        if (imported.outcome === "full") {
          fs.rmSync(carriedTailPath, { force: true });
        }
      } catch (error) {
        logger.warn("cto.account_copy_transcript_import_failed", { error: error instanceof Error ? error.message : String(error) });
        return null;
      }
      // If the old home had a conversation (recorded source chat or non-empty
      // tail) yet nothing could be imported, leave the move un-taken so adopt
      // retries once the old home or account copy becomes reachable. Allow a
      // confirmed empty scout (zero events and empty tail) to finish moving.
      const confirmedEmptySource = Boolean(imported.confirmedEmpty)
        || (copy.sourceChat?.eventCount === 0 && !copy.tail.trim());
      const expectedConversation = !confirmedEmptySource
        && Boolean(copy.sourceChat?.sessionId || fromHome?.sessionId || copy.tail.trim());
      if (imported.outcome === "none" && expectedConversation) {
        logger.warn("cto.account_copy_transcript_missing_retry", {
          hasSourceChat: Boolean(copy.sourceChat?.sessionId || fromHome?.sessionId),
          tailChars: copy.tail.length,
        });
        return null;
      }
    }
    writeJson(takenCopyPath, {
      ownerDeviceId: copy.ownerDeviceId,
      savedAt: copy.savedAt,
      forChosenAt: home?.chosenAt ?? null,
      takenAt: new Date(now()).toISOString(),
      transcript: imported.outcome,
      importedEvents: imported.imported,
      ...(imported.sourceMachineKey ? { sourceMachineKey: imported.sourceMachineKey } : {}),
      ...(imported.sourceSessionId ? { sourceSessionId: imported.sourceSessionId } : {}),
    });
    await applyCarriedRoutines();
    await args.startFreshThread?.().catch((error: unknown) => {
      logger.warn("cto.account_copy_fresh_thread_failed", { error: error instanceof Error ? error.message : String(error) });
    });
    return imported;
  };

  /**
   * After a move whose account read failed: ask the account again now and
   * then, and save (which takes the old home's copy) once it answers, rather
   * than waiting for the first turn to end here.
   */
  let adoptRetry: ReturnType<typeof setTimeout> | null = null;
  const retryAdoptLater = (attempt = 1): void => {
    if (disposed || adoptRetry || !args.vault) return;
    if (attempt > ADOPT_RETRY_ATTEMPTS) {
      // The account stayed out of reach: stop holding the CTO here rather
      // than leave it unusable. Its next save still takes the old copy.
      logger.warn("cto.account_copy_move_in_unlanded", { attempts: ADOPT_RETRY_ATTEMPTS });
      moveInPendingFor = null;
      return;
    }
    adoptRetry = setTimeout(() => {
      adoptRetry = null;
      void tryLandMoveIn().then((landed) => {
        if (!landed) retryAdoptLater(attempt + 1);
      });
    }, ADOPT_RETRY_MS);
    adoptRetry.unref?.();
  };

  /**
   * This machine is the CTO's home now. Agree with the account's home record,
   * take the CTO from the copy when another machine wrote it last, then write
   * the copy as the home.
   */
  const adopt = async (input: { home?: unknown; fromHome?: CtoAdoptFromHomeHint | null; fromRetryTimer?: boolean }): Promise<CtoAdoptAccountCopyResult> => {
    const scope = args.repoScope();
    if (scope && args.settings && !args.readBotHome && isCtoHomeMachineRecord(input.home)) {
      try {
        args.settings.set(scope, CTO_HOME_SETTING_KEY, withOwnCloudId(input.home));
      } catch (error) {
        logger.warn("cto.account_copy_home_write_failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    const self = me();
    if (!scope || !args.vault || !self) return { restored: false, fromName: null, savedAt: null };
    const currentHome = readHome();
    if (!homeIsHere(currentHome)) return { restored: false, fromName: null, savedAt: null };
    const currentChosenAt = currentHome?.chosenAt ?? null;
    const recordPendingHint = (hint: CtoAdoptFromHomeHint | null | undefined) => {
      if (hint) pendingAdoptFromHome = { hint, chosenAt: currentChosenAt };
    };
    const matchingPendingHint = pendingAdoptFromHome && pendingAdoptFromHome.chosenAt === currentChosenAt
      ? pendingAdoptFromHome.hint
      : null;
    // The copy the old home wrote last, not this machine's cached one.
    const synced = await withTimeout(args.vault.sync(), SYNC_TIMEOUT_MS);
    if (synced !== "ready") {
      // Writing now could replace the CTO the old home left in the account
      // with this machine's older one. The first save after the account
      // answers takes that copy instead (`saveNow`); CTO turns and routines
      // wait for it here (`moveInPendingFor`).
      logger.warn("cto.account_copy_adopt_unsynced", { status: synced ?? "timeout" });
      moveInPendingFor = currentChosenAt;
      recordPendingHint(input.fromHome ?? matchingPendingHint);
      if (!input.fromRetryTimer) retryAdoptLater();
      args.onMoveLanded?.("failed");
      return { restored: false, fromName: null, savedAt: null };
    }
    moveInPendingFor = null;
    const effectiveFromHome = input.fromHome ?? matchingPendingHint;
    pendingAdoptFromHome = null;
    const { copy } = readCopyRow();
    if (!copy || sameDevice(copy.ownerDeviceId, self)) {
      // Even when no vault copy from another machine exists yet (for example a
      // move right after the first cloud turn before the vault synced), pull
      // the conversation if the mover named a different previous home.
      let imported: CtoConversationImportResult | null = null;
      const fromOtherDevice = effectiveFromHome && (
        (effectiveFromHome.deviceId && !sameDevice(effectiveFromHome.deviceId, self))
        || Boolean(effectiveFromHome.cloudInstanceId)
        || Boolean(effectiveFromHome.machineKey)
      );
      if (fromOtherDevice && args.importConversation) {
        // Never let a self-owned copy's `ownerDeviceId` or `sourceChat` shadow
        // the mover's `fromHome` hint (otherwise the transfer would pull from
        // this device instead of the scout's previous home).
        const syntheticCopy: CtoAccountCopy = {
          v: 1,
          ownerDeviceId: effectiveFromHome?.deviceId?.trim() || "unknown",
          ownerName: effectiveFromHome?.cloudInstanceId ? BRAND.CLOUD_NAME : "another computer",
          savedAt: new Date(now()).toISOString(),
          identity: copy?.identity ?? {},
          projectNotes: copy?.projectNotes ?? "",
          userNotes: copy?.userNotes ?? "",
          openWork: copy?.openWork ?? null,
          routines: copy?.routines ?? [],
          tail: "",
          sourceChat: (effectiveFromHome?.sessionId || effectiveFromHome?.machineKey || effectiveFromHome?.cloudInstanceId)
            ? {
              sessionId: effectiveFromHome?.sessionId ?? "",
              machineKey: effectiveFromHome?.machineKey ?? null,
              cloudInstanceId: effectiveFromHome?.cloudInstanceId ?? null,
            }
            : null,
        };
        let importFailed = false;
        try {
          imported = await args.importConversation({ copy: syntheticCopy, home: currentHome, fromHome: effectiveFromHome });
          if (imported.imported > 0 || imported.outcome === "full") {
            writeJson(takenCopyPath, {
              ownerDeviceId: syntheticCopy.ownerDeviceId,
              savedAt: syntheticCopy.savedAt,
              forChosenAt: currentChosenAt,
              takenAt: new Date(now()).toISOString(),
              transcript: imported.outcome,
              importedEvents: imported.imported,
              ...(imported.sourceMachineKey ? { sourceMachineKey: imported.sourceMachineKey } : {}),
              ...(imported.sourceSessionId ? { sourceSessionId: imported.sourceSessionId } : {}),
            });
          }
        } catch (error) {
          importFailed = true;
          logger.warn("cto.account_copy_transcript_import_failed", { error: error instanceof Error ? error.message : String(error) });
        }
        const unconfirmedNone = !importFailed
          && imported?.outcome === "none"
          && !imported.confirmedEmpty
          && Boolean(effectiveFromHome?.sessionId);
        if (importFailed || unconfirmedNone) {
          moveInPendingFor = currentChosenAt;
          recordPendingHint(effectiveFromHome);
          if (!input.fromRetryTimer) retryAdoptLater();
          args.onMoveLanded?.("failed");
          return { restored: false, fromName: null, savedAt: null };
        }
      }
      await save("adopt");
      args.onMoveLanded?.(imported && imported.imported > 0 ? "completed" : "kept");
      return {
        restored: Boolean(imported && imported.imported > 0),
        fromName: imported && imported.imported > 0 ? (effectiveFromHome?.cloudInstanceId ? BRAND.CLOUD_NAME : "another computer") : null,
        savedAt: copy?.savedAt ?? null,
        ...(imported ? { transcript: imported.outcome, importedEvents: imported.imported } : {}),
      };
    }
    const imported = await restore(copy, currentHome, effectiveFromHome);
    if (!imported) {
      // Held like a move-in that couldn't read the account: turns wait, and
      // the restore is tried again.
      moveInPendingFor = currentChosenAt;
      recordPendingHint(effectiveFromHome);
      if (!input.fromRetryTimer) retryAdoptLater();
      args.onMoveLanded?.("failed");
      return { restored: false, fromName: null, savedAt: null };
    }
    lastWrittenHash = null;
    logger.info?.("cto.account_copy_restored", {
      savedAt: copy.savedAt,
      routines: copy.routines.length,
      tailChars: copy.tail.length,
      transcript: imported.outcome,
      importedEvents: imported.imported,
    });
    await save("adopt");
    args.onMoveLanded?.("completed");
    return {
      restored: true,
      fromName: copy.ownerName,
      savedAt: copy.savedAt,
      transcript: imported.outcome,
      importedEvents: imported.imported,
    };
  };

  const status = (): CtoAccountCopyStatus => {
    const scope = args.repoScope();
    if (!scope || !args.vault) return { available: false, savedAt: null, ownerName: null, ownerIsThisMachine: false };
    const { copy } = readCopyRow();
    return {
      available: true,
      savedAt: copy?.savedAt ?? null,
      ownerName: copy?.ownerName ?? null,
      ownerIsThisMachine: Boolean(copy && sameDevice(copy.ownerDeviceId, me())),
    };
  };

  /** The turns a copy carried here, until this thread has as many of its own. */
  const carriedTail = (): { fromName: string; tail: string; restoredAt: string | null } | null => {
    const carried = readJson<{ fromName?: string; tail?: string; restoredAt?: string }>(carriedTailPath);
    if (!carried?.tail?.trim()) return null;
    return {
      fromName: carried.fromName?.trim() || "another computer",
      tail: carried.tail,
      restoredAt: typeof carried.restoredAt === "string" ? carried.restoredAt : null,
    };
  };

  const dropCarriedTail = (): void => {
    fs.rmSync(carriedTailPath, { force: true });
  };

  /**
   * The move named by `moveInPendingFor` (its `chosenAt`) couldn't read the
   * account. Until the old home's copy has landed here, CTO turns and routines
   * wait, so nothing done here is replaced by that older copy.
   */
  let moveInPendingFor: string | null = null;
  let pendingAdoptFromHome: { hint: CtoAdoptFromHomeHint; chosenAt: string | null } | null = null;
  const moveInLanded = (): boolean => moveInPendingFor == null;

  /** Reads the account again; once it answers, completes adoption (preserving `fromHome`) or takes the old home's copy. */
  const tryLandMoveIn = async (): Promise<boolean> => {
    if (disposed || moveInPendingFor == null) return true;
    if (!args.vault) return false;
    if (pendingAdoptFromHome) {
      const home = readHome();
      if (!home || (pendingAdoptFromHome.chosenAt && home.chosenAt !== pendingAdoptFromHome.chosenAt)) {
        pendingAdoptFromHome = null;
      } else {
        const hint = pendingAdoptFromHome.hint;
        await adopt({ fromHome: hint, fromRetryTimer: true });
        return moveInLanded();
      }
    }
    const synced = await withTimeout(args.vault.sync(), SYNC_TIMEOUT_MS);
    if (synced !== "ready" || disposed) return false;
    await save("adopt_retry");
    const home = readHome();
    const { copy } = readCopyRow();
    // Landed, the move moved on (another home), or there is nothing left to take.
    if (!home || home.chosenAt !== moveInPendingFor || !copy || sameDevice(copy.ownerDeviceId, me()) || takenForMove(home)) {
      moveInPendingFor = null;
      pendingAdoptFromHome = null;
    }
    return moveInLanded();
  };

  const landMoveIn = async (ctoName: string, record: CtoHomeMachineRecord | null): Promise<CtoHomeGate> => {
    if (await tryLandMoveIn()) return { ok: true };
    return {
      ok: false,
      homeName: homeName(record),
      message: `${ctoName} is still on its way here: ${BRAND.NAME} can't reach your account to bring it over yet. Try again in a moment.`,
    };
  };

  /** Saves a change still waiting on the debounce and waits for a save in flight, then stops. */
  const dispose = async (): Promise<void> => {
    const pending = saveTimer != null;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (adoptRetry) clearTimeout(adoptRetry);
    adoptRetry = null;
    if (pending && !disposed) await save("shutdown");
    else if (saving) await saving;
    disposed = true;
  };

  return {
    noteTurnEnded,
    save,
    adopt,
    status,
    homeGate,
    homeIsHereNow,
    routineHoldReason,
    carriedTail,
    dropCarriedTail,
    applyCarriedRoutines,
    isTakenForCurrentHome,
    takenRecord: readTakenRecord,
    dispose,
  };
}

export type CtoAccountCopyService = ReturnType<typeof createCtoAccountCopyService>;
