import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseYaml } from "../shared/lazyPackages";
import type { AgentChatClaudeOutputStyle, AgentChatClaudePlugin } from "../../../shared/types/chat";
import { pathKey, pathsEqual } from "../shared/pathCompare";
import { claudeConfigHome } from "../shared/providerConfigHomes";
import { writeTextAtomic } from "../shared/utils";

const MAX_ANCESTOR_DEPTH = 25;
const MAX_PLUGIN_DEPTH = 6;
const CLAUDE_MANAGED_PLUGIN_DIRS = new Set(["cache", "data", "marketplaces"]);

export const CLAUDE_BUILT_IN_OUTPUT_STYLES: AgentChatClaudeOutputStyle[] = [
  {
    name: "Default",
    source: "builtin",
    description: "Claude Code's default software engineering style.",
  },
  {
    name: "Proactive",
    source: "builtin",
    description: "Claude executes immediately, makes reasonable assumptions, and prefers action over planning.",
  },
  {
    name: "Explanatory",
    source: "builtin",
    description: "Claude includes educational insights while helping with software engineering tasks.",
  },
  {
    name: "Learning",
    source: "builtin",
    description: "Claude collaborates in a learn-by-doing mode and may leave TODO(human) markers.",
  },
];

type OutputStyleFrontmatter = {
  name?: unknown;
  description?: unknown;
};

type ClaudePluginManifest = {
  name?: unknown;
  description?: unknown;
  version?: unknown;
};

type ClaudeSettingsLocal = Record<string, unknown> & {
  outputStyle?: unknown;
  workflowSizeGuideline?: unknown;
  enabledPlugins?: unknown;
};

type ClaudeInstalledPluginEntry = Record<string, unknown> & {
  installPath?: unknown;
  path?: unknown;
  projectPath?: unknown;
  scope?: unknown;
};

