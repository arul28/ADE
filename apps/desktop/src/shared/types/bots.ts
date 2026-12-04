/**
 * DAEX Scouts (`bot` in code; copy reads `BRAND.BOTS_NAME`): the shared contract.
 *
 * A bot belongs to the account. Its registry lives in the account settings
 * store (scope `all`), one row per part that is edited on its own, so an edit
 * on one machine never undoes a move, a mute or a delete made on another
 * (`shared/botRegistry.ts` reads and names those rows). A project's CTO is
 * the bot `ctoBotIdFor(<the project's repository scope>)`, carried over with
 * its chat, memory and routines where they already are.
 *
 * Pure types and constants: no Node or DOM APIs. The desktop main process,
 * the brain, the renderer, the hosted web client and the account server all
 * import this file. The iPhone mirrors the parts it needs (the animals, the
 * colours, the avatar states and `defaultBotLookFor`); change both together.
 */

import type { CtoPersonality } from "./cto";

/* ── Ids ── */

/**
 * A bot's id. Lower-case RFC 4648 base32 after a prefix:
 * - `cto_` + 20 characters: a project's CTO, the same on every machine for
 *   the same repository (`ctoBotIdFor`).
 * - `bot_` + 26 characters: any other bot, random, made once at creation
 *   (`newBotId`).
 *
 * The id is also the bot's subject id for connected apps (`x-ade-subject-id`,
 * `DAEX_BOT_SUBJECT_ID`): its prefix keeps it apart from the chat session
 * UUIDs that share that key space, and it is safe in a URL path segment, a
 * header, an account settings key (`[A-Za-z0-9._-]`) and a mention token.
 */
export type BotId = string;
export const BOT_ID_PATTERN = /^(?:cto_[a-z2-7]{20}|bot_[a-z2-7]{26})$/;

export function isBotId(value: unknown): value is BotId {
  return typeof value === "string" && BOT_ID_PATTERN.test(value);
}

/** `cto`: a project's CTO, carried over from before bots. `bot`: one a person or a bot made. */
export type BotKind = "cto" | "bot";

/* ── The look ── */

/** The twelve animals, in the order `defaultBotLookFor` indexes them. Never reorder; append only. */
export const BOT_ANIMALS = [
  "lion",
  "dog",
  "monkey",
  "bunny",
  "cat",
  "owl",
  "fox",
  "bear",
  "frog",
  "deer",
  "koala",
  "penguin",
] as const;
export type BotAnimal = (typeof BOT_ANIMALS)[number];

/**
 * The closed list of bot colours, in the order `defaultBotLookFor` indexes
 * them. Never reorder; append only.
 *
 * A bot stores the `id`, never a hex. Each colour is a theme variable, so a
 * bot's disc follows the theme (`docs/design/theming.md`): the Tailwind
 * family's 400 shade, which light themes restate as a deeper shade
 * (`renderer/styles/foundation.css`). `dark` and `light` are those two
 * values as hex, for surfaces with no CSS (the iPhone, the CLI, images).
 * `legacyHex` is what a migrated CTO's old avatar stores for this colour
 * (`botLookToLegacyAvatar`): one of the old CTO swatches where one is close,
 * so an older client's swatch picker still shows it as chosen.
 */
export const BOT_COLORS = [
  { id: "indigo", label: "Periwinkle", cssVar: "--color-indigo-400", dark: "#7c86ff", light: "#4f39f6", legacyHex: "#7c9cff" },
  { id: "sky", label: "Glacier", cssVar: "--color-sky-400", dark: "#00bcff", light: "#0069a8", legacyHex: "#46bdf0" },
  { id: "emerald", label: "Mint", cssVar: "--color-emerald-400", dark: "#00d492", light: "#007a55", legacyHex: "#3ecf9c" },
  { id: "lime", label: "Pear", cssVar: "--color-lime-400", dark: "#9ae600", light: "#497d00", legacyHex: "#a8d35a" },
  { id: "amber", label: "Marigold", cssVar: "--color-amber-400", dark: "#ffb900", light: "#bb4d00", legacyHex: "#f4bf4f" },
  { id: "orange", label: "Tangerine", cssVar: "--color-orange-400", dark: "#ff8904", light: "#ca3500", legacyHex: "#ff9150" },
  { id: "rose", label: "Watermelon", cssVar: "--color-rose-400", dark: "#ff637e", light: "#ec003f", legacyHex: "#ff6b7e" },
  { id: "pink", label: "Bubblegum", cssVar: "--color-pink-400", dark: "#fb64b6", light: "#e60076", legacyHex: "#f28ac9" },
  { id: "violet", label: "Grape", cssVar: "--color-violet-400", dark: "#a684ff", light: "#7f22fe", legacyHex: "#9a72ff" },
  { id: "slate", label: "Graphite", cssVar: "--color-slate-400", dark: "#90a1b9", light: "#62748e", legacyHex: "#556079" },
  { id: "teal", label: "Lagoon", cssVar: "--color-teal-400", dark: "#00d5be", light: "#00786f", legacyHex: "#00d5be" },
  { id: "red", label: "Cherry", cssVar: "--color-red-400", dark: "#ff6467", light: "#e7000b", legacyHex: "#ff6467" },
] as const;
export type BotColor = (typeof BOT_COLORS)[number];
export type BotColorId = BotColor["id"];
export const BOT_COLOR_IDS: readonly BotColorId[] = BOT_COLORS.map((color) => color.id);

