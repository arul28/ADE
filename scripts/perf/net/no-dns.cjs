// Preload for rig apps and measurement brains: every name lookup except loopback fails (ENOTFOUND), so nothing
// the rig runs reaches any outside host, whatever the GitHub and model guards (no-github.cjs, no-agents.cjs) know.
//   rig.mjs up --node-options "--require scripts/perf/net/no-dns.cjs"     (the rig app and every Node child)
//   ADE_PERF_EXTRA_REQUIRE=scripts/perf/net/no-dns.cjs                     (measure-brain.mjs brains)
// In Node: dns.lookup, dns.promises.lookup and the resolve* calls. In an Electron main process (the rig app): also
// Chromium's own resolver, `--host-resolver-rules=MAP * ~NOTFOUND` with loopback excluded, set before the app is
// ready (the renderer, Electron `net`). IP literals connect as asked: the rig's links are 127.0.0.1 proxies.
// Each refused name is one JSON line in $ADE_PERF_NO_DNS_LOG, or $RIG_NO_DNS_LOG (rig.mjs gives its app no ADE_
// variable it did not set), once per name per process.
"use strict";
const dns = require("node:dns");
const net = require("node:net");
const path = require("node:path");
const { createReporter } = require("./rig-guard-kit.cjs");

const report = createReporter("no-dns", process.env.ADE_PERF_NO_DNS_LOG || process.env.RIG_NO_DNS_LOG || "", 200);
const self = __filename;
if (!String(process.env.NODE_OPTIONS || "").includes(self)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : ""}--require ${JSON.stringify(self)}`;
}

const LOOPBACK_NAME = /^(localhost|.*\.localhost)$/i;
/** True for a name this rig may resolve: loopback names and IP literals. */
function allowedName(host) {
  const name = String(host ?? "").replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return name === "" || net.isIP(name) !== 0 || LOOPBACK_NAME.test(name);
}
const refused = new Set();
function notFound(host, syscall) {
  if (!refused.has(host)) {
    refused.add(host);
    report(syscall, host);
  }
  return Object.assign(new Error(`${syscall} ENOTFOUND ${host} (no-dns.cjs)`), { code: "ENOTFOUND", errno: -3008, syscall, hostname: host });
}

const originalLookup = dns.lookup;
dns.lookup = function lookup(host, ...rest) {
  if (allowedName(host)) return originalLookup.call(this, host, ...rest);
  const callback = rest[rest.length - 1];
  const error = notFound(host, "getaddrinfo");
  if (typeof callback === "function") process.nextTick(() => callback(error));
  return {};
};
const originalPromisesLookup = dns.promises.lookup;
dns.promises.lookup = function lookup(host, ...rest) {
  if (allowedName(host)) return originalPromisesLookup.call(this, host, ...rest);
  return Promise.reject(notFound(host, "getaddrinfo"));
};
for (const method of ["resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveMx", "resolveNs", "resolveSrv", "resolveTxt"]) {
  const original = dns[method];
  if (typeof original === "function") {
    dns[method] = function resolve(host, ...rest) {
      if (allowedName(host)) return original.call(this, host, ...rest);
      const callback = rest[rest.length - 1];
      const error = notFound(host, `query${method.slice(7) || "A"}`);
      if (typeof callback === "function") process.nextTick(() => callback(error));
      return undefined;
    };
  }
  const originalPromise = dns.promises[method];
  if (typeof originalPromise === "function") {
    dns.promises[method] = function resolve(host, ...rest) {
      if (allowedName(host)) return originalPromise.call(this, host, ...rest);
      return Promise.reject(notFound(host, `query${method.slice(7) || "A"}`));
    };
  }
}

// Chromium's resolver in the rig app. `require("electron")` in a preload is the npm package; one turn later it is
// Electron's, and the app is not ready yet (rig-guard-kit.cjs blockElectronUrls).
if (process.versions.electron && process.type === "browser") {
  setImmediate(() => {
    let electron;
    try { electron = require("electron"); } catch { return; }
    if (!electron || typeof electron !== "object" || !electron.app) return;
    electron.app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1");
    if (process.env.ADE_PERF_NO_DNS_VERBOSE === "1") report("electron.host-resolver-rules", "set");
  });
}

if (process.env.ADE_PERF_NO_DNS_VERBOSE === "1") report("loaded", path.basename(process.argv[1] || process.execPath));
module.exports = { allowedName };