function readFrontmatter(markdown: string): Record<string, unknown> {
  if (!markdown.startsWith("---")) return {};
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  try {
    const parsed = parseYaml(match[1] ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function maybeString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function styleKey(value: string): string {
  return value.trim().toLowerCase();
}

function styleNameFromFile(filePath: string): string {
  const base = path.basename(filePath, path.extname(filePath)).replace(/[-_]+/g, " ").trim();
  return base.replace(/\b\w/g, (char) => char.toUpperCase());
}

function realpathOrResolve(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isEnabledPluginSetting(value: unknown): boolean {
  if (value === false || value === null || value === undefined) return false;
  if (isRecord(value) && value.enabled === false) return false;
  return true;
}

function pluginKeyName(pluginKey: string): string {
  return pluginKey.split("@", 1)[0]?.trim().toLowerCase() ?? "";
}

function enabledPluginStateFromFile(filePath: string): Map<string, boolean> {
  const parsed = readJsonObject(filePath);
  const enabledPlugins = isRecord(parsed?.enabledPlugins) ? parsed.enabledPlugins : null;
  const states = new Map<string, boolean>();
  if (!enabledPlugins) return states;
  for (const [key, value] of Object.entries(enabledPlugins)) {
    states.set(key, isEnabledPluginSetting(value));
  }
  return states;
}

function enabledPluginKeysForRoots(roots: string[]): Set<string> {
  const states = new Map<string, boolean>();
  for (const root of [...roots].reverse()) {
    for (const fileName of ["settings.json", "settings.local.json"]) {
      for (const [key, enabled] of enabledPluginStateFromFile(path.join(root, fileName))) {
        states.set(key, enabled);
      }
    }
  }
  return new Set([...states.entries()]
    .filter(([, enabled]) => enabled)
    .map(([key]) => key));
}

function enabledPluginNames(keys: Set<string>): Set<string> {
  return new Set([...keys].map(pluginKeyName).filter(Boolean));
}

function readPluginManifest(pluginRoot: string): ClaudePluginManifest {
  const parsed = readJsonObject(path.join(pluginRoot, ".claude-plugin", "plugin.json"));
  return parsed ?? {};
}

/** A mod is a plugin whose `hooks/hooks.json` names a hooks module. */
function pluginHasHooksModule(pluginRoot: string): boolean {
  const modules = readJsonObject(path.join(pluginRoot, "hooks", "hooks.json"))?.modules;
  return Array.isArray(modules) && modules.some((entry) => typeof entry === "string" && entry.length > 0);
}

function pathsOverlap(left: string, right: string): boolean {
  const leftPath = realpathOrResolve(left);
  const rightPath = realpathOrResolve(right);
  return (
    leftPath === rightPath
    || leftPath.startsWith(`${rightPath}${path.sep}`)
    || rightPath.startsWith(`${leftPath}${path.sep}`)
  );
}

function installedClaudePluginPaths(cwd: string, enabledKeys: Set<string>, enabledNames: Set<string>): string[] {
  const registry = readJsonObject(path.join(claudeConfigHome({ homeDir: os.homedir() }), "plugins", "installed_plugins.json"));
  const plugins = isRecord(registry?.plugins) ? registry.plugins : null;
  if (!plugins) return [];

  const paths: string[] = [];
  for (const [pluginKey, records] of Object.entries(plugins)) {
    if (!enabledKeys.has(pluginKey) && !enabledNames.has(pluginKeyName(pluginKey))) continue;
    if (!Array.isArray(records)) continue;
    for (const record of records) {
      if (!isRecord(record)) continue;
      const entry = record as ClaudeInstalledPluginEntry;
      const installPath = maybeString(entry.installPath) ?? maybeString(entry.path);
      if (!installPath) continue;
      const scope = maybeString(entry.scope) ?? "user";
      const projectPath = maybeString(entry.projectPath);
      const applies = scope === "user"
        || !projectPath
        || pathsOverlap(cwd, projectPath);
      if (!applies) continue;
      if (fs.existsSync(path.join(installPath, ".claude-plugin", "plugin.json"))) {
        paths.push(realpathOrResolve(installPath));
      }
    }
  }
  return paths;
}

function ancestorClaudeRoots(cwd: string): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const home = path.resolve(os.homedir());
  let current = path.resolve(cwd);
  let depth = 0;

  while (depth < MAX_ANCESTOR_DEPTH) {
    const candidate = path.join(current, ".claude");
    if (!seen.has(candidate)) {
      seen.add(candidate);
      roots.push(candidate);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    if (current === home) break;
    current = parent;
    depth += 1;
  }

  return roots;
}

function claudeRootsByPrecedence(cwd: string): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const addRoot = (root: string): void => {
    // Keyed, not raw: Windows reaches the same directory through more than one
    // spelling, and a duplicate root would shadow the tier below it.
    const key = pathKey(root);
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(root);
  };

  // Passed explicitly so that os.homedir() spies reach the shared helper, which
  // imports `homedir` by name.
  const homeDir = os.homedir();
  const userRoot = claudeConfigHome({ homeDir });
  const realHomeRoot = path.join(path.resolve(homeDir), ".claude");
  // A lane normally sits under $HOME, so the ancestor walk reaches ~/.claude and
  // would rank it as a project tier ABOVE the user tier. That is wrong whenever
  // CLAUDE_CONFIG_DIR moved the user tier elsewhere: the stale real ~/.claude
  // would outrank the directory the CLI actually reads.
  const skipRealHomeRoot = !pathsEqual(userRoot, realHomeRoot);

  for (const root of ancestorClaudeRoots(cwd)) {
    if (skipRealHomeRoot && pathsEqual(root, realHomeRoot)) continue;
    addRoot(root);
  }
  addRoot(userRoot);
  return roots;
}

function discoverOutputStyleFiles(
  dir: string,
  source: AgentChatClaudeOutputStyle["source"],
  pluginPath?: string,
): AgentChatClaudeOutputStyle[] {
  if (!fs.existsSync(dir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const styles: AgentChatClaudeOutputStyle[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const filePath = path.join(dir, entry.name);
    let content = "";
    try {
      content = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const frontmatter = readFrontmatter(content) as OutputStyleFrontmatter;
    const name = maybeString(frontmatter.name) ?? styleNameFromFile(filePath);
    if (!name.length) continue;
    styles.push({
      name,
      source,
      filePath,
      ...(pluginPath ? { pluginPath } : {}),
      ...(maybeString(frontmatter.description) ? { description: maybeString(frontmatter.description) } : {}),
    });
  }
  return styles;
}

function discoverPluginRoots(pluginsDir: string): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const visit = (dir: string, depth: number): void => {
    if (depth > MAX_PLUGIN_DEPTH || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    if (fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json"))) {
      const root = realpathOrResolve(dir);
      if (!seen.has(root)) {
        seen.add(root);
        roots.push(root);
      }
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (depth === 0 && CLAUDE_MANAGED_PLUGIN_DIRS.has(entry.name)) continue;
      visit(path.join(dir, entry.name), depth + 1);
    }
  };

  visit(pluginsDir, 0);
  return roots;
}

export function discoverClaudePluginPaths(cwd: string): string[] {
  const roots = claudeRootsByPrecedence(cwd);
  const enabledKeys = enabledPluginKeysForRoots(roots);
  const enabledNames = enabledPluginNames(enabledKeys);
  const pluginPaths: string[] = [];
  const seen = new Set<string>();

  const addPluginPath = (pluginRoot: string): void => {
    const resolved = realpathOrResolve(pluginRoot);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    pluginPaths.push(resolved);
  };

  for (const pluginRoot of installedClaudePluginPaths(cwd, enabledKeys, enabledNames)) {
    addPluginPath(pluginRoot);
  }

  for (const root of roots) {
    for (const pluginRoot of discoverPluginRoots(path.join(root, "plugins"))) {
      addPluginPath(pluginRoot);
    }
  }

  return pluginPaths;
}

export function discoverClaudePlugins(cwd: string): AgentChatClaudePlugin[] {
  return discoverClaudePluginPaths(cwd).map((pluginPath) => {
    const manifest = readPluginManifest(pluginPath);
    return {
      name: maybeString(manifest.name) ?? path.basename(pluginPath),
      path: pluginPath,
      source: "local",
      ...(maybeString(manifest.description) ? { description: maybeString(manifest.description) } : {}),
      ...(maybeString(manifest.version) ? { version: maybeString(manifest.version) } : {}),
      ...(pluginHasHooksModule(pluginPath) ? { isMod: true } : {}),
    };
  });
}

export function discoverClaudeOutputStyles(cwd: string): AgentChatClaudeOutputStyle[] {
  const byName = new Map<string, AgentChatClaudeOutputStyle>();
  const add = (style: AgentChatClaudeOutputStyle): void => {
    const key = styleKey(style.name);
    if (!key || byName.has(key)) return;
    byName.set(key, style);
  };

  for (const style of CLAUDE_BUILT_IN_OUTPUT_STYLES) add(style);

  const roots = claudeRootsByPrecedence(cwd);
  const homeClaudeRoot = claudeConfigHome({ homeDir: os.homedir() });
  const cwdClaudeRoot = path.resolve(cwd, ".claude");
  for (const root of roots) {
    const resolvedRoot = path.resolve(root);
    // Keyed, like the precedence walk: raw comparison mislabels a case-variant
    // root as "project" on the platforms where the two are the same directory.
    const source = pathsEqual(resolvedRoot, cwdClaudeRoot)
      ? "project"
      : pathsEqual(resolvedRoot, homeClaudeRoot) ? "user" : "project";
    for (const style of discoverOutputStyleFiles(path.join(root, "output-styles"), source)) add(style);
  }

  for (const pluginRoot of discoverClaudePluginPaths(cwd)) {
    for (const style of discoverOutputStyleFiles(path.join(pluginRoot, "output-styles"), "plugin", pluginRoot)) {
      add(style);
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

export function resolveClaudeOutputStyle(cwd: string, requestedName: string): AgentChatClaudeOutputStyle | null {
  const requestedKey = styleKey(requestedName);
  if (!requestedKey) return null;
  return discoverClaudeOutputStyles(cwd).find((style) => styleKey(style.name) === requestedKey) ?? null;
}

export function claudeSettingsLocalPath(cwd: string): string {
  return path.join(cwd, ".claude", "settings.local.json");
}

function readClaudeSettingsFile(settingsPath: string): ClaudeSettingsLocal {
  try {
    const raw = fs.readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as ClaudeSettingsLocal
      : {};
  } catch {
    return {};
  }
}

/** {@link readClaudeSettingsFile} without holding the event loop on the read. */
async function readClaudeSettingsFileAsync(settingsPath: string): Promise<ClaudeSettingsLocal> {
  try {
    const parsed = JSON.parse(await fs.promises.readFile(settingsPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as ClaudeSettingsLocal
      : {};
  } catch {
    return {};
  }
}

export function readClaudeSettingsLocal(cwd: string): ClaudeSettingsLocal {
  return readClaudeSettingsFile(claudeSettingsLocalPath(cwd));
}

/**
 * First value for `key` across the same settings files, in the same order, that
 * the Agent SDK itself resolves with `settingSources: ["user", "project", "local"]`:
 * lane `settings.local.json`, lane `settings.json`, each ancestor root, then
 * `~/.claude`. Returns null when no file declares the key.
 *
 * See providerConfigHomes.ts for why absence must stay absent.
 */
function readClaudeSettingsValue(cwd: string, key: string): string | null {
  for (const root of claudeRootsByPrecedence(cwd)) {
    for (const fileName of ["settings.local.json", "settings.json"]) {
      const value = maybeString(readClaudeSettingsFile(path.join(root, fileName))[key]);
      if (value) return value;
    }
  }
  return null;
}

/**
 * {@link readClaudeSettingsValue} for an async caller: the same files in the
 * same order, read without blocking. A chat being created reads these, and a
 * sync read stuck behind an antivirus scan froze the whole brain.
 */
async function readClaudeSettingsValueAsync(cwd: string, key: string): Promise<string | null> {
  for (const root of claudeRootsByPrecedence(cwd)) {
    for (const fileName of ["settings.local.json", "settings.json"]) {
      const value = maybeString((await readClaudeSettingsFileAsync(path.join(root, fileName)))[key]);
      if (value) return value;
    }
  }
  return null;
}

/**
 * The output style the user selected, or null when no settings file names one.
 * Null means "ADE has no opinion" — never "Default", which is a real style that
 * would suppress a globally configured one.
 */
export function readClaudeOutputStyleSelection(cwd: string): string | null {
  return readClaudeSettingsValue(cwd, "outputStyle");
}

/** {@link readClaudeOutputStyleSelection} without blocking, for an async caller. */
export async function readClaudeOutputStyleSelectionAsync(cwd: string): Promise<string | null> {
  return await readClaudeSettingsValueAsync(cwd, "outputStyle");
}

/** The workflow size guideline the user configured, or null when none is set. */
export function readClaudeWorkflowSizeGuideline(cwd: string): string | null {
  return readClaudeSettingsValue(cwd, "workflowSizeGuideline");
}

export function writeClaudeOutputStyleSelection(cwd: string, outputStyle: string): string {
  const settingsPath = claudeSettingsLocalPath(cwd);
  const nextSettings: ClaudeSettingsLocal = {
    ...readClaudeSettingsLocal(cwd),
    outputStyle,
  };
  writeTextAtomic(settingsPath, `${JSON.stringify(nextSettings, null, 2)}\n`);
  return settingsPath;
}
