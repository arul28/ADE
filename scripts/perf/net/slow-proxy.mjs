// Slow-network TCP pass-through proxy for perf runs. No admin rights, no system network changes:
// it listens on a local port and forwards every connection to one target, shaping both directions.
//
//   node scripts/perf/net/slow-proxy.mjs --profile 3g --listen 127.0.0.1:0 --target 127.0.0.1:8788
//   (prints one JSON line {"listening":"127.0.0.1:<port>",...}; send SIGINT for the byte totals)
//
// Programmatic: `import { startSlowProxy, NETWORK_PROFILES } from "./slow-proxy.mjs"`.
//
// Shaping model, per connection and per direction (a "link"):
//   - bandwidth: bytes leave the link no faster than `kbps` (serialization delay, FIFO per direction);
//   - latency: each byte arrives `rttMs / 2` after it left (so a request + reply costs one full RTT);
//   - connection setup: the upstream connect is held for one RTT, which is what a TCP handshake costs
//     before the first byte can flow (TLS would add more; ADE's LAN/tailnet sync is plain ws);
//   - loss (`--loss <pct>`): TCP never loses bytes, it retransmits, so a lost piece arrives one
//     retransmission timeout late (`--rto <ms>`, default max(200, 2 × RTT)) and holds every byte behind it.
// Not modelled: TCP slow start, a bandwidth pool shared across connections (each connection gets the
// full rate, like separate flows on an uncongested link).
//
// Faults (programmatic, the control port, or --schedule):
//   blackhole  every byte is held, in both directions, and nothing is closed: a host that went to sleep or
//              a Wi-Fi link that went away. New connections are accepted and held too (no upstream dial).
//              `pass` delivers what was held, like TCP retransmitting once the path is back.
//   reset      every open connection is cut with a TCP RST (a NAT rebinding, a router reboot).
//   drop       every open connection is closed (FIN), as a brain that restarts does.
//   profile    the shaping changes mid-run for open and new connections (a link change: LAN → LTE → 3G).
//
// Profiles: 3g = slow 3G (400 kbps each way, 400 ms RTT); lte = 10 Mbps / 60 ms;
// lan = no shaping (still counts bytes). Override with --kbps / --rtt.
//
// --control host:port starts a small HTTP control endpoint (Windows has no SIGUSR2):
//   GET /stats            running totals as JSON
//   GET /mode?to=blackhole|pass
//   GET /profile?to=<profile>
//   GET /reset            RST every open connection
//   GET /drop             close every open connection
// --schedule "<ms>:<profile|blackhole|pass|reset|drop>,..." applies faults at those offsets from start.
import http from "node:http";
import net from "node:net";
import { pathToFileURL } from "node:url";

export const NETWORK_PROFILES = Object.freeze({
  "3g": { name: "3g", kbps: 400, rttMs: 400 },
  lte: { name: "lte", kbps: 10_000, rttMs: 60 },
  lan: { name: "lan", kbps: 0, rttMs: 0 },
  // A laptop away from home reaching a desktop at home over a direct tailnet path: about 30 ms RTT
  // (a measured median, 2026-10-26). Bandwidth was not measured; 50 Mbps stands in for a home uplink.
  wan30: { name: "wan30", kbps: 50_000, rttMs: 30 },
  // Two machines on one home LAN over a tailnet: about 7 ms RTT.
  lan7: { name: "lan7", kbps: 0, rttMs: 7 },
  // Sync-on remote/cloud RTT sweep profiles (0 ms local, 40 ms LAN, 120 ms relay, 220 ms cross-region cloud).
  local0: { name: "local0", kbps: 0, rttMs: 0 },
  lan40: { name: "lan40", kbps: 100_000, rttMs: 40 },
  relay120: { name: "relay120", kbps: 25_000, rttMs: 120 },
  cloud220: { name: "cloud220", kbps: 25_000, rttMs: 220 },
});

/** Largest piece scheduled as one unit, so a big write is paced instead of landing at once. */
const SLICE_BYTES = 8 * 1024;

/**
 * One direction of one connection. `shape` is read at every push, so a profile change applies to bytes
 * sent after it. `isHeld()` true: bytes wait (blackhole) until `release()`.
 */
