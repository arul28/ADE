// The macOS 26 app icon. macOS 26 draws an app whose icon is only an `.icns`
// as a "legacy" icon: the art shrunk inside a grey rounded frame, in the Dock,
// Finder and the About panel. An app gets a full-size icon from an asset
// catalog (`Contents/Resources/Assets.car`) named by `CFBundleIconName`.
//
// The catalogs are compiled once, on a Mac with Xcode 26 or newer, by
// `npm run build:mac-icons` (scripts/build-mac-icons.mjs), and checked in
// beside their Icon Composer source: `build/icon.icon` -> `build/icon.car`,
// `build/icon.beta.icon` -> `build/icon.beta.car`, ... Each `.car` has a
// `<name>.car.source-sha256` holding the hash of the `.icon` it came from.
// actool does not run in the release build: its asset catalog agent crashes
// at random on GitHub's macos-15 runners ("The tool closed the connection
// (AssetCatalogAgent-AssetRuntime)"), and some runners fail every time.
//
// afterPack copies the catalog beside the configured `.icns` (`build/icon.icns`
// -> `build/icon.car`, `build/icon.beta.icns` -> `build/icon.beta.car`, ...)
// into the app as `Assets.car` and sets `CFBundleIconName`. `CFBundleIconFile`
// (`icon.icns`) stays as it is, so macOS 15 and older keep showing the curated
// `.icns`. The catalog targets macOS 26 only, like electron-builder's own
// `.icon` support. A catalog whose source hash no longer matches its `.icon`
// is stale; `npm run check:mac-icons` (CI, any OS) fails on it.
//
// Why not electron-builder's `mac.icon: "*.icon"` (26.15.3)? It replaces
// `icon.icns` with actool's rendering of the `.icon`, and it fails every Mac
// build whose selected Xcode is older than 26.
//
// ADE_MAC_ICON_COMPOSER: `required` fails the build when the catalog is
// missing or stale, `off` skips it. Unset, it is required when the build signs
// (CSC_LINK or CSC_NAME, every release build) and a warning otherwise.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const ICON_NAME = "AppIcon";
const MIN_ACTOOL_MAJOR = 26;

function iconComposerMode(env = process.env) {
  const value = String(env.ADE_MAC_ICON_COMPOSER || "").trim().toLowerCase();
  if (value === "off" || value === "required") return value;
  return env.CSC_LINK || env.CSC_NAME ? "required" : "optional";
}

/** The `.icon` package beside the configured `.icns`, or null when there is none. */
function iconComposerSourceFor(configuredIcon, searchDirs) {
  const icns = typeof configuredIcon === "string" && configuredIcon.trim() ? configuredIcon.trim() : "build/icon.icns";
  if (!/\.icns$/i.test(icns)) return null;
  const relative = icns.replace(/\.icns$/i, ".icon");
  for (const dir of searchDirs) {
    const candidate = path.resolve(dir, relative);
    if (fs.existsSync(path.join(candidate, "icon.json"))) return candidate;
  }
  return null;
}

/**
 * The hash of a `.icon` package: every file (but `.DS_Store`) by its relative
 * path, sorted, with JSON line endings as LF so a CRLF checkout hashes the same.
 */
function iconSourceHash(iconDir) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(path.relative(iconDir, full).split(path.sep).join("/"));
    }
  };
  walk(iconDir);
  files.sort();
  const hash = crypto.createHash("sha256");
  for (const relative of files) {
    let bytes = fs.readFileSync(path.join(iconDir, ...relative.split("/")));
    if (/\.json$/i.test(relative)) bytes = Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
    hash.update(relative).update("\0").update(String(bytes.length)).update("\0").update(bytes);
  }
  return hash.digest("hex");
}

/** The checked-in catalog of a `.icon` package and the file with its source hash. */
function catalogPathsFor(iconDir) {
  const base = iconDir.replace(/\.icon$/i, "");
  return { catalog: `${base}.car`, sourceHash: `${base}.car.source-sha256` };
}

/** Why the catalog of `iconDir` cannot be used, or null when it is current. */
function catalogProblem(iconDir) {
  const { catalog, sourceHash } = catalogPathsFor(iconDir);
  const name = path.basename(catalog);
  if (!fs.existsSync(catalog)) return `${name} is missing`;
  if (!fs.existsSync(sourceHash)) return `${path.basename(sourceHash)} is missing`;
  const recorded = fs.readFileSync(sourceHash, "utf8").trim();
  if (recorded !== iconSourceHash(iconDir)) return `${name} is stale: ${path.basename(iconDir)} changed after it was compiled`;
  return null;
}

