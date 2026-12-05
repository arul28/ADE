import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import packagedAdeCliResourcesModule from "../../desktop/scripts/packaged-ade-cli-resources.cjs";
import { EMBEDDED_EXCLUDED_PACKAGES } from "./build-runtime-npm-packages.mjs";
import { findUnshippedBundlePackages, unshippedBundlePackagesMessage } from "./bundle-packages-gate.mjs";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = path.join(packageRoot, "dist");
const cliPath = path.join(packageRoot, "dist", "cli.cjs");
const { packagedAdeCliBuildResources, sourceContainsPath } = packagedAdeCliResourcesModule;
const bundledRuntimeEntryPaths = (await fs.readdir(distRoot, { withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name.endsWith(".cjs"))
  .map((entry) => path.join(distRoot, entry.name));
const packageJsonPath = path.join(packageRoot, "package.json");

async function runHelp(command, args) {
  const { stdout } = await execFileAsync(command, args, {
    cwd: packageRoot,
    env: process.env,
  });
  if (!stdout.includes("Agent-focused command-line interface for DAEX")) {
    throw new Error(`[ade-cli:build] CLI help output did not include the DAEX banner text for ${command}`);
  }
}

async function assertVersion(command, args, expectedVersion) {
  const { stdout } = await execFileAsync(command, args, {
    cwd: packageRoot,
    env: process.env,
  });
  const actual = stdout.trim().replace(/^(?:daex|ade)\s+/i, "");
  if (actual !== expectedVersion) {
    throw new Error(`[ade-cli:build] CLI version mismatch: expected ${expectedVersion}, got ${actual || "<empty>"}`);
  }
}

/**
 * Run `cli.cjs --help` the way the packaged app resolves it.
 *
 * tsup externalizes every package dependency, and the packaged CLI sits at
 * Resources/ade-cli/dist/cli.cjs with no node_modules beside it, so its
 * externals resolve ONLY through NODE_PATH into the desktop package's
 * production tree (apps/desktop/src/main/services/runtime/packagedNodePath.ts).
 * This checkout hoists dev-only packages next to the production ones, so an
 * unshipped module-scope require passes every in-checkout run here and only
 * fails inside release-core's packaged smoke, after signing and notarization.
 * v1.2.75's first release run died exactly that way on `string-width`.
 *
 * So: copy the bundle into a directory with no node_modules, expose the
 * desktop package's production tree — the flattened top-level packages
 * electron-builder ships into app.asar, read from the lock file — in a
 * SIBLING directory on NODE_PATH, and run --help.
 *
 * Scope: this proves module-scope requires on the --help path only. A deeper
 * command path can still reach an unshipped external, and the packaged CLI
 * runs under Electron's Node rather than the CI Node used here; a green gate
 * is a preflight, not proof of the packaged runtime.
 */
async function pickNodePtyRuntime({ desktopRoot, packageRoot }) {
  const candidates = [
    // Prefer apps/ade-cli's copy for host Node: dist:linux runs rebuild:native
    // before build -> ade:build, rebuilding apps/desktop/node_modules/node-pty
    // for Electron's V8 ABI while verify-built-cli runs under ordinary Node.
    { dir: path.join(packageRoot, "node_modules", "node-pty"), execPath: process.execPath, extraEnv: {} },
    { dir: path.join(desktopRoot, "node_modules", "node-pty"), execPath: process.execPath, extraEnv: {} },
  ];
  try {
    const desktopRequire = createRequire(path.join(desktopRoot, "package.json"));
    const electronBinary = desktopRequire("electron");
    if (typeof electronBinary === "string" && electronBinary.length > 0) {
      candidates.push({
        dir: path.join(desktopRoot, "node_modules", "node-pty"),
        execPath: electronBinary,
        extraEnv: { ELECTRON_RUN_AS_NODE: "1" },
      });
    }
  } catch {
    // electron is not installed in standalone runtime-binary jobs
  }

  let lastError = null;
  for (const candidate of candidates) {
    try {
      await fs.access(candidate.dir);
    } catch {
      continue;
    }
    try {
      await execFileAsync(candidate.execPath, ["-e", "require(process.argv[1])", candidate.dir], {
        cwd: packageRoot,
        env: { ...process.env, ...candidate.extraEnv },
        timeout: 10_000,
        windowsHide: true,
      });
      return { runtime: candidate, lastError: null };
    } catch (error) {
      lastError = error;
    }
  }
  return { runtime: null, lastError };
}

async function assertPackagedResolutionCliHelp() {
  const desktopRoot = path.join(packageRoot, "..", "desktop");
  const lock = JSON.parse(await fs.readFile(path.join(desktopRoot, "package-lock.json"), "utf8"));
  const productionNames = Object.keys(lock.packages ?? {})
    .filter((key) => /^node_modules\/(@[^/]+\/)?[^/]+$/.test(key) && !lock.packages[key].dev)
    .map((key) => key.slice("node_modules/".length));
  const nodePtySelection = await pickNodePtyRuntime({ desktopRoot, packageRoot });
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ade-cli-pkg-"));
  const createdLinks = [];
  let primaryError = null;
  try {
    const nodeModules = path.join(tempRoot, "shipped-node-modules");
    const appDir = path.join(tempRoot, "app");
    await fs.mkdir(appDir, { recursive: true });
    // The shipped NAMES come from the desktop lock file. The bytes behind a
    // name may come from the desktop tree or, when a job builds the CLI
    // without installing the desktop app (the runtime-binary jobs), from this
    // package's own copy. A dev-only hoisted package is never exposed either
    // way, because the name list is production-only.
    const notInstalled = [];
    for (const name of productionNames) {
      let source = null;
      const candidates = name === "node-pty" && nodePtySelection.runtime
        ? [nodePtySelection.runtime.dir]
        : [path.join(desktopRoot, "node_modules", name), path.join(packageRoot, "node_modules", name)];
      for (const candidate of candidates) {
        try {
          await fs.access(candidate);
          source = candidate;
          break;
        } catch {
          // try the next location
        }
      }
      if (!source) {
        notInstalled.push(name);
        continue;
      }
      const target = path.join(nodeModules, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.symlink(source, target, process.platform === "win32" ? "junction" : "dir");
      createdLinks.push(target);
    }
    const isolatedCliPath = path.join(appDir, "cli.cjs");
    await fs.copyFile(cliPath, isolatedCliPath);
    let stdout = "";
    try {
      ({ stdout } = await execFileAsync(process.execPath, [isolatedCliPath, "--help"], {
        cwd: appDir,
        // The copy sits outside the checkout, so the CLI would hand the call to an installed
        // DAEX on PATH; this checks the built file, so it must run itself.
        env: { ...process.env, NODE_PATH: nodeModules, ADE_CLI_NO_DELEGATE: "1" },
      }));
    } catch (error) {
      const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
      const missing = stderr.match(/Cannot find module '([^']+)'/)?.[1];
      const bare = missing?.replace(/^(@[^/]+\/[^/]+|[^/]+).*$/, "$1");
      let detail = `: ${stderr.trim().split("\n")[0]}`;
      if (missing && bare && notInstalled.includes(bare)) {
        // Neither tree has this shipped package, so the gate cannot be
        // faithful here; the packaging jobs install the desktop app and run
        // this same check with the full tree.
        console.warn(
          `[ade-cli:build] skipping packaged-resolution check: shipped dependency "${bare}" is not installed ` +
            "in apps/desktop or apps/ade-cli on this host",
        );
        return;
      }
      if (missing) {
        detail = `: bare require("${missing}") is reached at module scope but is not in apps/desktop's ` +
          "production dependency tree. Inline it in tsup noExternal (see string-width), or make it a " +
          "production dependency of the desktop package.";
      }
      throw new Error(`[ade-cli:build] dist/cli.cjs --help failed under packaged module resolution${detail}`);
    }
    if (!stdout.includes("Agent-focused command-line interface for DAEX")) {
      throw new Error("[ade-cli:build] packaged-resolution CLI help output did not include the DAEX banner text");
    }
    if (notInstalled.includes("node-pty")) {
      console.warn(
        "[ade-cli:build] skipping packaged-resolution Claude usage PTY check: node-pty is not installed " +
          "in apps/desktop or apps/ade-cli on this host",
      );
    } else if (!nodePtySelection.runtime) {
      const detail = nodePtySelection.lastError instanceof Error ? nodePtySelection.lastError.message : String(nodePtySelection.lastError ?? "");
      throw new Error(
        `[ade-cli:build] node-pty is installed but could not load in host Node or Electron for packaged-resolution Claude usage PTY check: ${detail}`,
      );
    } else {
      await assertPackagedResolutionClaudeUsageFallback({
        appDir,
        isolatedCliPath,
        nodeModules,
        notInstalled,
        tempRoot,
        runtimeExecPath: nodePtySelection.runtime.execPath,
        runtimeExtraEnv: nodePtySelection.runtime.extraEnv,
      });
    }
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    // Remove the links themselves before the tree, so no rm implementation
    // can be tempted to descend into apps/desktop/node_modules through one.
    for (const link of createdLinks) {
      await fs.unlink(link).catch(() => {});
    }
    try {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (cleanupError) {
      if (primaryError) {
        console.warn(`[ade-cli:build] warning: failed to remove ${tempRoot} after primary error:`, cleanupError);
      } else {
        throw cleanupError;
      }
    }
  }
}

/**
 * Prove that the packaged CommonJS brain (`cli.cjs` with sidecar-only
 * `NODE_PATH`, no local `node_modules`) can actually resolve `node-pty` and
 * spawn the Claude CLI `/usage` fallback path without live credentials.
 *
 * `assertPackagedResolutionCliHelp` only exercises module-scope requires on
 * `--help`; a lazy `await import("node-pty")` inside `captureClaudeCliUsage`
 * bypasses `NODE_PATH` and only fails when an expired Claude login triggers
 * the CLI fallback inside the packaged brain (observed in v1.2.139-beta.5).
 */
async function assertPackagedResolutionClaudeUsageFallback({
  appDir,
  isolatedCliPath,
  nodeModules,
  notInstalled,
  tempRoot,
  runtimeExecPath,
  runtimeExtraEnv,
}) {
  const isoHome = path.join(tempRoot, "h");
  const daexHome = path.join(isoHome, ".daex");
  const acctHome = path.join(daexHome, "provider-homes", "claude", "exp-acct");
  const isoProj = path.join(tempRoot, "p");
  await fs.mkdir(acctHome, { recursive: true });
  await fs.mkdir(isoProj, { recursive: true });

  // Strip inherited Git repo-redirection vars so fixture Git commands can never
  // touch the caller's repository config or index (cwd alone does not isolate them).
  const gitEnv = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG_PARAMETERS",
  ]) {
    delete gitEnv[key];
  }
  const gitOpts = { cwd: isoProj, env: gitEnv, windowsHide: true };
  await execFileAsync("git", ["init", "-q"], gitOpts);
  await execFileAsync("git", ["config", "user.email", "verify@example.com"], gitOpts);
  await execFileAsync("git", ["config", "user.name", "Verify"], gitOpts);
  await fs.writeFile(path.join(isoProj, "README.md"), "# verify\n", "utf8");
  await execFileAsync("git", ["add", "README.md"], gitOpts);
  await execFileAsync("git", ["-c", "commit.gpgSign=false", "-c", "core.hooksPath=", "commit", "-q", "-m", "init"], gitOpts);

  await fs.writeFile(path.join(daexHome, "projects.json"), JSON.stringify({ version: 1, projects: [] }), "utf8");
  await fs.writeFile(
    path.join(daexHome, "provider-instances.json"),
    JSON.stringify({
      version: 1,
      instances: [
        {
          id: "exp-acct",
          provider: "claude",
          label: "Expired Acct",
          configHome: acctHome,
          createdAt: "2026-12-01T00:00:00.000Z",
          account: { email: "verify.claude@example.com" },
        },
      ],
    }),
    "utf8",
  );
  await fs.writeFile(
    path.join(acctHome, ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: "verify.claude@example.com" } }),
    "utf8",
  );
  // Expired synthetic token forces `pollClaudeInstance` onto the CLI PTY fallback
  // without ever touching the real Anthropic OAuth endpoint or any live account.
  await fs.writeFile(
    path.join(acctHome, ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "synthetic-expired-token",
        refreshToken: "synthetic-refresh-token",
        expiresAt: 1_700_000_000_000,
      },
    }),
    "utf8",
  );

  const fakeScript = path.join(tempRoot, "fake-claude.cjs");
  // Emit usage windows only after receiving `/usage` on stdin so the verifier
  // proves the full PTY write -> read round-trip instead of an eager exit.
  await fs.writeFile(
    fakeScript,
    [
      'let buf = "";',
      "let responded = false;",
      "const timer = setTimeout(() => process.exit(1), 10000);",
      'process.stdin.setEncoding("utf8");',
      "process.stdin.resume();",
      'process.stdin.on("data", (chunk) => {',
      "  buf += chunk;",
      '  if (!responded && buf.includes("/usage")) {',
      "    responded = true;",
      "    clearTimeout(timer);",
      "    process.stdout.write('Current session  14% used  Resets 3pm (UTC)\\r\\nCurrent week (all models)  28% used  Resets Dec 9 at 12pm (UTC)\\r\\n');",
      "    setTimeout(() => process.exit(0), 150);",
      "  }",
      "});",
      "",
    ].join("\n"),
    "utf8",
  );
  const fakeClaude = path.join(tempRoot, process.platform === "win32" ? "fake-claude.cmd" : "fake-claude");
  if (process.platform === "win32") {
    await fs.writeFile(fakeClaude, `@echo off\r\n"${process.execPath}" "${fakeScript}"\r\n`, "utf8");
  } else {
    await fs.writeFile(fakeClaude, `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}"\n`, { mode: 0o755 });
  }

  const sockPath = process.platform === "win32"
    ? `\\\\.\\pipe\\ade-cli-pkg-usage-${process.pid}-${Date.now()}`
    : path.join(tempRoot, "u.sock");

  const cleanEnv = {};
  for (const key of ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "COMSPEC", "ComSpec", "WINDIR", "PATHEXT", "TEMP", "TMP", "TMPDIR"]) {
    if (process.env[key] !== undefined) cleanEnv[key] = process.env[key];
  }
  Object.assign(cleanEnv, {
    HOME: isoHome,
    USERPROFILE: isoHome,
    USER: "daex-verify-iso",
    LOGNAME: "daex-verify-iso",
    NODE_PATH: nodeModules,
    ADE_CLI_NO_DELEGATE: "1",
    ADE_TAILSCALE_SERVE: "0",
    ADE_USAGE_FORCE_POLL: "1",
    CLAUDE_CODE_EXECUTABLE_PATH: fakeClaude,
  });
  const serverEnv = { ...cleanEnv, ...runtimeExtraEnv };

  let serveOutput = "";
  const srv = spawn(runtimeExecPath, [isolatedCliPath, "--role", "cto", "serve", "--no-sync", "--socket", sockPath], {
    cwd: isoProj,
    env: serverEnv,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  const exitPromise = new Promise((resolve) => {
    srv.once("exit", () => resolve(true));
    srv.once("error", () => resolve(true));
  });
  srv.stdout.on("data", (chunk) => { serveOutput += String(chunk); });
  srv.stderr.on("data", (chunk) => { serveOutput += String(chunk); });

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let probeError = null;
  try {
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      if (srv.exitCode !== null) break;
      if (process.platform !== "win32") {
        try {
          await fs.access(sockPath);
          ready = true;
          break;
        } catch {
          // keep waiting
        }
      } else {
        try {
          await execFileAsync(process.execPath, [isolatedCliPath, "--socket", sockPath, "usage", "snapshot", "--json"], {
            cwd: isoProj,
            env: cleanEnv,
            timeout: 5_000,
            windowsHide: true,
          });
          ready = true;
          break;
        } catch {
          // keep waiting
        }
      }
      await sleep(250);
    }
    if (!ready) {
      const missing = serveOutput.match(/Cannot find module '([^']+)'/)?.[1];
      const bare = missing?.replace(/^(@[^/]+\/[^/]+|[^/]+).*$/, "$1");
      if (missing && bare && notInstalled.includes(bare)) {
        console.warn(
          `[ade-cli:build] skipping packaged-resolution Claude usage PTY check: shipped dependency "${bare}" is not installed ` +
            "in apps/desktop or apps/ade-cli on this host",
        );
        return;
      }
      throw new Error(`[ade-cli:build] packaged-resolution brain failed to start for Claude usage PTY check:\n${serveOutput.slice(0, 1200)}`);
    }
    if (process.platform !== "win32") {
      await sleep(300);
    }
    const { stdout } = await execFileAsync(
      process.execPath,
      [isolatedCliPath, "--socket", sockPath, "--role", "cto", "usage", "refresh", "--json"],
      { cwd: isoProj, env: cleanEnv, timeout: 25_000, windowsHide: true },
    );
    const parsed = JSON.parse(stdout);
    const claudeWindows = (parsed.windows ?? []).filter((w) => w.provider === "claude");
    const fiveHour = claudeWindows.find((w) => w.windowType === "five_hour");
    const weekly = claudeWindows.find((w) => w.windowType === "weekly");
    if (!fiveHour || !weekly || fiveHour.percentUsed !== 14 || weekly.percentUsed !== 28 || parsed.providerStatus?.claude?.state !== "ok") {
      throw new Error(
        "[ade-cli:build] packaged-resolution Claude CLI usage fallback did not load node-pty and parse fake Claude output: " +
          JSON.stringify({
            providerStatus: parsed.providerStatus?.claude,
            windows: claudeWindows,
            errors: parsed.errors,
            appDir,
          }),
      );
    }
  } catch (error) {
    probeError = error;
    throw error;
  } finally {
    if (srv.exitCode === null && srv.signalCode === null && srv.pid) {
      if (process.platform === "win32") {
        const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows";
        const taskkillExe = path.join(systemRoot, "System32", "taskkill.exe");
        await execFileAsync(taskkillExe, ["/F", "/T", "/PID", String(srv.pid)], { windowsHide: true }).catch(() => {});
        try { srv.kill(); } catch {}
      } else {
        try { process.kill(-srv.pid, "SIGTERM"); } catch {}
        const exitedGracefully = await Promise.race([exitPromise, sleep(1500).then(() => false)]);
        if (!exitedGracefully) {
          try { process.kill(-srv.pid, "SIGKILL"); } catch {}
        }
      }
      const exited = srv.exitCode !== null || srv.signalCode !== null
        ? true
        : await Promise.race([exitPromise, sleep(5000).then(() => false)]);
      srv.stdout?.destroy();
      srv.stderr?.destroy();
      if (!exited) {
        const tail = serveOutput.slice(-1200);
        console.error(`[ade-cli:build] packaged-resolution brain (pid ${srv.pid}) did not exit within 5s after termination:\n${tail}`);
        if (!probeError) {
          throw new Error(`[ade-cli:build] packaged-resolution brain (pid ${srv.pid}) did not exit within 5s after termination`);
        }
      }
    } else {
      srv.stdout?.destroy();
      srv.stderr?.destroy();
    }
  }
}

