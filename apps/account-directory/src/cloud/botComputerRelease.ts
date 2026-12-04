/**
 * DAEX Scouts: a deleted scout frees its own DAEX Cloud computer.
 *
 * The server decides, on its minute cron; no app asks, so a delete made on
 * the desktop, the web, the iPhone or an older app frees it the same way.
 * A computer goes only when all of these hold:
 * - it was launched for that scout: its `cloud_bot_computers` link came from
 *   a scout launch (`launched`, the server-written `ade_bot_id`), never a CTO
 *   home computer made before scouts (`ade_cto_home`, a person's general
 *   computer);
 * - the push relay holds the scout's `bots.deleted.<id>` tombstone (written
 *   once, never removed), and no live scout's `bots.home.<id>` names this
 *   computer (`POST /directory/scouts/release-facts`, read-only, directory
 *   provenance);
 * - it rests with every lane's work saved, not in a move, an update or a
 *   server job. The delete is the person's own (`deleteComputerAsAsked`, so
 *   billing, backups and the lists close the same way) with `onlyIfRestedAt`
 *   from the rest read here: its claim is one conditional write, and a wake
 *   since refuses it with nothing deleted.
 *
 * An awake computer waits: it is checked again once it rests. Each resting
 * scout computer is asked about at most every `CHECK_EVERY_MS`
 * (`release_checked_at`), at most `CHECKS_PER_TICK` a tick in one relay call,
 * and at most `RELEASES_PER_TICK` deletes a tick, each asked about once more
 * right before it. A deleted computer is never
 * read again, so a repeat does nothing. Logged with the delete reason
 * `bot_deleted`.
 */
import { BRAND } from "../../../desktop/src/shared/brand";
import { relayFetch, type RelayEnv } from "./accountVault";
import type { CloudWaitUntil } from "./analytics";
import { purgeDeletedComputerSavedData } from "./computerDeleteAfter";
import { computersInJobs } from "./jobs";
import { CloudProviderError, type CloudProvider } from "./provider";
import { deleteComputerAsAsked } from "./routes";
import { logCloud, ownedComputer, reportCloudFailure } from "./store";

/** The delete log reason (`chats.ts` reads it as "other"). */
export const BOT_DELETED_DELETE_REASON = "bot_deleted";
const CHECK_EVERY_MS = 5 * 60_000;
/** One relay call's worth (its route takes 50 accounts). */
const CHECKS_PER_TICK = 50;
const RELEASES_PER_TICK = 4;
const RELAY_TIMEOUT_MS = 8_000;

type Candidate = { instance_id: string; user_id: string; bot_id: string; machine_key: string | null };
type KeptDataCandidate = Candidate & { machine_key: string; lane_id: string | null };
type AccountFacts = { deleted: Set<string>; cloudHomes: Array<{ botId: string; instanceId: string | null; machineKey: string | null }> };

/**
 * A launched scout computer that rests with its work saved, out of any move or
 * update, and not asked about in the last `CHECK_EVERY_MS`. Binds: the check
 * cutoff, the limit.
 */
const CANDIDATES_SQL = `
  select b.instance_id, b.user_id, b.bot_id, c.machine_key from cloud_bot_computers b
  join cloud_computers c on c.instance_id = b.instance_id and c.user_id = b.user_id
  where b.launched = 1 and (b.release_checked_at is null or b.release_checked_at < ?)
    and c.deleted_at is null and c.instance_id not like 'pending:%' and c.mac_delete_after_save_at is null
    and c.status in ('sleeping', 'stopped') and c.backup_rest_at is not null and c.backup_report_state = 'current'
    and c.moving_from is null and coalesce(c.update_state, '') <> 'updating'
    and not exists (select 1 from cloud_computers m where m.moving_from = c.instance_id and m.deleted_at is null)
  order by coalesce(b.release_checked_at, 0), b.instance_id
  limit ?`;

/**
 * A deleted launched scout computer that still holds kept saved data or
 * backups (for example after an earlier `bot_moved`), whose `machine_key` is
 * not shared by a live computer, and not asked about in the last
 * `CHECK_EVERY_MS`. Once purged, none of the `exists` checks match so it is
 * never read again. Binds: the check cutoff, the limit.
 */
