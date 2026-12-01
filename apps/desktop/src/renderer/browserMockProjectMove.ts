/**
 * Browser preview of Rename folder… and Move project… (`MoveProjectDialog`).
 * Fake data only. `?mockProjectMove=<mode>-<case>` turns it on and opens the
 * dialog for a made-up project `~/Projects/fleet`; without the flag nothing
 * here runs.
 *
 * `<mode>` is `rename` or `move`. `<case>`:
 *  - `ready` (default): the checks pass. Files name the old path, Claude Code
 *    and Grok keep history for it.
 *  - `agents`: agents are working, so the checks block it.
 *  - `terminals`: two open terminals will close.
 *  - `taken`: a folder with the new name is already there.
 *  - `error`: the check itself fails.
 *  - `running`: Rename/Move starts and stays at 42 % of the copy.
 *  - `failed`: it stops at "Check the copy"; the original wasn't changed.
 *  - `done`: it finishes.
 */

type Bridge = Record<string, any>;

const HOME = "/Users/me";
const SOURCE_ROOT = `${HOME}/Projects/fleet`;
const PROJECT_NAME = "fleet";
const MB = 1_000_000;
const GB = 1_000_000_000;

const VOLUMES = [
  { mountPath: "/", name: "Macintosh HD", uuid: "mock-internal", freeBytes: 48 * GB, totalBytes: 494 * GB, internal: true, fileSystem: "apfs", caseSensitive: false, suggestedFolder: `${HOME}/Projects` },
  { mountPath: "/Volumes/Dev", name: "Dev", uuid: "mock-dev", freeBytes: 612 * GB, totalBytes: 1000 * GB, internal: false, fileSystem: "apfs", caseSensitive: false, suggestedFolder: "/Volumes/Dev/Projects" },
];

function scenario(): { mode: "rename" | "move"; variant: string } | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("mockProjectMove");
  if (!raw) return null;
  const [mode, variant = "ready"] = raw.split("-");
  return { mode: mode === "move" ? "move" : "rename", variant };
}

const dirname = (value: string) => value.slice(0, value.lastIndexOf("/")) || "/";
const basename = (value: string) => value.slice(value.lastIndexOf("/") + 1);

function preflightFor(variant: string, destinationRoot: string) {
  const sameDrive = !destinationRoot.startsWith("/Volumes/");
  const renaming = dirname(destinationRoot) === dirname(SOURCE_ROOT);
  const checks: Array<Record<string, unknown>> = [
    { id: "destination", status: "ok", title: renaming ? `New name: ${basename(destinationRoot)}` : `New location: ${destinationRoot}` },
    { id: "space", status: "ok", title: "Enough space" },
    { id: "git", status: "ok", title: "Git is ready" },
  ];
  if (variant === "taken") {
    checks[0] = { id: "destination", status: "blocked", title: "The new location can't be used", detail: `There is already a folder at ${destinationRoot}. Pick another place or name.` };
  }
  if (variant === "agents") {
    checks.push({ id: "quiet", status: "blocked", title: "Agents are working in this project", detail: "Wait for them to finish, or stop them, then check again.", items: ["Fix the login redirect (Claude)", "Update the README (Codex)"] });
  } else if (variant === "terminals") {
    checks.push({ id: "quiet", status: "warning", title: "Open terminals will close", detail: "The move closes the project, which ends these. Chats are kept.", items: ["zsh — fleet", "npm run dev"] });
  } else {
    checks.push({ id: "quiet", status: "ok", title: "Nothing is running in the project" });
  }
  const notes: Array<Record<string, unknown>> = [];
  if (!sameDrive) {
    notes.push({
      id: "dependencies",
      title: "Dependencies: copy them, or run npm install after",
      detail: "1.4 GB of dependencies. Copy them with the project and nothing needs reinstalling; leave them out and DAEX offers to run npm install in each checkout after the move.",
    });
  }
  notes.push({
    id: "mentions",
    title: "2 files name the old path",
    detail: `DAEX doesn't edit your files. The check agent after the move lists them with the change it would make.\n.vscode/settings.json\nscripts/dev.sh`,
  });
  if (!sameDrive) {
    notes.push({ id: "drive-connected", title: "Keep Dev connected while you work", detail: "With Dev unplugged the project shows as offline, and its agents and scheduled wake-ups wait until it is back." });
  }
  return {
    projectName: PROJECT_NAME,
    sourceRoot: SOURCE_ROOT,
    destinationRoot,
    sourceVolume: VOLUMES[0],
    destinationVolume: sameDrive ? VOLUMES[0] : VOLUMES[1],
    copyBytes: 25.8 * MB,
    dependencyBytes: sameDrive ? 0 : 1.4 * GB,
    sameDrive,
    canCopyDependencies: true,
    laneCount: renaming ? 0 : 2,
    checks,
    canMove: !checks.some((check) => check.status === "blocked"),
    notes,
    agentHistory: [
      { provider: "claude", label: "DAEX chats (Claude)", count: 2, handling: "move", adeOwned: true, detail: "Always moved." },
      { provider: "claude", label: "Claude Code", count: 3, handling: "move", adeOwned: false, detail: "History for this project is filed under the old path." },
      { provider: "grok", label: "Grok", count: 1, handling: "move", adeOwned: false, detail: "History for this project is filed under the old path." },
      { provider: "others", label: "Codex, OpenCode, GitHub Copilot and Muse", count: 0, handling: "nothing", detail: "Their chats keep resuming." },
    ],
  };
}

