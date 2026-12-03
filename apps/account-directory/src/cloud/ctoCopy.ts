import { CTO_ACCOUNT_COPY_VAULT_KEY, CTO_ACCOUNT_COPY_VAULT_KIND } from "../../../desktop/src/shared/ctoAccountCopy";
import { accountRepoScopeKey } from "../../../desktop/src/shared/accountSettingsScope";
import { botCopyRef, ctoBotIdFor, ctoBotScopeFor } from "../../../desktop/src/shared/botRegistry";
import { isBotId } from "../../../desktop/src/shared/types/bots";
import { BRAND } from "../../../desktop/src/shared/brand";
import { normalizeCopyModels, normalizeCopyToolUse } from "../../../desktop/src/shared/botRestingCopy";
import {
  CLOUD_BOT_SHELF_MAX_SKILLS,
  CLOUD_BOT_SHELF_VAULT,
  CLOUD_BOT_SKILL_NAME_PATTERN,
  CLOUD_CTO_TAIL_MAX_CHARS,
  type CloudBotCopySummary,
  type CloudBotShelf,
  type CloudCtoCopy,
  type CloudCtoCopySummary,
} from "./contract";
import { readVaultItem, readVaultKeys, readVaultScope, relayFetch, type RelayEnv, type VaultRecord } from "./accountVault";
import { fail, json } from "./http";
import { connectionScopesOf, repositoryAddresses } from "./repositoryAddresses";
import { logCloud } from "./store";

/**
 * The CTO's account copy for a client with no computer
 * (`GET /cloud/cto?origin=`): its identity, notes, open work, routines and
 * the newest part of its last turns. The copy is the vault item its home
 * machine writes after each CTO turn (scope `repo:<origin>`, kind `cto_copy`,
 * key `cto`, `gz1:` + base64 gzip of JSON; the desktop's
 * `ctoAccountCopyService.ts`). Read with the caller's own bearer; opened in
 * memory only, never stored or logged.
 */

const ENCODED_PREFIX = "gz1:";
/** Each notes file as shown; the copy keeps them whole for a new home. */
const NOTES_MAX_CHARS = 20_000;
/** A decoded copy past this is not one the home machine wrote. */
const MAX_DECODED_BYTES = 1_000_000;
const LEGACY_PAGES = 4;

