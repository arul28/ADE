import { CLOUD_ACCOUNT_SECRET_KINDS, type CloudAccountSecretKind, type CloudAccountSecrets } from "./contract";
import { readVaultKeys, relayFetch, type RelayEnv } from "./accountVault";
import { fail, json } from "./http";
import { connectionScopesOf } from "./repositoryAddresses";

/**
 * Which secrets the account keeps, for a client with no computer
 * (`GET /cloud/account-secrets?kind=&origin=`): MCP secret status (kind
 * `secret`, keys `mcp/<server>/…`), the API keys (`provider_api_key`, and the
 * older `cloud-key-*` items under `integration`), project secrets.
 *
 * Keys and times only, NEVER a value: the relay's keys read opens nothing,
 * and on an older relay the values of the full read are dropped here before
 * anything else sees them. Kinds that are not secrets a person names
 * (provider sign-ins, the CTO copy, ADE MCP's own) are never listed.
 */

const KINDS: ReadonlySet<string> = new Set(CLOUD_ACCOUNT_SECRET_KINDS);

export async function routeAccountSecrets(request: Request, url: URL, env: RelayEnv, userId: string): Promise<Response> {
  if (request.method !== "GET") return fail("not_found", "DAEX Cloud has no such route.", 404);
  const authorization = request.headers.get("authorization");
  if (!authorization) return fail("unauthorized", "Sign in to DAEX to use DAEX Cloud.", 401);
  if (!relayFetch(env)) return fail("unavailable", "DAEX can't reach your account's secrets right now. Try again soon.", 503);

  const kindParam = url.searchParams.get("kind");
  const kind = kindParam?.trim() || null;
  if (kind && !KINDS.has(kind)) return fail("bad_request", "DAEX Cloud doesn't list that kind of secret.", 400);
  const originParam = url.searchParams.get("origin");
  // A repository's current address also lists the names saved under its older ones (`connectionScopesOf`), each
  // row with the scope it is under. Names and times only, as for one scope.
  const scopes = originParam ? await connectionScopesOf(env.DB, userId, originParam) : ["all"];
  if (!scopes) return fail("bad_request", "That isn't a repository DAEX can name.", 400);

  const keys: Array<{ scope: string; kind: string; key: string; updatedAt: string }> = [];
  for (const scope of scopes) {
    const read = await readVaultKeys(env, authorization, scope, kind ?? undefined);
    if (!read) return fail("unavailable", "DAEX can't reach your account's secrets right now. Try again soon.", 503);
    keys.push(...read);
  }
  const body: CloudAccountSecrets = {
    secrets: keys
      .filter((row) => KINDS.has(row.kind))
      .map((row) => ({ scope: row.scope, kind: row.kind as CloudAccountSecretKind, key: row.key, updatedAt: row.updatedAt })),
  };
  return json(body);
}
