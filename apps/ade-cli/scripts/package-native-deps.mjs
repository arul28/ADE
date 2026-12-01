import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
  isPackageNoticeFile,
  RUNTIME_INLINED_PACKAGES,
  RUNTIME_INLINED_PACKAGE_NOTICE_PATHS,
  shouldCopyPackageEntry,
} from "./native-deps-entry-filter.mjs";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nodeModulesRoot = path.join(packageRoot, "node_modules");
const defaultOutDir = path.join(packageRoot, "dist-static");

function parseArgs(argv) {
  const args = { target: null, outDir: defaultOutDir };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--target") {
      args.target = argv[++i] ?? null;
    } else if (token === "--out-dir") {
      args.outDir = path.resolve(argv[++i] ?? "");
    } else if (token === "--help" || token === "-h") {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  args.target ??= currentTarget();
  validateTarget(args.target);
  return args;
}

function printHelp() {
  process.stdout.write(`Usage: node scripts/package-native-deps.mjs [--target <target>] [--out-dir dist-static]\n`);
}

function currentTarget() {
  const platform = process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "linux" : process.platform;
  const arch = process.arch === "x64" ? "x64" : process.arch === "arm64" ? "arm64" : process.arch;
  return `${platform}-${arch}`;
}

// Every published runtime target is a sync peer: install.sh + `ade connect`
// must ship cr-sqlite so desktop, web, and iOS can replicate against it.
const CRSQLITE_REQUIRED_TARGETS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-x64",
]);