const KEPT_DATA_CANDIDATES_SQL = `
  select b.instance_id, b.user_id, b.bot_id, c.machine_key, c.lane_id from cloud_bot_computers b
  join cloud_computers c on c.instance_id = b.instance_id and c.user_id = b.user_id
  where b.launched = 1 and (b.release_checked_at is null or b.release_checked_at < ?)
    and c.deleted_at is not null and c.machine_key is not null
    and not exists (
      select 1 from cloud_computers o
      where o.user_id = c.user_id and o.machine_key = c.machine_key
        and o.instance_id <> c.instance_id and o.deleted_at is null and o.mac_delete_after_save_at is null
    )
    and not exists (select 1 from cloud_computers m where m.moving_from = c.instance_id and m.deleted_at is null)
    and (
      exists (select 1 from cloud_chat_copies x where x.user_id = c.user_id and x.machine_key = c.machine_key)
      or exists (select 1 from cloud_lane_backups x where x.user_id = c.user_id and x.machine_key = c.machine_key)
      or exists (select 1 from cloud_session_copies x where x.user_id = c.user_id and x.machine_key = c.machine_key)
      or exists (select 1 from cloud_fork_capsules x where x.user_id = c.user_id and x.machine_key = c.machine_key)
      or exists (select 1 from cloud_git_summaries x where x.user_id = c.user_id and x.machine_key = c.machine_key)
      or exists (select 1 from cloud_chat_messages x where x.user_id = c.user_id and x.machine_key = c.machine_key)
      or exists (select 1 from cloud_mention_snapshots x where x.user_id = c.user_id and x.machine_key = c.machine_key)
    )
  order by coalesce(b.release_checked_at, 0), b.instance_id
  limit ?`;

export async function runBotComputerReleases(env: RelayEnv, provider: CloudProvider, now = Date.now(), waitUntil?: CloudWaitUntil): Promise<void> {
  const relay = relayFetch(env);
  const secret = env.DIRECTORY_AUTH_SECRET?.trim();
  if (!relay || !secret) return;
  const candidates = (await env.DB.prepare(CANDIDATES_SQL).bind(now - CHECK_EVERY_MS, CHECKS_PER_TICK).all<Candidate>()).results ?? [];
  if (candidates.length > 0) {
    // Paced before the call: a relay that fails is asked again after the same wait, not every minute.
    await env.DB.prepare("update cloud_bot_computers set release_checked_at = ? where instance_id in (select value from json_each(?))")
      .bind(now, JSON.stringify(candidates.map((candidate) => candidate.instance_id))).run();
    const facts = await askRelay(relay, secret, candidates);
    if (facts) {
      const inJobs = await computersInJobs(env);
      const freeable = candidates.filter((candidate) => !inJobs.has(candidate.instance_id) && scoutDeletedAndAlone(candidate, facts.get(candidate.user_id)));
      for (const candidate of freeable.slice(0, RELEASES_PER_TICK)) {
        // Asked again right before its delete: a scout homed on it since the batch's answer keeps it. A home that
        // lands after this wakes the computer to take its copy, and the delete holds only while the rest lasts.
        const fresh = await askRelay(relay, secret, [candidate]);
        if (!scoutDeletedAndAlone(candidate, fresh?.get(candidate.user_id))) continue;
        await release(env, provider, candidate, now, waitUntil);
      }
    }
  }
  await purgeDeletedScoutKeptData(env, relay, secret, now);
}

/**
 * Purges kept saved chats and lane backups left on already-deleted launched
 * computers of scouts deleted after moving off DAEX Cloud (e.g. `bot_moved`
 * to a local computer, then scout deleted later with no live cloud computer).
 */
async function purgeDeletedScoutKeptData(
  env: RelayEnv,
  relay: { base: string; fetch: typeof fetch },
  secret: string,
  now: number,
): Promise<void> {
  const candidates = (await env.DB.prepare(KEPT_DATA_CANDIDATES_SQL).bind(now - CHECK_EVERY_MS, CHECKS_PER_TICK).all<KeptDataCandidate>()).results ?? [];
  if (candidates.length === 0) return;
  await env.DB.prepare("update cloud_bot_computers set release_checked_at = ? where instance_id in (select value from json_each(?))")
    .bind(now, JSON.stringify(candidates.map((candidate) => candidate.instance_id))).run();
  const facts = await askRelay(relay, secret, candidates);
  if (!facts) return;
  const purgeable = candidates.filter((candidate) => scoutDeletedAndAlone(candidate, facts.get(candidate.user_id)));
  for (const candidate of purgeable.slice(0, RELEASES_PER_TICK)) {
    const fresh = await askRelay(relay, secret, [candidate]);
    if (!scoutDeletedAndAlone(candidate, fresh?.get(candidate.user_id))) continue;
    if (await purgeDeletedComputerSavedData(env, candidate)) {
      logCloud("cloud.bot_kept_data_purged", { userId: candidate.user_id, instanceId: candidate.instance_id, botId: candidate.bot_id });
    }
  }
}

