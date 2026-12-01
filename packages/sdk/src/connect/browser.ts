/**
 * `@daex-dev/sdk/connect/browser`: the page side of `createConnectHandler`.
 * No secrets live here; the page only talks to the app's own server. Types
 * come from the shared `types.ts` with `import type`, so this bundle has no
 * runtime import at all.
 *
 *   const connect = createConnectClient({ baseUrl: "/connect" });
 *   const { providers } = await connect.providers();
 *   await connect.signIn("cursor");
 *   await connect.signIn("codex", { askForRedirectUrl: () => prompt("Paste the address you ended on") });
 *   for await (const event of connect.respond({ provider: "codex", prompt: "Hi" })) …
 */

import type {
  ConnectBrowserRequest,
  ConnectEvent,
  ConnectModel,
  ConnectProviderId,
  ConnectProviderInfo,
  ConnectSignInStatus,
} from "./types.js";

export type {
  ConnectBrowserRequest,
  ConnectEvent,
  ConnectMessage,
  ConnectModel,
  ConnectProviderId,
  ConnectProviderInfo,
  ConnectResponseFormat,
  ConnectSignInStatus,
} from "./types.js";

export type ConnectProviderRow = ConnectProviderInfo & { status: ConnectSignInStatus };

export type ConnectClientError = { code: string; message: string; provider?: string; retryable?: boolean; manageUrl?: string };

export class ConnectClientFailure extends Error {
  readonly code: string;
  readonly detail: ConnectClientError;
  /** The HTTP status of the failed call, when it came from a response. */
  readonly status?: number;
  constructor(detail: ConnectClientError, status?: number) {
    super(detail.message);
    this.name = "ConnectClientFailure";
    this.code = detail.code;
    this.detail = detail;
    this.status = status;
  }
}

export type ConnectClientOptions = {
  /** Where `createConnectHandler` is mounted. Default `/connect`. */
  baseUrl?: string;
  /** Extra headers for every call (e.g. the app's own auth). */
  headers?: Record<string, string> | (() => Record<string, string>);
  fetch?: typeof fetch;
};

export type SignInOptions = {
  /**
   * Opens the provider's page. Default: a tab reserved with `window.open`
   * before any network call (so a popup blocker allows it), then pointed at the
   * page. Return the window when you open one, so it can be closed at the end.
   */
  open?: (url: string) => unknown;
  /**
   * ChatGPT only. OpenAI sends the browser back to `http://127.0.0.1:…`, which a
   * web page cannot receive: ask the user to paste the address the tab ended on
   * (it shows "can't connect", which is expected).
   */
  askForRedirectUrl?: () => Promise<string | null | undefined> | string | null | undefined;
  /** Cursor only: how often to check whether the user finished. Default 2 s. */
  pollMs?: number;
  signal?: AbortSignal;
};

