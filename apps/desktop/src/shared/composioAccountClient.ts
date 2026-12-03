/**
 * Isomorphic client for DAEX's `/composio/*` account-server routes.
 *
 * Works identically in the desktop main process, the CLI brain (including on
 * DAEX Cloud computers), and the hosted web client — no Node-only APIs, no
 * Composio API key anywhere outside the account server.
 */

import {
  COMPOSIO_PATHS,
  composioApprovalResolvePath,
  composioChatPolicyPath,
  composioConnectionPath,
  type ComposioApprovalDecision,
  type ComposioApprovalRecord,
  type ComposioApprovalStatus,
  type ComposioApprovalTrigger,
  type ComposioCatalogEntry,
  type ComposioChatPolicyOverride,
  type ComposioConnectionRecord,
  type ComposioProjectsScope,
  type ComposioTierPolicy,
  type ComposioWhereScope,
} from "./composioConnections";

export type ComposioAccountClientDeps = {
  getBaseUrl: () => string | null;
  getAccessToken: () => Promise<string | null>;
  getMachineKey?: () => string | null;
  fetchImpl?: typeof fetch;
};

export class ComposioAccountError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ComposioAccountError";
  }
}

export type ComposioMcpGatewayResult =
  | { kind: "rpc"; status: number; payload: unknown }
  | { kind: "approval_required"; approval: ComposioApprovalRecord };

