/**
 * Mount a `ConnectHandler` on Node's `http` server or Express:
 *
 *   http.createServer(toNodeListener(handler))
 *   app.use(toNodeListener(handler))              // other paths go to next(), body untouched
 *   app.use("/connect", toNodeListener(handler))  // works too (reads req.originalUrl)
 *   app.use("/api", toNodeListener(handler))      // routes at /api/connect/* or, with basePath "/api/connect", the same
 *
 * A request outside the handler's `basePath` is passed on before its body is
 * read. A body a parser such as `express.json()` already read is reused.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { ConnectHandler } from "./handler.js";

export type NodeListenerOptions = {
  /** Largest request body accepted, in bytes. Default 1 MiB. */
  maxBodyBytes?: number;
};

type ExpressRequest = IncomingMessage & { originalUrl?: string; body?: unknown };

class BodyTooLarge extends Error {}

async function readBody(req: ExpressRequest, maxBytes: number): Promise<Uint8Array | string | undefined> {
  // A body parser ran first: the stream is drained, the parsed value is here.
  if (req.body !== undefined && req.readableEnded) {
    if (typeof req.body === "string") return req.body;
    if (req.body instanceof Uint8Array) return req.body;
    return JSON.stringify(req.body);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : (chunk as Uint8Array);
    size += bytes.byteLength;
    if (size > maxBytes) throw new BodyTooLarge();
    chunks.push(bytes);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export function toNodeListener(handler: ConnectHandler, options: NodeListenerOptions = {}) {
  const maxBytes = options.maxBodyBytes ?? 1024 * 1024;
  return async (req: ExpressRequest, res: ServerResponse, next?: (error?: unknown) => void): Promise<void> => {
    const pass = () => (next ? next() : void res.writeHead(404).end());
    try {
      // Express strips a mount path from `req.url`; `originalUrl` keeps it. Use
      // whichever one is under `basePath`, so both mounting styles work.
      const inBase = (candidate: string | undefined) => {
        const pathname = candidate?.split("?")[0];
        return pathname !== undefined && (pathname === handler.basePath || pathname.startsWith(`${handler.basePath}/`));
      };
      const path = [req.originalUrl, req.url].find(inBase);
      if (!path) {
        pass();
        return;
      }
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
      const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req, maxBytes);
      const request = new Request(`${protocol}://${host}${path}`, {
        method,
        headers,
        signal: abort.signal,
        ...(body !== undefined ? { body } : {}),
      });
      const response = await handler(request);
      if (!response) {
        pass();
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
      if (error instanceof BodyTooLarge) {
        if (!res.headersSent) res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: "invalid_request", message: "The request body is too large." } }));
        return;
      }
      if (next) next(error);
      else if (!res.headersSent) res.writeHead(500).end();
      else res.end();
    }
  };
}