const contents = await fs.readFile(cliPath, "utf8");
const packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8"));
const expectedVersion = process.env.ADE_CLI_VERSION?.trim() || packageJson.version;
if (!expectedVersion) {
  throw new Error("[ade-cli:build] Unable to resolve expected CLI version from ADE_CLI_VERSION or package.json");
}

if (!contents.startsWith("#!/usr/bin/env node")) {
  throw new Error("[ade-cli:build] dist/cli.cjs is missing the node shebang");
}

const normalized = contents.replace(/require\((["'])sqlite\1\)/g, 'require("node:sqlite")');
if (normalized !== contents) {
  await fs.writeFile(cliPath, normalized, "utf8");
}

for (const entryPath of bundledRuntimeEntryPaths) {
  const entryContents = await fs.readFile(entryPath, "utf8");
  // @opencode/client and its @opencode/* + effect dependencies are ESM-only
  // devDependencies: tsup must inline them, and no packaged tree ships them.
  const openCodeRequire = /require\((["'])(@opencode\/(?!cli(?:-|["'/]))[^"']+|effect(?:\/[^"']*)?)\1\)/.exec(entryContents);
  if (openCodeRequire) {
    throw new Error(
      `[ade-cli:build] ${path.relative(packageRoot, entryPath)} contains a bare require("${openCodeRequire[2]}"); ` +
        "inline the ESM-only OpenCode client in tsup instead.",
    );
  }
  // @muse-code/sdk is an ESM-only devDependency too: inlined, never shipped.
  const museSdkRequire = /require\((["'])(@muse-code\/sdk(?:\/[^"']*)?)\1\)/.exec(entryContents);
  if (museSdkRequire) {
    throw new Error(
      `[ade-cli:build] ${path.relative(packageRoot, entryPath)} contains a bare require("${museSdkRequire[2]}"); ` +
        "inline the ESM-only Muse SDK in tsup instead.",
    );
  }
  // The SDK's embedded runtime packages drop these from native/node_modules.
  // A runtime entry that requires one would fail to start on an end user's
  // machine, while still passing every smoke run on a machine that has this
  // checkout's node_modules to fall back on.
  for (const excluded of EMBEDDED_EXCLUDED_PACKAGES) {
    if (entryContents.includes(`require("${excluded}")`) || entryContents.includes(`require('${excluded}')`)) {
      throw new Error(
        `[ade-cli:build] ${path.relative(packageRoot, entryPath)} requires ${excluded}, which the embedded ` +
          "runtime npm packages leave out. Remove it from EMBEDDED_EXCLUDED_PACKAGES " +
          "(scripts/build-runtime-npm-packages.mjs), or stop requiring it from the runtime.",
      );
    }
  }
}

// A package the bundles import that a runtime build (npm ci in this package
// only) cannot install fails here, on every target's build, instead of at a
// chat's first turn on the standalone runtime (bundle-packages-gate.mjs).
{
  const metafilePath = path.join(distRoot, "metafile-cjs.json");
  const metafile = JSON.parse(await fs.readFile(metafilePath, "utf8").catch(() => {
    throw new Error(`[ade-cli:build] ${path.relative(packageRoot, metafilePath)} is missing; tsup writes it (metafile: true in tsup.config.ts).`);
  }));
  const lock = JSON.parse(await fs.readFile(path.join(packageRoot, "package-lock.json"), "utf8"));
  const message = unshippedBundlePackagesMessage(findUnshippedBundlePackages({ metafile, lock }));
  if (message) throw new Error(message);
}

const packagedBuildResources = packagedAdeCliBuildResources();
for (const entryPath of bundledRuntimeEntryPaths) {
  if (packagedBuildResources.some((resource) => sourceContainsPath(resource.sourcePath, entryPath))) {
    continue;
  }
  throw new Error(
    `[ade-cli:build] ${path.relative(packageRoot, entryPath)} is not shipped by ` +
      "apps/desktop/package.json build.extraResources",
  );
}

for (const marker of ["__ade-usage-ledger-worker", "Usage ledger worker input is invalid"]) {
  if (!contents.includes(marker)) {
    throw new Error(`[ade-cli:build] dist/cli.cjs is missing embedded usage ledger worker marker: ${marker}`);
  }
}

const stat = await fs.stat(cliPath);
if (process.platform !== "win32" && (stat.mode & 0o111) === 0) {
  throw new Error("[ade-cli:build] dist/cli.cjs is not executable");
}

await runHelp(process.execPath, [cliPath, "--help"]);
await assertVersion(process.execPath, [cliPath, "--version"], expectedVersion);
await assertPackagedResolutionCliHelp();

if (process.platform !== "win32") {
  await runHelp(cliPath, ["--help"]);
  await assertVersion(cliPath, ["--version"], expectedVersion);
}

console.log("[ade-cli:build] verified dist/cli.cjs binary");
