/**
 * Sign in with ChatGPT on the machine the user is sitting at (a desktop app, a
 * CLI, an Electron main process). Listens on `127.0.0.1` for OpenAI's redirect,
 * so the user never copies anything. Node only.
 *
 * The result is a credential this device holds. To use it from a server, send
 * it there once (`POST …/codex/import` on `createConnectHandler`) and drop the
 * local copy: refresh tokens rotate, so only one holder can keep it alive.
 */

import type { AddressInfo } from "node:net";

import { completeCodexSignIn, startCodexSignIn, type StartCodexSignInOptions } from "./codexAuth.js";
import { ConnectError } from "./errors.js";
import type { CodexCredential } from "./types.js";

export type CodexDeviceSignInOptions = Omit<StartCodexSignInOptions, "redirectUri"> & {
  /** Opens the sign-in page. Without it, use `onUrl` to show the link yourself. */
  openBrowser?: (url: string) => void | Promise<void>;
  /** Always called with the sign-in link before waiting. */
  onUrl?: (url: string) => void;
  /** Preferred port; another free one is used when it is taken. Default 1455. */
  port?: number;
  /** Default 10 minutes. */
  timeoutMs?: number;
  signal?: AbortSignal;
  fetch?: typeof fetch;
};

const DONE_PAGE = `<!doctype html><meta charset="utf-8"><title>Signed in</title>
<body style="font-family:system-ui;padding:3rem;text-align:center"><h1>You're signed in</h1><p>You can close this tab.</p></body>`;
const FAILED_PAGE = `<!doctype html><meta charset="utf-8"><title>Sign-in failed</title>
<body style="font-family:system-ui;padding:3rem;text-align:center"><h1>Sign-in didn't finish</h1><p>Go back to the app and try again.</p></body>`;

export async function signInWithCodexOnThisDevice(options: CodexDeviceSignInOptions): Promise<CodexCredential> {
  const cancelled = () => new ConnectError("sign_in_cancelled", "The sign-in was cancelled.", { provider: "codex" });
  if (options.signal?.aborted) throw cancelled();
  const http = await import("node:http");
  const server = http.createServer();
  const listen = (port: number) =>
    new Promise<number>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve((server.address() as AddressInfo).port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    });

  let port: number;
  try {
    port = await listen(options.port ?? 1455);
  } catch {
    port = await listen(0);
  }

  try {
    // Inside the try, so a refused option still closes the listener.
    const { url, pending } = await startCodexSignIn({ ...options, redirectUri: `http://127.0.0.1:${port}/auth/callback` });
    const callback = await new Promise<URL>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new ConnectError("sign_in_failed", "The sign-in timed out.", { provider: "codex" })),
        options.timeoutMs ?? 10 * 60 * 1000,
      );
      timeout.unref?.();
      const onAbort = () => reject(cancelled());
      options.signal?.addEventListener("abort", onAbort, { once: true });
      server.on("request", (req, res) => {
        let requestUrl: URL;
        try {
          requestUrl = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
        } catch {
          res.writeHead(400).end();
          return;
        }
        if (requestUrl.pathname !== "/auth/callback") {
          res.writeHead(404).end();
          return;
        }
        // Only the attempt this listener started may finish it.
        if (requestUrl.searchParams.get("state") !== pending.state) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }).end(FAILED_PAGE);
          return;
        }
        const ok = !requestUrl.searchParams.get("error") && requestUrl.searchParams.get("code");
        res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" }).end(ok ? DONE_PAGE : FAILED_PAGE);
        clearTimeout(timeout);
        options.signal?.removeEventListener("abort", onAbort);
        resolve(requestUrl);
      });
      options.onUrl?.(url);
      if (options.openBrowser) {
        void Promise.resolve(options.openBrowser(url)).catch(() => {
          // The link still reached the host through onUrl.
        });
      }
    });
    return await completeCodexSignIn(pending, callback, { fetch: options.fetch, signal: options.signal });
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
}
