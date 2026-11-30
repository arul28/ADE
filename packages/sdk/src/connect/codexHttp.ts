/** Shared plumbing for the Codex modules: one fetch wrapper, one JSON reader. */

import { cancelledError, ConnectError } from "./errors.js";

export const CODEX_API_BASE = "https://api.openai.com/v1";

export type CodexCallOptions = { fetch?: typeof fetch; signal?: AbortSignal };

/**
 * `fetch` with one failure mapping: a network failure is `provider_unavailable`
 * (retryable), an abort is `cancelled`. `what` names the service in the message.
 */
export async function codexFetch(url: string, init: RequestInit, options: CodexCallOptions, what: string): Promise<Response> {
  const doFetch = options.fetch ?? fetch;
  const signal = init.signal ?? options.signal;
  try {
    return await doFetch(url, { ...init, ...(signal ? { signal } : {}) });
  } catch (cause) {
    if (signal?.aborted) throw cancelledError("codex");
    throw new ConnectError("provider_unavailable", `Could not reach ${what}.`, { provider: "codex", retryable: true, cause });
  }
}

export async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const value = (await response.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