export function isBotAnimal(value: unknown): value is BotAnimal {
  return typeof value === "string" && (BOT_ANIMALS as readonly string[]).includes(value);
}

export function isBotColorId(value: unknown): value is BotColorId {
  return typeof value === "string" && (BOT_COLOR_IDS as readonly string[]).includes(value);
}

export function botColorById(id: BotColorId): BotColor {
  return BOT_COLORS.find((color) => color.id === id) ?? BOT_COLORS[0];
}

/**
 * The closed list of skins: the animal's own art turned round the colour
 * wheel, in 60° steps of HSL hue (`hue`, degrees). `natural` is the art as
 * drawn. The owner approved this look from a test sheet made with
 * ImageMagick's `-modulate 100,100,<100 + hue / 1.8>` (HSL), so every screen
 * rotates hue in HSL, keeping each pixel's saturation, lightness and alpha.
 * Never reorder; append only.
 */
export const BOT_SKINS = [
  { id: "natural", hue: 0 },
  { id: "hue60", hue: 60 },
  { id: "hue120", hue: 120 },
  { id: "hue180", hue: 180 },
  { id: "hue240", hue: 240 },
  { id: "hue300", hue: 300 },
] as const;
export type BotSkin = (typeof BOT_SKINS)[number];
export type BotSkinId = BotSkin["id"];
export const BOT_SKIN_IDS: readonly BotSkinId[] = BOT_SKINS.map((skin) => skin.id);

export function isBotSkinId(value: unknown): value is BotSkinId {
  return typeof value === "string" && (BOT_SKIN_IDS as readonly string[]).includes(value);
}

export function botSkinById(id: BotSkinId | null | undefined): BotSkin {
  return BOT_SKINS.find((skin) => skin.id === id) ?? BOT_SKINS[0];
}

/**
 * How a bot looks: one of the animals in one of its skins. `color` is kept in
 * the record for older builds and is shown nowhere (owner, 2026-12-03: no
 * disc). `skin` is absent on records written before skins, which read as
 * `natural`.
 */
export type BotLook = { animal: BotAnimal; color: BotColorId; skin?: BotSkinId };

/**
 * What the avatar plays. `still` is the one frame (every size ≤ 24 px, off
 * screen, reduced motion). Birth plays a scale-in then `signature` once;
 * delete fades the still; neither has a clip of its own.
 */
export const BOT_AVATAR_STATES = ["still", "idle", "signature", "thinking", "done", "failed"] as const;
export type BotAvatarState = (typeof BOT_AVATAR_STATES)[number];

/* ── Where a bot lives ── */

/**
 * The bot's home: the one machine that runs its turns and writes its copy.
 * - `machine`: one of the person's own computers, by its sync device id.
 * - `cloud`: its own DAEX Cloud computer. `instanceId` is null until the
 *   server launcher made it (or after the idle cleanup deleted it: the next
 *   send makes a new one); `deviceId` and `machineKey` are the computer's once
 *   it joined; `name` is the computer's own name, when known (screens say
 *   DAEX Cloud either way).
 * A cloud bot never shows asleep or offline; only a `machine` home may show
 * "machine offline".
 */
export type BotHome =
  | { kind: "machine"; deviceId: string; name: string; hostname?: string | null; chosenAt: string }
  | { kind: "cloud"; instanceId: string | null; deviceId: string | null; machineKey: string | null; name?: string | null; chosenAt: string };

/**
 * Where the bot's chat, memory and files are stored on its home. A storage
 * fact, not the project note: a migrated CTO stays `project`-hosted in its
 * project's runtime while its home has the checkout; every other bot lives in
 * the home's bots scope (`machine`).
 */
