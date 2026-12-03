import type { ProductAnalyticsService } from "./productAnalyticsService";

/** One fact per outcome an hour: re-picking the same home is not a new move. */
const CTO_HOME_MOVE_ANALYTICS_DEDUPE_MS = 60 * 60_000;

/**
 * How a move of the CTO to a new home machine went, from that machine:
 * `completed`, it took the CTO another machine left in the account;
 * `kept`, it already held the newest copy (or there was none);
 * `failed`, the account couldn't be read, so the copy is taken later.
 */
export type CtoHomeMoveOutcome = "completed" | "kept" | "failed";

/**
 * Called by the account copy where the move lands. Never the machine, its
 * name, the repository, the notes, the conversation, or the routines.
 */
export function reportCtoHomeMove(
  service: Pick<ProductAnalyticsService, "captureInternal"> | null | undefined,
  outcome: CtoHomeMoveOutcome,
): void {
  service?.captureInternal({
    event: "ade_feature_used",
    surface: "api",
    properties: { feature: "cto", action: "cto_home_move", outcome },
    dedupeKey: `cto_home_move:${outcome}`,
    minimumIntervalMs: CTO_HOME_MOVE_ANALYTICS_DEDUPE_MS,
  });
}

/** One fact an hour: the question is whether people react, not how often. */
const CTO_MESSAGE_REACTION_ANALYTICS_DEDUPE_MS = 60 * 60_000;

/**
 * The person put an emoji on a CTO reply (`chat.reactToMessage`), reported by
 * the brain that stored it. Never the emoji, the message, the chat, or the machine.
 */
export function reportCtoMessageReaction(
  service: Pick<ProductAnalyticsService, "captureInternal"> | null | undefined,
): void {
  service?.captureInternal({
    event: "ade_feature_used",
    surface: "api",
    properties: { feature: "cto", action: "cto_message_reaction", outcome: "completed" },
    dedupeKey: "cto_message_reaction",
    minimumIntervalMs: CTO_MESSAGE_REACTION_ANALYTICS_DEDUPE_MS,
  });
}

/** One fact a day: whether this installation hosts a scout at all, not how many. */
const SCOUT_HOSTED_ANALYTICS_DEDUPE_MS = 24 * 60 * 60_000;

/**
 * A brain's bots scope made a scout's chat ready on this computer (its home).
 * Automatic: no person caused this run of it. Never the scout, its name, its
 * project, its model, or the machine.
 */
export function reportScoutHosted(
  service: Pick<ProductAnalyticsService, "captureInternal"> | null | undefined,
): void {
  service?.captureInternal({
    event: "ade_feature_used",
    surface: "api",
    properties: { feature: "cto", action: "scout_hosted", outcome: "started", mode: "automatic" },
    dedupeKey: "scout_hosted",
    minimumIntervalMs: SCOUT_HOSTED_ANALYTICS_DEDUPE_MS,
  });
}

/** One fact an hour per kind of asker: the question is whether scouts are asked, not how often. */
const SCOUT_ASK_ANALYTICS_DEDUPE_MS = 60 * 60_000;

/**
 * A scout's home accepted an ask (`acceptBotAsk`): from another scout or a
 * chat (an agent: `mode: automatic`) or from a terminal (`daex scouts ask`,
 * `manual`). Never the question, the asker, the scout, or the machine.
 */
export function reportScoutAsk(
  service: Pick<ProductAnalyticsService, "captureInternal"> | null | undefined,
  from: "chat" | "bot" | "cli",
): void {
  const mode = from === "cli" ? "manual" : "automatic";
  service?.captureInternal({
    event: "ade_feature_used",
    surface: "api",
    properties: { feature: "cto", action: "scout_ask", outcome: "completed", mode },
    dedupeKey: `scout_ask:${mode}`,
    minimumIntervalMs: SCOUT_ASK_ANALYTICS_DEDUPE_MS,
  });
}
