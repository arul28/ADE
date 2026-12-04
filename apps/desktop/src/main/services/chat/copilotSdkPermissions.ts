import type { PermissionRequestResult } from "@microsoft/copilot-sdk";
import { asRecord as record, toOptionalString as text } from "../shared/utils";
import { shellCommandIsReadOnly } from "./readOnlyShellCommand";

type SessionApproval = Extract<PermissionRequestResult, { kind: "approve-for-session" }>;

/**
 * The "Allow for this session" answer Copilot can remember for one permission
 * prompt (`permission.requested`'s `promptRequest`), or null when Copilot says
 * it cannot offer one. The rule names what is remembered: the command
 * identifiers, the MCP tool, the URL's domain. A bare answer without it leaves
 * Copilot nothing to match the next request against.
 *
 * With no prompt at all (an older runtime) there is nothing to scope the rule
 * to, so no session option is offered.
 */
export function copilotSessionApproval(promptRequest: unknown): SessionApproval | null {
  const prompt = record(promptRequest);
  if (!prompt) return null;
  switch (prompt.kind) {
    case "commands": {
      const ids = Array.isArray(prompt.commandIdentifiers)
        ? prompt.commandIdentifiers.filter((id): id is string => typeof id === "string" && id.length > 0)
        : [];
      return prompt.canOfferSessionApproval === true && ids.length
        ? { kind: "approve-for-session", approval: { kind: "commands", commandIdentifiers: ids } }
        : null;
    }
    case "write":
      return prompt.canOfferSessionApproval === true ? { kind: "approve-for-session", approval: { kind: "write" } } : null;
    case "read":
      return { kind: "approve-for-session", approval: { kind: "read" } };
    case "memory":
      return { kind: "approve-for-session", approval: { kind: "memory" } };
    case "mcp": {
      // A null toolName approves the whole server, which this per-tool prompt never offers.
      const serverName = text(prompt.serverName);
      const toolName = text(prompt.toolName);
      return serverName && toolName ? { kind: "approve-for-session", approval: { kind: "mcp", serverName, toolName } } : null;
    }
    case "custom-tool": {
      const toolName = text(prompt.toolName);
      return toolName ? { kind: "approve-for-session", approval: { kind: "custom-tool", toolName } } : null;
    }
    case "url": {
      try {
        const domain = new URL(String(prompt.url)).hostname;
        return domain ? { kind: "approve-for-session", domain } : null;
      } catch {
        return null;
      }
    }
    case "extension-management": {
      const operation = text(prompt.operation);
      return { kind: "approve-for-session", approval: { kind: "extension-management", ...(operation ? { operation } : {}) } };
    }
    // An extension asking to start (SDK 2 folds the old capability consent into it).
    case "extension-launch": {
      const extensionName = text(prompt.extensionName);
      return extensionName ? { kind: "approve-for-session", approval: { kind: "extension-launch", extensionName } } : null;
    }
    case "workflow": {
      const approvalKey = text(prompt.approvalKey);
      return prompt.canPersistApproval === true && approvalKey
        ? { kind: "approve-for-session", approval: { kind: "workflow", approvalKey } }
        : null;
    }
    // Path grants, hook prompts and extension env access get no session rule here.
    default:
      return null;
  }
}

/**
 * The broader "Allow for this session" a URL prompt can offer: Copilot's
 * `parentDomainPattern` (runtime 1.0.112+), a wildcard over the site's
 * registrable domain and its subdomains such as `https://*.example.com`,
 * returned as the approval's domain. Copilot leaves it out where it is not
 * safe (IP addresses, private names, public suffixes, sandbox bypass), and
 * then so does ADE. Session-only: Copilot never saves it.
 */
export function copilotParentDomainApproval(promptRequest: unknown): SessionApproval | null {
  const prompt = record(promptRequest);
  if (!prompt || prompt.kind !== "url") return null;
  const pattern = text(prompt.parentDomainPattern);
  return pattern ? { kind: "approve-for-session", domain: pattern } : null;
}

/**
 * The option label for a session approval, naming what it covers: Copilot's
 * `read`, `write` and `memory` rules cover every request of that kind for the
 * rest of the session, not only the one on the card.
 */
export function copilotSessionApprovalLabel(approval: SessionApproval): string {
  // A parent-domain pattern reads without its default `https://`.
  if (approval.domain) return `Allow ${approval.domain.replace(/^https:\/\//, "")} for this session`;
  const rule = approval.approval;
  switch (rule?.kind) {
    case "commands":
      return "Allow these commands for this session";
    case "write":
      return "Allow all file edits for this session";
    case "read":
      return "Allow all file reads for this session";
    case "memory":
      return "Allow memory updates for this session";
    case "mcp":
    case "custom-tool":
      return rule.toolName ? `Allow ${rule.toolName} for this session` : "Allow for this session";
    default:
      return "Allow for this session";
  }
}

/**
 * Whether a Copilot shell request only reads, so a manual mode runs it without
 * a card. Runtime 1.0.119+ marks the requests it would have run unasked
 * `readOnly` (1.0.117 never did). Its PowerShell parser marks none (runtime
 * 1.0.120 on Windows: `git status`, `ls`, `Get-Content` all `readOnly:
 * false`), so a PowerShell request is judged by DAEX's own PowerShell reader,
 * which refuses provider paths such as `env:`. A write redirection never
 * counts. Only shell requests: an MCP request's `readOnly` is the tool's own claim.
 *
 * The runtime's mark covers only what still needs approval, so a command whose
 * writing part was allowed for the session can carry it. Plan mode must not
 * write at all, so there only DAEX's reader decides.
 */
export function copilotShellRequestReadsOnly(request: Record<string, unknown>, planMode: boolean): boolean {
  if (request.kind !== "shell" || request.hasWriteFileRedirection === true) return false;
  if (!planMode && (request.readOnly === true || record(request.promptRequest)?.readOnly === true)) return true;
  return request.shellType === "powershell" && shellCommandIsReadOnly(request.fullCommandText, "powershell");
}
