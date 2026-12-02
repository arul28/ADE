import fs from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";
import { ensurePrivateDirectory, writePrivateFile } from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { bindLoopbackServer } from "../media/loopbackTokenServer";
import { buildCopilotTurnHookPlugin, COPILOT_HOOK_TOKEN_HEADER, isCopilotTurnHookEvent, type CopilotTurnHookEvent } from "./cliTurnSignals";

/** Plugin folders of terminals gone this long are removed when another is written. */
const HOOK_PLUGIN_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Write the per-terminal Copilot plugin (`plugin.json` + `hooks.json`) under
 * DAEX's own folder and return it for `--plugin-dir`. Private files: the
 * hooks carry the launch's secret. Rewritten on every launch (a resume gets a
 * new secret and maybe a new port), and old terminals' folders are pruned.
 */
export function writeCopilotTurnHookPlugin(args: { baseUrl: string; sessionId: string; token: string }): string {
  const root = path.join(resolveMachineAdeLayout().adeDir, "cli-hook-plugins", "copilot");
  const safeId = args.sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120) || "session";
  const dir = path.join(root, safeId);
  ensurePrivateDirectory(root);
  ensurePrivateDirectory(dir);
  const plugin = buildCopilotTurnHookPlugin(args);
  writePrivateFile(path.join(dir, "plugin.json"), `${JSON.stringify(plugin.manifest, null, 2)}\n`);
  writePrivateFile(path.join(dir, "hooks.json"), `${JSON.stringify(plugin.hooks, null, 2)}\n`);
  const cutoff = Date.now() - HOOK_PLUGIN_KEEP_MS;
  try {
    for (const name of fs.readdirSync(root)) {
      if (name === safeId) continue;
      const other = path.join(root, name);
      if (fs.statSync(other).mtimeMs < cutoff) fs.rmSync(other, { recursive: true, force: true });
    }
  } catch {
    // Pruning is housekeeping; the launch goes on.
  }
  return dir;
}

/**
 * Write DAEX's session guidance where a Copilot terminal reads custom
 * instructions, and return the directory for `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`
 * (Copilot 1.0.117 loads that directory's `instructions/*.instructions.md`).
 * `applyTo: "**"` makes it apply to every file. A private file beside the
 * terminal's hook plugin, rewritten on every launch and pruned with it.
 */
function copilotCustomInstructionsDir(sessionId: string): { root: string; dir: string; safeId: string } {
  const root = path.join(resolveMachineAdeLayout().adeDir, "cli-hook-plugins", "copilot-instructions");
  const safeId = sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120) || "session";
  return { root, dir: path.join(root, safeId), safeId };
}

/**
 * The guidance a terminal's first launch wrote, for its resume (which builds
 * no guidance of its own), kept fresh so the pruning spares it. Null when
 * there is none.
 */
export function reuseCopilotCustomInstructions(sessionId: string): string | null {
  const { dir } = copilotCustomInstructionsDir(sessionId);
  try {
    if (!fs.statSync(path.join(dir, "instructions", "daex.instructions.md")).isFile()) return null;
    const now = new Date();
    fs.utimesSync(dir, now, now);
    return dir;
  } catch {
    return null;
  }
}

export function writeCopilotCustomInstructions(args: { sessionId: string; text: string }): string {
  const { root, dir, safeId } = copilotCustomInstructionsDir(args.sessionId);
  ensurePrivateDirectory(root);
  ensurePrivateDirectory(dir);
  ensurePrivateDirectory(path.join(dir, "instructions"));
  writePrivateFile(
    path.join(dir, "instructions", "daex.instructions.md"),
    `---\napplyTo: "**"\n---\n\n${args.text.trim()}\n`,
  );
  const cutoff = Date.now() - HOOK_PLUGIN_KEEP_MS;
  try {
    for (const name of fs.readdirSync(root)) {
      if (name === safeId) continue;
      const other = path.join(root, name);
      if (fs.statSync(other).mtimeMs < cutoff) fs.rmSync(other, { recursive: true, force: true });
    }
  } catch {
    // Pruning is housekeeping; the launch goes on.
  }
  return dir;
}

/**
 * The loopback listener a CLI's HTTP hooks post to (Copilot's, `cliTurnSignals.ts`
 * `buildCopilotTurnHookPlugin`). One per runtime, bound to 127.0.0.1 on an
 * ephemeral port the first time a terminal needs it, and idle otherwise.
 *
 * A post names its event in the path and its terminal in `?session=`, and
 * carries the launch's secret in a header; `onReport` checks that secret
 * against the terminal's own. The answer is always `{}` (a hook output that
 * changes nothing), sent at once, so Copilot never waits on DAEX.
 */

export type CliHookReport = {
  provider: "copilot";
  event: CopilotTurnHookEvent;
  sessionId: string;
  token: string;
  payload: Record<string, unknown>;
};

const BODY_LIMIT_BYTES = 256 * 1024;

export type CliHookHttpServer = {
  /** `http://127.0.0.1:<port>`, binding the listener on first use. */
  baseUrl(): Promise<string>;
  close(): void;
};

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    request.on("data", (chunk: Buffer) => {
      if (size >= BODY_LIMIT_BYTES) return;
      // The fields DAEX reads come first; a payload this large carries a prompt.
      const room = BODY_LIMIT_BYTES - size;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      size += Math.min(chunk.length, room);
    });
    request.once("end", finish);
    request.once("error", finish);
    request.once("close", finish);
  });
}

function parseObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function createCliHookHttpServer(onReport: (report: CliHookReport) => void): CliHookHttpServer {
  let bound: Promise<{ server: Server; port: number }> | null = null;
  const handle = (request: IncomingMessage, response: ServerResponse): void => {
    const answer = (status: number) => {
      response.statusCode = status;
      response.setHeader("Content-Type", "application/json");
      response.end("{}");
    };
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const [, provider, event] = url.pathname.split("/");
    const sessionId = url.searchParams.get("session")?.trim() ?? "";
    const tokenHeader = request.headers[COPILOT_HOOK_TOKEN_HEADER];
    const token = (Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader)?.trim() ?? "";
    if (request.method !== "POST" || provider !== "copilot" || !event || !isCopilotTurnHookEvent(event) || !sessionId || !token) {
      answer(404);
      return;
    }
    void readBody(request).then((raw) => {
      answer(200);
      try {
        onReport({ provider: "copilot", event, sessionId, token, payload: parseObject(raw) });
      } catch {
        // A report the runtime cannot apply changes nothing.
      }
    });
  };
  return {
    async baseUrl() {
      bound ??= bindLoopbackServer(handle, { bindErrorMessage: "Could not start the CLI hook listener." })
        .then((result) => {
          result.server.unref();
          return result;
        })
        .catch((error: unknown) => {
          bound = null;
          throw error;
        });
      const { port } = await bound;
      return `http://127.0.0.1:${port}`;
    },
    close() {
      void bound?.then(({ server }) => server.close()).catch(() => undefined);
      bound = null;
    },
  };
}