async function gunzipText(base64: string): Promise<string | null> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const binary = atob(base64);
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  } catch {
    return null;
  }
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_DECODED_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max)}…` : value);

/** The copy as a client shows it, or null when the value is not a copy this ADE can read. */
export async function decodeCtoCopy(raw: string | null): Promise<CloudCtoCopy | null> {
  if (!raw || !raw.startsWith(ENCODED_PREFIX)) return null;
  const decoded = await gunzipText(raw.slice(ENCODED_PREFIX.length));
  if (!decoded) return null;
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(decoded) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    parsed = value as Record<string, unknown>;
  } catch {
    return null;
  }
  if (parsed.v !== 1) return null;
  const tail = text(parsed.tail);
  const story = parsed.story && typeof parsed.story === "object" ? parsed.story as Record<string, unknown> : null;
  const routines = Array.isArray(parsed.routines) ? parsed.routines : [];
  return {
    ownerName: text(parsed.ownerName).trim() || "another computer",
    savedAt: text(parsed.savedAt) || null,
    identity: parsed.identity && typeof parsed.identity === "object" && !Array.isArray(parsed.identity) ? parsed.identity as Record<string, unknown> : {},
    projectNotes: clip(text(parsed.projectNotes), NOTES_MAX_CHARS),
    userNotes: clip(text(parsed.userNotes), NOTES_MAX_CHARS),
    openWork: typeof parsed.openWork === "string" ? clip(parsed.openWork, NOTES_MAX_CHARS) : null,
    rules: clip(text(parsed.rules), NOTES_MAX_CHARS),
    skills: (Array.isArray(parsed.skills) ? parsed.skills : []).flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const skill = entry as Record<string, unknown>;
      const name = text(skill.name).trim();
      if (!name) return [];
      const description = /^---\r?\n[\s\S]*?^description:\s*(.*)$/m.exec(text(skill.text))?.[1]?.trim() ?? "";
      return [{ name, description: clip(description, 240) }];
    }).slice(0, 50),
    routines: routines.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const routine = entry as Record<string, unknown>;
      if (typeof routine.cron !== "string" || !routine.cron.trim()) return [];
      return [{
        title: text(routine.title),
        cron: routine.cron,
        ...(typeof routine.timeZone === "string" ? { timeZone: routine.timeZone } : {}),
        ...(typeof routine.check === "string" && routine.check.trim() ? { check: clip(routine.check, 1_000) } : {}),
        paused: routine.paused === true,
      }];
    }).slice(0, 50),
    // The newest turns are at the end; the start is cut.
    tail: tail.length > CLOUD_CTO_TAIL_MAX_CHARS ? tail.slice(tail.length - CLOUD_CTO_TAIL_MAX_CHARS) : tail,
    tailTruncated: tail.length > CLOUD_CTO_TAIL_MAX_CHARS,
    story: story && typeof story.summary === "string" && story.summary.trim()
      ? { summary: clip(story.summary, NOTES_MAX_CHARS), coveredThrough: text(story.coveredThrough) || null }
      : null,
    // A DAEX Cloud scout's resting view: passed through checked and bounded, left out when the copy has none.
    ...(Array.isArray(parsed.toolUse) ? { toolUse: normalizeCopyToolUse(parsed.toolUse) } : {}),
    ...(parsed.models !== undefined ? { models: normalizeCopyModels(parsed.models) } : {}),
  };
}

/**
 * The first of `refs` the vault holds, read with the caller's own bearer (a
 * relay from before the narrow read is read the old way), or "unavailable"
 * when the relay didn't answer.
 */
async function readFirstItem(env: RelayEnv, authorization: string, refs: Array<{ scope: string; kind: string; key: string }>): Promise<VaultRecord | null | "unavailable"> {
  for (const ref of refs) {
    const read = await readVaultItem(env, authorization, ref);
    let stored: VaultRecord | null;
    if (read.ok) {
      stored = read.value;
    } else if (read.reason === "no_route") {
      const rows = await readVaultScope(env, authorization, ref.scope, LEGACY_PAGES, { partial: true });
      if (!rows) return "unavailable";
      stored = rows.find((row) => row.kind === ref.kind && row.key === ref.key && !row.deleted) ?? null;
    } else {
      return "unavailable";
    }
    if (stored) return stored;
  }
  return null;
}

/** The decoded copy at the first of `refs`, or why there is none. */
async function readCopyAt(env: RelayEnv, authorization: string, refs: Array<{ scope: string; kind: string; key: string }>): Promise<{ available: boolean; copy: CloudCtoCopy | null } | "unavailable"> {
  const stored = await readFirstItem(env, authorization, refs);
  if (stored === "unavailable") return stored;
  if (!stored) return { available: false, copy: null };
  const copy = await decodeCtoCopy(stored.value);
  if (!copy) {
    logCloud("cloud.cto_copy_unreadable", {});
    return { available: false, copy: null };
  }
  return { available: true, copy };
}

const notFoundRoute = () => fail("not_found", "DAEX Cloud has no such route.", 404);
const signedOut = () => fail("unauthorized", "Sign in to DAEX to use DAEX Cloud.", 401);

export async function routeCtoCopy(request: Request, url: URL, env: RelayEnv, userId: string): Promise<Response> {
  if (request.method !== "GET") return notFoundRoute();
  const authorization = request.headers.get("authorization");
  if (!authorization) return signedOut();
  if (!relayFetch(env)) return fail("unavailable", "DAEX can't reach your CTO's copy right now. Try again soon.", 503);
  // The repository's current address also reads the copy saved under an older one (`connectionScopesOf`).
  const scopes = await connectionScopesOf(env.DB, userId, url.searchParams.get("origin"));
  if (!scopes) return fail("bad_request", "That isn't a repository DAEX can name.", 400);
  const read = await readCopyAt(env, authorization, scopes.map((scope) => ({ scope, kind: CTO_ACCOUNT_COPY_VAULT_KIND, key: CTO_ACCOUNT_COPY_VAULT_KEY })));
  if (read === "unavailable") return fail("unavailable", "DAEX can't reach your CTO's copy right now. Try again soon.", 503);
  return json(read satisfies CloudCtoCopySummary);
}

/* ---- DAEX Scouts (`bot` in code): a bot's copy and the shared shelf, with no computer awake ---- */

const botCopyUnavailable = () => fail("unavailable", `DAEX can't reach your ${BRAND.BOT_NOUN}'s memory right now. Try again soon.`, 503);

/**
 * `GET /cloud/bots/:botId/copy[?origin=]` (`CloudBotCopySummary`): one bot's
 * memory copy, read from the account vault through the push relay with the
 * caller's own bearer, so it reaches only the caller's own vault. Nothing
 * wakes. A `bot_` bot's copy is `all` / `cto_copy` / `bot.<id>`
 * (`botCopyRef`). A migrated project CTO (`cto_`) keeps its legacy place,
 * the repository's `cto` item: the caller names `origin`, and only an origin
 * whose CTO id is this bot is read (an older address of the same repository
 * too, as `GET /cloud/cto`), else 400.
 */
export async function routeBotCopy(request: Request, url: URL, env: RelayEnv, userId: string, botId: string): Promise<Response> {
  if (request.method !== "GET") return notFoundRoute();
  if (!isBotId(botId)) return fail("bad_request", `That isn't a ${BRAND.BOT_NOUN}'s id.`, 400);
  const authorization = request.headers.get("authorization");
  if (!authorization) return signedOut();
  if (!relayFetch(env)) return botCopyUnavailable();
  let refs: Array<{ scope: string; kind: string; key: string }>;
  if (botId.startsWith("cto_")) {
    const origin = url.searchParams.get("origin");
    const scope = origin ? ctoBotScopeFor({ origin }) : null;
    if (!scope || ctoBotIdFor(scope) !== botId) return fail("bad_request", `That repository isn't this ${BRAND.BOT_NOUN}'s project.`, 400);
    const scopes = await connectionScopesOf(env.DB, userId, origin);
    if (!scopes) return fail("bad_request", "That isn't a repository DAEX can name.", 400);
    refs = scopes.map((entry) => ({ scope: entry, kind: CTO_ACCOUNT_COPY_VAULT_KIND, key: CTO_ACCOUNT_COPY_VAULT_KEY }));
  } else {
    const ref = botCopyRef({ id: botId, kind: "bot" }, null)!;
    refs = [{ scope: ref.scope, kind: ref.kind, key: ref.key }];
  }
  const read = await readCopyAt(env, authorization, refs);
  if (read === "unavailable") return botCopyUnavailable();
  return json({ botId, ...read } satisfies CloudBotCopySummary);
}

/** A shelf value: `gz1:` packed, JSON, or the plain text. */
async function openShelfValue(raw: string | null): Promise<Record<string, unknown> | null> {
  if (raw == null) return null;
  const textValue = raw.startsWith(ENCODED_PREFIX) ? await gunzipText(raw.slice(ENCODED_PREFIX.length)) : raw;
  if (textValue == null) return null;
  try {
    const parsed = JSON.parse(textValue) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Plain text below.
  }
  return { text: textValue };
}

/** Reads the shelf items in small parallel batches: at most `CLOUD_BOT_SHELF_MAX_SKILLS` + 1 relay reads a request. */
const SHELF_READ_BATCH = 10;

/**
 * `GET /cloud/bots/shelf[?origin=]` (`CloudBotShelf`): the skills every bot
 * of the account shares and the "about you" notes, from the account vault
 * (`CLOUD_BOT_SHELF_VAULT`) with the caller's own bearer. Nothing wakes. With
 * `origin`, only untagged skills and those tagged for that repository.
 */
export async function routeBotShelf(request: Request, url: URL, env: RelayEnv, userId: string): Promise<Response> {
  if (request.method !== "GET") return notFoundRoute();
  const authorization = request.headers.get("authorization");
  if (!authorization) return signedOut();
  if (!relayFetch(env)) return botCopyUnavailable();
  const originParam = url.searchParams.get("origin");
  // Every address of the repository: a skill keeps the one it was tagged with.
  const wanted = originParam ? (await repositoryAddresses(env.DB, userId, originParam))?.scopes ?? null : null;
  if (originParam && !wanted) return fail("bad_request", "That isn't a repository DAEX can name.", 400);
  const { scope, kind, aboutYouKey, skillKeyPrefix } = CLOUD_BOT_SHELF_VAULT;
  const keys = await readVaultKeys(env, authorization, scope, kind);
  if (!keys) return botCopyUnavailable();
  const skillKeys = keys
    .filter((entry) => entry.key.startsWith(skillKeyPrefix) && CLOUD_BOT_SKILL_NAME_PATTERN.test(entry.key.slice(skillKeyPrefix.length)))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    .slice(0, CLOUD_BOT_SHELF_MAX_SKILLS);
  const wantedKeys = [...(keys.some((entry) => entry.key === aboutYouKey) ? [aboutYouKey] : []), ...skillKeys.map((entry) => entry.key)];
  const items = new Map<string, VaultRecord>();
  let legacy = false;
  for (let start = 0; start < wantedKeys.length && !legacy; start += SHELF_READ_BATCH) {
    const reads = await Promise.all(wantedKeys.slice(start, start + SHELF_READ_BATCH).map((key) => readVaultItem(env, authorization, { scope, kind, key })));
    for (const read of reads) {
      if (read.ok) {
        if (read.value) items.set(read.value.key, read.value);
      } else if (read.reason === "no_route") {
        legacy = true;
      } else {
        return botCopyUnavailable();
      }
    }
  }
  if (legacy) {
    // A relay from before the narrow reads: one full read of the scope.
    const rows = await readVaultScope(env, authorization, scope, LEGACY_PAGES, { partial: true });
    if (!rows) return botCopyUnavailable();
    for (const row of rows) if (row.kind === kind && !row.deleted && wantedKeys.includes(row.key)) items.set(row.key, row);
  }
  const skills: CloudBotShelf["skills"] = [];
  for (const entry of skillKeys) {
    const item = items.get(entry.key);
    const value = item ? await openShelfValue(item.value) : null;
    if (!item || !value) continue;
    const projectOrigin = typeof value.projectOrigin === "string" && accountRepoScopeKey(value.projectOrigin) ? value.projectOrigin : null;
    if (wanted && projectOrigin && !wanted.includes(accountRepoScopeKey(projectOrigin) ?? "")) continue;
    const description = typeof value.description === "string" && value.description.trim()
      ? value.description.trim()
      : /^---\r?\n[\s\S]*?^description:\s*(.*)$/m.exec(text(value.text))?.[1]?.trim() ?? "";
    skills.push({ name: entry.key.slice(skillKeyPrefix.length), description: clip(description, 240), projectOrigin, updatedAt: item.updatedAt });
  }
  const aboutItem = items.get(aboutYouKey);
  const aboutValue = aboutItem ? await openShelfValue(aboutItem.value) : null;
  const aboutYou = aboutItem && aboutValue
    ? { text: clip(text(aboutValue.text), NOTES_MAX_CHARS), revision: aboutItem.updatedAt, updatedAt: aboutItem.updatedAt }
    : null;
  return json({ skills, aboutYou } satisfies CloudBotShelf);
}
