import net from "node:net";
import {
  getDynamicOpenCodeModelDescriptors,
  isLocalProviderFamily,
  openCodeRegistryIdFor,
  resolveModelDescriptor,
  type ModelDescriptor,
} from "../../../shared/modelRegistry";
import { isTailnetHostname } from "../../../shared/tailnet";
import type { AiCustomProviderConfig } from "../../../shared/types/config";
import { isLocalHostname, isPrivateIpAddress } from "../net/publicHostGuard";
import { findPersistedOpenCodeModelDescriptor } from "../opencode/openCodeInventory";

/**
 * True when a base URL points at this computer or the user's own network
 * (loopback, a private or Tailscale address, `*.local`, or a bare machine name
 * such as `http://studio:1234`).
 */
export function isSelfHostedBaseUrl(raw: string | null | undefined): boolean {
  let hostname: string;
  try {
    hostname = new URL(String(raw ?? "").trim()).hostname;
  } catch {
    return false;
  }
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return false;
  if (net.isIP(host)) return isPrivateIpAddress(host);
  return isLocalHostname(host) || isTailnetHostname(host) || !host.includes(".");
}

/**
 * True when the model runs on a server the user hosts: LM Studio, Ollama, a
 * Pi provider on a local endpoint, a DAEX custom provider whose address is on
 * the user's own network, or an OpenCode provider that exists only in the
 * user's OpenCode config with no price.
 *
 * Such a server often holds one model at a time, so a background call on a
 * model the user just switched away from makes it unload the model they
 * switched to (issue #2712). Background naming skips these models.
 */
export function isSelfHostedModel(
  descriptor: ModelDescriptor | null | undefined,
  customProviders: readonly Pick<AiCustomProviderConfig, "id" | "baseURL">[] | null | undefined,
): boolean {
  if (!descriptor) return false;
  if (descriptor.authTypes.includes("local") || isLocalProviderFamily(descriptor.family)) return true;
  const providerId = descriptor.openCodeProviderId?.trim();
  if (descriptor.providerRoute !== "opencode" || !providerId) return false;
  // DAEX wrote this provider into OpenCode's config, so its address decides.
  const custom = customProviders?.find((provider) => provider.id?.trim() === providerId);
  if (custom) return isSelfHostedBaseUrl(custom.baseURL);
  return descriptor.openCodeSelfDefined === true;
}

type CustomProviders = Parameters<typeof isSelfHostedModel>[1];

/**
 * `isSelfHostedModel` for a model id. Before this process reads OpenCode's
 * inventory, the registry builds an OpenCode model from its id alone, without
 * the inventory's `openCodeSelfDefined`; the last saved inventory still has it.
 * A model the loaded inventory lists is current, so the saved copy is not read.
 */
export function isSelfHostedModelRef(modelRef: string | null | undefined, customProviders: CustomProviders): boolean {
  const ref = modelRef?.trim();
  if (!ref) return false;
  const descriptor = resolveModelDescriptor(ref);
  if (!descriptor) return false;
  if (isSelfHostedModel(descriptor, customProviders)) return true;
  const providerId = descriptor.openCodeProviderId?.trim();
  const modelId = descriptor.openCodeModelId?.trim();
  if (descriptor.providerRoute !== "opencode" || !providerId || !modelId) return false;
  if (customProviders?.some((provider) => provider.id?.trim() === providerId)) return false;
  if (getDynamicOpenCodeModelDescriptors().some((listed) => listed.id === descriptor.id)) return false;
  return findPersistedOpenCodeModelDescriptor(providerId, modelId)?.openCodeSelfDefined === true;
}

/**
 * The registry id for a model an OpenCode CLI launched with. A CLI started by
 * hand stores OpenCode's own `provider/model`; the registry knows it as
 * `opencode/provider/model`.
 */
export function openCodeCliModelRef(modelRef: string): string {
  const ref = modelRef.trim();
  const slash = ref.indexOf("/");
  if (ref.toLowerCase().startsWith("opencode/") || slash <= 0 || slash >= ref.length - 1) return ref;
  return openCodeRegistryIdFor(ref.slice(0, slash), ref.slice(slash + 1));
}
