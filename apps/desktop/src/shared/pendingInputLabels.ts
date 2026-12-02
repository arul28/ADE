// Human-facing provider name for a pending-input `source`
// ("claude" -> "Claude", "codex" -> "Codex", ...). Shared by the desktop chat
// card and the iOS companion so the question/plan header
// reads the same on every surface.
import { PROVIDER_DISPLAY_NAME } from "./providers";
import { BRAND } from "./brand";

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  claude: "Claude",
  anthropic: "Claude",
  codex: "Codex",
  openai: "Codex",
  cursor: "Cursor",
  droid: "Droid",
  factory: "Droid",
  opencode: "OpenCode",
  pi: "Pi",
  muse: PROVIDER_DISPLAY_NAME.muse,
  qwen: "Qwen",
  kimi: "Kimi",
  moonshot: "Kimi",
  grok: "Grok",
  xai: "Grok",
  copilot: "GitHub Copilot",
  "github-copilot": "GitHub Copilot",
  // Every ACP provider raises permissions through the same protocol method, so
  // the shared source needs a name a person recognises rather than "Acp".
  acp: "Agent",
  ade: `${BRAND.NAME}`,
  agent: "Agent",
};

export function providerDisplayName(source: string | null | undefined): string {
  const key = (source ?? "").trim().toLowerCase();
  if (!key) return "Agent";
  const known = PROVIDER_DISPLAY_NAMES[key];
  if (known) return known;
  return key
    .replace(/[-_]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * The agent a command-raised card names. A card an agent raises through an
 * `ade` command reaches the chat with the source "ade", so the chat's own
 * provider is the agent that asked.
 */
export function cardAskerFamily(source: string | null | undefined, chatProvider: string | null | undefined): string {
  const key = (source ?? "").trim().toLowerCase();
  if ((!key || key === "ade") && chatProvider?.trim()) return chatProvider.trim();
  return source ?? "";
}

const CHAT_PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  droid: "Droid",
  opencode: "OpenCode",
  pi: "Pi",
  muse: PROVIDER_DISPLAY_NAME.muse,
  qwen: "Qwen",
  kimi: "Kimi",
  grok: "Grok",
  copilot: "GitHub Copilot",
  devin: "Devin",
  antigravity: "Antigravity",
};

export function providerDisplayLabel(
  provider: string | null | undefined,
  fallback: string,
): string {
  const key = (provider ?? "").trim().toLowerCase();
  if (!key) return fallback;
  const known = CHAT_PROVIDER_DISPLAY_NAMES[key];
  if (known) return known;
  return key
    .replace(/[-_]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

// One-line header label for a pending input, derived from the source + kind.
// Questions read "{Provider} asks"; plans read "{Provider} · Plan ready".
// This replaces the old "Input needed · {source}" + "Question from {provider}"
// double-labelling the user flagged as repetitive.
export function pendingInputHeaderLabel(
  source: string | null | undefined,
  kind: string | null | undefined,
  options?: { blocking?: boolean },
): string {
  const name = providerDisplayName(source);
  switch (kind) {
    case "plan_approval":
      return `${name} · Plan ready`;
    case "permissions":
      return `${name} · Permission`;
    case "approval":
      return `${name} · Approval`;
    case "model_selection":
      return `${name} · Pick a model`;
    default:
      return options?.blocking === false ? `${name} has a question` : `${name} asks`;
  }
}
