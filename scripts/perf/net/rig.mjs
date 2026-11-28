#!/usr/bin/env node
// The three-machine rig without bash: what `rig.sh up|down|reset|status` does, on Windows, macOS and Linux.
//
//   RIG_DIR=<scratch> RIG_STUDIO_SOURCE=<copy> RIG_WIN_SOURCE=<copy> RIG_LOCAL_SOURCE=<copy> \
//     node scripts/perf/net/rig.mjs up [--app-worktree <dir>] [--brain-cli <cli.cjs>] [--profile wan30] [--no-app]
//   … measure with scripts/perf/net/rig-scenarios.mjs --machines <RIG_DIR>/machines.json …
//   node scripts/perf/net/rig.mjs down
//   node scripts/perf/net/rig.mjs reset | status
//
// One dev desktop ("local", the laptop) paired with two isolated measurement brains ("studio", "win") through
// slow proxies, all on this computer. Each brain is a measure-brain.mjs brain (own HOME, socket or named pipe,
// loopback only, 8787 and tailscale guarded); the desktop is a dev app with NO_DEVTOOLS=1 and its own ADE_HOME,
// paired through its own pairWithMachine with each brain's pairing link via its proxy. Nothing touches the
// installed ADE, its account or 8787. Each proxy has a loopback control port (`slow-proxy.mjs --control`), written
// to machines.json, so rig-scenarios reads bytes and applies faults without signals (Windows has no SIGUSR2).
//
// --no-app starts the brains and proxies only and writes machines.json with their ports (for the headless benches,
// desktop-remote.bench.mts and phone-sync.bench.mts, pointed at a proxy). RIG_ORIGINS=shared|unique as in rig.sh.
// Run up → measure → down in one heavy slot; always run `down`, even after a failed `up`.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readPidRecord, stillTheSameProcess, writePidRecord } from "./process-identity.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const [command = "status", ...rest] = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const index = rest.indexOf(name);
  return index >= 0 ? rest[index + 1] ?? fallback : fallback;
};
const rig = process.env.RIG_DIR ? path.resolve(process.env.RIG_DIR) : null;
if (!rig) throw new Error("set RIG_DIR to a scratch directory");
const cdpPort = Number(process.env.RIG_CDP ?? 9470);
const PIN = "424242";
const appWorktree = path.resolve(flag("--app-worktree", repo));
const brainCli = path.resolve(flag("--brain-cli", path.join(repo, "apps/ade-cli/dist/cli.cjs")));
const profile = flag("--profile", "wan30");
const withApp = !rest.includes("--no-app");
const remotes = ["studio", "win"];
const win = process.platform === "win32";
const appSocket = win ? "\\\\.\\pipe\\ade-rig-mac" : path.join(os.tmpdir(), "ade-rig-mac.sock");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const file = (name) => path.join(rig, name);

/**
 * A path as the file system names it: symlinks and junctions resolved (for the part that exists), and, on Windows
 * and macOS, case folded, so `C:\\Rig` and `c:\\rig` are one place.
 */
function canonical(target) {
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
  return win || process.platform === "darwin" ? full.toLowerCase() : full;
}
/** One path is the other or inside it. */
function overlaps(a, b) {
  const inside = (child, parent) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
  return a === b || inside(a, b) || inside(b, a);
}
function registeredProjectRoots() {
  try {
    const registry = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".ade", "projects.json"), "utf8"));
    return (Array.isArray(registry?.projects) ? registry.projects : []).map((project) => project?.rootPath).filter((root) => typeof root === "string" && root);
  } catch {
    return [];
  }
}
/**
 * Before anything is deleted: RIG_DIR (every rig destination lives in it) must not be, contain or lie inside the
 * real ~/.ade, the repo or app worktree, or a project the real ADE has registered, nor be or contain the real home;
 * and no copy source may overlap RIG_DIR, or `reset` would delete it before the clone reads it.
 */
function assertRigPathsSafe() {
  const rigPath = canonical(rig);
  const home = canonical(os.homedir());
  if (rigPath === home || overlaps(rigPath, home) && home.startsWith(rigPath)) throw new Error(`RIG_DIR ${rig} is or contains the real home`);
  const forbidden = [
    [path.join(os.homedir(), ".ade"), "the real ~/.ade"],
    [repo, "the repo worktree"],
    [appWorktree, "the app worktree"],
    ...registeredProjectRoots().map((root) => [root, `the registered project ${root}`]),
  ];
  for (const [place, label] of forbidden) {
    if (overlaps(rigPath, canonical(place))) throw new Error(`RIG_DIR ${rig} overlaps ${label}; refusing to delete anything`);
  }
  for (const [name, source] of [["RIG_STUDIO_SOURCE", process.env.RIG_STUDIO_SOURCE], ["RIG_WIN_SOURCE", process.env.RIG_WIN_SOURCE], ["RIG_LOCAL_SOURCE", process.env.RIG_LOCAL_SOURCE]]) {
    if (source && overlaps(canonical(source), rigPath)) throw new Error(`${name} ${source} overlaps RIG_DIR ${rig}; reset would delete it before copying it`);
  }
}