function createLink(shape, deliver, onBytes, isHeld) {
  let busyUntil = 0;
  let lastArrival = 0;
  let pending = 0;
  let closed = false;
  let onDrained = null;
  const queue = [];
  const held = [];
  let timer = null;

  const pump = () => {
    timer = null;
    // Blackhole: nothing arrives, not even bytes queued before it began (on a shaped link a slice can become due
    // after the fault). `release()` resumes the queue, in order, ahead of what was held.
    if (isHeld()) return;
    const now = performance.now();
    while (queue.length && queue[0].at <= now + 0.5) {
      const item = queue.shift();
      pending -= 1;
      if (!closed) deliver(item.chunk);
    }
    if (queue.length) {
      timer = setTimeout(pump, Math.max(0, queue[0].at - performance.now()));
    } else if (onDrained && !held.length) {
      const done = onDrained;
      onDrained = null;
      done();
    }
  };

  const schedule = (chunk) => {
    const bytesPerMs = shape.kbps > 0 ? (shape.kbps * 1000) / 8 / 1000 : 0;
    const oneWayMs = Math.max(0, shape.rttMs / 2);
    const lossPct = Math.max(0, shape.lossPct ?? 0);
    const rtoMs = shape.rtoMs ?? Math.max(200, 2 * shape.rttMs);
    if (!bytesPerMs && !oneWayMs && !lossPct && !queue.length) {
      deliver(chunk);
      return;
    }
    for (let offset = 0; offset < chunk.byteLength; offset += SLICE_BYTES) {
      const slice = chunk.subarray(offset, Math.min(chunk.byteLength, offset + SLICE_BYTES));
      const now = performance.now();
      const start = Math.max(now, busyUntil);
      const leaves = bytesPerMs ? start + slice.byteLength / bytesPerMs : start;
      busyUntil = leaves;
      const lost = lossPct > 0 && Math.random() * 100 < lossPct;
      // In order, as TCP delivers: a retransmitted piece holds every byte behind it.
      const at = Math.max(leaves + oneWayMs + (lost ? rtoMs : 0), lastArrival);
      lastArrival = at;
      queue.push({ chunk: slice, at });
      pending += 1;
    }
    if (!timer && queue.length) timer = setTimeout(pump, Math.max(0, queue[0].at - performance.now()));
  };

  return {
    push(chunk) {
      onBytes(chunk.byteLength);
      if (isHeld()) {
        held.push(chunk);
        pending += 1;
        return;
      }
      schedule(chunk);
    },
    /** The path is back: what waited goes out in order. */
    release() {
      // What was queued before the blackhole goes first (its due times have passed), then what was held.
      if (queue.length && !timer) timer = setTimeout(pump, 0);
      while (held.length) {
        pending -= 1;
        schedule(held.shift());
      }
      if (!pending && onDrained) {
        const done = onDrained;
        onDrained = null;
        done();
      }
    },
    heldBytes: () => held.reduce((sum, chunk) => sum + chunk.byteLength, 0),
    /** Calls `done` once every queued byte has been delivered (immediately when idle). */
    drain(done) {
      if (!pending) done();
      else onDrained = done;
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      queue.length = 0;
      held.length = 0;
    },
  };
}

function resolveProfile(profile) {
  const base = typeof profile === "string" ? NETWORK_PROFILES[profile] : profile;
  if (!base) throw new Error(`Unknown network profile ${profile}; use ${Object.keys(NETWORK_PROFILES).join(", ")}`);
  return base;
}

/**
 * Start a proxy. Resolves to { port, host, profile, stats(), resetStats(), dropAll(), resetAll(),
 * setMode(mode), setProfile(profile), close() }.
 * `stats()` returns { connections, open, upBytes, downBytes, mode, profile, heldBytes } where up = client → target.
 */
