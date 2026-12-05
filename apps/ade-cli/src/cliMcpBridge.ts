/**
 * Stdio <-> Streamable HTTP JSON-RPC 2.0 MCP bridge (`daex mcp stdio-bridge`).
 *
 * Used for stdio-only ACP agents (such as Antigravity) to reach DAEX's
 * per-session loopback HTTP MCP servers (such as `daex-cto`) without writing
 * bearer tokens or headers to argv or disk.
 *
 * Configuration travels exclusively via environment variables:
 *   - `DAEX_MCP_BRIDGE_URL` / `ADE_MCP_BRIDGE_URL`: loopback http(s) URL
 *   - `DAEX_MCP_BRIDGE_HEADERS_JSON` / `ADE_MCP_BRIDGE_HEADERS_JSON`:
 *     optional JSON object of extra HTTP headers (e.g. Authorization)
 */

import readline from "node:readline";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const DELETE_TIMEOUT_MS = 2_000;
const EOF_DRAIN_TIMEOUT_MS = 3_000;
const HEADER_CONTROL_CHARS = /[\r\n\u0000]/;

export function parseLoopbackMcpBridgeUrl(rawUrl: string | undefined): URL {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) {
    throw new Error("Missing ADE_MCP_BRIDGE_URL environment variable for daex mcp stdio-bridge.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid ADE_MCP_BRIDGE_URL for daex mcp stdio-bridge.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol "${parsed.protocol}" for daex mcp stdio-bridge.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Refusing non-loopback host "${parsed.hostname}" for daex mcp stdio-bridge.`);
  }
  return parsed;
}

export function parseMcpBridgeHeaders(rawJson: string | undefined): Record<string, string> {
  const trimmed = (rawJson ?? "").trim();
  if (!trimmed) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("Invalid ADE_MCP_BRIDGE_HEADERS_JSON for daex mcp stdio-bridge.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("ADE_MCP_BRIDGE_HEADERS_JSON must be a JSON object.");
  }
  const headers: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(parsed as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key || typeof value !== "string") continue;
    if (HEADER_CONTROL_CHARS.test(key) || HEADER_CONTROL_CHARS.test(value)) {
      throw new Error("Invalid control character in ADE_MCP_BRIDGE_HEADERS_JSON.");
    }
    headers[key] = value;
  }
  return headers;
}

