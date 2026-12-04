import path from "node:path";
import { ADE_DIR_NAME, LEGACY_ADE_DIR_NAME, resolveProjectAdeDir, withCurrentAdeDirName } from "./adeDirNames";
import { resolveAdeRuntimeIpcPath } from "./adeRuntimeIpc";

export type AdePathEntryDefinition = {
  relativePath: string;
  kind: "tracked" | "ignored";
  pathType: "file" | "directory";
  notes?: string[];
};

export type AdeLayoutPaths = {
  projectRoot: string;
  adeDir: string;
  sharedConfigPath: string;
  localConfigPath: string;
  secretConfigPath: string;
  ctoDir: string;
  agentsDir: string;
  templatesDir: string;
  workflowsDir: string;
  linearWorkflowsDir: string;
  contextDir: string;
  historyDir: string;
  reflectionsDir: string;
  skillsDir: string;
  cacheDir: string;
  tmpDir: string;
  artifactsDir: string;
  transcriptsDir: string;
  worktreesDir: string;
  secretsDir: string;
  dbPath: string;
  socketPath: string;
  apiKeysPath: string;
  legacyApiKeysPath: string;
  logsDir: string;
  testLogsDir: string;
  packsDir: string;
  logBundlesDir: string;
  chatSessionsDir: string;
  chatTranscriptsDir: string;
  orchestratorCacheDir: string;
  orchestratorContextsDir: string;
  agentContextDir: string;
  agentConfigsDir: string;
  workerPromptsDir: string;
  githubSecretsDir: string;
};

export const ADE_LAYOUT_DEFINITIONS: AdePathEntryDefinition[] = [
  { relativePath: ".gitignore", kind: "tracked", pathType: "file" },
  { relativePath: "cto", kind: "tracked", pathType: "directory" },
  { relativePath: "templates", kind: "tracked", pathType: "directory" },
  { relativePath: "skills", kind: "tracked", pathType: "directory" },
  { relativePath: "workflows", kind: "tracked", pathType: "directory", notes: ["Repo-backed workflow/config files live here when present."] },
  { relativePath: "workflows/linear", kind: "tracked", pathType: "directory", notes: ["Stable Linear workflow definitions are tracked when authored."] },
  { relativePath: "project-icons", kind: "tracked", pathType: "directory", notes: ["Imported project icons are tracked when a shared icon override points at them."] },
  { relativePath: "agents", kind: "ignored", pathType: "directory" },
  { relativePath: "context", kind: "ignored", pathType: "directory" },
  { relativePath: "history", kind: "ignored", pathType: "directory" },
  { relativePath: "reflections", kind: "ignored", pathType: "directory" },
  { relativePath: "local.yaml", kind: "ignored", pathType: "file" },
  { relativePath: "local.secret.yaml", kind: "ignored", pathType: "file" },
  { relativePath: "ade.db", kind: "ignored", pathType: "file" },
  { relativePath: "ade.sock", kind: "ignored", pathType: "file" },
  { relativePath: "artifacts", kind: "ignored", pathType: "directory" },
  { relativePath: "transcripts", kind: "ignored", pathType: "directory" },
  { relativePath: "cache", kind: "ignored", pathType: "directory" },
  { relativePath: "worktrees", kind: "ignored", pathType: "directory" },
  { relativePath: "secrets", kind: "ignored", pathType: "directory" },
];

const _layoutCache = new Map<string, AdeLayoutPaths>();

export function resolveAdeLayout(projectRoot: string): AdeLayoutPaths {
  const cached = _layoutCache.get(projectRoot);
  if (cached) return cached;
  // `.daex`, or `.ade` until the project's folder moves (adeDirNames.ts).
  const adeDir = resolveProjectAdeDir(projectRoot);
  const cacheDir = path.join(adeDir, "cache");
  const tmpDir = path.join(cacheDir, "tmp");
  const artifactsDir = path.join(adeDir, "artifacts");
  const transcriptsDir = path.join(adeDir, "transcripts");
  const worktreesDir = path.join(adeDir, "worktrees");
  const secretsDir = path.join(adeDir, "secrets");
  const logsDir = path.join(transcriptsDir, "logs");
  const orchestratorCacheDir = path.join(cacheDir, "orchestrator");
  const result: AdeLayoutPaths = {
    projectRoot,
    adeDir,
    sharedConfigPath: path.join(adeDir, "ade.yaml"),
    localConfigPath: path.join(adeDir, "local.yaml"),
    secretConfigPath: path.join(adeDir, "local.secret.yaml"),
    ctoDir: path.join(adeDir, "cto"),
    agentsDir: path.join(adeDir, "agents"),
    templatesDir: path.join(adeDir, "templates"),
    workflowsDir: path.join(adeDir, "workflows"),
    linearWorkflowsDir: path.join(adeDir, "workflows", "linear"),
    contextDir: path.join(adeDir, "context"),
    historyDir: path.join(adeDir, "history"),
    reflectionsDir: path.join(adeDir, "reflections"),
    skillsDir: path.join(adeDir, "skills"),
    cacheDir,
    tmpDir,
    artifactsDir,
    transcriptsDir,
    worktreesDir,
    secretsDir,
    dbPath: path.join(adeDir, "ade.db"),
    socketPath: "",
    apiKeysPath: path.join(secretsDir, "api-keys.v1.bin"),
    legacyApiKeysPath: path.join(secretsDir, "api-keys.json"),
    logsDir,
    testLogsDir: path.join(logsDir, "tests"),
    packsDir: path.join(artifactsDir, "packs"),
    logBundlesDir: path.join(artifactsDir, "log-bundles"),
    chatSessionsDir: path.join(cacheDir, "chat-sessions"),
    chatTranscriptsDir: path.join(transcriptsDir, "chat"),
    orchestratorCacheDir,
    orchestratorContextsDir: path.join(orchestratorCacheDir, "contexts"),
    agentContextDir: path.join(orchestratorCacheDir, "agent-context"),
    agentConfigsDir: path.join(orchestratorCacheDir, "agent-configs"),
    workerPromptsDir: path.join(orchestratorCacheDir, "worker-prompts"),
    githubSecretsDir: path.join(secretsDir, "github"),
  };
  // Resolved on first read: on Windows it `realpath`s the project folder,
  // which only the callers that need the socket should pay. A caller after
  // the database or the cache folder of a project whose drive stopped
  // answering must not wait on that drive.
  let socketPath: string | null = null;
  Object.defineProperty(result, "socketPath", {
    enumerable: true,
    get: () => (socketPath ??= resolveAdeRuntimeIpcPath(projectRoot)),
  });
  _layoutCache.set(projectRoot, result);
  return result;
}