export async function startSlowProxy({ listenHost = "127.0.0.1", listenPort = 0, targetHost = "127.0.0.1", targetPort, profile = "lan", kbps, rttMs, lossPct, rtoMs } = {}) {
  if (!targetPort) throw new Error("startSlowProxy: targetPort is required");
  const base = resolveProfile(profile);
  // One shape object for every link: a profile change reaches open connections too.
  const shape = { name: base.name ?? "custom", kbps: kbps ?? base.kbps, rttMs: rttMs ?? base.rttMs, lossPct: lossPct ?? 0, rtoMs };
  const totals = { connections: 0, upBytes: 0, downBytes: 0 };
  const live = new Set();
  let mode = "pass";
  const isHeld = () => mode === "blackhole";

  const dialUpstream = (pair) => {
    if (pair.ended || pair.upstream) return;
    const upstream = net.connect({ host: targetHost, port: targetPort });
    pair.upstream = upstream;
    upstream.setNoDelay(true);
    upstream.on("connect", () => pair.client.resume());
    upstream.on("data", (chunk) => pair.downLink.push(chunk));
    upstream.on("end", () => pair.downLink.drain(() => pair.client.end()));
    upstream.on("error", pair.teardown);
    upstream.on("close", () => pair.downLink.drain(pair.teardown));
  };

  const server = net.createServer({ pauseOnConnect: true }, (client) => {
    totals.connections += 1;
    const pair = { client, upstream: null, ended: false, dialWhenReleased: false };
    live.add(pair);
    client.setNoDelay(true);
    pair.upLink = createLink(shape, (chunk) => pair.upstream?.write(chunk), (n) => { totals.upBytes += n; }, isHeld);
    pair.downLink = createLink(shape, (chunk) => client.write(chunk), (n) => { totals.downBytes += n; }, isHeld);
    pair.teardown = () => {
      if (pair.ended) return;
      pair.ended = true;
      live.delete(pair);
      pair.upLink.close();
      pair.downLink.close();
      client.destroy();
      pair.upstream?.destroy();
    };
    // Bytes the client sends before the upstream is up are queued through the link as usual.
    client.on("data", (chunk) => pair.upLink.push(chunk));
    client.on("end", () => pair.upLink.drain(() => pair.upstream?.end()));
    client.on("error", pair.teardown);
    client.on("close", () => pair.upLink.drain(pair.teardown));
    setTimeout(() => {
      if (pair.ended) return;
      // A blackholed path completes no handshake upstream: the socket here waits, open and silent.
      if (isHeld()) {
        pair.dialWhenReleased = true;
        client.resume();
        return;
      }
      dialUpstream(pair);
    }, shape.rttMs);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, listenHost, resolve);
  });
  const address = server.address();

  const setMode = (next) => {
    if (next !== "pass" && next !== "blackhole") throw new Error(`Unknown mode ${next}; use pass or blackhole`);
    mode = next;
    if (mode !== "pass") return;
    for (const pair of [...live]) {
      if (pair.dialWhenReleased) {
        pair.dialWhenReleased = false;
        dialUpstream(pair);
      }
      pair.upLink.release();
      pair.downLink.release();
    }
  };
  const setProfile = (next) => {
    const resolved = resolveProfile(next);
    shape.name = resolved.name;
    shape.kbps = resolved.kbps;
    shape.rttMs = resolved.rttMs;
  };
  const cut = (how) => {
    for (const pair of [...live]) {
      if (how === "reset") {
        pair.client.resetAndDestroy();
        pair.upstream?.resetAndDestroy();
      } else {
        pair.client.destroy();
        pair.upstream?.destroy();
      }
      pair.ended = true;
      pair.upLink.close();
      pair.downLink.close();
      live.delete(pair);
    }
  };

  return {
    host: listenHost,
    port: address.port,
    profile: shape,
    stats: () => ({
      ...totals,
      open: live.size,
      mode,
      profile: shape.name,
      heldBytes: [...live].reduce((sum, pair) => sum + pair.upLink.heldBytes() + pair.downLink.heldBytes(), 0),
    }),
    resetStats: () => { totals.connections = 0; totals.upBytes = 0; totals.downBytes = 0; },
    /** Close every open connection at once, as a brain that restarts does (FIN). */
    dropAll: () => cut("drop"),
    /** Cut every open connection with a TCP RST. */
    resetAll: () => cut("reset"),
    /** "blackhole": hold every byte, close nothing. "pass": deliver what was held. */
    setMode,
    /** Change the shaping for open and new connections. */
    setProfile,
    close: () => new Promise((resolve) => {
      for (const pair of [...live]) { pair.client.destroy(); pair.upstream?.destroy(); }
      live.clear();
      server.close(() => resolve());
    }),
  };
}

/** Apply one named fault: a profile name, a mode, `reset` or `drop`. */
export function applyProxyFault(proxy, fault) {
  if (fault === "blackhole" || fault === "pass") proxy.setMode(fault);
  else if (fault === "reset") proxy.resetAll();
  else if (fault === "drop") proxy.dropAll();
  else proxy.setProfile(fault);
}