function actoolMajorVersion(env) {
  const result = spawnSync("/usr/bin/xcrun", ["actool", "--version"], { encoding: "utf8", env, timeout: 60_000 });
  if (result.status !== 0) return null;
  const match = /<key>short-bundle-version<\/key>\s*<string>(\d+)/.exec(`${result.stdout || ""}`);
  return match ? Number(match[1]) : null;
}

function actoolPath(env) {
  const result = spawnSync("/usr/bin/xcrun", ["--find", "actool"], { encoding: "utf8", env, timeout: 60_000 });
  return result.status === 0 ? `${result.stdout || ""}`.trim() || null : null;
}

/**
 * The environment to run an actool 26 or newer with: the selected Xcode's
 * when it is new enough, else the newest `/Applications/Xcode*.app` that is,
 * through DEVELOPER_DIR. Null when there is none.
 */
function findActoolEnv(env = process.env, applicationsDir = "/Applications") {
  const selected = actoolMajorVersion(env);
  if (selected != null && selected >= MIN_ACTOOL_MAJOR) return { env, version: selected, developerDir: env.DEVELOPER_DIR || null };
  let apps = [];
  try {
    apps = fs.readdirSync(applicationsDir).filter((name) => /^Xcode.*\.app$/.test(name));
  } catch {
    return null;
  }
  // Newest first by the number in the name (`Xcode_26.1.app`, `Xcode-27.2.app`); plain `Xcode.app` last.
  const versionOf = (name) => Number(/(\d+(?:\.\d+)?)/.exec(name)?.[1] ?? 0);
  apps.sort((a, b) => versionOf(b) - versionOf(a));
  for (const app of apps) {
    const developerDir = path.join(applicationsDir, app, "Contents", "Developer");
    if (!fs.existsSync(developerDir)) continue;
    const candidateEnv = { ...env, DEVELOPER_DIR: developerDir };
    const version = actoolMajorVersion(candidateEnv);
    if (version != null && version >= MIN_ACTOOL_MAJOR) return { env: candidateEnv, version, developerDir };
  }
  return null;
}

const COMPILE_ATTEMPTS = 3;
const RETRY_PAUSE_MS = 5_000;
const FAILURE_DETAIL_LINES = 25;

/**
 * The end of a failed actool run's output, for the build log. Leaves out the
 * `dyld[pid]: symbol ... missing from root that overrides ...` lines: a crashed
 * asset catalog agent prints dozens of them, and they bury the reason.
 */
function actoolFailureDetail(result) {
  const lines = `${result.stderr || ""}${result.stdout || ""}`
    .split(/\r?\n/)
    .filter((line) => line.trim() && !/^dyld\[\d+\]: /.test(line));
  const detail = lines.slice(-FAILURE_DETAIL_LINES).join("\n");
  const reason = result.error ? `${result.error.message}` : `exit ${result.status}${result.signal ? `, ${result.signal}` : ""}`;
  return { reason, detail };
}

/**
 * Xcode's helper processes from `developerDir` that are alive now (`ibtoold`,
 * the asset catalog agents), as `pid ppid elapsed path` lines, for the log.
 */
