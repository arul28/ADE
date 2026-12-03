/**
 * Brain domain `composio_apps`: manages Composio Platform connections,
 * per-chat/bot stricter-only policies, agent connect cards, and the
 * 45-second bounded approval bridge for `daex apps mcp`.
 *
 * Approval flow (aligned with the Bots design chat):
 * 1. When `/composio/mcp` returns `approval_required`, the brain raises ONE
 *    user-only pending-input card (`CONNECTION_APPROVAL_METADATA_KEY`) keyed
 *    to `requestId` (background runs expire after 30 minutes; live person
 *    chats never expire on a timer).
 * 2. The MCP call waits at most 45 seconds (below Codex's 60 s timeout) for a
 *    quick click.
 * 3. If approved within 45 s -> resolves on the account server and immediately
 *    re-runs the exact call in the same turn.
 * 4. If still pending at 45 s -> returns a clean MCP message ("Approval
 *    pending, not run yet") while leaving the card open. When the user answers
 *    later, the background resolution handler resolves on the account server
 *    and wakes the chat so the identical retry passes once!
 */

import { AdeExpectedError } from "../../../shared/expectedError";
import type { ComposioAccountClient } from "../../../shared/composioAccountClient";
import {
  COMPOSIO_BACKGROUND_APPROVAL_TTL_MS,
  COMPOSIO_BRIDGE_SYNC_WAIT_MS,
  COMPOSIO_CONNECT_METADATA_KEY,
  CONNECTION_APPROVAL_METADATA_KEY,
  CONNECTION_APPROVAL_QUESTION_ID,
  composioCuratedApp,
  type ComposioApprovalDecision,
  type ComposioApprovalRecord,
  type ComposioApprovalStatus,
  type ComposioApprovalTrigger,
  type ComposioConnectionRecord,
  type ComposioProjectsScope,
  type ComposioTierPolicy,
  type ComposioWhereScope,
  type ConnectionApprovalCardMetadata,
} from "../../../shared/composioConnections";
import { cardWasDeclined, type CardRequestChatInput } from "../chat/chatCardRequest";
import { writeComposioActiveCache } from "./composioAppsCache";

export type ComposioAppsDomainDeps = {
  adeHome: string;
  client: ComposioAccountClient;
  requestChatInput: CardRequestChatInput | null;
  /** Optional lazy background cache warmer for secondary machines / DAEX Cloud. */
  warmActiveCache?: () => void;
  /** Wake an idle chat once a delayed (>45 s) approval card is answered. */
  wakeChatOnApproval?: (chatSessionId: string, prompt: string) => Promise<void>;
  /** Resolve a friendly label for the calling chat/bot (optional). */
  resolveChatTitle?: (chatSessionId: string) => string | null;
};

type ActiveApprovalEntry = {
  requestId: string;
  chatSessionId: string;
  promise: Promise<{ decision: ComposioApprovalDecision; timedOut: boolean }>;
  settled: boolean;
  syncWaiters: number;
  lateHandlerAttached: boolean;
};

/**
 * Process-wide map of active approval cards keyed by `requestId`. Lives at
 * module scope because `getAdeActionDomainServices` builds a fresh domain
 * object per RPC invocation; keeping the map here guarantees retries after the
 * 45 s sync window reuse the existing card and fire at most one delayed wake.
 */
const sharedInflightCards = new Map<string, ActiveApprovalEntry>();

function summarizeApprovalTitle(approval: ComposioApprovalRecord): string {
  const actions = approval.actions;
  if (actions.length === 1) {
    const a = actions[0]!;
    const appName = composioCuratedApp(a.toolkitSlug)?.name ?? a.toolkitSlug;
    return `${appName}: ${a.actionTitle}?`;
  }
  const first = actions[0];
  const appName = first ? (composioCuratedApp(first.toolkitSlug)?.name ?? first.toolkitSlug) : "Connected app";
  const allDelete = actions.every((a) => a.tier === "delete");
  return allDelete
    ? `${appName}: delete ${actions.length} items?`
    : `${appName}: run ${actions.length} actions?`;
}

function summarizeApprovalBody(approval: ComposioApprovalRecord): string {
  const lines: string[] = [];
  const shown = approval.actions.slice(0, 3);
  for (const action of shown) {
    const fields = action.fields.map((f) => `${f.label}: ${f.value}`).join(" · ");
    lines.push(`• ${action.accountLabel} — ${action.actionTitle}${fields ? ` (${fields})` : ""}`);
  }
  if (approval.actions.length > 3) {
    lines.push(`…and ${approval.actions.length - 3} more`);
  }
  return lines.join("\n");
}