function parseHostPort(value, fallbackHost) {
  const text = String(value ?? "");
  const index = text.lastIndexOf(":");
  if (index < 0) return { host: fallbackHost, port: Number(text) };
  return { host: text.slice(0, index) || fallbackHost, port: Number(text.slice(index + 1)) };
}

function parseSchedule(text) {
  if (!text) return [];
  return text.split(",").map((step) => step.trim()).filter(Boolean).map((step) => {
    const colon = step.indexOf(":");
    const atMs = Number(step.slice(0, colon));
    const fault = step.slice(colon + 1);
    if (colon < 0 || !Number.isFinite(atMs) || !fault) throw new Error(`Bad --schedule step ${step}; use <ms>:<fault>`);
    return { atMs, fault };
  });
}

function startControl(proxy, listen) {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://control");
    const reply = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(`${JSON.stringify(body)}\n`);
    };
    try {
      const to = url.searchParams.get("to");
      if (url.pathname === "/stats") return reply(200, proxy.stats());
      if (url.pathname === "/mode" && to) { proxy.setMode(to); return reply(200, proxy.stats()); }
      if (url.pathname === "/profile" && to) { proxy.setProfile(to); return reply(200, proxy.stats()); }
      if (url.pathname === "/reset") { proxy.resetAll(); return reply(200, proxy.stats()); }
      if (url.pathname === "/drop") { proxy.dropAll(); return reply(200, proxy.stats()); }
      return reply(404, { error: "use /stats, /mode?to=, /profile?to=, /reset or /drop" });
    } catch (error) {
      return reply(400, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listen.port, listen.host, () => resolve(server));
  });
}

async function main(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === "--profile") { opts.profile = value; i += 1; }
    else if (key === "--listen") { opts.listen = value; i += 1; }
    else if (key === "--target") { opts.target = value; i += 1; }
    else if (key === "--kbps") { opts.kbps = Number(value); i += 1; }
    else if (key === "--rtt") { opts.rttMs = Number(value); i += 1; }
    else if (key === "--loss") { opts.lossPct = Number(value); i += 1; }
    else if (key === "--rto") { opts.rtoMs = Number(value); i += 1; }
    else if (key === "--control") { opts.control = value; i += 1; }
    else if (key === "--schedule") { opts.schedule = value; i += 1; }
    else throw new Error(`Unknown argument ${key}`);
  }
  if (!opts.target) throw new Error("--target host:port is required");
  const listen = parseHostPort(opts.listen ?? "127.0.0.1:0", "127.0.0.1");
  const target = parseHostPort(opts.target, "127.0.0.1");
  if (listen.port === 8787) throw new Error("Refusing to listen on 8787: that port belongs to the machine's ADE brain.");
  const schedule = parseSchedule(opts.schedule);
  const proxy = await startSlowProxy({
    listenHost: listen.host,
    listenPort: listen.port,
    targetHost: target.host,
    targetPort: target.port,
    profile: opts.profile ?? "lan",
    kbps: opts.kbps,
    rttMs: opts.rttMs,
    lossPct: opts.lossPct,
    rtoMs: opts.rtoMs,
  });
  let control = null;
  if (opts.control) {
    const controlAt = parseHostPort(opts.control, "127.0.0.1");
    if (!["127.0.0.1", "localhost", "::1"].includes(controlAt.host)) throw new Error("--control must listen on loopback");
    const server = await startControl(proxy, controlAt);
    control = `http://${controlAt.host}:${server.address().port}`;
  }
  console.log(JSON.stringify({ listening: `${proxy.host}:${proxy.port}`, target: `${target.host}:${target.port}`, profile: proxy.profile, ...(control ? { control } : {}) }));
  for (const step of schedule) {
    setTimeout(() => {
      applyProxyFault(proxy, step.fault);
      console.log(JSON.stringify({ at: Date.now(), fault: step.fault, totals: proxy.stats() }));
    }, step.atMs).unref();
  }
  const finish = async () => {
    console.log(JSON.stringify({ totals: proxy.stats() }));
    await proxy.close();
    process.exit(0);
  };
  // SIGUSR2 prints the running totals without stopping (a rig reads bytes per scenario this way).
  // Windows has no SIGUSR2: use --control and GET /stats.
  if (process.platform !== "win32") {
    process.on("SIGUSR2", () => console.log(JSON.stringify({ at: Date.now(), totals: proxy.stats() })));
  }
  process.on("SIGINT", finish);
  process.on("SIGTERM", finish);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
