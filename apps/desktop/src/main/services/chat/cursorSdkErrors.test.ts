import { describe, expect, it } from "vitest";
import { cursorSdkResultWithStreamFailure } from "./cursorSdkErrors";
import {
  CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT,
  classifyCursorSdkErrorText,
  isCursorSdkBackoffErrorText,
  isCursorSdkStaleAccessTokenText,
  isCursorSdkTransportErrorText,
  readCursorSdkBlockedInlineMcpServers,
  readCursorSdkStaleTokenFailure,
  sendCursorSdkSkippingBlockedInlineMcp,
} from "./cursorSdkProtocol";
import { isUsageLimitChatError } from "../../../shared/chatAutoResume";

describe("readCursorSdkStaleTokenFailure", () => {
  it("reads the worker's terminal ERROR event into the failure the turn re-throws", () => {
    expect(readCursorSdkStaleTokenFailure({
      type: "status",
      status: "ERROR",
      adeErrorCode: CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT,
      adeErrorDetail: {
        message: `${CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT} Cursor request ID: req-9`,
        code: "unauthenticated",
        requestId: "req-9",
      },
    }, "turn-1")).toEqual({
      turnId: "turn-1",
      message: `${CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT} Cursor request ID: req-9`,
      code: "unauthenticated",
      requestId: "req-9",
    });
  });

  it("falls back to the code, then to the canonical text, when the detail is thin", () => {
    expect(readCursorSdkStaleTokenFailure({
      adeErrorCode: CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT,
    }, "turn-2")).toEqual({ turnId: "turn-2", message: CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT });
  });

  it("returns null for any other terminal error, so it is surfaced normally", () => {
    expect(readCursorSdkStaleTokenFailure({
      adeErrorCode: "Invalid API key",
      adeErrorDetail: { message: "Invalid API key", code: "unauthenticated" },
    }, "turn-3")).toBeNull();
    expect(readCursorSdkStaleTokenFailure(null, "turn-4")).toBeNull();
  });
});

describe("classifyCursorSdkErrorText", () => {
  it.each([
    "You're out of usage. Switch to Auto, or ask your admin to increase your limit.",
  ])("classifies Cursor quota exhaustion as a usage limit without retry backoff", (text) => {
    expect(classifyCursorSdkErrorText(text)).toBe("rate_limit");
    expect(isCursorSdkBackoffErrorText(text)).toBe(false);
    expect(isUsageLimitChatError({ message: text })).toBe(true);
  });

  it.each([
    "Agent agent-1 already has active run",
    "Agent agent-1 already has an active run",
    "Cursor agent is already running another task. (agent_busy)",
  ])("classifies %s as busy, so a dead worker's run can be cleared", (text) => {
    expect(classifyCursorSdkErrorText(text)).toBe("busy");
  });

  it("classifies write ECANCELED as a transport failure", () => {
    // The 2026-08-11 incident: this killed a run and poisoned the agent thread.
    expect(isCursorSdkTransportErrorText("[internal] write ECANCELED")).toBe(true);
    expect(classifyCursorSdkErrorText("[internal] write ECANCELED")).toBe("network");
  });

  it("classifies the other socket teardown errors as transport failures", () => {
    for (const text of ["write EPIPE", "Error [ERR_STREAM_WRITE_AFTER_END]: write after end"]) {
      expect(classifyCursorSdkErrorText(text)).toBe("network");
    }
  });

  it("still prefers backoff classification over transport for rate-limited stream closures", () => {
    expect(classifyCursorSdkErrorText(
      "[internal] Stream closed with error code NGHTTP2_ENHANCE_YOUR_CALM",
    )).toBe("rate_limit");
  });

  // 429 counts only as a status. A Windows worker exit code (-1 as unsigned)
  // holds the digits and was shown as "Rate limited by Cursor".
  it.each([
    ["Cursor SDK worker exited (4294967295).", "worker_exit"],
    ["Cursor SDK worker IPC channel is closed.", "worker_exit"],
    ["Cursor SDK worker exited (1). Error: [internal] Stream closed with error code NGHTTP2_ENHANCE_YOUR_CALM", "rate_limit"],
    ["Request failed with status code 429", "rate_limit"],
    ["HTTP/1.1 429", "rate_limit"],
    ["error 429: slow", "rate_limit"],
    ["exit code 4294967295", "unknown"],
  ])("classifies %s as %s", (text, kind) => {
    expect(classifyCursorSdkErrorText(text)).toBe(kind);
  });
});