function recordFor(destinationRoot: string, state: "done" | "failed") {
  const renaming = dirname(destinationRoot) === dirname(SOURCE_ROOT);
  const internal = !destinationRoot.startsWith("/Volumes/");
  return {
    moveId: "mock-move",
    projectName: PROJECT_NAME,
    sourceRoot: SOURCE_ROOT,
    destinationRoot,
    originalParkedAt: state === "done" ? `${SOURCE_ROOT} (${renaming ? `renamed to ${basename(destinationRoot)}` : "moved to Dev"})` : null,
    originalBytes: 25.8 * MB,
    destinationVolumeUuid: internal ? "mock-internal" : "mock-dev",
    destinationVolumeName: internal ? "Macintosh HD" : "Dev",
    destinationInternal: internal,
    startedAt: Date.now() - 4_000,
    finishedAt: Date.now(),
    state,
    ...(state === "failed" ? { failedStep: "verify", error: "The copy didn't match the original: 3 files differ." } : {}),
    cleanup: { choice: "pending" },
    followUps: [],
    problems: [],
  };
}

export function applyBrowserMockProjectMove(bridge: Bridge): void {
  const active = scenario();
  if (!active) return;
  const listeners = new Set<(progress: Record<string, unknown>) => void>();
  const emit = (progress: Record<string, unknown>) => listeners.forEach((listener) => listener(progress));
  const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

  bridge.projectMove = {
    listVolumes: async () => VOLUMES,
    preflight: async ({ destinationRoot }: { destinationRoot: string }) => {
      await wait(500);
      if (active.variant === "error") throw new Error("DAEX couldn't read the project folder. Check that its drive is connected.");
      return preflightFor(active.variant, destinationRoot);
    },
    start: async ({ destinationRoot }: { destinationRoot: string }) => {
      emit({ moveId: "mock-move", step: "prepare", message: "Closing the project" });
      await wait(400);
      emit({ moveId: "mock-move", step: "copy", message: "Copying files", fraction: 0.42 });
      if (active.variant === "running") return new Promise(() => {});
      await wait(400);
      emit({ moveId: "mock-move", step: "verify", message: "Checking the copy" });
      await wait(300);
      if (active.variant === "failed") {
        return { ok: false, record: recordFor(destinationRoot, "failed"), error: "The copy didn't match the original: 3 files differ." };
      }
      return { ok: true, record: recordFor(destinationRoot, "done") };
    },
    status: async () => null,
    attention: async () => ({ records: [], nextReminderAt: null }),
    cleanup: async ({ choice }: { choice: string }) => ({ ...recordFor(SOURCE_ROOT, "done"), cleanup: { choice: choice === "delete" ? "deleted" : choice } }),
    oldCopyChanges: async () => ({ count: 0, newest: null, complete: true }),
    reveal: async () => {},
    chooseFolder: async () => null,
    onProgress: (cb: (progress: Record<string, unknown>) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  // Open the dialog once the app shell (which hosts it) is up.
  window.setTimeout(() => {
    void import("./components/projectMove/ProjectMoveHost").then(({ openMoveProjectDialog }) => {
      openMoveProjectDialog({ projectRoot: SOURCE_ROOT, projectName: PROJECT_NAME, mode: active.mode });
    });
  }, 2_500);
}
