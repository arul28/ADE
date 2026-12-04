import type { LaneStart } from "../../../shared/laneStart";
import type { ChatLaunchLaneConfig, LaneLinearIssue } from "../../../shared/types";

/**
 * The lane recipe a "configure-for-chat" dialog hands back. It is the launch's
 * own `ChatLaunchLaneConfig` plus the name, which travels separately on a
 * launch, so a new recipe field cannot be forgotten on one side. Nothing is
 * created here: the composer holds this and the new-lane launch applies it
 * when the chat is sent.
 */
export type NewLaneDraftConfig = ChatLaunchLaneConfig & {
  name: string;
};

/** The lane name a recipe gives, trimmed: "" when it has none (only a start was picked). */
export function laneRecipeName(config: NewLaneDraftConfig | null | undefined): string {
  return config?.name.trim() ?? "";
}

/**
 * A recipe that holds only a start, picked from the composer's start menu:
 * no name, no branch, template or issue. Once that start is the project's
 * default, the recipe adds nothing.
 */
export function isStartOnlyLaneRecipe(config: NewLaneDraftConfig | null | undefined): boolean {
  if (!config || laneRecipeName(config)) return false;
  return Object.keys(config).every((key) => key === "name" || key === "mode" || key === "start");
}

export type CreateLanePrefill = {
  /** Pre-fill the lane name (e.g. dialog-bus `props.name`). */
  name?: string;
  /** Pre-connect a Linear issue. */
  linearIssue?: LaneLinearIssue | null;
  /** Start the form on this start instead of the project's default (the composer's per-draft pick). */
  start?: LaneStart | null;
  /** Pre-fill typed custom branch variables when reopening "More options…" on a draft recipe. */
  branchVars?: Record<string, string> | null;
};