describe("isCursorSdkStaleAccessTokenText", () => {
  it("matches the SDK's expired-access-token signature", () => {
    // Verbatim from the incidents: the SDK never re-exchanges the token for
    // this shape, so every later send on the same worker repeats it.
    const message = "Authentication error If you are logged in, try logging out and back in.";
    expect(isCursorSdkStaleAccessTokenText(message)).toBe(true);
    // It arrives as the structured `code` as often as the message, and the
    // detail carries a request id alongside it.
    expect(isCursorSdkStaleAccessTokenText(null, `Code: ${message}`, "Cursor request ID: abc-123")).toBe(true);
    // The category renderers see is unchanged.
    expect(classifyCursorSdkErrorText(message)).toBe("auth");
  });

  it("does not match auth failures a fresh worker cannot fix", () => {
    for (const text of [
      "Authentication failed: Invalid API key",
      "unauthorized",
      "403 Forbidden",
      "Authentication error",
    ]) {
      expect(isCursorSdkStaleAccessTokenText(text)).toBe(false);
    }
  });
});

describe("cursorSdkResultWithStreamFailure", () => {
  it("marks successful wait results as errors after a stream failure", () => {
    const result = cursorSdkResultWithStreamFailure(
      {
        id: "run-1",
        requestId: "req-1",
        status: "finished",
        result: "partial result",
      },
      { message: "Stream closed with error code NGHTTP2_INTERNAL_ERROR", code: "network" },
      "local",
    );

    expect(result).toMatchObject({
      id: "run-1",
      requestId: "req-1",
      status: "error",
      result: "partial result",
      error: {
        message: "Stream closed with error code NGHTTP2_INTERNAL_ERROR",
        code: "network",
      },
    });
  });

  it("leaves existing SDK error results unchanged", () => {
    const result = {
      id: "run-2",
      status: "error",
      error: { message: "SDK failed", code: "resource_exhausted" },
    };

    expect(cursorSdkResultWithStreamFailure(result, { message: "stream failed" }, "cloud")).toBe(result);
  });
});

/** The SDK's refusal as it reaches the worker: wrapped in an UnknownAgentError. */
function inlineMcpBlocked(servers: Array<{ name: string; reason: string; message: string }>): Error {
  const message = `Inline mcpServers were rejected by team MCP policy and were not started: ${
    servers.map((server) => `${server.name} (${server.reason}): ${server.message}`).join("; ")
  }`;
  const blocked = Object.assign(new Error(message), { name: "InlineMcpServersBlockedError", servers });
  return Object.assign(new Error(message, { cause: blocked }), { name: "UnknownAgentError" });
}

describe("readCursorSdkBlockedInlineMcpServers", () => {
  it.each([
    ["the SDK's servers list", inlineMcpBlocked([{ name: "daex-cto", reason: "teamPolicy", message: "Blocked (admin)" }]), ["daex-cto"]],
    ["several servers", inlineMcpBlocked([
      { name: "daex-cto", reason: "teamPolicy", message: "Blocked; ask an admin" },
      { name: "caller-docs", reason: "teamPolicy", message: "Blocked" },
    ]), ["daex-cto", "caller-docs"]],
    ["only the text, as a plain error", new Error(
      "Inline mcpServers were rejected by team MCP policy and were not started: daex-cto (teamPolicy): Blocked; caller-docs (allowlist): Not on the list",
    ), ["daex-cto", "caller-docs"]],
    ["only the text, as a string", "UnknownAgentError: Inline mcpServers were rejected by team MCP policy and were not started: daex-cto (teamPolicy): x", ["daex-cto"]],
    ["the error's name with no servers it can read", Object.assign(new Error("blocked"), { name: "InlineMcpServersBlockedError", servers: [{}] }), []],
    ["the text with no server list", new Error("Inline mcpServers were rejected by team MCP policy"), []],
    ["another failure", new Error("network unreachable"), null],
    ["nothing", undefined, null],
  ])("reads %s", (_label, error, expected) => {
    expect(readCursorSdkBlockedInlineMcpServers(error)).toEqual(expected);
  });
});