export type BotHost = { kind: "project"; projectId: string; origin: string | null } | { kind: "machine" };

/**
 * The bot's project, an optional note: the default repository for "start a
 * lane", nothing else. `origin` is the git origin as the person's checkout
 * has it (any spelling: readers compare through `accountRepoScopeKey`).
 * `localDeviceId` is set for a project with no origin: the one machine where
 * it exists. Null: no project.
 *
 * `addresses` (a project's CTO only): every address of its repository
 * (`repo:<host>/<owner>/<name>`), when it has more than one because GitHub
 * renamed or moved it. Written by a brain that proved them (`repositoryKeys`),
 * so every client shows one CTO for the repository (`BotRegistryParse.merged`).
 *
 * `mainAt`: when the person made it the project's main scout, the one the
 * project's sidebar shows (`projectMainScout`); null when they turned that off.
 * Absent: a project's CTO is main until another scout is, any other scout isn't.
 */
export type BotProjectNote = {
  origin: string | null;
  name: string;
  localDeviceId?: string | null;
  addresses?: string[];
  mainAt?: string | null;
} | null;

/** The bot's main model and effort. No account or provider-instance ids: those are per machine. */
export type BotBrain = { modelId: string | null; reasoningEffort: string | null };

/** Who made a bot. A run nobody watches never makes one (`BOTS_MADE_BY_BOTS_PER_DAY` caps the rest). */
export type BotCreatedBy = { kind: "person" } | { kind: "bot"; botId: BotId };

/**
 * `bots.bot.<id>`: the bot itself. `deletedAt` set is final (and so is a
 * `bots.deleted.<id>` row, which a delete writes too, because no other write
 * ever touches that key): the bot and every other row of it are gone for
 * good, on every client, and a project's CTO is never made again.
 */
export type BotRecord = {
  v: 1;
  id: BotId;
  kind: BotKind;
  name: string;
  look: BotLook;
  personality?: CtoPersonality;
  createdAt: string;
  createdBy: BotCreatedBy;
  deletedAt?: string | null;
};

/** `bots.deleted.<id>`: the tombstone. Written once by a delete, never overwritten, never removed. */
export type BotTombstone = { v: 1; deletedAt: string };

/**
 * `bots.status.<id>`: what lists and badges read with no computer awake.
 * Written by the home brain only, on change, at most once every 2 s per bot.
 * `lastReplySeq` counts the bot's replies; a client compares it with
 * `bots.read.<id>` for the unread badge.
 */
export type BotStatus = {
  v: 1;
  homeDeviceId: string;
  sessionId: string | null;
  lastReplySeq: number;
  lastReplyAt: string | null;
  needsYou: boolean;
  needsYouSince: string | null;
  working: boolean;
  /**
   * What it is doing, in one plain line of at most `BOT_ACTIVITY_MAX_CHARS`
   * ("Checking PR #12"): the CTO page's step words for its running tool call,
   * never the model's own text. Null when it is not working, or the step has
   * no known words. Older builds write none (read as null) and ignore it.
   */
  activity: string | null;
  /**
   * The scout's newest notify-tool message (`daex notify` from its chat), so
   * every desktop shows it as a notification (the home brain sends the phone
   * push). Kept on later rows; a new `at` is a new message. Older builds
   * write none and ignore it.
   */
  notice?: BotStatusNotice | null;
  updatedAt: string;
};

/** `BotStatus.notice`: when, and its one line (`botNoticeLine`). */
export type BotStatusNotice = { at: string; line: string };

/** The longest `BotStatus.activity` line. */
export const BOT_ACTIVITY_MAX_CHARS = 80;

/** `bots.read.<id>`: the newest reply the person has seen, written by any client when the bot is opened. */
export type BotRead = { seq: number };

/** The value each registry part's row holds. */
export type BotRegistryPartValues = {
  bot: BotRecord;
  deleted: BotTombstone;
  project: BotProjectNote;
  home: BotHome;
  brain: BotBrain;
  mute: boolean;
  status: BotStatus;
  read: BotRead;
};
export type BotRegistryPart = keyof BotRegistryPartValues;
export const BOT_REGISTRY_PARTS: readonly BotRegistryPart[] = ["bot", "deleted", "project", "home", "brain", "mute", "status", "read"];

/** One registry write: the part, the bot and that part's value. */
export type BotRegistryWrite = {
  [P in BotRegistryPart]: { part: P; botId: BotId; value: BotRegistryPartValues[P] };
}[BotRegistryPart];

