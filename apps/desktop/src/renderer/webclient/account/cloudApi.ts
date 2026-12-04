import { createCloudApiClient, type CloudApiClient } from "../../../shared/cloudApiClient";
import type { BrowserAccountClient } from "./client";

export type WebCloudApiHost =
  | Pick<BrowserAccountClient, "cloudApiTransport">
  | { cloudApi: () => CloudApiClient | null };

const clients = new WeakMap<WebCloudApiHost, { baseUrl: string; client: CloudApiClient }>();

/**
 * DAEX Cloud's server API client for a signed-in browser session.
 *
 * Kept out of `account/client.ts` so the signed-out startup bundle does not
 * download `cloudApiClient.ts`, `cloud/contract.ts`, `cloudMac.ts`, or
 * `cloudAdPriceWords.ts` (~46 KB raw) before anyone signs in.
 */
export function webAccountCloudApi(accountClient: WebCloudApiHost): CloudApiClient | null {
  if ("cloudApi" in accountClient && typeof accountClient.cloudApi === "function") {
    return accountClient.cloudApi();
  }
  const transport = (accountClient as Pick<BrowserAccountClient, "cloudApiTransport">).cloudApiTransport();
  if (!transport) return null;
  const cached = clients.get(accountClient);
  if (cached?.baseUrl === transport.baseUrl) return cached.client;
  const client = createCloudApiClient(transport);
  clients.set(accountClient, { baseUrl: transport.baseUrl, client });
  return client;
}