export function createComposioAccountClient(deps: ComposioAccountClientDeps) {
  const fetchFn = deps.fetchImpl ?? fetch;

  async function request<T>(
    method: string,
    path: string,
    options: {
      body?: unknown;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {},
  ): Promise<{ status: number; data: T }> {
    const base = deps.getBaseUrl()?.replace(/\/+$/, "");
    if (!base) {
      throw new ComposioAccountError("no_account_server", "DAEX account server URL is not configured.", 503);
    }
    const token = await deps.getAccessToken();
    if (!token) {
      throw new ComposioAccountError("signed_out", "Sign in to your DAEX account to manage app connections.", 401);
    }
    const machineKey = deps.getMachineKey?.() ?? null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000);
    try {
      const response = await fetchFn(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(machineKey ? { "x-ade-machine-key": machineKey } : {}),
          ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
          ...(options.headers ?? {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = text;
      }
      if (!response.ok && response.status !== 202) {
        const errObj = parsed && typeof parsed === "object" && "error" in parsed
          ? (parsed as { error?: { code?: string; message?: string } }).error
          : null;
        throw new ComposioAccountError(
          errObj?.code || `http_${response.status}`,
          errObj?.message || `Account server answered ${response.status}.`,
          response.status,
        );
      }
      return { status: response.status, data: parsed as T };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async listCatalog(query?: string): Promise<{ configured: boolean; items: ComposioCatalogEntry[] }> {
      const qs = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
      const { data } = await request<{ configured: boolean; items: ComposioCatalogEntry[] }>(
        "GET",
        `${COMPOSIO_PATHS.catalog}${qs}`,
      );
      return data;
    },

    async listConnections(sync = false): Promise<{ configured: boolean; connections: ComposioConnectionRecord[] }> {
      const qs = sync ? "?sync=1" : "";
      const { data } = await request<{ configured: boolean; connections: ComposioConnectionRecord[] }>(
        "GET",
        `${COMPOSIO_PATHS.connections}${qs}`,
      );
      return data;
    },

    async startConnect(input: {
      toolkitSlug: string;
      appName?: string;
      label?: string;
      returnUrl?: string;
      where?: ComposioWhereScope;
      projects?: ComposioProjectsScope;
      permissions?: Partial<ComposioTierPolicy>;
    }): Promise<{ connection: ComposioConnectionRecord; redirectUrl: string }> {
      const { data } = await request<{ connection: ComposioConnectionRecord; redirectUrl: string }>(
        "POST",
        COMPOSIO_PATHS.connect,
        { body: input },
      );
      return data;
    },

    async updateConnection(
      connectionId: string,
      patch: {
        label?: string;
        where?: ComposioWhereScope;
        projects?: ComposioProjectsScope;
        permissions?: Partial<ComposioTierPolicy>;
        allowedActions?: string[];
      },
    ): Promise<ComposioConnectionRecord> {
      const { data } = await request<{ connection: ComposioConnectionRecord }>(
        "PATCH",
        composioConnectionPath(connectionId),
        { body: patch },
      );
      return data.connection;
    },

    async disconnect(connectionId: string): Promise<void> {
      await request("DELETE", composioConnectionPath(connectionId));
    },

    async getChatPolicy(chatSessionId: string): Promise<ComposioChatPolicyOverride> {
      const { data } = await request<{ policy: ComposioChatPolicyOverride }>(
        "GET",
        composioChatPolicyPath(chatSessionId),
      );
      return data.policy;
    },

    async setChatPolicy(
      chatSessionId: string,
      input: {
        disabledConnections?: string[];
        disabledToolkits?: string[];
        tierOverrides?: Record<string, Partial<ComposioTierPolicy>>;
      },
    ): Promise<ComposioChatPolicyOverride> {
      const { data } = await request<{ policy: ComposioChatPolicyOverride }>(
        "PUT",
        composioChatPolicyPath(chatSessionId),
        { body: input },
      );
      return data.policy;
    },

    async listApprovals(filter?: {
      chatSessionId?: string;
      subjectId?: string;
      status?: ComposioApprovalStatus;
    }): Promise<ComposioApprovalRecord[]> {
      const params = new URLSearchParams();
      if (filter?.chatSessionId) params.set("chatSessionId", filter.chatSessionId);
      if (filter?.subjectId) params.set("subjectId", filter.subjectId);
      if (filter?.status) params.set("status", filter.status);
      const qs = params.toString() ? `?${params.toString()}` : "";
      const { data } = await request<{ approvals: ComposioApprovalRecord[] }>(
        "GET",
        `${COMPOSIO_PATHS.approvals}${qs}`,
      );
      return data.approvals;
    },

    async resolveApproval(
      requestId: string,
      decision: ComposioApprovalDecision,
    ): Promise<ComposioApprovalRecord> {
      const { data } = await request<{ approval: ComposioApprovalRecord }>(
        "POST",
        composioApprovalResolvePath(requestId),
        { body: { decision } },
      );
      return data.approval;
    },

    async callMcp(input: {
      rpcBody: Record<string, unknown>;
      chatSessionId?: string;
      subjectId?: string | null;
      askedBy?: string | null;
      trigger?: ComposioApprovalTrigger;
      projectKeys?: readonly string[];
      isPersonalChat?: boolean;
    }): Promise<ComposioMcpGatewayResult> {
      const headers: Record<string, string> = {};
      if (input.chatSessionId) headers["x-ade-chat-session-id"] = input.chatSessionId;
      if (input.subjectId) headers["x-ade-subject-id"] = input.subjectId;
      if (input.askedBy) headers["x-ade-asked-by"] = input.askedBy;
      if (input.trigger) headers["x-ade-trigger-kind"] = input.trigger;
      if (input.projectKeys && input.projectKeys.length > 0) {
        headers["x-ade-project-key"] = input.projectKeys.filter(Boolean).slice(0, 16).join(",");
      }
      if (input.isPersonalChat) {
        headers["x-ade-is-personal-chat"] = "1";
      }

      const { status, data } = await request<Record<string, unknown>>(
        "POST",
        COMPOSIO_PATHS.mcp,
        { body: input.rpcBody, headers, timeoutMs: 42_000 },
      );
      if (status === 202 && data && typeof data === "object" && data.daexApprovalRequired === true && data.approval) {
        return {
          kind: "approval_required",
          approval: data.approval as ComposioApprovalRecord,
        };
      }
      return { kind: "rpc", status, payload: data };
    },
  };
}

export type ComposioAccountClient = ReturnType<typeof createComposioAccountClient>;