function parseCardDecision(rawAnswer: string | undefined, declined: boolean): ComposioApprovalDecision {
  if (declined || rawAnswer === "deny") return "deny";
  if (rawAnswer === "always_allow_action") return "always_allow_action";
  if (rawAnswer === "allow_once") return "allow_once";
  return "deny";
}

function parseApprovalDecisionInput(raw: unknown): ComposioApprovalDecision {
  if (raw === "allow_once" || raw === "always_allow_action" || raw === "deny") return raw;
  throw new AdeExpectedError("Decision must be allow_once, always_allow_action, or deny.", "user");
}

export function buildComposioAppsDomain(deps: ComposioAppsDomainDeps) {
  const inflightCards = sharedInflightCards;

  const syncCache = (connections: readonly ComposioConnectionRecord[]) => {
    writeComposioActiveCache(deps.adeHome, connections);
  };

  function ensureApprovalCard(approval: ComposioApprovalRecord, chatSessionId: string): ActiveApprovalEntry {
    const existing = inflightCards.get(approval.requestId);
    if (existing && !existing.settled) return existing;

    const isBackground = approval.trigger !== "person";
    // Live chats never expire on a timer (cap at 24 h internally); background runs expire at 30 minutes.
    const timeoutMs = isBackground ? COMPOSIO_BACKGROUND_APPROVAL_TTL_MS : 24 * 60 * 60_000;
    const isSingle = approval.actions.length === 1;
    const hasDelete = approval.actions.some((a) => a.tier === "delete");

    const cardMeta: ConnectionApprovalCardMetadata = {
      requestId: approval.requestId,
      source: "composio",
      askedBy: approval.askedBy,
      trigger: approval.trigger,
      expiresAt: approval.expiresAt,
      actions: approval.actions,
    };

    const options = isSingle
      ? [
          { label: "Allow once", value: "allow_once", recommended: !hasDelete },
          { label: "Always allow this action", value: "always_allow_action" },
          { label: "Deny", value: "deny", recommended: hasDelete },
        ]
      : [
          { label: `Approve all ${approval.actions.length}`, value: "allow_once", recommended: !hasDelete },
          { label: "Deny all", value: "deny", recommended: hasDelete },
        ];

    const entry: ActiveApprovalEntry = {
      requestId: approval.requestId,
      chatSessionId,
      settled: false,
      syncWaiters: 0,
      lateHandlerAttached: false,
      promise: (async () => {
        if (!deps.requestChatInput) {
          return { decision: "deny" as const, timedOut: false };
        }
        try {
          const response = await deps.requestChatInput({
            chatSessionId,
            title: summarizeApprovalTitle(approval),
            body: summarizeApprovalBody(approval),
            timeoutMs,
            allowsFreeform: false,
            eventDescription: summarizeApprovalTitle(approval),
            providerMetadata: { [CONNECTION_APPROVAL_METADATA_KEY]: cardMeta },
            questions: [{
              id: CONNECTION_APPROVAL_QUESTION_ID,
              header: hasDelete ? "Confirm delete" : "App approval",
              question: `${summarizeApprovalTitle(approval)}\n\n${summarizeApprovalBody(approval)}`,
              allowsFreeform: false,
              options,
            }],
          });
          const decision = parseCardDecision(
            response.answers[CONNECTION_APPROVAL_QUESTION_ID]?.[0],
            response.timedOut || cardWasDeclined(response),
          );
          return { decision, timedOut: Boolean(response.timedOut) };
        } catch (error) {
          console.warn(
            "[composio] approval card request failed:",
            error instanceof Error ? error.message : String(error),
          );
          return { decision: "deny" as const, timedOut: false };
        }
      })(),
    };

    inflightCards.set(approval.requestId, entry);

    // Cleanup only: delayed resolve + wake is attached ONLY when the 45 s sync window times out,
    // avoiding a microtask race where both the sync and delayed paths fire for quick clicks.
    void entry.promise.finally(() => {
      entry.settled = true;
      inflightCards.delete(approval.requestId);
    });

    return entry;
  }

  return {
    async catalog(args?: unknown) {
      const q = args && typeof args === "object" && typeof (args as { query?: unknown }).query === "string"
        ? (args as { query: string }).query
        : undefined;
      return deps.client.listCatalog(q);
    },

    async list(args?: unknown) {
      const sync = Boolean(args && typeof args === "object" && (args as { sync?: unknown }).sync === true);
      const result = await deps.client.listConnections(sync);
      syncCache(result.connections);
      return result;
    },

    async connect(args?: unknown) {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const toolkitSlug = typeof input.toolkitSlug === "string" ? input.toolkitSlug.trim().toLowerCase() : "";
      if (!toolkitSlug) throw new AdeExpectedError("Pick an app to connect.", "user");
      const app = composioCuratedApp(toolkitSlug);
      const result = await deps.client.startConnect({
        toolkitSlug,
        appName: typeof input.appName === "string" && input.appName.trim() ? input.appName.trim() : (app?.name ?? toolkitSlug),
        label: typeof input.label === "string" ? input.label.trim() : undefined,
        returnUrl: typeof input.returnUrl === "string" ? input.returnUrl.trim() : undefined,
        ...(input.where && typeof input.where === "object" ? { where: input.where as ComposioWhereScope } : {}),
        ...(input.projects && typeof input.projects === "object" ? { projects: input.projects as ComposioProjectsScope } : {}),
        ...(input.permissions && typeof input.permissions === "object" ? { permissions: input.permissions as Partial<ComposioTierPolicy> } : {}),
      });
      return result;
    },

    /** Agent asks the person in chat to connect an app (`daex apps connect <slug> --reason "..."`). */
    async requestConnect(args?: unknown) {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const toolkitSlug = typeof input.toolkitSlug === "string" ? input.toolkitSlug.trim().toLowerCase() : "";
      const reason = typeof input.reason === "string" ? input.reason.trim() : "";
      const chatSessionId = typeof input.chatSessionId === "string" ? input.chatSessionId.trim() : "";
      if (!toolkitSlug) throw new AdeExpectedError("Specify which app to connect (for example `gmail` or `slack`).", "user");
      if (!chatSessionId || !deps.requestChatInput) {
        throw new AdeExpectedError("Connecting an app from an agent requires an active DAEX chat.", "user");
      }
      const app = composioCuratedApp(toolkitSlug);
      const appName = app?.name ?? toolkitSlug;
      const existing = await deps.client.listConnections(true);
      syncCache(existing.connections);
      const already = existing.connections.find((c) => c.toolkitSlug === toolkitSlug && c.status === "active");
      if (already) {
        return { toolkitSlug, connected: true, method: "already", account: already.label || already.accountHint };
      }

      const started = await deps.client.startConnect({ toolkitSlug, appName });
      const response = await deps.requestChatInput({
        chatSessionId,
        title: `Connect ${appName}?`,
        body: reason || `Connect ${appName} to your DAEX account so agents can use it.`,
        timeoutMs: 10 * 60_000,
        allowsFreeform: false,
        eventDescription: `Connect ${appName}`,
        providerMetadata: {
          [COMPOSIO_CONNECT_METADATA_KEY]: {
            toolkitSlug,
            appName,
            reason,
            redirectUrl: started.redirectUrl,
            connectionId: started.connection.id,
          },
        },
        questions: [{
          id: "composio_connect",
          header: appName,
          question: `${reason ? `${reason}\n\n` : ""}Open the link to connect ${appName}, then confirm below:\n${started.redirectUrl}`,
          allowsFreeform: false,
          options: [
            { label: "I connected it", value: "connected", recommended: true },
            { label: "Not now", value: "cancel" },
          ],
        }],
      });
      if (response.timedOut || cardWasDeclined(response) || response.answers.composio_connect?.[0] !== "connected") {
        return { toolkitSlug, connected: false, declined: true };
      }
      const refreshed = await deps.client.listConnections(true);
      syncCache(refreshed.connections);
      const active = refreshed.connections.find((c) => c.toolkitSlug === toolkitSlug && c.status === "active");
      return {
        toolkitSlug,
        connected: Boolean(active),
        account: active?.label || active?.accountHint || null,
      };
    },

    async update(args?: unknown) {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const connectionId = typeof input.connectionId === "string" ? input.connectionId.trim() : "";
      if (!connectionId) throw new AdeExpectedError("connectionId is required.", "user");
      const updated = await deps.client.updateConnection(connectionId, {
        ...(typeof input.label === "string" ? { label: input.label } : {}),
        ...(input.where && typeof input.where === "object" ? { where: input.where as ComposioWhereScope } : {}),
        ...(input.projects && typeof input.projects === "object" ? { projects: input.projects as ComposioProjectsScope } : {}),
        ...(input.permissions && typeof input.permissions === "object" ? { permissions: input.permissions as Partial<ComposioTierPolicy> } : {}),
        ...(Array.isArray(input.allowedActions) ? { allowedActions: input.allowedActions as string[] } : {}),
      });
      const refreshed = await deps.client.listConnections(false).catch((error: unknown) => {
        console.warn("[composio] post-update cache refresh failed:", error instanceof Error ? error.message : String(error));
        return null;
      });
      if (refreshed) syncCache(refreshed.connections);
      return { connection: updated };
    },

    async disconnect(args?: unknown) {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const connectionId = typeof input.connectionId === "string" ? input.connectionId.trim() : "";
      if (!connectionId) throw new AdeExpectedError("connectionId is required.", "user");
      await deps.client.disconnect(connectionId);
      const refreshed = await deps.client.listConnections(false).catch((error: unknown) => {
        console.warn("[composio] post-disconnect cache refresh failed:", error instanceof Error ? error.message : String(error));
        return null;
      });
      if (refreshed) syncCache(refreshed.connections);
      return { ok: true, connectionId };
    },

    async getChatPolicy(args?: unknown) {
      const chatSessionId = args && typeof args === "object" && typeof (args as { chatSessionId?: unknown }).chatSessionId === "string"
        ? (args as { chatSessionId: string }).chatSessionId.trim()
        : "";
      if (!chatSessionId) throw new AdeExpectedError("chatSessionId is required.", "user");
      return { policy: await deps.client.getChatPolicy(chatSessionId) };
    },

    async setChatPolicy(args?: unknown) {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const chatSessionId = typeof input.chatSessionId === "string" ? input.chatSessionId.trim() : "";
      if (!chatSessionId) throw new AdeExpectedError("chatSessionId is required.", "user");
      const policy = await deps.client.setChatPolicy(chatSessionId, {
        disabledConnections: Array.isArray(input.disabledConnections) ? input.disabledConnections as string[] : undefined,
        disabledToolkits: Array.isArray(input.disabledToolkits) ? input.disabledToolkits as string[] : undefined,
        tierOverrides: input.tierOverrides && typeof input.tierOverrides === "object"
          ? input.tierOverrides as Record<string, Partial<ComposioTierPolicy>>
          : undefined,
      });
      return { policy };
    },

    async listApprovals(args?: unknown) {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const chatSessionId = typeof input.chatSessionId === "string" && input.chatSessionId.trim()
        ? input.chatSessionId.trim()
        : undefined;
      const subjectId = typeof input.subjectId === "string" && input.subjectId.trim()
        ? input.subjectId.trim()
        : undefined;
      const status = typeof input.status === "string"
        ? input.status as ComposioApprovalStatus
        : undefined;
      return { approvals: await deps.client.listApprovals({ chatSessionId, subjectId, status }) };
    },

    async resolveApproval(args?: unknown) {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const requestId = typeof input.requestId === "string" ? input.requestId.trim() : "";
      if (!requestId) throw new AdeExpectedError("requestId is required.", "user");
      const decision = parseApprovalDecisionInput(input.decision);
      const approval = await deps.client.resolveApproval(requestId, decision);
      return { approval };
    },

    /**
     * Called by `daex apps mcp` for every JSON-RPC MCP message.
     * Enforces the 45-second bounded approval wait with delayed wake-on-approve.
     */
    async mcpCall(args?: unknown): Promise<unknown> {
      deps.warmActiveCache?.();
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const rpcBody = input.rpcBody && typeof input.rpcBody === "object"
        ? input.rpcBody as Record<string, unknown>
        : null;
      if (!rpcBody) throw new AdeExpectedError("Missing MCP JSON-RPC payload.", "user");
      const chatSessionId = typeof input.chatSessionId === "string" ? input.chatSessionId.trim() : "";
      const subjectId = typeof input.subjectId === "string" && input.subjectId.trim() ? input.subjectId.trim() : null;
      const rawTrigger = typeof input.trigger === "string" ? input.trigger : "person";
      const trigger: ComposioApprovalTrigger =
        rawTrigger === "routine" || rawTrigger === "webhook" || rawTrigger === "bot" ? rawTrigger : "person";
      const askedBy = typeof input.askedBy === "string" && input.askedBy.trim()
        ? input.askedBy.trim()
        : (chatSessionId && deps.resolveChatTitle ? deps.resolveChatTitle(chatSessionId) : null);
      const projectKeys = Array.isArray(input.projectKeys)
        ? input.projectKeys.filter((k): k is string => typeof k === "string" && k.trim().length > 0).map((k) => k.trim())
        : undefined;
      const isPersonalChat = input.isPersonalChat === true;

      const first = await deps.client.callMcp({
        rpcBody,
        chatSessionId,
        subjectId,
        askedBy,
        trigger,
        projectKeys,
        isPersonalChat,
      });
      if (first.kind === "rpc") {
        return first.payload;
      }

      // Server returned 202 approval_required -> raise/reuse the user-only card and wait up to 45 s!
      const approval = first.approval;
      if (!chatSessionId || !deps.requestChatInput) {
        return {
          jsonrpc: "2.0",
          id: rpcBody.id ?? null,
          result: {
            content: [{
              type: "text",
              text: `This action needs user approval in chat (request ${approval.requestId}), but no active chat session was attached.`,
            }],
            isError: true,
          },
        };
      }

      const cardEntry = ensureApprovalCard(approval, chatSessionId);
      cardEntry.syncWaiters += 1;
      let syncTimer: ReturnType<typeof setTimeout> | null = null;
      const raced = await Promise.race([
        cardEntry.promise.then((outcome) => ({ kind: "answered" as const, outcome })),
        new Promise<{ kind: "timeout" }>((resolve) => {
          syncTimer = setTimeout(() => resolve({ kind: "timeout" }), COMPOSIO_BRIDGE_SYNC_WAIT_MS);
        }),
      ]).finally(() => {
        if (syncTimer) clearTimeout(syncTimer);
      });

      if (raced.kind === "timeout") {
        cardEntry.syncWaiters = Math.max(0, cardEntry.syncWaiters - 1);
        // Attach AT MOST ONE delayed resolve + wake handler once the 45 s sync window has ended.
        if (!cardEntry.lateHandlerAttached) {
          cardEntry.lateHandlerAttached = true;
          void cardEntry.promise.then(async (outcome) => {
            if (cardEntry.syncWaiters > 0) return;
            try {
              await deps.client.resolveApproval(approval.requestId, outcome.decision);
            } catch (error) {
              console.warn(
                "[composio] delayed resolveApproval failed:",
                error instanceof Error ? error.message : String(error),
              );
              return;
            }
            if (outcome.decision !== "deny" && !outcome.timedOut && deps.wakeChatOnApproval) {
              try {
                await deps.wakeChatOnApproval(
                  chatSessionId,
                  `The user approved your pending app action (request ${approval.requestId}). Retry the exact same tool call now to complete it.`,
                );
              } catch (error) {
                console.warn(
                  "[composio] wakeChatOnApproval failed:",
                  error instanceof Error ? error.message : String(error),
                );
              }
            }
          });
        }
        // Return cleanly before Codex's 60 s timeout; card stays open and wakes the chat on approve!
        return {
          jsonrpc: "2.0",
          id: rpcBody.id ?? null,
          result: {
            content: [{
              type: "text",
              text: `Approval pending (request ${approval.requestId}) — not run yet. Wait for the user to approve the card in chat; DAEX will wake this chat when they answer.`,
            }],
            isError: false,
          },
        };
      }

      cardEntry.syncWaiters = Math.max(0, cardEntry.syncWaiters - 1);
      await deps.client.resolveApproval(approval.requestId, raced.outcome.decision);
      if (raced.outcome.decision === "deny" || raced.outcome.timedOut) {
        return {
          jsonrpc: "2.0",
          id: rpcBody.id ?? null,
          result: {
            content: [{
              type: "text",
              text: raced.outcome.timedOut
                ? `Approval request ${approval.requestId} expired before it was answered. Action was not run.`
                : `The user declined this action (request ${approval.requestId}).`,
            }],
            isError: true,
          },
        };
      }

      // User approved within 45 s -> immediately re-run the exact tool call so it completes in the same turn!
      const second = await deps.client.callMcp({
        rpcBody,
        chatSessionId,
        subjectId,
        askedBy,
        trigger,
        projectKeys,
        isPersonalChat,
      });
      if (second.kind === "rpc") return second.payload;
      return {
        jsonrpc: "2.0",
        id: rpcBody.id ?? null,
        result: {
          content: [{ type: "text", text: "Action was approved but still pending. Please retry once." }],
          isError: true,
        },
      };
    },
  };
}

export type ComposioAppsDomain = ReturnType<typeof buildComposioAppsDomain>;
