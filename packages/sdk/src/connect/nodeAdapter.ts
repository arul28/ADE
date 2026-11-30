/**
 * Mount a `ConnectHandler` on Node's `http` server or Express:
 *
 *   http.createServer(toNodeListener(handler))
 *   app.use(toNodeListener(handler))              // other paths go to next(), body untouched
 *   app.use("/connect", toNodeListener(handler))  // mounted at its own path
 *   app.use("/api", toNodeListener(handler))      // under a prefix: routes at /api/connect/*
 *
 * A request outside the handler's `basePath` is passed on before its body is
 * read. A body a parser such as `express.json()` already read is reused. The
 * reply is written as fast as the client takes it, and stops when it leaves.
 */

import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { ConnectHandler } from "./handler.js";

export type NodeListenerOptions = {
  /** Largest request body accepted, in bytes. Default 1 MiB. */
  maxBodyBytes?: number;
};

type ExpressRequest = IncomingMessage & { originalUrl?: string; body?: unknown };

class BodyTooLarge extends Error {}

/**
 * The body, or `BodyTooLarge`. Past the limit the rest of the upload is read
 * and dropped (never buffered), so the socket stays open for the 413.
 */
function readBody(req: ExpressRequest, maxBytes: number): Promise<Uint8Array | string> {
  // A body parser ran first: the stream is drained, the parsed value is here.
  if (req.body !== undefined && req.readableEnded) {
    if (typeof req.body === "string") return Promise.resolve(req.body);
    if (req.body instanceof Uint8Array) return Promise.resolve(req.body);
    return Promise.resolve(JSON.stringify(req.body));
  }
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Uint8Array | string) => {
      if (tooLarge) return;
      const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
      size += bytes.byteLength;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(bytes);
    });
    req.on("end", () => {
      if (tooLarge) return;
      const body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }
      resolve(body);
    });
    req.on("error", reject);
  });
}

/** The pathname as the handler will see it (`new URL` normalizes `..` and encoding). */
function pathnameOf(path: string): string | null {
  try {
    return new URL(path, "http://localhost").pathname;
  } catch {
    return null;
  }
}

export function toNodeListener(handler: ConnectHandler, options: NodeListenerOptions = {}) {
  const maxBytes = options.maxBodyBytes ?? 1024 * 1024;
  return async (req: ExpressRequest, res: ServerResponse, next?: (error?: unknown) => void): Promise<void> => {
    const pass = () => (next ? next() : void res.writeHead(404).end());
    // Express strips a mount path from `req.url`; `originalUrl` keeps it. Use
    // whichever one is under `basePath` once normalized, as the handler sees it.
    const inBase = (candidate: string | undefined) => {
      const pathname = candidate === undefined ? null : pathnameOf(candidate);
      return pathname !== null && (pathname === handler.basePath || pathname.startsWith(`${handler.basePath}/`));
    };
    const path = [req.originalUrl, req.url].find(inBase);
    if (!path) {
      pass();
      return;
    }
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let finished = false;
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
        if (res.writableFinished) return;
        abort.abort();
        // The client left: stop reading the reply, whether or not it watches the signal.
        void reader?.cancel().catch(() => undefined);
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
      reader = response.body.getReader();
      while (!res.destroyed) {
        const { value, done } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        // Wait for the socket to take the chunk before reading the next one,
        // and drop the listener that lost the race.
        if (!res.write(value)) {
          const waiting = new AbortController();
          await Promise.race([once(res, "drain", { signal: waiting.signal }), once(res, "close", { signal: waiting.signal })]);
          waiting.abort();
        }
      }
      res.end();
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        if (!res.headersSent) res.writeHead(413, { "Content-Type": "application/json", Connection: "close" });
        res.end(JSON.stringify({ error: { code: "invalid_request", message: "The request body is too large." } }));
        return;
      }
      if (next) next(error);
      else if (!res.headersSent) res.writeHead(500).end();
      else res.end();
    } finally {
      // A reply the client left before (or during) is cancelled, so its source stops.
      if (reader && !finished) await reader.cancel().catch(() => undefined);
      reader?.releaseLock();
    }
  };
}
