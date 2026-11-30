import type { OpenCodeClient } from "@opencode/client";
import type {
  OpenCodeProviderAuthMethod,
  OpenCodeProviderAuthMethods,
} from "../../../shared/types/config";
import { openCodeFormAnswer, openCodeFormPrompt, type OpenCodeFormAnswer } from "./openCodeForms";

/**
 * OpenCode 2.0 integrations in the auth-method shape ADE's settings already
 * render: an OAuth method becomes `oauth` with prompts from its form, a key
 * method becomes `api`, and an external method (a login the machine already
 * has: gcloud, an AWS profile) becomes `cloud`. Environment and command
 * methods have no ADE flow and are left out. The renderer addresses a method
 * by its index in this list, so the mapping is deterministic for a given
 * integration.
 */

export type OpenCodeIntegrationInfo = Awaited<ReturnType<OpenCodeClient["integration"]["list"]>>["data"][number];
type IntegrationMethod = OpenCodeIntegrationInfo["methods"][number];

export type MappedOpenCodeAuthMethod = {
  method: OpenCodeProviderAuthMethod;
  source: IntegrationMethod;
};

/**
 * The `external` methods ADE offers as cloud logins: each names a machine
 * login ADE can check (`openCodeCloudReadiness.ts`) and syncs account-wide.
 * `claude-login` is 2.2.3's Claude Agent: OpenCode runs Claude Code with the
 * machine's own `claude auth login`, so like gcloud it works on a machine
 * that has that login and says so on one that does not.
 */
const OPENCODE_CLOUD_LOGIN_METHOD_IDS: ReadonlySet<string> = new Set(["google-adc", "aws-profile", "azure-cli", "claude-login"]);

/**
 * Integrations ADE does not offer at all: not as a provider, not as a
 * sign-in. Empty since Claude Agent is offered (its models keep OpenCode's
 * own names, `openCodeInventory.ts`).
 */
export const OPENCODE_UNOFFERED_INTEGRATION_IDS: ReadonlySet<string> = new Set<string>();

export function mapOpenCodeIntegrationAuthMethods(integration: OpenCodeIntegrationInfo): MappedOpenCodeAuthMethod[] {
  const out: MappedOpenCodeAuthMethod[] = [];
  if (OPENCODE_UNOFFERED_INTEGRATION_IDS.has(integration.id)) return out;
  for (const source of integration.methods) {
    if (source.type === "external" && !OPENCODE_CLOUD_LOGIN_METHOD_IDS.has(source.id)) continue;
    if (source.type === "oauth" || source.type === "external") {
      const prompts = (source.form ?? []).flatMap((field) => {
        const prompt = openCodeFormPrompt(field);
        return prompt ? [prompt] : [];
      });
      const method: OpenCodeProviderAuthMethod = source.type === "oauth"
        ? { type: "oauth", label: source.label }
        : { type: "cloud", label: source.label, methodId: source.id };
      out.push({ source, method: { ...method, ...(prompts.length ? { prompts } : {}) } });
    } else if (source.type === "key") {
      out.push({ source, method: { type: "api", label: source.label?.trim() || "API key" } });
    }
  }
  return out;
}

/**
 * Only integrations with a sign-in (OAuth or cloud login) are listed; key-only
 * providers already have API-key rows.
 */
export function openCodeAuthMethodsFromIntegrations(
  integrations: readonly OpenCodeIntegrationInfo[],
): OpenCodeProviderAuthMethods {
  const methods: OpenCodeProviderAuthMethods = {};
  for (const integration of integrations) {
    const mapped = mapOpenCodeIntegrationAuthMethods(integration);
    if (!mapped.some((entry) => entry.method.type !== "api")) continue;
    methods[integration.id] = mapped.map((entry) => entry.method);
  }
  return methods;
}

/**
 * The renderer's string answers, typed back to the method's form. Answers to
 * fields the form does not have are dropped.
 */
export function openCodeMethodFormAnswer(
  source: IntegrationMethod,
  inputs: Record<string, string> | undefined,
): OpenCodeFormAnswer | undefined {
  if (!inputs || (source.type !== "oauth" && source.type !== "key" && source.type !== "external")) return undefined;
  const answer = openCodeFormAnswer(source.form ?? [], (key) => {
    const raw = inputs[key];
    return raw === undefined || raw === "" ? [] : [raw];
  });
  return Object.keys(answer).length ? answer : undefined;
}
