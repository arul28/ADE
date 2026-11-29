// Where a measurement script may delete and write (rig.mjs RIG_DIR, measure-brain.mjs --dir, make-real-load-copy.mts
// --out): never the real home, a real ADE home, a project one of them knows, or the repo. Checked before the first
// removal. The preload guards are rig-guard-kit.cjs; this is the other job, the scripts' own files.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * A path as the file system names it: symlinks and junctions resolved (for the part that exists), and, on Windows
 * and macOS, case folded, so `C:\Rig` and `c:\rig` are one place.
 */
function canonicalPath(target) {
  let existing = path.resolve(target);
  const missing = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  let real = existing;
  try { real = fs.realpathSync.native(existing); } catch { /* keep the resolved path */ }
  const full = path.join(real, ...missing);
  return process.platform === "win32" || process.platform === "darwin" ? full.toLowerCase() : full;
}

/** One path is the other or inside it (both canonical). */
function pathsOverlap(a, b) {
  const inside = (child, parent) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
  return a === b || inside(a, b) || inside(b, a);
}

// The channel homes by the product's names. Keep in step with `adeHomeForChannel`
// (apps/ade-cli/src/services/projects/machineLayout.ts) and the old Beta home in syncHostSingleton.ts: `~/.ade`
// (Stable, and Beta as an update track), `~/.ade-alpha`, the removed Beta package's `~/.ade-beta`. A `.cjs` cannot
// read that TypeScript, so `realAdeHomes` also takes every `~/.ade*` folder on disk: a channel added later, a dev
// machine's home or a backup of one is covered before this list learns its name.
const CHANNEL_HOME_NAMES = [".ade", ".ade-alpha", ".ade-beta"];

/** Every real ADE home on this computer: the channel homes, any other `~/.ade*` folder, and the caller's `ADE_HOME`. */
function realAdeHomes(env = process.env) {
  const home = os.homedir();
  const names = new Set(CHANNEL_HOME_NAMES);
  try {
    for (const entry of fs.readdirSync(home, { withFileTypes: true })) {
      if (/^\.ade/i.test(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())) names.add(entry.name);
    }
  } catch { /* an unreadable home: the named channels still count */ }
  const homes = [...names].map((name) => [path.join(home, name), `~/${name}`]);
  const adeHome = String(env.ADE_HOME ?? "").trim();
  if (adeHome) homes.push([path.resolve(adeHome), `ADE_HOME (${adeHome})`]);
  return homes;
}

function registeredProjectRoots(adeHome) {
  try {
    const registry = JSON.parse(fs.readFileSync(path.join(adeHome, "projects.json"), "utf8"));
    return (Array.isArray(registry?.projects) ? registry.projects : []).map((project) => project?.rootPath).filter((root) => typeof root === "string" && root);
  } catch {
    return [];
  }
}

/**
 * Throws unless `target` is a path a measurement script may delete and write: it must not be or contain the real home,
 * nor overlap (be, contain or lie inside) any real ADE home (`realAdeHomes`), any project registered in one of their
 * `projects.json`, or any of `extra` (`[path, label]`: the repo worktree, a copy's source). By canonical paths.
 * `env` is the caller's environment as it started (its `ADE_HOME`), before any script scrubs `ADE_*`.
 */
function assertScratchPath(target, { label = "the scratch path", extra = [], env = process.env } = {}) {
  const scratch = canonicalPath(target);
  const home = canonicalPath(os.homedir());
  if (scratch === home || home.startsWith(scratch.endsWith(path.sep) ? scratch : scratch + path.sep)) {
    throw new Error(`${label} ${target} is or contains the real home; refusing to delete or write anything`);
  }
  const homes = realAdeHomes(env);
  const forbidden = [
    ...homes,
    ...homes.flatMap(([adeHome, name]) => registeredProjectRoots(adeHome).map((root) => [root, `the project ${root} registered in ${name}`])),
    ...extra,
  ];
  for (const [place, placeLabel] of forbidden) {
    if (pathsOverlap(scratch, canonicalPath(place))) throw new Error(`${label} ${target} overlaps ${placeLabel}; refusing to delete or write anything`);
  }
}

module.exports = { canonicalPath, pathsOverlap, realAdeHomes, assertScratchPath };
