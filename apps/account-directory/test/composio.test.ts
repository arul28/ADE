import { describe, expect, it, vi } from "vitest";
import {
  classifyComposioToolTier,
  DAEX_CLOUD_WHERE_KEY,
  effectiveTierPolicy,
  projectsAllowsProject,
  whereAllowsMachine,
} from "../src/composio/contract";
import { searchedAccounts } from "../src/composio/client";
import { safeComposioReturnUrl } from "../src/composio/pages";
import { handleComposioRequest, type ComposioEnv } from "../src/composio/routes";
import { computeApprovalDedupKey, deleteComposioAccount, upsertInitializingConnection } from "../src/composio/store";
import { makeEnv, mintToken } from "./helpers";
import { sqliteD1 } from "./sqliteD1";

describe("Composio connections security and MCP gateway contract", () => {
  it("enforces Where scoping (including DAEX Cloud and keptSeparate), stricter-only tier policies, conservative tool classification, and safe callback URLs", () => {
    // Where scoping: everywhere, only, except, DAEX Cloud, and keptSeparate
    expect(whereAllowsMachine({ mode: "everywhere", machines: [] }, "mac-1", false)).toBe(true);
    expect(whereAllowsMachine({ mode: "everywhere", machines: [] }, "mac-1", false, true)).toBe(false);
    expect(whereAllowsMachine({ mode: "except", machines: ["mac-2"] }, "mac-1", false, true)).toBe(false);
    expect(whereAllowsMachine({ mode: "only", machines: ["mac-1"] }, "mac-1", false, true)).toBe(true);
    expect(whereAllowsMachine({ mode: "only", machines: [DAEX_CLOUD_WHERE_KEY] }, "cloud-box-99", true)).toBe(true);
    expect(whereAllowsMachine({ mode: "only", machines: [DAEX_CLOUD_WHERE_KEY] }, "mac-1", false)).toBe(false);
    expect(whereAllowsMachine({ mode: "except", machines: [DAEX_CLOUD_WHERE_KEY] }, "cloud-box-99", true)).toBe(false);

    // Projects scoping: all, only, except, rename aliases, and personal chats
    expect(projectsAllowsProject({ mode: "all", projects: [], personalChats: true }, ["repo:github.com/acme/app"], false)).toBe(true);
    expect(projectsAllowsProject({ mode: "all", projects: [], personalChats: false }, [], true)).toBe(false);
    expect(projectsAllowsProject(
      { mode: "only", projects: ["repo:github.com/acme/old-name"], personalChats: false },
      ["repo:github.com/acme/new-name", "repo:github.com/acme/old-name"],
      false,
    )).toBe(true);
    expect(projectsAllowsProject(
      { mode: "only", projects: ["repo:github.com/acme/app"], personalChats: false },
      ["repo:github.com/acme/other"],
      false,
    )).toBe(false);
    expect(projectsAllowsProject(
      { mode: "only", projects: ["repo:github.com/acme/app"], personalChats: false },
      [],
      true,
    )).toBe(false);
    expect(projectsAllowsProject(
      { mode: "only", projects: ["repo:github.com/acme/app"], personalChats: true },
      [],
      true,
    )).toBe(true);
    expect(projectsAllowsProject(
      { mode: "except", projects: ["repo:github.com/acme/secret"], personalChats: true },
      ["repo:github.com/acme/secret"],
      false,
    )).toBe(false);

    // Stricter-only chat/bot tier policy floor (can tighten, never loosen)
    const tightened = effectiveTierPolicy(
      { read: "auto", write: "auto", delete: "ask" },
      { read: "off", write: "ask", delete: "off" },
    );
    expect(tightened).toEqual({ read: "off", write: "ask", delete: "off" });
    const attemptedLoosen = effectiveTierPolicy(
      { read: "off", write: "off", delete: "ask" },
      { read: "auto", write: "auto", delete: "auto" },
    );
    expect(attemptedLoosen).toEqual({ read: "off", write: "off", delete: "ask" });

    // Tool tier classification: stricter wins across tags + slug verbs; unknown defaults to write
    expect(classifyComposioToolTier("GMAIL_LIST_MESSAGES", ["readOnlyHint"])).toBe("read");
    expect(classifyComposioToolTier("GMAIL_DELETE_MESSAGE", ["readOnlyHint"])).toBe("delete");
    expect(classifyComposioToolTier("GMAIL_FETCH_MESSAGE", ["destructiveHint"])).toBe("delete");
    expect(classifyComposioToolTier("CUSTOM_UNKNOWN_ACTION", [])).toBe("write");

    // Callback returnUrl open-redirect guard
    expect(safeComposioReturnUrl("daex://settings/integrations", "https://app.ade.dev")).toBe("daex://settings/integrations");
    expect(safeComposioReturnUrl("https://app.ade.dev/settings/integrations?tab=apps", "https://app.ade.dev")).toBe(
      "https://app.ade.dev/settings/integrations?tab=apps",
    );
    expect(safeComposioReturnUrl("https://evil.example/phish", "https://app.ade.dev")).toBeNull();
    expect(safeComposioReturnUrl("javascript:alert(1)", "https://app.ade.dev")).toBeNull();
    expect(safeComposioReturnUrl("//evil.example/phish", "https://app.ade.dev")).toBeNull();
  });

  it("gates /composio/mcp fail-closed: pins allowed accounts, blocks disallowed hints and un-allowlisted tools, enforces single-use approval, and erases usage on account deletion", async () => {
    const d1 = sqliteD1();
    const env: ComposioEnv = {
      ...makeEnv({
        DB: d1.DB as unknown as ReturnType<typeof makeEnv>["DB"],
        WEB_CLIENT_ORIGIN: "https://app.ade.dev",
      }),
      COMPOSIO_API_KEY: "test_composio_key",
    };
    const userId = "user_composio_sec";
    const token = await mintToken({ sub: userId });

    // Seed two active Gmail connections: Work (everywhere) and Personal (only mac-other).
    await upsertInitializingConnection(d1.DB, {
      userId,
      connectionId: "ca_work",
      toolkitSlug: "gmail",
      label: "Work",
    });
    await upsertInitializingConnection(d1.DB, {
      userId,
      connectionId: "ca_personal",
      toolkitSlug: "gmail",
      label: "Personal",
    });
    d1.exec("UPDATE composio_connections SET status = 'active' WHERE user_id = ?", userId);
    d1.exec(
      "UPDATE composio_connections SET where_mode = 'only', where_machines_json = ? WHERE user_id = ? AND connection_id = ?",
      JSON.stringify(["mac-other"]),
      userId,
      "ca_personal",
    );

    const searchStatuses = [{
      toolkit: "gmail",
      account_selection: "required",
      accounts: [
        { id: "gmail_red-castle", user_info: { email: "sam@work.test", name: "Sam" } },
        { id: "gmail_blue-river", user_info: { email: "sam@home.test", name: "Sam" } },
      ],
    }];
    const forwardedMcpBodies: Array<Record<string, unknown>> = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://backend.composio.dev/api/v3/connected_accounts?")) {
        return Response.json({
          items: [["ca_work", "gmail_red-castle", "Work"], ["ca_personal", "gmail_blue-river", "Personal"]].map(([id, word_id, alias]) => ({
            id, word_id, alias, status: "ACTIVE", toolkit: { slug: "gmail" }, state: { val: { access_token: "x" } },
          })),
          next_cursor: null,
        });
      }
      if (url.endsWith("/search")) {
        return Response.json({ toolkit_connection_statuses: searchStatuses });
      }
      if (url.startsWith("https://backend.composio.dev/api/v3/tool_router/session")) {
        return new Response(JSON.stringify({
          session_id: "sess_1",
          mcp: { url: "https://mcp.composio.test/sess_1" },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.startsWith("https://backend.composio.dev/api/v3/tools/")) {
        return new Response(JSON.stringify({
          slug: "GMAIL_SEND_EMAIL",
          toolkit: { slug: "gmail" },
          tags: [],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "https://mcp.composio.test/sess_1") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if ((body.params as { name?: string } | undefined)?.name === "COMPOSIO_SEARCH_TOOLS") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: JSON.stringify({ data: { toolkit_connection_statuses: searchStatuses } }) }] },
          });
        }
        forwardedMcpBodies.push(body);
        return new Response(JSON.stringify({
          jsonrpc: "2.0",
          id: body.id ?? 1,
          result: { content: [{ type: "text", text: "sent" }] },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.startsWith("https://backend.composio.dev/api/v3/connected_accounts/")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return realFetch(input as RequestInfo | URL, init);
    });

    const mcpReq = (rpcBody: Record<string, unknown>) =>
      new Request("https://directory.test/composio/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-ade-machine-key": "mac-work",
          "x-ade-chat-session-id": "chat-1",
          "x-ade-trigger-kind": "person",
        },
        body: JSON.stringify(rpcBody),
      });

    // 1. Un-allowlisted MCP tool name fails closed without reaching Composio.
    const unallowlisted = await handleComposioRequest(
      mcpReq({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ARBITRARY_BYPASS_TOOL", arguments: {} } }),
      env,
    );
    expect(unallowlisted.status).toBe(200);
    const unallowlistedJson = await unallowlisted.json() as { result?: { isError?: boolean } };
    expect(unallowlistedJson.result?.isError).toBe(true);
    expect(forwardedMcpBodies).toHaveLength(0);

    // 1b. A search names only the accounts this chat may use, by ids that work here.
    const searchRes = await handleComposioRequest(
      mcpReq({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "COMPOSIO_SEARCH_TOOLS", arguments: {} } }),
      env,
    );
    const searchText = (await searchRes.json() as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
    expect(searchText).toContain("gmail_red-castle");
    expect(searchText).not.toContain("blue-river");
    expect(searchText).not.toContain("sam@home.test");
    // The connections learned which account they are; the typed names stay.
    expect(d1.rows("SELECT label, account_hint FROM composio_connections WHERE user_id = ? ORDER BY connection_id", userId)).toEqual([
      { label: "Personal", account_hint: "sam@home.test" },
      { label: "Work", account_hint: "sam@work.test" },
    ]);

    // 2. Hinting an account disallowed on this machine fails closed without falling back to Work.
    for (const account of [{ connected_account_id: "ca_personal" }, { account: "gmail_blue-river" }, { account: "sam@home.test" }]) {
    const disallowedHint = await handleComposioRequest(
      mcpReq({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "COMPOSIO_MULTI_EXECUTE_TOOL",
          arguments: {
            tools: [{
              tool_slug: "GMAIL_SEND_EMAIL",
              ...account,
              arguments: { to: "a@example.com", subject: "Hi" },
            }],
          },
        },
      }),
      env,
    );
    expect(disallowedHint.status).toBe(200);
    const disallowedJson = await disallowedHint.json() as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
    expect(disallowedJson.result?.isError).toBe(true);
    expect(disallowedJson.result?.content?.[0]?.text).toContain("not available on this computer or chat");
    expect(forwardedMcpBodies).toHaveLength(0);
    }

    // 3. Write call returns 202 approval required; allow_once succeeds once with pinned connected_account_id and is consumed on replay.
    const sendCall = {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "COMPOSIO_MULTI_EXECUTE_TOOL",
        arguments: {
          tools: [{
            tool_slug: "GMAIL_SEND_EMAIL",
            account: "gmail_red-castle",
            arguments: { to: "boss@example.com", subject: "Status" },
          }],
        },
      },
    };
    const pendingRes = await handleComposioRequest(mcpReq(sendCall), env);
    expect(pendingRes.status).toBe(202);
    const pendingJson = await pendingRes.json() as { daexApprovalRequired: boolean; approval: { requestId: string } };
    expect(pendingJson.daexApprovalRequired).toBe(true);
    expect(forwardedMcpBodies).toHaveLength(0);

    const resolveUrl = new URL(`https://directory.test/composio/approvals/${encodeURIComponent(pendingJson.approval.requestId)}/resolve`);
    const resolveRes = await handleComposioRequest(
      new Request(resolveUrl.toString(), {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ decision: "allow_once" }),
      }),
      env,
    );
    expect(resolveRes.status).toBe(200);

    const execRes = await handleComposioRequest(mcpReq(sendCall), env);
    expect(execRes.status).toBe(200);
    expect(forwardedMcpBodies).toHaveLength(1);
    const forwardedTools = ((forwardedMcpBodies[0]!.params as { arguments?: { tools?: Array<{ account?: string; connected_account_id?: string }> } }).arguments?.tools) ?? [];
    expect(forwardedTools[0]).toMatchObject({ account: "ca_work", connected_account_id: "ca_work" });
    expect(d1.rows("SELECT calls FROM composio_usage_days WHERE user_id = ? AND toolkit_slug = 'gmail'", userId)).toEqual([{ calls: 1 }]);

    // Replay must require a fresh approval (single-use approval was consumed).
    const replayRes = await handleComposioRequest(mcpReq(sendCall), env);
    expect(replayRes.status).toBe(202);
    expect(forwardedMcpBodies).toHaveLength(1);

    // 3b. Account-bound dedup & tightened per-chat `ask` with `always_allow_action`:
    // Dedup key binds the resolved connectionId so an approval for Work cannot cover Personal.
    const workKey = await computeApprovalDedupKey({
      userId,
      chatSessionId: "chat-1",
      tools: [{ connectionId: "ca_work", toolSlug: "GMAIL_SEND_EMAIL", arguments: { to: "a@b.com" } }],
    });
    const personalKey = await computeApprovalDedupKey({
      userId,
      chatSessionId: "chat-1",
      tools: [{ connectionId: "ca_personal", toolSlug: "GMAIL_SEND_EMAIL", arguments: { to: "a@b.com" } }],
    });
    expect(workKey).not.toBe(personalKey);
    // Tighten chat-1 to `write: "ask"` on ca_work, approve with `always_allow_action` ->
    // retry completes ONCE (no infinite loop), then a subsequent call still asks (chat override holds).
    const policyUrl = new URL("https://directory.test/composio/chats/chat-1/policy");
    const policyRes = await handleComposioRequest(
      new Request(policyUrl.toString(), {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ tierOverrides: { ca_work: { write: "ask" } } }),
      }),
      env,
    );
    expect(policyRes.status).toBe(200);
    const replayPending = await replayRes.json() as { approval: { requestId: string } };
    const alwaysUrl = new URL(`https://directory.test/composio/approvals/${encodeURIComponent(replayPending.approval.requestId)}/resolve`);
    expect((await handleComposioRequest(
      new Request(alwaysUrl.toString(), {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ decision: "always_allow_action" }),
      }),
      env,
    )).status).toBe(200);
    expect((await handleComposioRequest(mcpReq(sendCall), env)).status).toBe(200);
    expect(forwardedMcpBodies).toHaveLength(2);
    expect((await handleComposioRequest(mcpReq(sendCall), env)).status).toBe(202);

    // 3c. Removing a saved permission invalidates any unconsumed always_action grant so it cannot replay.
    const unconsumedAlways = await handleComposioRequest(mcpReq(sendCall), env);
    expect(unconsumedAlways.status).toBe(202);
    const unconsumedPending = await unconsumedAlways.json() as { approval: { requestId: string } };
    expect((await handleComposioRequest(
      new Request(`https://directory.test/composio/approvals/${encodeURIComponent(unconsumedPending.approval.requestId)}/resolve`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ decision: "always_allow_action" }),
      }),
      env,
    )).status).toBe(200);
    expect((await handleComposioRequest(
      new Request("https://directory.test/composio/connections/ca_work", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ allowedActions: [] }),
      }),
      env,
    )).status).toBe(200);
    expect((await handleComposioRequest(mcpReq(sendCall), env)).status).toBe(202);

    // 3d. Project scope enforcement on /composio/mcp + PATCH projects update:
    // Scope ca_work strictly to repo:github.com/acme/alpha (personalChats: false).
    expect((await handleComposioRequest(
      new Request("https://directory.test/composio/connections/ca_work", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          projects: { mode: "only", projects: ["repo:github.com/acme/alpha"], personalChats: false },
        }),
      }),
      env,
    )).status).toBe(200);
    // Calling from a different project fails closed without exposing ca_work.
    const wrongProjectRes = await handleComposioRequest(
      new Request("https://directory.test/composio/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-ade-machine-key": "mac-work",
          "x-ade-project-key": "repo:github.com/acme/beta",
          "x-ade-chat-session-id": "chat-beta",
          "x-ade-trigger-kind": "person",
        },
        body: JSON.stringify(sendCall),
      }),
      env,
    );
    expect(wrongProjectRes.status).toBe(200);
    const wrongProjectJson = await wrongProjectRes.json() as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
    expect(wrongProjectJson.result?.isError).toBe(true);
    // Personal chat also fails closed when personalChats is false.
    const personalChatRes = await handleComposioRequest(
      new Request("https://directory.test/composio/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-ade-machine-key": "mac-work",
          "x-ade-is-personal-chat": "1",
          "x-ade-chat-session-id": "chat-personal",
          "x-ade-trigger-kind": "person",
        },
        body: JSON.stringify(sendCall),
      }),
      env,
    );
    expect(personalChatRes.status).toBe(200);
    const personalChatJson = await personalChatRes.json() as { result?: { isError?: boolean } };
    expect(personalChatJson.result?.isError).toBe(true);
    // Matching project (via rename alias comma-separated header) reaches the normal approval gate (202).
    const rightProjectRes = await handleComposioRequest(
      new Request("https://directory.test/composio/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-ade-machine-key": "mac-work",
          "x-ade-project-key": "repo:github.com/acme/alpha-renamed,repo:github.com/acme/alpha",
          "x-ade-chat-session-id": "chat-alpha",
          "x-ade-trigger-kind": "person",
        },
        body: JSON.stringify(sendCall),
      }),
      env,
    );
    expect(rightProjectRes.status).toBe(202);

    // 3e. Reconnect upsert updates explicitly provided scope/permissions and preserves them when omitted.
    const reconnected = await upsertInitializingConnection(d1.DB, {
      userId,
      connectionId: "ca_work",
      toolkitSlug: "gmail",
      label: "Work Updated",
      where: { mode: "only", machines: ["mac-reconnected"] },
      projects: { mode: "only", projects: ["repo:github.com/acme/gamma"], personalChats: true },
      permissions: { read: "auto", write: "auto", delete: "off" },
    });
    expect(reconnected.label).toBe("Work Updated");
    expect(reconnected.where).toEqual({ mode: "only", machines: ["mac-reconnected"] });
    expect(reconnected.projects).toEqual({ mode: "only", projects: ["repo:github.com/acme/gamma"], personalChats: true });
    expect(reconnected.permissions).toEqual({ read: "auto", write: "auto", delete: "off" });

    const preserved = await upsertInitializingConnection(d1.DB, {
      userId,
      connectionId: "ca_work",
      toolkitSlug: "gmail",
      label: "",
    });
    expect(preserved.label).toBe("Work Updated");
    expect(preserved.where).toEqual({ mode: "only", machines: ["mac-reconnected"] });
    expect(preserved.projects).toEqual({ mode: "only", projects: ["repo:github.com/acme/gamma"], personalChats: true });
    expect(preserved.permissions).toEqual({ read: "auto", write: "auto", delete: "off" });

    // 4. Account deletion erases connections, approvals, AND daily usage rows.
    await deleteComposioAccount(env, userId);
    expect(d1.rows("SELECT 1 FROM composio_connections WHERE user_id = ?", userId)).toHaveLength(0);
    expect(d1.rows("SELECT 1 FROM composio_approvals WHERE user_id = ?", userId)).toHaveLength(0);
    expect(d1.rows("SELECT 1 FROM composio_usage_days WHERE user_id = ?", userId)).toHaveLength(0);
  });

  it("extracts Gmail account hints from both single-account current_user_info and multi-account statuses", () => {
    // Single-account response without `accounts[]` (current_user_info + connection_details).
    expect(searchedAccounts([{
      toolkit: "gmail",
      current_user_info: { emailAddress: "solo@gmail.com" },
      connection_details: { id: "ca_solo", word_id: "gmail_gold-pine" },
    }])).toEqual([
      { id: "ca_solo", hint: "solo@gmail.com" },
      { id: "gmail_gold-pine", hint: "solo@gmail.com" },
    ]);

    // Single-account response where `accounts[0]` omits `user_info`, email lives on
    // `current_user_info`, and duplicate IDs across fields deduplicate cleanly.
    expect(searchedAccounts([{
      toolkit: "gmail",
      current_user_info: { email: "fallback@gmail.com" },
      connected_account_id: "ca_fallback",
      connection_details: { connected_account_id: "ca_fallback", word_id: "gmail_silver-oak" },
      accounts: [{ id: "gmail_silver-oak", connected_account_id: "ca_fallback" }],
    }])).toEqual([
      { id: "gmail_silver-oak", hint: "fallback@gmail.com" },
      { id: "ca_fallback", hint: "fallback@gmail.com" },
    ]);

    // Multi-account response never leaks status.current_user_info onto another account.
    expect(searchedAccounts([{
      toolkit: "gmail",
      current_user_info: { email: "default@gmail.com" },
      accounts: [
        { id: "gmail_one", user_info: { email: "one@gmail.com" } },
        { id: "gmail_two" },
      ],
    }])).toEqual([
      { id: "gmail_one", hint: "one@gmail.com" },
      { id: "gmail_two", hint: null },
    ]);
  });
});