describe("sendCursorSdkSkippingBlockedInlineMcp", () => {
  const cto = { type: "http", url: "http://127.0.0.1:1/mcp" };
  const docs = { type: "http", url: "http://127.0.0.1:2/mcp" };

  /** A send that refuses any start carrying a server the policy blocks, as Cursor does. */
  function policySend(blocked: string[], other?: Error) {
    const sent: Array<Record<string, unknown> | undefined> = [];
    const send = async (servers: Record<string, unknown> | undefined) => {
      sent.push(servers);
      const refused = blocked.filter((name) => servers && Object.hasOwn(servers, name));
      if (refused.length) {
        throw inlineMcpBlocked(refused.map((name) => ({ name, reason: "teamPolicy", message: "Blocked" })));
      }
      if (other && sent.length > 1) throw other;
      return "run-1";
    };
    return { sent, send };
  }

  it("retries once without the blocked server, keeping the others, and reports it", async () => {
    const { sent, send } = policySend(["daex-cto"]);
    await expect(sendCursorSdkSkippingBlockedInlineMcp({
      servers: { "daex-cto": cto, "caller-docs": docs },
      skip: [],
      send,
    })).resolves.toEqual({ result: "run-1", newlyBlocked: ["daex-cto"] });
    expect(sent).toEqual([{ "daex-cto": cto, "caller-docs": docs }, { "caller-docs": docs }]);
  });

  it("lets a CTO chat whose only inline server is blocked run with none", async () => {
    const { sent, send } = policySend(["daex-cto"]);
    await expect(sendCursorSdkSkippingBlockedInlineMcp({ servers: { "daex-cto": cto }, skip: [], send }))
      .resolves.toEqual({ result: "run-1", newlyBlocked: ["daex-cto"] });
    expect(sent).toEqual([{ "daex-cto": cto }, undefined]);
  });

  it("leaves a known blocked server out up front and reports nothing new", async () => {
    const { sent, send } = policySend(["daex-cto"]);
    await expect(sendCursorSdkSkippingBlockedInlineMcp({
      servers: { "daex-cto": cto, "caller-docs": docs },
      skip: ["daex-cto"],
      send,
    })).resolves.toEqual({ result: "run-1", newlyBlocked: [] });
    expect(sent).toEqual([{ "caller-docs": docs }]);
  });

  it("drops every inline server when the refusal names none it sent", async () => {
    const sent: Array<Record<string, unknown> | undefined> = [];
    const send = async (servers: Record<string, unknown> | undefined) => {
      sent.push(servers);
      if (servers) throw new Error("Inline mcpServers were rejected by team MCP policy");
      return "run-1";
    };
    await expect(sendCursorSdkSkippingBlockedInlineMcp({ servers: { "daex-cto": cto, "caller-docs": docs }, skip: [], send }))
      .resolves.toEqual({ result: "run-1", newlyBlocked: ["daex-cto", "caller-docs"] });
    expect(sent).toEqual([{ "daex-cto": cto, "caller-docs": docs }, undefined]);
  });

  it("throws a second refusal instead of trying again", async () => {
    const sent: Array<Record<string, unknown> | undefined> = [];
    const refusal = inlineMcpBlocked([{ name: "daex-cto", reason: "teamPolicy", message: "Blocked" }]);
    const send = async (servers: Record<string, unknown> | undefined) => {
      sent.push(servers);
      throw refusal;
    };
    await expect(sendCursorSdkSkippingBlockedInlineMcp({ servers: { "daex-cto": cto, "caller-docs": docs }, skip: [], send }))
      .rejects.toBe(refusal);
    expect(sent).toHaveLength(2);
  });

  it("throws a refusal with no inline servers to drop, without retrying", async () => {
    const { sent, send } = policySend([]);
    const refusal = inlineMcpBlocked([{ name: "daex-cto", reason: "teamPolicy", message: "Blocked" }]);
    const refusingSend = async (servers: Record<string, unknown> | undefined) => {
      await send(servers);
      throw refusal;
    };
    await expect(sendCursorSdkSkippingBlockedInlineMcp({ servers: undefined, skip: [], send: refusingSend }))
      .rejects.toBe(refusal);
    await expect(sendCursorSdkSkippingBlockedInlineMcp({ servers: { "daex-cto": cto }, skip: ["daex-cto"], send: refusingSend }))
      .rejects.toBe(refusal);
    expect(sent).toEqual([undefined, undefined]);
  });

  it("reports no block when the retry fails for another reason, so the next turn finds it again", async () => {
    const outage = new Error("network unreachable");
    const { sent, send } = policySend(["daex-cto"], outage);
    await expect(sendCursorSdkSkippingBlockedInlineMcp({ servers: { "daex-cto": cto }, skip: [], send }))
      .rejects.toBe(outage);
    expect(sent).toEqual([{ "daex-cto": cto }, undefined]);
  });
});
