/**
 * DAEX Scouts: how a scout's own `daex` commands find the bots scope.
 *
 * A scout's chat runs with the bots scope's state folder as its project root
 * (`ADE_PROJECT_ROOT`), and the CLI's first step is `projects.add(<root>)`.
 * That folder is no project: the brain answers `BOTS_SCOPE_PROJECT_ID` for it
 * and registers nothing, and calls with that id go to the bots scope's runtime
 * (`multiProjectRpcServer.ts`, `routeBotsScopeCall`). Pure helpers, kept apart
 * so the routing reads the same everywhere.
 */
import fs from "node:fs";
import path from "node:path";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { samePathOnPlatform } from "../../../../desktop/src/shared/pathContainment";

// The bots scope's id lives with the screen pin that addresses it (`shared/botScreen.ts`).
export { BOTS_SCOPE_PROJECT_ID } from "../../../../desktop/src/shared/botScreen";

function realOrResolved(candidate: string): string {
  const resolved = path.resolve(candidate);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

/**
 * True when `rootPath` is the bots scope's state folder: compared after
 * resolving it (a trailing slash, `..`) and following links on both sides, so
 * `~/.daex/bots/state` and `~/.ade/bots/state` linked to it are the same
 * folder, and a different folder never matches.
 */
export function isBotsScopeRoot(rootPath: string, stateRoot: string): boolean {
  const asked = rootPath.trim();
  const own = stateRoot.trim();
  if (!asked || !own) return false;
  if (samePathOnPlatform(path.resolve(asked), path.resolve(own))) return true;
  return samePathOnPlatform(realOrResolved(asked), realOrResolved(own));
}

/** `run_ade_action` domains that act on a project's lanes, Git, pull requests or tests. */
const PROJECT_ONLY_DOMAINS = new Set(["lane", "lane_share", "git", "diff", "conflicts", "pr", "tests", "remote_work"]);

/** Dedicated tools that do the same. */
const PROJECT_ONLY_TOOLS = new Set([
  "create_lane",
  "merge_lane",
  "import_lane",
  "rebase_lane",
  "get_lane_status",
  "list_lanes",
  "get_lane_conflict_state",
  "rebase_continue",
  "rebase_abort",
  "run_tests",
  "commit_changes",
  "create_pr_from_lane",
  "get_pr_health",
  "prs_list_open",
  "link_computer_use_artifacts_to_pr",
]);

function isProjectOnlyTool(name: string): boolean {
  return PROJECT_ONLY_TOOLS.has(name) || name.startsWith("git_") || name.startsWith("pr_");
}

/**
 * The refusal for a command that needs a project, made in the bots scope; null
 * for everything else. A scout has no repository of its own: it starts a lane
 * in a project (its createLane tool), and that lane's chat does the Git and PR
 * work.
 */
export function botsScopeProjectCommandRefusal(method: string, params: Record<string, unknown>): string | null {
  if (method !== "ade/actions/call") return null;
  const name = typeof params.name === "string" ? params.name : "";
  const envelope = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
    ? params.arguments as Record<string, unknown>
    : null;
  const domain = name === "run_ade_action" && typeof envelope?.domain === "string" ? envelope.domain : null;
  const what = domain ? `${domain}.${typeof envelope?.action === "string" ? envelope.action : "?"}` : name;
  if (domain ? !PROJECT_ONLY_DOMAINS.has(domain) : !isProjectOnlyTool(name)) return null;
  return `${what} needs a project, and a ${BRAND.BOT_NOUN} has no repository of its own. `
    + `Start a lane in the project instead (your createLane tool); that lane's chat does the lane, Git, PR and test work.`;
}

/**
 * What the person's own client (no chat, the trusted role; this computer's
 * DAEX or another of their computers over its paired link) may do in the bots
 * scope: watch a scout's screen and stop it. Starting it, opening apps on it,
 * driving it and recording it stay the scout's own (`daex screen` in its
 * chat).
 */
const PERSON_SCREEN_ACTIONS = new Set(["getStatus", "recheckPermissions", "listWindows", "startStream", "stopStream", "screenshot", "stop"]);
/** Of those, the reads that may ask about the computer with no scout named. */
const PERSON_SCREEN_LANE_FREE = new Set(["getStatus", "recheckPermissions", "listWindows"]);

/**
 * Why the person's client may not run this `run_ade_action` in the bots
 * scope, or null when it may. `hostsScout` says whether a scout lives in this
 * bots scope; the screen a call names must be one of theirs.
 */
export function botsScopePersonScreenRefusal(
  envelope: Record<string, unknown> | null,
  hostsScout: (botId: string) => boolean,
): string | null {
  const domain = typeof envelope?.domain === "string" ? envelope.domain : "";
  const action = typeof envelope?.action === "string" ? envelope.action : "";
  if (domain !== "mac_desktop" || !PERSON_SCREEN_ACTIONS.has(action)) {
    return `In the ${BRAND.BOTS_NAME} scope you can watch a ${BRAND.BOT_NOUN}'s screen and stop it; `
      + `${domain || "that"}${action ? `.${action}` : ""} is the ${BRAND.BOT_NOUN}'s own to do.`;
  }
  const args = envelope?.args && typeof envelope.args === "object" && !Array.isArray(envelope.args)
    ? envelope.args as Record<string, unknown>
    : {};
  const owner = typeof args.laneId === "string" ? args.laneId.trim() : "";
  if (!owner) return PERSON_SCREEN_LANE_FREE.has(action) ? null : `mac_desktop.${action} needs the ${BRAND.BOT_NOUN}'s id as its laneId.`;
  return hostsScout(owner) ? null : `No ${BRAND.BOT_NOUN} with that id lives on this computer.`;
}

/**
 * A scout as the owner of its own screen (`daex screen`), for the bots scope's
 * seat service. A scout's id (`bot_…`, `cto_…`) stands where a lane id stands
 * for a project's screens: one display, one browser profile and one stream per
 * scout, so two scouts on one computer never see or drive each other's.
 */
export type BotSeatOwners = {
  /** The scout a chat acts for: its own chat, its child chats; null for any other chat. */
  ownerOfChat(chatSessionId: string): string | null;
  /** The scout whose own chat this is (not a child's): its turn's end may stop the screen. */
  scoutOfMainChat(chatSessionId: string): string | null;
  /** The scout's working folder (where a screenshot's relative `--out` lands). */
  workspace(botId: string): string | null;
  /** The scout's name, for its display's name and its recordings' captions. */
  name(botId: string): string | null;
};