function node(args, options = {}) {
  return execFileSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
}
const measureBrain = (args) => node([path.join(here, "measure-brain.mjs"), ...args]);
// tsx's own CLI through this node: no shell, so the same call works on Windows.
const tsxCli = path.join(repo, "apps/ade-cli/node_modules/tsx/dist/cli.mjs");
const tsx = (args, input) => execFileSync(process.execPath, [tsxCli, ...args], {
  cwd: path.join(repo, "apps/ade-cli"),
  encoding: "utf8",
  input,
  stdio: [input == null ? "ignore" : "pipe", "pipe", "pipe"],
});

/**
 * Ends a recorded process and everything it started, only if it is still the process the rig started: the same
 * start time and command line as recorded next to its pid (process-identity.mjs). A pid the OS gave to something
 * else, or one whose identity cannot be read, is left alone, and the skip is reported. The repo's tree-kill helpers
 * (`terminateProcessTree` in services/shared/processExecution.ts) take a live child object and are TypeScript; this
 * plain-Node script holds only a pid record from an earlier `up`. So `taskkill /T /F` by its System32 path (a
 * poisoned PATH cannot swap it), hidden.
 */
function killTree(record, label) {
  const pid = record?.pid;
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (!stillTheSameProcess(pid, record)) {
    console.log(JSON.stringify({ cleanupSkipped: label, pid, reason: record?.start ? "the pid is gone or is now another process" : "no identity was recorded for it" }));
    return;
  }
  if (win) {
    const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    try { execFileSync(taskkill, ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* already gone */ }
    return;
  }
  try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
}

/**
 * The rig app's home acts on nothing by itself: "Continue chats after restarts" off (the machine setting,
 * apps/ade-cli/src/services/runtime/continueAfterRestartStore.ts), as measure-brain.mjs writes for each brain.
 */
function quietHome(adeHome) {
  fs.mkdirSync(adeHome, { recursive: true });
  fs.writeFileSync(path.join(adeHome, "continue-after-restart.json"), `${JSON.stringify({ continueAfterRestart: false, updatedAt: new Date().toISOString() })}\n`);
}

function reset() {
  const sources = { studio: process.env.RIG_STUDIO_SOURCE, win: process.env.RIG_WIN_SOURCE, mac: process.env.RIG_LOCAL_SOURCE };
  for (const [machine, source] of Object.entries(sources)) {
    if (!source) throw new Error(`set RIG_${machine === "mac" ? "LOCAL" : machine.toUpperCase()}_SOURCE`);
    fs.rmSync(file(`${machine}-proj`), { recursive: true, force: true });
    tsx(["../../scripts/perf/net/make-real-load-copy.mts", "--clone", "--source", source, "--out", file(`${machine}-proj`)]);
  }
}

function setOrigins() {
  for (const machine of [...remotes, "mac"]) {
    const origin = process.env.RIG_ORIGINS === "unique"
      ? path.join(os.tmpdir(), `ade-rig-no-origin-${machine}`)
      : path.join(os.tmpdir(), "ade-real-load-copy-no-origin");
    // Forward slashes: a Windows path with backslashes is stored escaped in .git/config, and the desktop's local
    // recents read it back doubled (`C:\\\\Users…`) while the brains read it single, so the copies never matched.
    execFileSync("git", ["-C", file(`${machine}-proj`), "remote", "set-url", "origin", origin.replace(/\\/g, "/")], { stdio: "ignore" });
  }
}

/** Starts one slow proxy in front of a brain; resolves to its ports once it listens. */
async function startProxy(machine, brainPort) {
  const log = fs.openSync(file(`proxy-${machine}.log`), "w");
  const child = spawn(process.execPath, [path.join(here, "slow-proxy.mjs"), "--profile", profile, "--listen", "127.0.0.1:0", "--target", `127.0.0.1:${brainPort}`, "--control", "127.0.0.1:0"], {
    // Detached on every OS: on Windows a non-detached child dies with the shell or job that ran rig.mjs.
    detached: true,
    stdio: ["ignore", log, log],
    windowsHide: true,
  });
  child.unref();
  writePidRecord(file(`proxy-${machine}.pid`), child.pid);
  for (let i = 0; i < 50; i += 1) {
    const first = fs.readFileSync(file(`proxy-${machine}.log`), "utf8").split("\n")[0];
    if (first?.includes("listening")) {
      const line = JSON.parse(first);
      return { proxyPid: child.pid, proxyPort: Number(line.listening.split(":").pop()), proxyControl: line.control };
    }
    await sleep(200);
  }
  throw new Error(`proxy for ${machine} did not start; see ${file(`proxy-${machine}.log`)}`);
}

/** Chat ids per copy, read-only from its database (node:sqlite, so no sqlite3 binary is needed). */
async function chatIds(project) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path.join(project, ".ade", "ade.db"), { readOnly: true });
  try {
    return db.prepare("select id from terminal_sessions where tool_type like '%chat%'").all().map((row) => String(row.id));
  } finally {
    db.close();
  }
}