/** Forget remembered layouts, after a project's data folder moved (`adeDirMigration.ts`). */
export function forgetResolvedAdeLayouts(): void {
  _layoutCache.clear();
}

/**
 * The empty placeholder files DAEX writes under `.daex/` so git keeps the shared
 * folders, relative to `.daex/` with forward slashes.
 */
export const ADE_TRACKED_PLACEHOLDER_PATHS = ["templates/.gitkeep", "skills/.gitkeep"] as const;

/**
 * The files DAEX itself writes under `.daex/` when it opens a project, that git
 * can show as untracked, with the exact content DAEX writes. A file at one of
 * these paths with other content was changed by a person.
 */
export function adeScaffoldFileContents(): ReadonlyMap<string, string> {
  return new Map<string, string>([
    [".gitignore", buildAdeGitignore()],
    ...ADE_TRACKED_PLACEHOLDER_PATHS.map((relativePath) => [relativePath, ""] as [string, string]),
  ]);
}

/**
 * The data folder's generated `.gitignore`. Keep it stable unless the shared
 * asset allowlist changes: `adeScaffoldFileContents` compares the generated
 * text with the file on disk. The same file serves `.daex/` and `.ade/`.
 */
export function buildAdeGitignore(): string {
  return [
    "# ADE ignores local runtime state by default.",
    "*",
    "",
    "# Shared ADE project config",
    "!.gitignore",
    "",
    "# Shared user-authored ADE assets",
    "!templates/",
    "!templates/**",
    "!skills/",
    "!skills/**",
    "!paths/",
    "!paths/**",
    "!workflows/",
    "!workflows/linear/",
    "!workflows/linear/**",
    "!project-icons/",
    "!project-icons/**",
    "",
  ].join("\n");
}

/**
 * Runtime state under a project's data folder that the Files view, file
 * search and file watchers never touch: databases, sockets, secrets, caches,
 * transcripts, lanes. Relative to the project root, `/`-separated, in the
 * `.daex/` spelling; `isVolatileAdeRuntimePath` also matches `.ade/`
 * (DAEX-TRACKED-ADE). The watcher also skips its noisier folders.
 */
const VOLATILE_ADE_DIRS = ["artifacts", "cache", "secrets", "transcripts", "worktrees"] as const;
const WATCHER_VOLATILE_ADE_DIRS = [...VOLATILE_ADE_DIRS, "agent-configs", "logs", "tmp", "runtime"] as const;
const VOLATILE_ADE_FILES = ["ade.db", "ade.db-shm", "ade.db-wal", "ade.sock", "local.secret.yaml", "work-path-runs.sqlite", "work-path-runs.sqlite-journal"] as const;

export type VolatileAdePathScope = "files" | "watcher";

/** The volatile folders and files, relative to the project root, under both data folder names (for git pathspecs). */
export function volatileAdeRuntimePaths(scope: VolatileAdePathScope = "files"): { dirs: string[]; files: string[] } {
  const dirs = scope === "watcher" ? WATCHER_VOLATILE_ADE_DIRS : VOLATILE_ADE_DIRS;
  const names = [ADE_DIR_NAME, LEGACY_ADE_DIR_NAME];
  return {
    dirs: names.flatMap((name) => dirs.map((dir) => `${name}/${dir}`)),
    files: names.flatMap((name) => VOLATILE_ADE_FILES.map((file) => `${name}/${file}`)),
  };
}

/**
 * Whether a project-relative path (`/`-separated) is one of those runtime
 * paths, under either data folder name. `scope: "watcher"` adds the watcher's
 * noisy folders and every `ade.db-*` file, and leaves `local.secret.yaml`
 * watchable (its edits reload config).
 */
export function isVolatileAdeRuntimePath(relPath: string, scope: VolatileAdePathScope = "files"): boolean {
  const canonical = withCurrentAdeDirName(relPath);
  const prefix = `${ADE_DIR_NAME}/`;
  if (!canonical.startsWith(prefix)) return false;
  const inner = canonical.slice(prefix.length);
  const first = inner.split("/")[0] ?? "";
  const dirs: readonly string[] = scope === "watcher" ? WATCHER_VOLATILE_ADE_DIRS : VOLATILE_ADE_DIRS;
  if (dirs.includes(first)) return true;
  if (scope === "watcher") return inner === "ade.db" || inner === "ade.sock" || inner.startsWith("ade.db-") || inner.startsWith("work-path-runs.sqlite");
  return (VOLATILE_ADE_FILES as readonly string[]).includes(inner);
}
