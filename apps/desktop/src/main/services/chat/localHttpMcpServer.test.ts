import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createLocalHttpMcpServer, type LocalHttpMcpServer } from "./localHttpMcpServer";

describe("createLocalHttpMcpServer", () => {
  const servers: LocalHttpMcpServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  it("enforces Bearer auth and invokes registered MCP tools over loopback HTTP", async () => {
    const server = createLocalHttpMcpServer({
      name: "test-tools",
      tools: [
        {
          name: "echo_value",
          description: "Echo a string value",
          inputSchema: { value: z.string() },
          handler: async (args) => `echo:${String(args.value ?? "")}`,
        },
        {
          name: "no_args_tool",
          description: "Tool without an explicit inputSchema",
          handler: async (args) => `keys:${Object.keys(args).join(",")}`,
        },
      ],
    });
    servers.push(server);

    const [cfg1, cfg2] = await Promise.all([server.start(), server.start()]);
    expect(cfg1).toEqual(cfg2);
    expect(cfg1.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const authHeader = cfg1.headers.find((h) => h.name === "Authorization")?.value ?? "";
    expect(authHeader.startsWith("Bearer ")).toBe(true);

    // Wrong path -> 404
    const notFound = await fetch(cfg1.url.replace("/mcp", "/other"), { method: "POST" });
    expect(notFound.status).toBe(404);

    // Wrong method -> 405
    const badMethod = await fetch(cfg1.url, { method: "GET" });
    expect(badMethod.status).toBe(405);

    // Missing / wrong Bearer token -> 401
    const unauth = await fetch(cfg1.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong-token" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(unauth.status).toBe(401);

    // Invalid JSON -> 400
    const badJson = await fetch(cfg1.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: authHeader },
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);

    // Authorized tools/call -> invokes handler and returns MCP text content
    const callRes = await fetch(cfg1.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: authHeader,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "echo_value", arguments: { value: "hello" } },
      }),
    });
    expect(callRes.status).toBe(200);
    const text = await callRes.text();
    expect(text).toContain("echo:hello");

    // Tool registered without inputSchema receives empty args, never MCP SDK's internal extra object.
    const noArgsRes = await fetch(cfg1.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: authHeader,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "no_args_tool", arguments: {} },
      }),
    });
    expect(noArgsRes.status).toBe(200);
    const noArgsText = await noArgsRes.text();
    expect(noArgsText).toContain("keys:");
    expect(noArgsText).not.toContain("signal");
    expect(noArgsText).not.toContain("requestId");

    await server.close();
    expect(server.config).toBeNull();
  });
});