function validateTarget(target) {
  if (!CRSQLITE_REQUIRED_TARGETS.has(target)) {
    throw new Error(
      `Unsupported runtime target '${target}'. Expected ${[...CRSQLITE_REQUIRED_TARGETS].join(", ")}.`,
    );
  }
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

function packagePath(packageName) {
  return path.join(nodeModulesRoot, ...packageName.split("/"));
}

async function readPackageManifest(packageName) {
  const manifestPath = path.join(packagePath(packageName), "package.json");
  if (!(await exists(manifestPath))) return null;
  return await readJson(manifestPath);
}

function isOpenCodePlatformPackage(packageName) {
  return /^@opencode\/cli-(?:darwin|linux|windows)-/.test(packageName);
}

function targetParts(target) {
  const [platform, arch] = target.split("-");
  return { platform, arch };
}

function platformPackageTarget(packageName) {
  const patterns = [
    /^@openai\/codex-(darwin|linux|win32)-(arm64|x64)$/,
    /^@cursor\/sdk-(darwin|linux|win32)-(arm64|x64)$/,
    /^@anthropic-ai\/claude-agent-sdk-(darwin|linux|win32)-(arm64|x64)(?:-musl)?$/,
    /^@opencode\/cli-(darwin|linux|windows)-(arm64|x64)$/,
    /^@esbuild\/(darwin|linux|win32)-(arm64|x64)$/,
    // koffi's native builds, under the Copilot SDK. npm installs the build
    // host's even for another target, so a darwin build leaked into linux.
    /^@koromix\/koffi-(darwin|linux|win32)-(arm64|x64)$/,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(packageName);
    if (match) return { platform: match[1], arch: match[2] };
  }
  return null;
}

function isPackageForOtherTarget(packageName, target) {
  const packageTarget = platformPackageTarget(packageName);
  if (!packageTarget) return false;
  const targetPlatform = packageTarget.platform === "win32" || packageTarget.platform === "windows"
    ? "windows"
    : packageTarget.platform;
  const { platform, arch } = targetParts(target);
  const normalizedTargetPlatform = platform === "win32" ? "windows" : platform;
  return targetPlatform !== normalizedTargetPlatform || packageTarget.arch !== arch;
}

/**
 * A cross-target build (darwin-x64 on an Apple Silicon runner) runs where
 * `npm ci` installed only the host's optional platform packages, so the
 * target's own (`@cursor/sdk-darwin-x64`) is missing. This puts it in
 * node_modules from the exact tarball package-lock.json pins, checked against
 * the lockfile's integrity hash. A package the lockfile does not restrict to
 * the target's os and cpu is never fetched: on the target's own host, npm
 * would have skipped it too. Nor is a package the archive never carries (the
 * agent CLIs fetched into the tools cache): it would be hundreds of megabytes
 * downloaded for nothing.
 */
async function installCrossTargetPackage(packageName, target) {
  const destination = packagePath(packageName);
  if (!shouldCopyPackageEntry(packageName, destination, destination, target)) return false;
  const lock = await readJson(path.join(packageRoot, "package-lock.json"));
  const entry = lock.packages?.[`node_modules/${packageName}`];
  const { platform, arch } = targetParts(target);
  if (!entry?.os?.includes(platform) || !entry?.cpu?.includes(arch)) return false;
  if (!entry.resolved || !entry.integrity) {
    throw new Error(`[package-native-deps] ${packageName} has no resolved URL or integrity in package-lock.json.`);
  }
  const { fetchVerified, unpackLockedTarball } = await import("../../../scripts/release-tools/lockedPackage.mjs");
  await unpackLockedTarball(
    await fetchVerified(entry.resolved, entry.integrity, { attempts: 4 }),
    destination,
    { expect: { name: packageName, version: entry.version } },
  );
  process.stderr.write(`[package-native-deps] Added ${packageName}@${entry.version} for ${target} from package-lock.json.\n`);
  return true;
}

async function collectRuntimePackages(target) {
  const rootManifest = await readJson(path.join(packageRoot, "package.json"));
  const crossTarget = target !== currentTarget();
  const platformCursorPackage = `@cursor/sdk-${target}`;
  const queue = [
    ...Object.keys(rootManifest.dependencies ?? {}),
    platformCursorPackage,
  ];
  const visited = new Set();
  const packages = [];

  while (queue.length > 0) {
    const packageName = queue.shift();
    if (!packageName || visited.has(packageName)) continue;
    if (isOpenCodePlatformPackage(packageName)) continue;
    if (isPackageForOtherTarget(packageName, target)) continue;
    visited.add(packageName);
    let manifest = await readPackageManifest(packageName);
    if (!manifest && crossTarget && await installCrossTargetPackage(packageName, target)) {
      manifest = await readPackageManifest(packageName);
    }
    if (!manifest) continue;
    packages.push(packageName);

    const deps = {
      ...(manifest.dependencies ?? {}),
      ...(manifest.optionalDependencies ?? {}),
    };
    for (const dependencyName of Object.keys(deps)) {
      if (dependencyName.startsWith("@cursor/sdk-") && dependencyName !== platformCursorPackage) {
        continue;
      }
      if (isOpenCodePlatformPackage(dependencyName)) {
        continue;
      }
      if (isPackageForOtherTarget(dependencyName, target)) {
        continue;
      }
      if (!visited.has(dependencyName)) queue.push(dependencyName);
    }
  }

  return packages.sort((a, b) => a.localeCompare(b));
}

async function copyPackage(packageName, destinationRoot, target) {
  const source = packagePath(packageName);
  if (!(await exists(source))) return false;
  const destination = path.join(destinationRoot, "node_modules", ...packageName.split("/"));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.rm(destination, { recursive: true, force: true });
  await fs.cp(source, destination, {
    recursive: true,
    filter: (entry) => {
      const normalized = entry.split(path.sep).join("/");
      return !normalized.endsWith(".map")
        && shouldCopyPackageEntry(packageName, source, entry, target);
    },
  });
  return true;
}

async function copyInlinedPackageNotices(bundleRoot, packageName) {
  const sourceRoot = packagePath(packageName);
  const destinationRoot = path.join(bundleRoot, "third-party-notices", ...packageName.split("/"));
  const expectedNoticePath = RUNTIME_INLINED_PACKAGE_NOTICE_PATHS.get(packageName);
  let copied = 0;

  async function visit(current) {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const source = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(source);
        continue;
      }
      if (!entry.isFile()) continue;
      const relative = path.relative(sourceRoot, source).split(path.sep).join("/");
      if (!isPackageNoticeFile(relative)) continue;
      const destination = path.join(destinationRoot, ...relative.split("/"));
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(source, destination);
      copied += 1;
    }
  }

  await visit(sourceRoot);
  const expectedNoticeMissing = expectedNoticePath
    ? !(await exists(path.join(bundleRoot, ...expectedNoticePath.split("/"))))
    : false;
  if (copied === 0 || expectedNoticeMissing) {
    throw new Error(
      `[package-native-deps] inlined package ${packageName} has no required license notice at ` +
        `${expectedNoticePath ?? "a license/notice file"}. Refusing to publish bundled code without its notice.`,
    );
  }
  return copied;
}