/**
 * `bots.pins` (scope `all`, one row per account): what the person pinned to
 * the top of the Scouts list, in the order pinned, the same on every machine,
 * the web client and the phone. Each id is a scout's id or a plain chat's
 * `chat:<machineKey>:<sessionId>` (`botChatPinId`), where `machineKey` is the
 * account directory's key of the machine the chat lives on. At most
 * `BOT_PINS_MAX`; readers drop what they can't read and what no longer exists.
 * Not a part of one scout, so it is written as its own change.
 */
export type BotPins = { v: 1; ids: string[] };
export const BOT_PINS_MAX = 20;
export type BotPinsWrite = { part: "pins"; value: BotPins };
/** Everything `bots.registryWrite` takes: one part of one scout, or the account's pins. */
export type BotRegistryChange = BotRegistryWrite | BotPinsWrite;

/** A bot as every list shows it: its record joined with its other rows. */
export type BotSummary = BotRecord & {
  project: BotProjectNote;
  home: BotHome | null;
  brain: BotBrain | null;
  muted: boolean;
  status: BotStatus | null;
  readSeq: number;
};

/**
 * Why a registry row was left out (`parseBotRows`). Never thrown: the rest of
 * the registry still reads.
 * - `unknown_part`: a part this build does not know (a newer build wrote it).
 * - `bad_id`: the key's id is not a bot id.
 * - `unreadable`: the value is not one this build can read (a newer version, or broken).
 * - `id_mismatch`: a record whose `id` is not its key's.
 * - `no_bot`: a row for a bot with no readable record (not yet synced, or a newer build's bot).
 * - `deleted`: a row for a deleted bot.
 */
export type BotRowSkipReason = "unknown_part" | "bad_id" | "unreadable" | "id_mismatch" | "no_bot" | "deleted";
export type BotRowSkip = { key: string; reason: BotRowSkipReason };

/** What `parseBotRows` reads out of the account settings rows. */
export type BotRegistryParse = {
  /** Live bots, oldest first (then by id). */
  bots: BotSummary[];
  /** Deleted bots: their ids stay taken for good. */
  deleted: Array<{ id: BotId; deletedAt: string; /** A deleted CTO's: its project has none now. */ project?: BotProjectNote }>;
  /** Rows left out, for a log line or a diagnostics view. */
  skipped: BotRowSkip[];
  /**
   * The account's pins (`bots.pins`), in order, without scouts that are gone.
   * Absent from an older brain's answer: none pinned.
   */
  pins?: string[];
  /**
   * CTO ids that stand for another live CTO: a renamed repository has one CTO
   * (the oldest), and the id of each of its other addresses names it. A CTO
   * made at one of those addresses is left out of `bots`. Absent: none.
   */
  merged?: Record<BotId, BotId>;
};

/* ── Limits ── */

/** Live bots one account may have (deleted ones do not count). */
export const BOTS_MAX_PER_ACCOUNT = 50;
/** Bots that bots may make per account per day, only when the person asked for it in that chat. */
export const BOTS_MADE_BY_BOTS_PER_DAY = 25;
/** A bot name's length, in characters. */
export const BOT_NAME_MAX_CHARS = 60;
/** An ask passed from bot to bot this many times is refused (`hops`). */
export const BOT_ASK_MAX_HOPS = 3;
/** Asks one bot may receive per day, from every chat and bot together. */
export const BOT_ASKS_PER_BOT_PER_DAY = 200;
/** One ask's text, in characters. */
export const BOT_ASK_MAX_TEXT_CHARS = 20_000;

/* ── Calls to a bot's home ── */

/**
 * The machine a bot call goes to: `THIS_MACHINE_ID` for this computer, or a
 * remote runtime target id (the same shape as `PersonalChatMachineTarget`).
 * A cloud home's computer is named by its target id when it is connected;
 * `cloudInstanceId` lets the bridge wake it, or send through the account's
 * queue when it rests. Required on every call: a bot's chat and memory live
 * on its home only (CLAUDE.md, "Built for remote machines").
 */
export type BotMachineTarget = { machineId: string; cloudInstanceId?: string | null };

/**
 * What `bots.call` can ask a bot's home. The CTO's methods, each taking the
 * bot, plus `ask` (another chat or bot asks it something) and
 * `computerView` (what the bot already has open; starts nothing).
 * `chat.<method>` reaches the bot's chat session (`chat.send`, `chat.getTranscript`, …).
 */
