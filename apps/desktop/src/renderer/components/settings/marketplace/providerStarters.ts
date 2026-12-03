import { HARNESS_PRESET_EXPORT_KIND, HARNESS_PRESET_EXPORT_VERSION } from "../../../../shared/harnessPresets";

export const PROVIDER_STARTERS = [
  { name: "Claude Code with ChatGPT", harness: "claude", provider: "codex", model: "gpt-6.2-astra", family: "openai" },
  { name: "Codex with Claude", harness: "codex", provider: "claude", model: "claude-opus-5-5", family: "anthropic" },
] as const;

export function providerStarterFile(starter: typeof PROVIDER_STARTERS[number]) {
  return JSON.stringify({
    kind: HARNESS_PRESET_EXPORT_KIND,
    version: HARNESS_PRESET_EXPORT_VERSION,
    preset: {
      name: starter.name, harness: starter.harness, model: starter.model,
      source: { kind: "subscription", provider: starter.provider },
      logo: { kind: "provider", providerId: starter.family },
    },
  });
}
