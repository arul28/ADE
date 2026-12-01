/**
 * A project's display name (`project.setDisplayName` / `project.readDisplayNames`).
 * See `main/services/projects/desktopProjectNames.ts`.
 */

/**
 * Shared names by repository scope (`repo:<host>/<owner>/<name>`), and this
 * computer's own names by folder. A window shows the shared name; for a
 * cleared one the folder's; else this computer's (a name saved here while the
 * account couldn't take it), else the folder's.
 */
export type ProjectDisplayNames = {
  byScope: Record<string, string>;
  byRoot: Record<string, string>;
  /** Scopes whose rows couldn't be read now: the window keeps the name it shows. */
  unreadScopes?: string[];
  /** Scopes whose name someone cleared: final, so the window shows the folder's name, not this computer's. */
  clearedScopes?: string[];
};

export type ProjectDisplayNameSetArgs = {
  /** An empty name clears it: the folder's name shows again. */
  name: string;
  /** The folder, when the copy is on this computer. */
  rootPath?: string | null;
  /** The copy's origin, when it is on another computer. */
  gitOriginUrl?: string | null;
  /** The project's record scope (`repo:…`), when neither a folder nor an origin is at hand. */
  scope?: string | null;
  /**
   * The project left the account ("Remove from all my machines"): its name
   * rows are deleted under every address this computer proved, not set to
   * "no name". `name` is ignored.
   */
  forget?: boolean;
  /** With `forget`: addresses a copy that remains elsewhere still names; their rows stay. */
  keepScopes?: string[];
};

export type ProjectDisplayNameSetResult = {
  /** `account`: every computer of the account shows it. `this-computer`: only this one. */
  saved: "account" | "this-computer";
  /** The name now, or null for the folder's name. */
  name: string | null;
  /** Why a project with a repository was saved on this computer only. */
  accountProblem?: string;
};