async function writeManifest(bundleRoot, target, packages, inlinedPackages) {
  const manifest = {
    target,
    createdAt: new Date().toISOString(),
    packages,
    inlinedPackages,
  };
  await fs.writeFile(path.join(bundleRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function crsqliteExtensionFileName(target) {
  const { platform } = targetParts(target);
  if (platform === "darwin") return "crsqlite.dylib";
  if (platform === "linux") return "crsqlite.so";
  if (platform === "win32") return "crsqlite.dll";
  throw new Error(`No cr-sqlite extension filename mapping for platform '${platform}' (target ${target}).`);
}

async function copyCrsqliteExtension(bundleRoot, target) {
  // The brain (this runtime) is the default sync host and needs cr-sqlite to
  // run CRDT replication to paired peers. The desktop app bundle ships it, but
  // the static/headless install only gets this native tarball — so without
  // copying it here the installed brain has no CRR engine and every write to a
  // CRR table crashes on crsql_internal_sync_bit. Mirror the desktop vendor
  // layout (vendor/crsqlite/<target>/) so crsqliteExtension.ts resolves it from
  // <ADE_HOME>/runtime/<target>/.
  const fileName = crsqliteExtensionFileName(target);
  const source = path.join(packageRoot, "..", "desktop", "vendor", "crsqlite", target, fileName);
  if (!(await exists(source))) {
    throw new Error(
      `[package-native-deps] no cr-sqlite extension vendored for required target ${target} (${source}); ` +
        `the installed brain would crash on every CRR write. Add crsqlite for this target under ` +
        `apps/desktop/vendor/crsqlite/${target}/.`,
    );
  }
  const destination = path.join(bundleRoot, "vendor", "crsqlite", target, fileName);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(source, destination);
  return true;
}

/**
 * The Linux lane-screen helper, built by apps/desktop/scripts/
 * build-linux-desktop-driver.mjs. A Linux machine runs the headless brain only,
 * so this archive is how the helper reaches it (`<runtime>/native/
 * ade-desktop-driver`, which resolveLinuxDesktopDriverBinary looks for). The
 * release build sets ADE_REQUIRE_LINUX_DESKTOP_DRIVER=1 so a missing helper
 * fails the job; a local package without Rust skips it with a warning.
 */
async function copyLinuxDesktopDriver(bundleRoot, target) {
  if (!target.startsWith("linux-")) return false;
  const source = path.join(packageRoot, "..", "desktop", "resources", "native", target, "ade-desktop-driver");
  if (!(await exists(source))) {
    const message = `no Linux desktop driver built for ${target} (${source}); run node apps/desktop/scripts/build-linux-desktop-driver.mjs --target ${target}`;
    if (process.env.ADE_REQUIRE_LINUX_DESKTOP_DRIVER === "1") throw new Error(message);
    process.stderr.write(`[package-native-deps] warning: ${message}. Lane screens will be unavailable on this runtime.\n`);
    return false;
  }
  const destination = path.join(bundleRoot, "native", "ade-desktop-driver");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(source, destination);
  await fs.chmod(destination, 0o755);
  return true;
}

/**
 * The macOS helpers a standalone brain spawns itself: the simulator helper
 * (iOS simulators, the phone viewer), the demo engine and the lane-screen
 * driver. Built by apps/desktop/scripts/build-sim-helper.mjs,
 * build-ade-media.mjs and build-mac-desktop-driver.mjs into
 * apps/desktop/resources/native. `ade brain update` installs this archive at
 * <ADE_RUNTIME_ROOT>, and the brain looks in <ADE_RUNTIME_ROOT>/native first
 * (nativeHelperPaths.standaloneNativeHelperCandidates), so it runs a helper
 * of its own build even when ADE.app is older or missing. The driver is what
 * gives a DAEX Cloud Mac (no app there) its `daex screen`; on a person's Mac
 * the app's signed copy is used first, so the grants a person gave the app
 * still apply.
 *
 * The release build sets ADE_REQUIRE_DARWIN_NATIVE_HELPERS=1 so a missing
 * helper fails the job; a local package without Swift skips with a warning.
 */
const DARWIN_RUNTIME_NATIVE_HELPERS = {
  "ade-sim-helper": "npm --prefix apps/desktop run build:sim-helper",
  "ade-media": "npm --prefix apps/desktop run build:ade-media",
  "ade-desktop-driver": "node apps/desktop/scripts/build-mac-desktop-driver.mjs",
};

async function copyDarwinNativeHelpers(bundleRoot, target) {
  if (!target.startsWith("darwin-")) return [];
  const copied = [];
  for (const [name, buildCommand] of Object.entries(DARWIN_RUNTIME_NATIVE_HELPERS)) {
    const source = path.join(packageRoot, "..", "desktop", "resources", "native", name);
    if (!(await exists(source))) {
      const message = `no ${name} built for ${target} (${source}); run ${buildCommand}`;
      if (process.env.ADE_REQUIRE_DARWIN_NATIVE_HELPERS === "1") throw new Error(message);
      process.stderr.write(`[package-native-deps] warning: ${message}. A standalone brain will use the installed ADE app's copy.\n`);
      continue;
    }
    const destination = path.join(bundleRoot, "native", name);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(source, destination);
    await fs.chmod(destination, 0o755);
    copied.push(name);
  }
  return copied;
}

/**
 * The DAEX Cloud Mac's drive scripts (infra/ade-cloud-mac/drive), at
 * <ADE_RUNTIME_ROOT>/cloud-mac. A cloud Mac's drive keeps the scripts its
 * template was built with; a brain that starts there brings them to its own
 * build's (cloudMacDriveScripts.ts), so a drive gets new boot, update and
 * screen steps with the release, without a new template.
 */
async function copyCloudMacDriveScripts(bundleRoot, target) {
  if (!target.startsWith("darwin-")) return;
  const source = path.join(packageRoot, "..", "..", "infra", "ade-cloud-mac", "drive");
  if (!(await exists(source))) throw new Error(`Missing the DAEX Cloud Mac drive scripts at ${source}.`);
  const destination = path.join(bundleRoot, "cloud-mac");
  await fs.rm(destination, { recursive: true, force: true });
  await fs.cp(source, destination, { recursive: true, verbatimSymlinks: true });
}

/**
 * The agent skills ADE hands its chats (ADE_AGENT_SKILLS_DIRS), the same tree
 * the desktop app ships as <Resources>/agent-skills. A standalone brain has no
 * app resources, so without this copy its chats got no ADE skills at all; it
 * reads <ADE_RUNTIME_ROOT>/agent-skills first (bootstrap.ts
 * inferAgentSkillsRootForCliEntry), which matches the brain's own version.
 */
async function copyAgentSkills(bundleRoot) {
  const source = path.join(packageRoot, "..", "desktop", "resources", "agent-skills");
  if (!(await exists(source))) {
    throw new Error(`Missing ADE agent skills at ${source}; the standalone brain's chats would get no ADE skills.`);
  }
  const destination = path.join(bundleRoot, "agent-skills");
  await fs.rm(destination, { recursive: true, force: true });
  await fs.cp(source, destination, { recursive: true });
}

/**
 * The scrcpy server the brain pushes to an Android emulator to stream it,
 * with its Apache-2.0 licence, on every target: a standalone brain (a
 * headless Linux VM, a Windows or macOS box with no ADE app) has no app
 * resources to read it from. The brain looks for
 * <ADE_RUNTIME_ROOT>/android/scrcpy-server first (bootstrap.ts,
 * resolveScrcpyServerJarPath) and checks its SHA-256 before each use.
 */
const ANDROID_SCRCPY_FILES = ["scrcpy-server", "scrcpy-LICENSE"];

async function copyAndroidScrcpyServer(bundleRoot) {
  for (const name of ANDROID_SCRCPY_FILES) {
    const source = path.join(packageRoot, "..", "desktop", "resources", "android", name);
    if (!(await exists(source))) {
      throw new Error(`Missing ${source}; a standalone brain could not stream Android emulators without it.`);
    }
    const destination = path.join(bundleRoot, "android", name);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(source, destination);
  }
}

async function chmodRuntimeExecutables(bundleRoot, target) {
  // Provider CLIs are fetched into the pinned tools cache, not launched from
  // this archive. node-pty's macOS helper is the only copied executable here.
  const executablePaths = [];
  if (target.startsWith("darwin-")) {
    executablePaths.push(path.join(bundleRoot, "node_modules", "node-pty", "prebuilds", target, "spawn-helper"));
  }
  for (const executablePath of executablePaths) {
    if (!(await exists(executablePath))) continue;
    const stat = await fs.stat(executablePath);
    await fs.chmod(executablePath, stat.mode | 0o111);
  }
}

async function makeTarGz(sourceDir, outputPath) {
  await fs.rm(outputPath, { force: true });
  const tar = spawn("tar", ["-cf", "-", "-C", sourceDir, "."], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let spawnError = null;
  // Listen before piping: tar can exit and emit "close" while the pipeline is
  // still draining, and a listener attached afterwards never fires, which left
  // the script exiting without its summary.
  const tarClosed = new Promise((resolve) => {
    tar.once("close", (code) => resolve(code));
    tar.once("error", () => resolve(null));
  });
  tar.once("error", (error) => {
    spawnError = error;
    tar.stdout.destroy(error);
  });
  const out = createWriteStream(outputPath, { mode: 0o644 });
  try {
    await pipeline(tar.stdout, createGzip({ level: 9 }), out);
    const exitCode = await tarClosed;
    if (exitCode !== 0) {
      if (spawnError) throw spawnError;
      throw new Error(`tar exited with status ${exitCode}`);
    }
  } catch (error) {
    if (spawnError?.code === "ENOENT") {
      throw new Error("The 'tar' command is required to package native runtime dependencies.");
    }
    throw error;
  }
}

/**
 * The brain loads these plain JavaScript packages from the archive on first
 * use (`lazyPackages.ts`), so the build loads each one from the staged copy.
 * A filter that drops a file they need then fails here, not on a computer:
 * yaml's `dist/doc/` went missing this way and every ADE Cloud image from
 * ade@54 to ade@58 failed its check.
 */
const LAZY_LOADED_PACKAGES = ["yaml", "node-cron", "mp4-muxer"];

function assertLazyPackagesLoad(bundleRoot, copied) {
  const requireFromBundle = createRequire(path.join(bundleRoot, "node_modules", "_"));
  for (const packageName of LAZY_LOADED_PACKAGES) {
    if (!copied.includes(packageName)) continue;
    try {
      requireFromBundle(packageName);
    } catch (error) {
      throw new Error(`The runtime archive's ${packageName} does not load: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const bundleRoot = path.join(args.outDir, `ade-${args.target}.native`);
  await fs.rm(bundleRoot, { recursive: true, force: true });
  await fs.mkdir(bundleRoot, { recursive: true });

  const packageNames = await collectRuntimePackages(args.target);
  const copied = [];
  const inlined = [];
  for (const packageName of packageNames) {
    if (RUNTIME_INLINED_PACKAGES.has(packageName)) {
      await copyInlinedPackageNotices(bundleRoot, packageName);
      inlined.push(packageName);
      continue;
    }
    if (await copyPackage(packageName, bundleRoot, args.target)) {
      copied.push(packageName);
    }
  }
  await copyAgentSkills(bundleRoot);
  await copyCrsqliteExtension(bundleRoot, args.target);
  await copyLinuxDesktopDriver(bundleRoot, args.target);
  await copyDarwinNativeHelpers(bundleRoot, args.target);
  await copyCloudMacDriveScripts(bundleRoot, args.target);
  await copyAndroidScrcpyServer(bundleRoot);
  await chmodRuntimeExecutables(bundleRoot, args.target);
  await writeManifest(bundleRoot, args.target, copied, inlined);
  assertLazyPackagesLoad(bundleRoot, copied);

  const archivePath = path.join(args.outDir, `ade-${args.target}.native.tar.gz`);
  await makeTarGz(bundleRoot, archivePath);
  if (process.env.ADE_KEEP_NATIVE_RUNTIME_STAGING !== "1") {
    await fs.rm(bundleRoot, { recursive: true, force: true });
  }
  process.stdout.write(`${JSON.stringify({
    target: args.target,
    archivePath,
    bundleRoot: process.env.ADE_KEEP_NATIVE_RUNTIME_STAGING === "1" ? bundleRoot : null,
    packages: copied,
  }, null, 2)}\n`);
}

export {
  DARWIN_RUNTIME_NATIVE_HELPERS,
  CRSQLITE_REQUIRED_TARGETS,
  copyCrsqliteExtension,
  crsqliteExtensionFileName,
  currentTarget,
};

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? "")).href) {
  main().catch((error) => {
    process.stderr.write(`[package-native-deps] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
