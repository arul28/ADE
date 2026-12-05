import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { ZodTypeAny } from "zod";

export type LocalHttpMcpTool = {
  name: string;
  description: string;
  inputSchema?: Record<string, ZodTypeAny>;
  handler: (args: Record<string, unknown>) => Promise<string> | string;
};

export type LocalHttpMcpServerConfig = {
  type: "http";
  name: string;
  url: string;
  oauth: false;
  headers: Array<{ name: string; value: string }>;
};

export type LocalHttpMcpServer = {
  readonly config: LocalHttpMcpServerConfig | null;
  start(): Promise<LocalHttpMcpServerConfig>;
  close(): Promise<void>;
};

type McpSdkModules = {
  McpServer: typeof import("@modelcontextprotocol/sdk/server/mcp.js").McpServer;
  StreamableHTTPServerTransport: typeof import("@modelcontextprotocol/sdk/server/streamableHttp.js").StreamableHTTPServerTransport;
};

const MAX_REQUEST_BODY_BYTES = 8 * 1024 * 1024;
const JSONRPC_VERSION = "2.0";

let cachedMcpSdkPromise: Promise<McpSdkModules> | null = null;

function loadMcpSdk(): Promise<McpSdkModules> {
  if (!cachedMcpSdkPromise) {
    cachedMcpSdkPromise = Promise.all([
      import("@modelcontextprotocol/sdk/server/mcp.js"),
      import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
    ]).then(([mcpMod, httpMod]) => ({
      McpServer: mcpMod.McpServer,
      StreamableHTTPServerTransport: httpMod.StreamableHTTPServerTransport,
    })).catch((error) => {
      cachedMcpSdkPromise = null;
      throw error;
    });
  }
  return cachedMcpSdkPromise;
}

function hasValidBearerToken(authorization: string | undefined, token: string): boolean {
  if (!authorization) return false;
  const separator = authorization.indexOf(" ");
  if (separator === -1 || authorization.slice(0, separator).toLowerCase() !== "bearer") return false;
  const actual = Buffer.from(authorization.slice(separator + 1));
  const expected = Buffer.from(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function writeJsonError(
  res: http.ServerResponse,
  statusCode: number,
  message: string,
  headers: Record<string, string> = {},
): void {
  if (res.headersSent) return;
  res.writeHead(statusCode, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify({
    jsonrpc: JSONRPC_VERSION,
    error: { code: -32603, message },
    id: null,
  }));
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    totalBytes += buf.length;
    if (totalBytes > MAX_REQUEST_BODY_BYTES) {
      const error = new Error("MCP request body exceeded size limit");
      (error as Error & { statusCode?: number }).statusCode = 413;
      throw error;
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Lightweight loopback HTTP MCP server for per-session runtime tool sets
 * (such as the CTO operator tools). Loads `@modelcontextprotocol/sdk` lazily
 * on first start so neither the brain nor Electron main pays for it at boot,
 * and avoids pulling `@factory/droid-sdk` + `libsodium-sumo` into `cli.cjs`,
 * `bootstrap.cjs`, or `main.cjs`.
 */
export function createLocalHttpMcpServer(options: {
  name: string;
  version?: string;
  tools: readonly LocalHttpMcpTool[];
}): LocalHttpMcpServer {
  const serverName = options.name;
  const serverVersion = options.version ?? "1.0.0";
  const tools = options.tools;

  let httpServer: http.Server | null = null;
  let url: string | null = null;
  let token: string | null = null;
  let mcpSdk: McpSdkModules | null = null;
  let startingPromise: Promise<LocalHttpMcpServerConfig> | null = null;

  const currentConfig = (): LocalHttpMcpServerConfig | null => {
    if (!url || !token) return null;
    return {
      type: "http",
      name: serverName,
      url,
      oauth: false,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    };
  };

  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    if (!token || !hasValidBearerToken(req.headers.authorization, token)) {
      writeJsonError(res, 401, "Unauthorized", { "www-authenticate": "Bearer" });
      return;
    }
    const sdk = mcpSdk ?? (mcpSdk = await loadMcpSdk());
    const server = new sdk.McpServer({ name: serverName, version: serverVersion });
    for (const sdkTool of tools) {
      server.registerTool(
        sdkTool.name,
        {
          description: sdkTool.description,
          // `@modelcontextprotocol/sdk` 1.29 accepts Zod v4 shapes natively.
          ...(sdkTool.inputSchema ? { inputSchema: sdkTool.inputSchema as never } : {}),
        },
        async (input: Record<string, unknown>) => {
          const text = await sdkTool.handler(input);
          return { content: [{ type: "text" as const, text: String(text) }] };
        },
      );
    }
    const transport = new sdk.StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      const body = await readJsonBody(req);
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      const statusCode = typeof (error as { statusCode?: unknown })?.statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : error instanceof SyntaxError
          ? 400
          : 500;
      writeJsonError(res, statusCode, error instanceof Error ? error.message : "Internal server error");
      await transport.close();
      await server.close();
    }
  };

  return {
    get config() {
      return currentConfig();
    },
    async start(): Promise<LocalHttpMcpServerConfig> {
      const existing = currentConfig();
      if (existing) return existing;
      if (startingPromise) return startingPromise;
      startingPromise = (async () => {
        mcpSdk = await loadMcpSdk();
        const nextToken = randomBytes(32).toString("base64url");
        const nextServer = http.createServer((req, res) => {
          void handleRequest(req, res);
        });
        nextServer.listen(0, "127.0.0.1");
        await once(nextServer, "listening");
        const address = nextServer.address();
        if (!address || typeof address === "string") {
          nextServer.close();
          throw new Error("Unable to determine local HTTP MCP server address");
        }
        httpServer = nextServer;
        token = nextToken;
        url = `http://127.0.0.1:${address.port}/mcp`;
        const started = currentConfig();
        if (!started) {
          throw new Error("Unable to start local HTTP MCP server");
        }
        return started;
      })().finally(() => {
        startingPromise = null;
      });
      return startingPromise;
    },
    async close(): Promise<void> {
      if (startingPromise) {
        await startingPromise.catch(() => {});
      }
      const server = httpServer;
      httpServer = null;
      url = null;
      token = null;
      if (!server) return;
      server.closeAllConnections?.();
      server.close();
      await once(server, "close");
    },
  };
}