export type BotsCallMethod =
  | "ensureSession"
  | "getState"
  | "updateIdentity"
  | "getMemory"
  | "updateNotes"
  | "updateOpenWork"
  | "getSkill"
  | "writeSkill"
  | "deleteSkill"
  | "undoLearned"
  | "searchMemoryArchive"
  | "recallArchivedNote"
  | "refreshContext"
  | "previewSystemPrompt"
  | "getNeeds"
  | "getAttention"
  | "adoptAccountCopy"
  | "flushAccountCopy"
  | "ask"
  | "computerView"
  | `chat.${string}`;

export type BotsCallRequest = { botId: BotId; method: BotsCallMethod; args?: unknown };

/**
 * What `bots.call({ method: "chat.send" })` answers instead of the home's own
 * send result when the scout's DAEX Cloud computer rests: the account's queue
 * kept the message and wakes the computer (or makes a new one), which sends
 * it. Never "asleep" on screen: the message is on its way.
 */
/**
 * `window.ade.bots.onChatEvent`'s subscribe, as main answers it: `live` while
 * the home's brain pushes the scout's chat events; `unsupported` when there is
 * no push now. Only `older_home` (a DAEX without the push) sends the window
 * back to its backed-off read; the others try the push again later.
 */
export type BotChatEventSubscribeResult =
  | { state: "live"; subscriptionId: string }
  | { state: "unsupported"; reason: BotChatPushUnsupportedReason };

export type BotChatPushUnsupportedReason = "invalid" | "not_connected" | "older_home" | "failed" | "closed";

/** What `onChatEvent` tells its caller besides events: the push is live, or it ended or never started (with why). */
export type BotChatPushState = "live" | "unsupported" | "ended";

/**
 * One pushed event of a scout's chat (`bots.subscribeChatEvents` on its home):
 * the chat envelope `chat.streamEvents` would have returned, its cursor in the
 * scout's event buffer and that buffer's epoch. The stream's first payload is
 * a mark with no envelope: where it starts. A window that reconnects reads
 * what it missed with `chat.streamEvents` from its last cursor, when the epoch
 * is the same.
 */
export type BotChatPushPayload = { cursor: number; epoch: string; envelope: Record<string, unknown> | null };

export type BotQueuedSend = {
  queued: true;
  messageId: string;
  wake: { state: "awake" | "waking" | "launching" | "moving"; launchId: string | null };
};

/** The account's queue took it. A message that joined a running turn answers `queued` too, with a `steerId` and no `messageId`. */
export function isBotQueuedSend(value: unknown): value is BotQueuedSend {
  return Boolean(value) && typeof value === "object" && (value as { queued?: unknown }).queued === true
    && typeof (value as { messageId?: unknown }).messageId === "string";
}

/**
 * `bots.call({ method: "ask" })`: a chat, a bot or a terminal CLI asks a bot
 * something. The bot gets it as a queued turn sent by `from` (never as the
 * person), and its answer is delivered into `replyTo` when that turn settles.
 * `replyTo` null: nobody waits (`daex bots ask` without `--wait` from a
 * terminal, or a send that wants no answer).
 */
export type BotAskArgs = {
  botId: BotId;
  text: string;
  /** The asker's id for this ask: one ask, one answer, however often it is resent. */
  requestId: string;
  /** How many asks this one is from a person's own message: 0 from a chat the person typed in. */
  hops: number;
  from: {
    kind: "chat" | "bot" | "cli";
    sessionId: string | null;
    machineKey: string;
    botId?: BotId;
    title?: string;
  };
  replyTo: { machineKey: string; sessionId: string; wakeToken: string } | null;
};

/**
 * - `hops`: passed on more than `BOT_ASK_MAX_HOPS` times.
 * - `unknown_bot` / `deleted`: no such bot on the account (or it was deleted).
 * - `home_offline`: its home is one of the person's computers and it is off.
 *   A cloud home never answers this: the account's queue keeps the ask and wakes it.
 * - `rate_limited`: `BOT_ASKS_PER_BOT_PER_DAY`.
 * - `self`: a bot asked itself.
 */
export type BotAskRefusalCode = "hops" | "unknown_bot" | "deleted" | "home_offline" | "rate_limited" | "self";
export type BotAskResult =
  | { accepted: true; requestId: string; delivery: "live" | "queued_cloud" }
  | { accepted: false; code: BotAskRefusalCode; message: string };

/**
 * Events on `IPC.botsEvent`: the registry changed (read it again with
 * `bots.list`), or one bot's status changed on its home.
 */
export type BotEvent =
  | { kind: "registry" }
  | { kind: "status"; botId: BotId; status: BotStatus };
