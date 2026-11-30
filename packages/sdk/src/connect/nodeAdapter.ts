/**
 * Mount a `ConnectHandler` on Node's `http` server or Express:
 *
 *   http.createServer(toNodeListener(handler))
 *   app.use(toNodeListener(handler))        // calls next() for other paths
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { ConnectHandler } from "./handler.js";

export function toNodeListener(handler: ConnectHandler) {
  return async (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void): Promise<void> => {
    try {
      const host = req.headers.host ?? "localhost";
      const protocol = (req.socket as { encrypted?: boolean }).encrypted ? "https" : "http";
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
        else if (typeof value === "string") headers.set(name, value);
      }
      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) abort.abort();
      });
      const method = req.method ?? "GET";
      let bodyBytes: Uint8Array | undefined;
      if (method !== "GET" && method !== "HEAD") {
        const chunks: Uint8Array[] = [];
        for await (const chunk of req) chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : (chunk as Uint8Array));
        bodyBytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
        let offset = 0;
        for (const chunk of chunks) {
          bodyBytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
      }
      const request = new Request(`${protocol}://${host}${req.url ?? "/"}`, {
        method,
        headers,
        signal: abort.signal,
        ...(bodyBytes ? { body: bodyBytes } : {}),
      });
      const response = await handler(request);
      if (!response) {
        if (next) next();
        else res.writeHead(404).end();
        return;
      }
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      if (!response.body) {
        res.end();
        return;
      }
      const reader = response.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        res.write(value);
      }
      res.end();
    } catch (error) {
      if (next) next(error);
      else if (!res.headersSent) res.writeHead(500).end();
      else res.end();
    }
  };
}
