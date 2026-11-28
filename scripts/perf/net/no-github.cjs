// Preload for every measurement brain and rig app: no process it runs can reach GitHub.
//   node --require scripts/perf/net/no-github.cjs ...   (measure-brain.mjs and rig.mjs add it themselves)
// A dev brain on a shared home once spent the owner's whole GitHub API budget. Environment alone is not enough on
// Windows: `gh auth token` reads the Windows Credential Manager whatever GH_CONFIG_DIR says, and gh sits at a
// known install path whatever PATH says. So, in this process and in every Node process it starts (NODE_OPTIONS):
//   - any spawn of `gh` / `gh.exe` runs a stand-in that prints nothing and exits 1 (gh "not signed in");
//   - fetch, http(s).request/get and net/tls connections to GitHub hosts fail before a byte leaves.
// Each blocked attempt is one JSON line on stderr and in $ADE_PERF_NO_GITHUB_LOG (if set), so a rig can prove no
// request went out and see what tried. Measurement brains and rig apps only; never the installed app.
"use strict";
const childProcess = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const tls = require("node:tls");
const util = require("node:util");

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

const GH_STAND_IN = [process.execPath, ["-e", "process.exit(1)"]];
function isGh(file) {
  const name = String(file ?? "").split(/[\\/]/).pop().toLowerCase().replace(/^"|"$/g, "");
  return name === "gh" || name === "gh.exe";
}
function wrapFileArgs(original, label) {
  return function wrapped(file, ...rest) {
    if (isGh(file)) {
      report("spawn", `${label} ${file} ${Array.isArray(rest[0]) ? rest[0].join(" ") : ""}`);
      const args = Array.isArray(rest[0]) ? rest.slice(1) : rest;
      return original.call(this, GH_STAND_IN[0], GH_STAND_IN[1], ...args);
    }
    return original.call(this, file, ...rest);
  };
}
const originalExecFile = childProcess.execFile;
const wrappedExecFile = wrapFileArgs(originalExecFile, "execFile");
wrappedExecFile[util.promisify.custom] = (file, ...rest) => new Promise((resolve, reject) => {
  wrappedExecFile(file, ...rest, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr })));
});
childProcess.execFile = wrappedExecFile;
childProcess.execFileSync = wrapFileArgs(childProcess.execFileSync, "execFileSync");
childProcess.spawn = wrapFileArgs(childProcess.spawn, "spawn");
childProcess.spawnSync = wrapFileArgs(childProcess.spawnSync, "spawnSync");
// A shell command line that starts with gh.
for (const name of ["exec", "execSync"]) {
  const original = childProcess[name];
  childProcess[name] = function wrapped(command, ...rest) {
    if (/^\s*"?([^"\s]*[\\/])?gh(\.exe)?"?(\s|$)/i.test(String(command))) {
      report(name, command);
      return original.call(this, `"${process.execPath}" -e "process.exit(1)"`, ...rest);
    }
    return original.call(this, command, ...rest);
  };
}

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

if (process.env.ADE_PERF_NO_GITHUB_VERBOSE === "1") report("loaded", path.basename(process.argv[1] || process.execPath));
