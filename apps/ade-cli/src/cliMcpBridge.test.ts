import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  parseLoopbackMcpBridgeUrl,
  parseMcpBridgeHeaders,
  runMcpStdioBridge,
} from "./cliMcpBridge";

describe("cliMcpBridge", () => {
  it("accepts loopback URLs and rejects remote hosts", () => {
    expect(parseLoopbackMcpBridgeUrl("http://127.0.0.1:4321/mcp").hostname).toBe("127.0.0.1");
    expect(parseLoopbackMcpBridgeUrl("http://localhost:4321/mcp").hostname).toBe("localhost");
    expect(parseLoopbackMcpBridgeUrl("http://[::1]:4321/mcp").hostname).toBe("[::1]");
    expect(() => parseLoopbackMcpBridgeUrl("https://example.com/mcp")).toThrow(/non-loopback/i);
    expect(() => parseLoopbackMcpBridgeUrl("file:///etc/passwd")).toThrow(/unsupported protocol/i);
    expect(() => parseLoopbackMcpBridgeUrl("")).toThrow(/Missing ADE_MCP_BRIDGE_URL/);
  });

  it("parses string headers from JSON", () => {
    expect(parseMcpBridgeHeaders('{"Authorization":"Bearer tok","X-Test":"1"}')).toEqual({
      Authorization: "Bearer tok",
      "X-Test": "1",
    });
    expect(parseMcpBridgeHeaders("")).toEqual({});
    expect(() => parseMcpBridgeHeaders("not-json")).toThrow(/Invalid ADE_MCP_BRIDGE_HEADERS_JSON/);
  });

  it("bridges stdio JSON-RPC to Streamable HTTP with Mcp-Session-Id, SSE, ping, and EOF DELETE", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const written: string[] = [];
    output.on("data", (chunk) => written.push(chunk.toString("utf8")));

    const calls: Array<{ method: string; headers: Record<string, string>; body: string | null }> = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        method: init?.method ?? "GET",
        headers,
        body: typeof init?.body === "string" ? init.body : null,
      });
      if (init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      if (parsed.method === "initialize") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { protocolVersion: "2025-03-26" } }),
          {
            status: 200,
            headers: { "content-type": "application/json", "mcp-session-id": "sess-42" },
          },
        );
      }
      if (parsed.method === "tools/call") {
        return new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { content: [{ type: "text", text: "ok" }] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;

    const done = runMcpStdioBridge({
      input,
      output,
      fetchImpl: fetchMock,
      url: "http://127.0.0.1:41234/mcp",
      headers: { Authorization: "Bearer secret-tok" },
    });

    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "replyNow" } })}\n`);
    input.end();

    await done;

    const lines = written.join("").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toEqual([
      { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26" } },
      { jsonrpc: "2.0", id: 2, result: {} },
      { jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "ok" }] } },
    ]);

    const toolCall = calls.find((c) => c.body?.includes("tools/call"));
    expect(toolCall?.headers["Mcp-Session-Id"]).toBe("sess-42");
    expect(toolCall?.headers.Authorization).toBe("Bearer secret-tok");

    const delCall = calls.find((c) => c.method === "DELETE");
    expect(delCall?.headers["Mcp-Session-Id"]).toBe("sess-42");
  });
});
