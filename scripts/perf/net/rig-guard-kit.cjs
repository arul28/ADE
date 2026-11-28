// What the rig preloads (no-github.cjs, no-agents.cjs, slow-git.cjs) share: one way to put a stand-in in place of a
// child process, and, in an Electron main process (the rig app), one request filter on its sessions.
"use strict";
const childProcess = require("node:child_process");
const util = require("node:util");

/**
 * Wraps spawn / spawnSync / execFile / execFileSync, each called as (file, [args], [options], [callback]).
 * `decide(label, file, args, options)` returns null (run it as asked) or { file, args, options } to run instead;
 * a replacement without options keeps the caller's.
 */
function wrapFileCalls(decide, methods = ["spawn", "spawnSync", "execFile", "execFileSync"]) {
  for (const method of methods) {
    const original = childProcess[method];
    const wrapped = function wrapped(file, ...rest) {
      const hasArgs = Array.isArray(rest[0]);
      const args = hasArgs ? rest[0] : [];
      const tail = hasArgs ? rest.slice(1) : rest;
      const hasOptions = tail[0] != null && typeof tail[0] === "object";
      const options = hasOptions ? tail[0] : undefined;
      const replacement = decide(method, file, args, options);
      if (!replacement) return original.call(this, file, ...rest);
      const after = hasOptions ? tail.slice(1) : tail;
      return original.call(this, replacement.file, replacement.args, replacement.options ?? options ?? {}, ...after);
    };
    if (method === "execFile") {
      wrapped[util.promisify.custom] = (file, ...rest) => new Promise((resolve, reject) => {
        wrapped(file, ...rest, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr })));
      });
    }
    childProcess[method] = wrapped;
  }
}

/** Wraps exec / execSync (a whole shell line). `decide(label, command, options)` returns null or { command, options }. */
function wrapShellCalls(decide) {
  for (const method of ["exec", "execSync"]) {
    const original = childProcess[method];
    childProcess[method] = function wrapped(command, ...rest) {
      const hasOptions = rest[0] != null && typeof rest[0] === "object";
      const replacement = decide(method, String(command), hasOptions ? rest[0] : undefined);
      if (!replacement) return original.call(this, command, ...rest);
      if (replacement.options) return original.call(this, replacement.command, replacement.options, ...(hasOptions ? rest.slice(1) : rest));
      return original.call(this, replacement.command, ...rest);
    };
  }
}

/**
 * The rig app's own network stack: Electron's `net` module and every renderer request go through a session, which
 * Node's fetch/http/net patches never see. One `webRequest.onBeforeRequest` on the default session (the window's,
 * and `net`'s) and on every session created later, cancelling any URL a guard names, before a byte leaves. A session
 * may have one such listener, so every guard adds its rule here instead of registering its own; a session that sets
 * its own listener later (the built-in browser's) replaces this one, and it browses only what a person opens.
 */
const urlRules = [];
let electronInstalled = false;
function blockElectronUrls(name, isBlocked, report) {
  urlRules.push({ name, isBlocked, report });
  if (electronInstalled || !process.versions.electron || process.type !== "browser") return;
  electronInstalled = true;
  // A preload runs before Electron puts its own module in place: `require("electron")` here is the npm package (a
  // path string). One turn later it is Electron's, and the app is not ready yet.
  setImmediate(() => {
    let electron;
    try {
      electron = require("electron");
    } catch {
      return;
    }
    if (!electron || typeof electron !== "object" || !electron.app) return;
    installElectronFilter(electron);
  });
}

function installElectronFilter(electron) {
  const install = (session) => {
    session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
      let host = "";
      try { host = new URL(details.url).hostname; } catch { /* not a URL */ }
      const port = (() => { try { return Number(new URL(details.url).port || 0); } catch { return 0; } })();
      const rule = urlRules.find((candidate) => candidate.isBlocked(host, port, details.url));
      if (!rule) return callback({});
      rule.report(`electron.${details.resourceType || "request"}`, `${host} ${details.url}`);
      callback({ cancel: true });
    });
  };
  electron.app.on("session-created", (session) => install(session));
  void electron.app.whenReady().then(() => install(electron.session.defaultSession));
}

module.exports = { wrapFileCalls, wrapShellCalls, blockElectronUrls };