/** The scout is deleted for good, and no live scout's home names this computer. Unknown (no answer for the account) is no. */
function scoutDeletedAndAlone(candidate: Candidate, facts: AccountFacts | undefined): boolean {
  if (!facts?.deleted.has(candidate.bot_id)) return false;
  return !facts.cloudHomes.some((home) => home.botId !== candidate.bot_id
    && (home.instanceId === candidate.instance_id || (candidate.machine_key != null && home.machineKey === candidate.machine_key)));
}

/** The relay's answer by account, or null when it didn't answer (an older relay, a failure): nothing is freed then. */
async function askRelay(relay: { base: string; fetch: typeof fetch }, secret: string, candidates: Candidate[]): Promise<Map<string, AccountFacts> | null> {
  const byUser = new Map<string, Set<string>>();
  for (const candidate of candidates) (byUser.get(candidate.user_id) ?? byUser.set(candidate.user_id, new Set()).get(candidate.user_id)!).add(candidate.bot_id);
  try {
    const response = await relay.fetch(`${relay.base}/directory/scouts/release-facts`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "x-ade-directory-auth": secret },
      body: JSON.stringify({ accounts: [...byUser].map(([userId, botIds]) => ({ userId, botIds: [...botIds] })) }),
      redirect: "manual",
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null) as { ok?: unknown; accounts?: unknown } | null;
    if (!response.ok || body?.ok !== true || !Array.isArray(body.accounts)) {
      logCloud("cloud.bot_release_check_refused", { status: response.status });
      return null;
    }
    const out = new Map<string, AccountFacts>();
    for (const raw of body.accounts as Array<Record<string, unknown> | null>) {
      if (!raw || typeof raw.userId !== "string" || !Array.isArray(raw.deleted) || !Array.isArray(raw.cloudHomes)) continue;
      out.set(raw.userId, {
        deleted: new Set(raw.deleted.filter((id): id is string => typeof id === "string")),
        cloudHomes: (raw.cloudHomes as Array<Record<string, unknown> | null>).filter((home) => home && typeof home.botId === "string").map((home) => ({
          botId: home!.botId as string,
          instanceId: typeof home!.instanceId === "string" ? home!.instanceId : null,
          machineKey: typeof home!.machineKey === "string" ? home!.machineKey : null,
        })),
      });
    }
    return out;
  } catch (error) {
    reportCloudFailure("cloud.bot_release_check_failed", { error: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

/** The person's own delete, only while it still rests from the rest read now; a refusal deletes nothing and waits for the next check. */
async function release(env: RelayEnv, provider: CloudProvider, candidate: Candidate, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  const computer = await ownedComputer(env, candidate.user_id, candidate.instance_id);
  if (!computer || computer.bot_id !== candidate.bot_id || computer.backup_rest_at == null) return;
  const meta = { userId: candidate.user_id, instanceId: candidate.instance_id, botId: candidate.bot_id, reason: BOT_DELETED_DELETE_REASON };
  try {
    const response = await deleteComputerAsAsked(env, computer, provider, {
      who: `${BRAND.NAME} (its ${BRAND.BOT_NOUN} was deleted)`,
      reason: BOT_DELETED_DELETE_REASON,
      onlyIfRestedAt: computer.backup_rest_at,
    }, { now, waitUntil }, "system");
    if (response.ok) {
      logCloud("cloud.bot_computer_freed", meta);
      return;
    }
    const code = await response.json().then((answer) => (answer as { error?: { code?: unknown } }).error?.code).catch(() => null);
    logCloud("cloud.bot_computer_free_waits", { ...meta, code: typeof code === "string" ? code : null });
  } catch (error) {
    reportCloudFailure("cloud.bot_computer_free_failed", { ...meta, code: error instanceof CloudProviderError ? error.code : "unknown" });
  }
}
