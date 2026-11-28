// Preload for every measurement brain and rig app: no process it runs can reach GitHub.
//   node --require scripts/perf/net/no-github.cjs ...   (measure-brain.mjs and rig.mjs add it themselves)
// A dev brain on a shared home once spent the owner's whole GitHub API budget. Environment alone is not enough on
// Windows: `gh auth token` reads the Windows Credential Manager whatever GH_CONFIG_DIR says, and gh sits at a
// known install path whatever PATH says. So, in this process and in every Node process it starts (NODE_OPTIONS):
//   - any spawn of `gh` / `gh.exe` runs a stand-in that prints nothing and exits 1 (gh "not signed in");
//   - fetch, http(s).request/get and net/tls connections to GitHub hosts fail before a byte leaves;
//   - in an Electron main process (the rig app), its own network stack too: `net` and every renderer request on
//     its sessions (rig-guard-kit.cjs blockElectronUrls).
// Each blocked attempt is one JSON line on stderr and in $ADE_PERF_NO_GITHUB_LOG (if set), so a rig can prove no
// request went out and see what tried. Measurement brains and rig apps only; never the installed app.
"use strict";
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const tls = require("node:tls");
const { wrapFileCalls, wrapShellCalls, blockElectronUrls } = require("./rig-guard-kit.cjs");

const GITHUB_HOST = /(^|\.)(github\.com|githubusercontent\.com|githubcopilot\.com|githubassets\.com|ghcr\.io)$/i;
const logFile = process.env.ADE_PERF_NO_GITHUB_LOG || "";

function report(kind, detail) {
  const line = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, blocked: kind, detail: String(detail).slice(0, 200) });
  try { process.stderr.write(`[no-github] ${line}\n`); } catch { /* closed */ }
  if (logFile) try { fs.appendFileSync(logFile, `${line}\n`); } catch { /* never break the host */ }
}

// Child Node processes (workers spawned with node, the brain's own children) load this file too.
const self = __filename;
const requireFlag = `--require ${JSON.stringify(self)}`;
if (!String(process.env.NODE_OPTIONS || "").includes(self)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : ""}${requireFlag}`;
}

function isGh(file) {
  const name = String(file ?? "").split(/[\\/]/).pop().toLowerCase().replace(/^"|"$/g, "");
  return name === "gh" || name === "gh.exe";
}
wrapFileCalls((label, file, args) => {
  if (!isGh(file)) return null;
  report("spawn", `${label} ${file} ${args.join(" ")}`);
  return { file: process.execPath, args: ["-e", "process.exit(1)"] };
});
// A shell command line that starts with gh.
wrapShellCalls((label, command) => {
  if (!/^\s*"?([^"\s]*[\\/])?gh(\.exe)?"?(\s|$)/i.test(command)) return null;
  report(label, command);
  return { command: `"${process.execPath}" -e "process.exit(1)"` };
});

function hostOf(input) {
  try {
    if (typeof input === "string" || input instanceof URL) return new URL(String(input)).hostname;
    if (input && typeof input === "object") return input.hostname || input.host || (input.url ? new URL(input.url).hostname : "");
  } catch { /* not a URL */ }
  return "";
}

if (typeof globalThis.fetch === "function") {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function fetch(input, init) {
    const host = hostOf(input);
    if (GITHUB_HOST.test(host)) {
      report("fetch", `${host} ${typeof input === "string" ? input : input?.url ?? ""}`);
      return Promise.reject(new TypeError(`fetch to ${host} blocked by no-github.cjs`));
    }
    return originalFetch.call(this, input, init);
  };
}

for (const [label, mod] of [["http", http], ["https", https]]) {
  for (const method of ["request", "get"]) {
    const original = mod[method];
    mod[method] = function wrapped(...args) {
      const host = hostOf(args[0]) || hostOf(args[1]);
      if (GITHUB_HOST.test(host)) {
        report(`${label}.${method}`, host);
        throw new Error(`${label}.${method} to ${host} blocked by no-github.cjs`);
      }
      return original.apply(this, args);
    };
  }
}

for (const [label, mod] of [["net", net], ["tls", tls]]) {
  const original = mod.connect;
  const wrapped = function connect(...args) {
    const first = args[0];
    const host = typeof first === "object" && first ? first.host || first.servername || "" : typeof args[1] === "string" ? args[1] : "";
    if (GITHUB_HOST.test(String(host))) {
      report(`${label}.connect`, host);
      throw new Error(`${label}.connect to ${host} blocked by no-github.cjs`);
    }
    return original.apply(this, args);
  };
  mod.connect = wrapped;
  if (label === "net") mod.createConnection = wrapped;
}

blockElectronUrls("no-github", (host) => GITHUB_HOST.test(host), report);

if (process.env.ADE_PERF_NO_GITHUB_VERBOSE === "1") report("loaded", path.basename(process.argv[1] || process.execPath));
