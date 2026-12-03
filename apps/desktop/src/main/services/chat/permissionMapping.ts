import type { AgentChatCodexApprovalPolicy, AgentChatPermissionMode } from "../../../shared/types/chat";

export function mapPermissionToClaude(mode: AgentChatPermissionMode | undefined): "default" | "auto" | "plan" | "acceptEdits" | "bypassPermissions" {
  if (mode === "full-auto") return "bypassPermissions";
  if (mode === "auto") return "auto";
  if (mode === "edit") return "acceptEdits";
  if (mode === "default") return "default";
  return "plan";
}

export function mapPermissionToCodex(mode: AgentChatPermissionMode | undefined): {
  approvalPolicy: AgentChatCodexApprovalPolicy;
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
} | null {
  if (mode === "full-auto") {
    return { approvalPolicy: "never", sandbox: "danger-full-access" };
  }
  if (mode === "edit") {
    return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
  }
  if (mode === "auto") {
    return { approvalPolicy: "auto-review", sandbox: "workspace-write" };
  }
  if (mode === "config-toml") {
    return null;
  }
  if (mode === "default") {
    return { approvalPolicy: "on-request", sandbox: "workspace-write" };
  }
  return { approvalPolicy: "on-request", sandbox: "read-only" };
}