async function cdpEval(expression) {
  return node([path.join(repo, "scripts/perf/ui/cdp.mjs"), "eval", expression], { env: { ...process.env, CDP_PORT: String(cdpPort) } }).trim();
}

async function cdpReady(timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(3_000) })).json();
      if (JSON.stringify(list).includes("localhost")) return true;
    } catch { /* not up yet */ }
    await sleep(3_000);
  }
  return false;
}

function startApp(logName) {
  // Nothing inherited from an ADE that launched this script (its brain's socket, its chat, its CLI): the rig
  // app sets every ADE_ variable it needs below.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^ADE_/i.test(key)));
  const env = {
    ...inherited,
    NO_DEVTOOLS: "1",
    ADE_APP_CONTROL_DEBUG_FLAGS: "--use-mock-keychain --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-background-timer-throttling",
    ADE_HOME: file("mac-home"),
    ADE_DEV_ALLOW_ALT_HOME: "1",
    ADE_DESKTOP_USER_DATA_PATH: file("mac-userdata"),
    ADE_ELECTRON_REMOTE_DEBUGGING_PORT: String(cdpPort),
    ADE_APP_CONTROL_CDP_PORT: String(cdpPort),
  };
  for (const key of ["ADE_PROJECT_ROOT", "ADE_LANE_ID", "ADE_CHAT_SESSION_ID", "ADE_PARENT_CHAT_SESSION_ID"]) delete env[key];
  // No GitHub from the rig app or its own brain: no token in the environment, an empty gh config, no gh fallback,
  // no OS keyring store, and no-github.cjs in every Node process it starts (the dev brain included).
  for (const key of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "COPILOT_GITHUB_TOKEN"]) delete env[key];
  fs.mkdirSync(file("gh-empty"), { recursive: true });
  Object.assign(env, {
    GH_CONFIG_DIR: file("gh-empty"),
    ADE_DISABLE_GH_AUTH_FALLBACK: "1",
    ADE_CREDENTIAL_STORE_DISABLE_KEYTAR: "1",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    ADE_PERF_NO_GITHUB_LOG: file("no-github-app.jsonl"),
    // No agent turn and no model either (no-agents.cjs), and nothing that acts on its own: the app's own brain runs
    // with the real HOME (provider sign-ins), so a chat it resumed would spend the owner's usage.
    ADE_PERF_NO_AGENTS_LOG: file("no-agents-app.jsonl"),
    ADE_DISABLE_AUTOMATIONS: "1",
    NODE_OPTIONS: [
      `--require ${JSON.stringify(path.join(here, "no-github.cjs"))}`,
      `--require ${JSON.stringify(path.join(here, "no-agents.cjs"))}`,
      flag("--node-options", ""),
    ].filter(Boolean).join(" "),
  });
  quietHome(file("mac-home"));
  // `npm`, not `npm.cmd`: dev-detached resolves npm itself on Windows (dev-shared.mjs resolveNpmInvocation).
  const out = execFileSync(process.execPath, [path.join(appWorktree, "scripts/dev-detached.mjs"), file(logName), "npm", "run", "dev:desktop", "--", "--socket", appSocket, "--project-root", file("mac-proj")], {
    cwd: appWorktree,
    env,
    encoding: "utf8",
  });
  const pid = Number(out.trim().split(/\s+/).pop());
  writePidRecord(file("app.pid"), pid);
  return readPidRecord(file("app.pid"));
}