export function createConnectClient(options: ConnectClientOptions = {}) {
  const base = (options.baseUrl ?? "/connect").replace(/\/$/, "");
  const doFetch = options.fetch ?? fetch.bind(globalThis);
  const headers = () => ({ ...(typeof options.headers === "function" ? options.headers() : options.headers ?? {}) });

  const call = async <T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> => {
    const response = await doFetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: { ...headers(), Accept: "application/json", ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
      credentials: "include",
    });
    const value = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const error = (value.error ?? { code: "http_error", message: `HTTP ${response.status}` }) as ConnectClientError;
      throw new ConnectClientFailure(error, response.status);
    }
    return value as T;
  };

  type PageHandle = { close?: () => void; opener?: unknown; location?: { href: string } } | null;
  const windowOpen = (globalThis as { open?: (url: string, target: string, features?: string) => PageHandle }).open;

  /**
   * A tab reserved while the click still counts as user activation; the
   * provider's page is loaded into it once the server answers. A custom
   * `open` is called with the page instead.
   */
  const reservePage = (signInOptions: SignInOptions | undefined) => {
    const reserved: PageHandle = signInOptions?.open ? null : windowOpen?.("about:blank", "_blank") ?? null;
    return {
      show(url: string): unknown {
        if (signInOptions?.open) return signInOptions.open(url);
        if (reserved?.location) {
          reserved.opener = null;
          reserved.location.href = url;
          return reserved;
        }
        return windowOpen?.(url, "_blank", "noopener");
      },
      discard() {
        closePage(reserved);
      },
    };
  };

  const closePage = (handle: unknown) => {
    try {
      (handle as { close?: () => void } | null)?.close?.();
    } catch {
      // A cross-origin window may refuse; it is harmless to leave open.
    }
  };

  const cancelledFailure = (provider: ConnectProviderId) =>
    new ConnectClientFailure({ code: "sign_in_cancelled", message: "The sign-in was cancelled.", provider });

  const signInWithCodex = async (signInOptions: SignInOptions | undefined): Promise<void> => {
    if (!signInOptions?.askForRedirectUrl) {
      throw new ConnectClientFailure({ code: "invalid_request", message: "ChatGPT sign-in on the web needs askForRedirectUrl." });
    }
    const reserved = reservePage(signInOptions);
    let started: { signInId: string; url: string };
    try {
      started = await call<{ signInId: string; url: string }>("/codex/start", { method: "POST", body: {} });
    } catch (error) {
      reserved.discard();
      throw error;
    }
    const page = reserved.show(started.url);
    const callbackUrl = await signInOptions.askForRedirectUrl();
    closePage(page);
    if (!callbackUrl) throw cancelledFailure("codex");
    await call("/codex/complete", { method: "POST", body: { signInId: started.signInId, callbackUrl } });
  };

  const signInWithCursor = async (signInOptions: SignInOptions | undefined): Promise<void> => {
    const reserved = reservePage(signInOptions);
    let started: { signInId: string; url: string };
    try {
      started = await call<{ signInId: string; url: string }>("/cursor/start", { method: "POST", body: {} });
    } catch (error) {
      reserved.discard();
      throw error;
    }
    const page = reserved.show(started.url);
    const pollMs = signInOptions?.pollMs ?? 2000;
    let failedPolls = 0;
    try {
      while (true) {
        if (signInOptions?.signal?.aborted) throw cancelledFailure("cursor");
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        let status: { state: string; error?: ConnectClientError };
        try {
          status = await call<{ state: string; error?: ConnectClientError }>(`/cursor/status?signInId=${encodeURIComponent(started.signInId)}`);
          failedPolls = 0;
        } catch (error) {
          // A dropped connection or a server blip: the attempt's state is still
          // there, so ask again a few times before giving up.
          // A server error (5xx) or no response at all; a 4xx (unknown attempt, signed out) is final.
          const transient = !(error instanceof ConnectClientFailure) || (error.status ?? 0) >= 500;
          if (!transient || ++failedPolls > 5) throw error;
          continue;
        }
        if (status.state === "done") return;
        if (status.state === "failed") {
          throw new ConnectClientFailure(status.error ?? { code: "sign_in_failed", message: "Cursor's sign-in did not finish.", provider: "cursor" });
        }
      }
    } finally {
      closePage(page);
    }
  };

  const signInFlows: Record<ConnectProviderId, (signInOptions: SignInOptions | undefined) => Promise<void>> = {
    codex: signInWithCodex,
    cursor: signInWithCursor,
  };

  return {
    providers: () => call<{ providers: ConnectProviderRow[] }>("/providers"),

    /** Run a provider's sign-in. Resolves when the server holds the sign-in. */
    signIn: (provider: ConnectProviderId, signInOptions?: SignInOptions): Promise<void> => signInFlows[provider](signInOptions),

    /** `revoked`: whether the provider confirmed the sign-out (null when there was nothing to revoke). */
    signOut: (provider: ConnectProviderId) => call<{ ok: true; revoked: boolean | null }>(`/${provider}/sign-out`, { method: "POST", body: {} }),

    models: (provider: ConnectProviderId) => call<{ models: ConnectModel[] }>(`/models?provider=${provider}`),

    /**
     * Stream a reply. Throws `ConnectClientFailure` for sign-in, plan and
     * provider errors, and for a reply cut off before it finished. Stopping
     * early (`break`) closes the connection, so the server stops generating.
     */
    async *respond(request: ConnectBrowserRequest): AsyncGenerator<ConnectEvent> {
      const { signal, ...payload } = request;
      const response = await doFetch(`${base}/respond`, {
        method: "POST",
        headers: { ...headers(), "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(payload),
        credentials: "include",
        ...(signal ? { signal } : {}),
      });
      if (!response.ok || !response.body) {
        const value = (await response.json().catch(() => ({}))) as { error?: ConnectClientError };
        throw new ConnectClientFailure(value.error ?? { code: "http_error", message: `HTTP ${response.status}` });
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;
      try {
        while (!finished) {
          const { value, done } = await reader.read();
          if (done) {
            throw new ConnectClientFailure({ code: "provider_error", message: "The reply was cut off before it finished.", retryable: true });
          }
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf("\n\n");
          while (boundary !== -1 && !finished) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            const parsed = data ? (JSON.parse(data) as Record<string, unknown>) : {};
            if (event === "text") yield { type: "text", delta: String(parsed.delta ?? "") };
            else if (event === "raw") yield { type: "raw", provider: parsed.provider as ConnectProviderId, event: parsed.event };
            else if (event === "error") throw new ConnectClientFailure(parsed as ConnectClientError);
            else if (event === "done") {
              finished = true;
              yield {
                type: "done",
                text: String(parsed.text ?? ""),
                ...(typeof parsed.model === "string" ? { model: parsed.model } : {}),
                ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
                ...(parsed.response === undefined ? {} : { response: parsed.response }),
              };
            }
            boundary = buffer.indexOf("\n\n");
          }
        }
      } finally {
        // After `done` this only closes the rest of the body; before it, it stops the server.
        await reader.cancel().catch(() => undefined);
      }
    },
  };
}

export type ConnectClient = ReturnType<typeof createConnectClient>;