function parseSseDataPayloads(body: string): unknown[] {
  const payloads: unknown[] = [];
  const normalized = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (const rawBlock of normalized.split("\n\n")) {
    const dataLines: string[] = [];
    for (const line of rawBlock.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (!dataLines.length) continue;
    const joined = dataLines.join("\n").trim();
    if (!joined || joined === "[DONE]") continue;
    try {
      payloads.push(JSON.parse(joined));
    } catch {
      // Ignore non-JSON SSE keepalive/comment frames.
    }
  }
  return payloads;
}

export type RunMcpStdioBridgeOptions = {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  fetchImpl?: typeof fetch;
  url?: string;
  headers?: Record<string, string>;
};

export async function runMcpStdioBridge(options: RunMcpStdioBridgeOptions = {}): Promise<void> {
  const url = parseLoopbackMcpBridgeUrl(
    options.url ?? (process.env.DAEX_MCP_BRIDGE_URL?.trim() || process.env.ADE_MCP_BRIDGE_URL?.trim()),
  );
  const staticHeaders = options.headers ?? parseMcpBridgeHeaders(
    process.env.DAEX_MCP_BRIDGE_HEADERS_JSON?.trim() || process.env.ADE_MCP_BRIDGE_HEADERS_JSON?.trim(),
  );
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  let mcpSessionId: string | null = null;
  let outputBroken = false;
  const onOutputError = (err: NodeJS.ErrnoException): void => {
    if (err?.code === "EPIPE" || err?.code === "ERR_STREAM_DESTROYED") {
      outputBroken = true;
    }
  };
  output.on("error", onOutputError);

  const writeLine = (payload: unknown): void => {
    if (outputBroken || !output.writable) return;
    try {
      output.write(`${JSON.stringify(payload)}\n`);
    } catch {
      outputBroken = true;
    }
  };

  const logStderr = (detail: string): void => {
    try {
      if (stderr.writable) stderr.write(`[daex mcp stdio-bridge] ${detail}\n`);
    } catch {
      // Never crash on broken stderr.
    }
  };

  const buildHeaders = (): Record<string, string> => {
    const normalized = new Headers();
    for (const [k, v] of Object.entries(staticHeaders)) {
      normalized.set(k, v);
    }
    normalized.set("Content-Type", "application/json");
    normalized.set("Accept", "application/json, text/event-stream");
    if (mcpSessionId) {
      normalized.set("Mcp-Session-Id", mcpSessionId);
    }
    const out: Record<string, string> = {};
    normalized.forEach((value, key) => {
      // Preserve conventional casing for callers/mocks inspecting plain objects.
      if (key === "content-type") out["Content-Type"] = value;
      else if (key === "accept") out.Accept = value;
      else if (key === "mcp-session-id") out["Mcp-Session-Id"] = value;
      else if (key === "authorization") out.Authorization = value;
      else out[key] = value;
    });
    return out;
  };

  const emitResponseBody = (parsed: unknown, fallbackId: unknown): void => {
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === "object") writeLine(item);
      }
      return;
    }
    if (parsed && typeof parsed === "object") {
      if ("jsonrpc" in parsed) {
        writeLine(parsed);
      } else if (fallbackId !== undefined) {
        writeLine({ jsonrpc: "2.0", id: fallbackId, result: parsed });
      }
    }
  };

  const shutdownController = new AbortController();

  const forwardMessage = async (msg: Record<string, unknown>): Promise<void> => {
    const id = msg.id;
    const method = typeof msg.method === "string" ? msg.method : "";
    if (method === "ping" && id !== undefined) {
      writeLine({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    try {
      const response = await fetchImpl(url.toString(), {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify(msg),
        redirect: "error",
        signal: shutdownController.signal,
      });
      const responseSessionId = response.headers.get("mcp-session-id")?.trim();
      if (responseSessionId) {
        mcpSessionId = responseSessionId;
      }
      if (!response.ok) {
        const text = (await response.text().catch(() => "")).trim();
        const detail = text ? `HTTP ${response.status}: ${text.slice(0, 400)}` : `HTTP ${response.status}`;
        if (id !== undefined) {
          writeLine({ jsonrpc: "2.0", id, error: { code: -32000, message: detail } });
        } else {
          logStderr(`notification ${method || "unknown"} failed: ${detail}`);
        }
        return;
      }
      if (response.status === 202 || response.status === 204) {
        return;
      }
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      const bodyText = await response.text();
      if (!bodyText.trim()) return;
      if (contentType.includes("text/event-stream")) {
        for (const payload of parseSseDataPayloads(bodyText)) {
          emitResponseBody(payload, id);
        }
        return;
      }
      const parsed = JSON.parse(bodyText) as unknown;
      emitResponseBody(parsed, id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (id !== undefined) {
        writeLine({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32000,
            message: `MCP stdio bridge error: ${message}`,
          },
        });
      } else if (!shutdownController.signal.aborted) {
        logStderr(`notification ${method || "unknown"} error: ${message}`);
      }
    }
  };

  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const inFlight = new Set<Promise<void>>();

  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) continue;
      const record = msg as Record<string, unknown>;
      const task = forwardMessage(record).finally(() => {
        inFlight.delete(task);
      });
      inFlight.add(task);
      // Keep the MCP handshake ordered: capture `Mcp-Session-Id` on initialize
      // and ensure `notifications/initialized` lands before subsequent calls.
      if (record.method === "initialize" || record.method === "notifications/initialized") {
        await task;
      }
    }

    if (inFlight.size > 0) {
      const drainTimer = setTimeout(() => shutdownController.abort(), EOF_DRAIN_TIMEOUT_MS);
      drainTimer.unref?.();
      try {
        await Promise.allSettled([...inFlight]);
      } finally {
        clearTimeout(drainTimer);
      }
    }

    if (mcpSessionId) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DELETE_TIMEOUT_MS);
      timer.unref?.();
      try {
        const delHeaders = buildHeaders();
        delete delHeaders["Content-Type"];
        delete delHeaders.Accept;
        await fetchImpl(url.toString(), {
          method: "DELETE",
          headers: delHeaders,
          redirect: "error",
          signal: controller.signal,
        });
      } catch {
        // Best-effort session teardown on EOF.
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    output.off("error", onOutputError);
  }
}