async function up() {
  fs.mkdirSync(rig, { recursive: true });
  fs.writeFileSync(file("window-start"), new Date().toISOString());
  if (!fs.existsSync(file("studio-proj/.ade/real-load-copy.json"))) reset();
  // A brain stamps a project's origin when the project is added and keeps it: after a switch between shared and
  // unique origins the brains start from fresh homes, or they go on reporting the old origin.
  const originsMode = process.env.RIG_ORIGINS === "unique" ? "unique" : "shared";
  const lastMode = fs.existsSync(file("origins-mode")) ? fs.readFileSync(file("origins-mode"), "utf8").trim() : originsMode;
  if (lastMode !== originsMode) {
    for (const machine of remotes) fs.rmSync(file(`${machine}-brain`), { recursive: true, force: true });
  }
  fs.writeFileSync(file("origins-mode"), originsMode);
  setOrigins();
  // The local copy too: the dev app's own brain runs with the real HOME (provider sign-ins), and a chat its copy
  // still marks running could be resumed with them.
  tsx(["../../scripts/perf/net/brain-rpc.mts", "--prepare", file("mac-proj")]);
  const upLines = [];
  for (const machine of remotes) {
    try { measureBrain(["stop", "--dir", file(`${machine}-brain`), "--n", machine]); } catch { /* not running */ }
    // A copy a brain already ran keeps chats marked running; a brain that opens it would resume them, and
    // `projects add` refuses it. End them first (idempotent).
    tsx(["../../scripts/perf/net/brain-rpc.mts", "--prepare", file(`${machine}-proj`)]);
    const brain = JSON.parse(measureBrain(["start", "--dir", file(`${machine}-brain`), "--n", machine, "--cli", brainCli]).trim().split("\n").pop());
    fs.writeFileSync(file(`${machine}-brain.json`), JSON.stringify(brain));
    try {
      measureBrain(["cli", "--dir", file(`${machine}-brain`), "--n", machine, "--cli", brainCli, "--cwd", file(`${machine}-proj`), "--", "projects", "add", file(`${machine}-proj`)]);
    } catch (error) {
      // A later `up`: the brain registered the copy last time, opened it at start, and its chats read as running
      // again, so measure-brain refuses the add. Registered already is what the add was for.
      const listed = measureBrain(["cli", "--dir", file(`${machine}-brain`), "--n", machine, "--cli", brainCli, "--cwd", file(`${machine}-proj`), "--", "projects", "list", "--json"]);
      const wanted = file(`${machine}-proj`).toLowerCase().replace(/\\/g, "/");
      if (!listed.toLowerCase().replace(/\\\\/g, "/").includes(wanted)) throw error;
    }
    // A brain hosts its most recent project at start. Added after the start, the project is not hosted, and a PIN
    // pairing then gets no runtime RPC (only a hosting brain grants it, `allowDirectPinRuntimeHost`): the desktop's
    // connect fails as "running an older ADE" (failure "capability"). Start once more so it hosts the project.
    measureBrain(["stop", "--dir", file(`${machine}-brain`), "--n", machine]);
    Object.assign(brain, JSON.parse(measureBrain(["start", "--dir", file(`${machine}-brain`), "--n", machine, "--cli", brainCli]).trim().split("\n").pop()));
    fs.writeFileSync(file(`${machine}-brain.json`), JSON.stringify(brain));
    const secrets = path.join(file(`${machine}-brain`), "home", ".ade", "secrets");
    fs.mkdirSync(secrets, { recursive: true });
    fs.writeFileSync(path.join(secrets, "sync-pin.json"), JSON.stringify({ pin: PIN, updatedAt: "2026-01-01T00:00:00.000Z" }));
    const proxy = await startProxy(machine, brain.syncPort);
    upLines.push({ machine, brainPort: brain.syncPort, ...proxy });
  }
  fs.writeFileSync(file("up.json"), upLines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const machines = { mac: { ids: await chatIds(file("mac-proj")) } };
  for (const line of upLines) {
    machines[line.machine] = { ids: await chatIds(file(`${line.machine}-proj`)), proxyPid: line.proxyPid, proxyLog: file(`proxy-${line.machine}.log`), proxyControl: line.proxyControl, proxyPort: line.proxyPort, brainPort: line.brainPort };
  }
  if (withApp) {
    fs.rmSync(file("mac-home"), { recursive: true, force: true });
    fs.rmSync(file("mac-userdata"), { recursive: true, force: true });
    fs.mkdirSync(file("mac-home"), { recursive: true });
    fs.mkdirSync(file("mac-userdata"), { recursive: true });
    // The first launch of a worktree builds main and warms Vite: once, then stopped, then the measured launch.
    const warmMark = path.join(appWorktree, "node_modules", ".rig-warm");
    if (!fs.existsSync(warmMark)) {
      const warm = startApp("app-warm.log");
      await cdpReady(600_000);
      await sleep(20_000);
      killTree(warm, "warm-up app");
      await sleep(5_000);
      fs.mkdirSync(path.dirname(warmMark), { recursive: true });
      fs.writeFileSync(warmMark, "");
    }
    startApp("app.log");
    if (!await cdpReady(360_000)) throw new Error(`app did not come up; see ${file("app.log")}`);
    await sleep(8_000);
    // Pass the in-memory launch gate and skip first-run setup (rig.sh's recipe).
    await cdpEval('window.ade.app.resolveLaunchGate().then(()=>{setTimeout(()=>location.reload(),50); return "gate"})');
    await sleep(8_000);
    await cdpEval('([...document.querySelectorAll("button,a")].find(b=>b.innerText.trim()==="Skip setup")?.click(), "skip")');
    await sleep(2_000);
    for (let i = 0; i < 8; i += 1) {
      await cdpEval('([...document.querySelectorAll("button")].find(b=>b.innerText.trim().startsWith("Next"))?.click(), "n")');
      await sleep(600);
    }
    await cdpEval('([...document.querySelectorAll("button")].find(b=>/close/i.test(b.getAttribute("aria-label")||"")||/^(Done|Got it)$/.test(b.innerText.trim()))?.click(), "x")');
    for (const line of upLines) {
      const status = measureBrain(["cli", "--dir", file(`${line.machine}-brain`), "--n", line.machine, "--cli", brainCli, "--cwd", file(`${line.machine}-proj`), "--", "sync", "status", "--json"]);
      const name = line.machine === "studio" ? "Rig studio" : "Rig win";
      const url = tsx(["../../scripts/perf/net/rig-pair.mts", "--via", `127.0.0.1:${line.proxyPort}`, "--name", name], status).trim();
      const targetId = await cdpEval(`window.ade.remoteRuntime.pairWithMachine({input:${JSON.stringify(url)},pin:'${PIN}',deviceName:'Rig local desktop'}).then(r=>r.targetId)`);
      await cdpEval(`window.ade.remoteRuntime.setAutoConnect(${JSON.stringify(targetId)},true).then(()=>window.ade.remoteRuntime.connect(${JSON.stringify(targetId)})).then(()=>'ok')`);
      machines[line.machine].targetId = targetId;
    }
    for (let i = 0; i < 60; i += 1) {
      const connected = await cdpEval('window.ade.remoteRuntime.getConnectionSnapshot().then(t=>t.connections.filter(c=>c.state==="connected").length)');
      if (connected === String(remotes.length)) break;
      await sleep(2_000);
    }
  }
  fs.writeFileSync(file("machines.json"), JSON.stringify(machines));
  console.log(JSON.stringify({ rigUp: true, app: withApp ? readPidRecord(file("app.pid")).pid : null, cdp: withApp ? cdpPort : null, machines: Object.fromEntries(Object.entries(machines).map(([key, value]) => [key, { chats: value.ids.length, proxyPort: value.proxyPort ?? null, proxyControl: value.proxyControl ?? null }])) }));
}

function down() {
  if (fs.existsSync(file("app.pid"))) {
    killTree(readPidRecord(file("app.pid")), "app");
    fs.rmSync(file("app.pid"), { force: true });
  }
  for (const machine of remotes) {
    if (fs.existsSync(file(`proxy-${machine}.pid`))) {
      // Only the rig's own proxy: a pid reused by another process is not ours to end.
      killTree(readPidRecord(file(`proxy-${machine}.pid`)), `proxy ${machine}`);
      fs.rmSync(file(`proxy-${machine}.pid`), { force: true });
    }
    try { measureBrain(["stop", "--dir", file(`${machine}-brain`), "--n", machine]); } catch { /* not running */ }
  }
  console.log("rig down");
}

function status() {
  if (fs.existsSync(file("up.json"))) process.stdout.write(fs.readFileSync(file("up.json"), "utf8"));
  for (const name of fs.existsSync(rig) ? fs.readdirSync(rig) : []) console.log(name);
}

assertRigPathsSafe();
if (command === "up") await up();
else if (command === "down") down();
else if (command === "reset") reset();
else if (command === "status") status();
else {
  console.error("usage: node scripts/perf/net/rig.mjs up|down|reset|status");
  process.exit(2);
}
