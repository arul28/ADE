/**
 * A project's display name (`project.setDisplayName` / `project.readDisplayNames`).
 * See `main/services/projects/desktopProjectNames.ts`.
 */

/** Shared names by repository scope (`repo:<host>/<owner>/<name>`), and this computer's own names by folder. */
export type ProjectDisplayNames = {
  byScope: Record<string, string>;
  byRoot: Record<string, string>;
};

export type ProjectDisplayNameSetArgs = {
  /** An empty name clears it: the folder's name shows again. */
  name: string;
  /** The folder, when the copy is on this computer. */
  rootPath?: string | null;
  /** The copy's origin, when it is on another computer. */
  gitOriginUrl?: string | null;
};

export type ProjectDisplayNameSetResult = {
  /** `account`: every computer of the account shows it. `this-computer`: only this one. */
  saved: "account" | "this-computer";
  /** The name now, or null for the folder's name. */
  name: string | null;
  /** Why a project with a repository was saved on this computer only. */
  accountProblem?: string;
};
