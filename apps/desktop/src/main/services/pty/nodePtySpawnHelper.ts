import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * node-pty's macOS `spawn-helper` must be executable, and an install can lose
 * the bit (a fresh npm install, an unpacked cloud box). Without it every PTY
 * fails with "posix_spawnp failed". Terminals and the private PTYs ADE's
 * sign-ins run in both repair it before they spawn.
 */
export type NodePtySpawnHelperExecutableResult =
  | { status: "skipped"; reason: "non_darwin" | "unsupported_arch" | "package_root_unresolved" }
  | { status: "already_executable"; path: string }
  | { status: "chmod_applied"; path: string }
  | { status: "failed"; path?: string; error: string };

const requireFromRuntime: NodeRequire = !process.env.VITEST && typeof require === "function"
  ? require
  : createRequire(typeof __filename === "string" ? __filename : fileURLToPath(import.meta.url));

function resolveNodePtyPrebuildDir(platform: NodeJS.Platform, arch: string): string | null {
  if (platform !== "darwin") return null;
  if (arch === "arm64") return "darwin-arm64";
  if (arch === "x64") return "darwin-x64";
  return null;
}

function resolveNodePtyPackageRoot(): string | null {
  try {
    return path.dirname(requireFromRuntime.resolve("node-pty/package.json"));
  } catch {
    return null;
  }
}

function rewriteAsarUnpacked(filePath: string): string {
  return filePath
    .replace(/app\.asar(?!\.unpacked)/, "app.asar.unpacked")
    .replace(/node_modules\.asar(?!\.unpacked)/, "node_modules.asar.unpacked");
}

function isRegularFile(stat: fs.Stats): boolean {
  return typeof stat.isFile === "function" ? stat.isFile() : (stat.mode & 0o170000) !== 0o040000;
}

function isMissingPathError(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? (err as NodeJS.ErrnoException).code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

function hasNativeAddonInDir(dir: string): boolean {
  for (const addonPath of [path.join(dir, "pty.node"), rewriteAsarUnpacked(path.join(dir, "pty.node"))]) {
    try {
      if (isRegularFile(fs.statSync(addonPath))) {
        return true;
      }
    } catch {
      // keep checking
    }
  }
  return false;
}

function repairSpawnHelperAt(helperPath: string): NodePtySpawnHelperExecutableResult {
  try {
    const stat = fs.statSync(helperPath);
    if (!isRegularFile(stat)) {
      return {
        status: "failed",
        path: helperPath,
        error: `ENOENT: spawn-helper is not a regular file '${helperPath}'`,
      };
    }
    const mode = typeof stat.mode === "number" ? stat.mode : 0;
    if ((mode & 0o111) !== 0) {
      return { status: "already_executable", path: helperPath };
    }
    fs.chmodSync(helperPath, mode | 0o111);
    return { status: "chmod_applied", path: helperPath };
  } catch (err) {
    return {
      status: "failed",
      path: helperPath,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function ensureNodePtySpawnHelperExecutable({
  packageRoot,
  platform = process.platform,
  arch = process.arch,
}: {
  packageRoot?: string | null;
  platform?: NodeJS.Platform;
  arch?: string;
} = {}): NodePtySpawnHelperExecutableResult {
  if (platform !== "darwin") {
    return { status: "skipped", reason: "non_darwin" };
  }

  const prebuildDir = resolveNodePtyPrebuildDir(platform, arch);
  if (!prebuildDir) {
    return { status: "skipped", reason: "unsupported_arch" };
  }

  const root = packageRoot?.trim() || resolveNodePtyPackageRoot();
  if (!root) {
    return { status: "skipped", reason: "package_root_unresolved" };
  }

  // Match node-pty's own native module search order (build/Release -> build/Debug
  // -> prebuilds/<platform>-<arch>), and apply the same app.asar.unpacked /
  // node_modules.asar.unpacked rewrite node-pty uses when spawning spawn-helper.
  const candidateDirs = [
    path.join(root, "build", "Release"),
    path.join(root, "build", "Debug"),
    path.join(root, "prebuilds", prebuildDir),
  ];

  // First prefer the directory containing the pty.node addon that node-pty will
  // actually load, so source-built layouts (build/Release) repair their helper
  // even when prebuilds/ is absent or differs.
  for (const dir of candidateDirs) {
    if (hasNativeAddonInDir(dir)) {
      return repairSpawnHelperAt(rewriteAsarUnpacked(path.join(dir, "spawn-helper")));
    }
  }

  // Fallback when pty.node is not directly stat-able (for example mocked unit
  // tests that only stub spawn-helper paths): repair the first existing helper.
  let lastHelperPath = rewriteAsarUnpacked(path.join(root, "prebuilds", prebuildDir, "spawn-helper"));
  let lastError = `ENOENT: no such file or directory, stat '${lastHelperPath}'`;
  for (const dir of candidateDirs) {
    const helperPath = rewriteAsarUnpacked(path.join(dir, "spawn-helper"));
    lastHelperPath = helperPath;
    try {
      const stat = fs.statSync(helperPath);
      if (!isRegularFile(stat)) {
        continue;
      }
      const mode = typeof stat.mode === "number" ? stat.mode : 0;
      if ((mode & 0o111) !== 0) {
        return { status: "already_executable", path: helperPath };
      }
      fs.chmodSync(helperPath, mode | 0o111);
      return { status: "chmod_applied", path: helperPath };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (!isMissingPathError(err)) {
        return { status: "failed", path: helperPath, error: lastError };
      }
    }
  }

  return {
    status: "failed",
    path: lastHelperPath,
    error: lastError,
  };
}