function xcodeHelperProcesses(developerDir) {
  if (!developerDir) return [];
  // `/Applications/Xcode_26.3.0.app` can be a link to `Xcode_26.3.app`, the path the processes show.
  let realDir = developerDir;
  try { realDir = fs.realpathSync(developerDir); } catch { /* keep the given path */ }
  const result = spawnSync("/bin/ps", ["-axo", "pid=,ppid=,etime=,comm="], { encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) return [];
  return `${result.stdout || ""}`.split("\n")
    .map((line) => line.trim())
    .filter((line) => (line.includes(developerDir) || line.includes(realDir)) && /\/(ibtoold|AssetCatalogAgent[^/]*)$/.test(line));
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** One actool run in a fresh temp dir: the `Assets.car` bytes, or the failure. */
function compileAssetCatalogOnce(iconPath, toolEnv) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-icon-composer-"));
  try {
    // actool names the app icon after the package: `<ICON_NAME>.icon`.
    const input = path.join(tempDir, `${ICON_NAME}.icon`);
    const output = path.join(tempDir, "out");
    fs.cpSync(iconPath, input, { recursive: true });
    fs.mkdirSync(output);
    const result = spawnSync("/usr/bin/xcrun", [
      "actool", input,
      "--compile", output,
      "--output-format", "human-readable-text",
      "--notices", "--warnings", "--errors",
      "--output-partial-info-plist", path.join(output, "assetcatalog_generated_info.plist"),
      "--app-icon", ICON_NAME,
      "--include-all-app-icons",
      "--enable-on-demand-resources", "NO",
      "--development-region", "en",
      "--target-device", "mac",
      "--minimum-deployment-target", "26.0",
      "--platform", "macosx",
    ], { encoding: "utf8", env: toolEnv, timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 });
    const catalog = path.join(output, "Assets.car");
    if (result.status === 0 && fs.existsSync(catalog)) return { catalog: fs.readFileSync(catalog) };
    return { failure: actoolFailureDetail(result) };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Compiles `iconPath` (a `.icon` package) and returns the `Assets.car` bytes.
 * actool's asset catalog agent can crash ("The tool closed the connection
 * (AssetCatalogAgent-AssetRuntime)"), so a failed run is tried again, up to
 * COMPILE_ATTEMPTS runs, each in a fresh temp dir. Nothing is killed between
 * runs: the agent is a child of Xcode's shared `ibtoold` daemon (its parent is
 * launchd, and other builds on the Mac use it too), not of this process, so
 * nothing proves it is this build's. Each failed run logs which helpers are
 * alive. Throws after the last failed run.
 */
function compileAssetCatalog(iconPath, toolEnv, { developerDir = null, log = console.log } = {}) {
  let failure = null;
  for (let attempt = 1; attempt <= COMPILE_ATTEMPTS; attempt += 1) {
    const outcome = compileAssetCatalogOnce(iconPath, toolEnv);
    if (outcome.catalog) {
      if (attempt > 1) log(`[afterPack] macOS 26 app icon: actool succeeded on try ${attempt} of ${COMPILE_ATTEMPTS}.`);
      return outcome.catalog;
    }
    failure = outcome.failure;
    log(`[afterPack] macOS 26 app icon: actool try ${attempt} of ${COMPILE_ATTEMPTS} failed (${failure.reason}).${failure.detail ? `\n${failure.detail}` : ""}`);
    const helpers = xcodeHelperProcesses(developerDir);
    log(`[afterPack] Xcode helpers alive now (pid ppid elapsed path): ${helpers.length ? `\n${helpers.join("\n")}` : "none"}`);
    if (attempt < COMPILE_ATTEMPTS) pause(RETRY_PAUSE_MS);
  }
  throw new Error(`actool could not compile ${iconPath} in ${COMPILE_ATTEMPTS} tries (last: ${failure.reason}).${failure.detail ? `\n${failure.detail}` : ""}`);
}

/**
 * afterPack (macOS): adds the macOS 26 icon to `appBundlePath`. Returns what
 * it did, or throws when the mode is `required` and it cannot.
 */
function applyMacIconComposerIcon(appBundlePath, {
  configuredIcon,
  searchDirs,
  env = process.env,
  log = console.log,
} = {}) {
  const mode = iconComposerMode(env);
  if (mode === "off") return { applied: false, reason: "ADE_MAC_ICON_COMPOSER=off" };
  const skip = (reason) => {
    if (mode === "required") {
      throw new Error(`[afterPack] The macOS 26 app icon is required for this build, but ${reason}. Set ADE_MAC_ICON_COMPOSER=off to build without it.`);
    }
    log(`[afterPack] Warning: no macOS 26 app icon (${reason}); macOS 26 shows the .icns in a grey frame.`);
    return { applied: false, reason };
  };
  if (process.platform !== "darwin") return skip("plutil runs only on macOS");
  const source = iconComposerSourceFor(configuredIcon, searchDirs);
  if (!source) return skip(`there is no .icon package beside ${configuredIcon || "build/icon.icns"}`);
  const problem = catalogProblem(source);
  if (problem) return skip(`${problem}; run \`npm run build:mac-icons\` on a Mac with Xcode ${MIN_ACTOOL_MAJOR} or newer`);
  const catalog = fs.readFileSync(catalogPathsFor(source).catalog);
  const contents = path.join(appBundlePath, "Contents");
  fs.writeFileSync(path.join(contents, "Resources", "Assets.car"), catalog);
  const plist = spawnSync("/usr/bin/plutil", ["-replace", "CFBundleIconName", "-string", ICON_NAME, path.join(contents, "Info.plist")], { encoding: "utf8" });
  if (plist.status !== 0) {
    throw new Error(`[afterPack] Could not set CFBundleIconName in ${contents}/Info.plist: ${`${plist.stderr || ""}`.trim()}`);
  }
  log(`[afterPack] macOS 26 app icon: ${path.basename(catalogPathsFor(source).catalog)} -> Assets.car`);
  return { applied: true, source };
}

module.exports = {
  applyMacIconComposerIcon,
  catalogPathsFor,
  catalogProblem,
  compileAssetCatalog,
  findActoolEnv,
  iconComposerSourceFor,
  iconSourceHash,
  xcodeActoolPath: actoolPath,
};
