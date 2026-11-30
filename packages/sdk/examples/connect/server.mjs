// A web app whose users bring their own AI plan.
//
//   npm install && npm start      → http://127.0.0.1:3000
//
// Real apps replace three things: `getUserId` (their own login), the storage
// (their database), and the secret and host ID (their secret manager).

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createConnectHandler,
  createConnectVault,
  newCodexHostId,
  provideCursorSdk,
  toNodeListener,
} from "@daex-dev/sdk/connect";

// Cursor runs through its own SDK; handing it in lets any bundler see the import.
provideCursorSdk(() => import("@cursor/sdk"));

const here = dirname(fileURLToPath(import.meta.url));
const statePath = join(here, ".connect-state.json");
const port = Number(process.env.PORT ?? 3000);

// Development state in one file: the vault secret, this server's host ID and
// the sealed rows (git-ignored). Production keeps the first two in a secret
// manager and the rows in a database.
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, "utf8"))
  : { secret: randomBytes(32).toString("base64url"), hostId: newCodexHostId(), rows: {} };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
save();

const storage = {
  async get(key) {
    const row = state.rows[key];
    if (!row) return null;
    if (row.expiresAt && row.expiresAt <= Date.now()) {
      delete state.rows[key];
      save();
      return null;
    }
    return row.value;
  },
  async set(key, value, options) {
    state.rows[key] = { value, expiresAt: options?.ttlMs ? Date.now() + options.ttlMs : null };
    save();
  },
  async delete(key) {
    delete state.rows[key];
    save();
  },
};

const vault = createConnectVault({ storage, secret: process.env.CONNECT_SECRET ?? state.secret });

const handler = createConnectHandler({
  vault,
  appName: process.env.APP_NAME ?? "Connect Example",
  hostId: process.env.CONNECT_HOST_ID ?? state.hostId,
  // Stand-in for the app's own login: one demo user per browser. The cookie is
  // unsigned, so anyone can claim any demo user; never copy this into an app.
  getUserId: (request) => /(?:^|;\s*)demo_user=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? null,
});
const connect = toNodeListener(handler);

const pagePath = join(here, "index.html");
const browserClientPath = fileURLToPath(import.meta.resolve("@daex-dev/sdk/connect/browser"));

http
  .createServer((req, res) => {
    if (req.url === "/" || req.url === "/index.html") {
      const cookie = /(?:^|;\s*)demo_user=/.test(req.headers.cookie ?? "")
        ? {}
        : { "Set-Cookie": `demo_user=user-${randomBytes(6).toString("hex")}; Path=/; HttpOnly; SameSite=Lax` };
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...cookie }).end(readFileSync(pagePath));
      return;
    }
    if (req.url === "/connect-browser.js") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }).end(readFileSync(browserClientPath));
      return;
    }
    void connect(req, res);
  })
  .listen(port, "127.0.0.1", () => {
    console.log(`Connect example on http://127.0.0.1:${port}`);
  });
