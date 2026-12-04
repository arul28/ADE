import {
  sendApnsPush,
  type ApnsEnvironment,
  type ApnsSendResult,
} from "./apns";
import { handleAccountSettingsRoute } from "./accountSettings";
import { withCloudflareRetry } from "./cloudflareTransient";
import { handleAccountVaultRoute } from "./accountVault";
import { handlePasswordsRoute } from "./passwords";
import {
  AttentionAuthVerificationUnavailableError,
  inspectAttentionAuthConfiguration,
  relayAccountKeysForClerkUser,
  verifyAttentionBearerToken,
  type AttentionBearer,
} from "./attentionAuth";
import {
  accountChangeMarks,
  apnsConfig,
  boundedDisplayText,
  boundedText,
  constantTimeEqual,
  decodePathSegment,
  isActivityBoardColumn,
  isActivityWaitingReason,
  isRecord,
  json,
  logAttentionDeliveryError,
  optionalIsoDate,
  preferenceBoolean,
  preferenceNumber,
  readPreferences,
  requiredString,
  sha256Hex,
  MAX_DETAIL_LENGTH,
  MAX_PREVIEW_LENGTH,
  MAX_TITLE_LENGTH,
  type AttentionDeviceRow,
  type AttentionRelayEnv,
  type ParsedAttentionItem,
} from "./attentionShared";
import { deliverAccountLiveActivity } from "./liveActivity";
import { ACCOUNT_NEEDS_YOU_NOTIFY_LIMIT_PER_HOUR, ACCOUNT_NOTIFY_LIMIT_PER_HOUR, checkAccountNotifyQuota } from "./spendGuards";
export {
  inspectAttentionAuthConfiguration,
  type AttentionAuthConfigurationStatus,
} from "./attentionAuth";
export type { AttentionRelayEnv } from "./attentionShared";

type AttentionItemRow = {
  payload_json: string;
  seen_at: string | null;
  dismissed_at: string | null;
  account_revision: number;
};

type AttentionTombstoneRow = {
  item_id: string;
  source_revision: number;
  account_revision: number;
  deleted_at: string;
};

type IncomingAttentionTombstone = {
  id: string;
  revision: number;
  revivable: boolean;
};

type AttentionDeviceOwnershipRow = {
  device_id: string;
  user_id: string;
  ownership_epoch: number;
  apns_token: string | null;
  device_key_hash: string | null;
  pending_device_key_hash: string | null;
};

const MAX_BODY_BYTES = 256 * 1024;
const MAX_ATTENTION_ITEMS = 64;
const MAX_ATTENTION_TOMBSTONES = 64;
const MAX_ATTENTION_DEVICES = 32;
const MAX_ATTENTION_MACHINE_PREFERENCES = 64;
const MAX_ATTENTION_PROJECT_PREFERENCES = 128;
/**
 * Account-wide muted chats. Session ids are opaque and a deleted chat never
 * unmutes itself, so the list is bounded by dropping the oldest mute.
 */
const MAX_ACCOUNT_MUTED_SESSIONS = 500;
/**
 * Item kinds this relay accepts beyond the original two, echoed on every
 * publish response. A publisher sends `message` items only after a relay has
 * named it here: an older relay rejects a whole publish that carries a kind it
 * does not know, which would freeze that machine's Activity.
 */
const ATTENTION_PUBLISH_FEATURES = ["message"] as const;
/**
 * What `GET /attention/account/preferences` tells clients this relay does.
 * `scope-event-policies`: project, machine and phone event policies merge per
 * event over the account's, and the projects route exists. Settings offers
 * per-scope events only when it sees this; an older relay let one scoped event
 * replace the account's whole map. `device-names`: a phone's entry takes a
 * `customName` (device PATCH only) and the device list returns it.
 */
const ATTENTION_PREFERENCE_FEATURES = ["scope-event-policies", "device-names"] as const;
/** A phone's custom name, as long as a computer's (`MAX_CUSTOM_NAME_CHARS` in the account directory). */
const MAX_DEVICE_CUSTOM_NAME_CHARS = 80;
const MAX_ACCOUNT_ATTENTION_ITEMS = 2_000;
const ATTENTION_DEVICE_LEASE_MS = 30 * 24 * 60 * 60 * 1_000;
const MAX_NOTIFICATION_ATTEMPTS_PER_PUBLISH = 64;
const APNS_TOKEN_PATTERN = /^[a-f0-9]{32,512}$/i;
const ACCOUNT_MACHINE_ONLINE_WINDOW_MS = 90_000;
// Mirrors `DEFAULT_DESKTOP_FIRST_DELAY_SECONDS` in the desktop shared types.
const DEFAULT_DESKTOP_ESCALATION_DELAY_SECONDS = 120;
/**
 * The default before policy-defaults version 3. Every save writes the whole
 * scope, so a 30 saved under an older version was that default, not a choice.
 */
const DESKTOP_ESCALATION_DELAY_SECONDS_BEFORE_V3 = 30;
const DESKTOP_PRESENCE_WINDOW_MS = 45_000;
const TOMBSTONE_RETENTION_MS = 24 * 60 * 60 * 1_000;
const MAX_OWNERSHIP_EPOCH_FUTURE_MS = 5 * 60 * 1_000;
/** 32 random bytes, base64url without padding: the only shape the relay mints. */
const DEVICE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const NOTIFICATION_DELIVERY_CLAIM_TTL_MS = 60_000;
const MAX_ALERT_AGE_MS = 15 * 60_000;
const ATTENTION_DELIVERY_RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const ATTENTION_ALERT_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
// A machine that has not published for this long is treated as gone: its rows
// can no longer be swept by the epoch reconcile (that only runs when the owning
// machine publishes), so the account-level sweep retires them instead. This is
// the only relief for a rotated machine key, whose old identity never returns.
const ORPHANED_MACHINE_ACTIVITY_MS = 14 * 24 * 60 * 60 * 1_000;
// Each swept account costs a revision commit (and an aggregate Live Activity
// refresh, i.e. an outbound APNs fetch per device), so a pass stays small and
// the backlog drains over later passes. The sweeps run from the hourly cron
// only — see `sweepAttentionState` — so 25 accounts an hour is the drain rate.
const MAX_SWEPT_ACCOUNTS_PER_PRUNE = 25;
/** Expired device leases per cron pass; each costs six statements. */
const MAX_SWEPT_DEVICES_PER_PRUNE = 25;

const EVENT_KINDS = new Set([
  "agent_running",
  "agent_needs_you",
  "agent_failed",
  "agent_completed",
  "pr_checks_failing",
  "pr_review_requested",
  "pr_changes_requested",
  "pr_merge_ready",
  "pr_merged",
  "pr_opened",
  "pr_closed",
  "agent_message",
]);

const PHASES = new Set([
  "starting",
  "running",
  "needs_you",
  "blocked",
  "failed",
  "completed",
  "stale",
  "checks_failing",
  "review_requested",
  "changes_requested",
  "merge_ready",
  "open",
  "merged",
  "closed",
]);

const ACTION_KINDS = new Set([
  "approve",
  "deny",
  "answer",
  "restart",
  "rerun_checks",
  "mark_seen",
  "dismiss",
  "open",
]);

const PR_TABS = new Set(["overview", "activity", "checks", "files"]);

/**
 * Only urgent events push by default: a question, a failure, and red CI. The
 * rest show in Activity and the Live Activity. Mirrors the `defaultPolicy`
 * column of `apps/desktop/src/shared/activityCatalog.ts`.
 */
const DEFAULT_NOTIFY_EVENTS = new Set([
  "agent_needs_you",
  "agent_failed",
  "pr_checks_failing",
  // A message is a push the user asked an agent for.
  "agent_message",
]);

/** The delivery levels a saved event policy may hold. */
const EVENT_POLICIES = new Set(["off", "ambient", "notify"]);

/**
 * Events with a setting but no item of their own on this relay: a computer
 * shows them (a goal outcome, the background service). Scope patches may
 * carry them; delivery never reads them.
 */
const COMPUTER_ONLY_POLICY_EVENT_KINDS = new Set(["agent_goal", "agent_usage_limit_resumed", "ade_service"]);

/**
 * Events that notified by default before policy-defaults version 2. A saved
 * "notify" for one of them, in preferences saved before version 2, was the old
 * default rather than a choice, so it reads as the new default ("ambient").
 * Mirrors `upgradeAttentionEventPolicies` in the desktop shared types.
 */
/** Mirrors `ATTENTION_EVENT_POLICY_DEFAULTS_VERSION` in the desktop shared types. */
const CURRENT_EVENT_POLICY_DEFAULTS_VERSION = 3;

const EVENTS_DEMOTED_IN_POLICY_DEFAULTS_V2 = new Set([
  "pr_review_requested",
  "pr_changes_requested",
  "pr_merge_ready",
]);

function effectiveEventPolicy(
  eventKind: string,
  eventPolicies: Record<string, unknown>,
  scope: Record<string, unknown>,
): string {
  const saved = typeof eventPolicies[eventKind] === "string"
    ? eventPolicies[eventKind] as string
    : null;
  const defaultsVersion = Number(scope.eventPolicyDefaultsVersion);
  const savedUnderOldDefaults = !Number.isFinite(defaultsVersion) || defaultsVersion < 2;
  if (
    saved
    && !(savedUnderOldDefaults && saved === "notify" && EVENTS_DEMOTED_IN_POLICY_DEFAULTS_V2.has(eventKind))
  ) {
    return saved;
  }
  return DEFAULT_NOTIFY_EVENTS.has(eventKind) ? "notify" : "ambient";
}

function deepLinkForItem(item: ParsedAttentionItem): string | null {
  const destination = item.destination;
  if (!isRecord(destination)) return null;
  const accountMachineKey = requiredString(item.machine.accountMachineKey, 128);
  if (destination.kind === "session") {
    const sessionId = requiredString(destination.sessionId);
    if (!sessionId) return null;
    const query = new URLSearchParams();
    const itemId = requiredString(destination.itemId);
    const eventId = requiredString(destination.eventId);
    if (itemId) query.set("item", itemId);
    if (eventId) query.set("event", eventId);
    if (accountMachineKey) query.set("accountMachineKey", accountMachineKey);
    return `daex://session/${encodeURIComponent(sessionId)}${query.size ? `?${query}` : ""}`;
  }
  if (destination.kind === "pull_request") {
    const number = Number(destination.number);
    if (!Number.isSafeInteger(number) || number <= 0) return null;
    const owner = requiredString(destination.repoOwner);
    const repo = requiredString(destination.repoName);
    const tab = requiredString(destination.tab, 32);
    const query = new URLSearchParams();
    if (tab && tab !== "overview") query.set("tab", tab);
    if (accountMachineKey) query.set("accountMachineKey", accountMachineKey);
    const suffix = query.size ? `?${query}` : "";
    return owner && repo
      ? `daex://pr/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${number}${suffix}`
      : `daex://pr/${number}${suffix}`;
  }
  return null;
}

function attentionAlertRoutingPayload(
  item: ParsedAttentionItem,
  deepLink: string | null,
): Record<string, unknown> {
  const accountMachineKey = requiredString(item.machine.accountMachineKey, 128);
  return {
    attentionItemId: item.id,
    eventKind: item.eventKind,
    ...(accountMachineKey ? { accountMachineKey } : {}),
    ...(deepLink ? { deepLink } : {}),
    ...(isRecord(item.destination) && typeof item.destination.sessionId === "string"
      ? { sessionId: item.destination.sessionId }
      : {}),
    ...(isRecord(item.destination) && typeof item.destination.itemId === "string"
      ? { itemId: item.destination.itemId }
      : {}),
  };
}

function desktopEscalationDelayMs(accountPreferences: Record<string, unknown>): number {
  const saved = Math.round(preferenceNumber(
    {},
    accountPreferences,
    "desktopFirstDelaySeconds",
    DEFAULT_DESKTOP_ESCALATION_DELAY_SECONDS,
  ));
  const defaultsVersion = Number(accountPreferences.eventPolicyDefaultsVersion);
  const savedUnderOldDefault = saved === DESKTOP_ESCALATION_DELAY_SECONDS_BEFORE_V3
    && (!Number.isFinite(defaultsVersion) || defaultsVersion < 3);
  const seconds = savedUnderOldDefault ? DEFAULT_DESKTOP_ESCALATION_DELAY_SECONDS : saved;
  return Math.max(0, Math.min(300, seconds)) * 1_000;
}

function normalizedSnapshotCursor(
  requestedSince: number,
  headRevision: number,
  requestedStreamId?: string | null,
  currentStreamId?: string | null,
): number {
  const requested = Math.max(0, Math.trunc(requestedSince) || 0);
  const head = Math.max(0, Math.trunc(headRevision) || 0);
  if (
    requestedStreamId
    && currentStreamId
    && requestedStreamId.trim() !== currentStreamId.trim()
  ) {
    return 0;
  }
  return requested > head ? 0 : requested;
}

function attentionFullSnapshotUnchanged(
  existing: Array<{ item_id: string; source_revision: number; fingerprint: string }>,
  incoming: Array<{ id: string; revision: number; fingerprint: string }>,
  tombstoneCount: number,
): boolean {
  if (tombstoneCount > 0 || existing.length !== incoming.length) return false;
  const existingById = new Map(existing.map((item) => [item.item_id, item]));
  return incoming.every((item) => {
    const current = existingById.get(item.id);
    return (
      current != null
      && Number(current.source_revision) === item.revision
      && current.fingerprint === item.fingerprint
    );
  });
}

function implicitFullSnapshotTombstone(
  item: { item_id: string; source_revision: number },
  incomingItemCount: number,
): IncomingAttentionTombstone {
  return {
    id: item.item_id,
    revision: Math.max(0, Number(item.source_revision) || 0),
    // A full snapshot at the transport ceiling cannot distinguish a true
    // removal from an item displaced by a higher-priority row. Keep that
    // omission revivable until a later below-capacity snapshot confirms it.
    revivable: incomingItemCount === MAX_ATTENTION_ITEMS,
  };
}

function attentionTombstoneBlocksItem(
  tombstone: { source_revision: number; revivable: number },
  itemRevision: number,
): boolean {
  return Number(tombstone.revivable) !== 1
    && Number(tombstone.source_revision) >= itemRevision;
}

function upsertAttentionTombstoneStatement(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    itemId: string;
    sourceRevision: number;
    accountRevision: number | null;
    deletedAt: string;
    revivable: boolean;
  },
): D1PreparedStatement {
  return env.DB.prepare(`
    insert into attention_tombstones(
      user_id, item_id, source_revision, account_revision, revivable, deleted_at
    )
    values (
      ?, ?, ?,
      coalesce(
        ?,
        (select revision from attention_revisions where user_id = ?)
      ),
      ?, ?
    )
    on conflict(user_id, item_id) do update set
      source_revision = excluded.source_revision,
      account_revision = excluded.account_revision,
      revivable = case
        when excluded.source_revision > attention_tombstones.source_revision
          then excluded.revivable
        else min(attention_tombstones.revivable, excluded.revivable)
      end,
      deleted_at = excluded.deleted_at
    where excluded.source_revision >= attention_tombstones.source_revision
  `).bind(
    args.userId,
    args.itemId,
    args.sourceRevision,
    args.accountRevision,
    args.userId,
    args.revivable ? 1 : 0,
    args.deletedAt,
  );
}

async function upsertAttentionTombstone(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    itemId: string;
    sourceRevision: number;
    accountRevision: number;
    deletedAt: string;
    revivable: boolean;
  },
): Promise<void> {
  await upsertAttentionTombstoneStatement(env, args).run();
}

function sealCapacityTombstonesStatement(
  env: AttentionRelayEnv,
  userId: string,
  machineKey: string,
): D1PreparedStatement {
  return env.DB.prepare(`
    update attention_tombstones
    set revivable = 0
    where user_id = ?
      and revivable = 1
      and (
        item_id like ?
        or item_id like ?
        or item_id like ?
      )
  `).bind(
    userId,
    `agent:${machineKey}:%`,
    `pull-request:${machineKey}:%`,
    `message:${machineKey}:%`,
  );
}

async function sealCapacityTombstones(
  env: AttentionRelayEnv,
  userId: string,
  machineKey: string,
): Promise<void> {
  await sealCapacityTombstonesStatement(env, userId, machineKey).run();
}

function attentionItemUpsertStatement(
  env: AttentionRelayEnv,
  userId: string,
  machineKey: string,
  item: ParsedAttentionItem,
  rosterEpoch: number,
): D1PreparedStatement {
  return env.DB.prepare(`
    insert into attention_items(
      user_id, item_id, machine_key, source_revision, account_revision,
      fingerprint, content_fingerprint, alert_fingerprint, activity_tier,
      roster_epoch, event_kind, phase, payload_json, seen_at, dismissed_at,
      expires_at, updated_at
    )
    select ?, ?, ?, ?, revision, ?, ?, ?, ?, ?, ?, ?, ?, null, null, ?, ?
    from attention_revisions
    where user_id = ?
      and not exists (
        select 1
        from attention_tombstones
        where user_id = ? and item_id = ?
          and revivable != 1
          and source_revision >= ?
      )
    on conflict(user_id, item_id) do update set
      machine_key = excluded.machine_key,
      source_revision = excluded.source_revision,
      account_revision = excluded.account_revision,
      fingerprint = excluded.fingerprint,
      content_fingerprint = excluded.content_fingerprint,
      alert_fingerprint = excluded.alert_fingerprint,
      activity_tier = excluded.activity_tier,
      roster_epoch = excluded.roster_epoch,
      event_kind = excluded.event_kind,
      phase = excluded.phase,
      payload_json = excluded.payload_json,
      seen_at = case
        when coalesce(attention_items.alert_fingerprint, attention_items.fingerprint)
          = excluded.alert_fingerprint
          then attention_items.seen_at
        else null
      end,
      dismissed_at = case
        when coalesce(attention_items.alert_fingerprint, attention_items.fingerprint)
          = excluded.alert_fingerprint
          then attention_items.dismissed_at
        else null
      end,
      expires_at = excluded.expires_at,
      updated_at = excluded.updated_at
    where excluded.source_revision >= attention_items.source_revision
  `).bind(
    userId,
    item.id,
    machineKey,
    item.revision,
    item.contentFingerprint,
    item.contentFingerprint,
    item.alertFingerprint,
    item.activityTier ?? null,
    rosterEpoch,
    item.eventKind,
    item.phase,
    JSON.stringify(item),
    item.expiresAt,
    item.updatedAt,
    userId,
    userId,
    item.id,
    item.revision,
  );
}

function attentionItemTombstoneDeleteStatement(
  env: AttentionRelayEnv,
  userId: string,
  item: ParsedAttentionItem,
): D1PreparedStatement {
  return env.DB.prepare(`
    delete from attention_tombstones
    where user_id = ? and item_id = ?
      and (revivable = 1 or source_revision < ?)
  `).bind(userId, item.id, item.revision);
}

function attentionTombstoneUpsertForCurrentRevisionStatement(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    machineKey: string;
    itemId: string;
    sourceRevision: number;
    deletedAt: string;
    revivable: boolean;
  },
): D1PreparedStatement {
  return env.DB.prepare(`
    insert into attention_tombstones(
      user_id, item_id, source_revision, account_revision, revivable, deleted_at
    )
    select ?, ?, ?, revision, ?, ?
    from attention_revisions
    where user_id = ?
      and not exists (
        select 1
        from attention_items
        where user_id = ? and machine_key = ? and item_id = ?
          and source_revision > ?
      )
    on conflict(user_id, item_id) do update set
      source_revision = excluded.source_revision,
      account_revision = excluded.account_revision,
      revivable = case
        when excluded.source_revision > attention_tombstones.source_revision
          then excluded.revivable
        else min(attention_tombstones.revivable, excluded.revivable)
      end,
      deleted_at = excluded.deleted_at
    where excluded.source_revision >= attention_tombstones.source_revision
  `).bind(
    args.userId,
    args.itemId,
    args.sourceRevision,
    args.revivable ? 1 : 0,
    args.deletedAt,
    args.userId,
    args.userId,
    args.machineKey,
    args.itemId,
    args.sourceRevision,
  );
}

async function commitAttentionMachineChanges(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    machineKey: string;
    items: ParsedAttentionItem[];
    tombstones: IncomingAttentionTombstone[];
    sealCapacityTombstones: boolean;
    rosterEpoch?: number;
    now: string;
  },
): Promise<number> {
  const statements: D1PreparedStatement[] = [];
  for (const item of args.items) {
    statements.push(
      attentionItemUpsertStatement(
        env,
        args.userId,
        args.machineKey,
        item,
        args.rosterEpoch ?? 0,
      ),
      attentionItemTombstoneDeleteStatement(env, args.userId, item),
    );
  }
  if (args.sealCapacityTombstones) {
    statements.push(
      sealCapacityTombstonesStatement(env, args.userId, args.machineKey),
    );
  }
  for (const tombstone of args.tombstones) {
    statements.push(
      env.DB
        .prepare(`
          delete from attention_items
          where user_id = ? and machine_key = ? and item_id = ? and source_revision <= ?
        `)
        .bind(args.userId, args.machineKey, tombstone.id, tombstone.revision),
      attentionTombstoneUpsertForCurrentRevisionStatement(env, {
        userId: args.userId,
        machineKey: args.machineKey,
        itemId: tombstone.id,
        sourceRevision: tombstone.revision,
        deletedAt: args.now,
        revivable: tombstone.revivable,
      }),
    );
  }
  return commitAttentionRevision(env, args.userId, statements, args.now);
}

async function commitActivityReconcileFinal(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    machineKey: string;
    rosterEpoch: number;
    now: string;
  },
): Promise<number> {
  return commitAttentionRevision(env, args.userId, [
    env.DB.prepare(`
      insert into attention_tombstones(
        user_id, item_id, source_revision, account_revision, revivable, deleted_at
      )
      select user_id, item_id, source_revision,
        (select revision from attention_revisions where user_id = ?), 0, ?
      from attention_items
      where user_id = ? and machine_key = ? and roster_epoch < ?
      on conflict(user_id, item_id) do update set
        source_revision = excluded.source_revision,
        account_revision = excluded.account_revision,
        revivable = 0,
        deleted_at = excluded.deleted_at
      where excluded.source_revision >= attention_tombstones.source_revision
    `).bind(
      args.userId,
      args.now,
      args.userId,
      args.machineKey,
      args.rosterEpoch,
    ),
    env.DB.prepare(`
      delete from attention_items
      where user_id = ? and machine_key = ? and roster_epoch < ?
    `).bind(args.userId, args.machineKey, args.rosterEpoch),
  ], args.now);
}

function accountMachineActivityTombstoneStatement(
  env: AttentionRelayEnv,
  args: { userId: string; machineKey: string; now: string },
): D1PreparedStatement {
  // Same statement `commitActivityReconcileFinal` uses to seal a roster sweep,
  // minus the epoch predicate: an account-level removal retires every row the
  // machine owns, not just the ones a newer roster left behind.
  return env.DB.prepare(`
    insert into attention_tombstones(
      user_id, item_id, source_revision, account_revision, revivable, deleted_at
    )
    select user_id, item_id, source_revision,
      (select revision from attention_revisions where user_id = ?), 0, ?
    from attention_items
    where user_id = ? and machine_key = ?
    on conflict(user_id, item_id) do update set
      source_revision = excluded.source_revision,
      account_revision = excluded.account_revision,
      revivable = 0,
      deleted_at = excluded.deleted_at
    where excluded.source_revision >= attention_tombstones.source_revision
  `).bind(args.userId, args.now, args.userId, args.machineKey);
}

type AccountMachinePurgeResult = {
  revision: number;
  removedItems: number;
};

/**
 * DELIVERY TARGETS LEAVE WITH THE OWNERSHIP.
 *
 * The legacy machine-signed routes (`/machines/<key>/publish`,
 * `/machines/<key>/live-activity-tokens`) deliver out of one table set keyed by
 * MACHINE KEY ALONE — `device_registrations` and `live_activity_tokens` carry no
 * account id, so they keep pointing at whichever phones last registered through
 * that machine no matter who owns it now. `machineKeyRevokedAt` is the only
 * server-side gate on those routes, which makes every path that legitimately
 * clears a revocation (an ownership transfer in `linkMachineToAccount`, the
 * directory's deliberate re-pair) a path that would otherwise hand a machine its
 * PREVIOUS owner's phones back: arbitrary alert text and Live Activity frames,
 * plus the ability to re-arm Live Activity tokens against them.
 *
 * So the rows are dropped at both ends of a change of ownership — when the
 * machine is removed from an account (below) and again when the key links to a
 * different account — leaving no window in which a cleared revocation exposes
 * targets the machine no longer has any claim to. Devices only ever enter these
 * tables by registering through the machine, so the new owner's phones come back
 * on their next launch and nothing legitimate is lost.
 *
 * `publish_suppression` goes with them: it is per-machine dedupe state keyed by
 * the device ids that just left, and keeping it would let a stale content hash
 * silently swallow the first publish to a re-registered device.
 */
function legacyMachineDeliveryPurgeStatements(
  env: AttentionRelayEnv,
  machineKey: string,
): D1PreparedStatement[] {
  return [
    env.DB
      .prepare("delete from device_registrations where machine_key = ?")
      .bind(machineKey),
    env.DB
      .prepare("delete from live_activity_tokens where machine_key = ?")
      .bind(machineKey),
    env.DB
      .prepare("delete from publish_suppression where machine_key = ?")
      .bind(machineKey),
  ];
}

/** `attention_revoked_machines.sign_out`: 1 for a removed computer, 2 for a deleted DAEX Cloud computer. Both sign the key out; only the first asks for tokens issued since. */
const SIGNED_OUT = 1;
const SIGNED_OUT_CLOUD = 2;

/**
 * Retire everything one machine owns on an account in a single revision:
 * tombstone + delete its items, drop its presence link, and release the
 * installs it seeded. Removing a machine from the account directory is the
 * caller; the epoch reconcile cannot do this job because it only runs while the
 * machine is still publishing, and a removed machine never publishes again.
 *
 * `revoke` records the removal so the still-signed-in machine cannot publish
 * itself back in — a purge without it (the staleness sweep) leaves the machine
 * free to return on its own. It also drops the machine's legacy delivery rows
 * (see `legacyMachineDeliveryPurgeStatements`): a removal ends this account's
 * relationship with the machine, so the account's phones must stop being
 * reachable through it immediately, not only once something clears the
 * revocation. The staleness sweep passes `revoke: false` precisely because the
 * machine was never removed — it just went quiet — so its own devices stay.
 *
 * `signOut` (the directory's "Remove from account") also marks the key signed
 * out, so the vault, settings and passwords refuse a request naming it in
 * `X-ADE-Machine-Key`, and (unless it was a deleted DAEX Cloud computer,
 * `"cloud"`) ask for a token issued since. A later plain purge never clears the
 * mark; only the directory's re-pair (which deletes the row) does.
 */
async function purgeAccountMachineActivity(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    machineKey: string;
    now: string;
    revoke: boolean;
    signOut?: boolean | "cloud";
  },
): Promise<AccountMachinePurgeResult> {
  const removedItemsRow = await env.DB.prepare(`
    select count(*) as count
    from attention_items
    where user_id = ? and machine_key = ?
  `).bind(args.userId, args.machineKey).first<{ count: number }>();
  const statements: D1PreparedStatement[] = [
    accountMachineActivityTombstoneStatement(env, args),
    env.DB
      .prepare("delete from attention_items where user_id = ? and machine_key = ?")
      .bind(args.userId, args.machineKey),
    env.DB
      .prepare("delete from attention_machine_links where user_id = ? and machine_key = ?")
      .bind(args.userId, args.machineKey),
  ];
  if (args.revoke) {
    statements.push(env.DB.prepare(`
      insert into attention_revoked_machines(user_id, machine_key, revoked_at, sign_out)
      values (?, ?, ?, ?)
      on conflict(user_id, machine_key) do update set
        revoked_at = excluded.revoked_at,
        sign_out = max(attention_revoked_machines.sign_out, excluded.sign_out)
    `).bind(args.userId, args.machineKey, args.now, args.signOut === "cloud" ? SIGNED_OUT_CLOUD : args.signOut ? SIGNED_OUT : 0));
    statements.push(...legacyMachineDeliveryPurgeStatements(env, args.machineKey));
  }
  const revision = await commitAttentionRevision(
    env,
    args.userId,
    statements,
    args.now,
  );

  // Installs this machine seeded are its property: they were imported from the
  // machine's own legacy registrations, so they leave with it. Ownership rows
  // are deactivated rather than dropped so a delayed request from the removed
  // machine cannot reclaim the installation.
  const ownedDevices = await env.DB
    .prepare("select device_id from attention_devices where user_id = ? and source_machine_key = ?")
    .bind(args.userId, args.machineKey)
    .all<{ device_id: string }>();
  for (const device of ownedDevices.results) {
    await deleteAttentionDeviceOwnership(env, args.userId, device.device_id);
  }
  // Devices that stay on the account still show an aggregate that just lost
  // this machine's rows; refresh it in the same request.
  await deliverAccountLiveActivity(env, args.userId);
  return {
    revision,
    removedItems: Number(removedItemsRow?.count ?? 0),
  };
}

/**
 * The refusal for a settings, vault or passwords request from a computer the
 * account removed and signed out, or null. One read of the account's
 * signed-out rows (a range of the primary key; nearly always empty):
 *
 * - `X-ADE-Machine-Key` (sent by DAEX computers) names a removed computer:
 *   `403 machine_signed_out`, which signs that computer out.
 * - The access token was issued before the account's latest removal
 *   (`SIGNED_OUT`): `401 account_token_stale`, with or without the header. A
 *   token renewed since is accepted. The brain, the web client and the iPhone
 *   renew theirs on a 401; the desktop and the CLI send the token the brain
 *   last renewed.
 */
async function refuseSignedOutMachine(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
  tokenIssuedAtMs: number | null,
): Promise<Response | null> {
  const header = request.headers.get("x-ade-machine-key")?.trim() ?? "";
  const machineKey = header && header.length <= 128 ? header : null;
  const row = await env.DB
    .prepare(`
      select
        max(case when machine_key = ? then revoked_at end) as named_revoked_at,
        max(case when sign_out = ${SIGNED_OUT} then revoked_at end) as latest_revoked_at
      from attention_revoked_machines
      where user_id = ? and sign_out > 0
    `)
    .bind(machineKey, userId)
    .first<{ named_revoked_at: string | null; latest_revoked_at: string | null }>();
  if (row?.named_revoked_at) {
    const revokedAt = Date.parse(row.named_revoked_at);
    return json({
      ok: false,
      error: "This computer was removed from your account and signed out. Sign in again to use it.",
      code: "machine_signed_out",
      revokedAt: Number.isFinite(revokedAt) ? revokedAt : null,
    }, { status: 403 });
  }
  const latestRemovalMs = row?.latest_revoked_at ? Date.parse(row.latest_revoked_at) : Number.NaN;
  if (!Number.isFinite(latestRemovalMs)) return null;
  // `iat` is whole seconds: a token from the removal's own second passes.
  if (tokenIssuedAtMs !== null && tokenIssuedAtMs + 1000 > latestRemovalMs) return null;
  return json({
    ok: false,
    error: "account token rejected",
    code: "account_token_stale",
    recovery: "Refresh the DAEX account session and try again.",
  }, { status: 401 });
}

async function accountMachineRevokedAt(
  env: AttentionRelayEnv,
  userId: string,
  machineKey: string,
): Promise<string | null> {
  const row = await env.DB
    .prepare(`
      select revoked_at
      from attention_revoked_machines
      where user_id = ? and machine_key = ?
      limit 1
    `)
    .bind(userId, machineKey)
    .first<{ revoked_at: string }>();
  return row?.revoked_at ?? null;
}

/**
 * Revocation lookup for the LEGACY machine-signed routes (`/machines/<key>/…`),
 * which authenticate a machine signature and carry no account id at all.
 *
 * `attention_revoked_machines` is keyed `(user_id, machine_key)`, so this asks a
 * deliberately different question than `accountMachineRevokedAt`: REVOKED ON ANY
 * ACCOUNT BLOCKS THE MACHINE KEY. Two reasons that is the right default here:
 *
 * 1. A machine key is machine identity, not account identity — it is minted per
 *    install and signs with a per-machine secret. "Some account de-authorized
 *    this physical machine" is therefore a statement about the machine.
 * 2. This is a de-authorization path. Over-blocking costs a re-pair (which the
 *    directory performs, clearing the row); under-blocking means a removed,
 *    stolen, or sold machine running an older or modified binary keeps pushing
 *    alerts and Live Activity frames to the owner's phone.
 *
 * Two paths clear a row so this never becomes a permanent brick:
 * `handleAccountMachinePairingRestore` (the directory's deliberate re-pair, for
 * the same account) and `linkMachineToAccount` (a completed ownership transfer,
 * which clears every account other than the one now publishing).
 *
 * Neither clear can reopen a channel to an account that lost the machine:
 * `legacyMachineDeliveryPurgeStatements` drops this machine key's
 * `device_registrations` / `live_activity_tokens` when it is removed from an
 * account and again, atomically with the clear, when it links to a different
 * one. This gate therefore blocks a de-authorized machine, and the purge makes
 * sure that even after the gate legitimately opens there is nothing of the
 * previous owner's left to deliver to.
 *
 * Cost is one indexed point lookup against a table that only ever holds removed
 * machines (see migration 0007 for the machine_key index).
 */
export async function machineKeyRevokedAt(
  env: AttentionRelayEnv,
  machineKey: string,
): Promise<string | null> {
  const row = await env.DB
    .prepare(`
      select revoked_at
      from attention_revoked_machines
      where machine_key = ?
      order by revoked_at desc
      limit 1
    `)
    .bind(machineKey)
    .first<{ revoked_at: string }>();
  return row?.revoked_at ?? null;
}

async function enforceActivityAccountItemCap(
  env: AttentionRelayEnv,
  userId: string,
  now: string,
): Promise<{ itemsTruncated: boolean; revision: number | null }> {
  const countRow = await env.DB.prepare(`
    select count(*) as count
    from attention_items
    where user_id = ?
  `).bind(userId).first<{ count: number }>();
  const overflow = Math.max(
    0,
    Number(countRow?.count ?? 0) - MAX_ACCOUNT_ATTENTION_ITEMS,
  );
  if (overflow === 0) return { itemsTruncated: false, revision: null };

  const evictionEligibleCountRow = await env.DB.prepare(`
    select count(*) as count
    from attention_items
    where user_id = ?
      and (activity_tier = 'idle' or activity_tier is null)
  `).bind(userId).first<{ count: number }>();
  const rowsToRemove = Math.min(
    overflow,
    Number(evictionEligibleCountRow?.count ?? 0),
  );
  if (rowsToRemove === 0) return { itemsTruncated: true, revision: null };

  const revision = await commitAttentionRevision(env, userId, [
    env.DB.prepare(`
      insert into attention_tombstones(
        user_id, item_id, source_revision, account_revision, revivable, deleted_at
      )
      select user_id, item_id, source_revision,
        (select revision from attention_revisions where user_id = ?), 0, ?
      from attention_items
      where user_id = ?
        and (activity_tier = 'idle' or activity_tier is null)
      order by case when activity_tier = 'idle' then 0 else 1 end,
        updated_at asc
      limit ?
      on conflict(user_id, item_id) do update set
        source_revision = excluded.source_revision,
        account_revision = excluded.account_revision,
        revivable = 0,
        deleted_at = excluded.deleted_at
      where excluded.source_revision >= attention_tombstones.source_revision
    `).bind(userId, now, userId, rowsToRemove),
    env.DB.prepare(`
      delete from attention_items
      where user_id = ? and item_id in (
        select item_id
        from attention_items
        where user_id = ?
          and (activity_tier = 'idle' or activity_tier is null)
        order by case when activity_tier = 'idle' then 0 else 1 end,
          updated_at asc
        limit ?
      )
    `).bind(userId, userId, rowsToRemove),
  ], now);
  return { itemsTruncated: true, revision };
}

type ScopedDeliveryPreferences = Record<string, unknown> & {
  quietHoursWindows: Record<string, unknown>[];
};

/**
 * One device's effective delivery preferences: the registration defaults, then
 * the account, then the project and machine scopes, then an explicit device
 * override. A scope that is absent (a custom notification has no project)
 * contributes nothing.
 *
 * Event policies merge per event: a project that sets one event to Notify
 * keeps the account's choice for every other event. A project is looked up by
 * its settings key first (its repository, what Settings writes), then by its
 * folder's canonical id and the publishing machine's own id. Mirrors `resolveAttentionScope` in the desktop
 * shared types.
 */
export function resolveScopedDeliveryPreferences(
  device: Pick<AttentionDeviceRow, "device_id" | "preferences_json">,
  scope: { projectIds?: readonly (string | null | undefined)[]; machineKey?: string | null },
  preferences: Record<string, unknown>,
): ScopedDeliveryPreferences {
  const registered = readPreferences(device.preferences_json);
  const account = isRecord(preferences.account) ? preferences.account : {};
  const projects = isRecord(preferences.projects) ? preferences.projects : {};
  const projectLayers: Record<string, unknown>[] = [];
  const seenProjects = new Set<string>();
  for (const projectId of scope.projectIds ?? []) {
    if (!projectId || seenProjects.has(projectId)) continue;
    seenProjects.add(projectId);
    if (isRecord(projects[projectId])) projectLayers.push(projects[projectId] as Record<string, unknown>);
  }
  const machines = isRecord(preferences.machines) ? preferences.machines : {};
  const machine = scope.machineKey && isRecord(machines[scope.machineKey])
    ? machines[scope.machineKey] as Record<string, unknown>
    : {};
  const devices = isRecord(preferences.devices) ? preferences.devices : {};
  const explicitDevice = isRecord(devices[device.device_id])
    ? devices[device.device_id] as Record<string, unknown>
    : {};
  projectLayers.reverse();
  const scopeLayers = [...projectLayers, machine, explicitDevice];
  const layers = [registered, account, ...scopeLayers];
  const merged: Record<string, unknown> = Object.assign({}, ...layers);
  // A "notify" the account saved under the version-1 defaults was that
  // default, not a choice (`effectiveEventPolicy`). Settle it on the account's
  // own layers here, so a Notify the user picked for a project, machine or
  // phone is never mistaken for it.
  const accountDefaultsVersion = Number(account.eventPolicyDefaultsVersion ?? registered.eventPolicyDefaultsVersion);
  const accountUnderOldDefaults = !Number.isFinite(accountDefaultsVersion) || accountDefaultsVersion < 2;
  const accountPolicies = (layer: Record<string, unknown>): Record<string, unknown> => {
    if (!isRecord(layer.eventPolicies)) return {};
    if (!accountUnderOldDefaults) return layer.eventPolicies;
    const policies = { ...layer.eventPolicies };
    for (const kind of EVENTS_DEMOTED_IN_POLICY_DEFAULTS_V2) {
      if (policies[kind] === "notify") delete policies[kind];
    }
    return policies;
  };
  merged.eventPolicies = Object.assign(
    {},
    accountPolicies(registered),
    accountPolicies(account),
    ...scopeLayers.map((layer) => (isRecord(layer.eventPolicies) ? layer.eventPolicies : {})),
  );
  merged.eventPolicyDefaultsVersion = CURRENT_EVENT_POLICY_DEFAULTS_VERSION;
  // Notifications off is a veto, not a default a later scope can undo. Older
  // phone builds write their own switch into the device override on every
  // sync, so with last-wins a phone left on ignored the account's "Phone
  // notifications" switch and every muted machine.
  if (explicitDevice.deviceDeliveryEnabled === false
    || layers.some((layer) => layer.notificationsEnabled === false)) {
    merged.notificationsEnabled = false;
  }
  // Registration supplies the same phone's fallback window. An explicit
  // phone window replaces it, while account, project and machine windows
  // still apply independently.
  const deviceWindow = explicitDevice.quietHours !== undefined
    ? explicitDevice.quietHours
    : registered.quietHours;
  const deviceWindowEnabled = explicitDevice.quietHoursEnabled
    ?? (explicitDevice.quietHours === undefined ? registered.quietHoursEnabled : undefined);
  const quietHoursWindows = [account, ...projectLayers, machine].flatMap((layer) =>
    layer.quietHoursEnabled !== false && isRecord(layer.quietHours) ? [layer.quietHours] : [],
  );
  if (deviceWindowEnabled !== false && isRecord(deviceWindow)) quietHoursWindows.push(deviceWindow);
  return { ...merged, quietHoursWindows };
}

function resolveActivityDeliveryPreferences(
  device: AttentionDeviceRow,
  item: ParsedAttentionItem,
  preferences: Record<string, unknown>,
): ScopedDeliveryPreferences {
  return resolveScopedDeliveryPreferences(
    device,
    {
      projectIds: [
        requiredString(item.project.settingsKey),
        requiredString(item.project.canonicalId),
        item.project.projectId,
      ],
      machineKey: item.machine.machineKey,
    },
    preferences,
  );
}

/**
 * Every session this device must stay quiet about. A mute is a statement about
 * the chat, not about one phone, so the account list (what every client writes
 * now) always applies; a device's own list (what older phones wrote) and its
 * registration-time list only add to it. They used to replace it, so a chat
 * muted on the desktop still buzzed a phone that had muted anything at all.
 */
function resolvedMutedSessionIds(
  device: AttentionDeviceRow,
  preferences: Record<string, unknown>,
  devicePreferences: Record<string, unknown>,
): string[] {
  const explicitDevice = isRecord(devicePreferences[device.device_id])
    ? devicePreferences[device.device_id] as Record<string, unknown>
    : {};
  const muted: string[] = [];
  for (const list of [
    preferences.mutedSessionIds,
    explicitDevice.mutedSessionIds,
    readPreferences(device.preferences_json).mutedSessionIds,
  ]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry === "string" && entry) muted.push(entry);
    }
  }
  return muted;
}

function quietWindowActive(raw: Record<string, unknown>, nowMs: number): boolean {
  if (raw.enabled === false) return false;

  let startMinute = Number(raw.startMinute);
  let endMinute = Number(raw.endMinute);
  if (!Number.isInteger(startMinute) || !Number.isInteger(endMinute)) {
    const parseClock = (value: unknown): number | null => {
      if (typeof value !== "string") return null;
      const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
      if (!match) return null;
      const hour = Number(match[1]);
      const minute = Number(match[2]);
      if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
      return hour * 60 + minute;
    };
    const parsedStart = parseClock(raw.start);
    const parsedEnd = parseClock(raw.end);
    if (parsedStart === null || parsedEnd === null) return false;
    startMinute = parsedStart;
    endMinute = parsedEnd;
  }
  if (
    startMinute < 0
    || startMinute >= 24 * 60
    || endMinute < 0
    || endMinute >= 24 * 60
    || startMinute === endMinute
  ) {
    return false;
  }
  const timeZone = requiredString(raw.timeZone ?? raw.timezone, 120) ?? "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(nowMs));
    const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0) % 24;
    const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
    const current = hour * 60 + minute;
    return startMinute < endMinute
      ? current >= startMinute && current < endMinute
      : current >= startMinute || current < endMinute;
  } catch {
    return false;
  }
}

/**
 * Alerts about one chat stack together in Notification Center, whichever item
 * raised them (its needs-you alert and the messages its agent sent).
 */
function alertThreadId(item: ParsedAttentionItem): string {
  const sessionId = itemSessionId(item);
  return sessionId ? `session:${sessionId}` : item.id;
}

function itemSessionId(item: ParsedAttentionItem): string | null {
  return item.destination.kind === "session"
    ? requiredString(item.destination.sessionId)
    : null;
}

function stringListIncludes(value: unknown, target: string | null): boolean {
  if (!target || !Array.isArray(value)) return false;
  return value.some((entry) => typeof entry === "string" && entry === target);
}

/**
 * What the user's computers reported in the last presence window. Any client
 * that is not a phone counts: a Windows or Linux desktop reports platform
 * `unknown` and a browser `web`, and counting only `macOS` meant the phone
 * never waited for a Windows desktop.
 *
 * `attended` is "someone has ADE in front of them right now" (a foreground
 * window). While it holds, phone alerts wait out the desktop-first delay; an
 * alert still unseen afterwards goes out on the next machine heartbeat.
 *
 * `userActive` is "someone is using one of these computers right now": the
 * desktop app reports the OS input clock (input in the last 2 minutes, screen
 * not locked, machine awake). That computer shows its own system notification,
 * so the phone stays quiet for as long as it holds, not just for the delay. A
 * computer that reports itself idle, locked or asleep does not count as
 * attended even with ADE in front. Older desktops and the web client send no
 * `userActive` and keep the timed hold.
 */
async function recentDesktopAttention(
  env: AttentionRelayEnv,
  userId: string,
  nowMs: number,
): Promise<{ visibleItemIds: Set<string>; attended: boolean; userActive: boolean }> {
  const cutoff = new Date(nowMs - DESKTOP_PRESENCE_WINDOW_MS).toISOString();
  const rows = await env.DB.prepare(`
    select payload_json
    from attention_presence
    where user_id = ? and observed_at >= ?
  `).bind(userId, cutoff).all<{ payload_json: string }>();
  const visibleItemIds = new Set<string>();
  let attended = false;
  let userActive = false;
  for (const row of rows.results) {
    const presence = readPreferences(row.payload_json);
    if (presence.platform === "iOS") continue;
    if (presence.userActive === false) continue;
    if (presence.userActive === true) userActive = true;
    if (presence.appForeground === true) attended = true;
    if (presence.ambientSurfaceVisible !== true) continue;
    if (!Array.isArray(presence.visibleItemIds)) continue;
    for (const itemId of presence.visibleItemIds) {
      if (typeof itemId === "string" && itemId.trim()) visibleItemIds.add(itemId);
    }
  }
  return { visibleItemIds, attended, userActive };
}

async function claimAttentionNotificationDelivery(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    itemId: string;
    deviceId: string;
    receiptState: string;
  },
): Promise<string | null> {
  const claimState = `pending:${args.receiptState}`;
  const claimNowMs = Date.now();
  const claim = `${new Date(claimNowMs).toISOString()}|${crypto.randomUUID()}`;
  const staleBefore = new Date(
    claimNowMs - NOTIFICATION_DELIVERY_CLAIM_TTL_MS,
  ).toISOString();
  const row = await env.DB.prepare(`
    insert into attention_delivery_receipts(
      user_id, item_id, device_id, state, delivered_at
    ) values (?, ?, ?, ?, ?)
    on conflict(user_id, item_id, device_id, state) do update set
      delivered_at = excluded.delivered_at
    where substr(attention_delivery_receipts.delivered_at, 1, 24) <= ?
    returning delivered_at
  `).bind(
    args.userId,
    args.itemId,
    args.deviceId,
    claimState,
    claim,
    staleBefore,
  ).first<{ delivered_at: string }>();
  return row?.delivered_at === claim ? claim : null;
}

async function releaseAttentionNotificationDelivery(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    itemId: string;
    deviceId: string;
    receiptState: string;
    claim: string;
  },
): Promise<void> {
  await env.DB.prepare(`
    delete from attention_delivery_receipts
    where user_id = ? and item_id = ? and device_id = ?
      and state = ? and delivered_at = ?
  `).bind(
    args.userId,
    args.itemId,
    args.deviceId,
    `pending:${args.receiptState}`,
    args.claim,
  ).run();
}

async function deliverAttentionNotifications(
  env: AttentionRelayEnv,
  userId: string,
  items: ParsedAttentionItem[],
  sendPush: typeof sendApnsPush = sendApnsPush,
): Promise<void> {
  const config = apnsConfig(env);
  if (!config || items.length === 0) return;
  const nowMs = Date.now();
  // Filter alert-eligible items before querying D1: idle heartbeats carry
  // only idle/stale/aged items and should not incur 3 D1 reads per 30s beat.
  const eligibleItems: Array<{ item: ParsedAttentionItem; alertAt: number }> = [];
  for (const item of items) {
    if (item.activityTier === "idle" || item.phase === "stale") continue;
    const alertAt = Date.parse(item.activityTier === "signal" ? item.updatedAt : item.statusSince ?? item.updatedAt);
    if (nowMs - alertAt > MAX_ALERT_AGE_MS) continue;
    eligibleItems.push({ item, alertAt });
  }
  if (eligibleItems.length === 0) return;
  const [devicesResult, preferencesRow] = await Promise.all([
    env.DB.prepare(`
      select device_id, apns_token, bundle_id, aps_environment, preferences_json
      from attention_devices
      where user_id = ? and apns_token is not null and lease_expires_at > ?
    `).bind(userId, new Date(nowMs).toISOString()).all<AttentionDeviceRow>(),
    env.DB
      .prepare("select payload_json from attention_preferences where user_id = ? limit 1")
      .bind(userId)
      .first<{ payload_json: string }>(),
  ]);
  const devices = devicesResult.results;
  if (devices.length === 0) return;

  const preferences = readPreferences(preferencesRow?.payload_json);
  const accountPreferences = isRecord(preferences.account) ? preferences.account : {};
  const devicePreferences = isRecord(preferences.devices) ? preferences.devices : {};
  const desktop = await recentDesktopAttention(env, userId, nowMs);
  const desktopFirstEnabled = preferenceBoolean(
    {},
    accountPreferences,
    "desktopFirstEnabled",
    true,
  );
  const desktopFirstDelayMs = desktopEscalationDelayMs(accountPreferences);
  let notificationAttempts = 0;

  for (const { item, alertAt } of eligibleItems) {
    // Preview updates must not turn an old ambient event into a new alert.
    // Give the computer the first chance: while someone is using one of the
    // user's computers, the phone waits until they stop (idle, locked,
    // asleep). Otherwise, while ADE is in front of the user (a foreground
    // window), or a visible Activity surface already shows this exact item,
    // the phone waits out the desktop-first delay. The machine heartbeat
    // republishes every 30s; an item still unseen then escalates to the phone.
    if (
      desktopFirstEnabled
      && (
        desktop.userActive
        || (
          (desktop.attended || desktop.visibleItemIds.has(item.id))
          && nowMs - alertAt < desktopFirstDelayMs
        )
      )
    ) {
      continue;
    }

    const eligibleDevices = devices.flatMap((device) => {
      if (!device.apns_token) return [];
      const override = resolveActivityDeliveryPreferences(
        device,
        item,
        preferences,
      );
      const eventPolicies = isRecord(override.eventPolicies)
        ? override.eventPolicies
        : {};
      // A message is a push the user asked an agent for, so its event
      // ("Messages from agents") notifies unless the user turned it down.
      const policy = effectiveEventPolicy(item.eventKind, eventPolicies, override);
      if (policy !== "notify") return [];
      const notificationsEnabled = preferenceBoolean(
        override,
        {},
        "notificationsEnabled",
        typeof override.enabled === "boolean" ? override.enabled : true,
      );
      if (
        !notificationsEnabled
        || override.quietHoursWindows.some((window) => quietWindowActive(window, nowMs))
        || stringListIncludes(
          resolvedMutedSessionIds(device, preferences, devicePreferences),
          itemSessionId(item),
        )
      ) {
        return [];
      }
      return [{ device, override, apnsToken: device.apns_token }];
    });
    if (eligibleDevices.length === 0) continue;
    const current = await env.DB
      .prepare(`
        select source_revision, fingerprint,
          coalesce(alert_fingerprint, fingerprint) as alert_fingerprint,
          seen_at, dismissed_at
        from attention_items
        where user_id = ? and item_id = ?
        limit 1
      `)
      .bind(userId, item.id)
      .first<{
        source_revision: number;
        fingerprint: string;
        alert_fingerprint: string;
        seen_at: string | null;
        dismissed_at: string | null;
      }>();
    // The atomic publish may intentionally reject a stale item or an item
    // blocked by a sealed tombstone. Only the exact row that committed is
    // eligible to notify; otherwise an ignored inbound payload could still
    // produce a phone alert.
    if (
      !current
      || Number(current.source_revision) !== item.revision
      || current.fingerprint !== item.contentFingerprint
      || current.alert_fingerprint !== item.alertFingerprint
      || current.seen_at
      || current.dismissed_at
    ) {
      continue;
    }

    const deepLink = deepLinkForItem(item);
    for (const { device, override, apnsToken } of eligibleDevices) {
      if (notificationAttempts >= MAX_NOTIFICATION_ATTEMPTS_PER_PUBLISH) return;
      const receiptState = `alert:${item.alertFingerprint.slice(0, 48)}`;
      const existing = await env.DB.prepare(`
        select 1 as found from (
          select 1
          from attention_delivery_receipts
          where user_id = ? and item_id = ? and device_id = ? and state = ?
          union all
          select 1
          from attention_alert_log
          where user_id = ? and alert_fingerprint = ? and device_id = ?
        )
        limit 1
      `).bind(
        userId,
        item.id,
        device.device_id,
        receiptState,
        userId,
        item.alertFingerprint,
        device.device_id,
      ).first<{ found: number }>();
      if (existing?.found) continue;
      const deliveryClaim = await claimAttentionNotificationDelivery(env, {
        userId,
        itemId: item.id,
        deviceId: device.device_id,
        receiptState,
      });
      if (!deliveryClaim) continue;

      const hideDetails = preferenceBoolean(override, accountPreferences, "hideDetails", false);
      const soundsEnabled = preferenceBoolean(override, accountPreferences, "soundsEnabled", false);
      const copy = attentionAlertCopy(item, hideDetails);
      const approvalCategory = item.kind === "agent"
        && Array.isArray(item.actions)
        && item.actions.some((action) => isRecord(action) && action.kind === "approve")
        && item.actions.some((action) => isRecord(action) && action.kind === "deny");
      let result: ApnsSendResult;
      try {
        result = await sendPush(config, {
          environment: device.aps_environment as ApnsEnvironment,
          deviceToken: apnsToken,
          topic: device.bundle_id || env.APNS_DEFAULT_TOPIC?.trim() || "",
          pushType: "alert",
          priority: 10,
          expiration: Math.floor(nowMs / 1_000) + 24 * 60 * 60,
          collapseId: item.id,
          payload: {
            aps: {
              alert: {
                title: copy.title,
                ...(copy.body ? { body: copy.body } : {}),
              },
              // Approve and Deny on the banner. The payload's
              // `accountMachineKey` tells the phone which machine to answer.
              ...(approvalCategory ? { category: "ADE_APPROVAL" } : {}),
              ...(soundsEnabled ? { sound: "default" } : {}),
              // Wakes the app for a background snapshot refresh alongside the
              // visible alert; foreground polling remains the guaranteed path.
              "content-available": 1,
              "thread-id": alertThreadId(item),
              "interruption-level": item.eventKind === "agent_needs_you"
                ? "time-sensitive"
                : "active",
            },
            ...attentionAlertRoutingPayload(item, deepLink),
          },
        });
      } catch (error) {
        notificationAttempts += 1;
        await releaseAttentionNotificationDelivery(env, {
          userId,
          itemId: item.id,
          deviceId: device.device_id,
          receiptState,
          claim: deliveryClaim,
        });
        logAttentionDeliveryError("notification", device.device_id, error);
        continue;
      }
      notificationAttempts += 1;
      if (result.ok) {
        await env.DB.batch([
          env.DB.prepare(`
            insert into attention_delivery_receipts(
              user_id, item_id, device_id, state, delivered_at
            )
            values (?, ?, ?, ?, ?)
            on conflict(user_id, item_id, device_id, state) do nothing
          `).bind(
            userId,
            item.id,
            device.device_id,
            receiptState,
            new Date(nowMs).toISOString(),
          ),
          env.DB.prepare(`
            insert into attention_alert_log(
              user_id, alert_fingerprint, device_id, delivered_at
            ) values (?, ?, ?, ?)
            on conflict(user_id, alert_fingerprint, device_id) do nothing
          `).bind(
            userId,
            item.alertFingerprint,
            device.device_id,
            new Date(nowMs).toISOString(),
          ),
          env.DB.prepare(`
            delete from attention_delivery_receipts
            where user_id = ? and item_id = ? and device_id = ?
              and state = ? and delivered_at = ?
          `).bind(
            userId,
            item.id,
            device.device_id,
            `pending:${receiptState}`,
            deliveryClaim,
          ),
        ]);
      } else {
        await releaseAttentionNotificationDelivery(env, {
          userId,
          itemId: item.id,
          deviceId: device.device_id,
          receiptState,
          claim: deliveryClaim,
        });
      }
      if (!result.ok && result.tokenInvalid) {
        await env.DB.prepare(`
          update attention_devices
          set apns_token = null, updated_at = ?
          where user_id = ? and device_id = ? and apns_token = ?
        `).bind(
          new Date(nowMs).toISOString(),
          userId,
          device.device_id,
          device.apns_token,
        ).run();
      }
    }
  }
}

/** The longest title or body a push shows. Longer text is cut with "…". */
const ALERT_LINE_MAX = 64;

const ALERT_STATE_LABEL: Record<string, string> = {
  agent_needs_you: "Needs you",
  agent_failed: "Failed",
  agent_completed: "Done",
  agent_running: "Working",
  pr_checks_failing: "Checks failing",
  pr_review_requested: "Review requested",
  pr_changes_requested: "Changes requested",
  pr_merge_ready: "Ready to merge",
  pr_merged: "Merged",
  pr_opened: "Opened",
  pr_closed: "Closed",
};

function alertLine(value: unknown, max = ALERT_LINE_MAX): string | null {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * A push is two short lines: what it is about, and its state and where.
 *
 *   Agent:  "Provider SDK inventory review"  /  "Needs you · ADE · Mac Studio"
 *   PR:     "#1514 Keep Cloudflare under $10"  /  "Checks failing · ADE"
 *
 * Agent text (the preview) never goes in a push: it is a paragraph nobody reads
 * on a lock screen, and the row it opens shows it in full. With hide-details on,
 * the title is the state alone and nothing else is named.
 */
function attentionAlertCopy(
  item: ParsedAttentionItem,
  hideDetails: boolean,
): { title: string; body: string | null } {
  if (item.kind === "message") {
    // The agent wrote this because the user asked to be told, so the push
    // carries its words. Hide previews keeps the title only, like `ade notify`.
    const title = alertLine(item.title) ?? "DAEX";
    const body = alertLine(item.preview, CUSTOM_NOTIFICATION_BODY_MAX);
    return { title, body: hideDetails || !body || body === title ? null : body };
  }
  const state = ALERT_STATE_LABEL[item.eventKind] ?? "Update";
  if (hideDetails) {
    return {
      title: item.kind === "pull_request" ? `Pull request: ${state}` : `Agent: ${state}`,
      body: null,
    };
  }
  const project = alertLine(item.project?.name);
  const machine = alertLine(item.machine?.name);
  if (item.kind === "pull_request") {
    const number = isRecord(item.destination) ? Number(item.destination.number) : Number.NaN;
    const prTitle = alertLine(item.preview);
    const title = Number.isSafeInteger(number) && number > 0
      ? alertLine(prTitle ? `#${number} ${prTitle}` : `Pull request #${number}`)
      : alertLine(item.title);
    return {
      title: title ?? "Pull request",
      body: alertLine([state, project].filter(Boolean).join(" · ")),
    };
  }
  return {
    title: alertLine(item.title) ?? "DAEX agent",
    body: alertLine([state, project, machine].filter(Boolean).join(" · ")),
  };
}

/** Length-independent comparison so a wrong secret leaks no timing signal. */
function secretsMatch(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  let difference = leftBytes.length ^ rightBytes.length;
  const length = Math.max(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return difference === 0;
}

/**
 * Prove a request came from the account-directory worker, not merely from
 * something holding a valid account token.
 *
 * The revocation design (migrations 0004/0006) rests on one fact: A REMOVED
 * MACHINE KEEPS A VALID ACCOUNT TOKEN until the user signs it out. Every other
 * account route is safe under that assumption because a user token can only
 * ever act on the user's own data. The re-pair route is not: it CLEARS a
 * revocation, so a bearer token is exactly the credential the attacker already
 * has. Without this gate a removed, stolen, or sold machine POSTs its own
 * `/pairing`, un-revokes itself, and resumes publishing agent titles and
 * previews into the account feed — while the directory roster row stays deleted
 * so the user never sees it listed.
 *
 * A shared secret header is the only provenance the relay can actually verify.
 * A Cloudflare service binding leaves no attestable marker on the inbound
 * request (nothing distinguishes it from a public-edge call), so the binding is
 * a transport choice on the directory side; the directory sends this header
 * over either transport. Unset secret fails closed with 503, never open.
 */
export function assertDirectoryProvenance(
  request: Request,
  env: AttentionRelayEnv,
): { ok: true } | { response: Response } {
  const expected = env.DIRECTORY_AUTH_SECRET?.trim();
  if (!expected) {
    return {
      response: json({
        ok: false,
        error: "directory authentication unavailable",
        code: "directory_auth_unavailable",
        recovery: "DIRECTORY_AUTH_SECRET must be configured on the relay by the DAEX service owner.",
      }, { status: 503 }),
    };
  }
  const presented = request.headers.get("x-ade-directory-auth")?.trim();
  if (!presented || !secretsMatch(presented, expected)) {
    return {
      response: json({
        ok: false,
        error: "directory provenance required",
        code: "directory_auth_required",
        recovery: "Pair this machine from DAEX's account settings; a machine cannot restore its own pairing.",
      }, { status: 403 }),
    };
  }
  return { ok: true };
}

async function authorizedUser(
  request: Request,
  env: AttentionRelayEnv,
): Promise<AttentionBearer | { response: Response }> {
  const configuration = inspectAttentionAuthConfiguration(env);
  if (!configuration.configured) {
    return {
      response: json(
        {
          ok: false,
          error: "account authentication unavailable",
          code: "account_auth_unavailable",
          recovery: "Relay authentication must be configured by the DAEX service owner.",
        },
        { status: 503 },
      ),
    };
  }
  let bearer: AttentionBearer | null;
  try {
    bearer = await verifyAttentionBearerToken(request, env);
  } catch (error) {
    if (error instanceof AttentionAuthVerificationUnavailableError) {
      return {
        response: json(
          {
            ok: false,
            error: "account authentication unavailable",
            code: "account_auth_unavailable",
            recovery: "DAEX's account verifier is temporarily unreachable. Retry shortly.",
          },
          { status: 503 },
        ),
      };
    }
    throw error;
  }
  return bearer
    ? bearer
    : {
        response: json(
          {
            ok: false,
            error: "account token rejected",
            code: "account_token_rejected",
            recovery: "Refresh the DAEX account session and try again.",
          },
          { status: 401 },
        ),
      };
}

function parseAttentionItem(value: unknown, machineKey: string): ParsedAttentionItem | null {
  if (!isRecord(value) || value.contractVersion !== 1) return null;
  const id = requiredString(value.id);
  const revision = Number(value.revision);
  const fingerprint = requiredString(value.fingerprint);
  const contentFingerprint = value.contentFingerprint == null
    ? fingerprint
    : requiredString(value.contentFingerprint);
  const alertFingerprint = value.alertFingerprint == null
    ? fingerprint
    : requiredString(value.alertFingerprint);
  const activityTier = value.activityTier == null ? undefined : value.activityTier;
  // Deliberately lenient rather than rejecting: this is an additive field a
  // newer publisher may widen. Anything that is not the single known literal is
  // treated as absent, which degrades to the phase-derived group instead of
  // dropping the whole item.
  const chatActivityMode = value.chatActivityMode === "planning" ? "planning" : undefined;
  // Same leniency: an unknown column degrades to the phase-derived one.
  const boardColumn = value.kind === "agent" && isActivityBoardColumn(value.boardColumn)
    ? value.boardColumn
    : undefined;
  const waitingReason = boardColumn === "waiting" && isActivityWaitingReason(value.waitingReason)
    ? value.waitingReason
    : undefined;
  const kind = value.kind;
  const eventKind = requiredString(value.eventKind, 64);
  const phase = requiredString(value.phase, 64);
  const title = boundedText(value.title, MAX_TITLE_LENGTH);
  const preview = boundedText(value.preview, MAX_PREVIEW_LENGTH);
  const privacyPreview = boundedText(value.privacyPreview, MAX_PREVIEW_LENGTH);
  const updatedAt = optionalIsoDate(value.updatedAt);
  const occurredAt = optionalIsoDate(value.occurredAt);
  const statusSince = optionalIsoDate(value.statusSince);
  const expiresAt = optionalIsoDate(value.expiresAt);
  if (
    !id
    || !Number.isSafeInteger(revision)
    || revision < 0
    || !fingerprint
    || !contentFingerprint
    || !alertFingerprint
    || (
      activityTier !== undefined
      && activityTier !== "signal"
      && activityTier !== "ambient"
      && activityTier !== "idle"
    )
    || (kind !== "agent" && kind !== "pull_request" && kind !== "message")
    || !eventKind
    || !EVENT_KINDS.has(eventKind)
    || (kind === "agent" && (!eventKind.startsWith("agent_") || eventKind === "agent_message"))
    || (kind === "pull_request" && !eventKind.startsWith("pr_"))
    || (kind === "message" && eventKind !== "agent_message")
    || !phase
    || !PHASES.has(phase)
    || !title
    || !preview
    || !privacyPreview
    || !updatedAt
    || !occurredAt
    || statusSince === undefined
    || expiresAt === undefined
    || !isRecord(value.machine)
    || requiredString(value.machine.machineKey) !== machineKey
  ) {
    return null;
  }
  const expectedIdPrefix = kind === "agent"
    ? `agent:${machineKey}:`
    : kind === "message"
      ? `message:${machineKey}:`
      : `pull-request:${machineKey}:`;
  if (!id.startsWith(expectedIdPrefix)) return null;
  const machineName = boundedText(value.machine.name, 120);
  const accountMachineKey = value.machine.accountMachineKey == null
    ? null
    : requiredString(value.machine.accountMachineKey, 128);
  const deviceId = value.machine.deviceId == null
    ? null
    : requiredString(value.machine.deviceId, 128);
  if (
    (accountMachineKey !== null && !/^[a-f0-9]{32,64}$/i.test(accountMachineKey))
    || (value.machine.deviceId != null && !deviceId)
  ) {
    return null;
  }
  if (!machineName || !isRecord(value.project) || !isRecord(value.destination)) return null;

  const projectId = requiredString(value.project.projectId);
  const projectName = boundedText(value.project.name, 160);
  const rootPath = value.project.rootPath == null
    ? null
    : boundedText(value.project.rootPath, 1_000);
  // Absent is normal (older publisher); present-but-unusable is dropped rather
  // than rejecting the item, because the reader already falls back to rootPath.
  const canonicalId = value.project.canonicalId == null
    ? null
    : requiredString(value.project.canonicalId);
  // The key project notification settings use; dropped like canonicalId when unusable.
  const settingsKey = value.project.settingsKey == null
    ? null
    : requiredString(value.project.settingsKey, 128);
  if (!projectId || !projectName || (value.project.rootPath != null && !rootPath)) return null;

  let destination: Record<string, unknown>;
  if (kind === "agent" || kind === "message") {
    const sessionId = requiredString(value.destination.sessionId);
    const itemId = value.destination.itemId == null
      ? null
      : requiredString(value.destination.itemId);
    const eventId = value.destination.eventId == null
      ? null
      : requiredString(value.destination.eventId);
    if (
      value.destination.kind !== "session"
      || !sessionId
      || (value.destination.itemId != null && !itemId)
      || (value.destination.eventId != null && !eventId)
    ) {
      return null;
    }
    destination = { kind: "session", sessionId, itemId, eventId };
  } else {
    const number = Number(value.destination.number);
    const prId = value.destination.prId == null
      ? null
      : requiredString(value.destination.prId);
    const repoOwner = value.destination.repoOwner == null
      ? null
      : requiredString(value.destination.repoOwner);
    const repoName = value.destination.repoName == null
      ? null
      : requiredString(value.destination.repoName);
    const tab = requiredString(value.destination.tab, 32);
    const eventId = value.destination.eventId == null
      ? null
      : requiredString(value.destination.eventId);
    if (
      value.destination.kind !== "pull_request"
      || !Number.isSafeInteger(number)
      || number <= 0
      || !tab
      || !PR_TABS.has(tab)
      || (value.destination.prId != null && !prId)
      || (value.destination.repoOwner != null && !repoOwner)
      || (value.destination.repoName != null && !repoName)
      || (value.destination.eventId != null && !eventId)
    ) {
      return null;
    }
    destination = {
      kind: "pull_request",
      prId,
      repoOwner,
      repoName,
      number,
      tab,
      eventId,
    };
  }

  if (!Array.isArray(value.actions) || value.actions.length > 8) return null;
  const actions = value.actions.map((rawAction) => {
    if (!isRecord(rawAction)) return null;
    const actionId = requiredString(rawAction.id, 64);
    const actionKind = requiredString(rawAction.kind, 64);
    const label = boundedText(rawAction.label, 80);
    if (!actionId || !actionKind || !ACTION_KINDS.has(actionKind) || !label) return null;
    let payload: Record<string, string | number | boolean | null> | undefined;
    if (rawAction.payload !== undefined) {
      if (!isRecord(rawAction.payload) || Object.keys(rawAction.payload).length > 16) return null;
      payload = {};
      for (const [rawKey, rawValue] of Object.entries(rawAction.payload)) {
        const key = requiredString(rawKey, 64);
        if (!key) return null;
        if (typeof rawValue === "string") {
          const text = boundedText(rawValue, MAX_PREVIEW_LENGTH);
          if (!text) return null;
          payload[key] = text;
        } else if (
          rawValue === null
          || typeof rawValue === "boolean"
          || (typeof rawValue === "number" && Number.isFinite(rawValue))
        ) {
          payload[key] = rawValue;
        } else {
          return null;
        }
      }
    }
    return {
      id: actionId,
      kind: actionKind,
      label,
      ...(rawAction.destructive === true ? { destructive: true } : {}),
      ...(payload ? { payload } : {}),
    };
  });
  if (actions.some((action) => action === null)) return null;

  const recentActivity = Array.isArray(value.recentActivity)
    ? value.recentActivity
      .map((entry) => boundedText(entry, MAX_PREVIEW_LENGTH))
      .filter((entry): entry is string => Boolean(entry))
      .slice(0, 5)
    : undefined;
  const detail = value.detail == null ? null : boundedText(value.detail, MAX_DETAIL_LENGTH);
  if (value.detail != null && !detail) return null;
  const planProgress = value.planProgress == null
    ? null
    : isRecord(value.planProgress)
      ? {
          completed: Number(value.planProgress.completed),
          total: Number(value.planProgress.total),
          current: value.planProgress.current == null
            ? null
            : boundedText(value.planProgress.current, MAX_PREVIEW_LENGTH),
        }
      : undefined;
  if (
    planProgress === undefined
    || (
      planProgress !== null
      && (
        !Number.isSafeInteger(planProgress.completed)
        || !Number.isSafeInteger(planProgress.total)
        || planProgress.completed < 0
        || planProgress.total < 0
        || planProgress.total > 10_000
        || planProgress.completed > planProgress.total
        || (value.planProgress != null
          && isRecord(value.planProgress)
          && value.planProgress.current != null
          && !planProgress.current)
      )
    )
  ) {
    return null;
  }
  const laneId = value.laneId == null ? null : requiredString(value.laneId);
  const laneName = value.laneName == null ? null : boundedText(value.laneName, 160);
  const provider = value.provider == null ? null : boundedText(value.provider, 120);
  const model = value.model == null ? null : boundedText(value.model, 160);
  if (
    (value.laneId != null && !laneId)
    || (value.laneName != null && !laneName)
    || (value.provider != null && !provider)
    || (value.model != null && !model)
  ) {
    return null;
  }

  return {
    contractVersion: 1,
    id,
    revision,
    fingerprint: contentFingerprint,
    contentFingerprint,
    alertFingerprint,
    ...(activityTier ? { activityTier } : {}),
    ...(chatActivityMode ? { chatActivityMode } : {}),
    ...(boardColumn ? { boardColumn } : {}),
    ...(waitingReason ? { waitingReason } : {}),
    kind,
    eventKind,
    phase,
    title,
    preview,
    privacyPreview,
    detail,
    recentActivity,
    planProgress,
    laneId,
    laneName,
    provider,
    model,
    destination,
    actions: actions as Array<Record<string, unknown>>,
    updatedAt,
    occurredAt,
    statusSince,
    // Idle roster rows used to have their expiry stripped here, which is how a
    // machine's ambient rows outlived the machine: nothing but that machine's
    // own reconcile could ever remove them. Honor whatever lifetime the
    // publisher stamps — `null` still means "until reconciled".
    expiresAt,
    seenAt: null,
    dismissedAt: null,
    machine: {
      machineKey,
      accountMachineKey,
      deviceId,
      name: machineName,
      online: true,
      lastSeenAt: null,
    },
    project: {
      projectId,
      canonicalId,
      ...(settingsKey ? { settingsKey } : {}),
      name: projectName,
      rootPath,
    },
  } as ParsedAttentionItem;
}

function attentionRevisionBumpStatement(
  env: AttentionRelayEnv,
  userId: string,
  now: string,
): D1PreparedStatement {
  return env.DB.prepare(`
    insert into attention_revisions(user_id, revision, updated_at)
    values (?, 1, ?)
    on conflict(user_id) do update set
      revision = attention_revisions.revision + 1,
      updated_at = excluded.updated_at
    returning revision
  `).bind(userId, now);
}

async function commitAttentionRevision(
  env: AttentionRelayEnv,
  userId: string,
  statements: D1PreparedStatement[],
  now = new Date().toISOString(),
): Promise<number> {
  const [revisionResult, ...mutationResults] = await env.DB.batch<{ revision: number }>([
    attentionRevisionBumpStatement(env, userId, now),
    ...statements,
  ]);
  if (
    !revisionResult?.success
    || mutationResults.some((result) => !result.success)
  ) {
    throw new Error("attention revision transaction failed");
  }
  const revision = Number(revisionResult.results[0]?.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("attention revision transaction did not return a revision");
  }
  return revision;
}

function attentionDeviceOwnershipDeleteStatements(
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
): D1PreparedStatement[] {
  return [
    env.DB
      .prepare("delete from attention_activity_tokens where user_id = ? and device_id = ?")
      .bind(userId, deviceId),
    env.DB
      .prepare("delete from attention_activity_state where user_id = ? and device_id = ?")
      .bind(userId, deviceId),
    env.DB
      .prepare("delete from attention_delivery_receipts where user_id = ? and device_id = ?")
      .bind(userId, deviceId),
    env.DB
      .prepare("delete from attention_presence where user_id = ? and device_id = ?")
      .bind(userId, deviceId),
    env.DB
      .prepare(`
        update attention_device_ownership
        set active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        where user_id = ? and device_id = ?
      `)
      .bind(userId, deviceId),
    env.DB
      .prepare("delete from attention_devices where user_id = ? and device_id = ?")
      .bind(userId, deviceId),
  ];
}

/** Thrown from a prune's change when the document holds no name to remove, so nothing is written. */
const NO_CUSTOM_NAME_TO_FORGET = new Error("no custom name to forget");

/**
 * Removes the name `userId` gave a phone as `deviceId`, once a registration
 * that took the phone from that entry has committed: `customName` goes, and
 * the entry too when the name was all it held; the phone's other overrides
 * stay, as a sign-out leaves them. A document without that name (or without
 * a row at all) is not written. The write stores only while the phone has no
 * current registration on that entry, checked inside the storing statement:
 * a phone that came back and was named again keeps its name, quietly. It
 * never fails the registration: a refused or failed write is logged and the
 * name stays, hidden (the phone is no longer on that entry) and clearable
 * with a `null` PATCH. No Live Activity or other push follows.
 */
async function forgetDeviceCustomName(
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
): Promise<void> {
  // The scope PATCH refuses this id, so it never holds a name.
  if (deviceId === "__proto__") return;
  try {
    // Fast path; the storing statement checks it again.
    if (await attentionDeviceRegistered(env, userId, deviceId)) return;
    const result = await mutateAttentionPreferences(env, userId, (current) => {
      const devices = isRecord(current.devices) ? current.devices : {};
      const entry = Object.prototype.hasOwnProperty.call(devices, deviceId) ? devices[deviceId] : null;
      if (!isRecord(entry) || !Object.prototype.hasOwnProperty.call(entry, "customName")) {
        throw NO_CUSTOM_NAME_TO_FORGET;
      }
      const { customName: _forgotten, ...rest } = entry;
      const nextDevices = { ...devices };
      if (Object.keys(rest).length > 0) nextDevices[deviceId] = rest;
      else delete nextDevices[deviceId];
      return { ...current, devices: nextDevices };
    }, { id: deviceId, registered: false });
    // `deviceMismatch`: the phone is registered there again; its name stays.
    if ("response" in result && !result.deviceMismatch) {
      logDeviceNamePruneFailure(deviceId, `status ${result.response.status}`);
    }
  } catch (error) {
    if (error === NO_CUSTOM_NAME_TO_FORGET) return;
    logDeviceNamePruneFailure(deviceId, error instanceof Error ? error.message : String(error));
  }
}

/** A recoverable prune failure, logged like a delivery error: no name, no token, the id's tail. */
function logDeviceNamePruneFailure(deviceId: string, reason: string): void {
  try {
    console.warn(JSON.stringify({
      ts: new Date().toISOString(),
      svc: "ade-push-relay",
      kind: "attention_device_name_prune_failed",
      device: deviceId.slice(-6),
      reason: reason.slice(0, 500),
    }));
  } catch {
    console.warn("ade-push-relay attention_device_name_prune_failed");
  }
}

/**
 * The sweep's guarded cleanup: every delete runs only while the device's lease
 * is still expired, so a registration that renewed after the candidate read is
 * left alone. The whole batch is one transaction.
 */
function attentionDeviceOwnershipDeleteIfExpiredStatements(
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
  expiredBefore: string,
): D1PreparedStatement[] {
  const guard = "and exists (select 1 from attention_devices where user_id = ? and device_id = ? and lease_expires_at <= ?)";
  const bind = (sql: string) => env.DB.prepare(sql).bind(userId, deviceId, userId, deviceId, expiredBefore);
  return [
    bind(`delete from attention_activity_tokens where user_id = ? and device_id = ? ${guard}`),
    bind(`delete from attention_activity_state where user_id = ? and device_id = ? ${guard}`),
    bind(`delete from attention_delivery_receipts where user_id = ? and device_id = ? ${guard}`),
    bind(`delete from attention_presence where user_id = ? and device_id = ? ${guard}`),
    bind(`
      update attention_device_ownership
      set active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      where user_id = ? and device_id = ? ${guard}
    `),
    bind(`delete from attention_devices where user_id = ? and device_id = ? ${guard}`),
  ];
}

async function deleteExpiredAttentionDeviceOwnership(
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
  expiredBefore: string,
): Promise<void> {
  await env.DB.batch(attentionDeviceOwnershipDeleteIfExpiredStatements(env, userId, deviceId, expiredBefore));
}

function isAttentionDeviceLimitError(error: unknown): boolean {
  return error instanceof Error
    && error.message.includes("attention account device limit reached");
}

function isStaleAttentionDeviceOwnershipError(error: unknown): boolean {
  return error instanceof Error
    && error.message.includes("stale attention device ownership");
}

function parsedOwnershipEpoch(value: unknown): number | null {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value > 0
    && value <= Date.now() + MAX_OWNERSHIP_EPOCH_FUTURE_MS
    ? value
    : null;
}

async function attentionDeviceOwnershipRows(
  env: AttentionRelayEnv,
  deviceId: string,
  apnsToken: string | null,
): Promise<AttentionDeviceOwnershipRow[]> {
  const result = apnsToken
    ? await env.DB.prepare(`
        select device_id, user_id, ownership_epoch, apns_token, device_key_hash,
          pending_device_key_hash
        from attention_device_ownership
        where device_id = ? or apns_token = ?
      `).bind(deviceId, apnsToken).all<AttentionDeviceOwnershipRow>()
    : await env.DB.prepare(`
        select device_id, user_id, ownership_epoch, apns_token, device_key_hash,
          pending_device_key_hash
        from attention_device_ownership
        where device_id = ?
      `).bind(deviceId).all<AttentionDeviceOwnershipRow>();
  return result.results;
}

function staleAttentionDeviceOwnershipEpoch(
  rows: AttentionDeviceOwnershipRow[],
  userId: string,
  ownershipEpoch: number,
): number | null {
  const conflict = rows.some((row) => {
    const currentEpoch = Number(row.ownership_epoch);
    return currentEpoch > ownershipEpoch
      || (currentEpoch === ownershipEpoch && row.user_id !== userId);
  });
  if (!conflict) return null;
  return rows.reduce(
    (latest, row) => Math.max(latest, Number(row.ownership_epoch) || 0),
    ownershipEpoch,
  );
}

function attentionDeviceOwnershipConflict(ownershipEpoch: number): Response {
  return json({
    ok: false,
    error: "stale device ownership",
    ownershipEpoch,
  }, { status: 409 });
}

/**
 * The answer when a request cannot prove it comes from the install that owns
 * the device. It keeps the error every client already treats as final, but
 * leaves out the owner's epoch so a caller learns nothing it could outbid.
 */
function attentionDeviceOwnershipUnproven(): Response {
  return json({ ok: false, error: "stale device ownership" }, { status: 409 });
}

function mintDeviceKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * The device-key fields of an account device PUT/DELETE. A client that sends
 * `deviceKeySupported: true` can store a key the relay returns; app versions
 * that predate keys never send it, so the relay never mints a key they would
 * then fail to present. A malformed key counts as no key.
 */
async function parsedDeviceKeyRequest(payload: Record<string, unknown>): Promise<{
  supported: boolean;
  presentedKeyHash: string | null;
}> {
  const presented = typeof payload.deviceKey === "string"
    && DEVICE_KEY_PATTERN.test(payload.deviceKey)
    ? payload.deviceKey
    : null;
  return {
    supported: payload.deviceKeySupported === true,
    presentedKeyHash: presented ? await sha256Hex(presented) : null,
  };
}

function deviceKeyHashMatches(
  storedHash: string | null | undefined,
  presentedKeyHash: string | null,
): boolean {
  return Boolean(storedHash && presentedKeyHash && constantTimeEqual(storedHash, presentedKeyHash));
}

/**
 * Whether a request may act on a device id whose row another account owns.
 * The epoch alone is client-chosen, so a different account must also show
 * that it is the same install: a key the relay issued for this device id
 * (confirmed or still pending), else, while no key is confirmed, the APNs
 * token the row stores. A row with neither (an app version before keys with
 * push turned off) keeps the epoch rule alone until its install confirms a key.
 */
function attentionDeviceOwnershipProven(
  row: AttentionDeviceOwnershipRow | undefined,
  userId: string,
  presentedKeyHash: string | null,
  presentedApnsToken: string | null,
): boolean {
  if (!row || row.user_id === userId) return true;
  if (
    deviceKeyHashMatches(row.device_key_hash, presentedKeyHash)
    || deviceKeyHashMatches(row.pending_device_key_hash, presentedKeyHash)
  ) {
    return true;
  }
  if (row.device_key_hash) return false;
  if (row.apns_token) {
    return presentedApnsToken !== null
      && constantTimeEqual(row.apns_token, presentedApnsToken);
  }
  return true;
}

/**
 * What a proven request does to the device key. Presenting the pending key
 * confirms it. A key-capable client without the confirmed key gets a new
 * pending one: the same account may always rotate, which also repairs a lost
 * response, and an account that took over an old row gets its first key. A
 * request with the confirmed key changes nothing, so an install that moves
 * between accounts keeps its key.
 */
async function attentionDeviceKeyChange(
  row: AttentionDeviceOwnershipRow | undefined,
  deviceKey: { supported: boolean; presentedKeyHash: string | null },
): Promise<AttentionDeviceKeyChange | null> {
  const matchesConfirmed = deviceKeyHashMatches(row?.device_key_hash, deviceKey.presentedKeyHash);
  if (
    !matchesConfirmed
    && deviceKey.presentedKeyHash
    && deviceKeyHashMatches(row?.pending_device_key_hash, deviceKey.presentedKeyHash)
  ) {
    return { confirmedHash: deviceKey.presentedKeyHash, pendingHash: null, mintedKey: null };
  }
  if (matchesConfirmed || !deviceKey.supported) return null;
  const mintedKey = mintDeviceKey();
  return { confirmedHash: null, pendingHash: await sha256Hex(mintedKey), mintedKey };
}

type AttentionDeviceKeyChange = {
  /** A hash that becomes the confirmed key; null keeps the confirmed one. */
  confirmedHash: string | null;
  /** The new pending hash; null clears it. */
  pendingHash: string | null;
  mintedKey: string | null;
};

function attentionDeviceOwnershipUpsertStatement(
  env: AttentionRelayEnv,
  args: {
    deviceId: string;
    userId: string;
    ownershipEpoch: number;
    apnsToken: string | null;
    active: boolean;
    updatedAt: string;
    /**
     * Applied only while both key columns still hold what the request read,
     * so of two racing key changes exactly one is kept.
     */
    keyChange: AttentionDeviceKeyChange | null;
    /** The row the proof check read, so a row changed since then is not taken over. */
    observed: AttentionDeviceOwnershipRow | undefined;
  },
): D1PreparedStatement {
  const keysUnchangedSinceRead = `
    ? = 1
    and attention_device_ownership.device_key_hash is ?
    and attention_device_ownership.pending_device_key_hash is ?
  `;
  const observedKeys = [
    args.keyChange ? 1 : 0,
    args.observed?.device_key_hash ?? null,
    args.observed?.pending_device_key_hash ?? null,
  ];
  return env.DB.prepare(`
    insert into attention_device_ownership(
      device_id, user_id, ownership_epoch, apns_token, active, updated_at,
      device_key_hash, pending_device_key_hash
    ) values (?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(device_id) do update set
      user_id = excluded.user_id,
      ownership_epoch = excluded.ownership_epoch,
      apns_token = coalesce(excluded.apns_token, attention_device_ownership.apns_token),
      active = excluded.active,
      updated_at = excluded.updated_at,
      device_key_hash = case
        when ${keysUnchangedSinceRead}
          then coalesce(excluded.device_key_hash, attention_device_ownership.device_key_hash)
        else attention_device_ownership.device_key_hash
      end,
      pending_device_key_hash = case
        when ${keysUnchangedSinceRead}
          then excluded.pending_device_key_hash
        else attention_device_ownership.pending_device_key_hash
      end
    where (
        excluded.ownership_epoch > attention_device_ownership.ownership_epoch
        or (
          excluded.ownership_epoch = attention_device_ownership.ownership_epoch
          and excluded.user_id = attention_device_ownership.user_id
        )
      )
      and (
        excluded.user_id = attention_device_ownership.user_id
        or (
          attention_device_ownership.user_id is ?
          and attention_device_ownership.device_key_hash is ?
          and attention_device_ownership.apns_token is ?
        )
      )
    returning pending_device_key_hash
  `).bind(
    args.deviceId,
    args.userId,
    args.ownershipEpoch,
    args.apnsToken,
    args.active ? 1 : 0,
    args.updatedAt,
    args.keyChange?.confirmedHash ?? null,
    args.keyChange?.pendingHash ?? null,
    ...observedKeys,
    ...observedKeys,
    args.observed?.user_id ?? null,
    args.observed?.device_key_hash ?? null,
    args.observed?.apns_token ?? null,
  );
}

/**
 * Aborts the batch unless the upsert above left the row with this account and
 * epoch. The upsert skips (without an error) a cross-account takeover whose
 * proof went stale between the check and the batch; SQLite has no RAISE
 * outside triggers, so this update breaks the `ownership_epoch > 0` check
 * instead, and the whole transfer rolls back.
 */
function attentionDeviceOwnershipAssertStatement(
  env: AttentionRelayEnv,
  deviceId: string,
  userId: string,
  ownershipEpoch: number,
): D1PreparedStatement {
  return env.DB.prepare(`
    update attention_device_ownership
    set ownership_epoch = 0
    where device_id = ?
      and not (user_id = ? and ownership_epoch = ?)
  `).bind(deviceId, userId, ownershipEpoch);
}

/** The minted key, only when the batch stored its hash (a racing change may have won). */
function issuedDeviceKey(
  keyChange: AttentionDeviceKeyChange | null,
  upsertResult: D1Result<{ pending_device_key_hash: string | null }> | undefined,
): string | null {
  const storedHash = upsertResult?.results?.[0]?.pending_device_key_hash ?? null;
  return keyChange?.mintedKey && keyChange.pendingHash && storedHash === keyChange.pendingHash
    ? keyChange.mintedKey
    : null;
}

function isAttentionDeviceOwnershipAssertError(error: unknown): boolean {
  return error instanceof Error
    && error.message.includes("CHECK constraint failed")
    && error.message.includes("ownership_epoch");
}

function releasePriorApnsOwnershipStatement(
  env: AttentionRelayEnv,
  args: {
    deviceId: string;
    userId: string;
    ownershipEpoch: number;
    apnsToken: string;
    updatedAt: string;
  },
): D1PreparedStatement {
  return env.DB.prepare(`
    update attention_device_ownership
    set apns_token = null, active = 0, updated_at = ?
    where apns_token = ?
      and device_id <> ?
      and (
        ownership_epoch < ?
        or (ownership_epoch = ? and user_id = ?)
      )
  `).bind(
    args.updatedAt,
    args.apnsToken,
    args.deviceId,
    args.ownershipEpoch,
    args.ownershipEpoch,
    args.userId,
  );
}

async function latestAttentionDeviceOwnershipEpoch(
  env: AttentionRelayEnv,
  deviceId: string,
  apnsToken: string | null,
  fallback: number,
): Promise<number> {
  const rows = await attentionDeviceOwnershipRows(env, deviceId, apnsToken);
  return rows.reduce(
    (latest, row) => Math.max(latest, Number(row.ownership_epoch) || 0),
    fallback,
  );
}

async function linkMachineToAccount(
  env: AttentionRelayEnv,
  userId: string,
  machineKey: string,
  machineName: string,
): Promise<void> {
  const now = new Date().toISOString();
  const previous = await env.DB
    .prepare(`
      select user_id, legacy_devices_imported_at
      from attention_machine_links
      where machine_key = ?
      limit 1
    `)
    .bind(machineKey)
    .first<{ user_id: string; legacy_devices_imported_at: string | null }>();
  const freshOwnership = !previous || previous.user_id !== userId;

  // WHO OWNED THIS KEY BEFORE THIS PUBLISH?
  //
  // The link row answers it while the machine is still on an account, but the
  // case that matters here is the one where the link is already gone:
  // `purgeAccountMachineActivity` deletes it as part of an account removal. It
  // leaves `machines.account_user_id` — the legacy claim `linkMachineToAccount`
  // maintains — untouched, so that is the surviving record of the prior owner.
  const priorClaim = previous
    ? null
    : await env.DB
      .prepare("select account_user_id from machines where machine_key = ? limit 1")
      .bind(machineKey)
      .first<{ account_user_id: string | null }>();
  const previousOwnerUserId = previous?.user_id ?? priorClaim?.account_user_id ?? null;
  // A COMPLETED OWNERSHIP TRANSFER IS THE DELIBERATE RE-PAIR.
  //
  // `machineKeyRevokedAt` blocks a machine key revoked on ANY account (see its
  // note: that is what keeps a sold machine from pushing to the previous
  // owner's phone), but `handleAccountMachinePairingRestore` only ever clears
  // the CURRENT account's row. Machine keys are per-install and never rotate,
  // so without a clear here a machine removed from account A and then signed
  // into account B registers fine, takes ownership, and is still terminal-403'd
  // on publish/token-upsert by A's leftover row — forever, and only for alerts
  // and Live Activities, while protocol-2 Activity (which uses the
  // account-scoped check) keeps working. The directory cannot repair it either:
  // it looks for a `(B, machine)` revocation and finds none.
  //
  // EVERY prior owner's row goes, not just the most recent. `machines.account_
  // user_id` records only the LAST linker, so scoping the clear to it survives
  // exactly one hop: a key that goes A → C → B leaves A's row behind and the
  // brick is back. And a revocation written by an account that is NOT the one
  // this key is currently publishing under is stale by construction — it says
  // "that account de-authorized this machine", which is already true and is
  // enforced by the fact that the machine cannot publish to that account.
  //
  // Clearing them is only safe because the legacy delivery rows go in the SAME
  // atomic batch: the machine loses every phone the previous owners reached
  // through it at the exact moment it stops being blocked, so there is no
  // window in which a cleared revocation resurrects a channel to an account
  // that no longer owns the machine.
  const staleRevocations = await env.DB
    .prepare(`
      select user_id
      from attention_revoked_machines
      where machine_key = ? and user_id <> ?
    `)
    .bind(machineKey, userId)
    .all<{ user_id: string }>();
  const ownershipChanged = previousOwnerUserId != null && previousOwnerUserId !== userId;
  if (ownershipChanged || staleRevocations.results.length > 0) {
    await env.DB.batch([
      ...legacyMachineDeliveryPurgeStatements(env, machineKey),
      env.DB
        .prepare("delete from attention_revoked_machines where machine_key = ? and user_id <> ?")
        .bind(machineKey, userId),
    ]);
  }
  if (previous?.user_id && previous.user_id !== userId) {
    const previousItems = await env.DB
      .prepare(`
        select item_id, source_revision
        from attention_items
        where machine_key = ? and user_id = ?
      `)
      .bind(machineKey, previous.user_id)
      .all<{ item_id: string; source_revision: number }>();
    if (previousItems.results.length > 0) {
      const statements: D1PreparedStatement[] = [
        env.DB
          .prepare("delete from attention_items where machine_key = ? and user_id = ?")
          .bind(machineKey, previous.user_id),
        ...previousItems.results.map((item) =>
          attentionTombstoneUpsertForCurrentRevisionStatement(env, {
            userId: previous.user_id,
            machineKey,
            itemId: item.item_id,
            sourceRevision: Number(item.source_revision),
            deletedAt: now,
            revivable: false,
          })),
      ];
      await commitAttentionRevision(env, previous.user_id, statements, now);
    }
    const previousDevices = await env.DB
      .prepare("select device_id from attention_devices where user_id = ? and source_machine_key = ?")
      .bind(previous.user_id, machineKey)
      .all<{ device_id: string }>();
    for (const device of previousDevices.results) {
      await deleteAttentionDeviceOwnership(env, previous.user_id, device.device_id);
    }
    if (previousItems.results.length > 0) {
      // The destination account is delivered later in the publish flow, but
      // other devices that remain signed into the previous account also need
      // an update/end after this machine's rows leave that aggregate.
      await deliverAccountLiveActivity(env, previous.user_id);
    }
  }
  if (freshOwnership) {
    // A machine returning to an account starts a fresh source stream. Remove
    // only tombstones in that machine's namespace so the first full snapshot
    // can revive an item even when its local revision counter restarted.
    await env.DB.prepare(`
      delete from attention_tombstones
      where user_id = ?
        and (
          item_id like ?
          or item_id like ?
          or item_id like ?
        )
    `).bind(
      userId,
      `agent:${machineKey}:%`,
      `pull-request:${machineKey}:%`,
      `message:${machineKey}:%`,
    ).run();
  }
  await env.DB.prepare(`
    insert into attention_machine_links(
      machine_key, user_id, machine_name, last_seen_at, linked_at,
      legacy_devices_imported_at
    )
    values (?, ?, ?, ?, ?, null)
    on conflict(machine_key) do update set
      user_id = excluded.user_id,
      machine_name = excluded.machine_name,
      last_seen_at = excluded.last_seen_at
  `).bind(machineKey, userId, machineName, now, now).run();
  await env.DB
    .prepare("update machines set account_user_id = ? where machine_key = ? and account_user_id is not ?")
    .bind(userId, machineKey, userId)
    .run();
  if (previous?.legacy_devices_imported_at) return;

  // Legacy machine registrations are migration input, not ongoing authority.
  // Seed only currently unowned installs/tokens, at most once per machine.
  const leaseExpiresAt = new Date(Date.now() + ATTENTION_DEVICE_LEASE_MS).toISOString();
  const existingDeviceCount = await env.DB
    .prepare("select count(*) as count from attention_devices where user_id = ? and lease_expires_at > ?")
    .bind(userId, new Date().toISOString())
    .first<{ count: number }>();
  const availableSlots = Math.max(
    0,
    MAX_ATTENTION_DEVICES - Number(existingDeviceCount?.count ?? 0),
  );
  await env.DB.batch([
    env.DB.prepare(`
      insert or ignore into attention_devices(
        user_id, device_id, source_machine_key, apns_token, push_to_start_token,
        bundle_id, aps_environment, platform, device_name, preferences_json,
        registered_at, updated_at, lease_expires_at, generation
      )
      select ?, legacy.device_id, ?, legacy.apns_token,
        legacy.push_to_start_token, legacy.bundle_id, aps_environment, platform,
        device_name, '{}', registered_at, updated_at, ?,
        lower(hex(randomblob(16)))
      from device_registrations as legacy
      where legacy.machine_key = ?
        and not exists (
          select 1
          from attention_devices as owned
          where owned.device_id = legacy.device_id
            or (
              legacy.apns_token is not null
              and owned.apns_token = legacy.apns_token
            )
        )
        and not exists (
          select 1
          from attention_device_ownership as ownership
          where ownership.device_id = legacy.device_id
            or (
              legacy.apns_token is not null
              and ownership.apns_token = legacy.apns_token
            )
        )
      limit ?
    `).bind(userId, machineKey, leaseExpiresAt, machineKey, availableSlots),
    env.DB.prepare(`
      insert or ignore into attention_device_ownership(
        device_id, user_id, ownership_epoch, apns_token, active, updated_at
      )
      select device.device_id, ?, 1, device.apns_token, 1, ?
      from attention_devices as device
      where device.user_id = ? and device.source_machine_key = ?
    `).bind(userId, now, userId, machineKey),
    env.DB.prepare(`
      insert or ignore into attention_activity_tokens(
        user_id, device_id, activity_id, token, updated_at
      )
      select ?, token.device_id, token.activity_id, token.token, token.updated_at
      from live_activity_tokens as token
      join attention_devices as device
        on device.user_id = ?
        and device.device_id = token.device_id
        and device.source_machine_key = ?
      where token.machine_key = ?
    `).bind(userId, userId, machineKey, machineKey),
    env.DB.prepare(`
      insert or ignore into attention_activity_state(
        user_id, device_id, activity_id, started, fingerprint, updated_at
      )
      select ?, token.device_id, token.activity_id, 1, null, token.updated_at
      from live_activity_tokens as token
      join attention_devices as device
        on device.user_id = ?
        and device.device_id = token.device_id
        and device.source_machine_key = ?
      where token.machine_key = ?
    `).bind(userId, userId, machineKey, machineKey),
    env.DB.prepare(`
      update attention_machine_links
      set legacy_devices_imported_at = ?
      where machine_key = ? and user_id = ?
    `).bind(now, machineKey, userId),
  ]);
}

async function refreshActivityMachinePresence(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    machineKey: string;
    machineName: string;
    now: string;
  },
): Promise<void> {
  // Presence runs every 30 s per machine. When the link already belongs to
  // this user, touch only unindexed columns: one billed row instead of the
  // upsert's two (setting `user_id`, even unchanged, rewrites its index).
  // Both writes are retried after a Cloudflare blip. `now` is the relay's
  // clock, so the upsert only applies when it is the newest report: a replay
  // that lands after a later one changes nothing.
  const touched = await withCloudflareRetry(() => env.DB.prepare(`
    update attention_machine_links
       set machine_name = ?, last_seen_at = ?
     where machine_key = ? and user_id = ?
  `).bind(args.machineName, args.now, args.machineKey, args.userId).run());
  if ((touched.meta?.changes ?? 0) > 0) return;
  await withCloudflareRetry(() => env.DB.prepare(`
    insert into attention_machine_links(
      machine_key, user_id, machine_name, last_seen_at, linked_at,
      legacy_devices_imported_at
    ) values (?, ?, ?, ?, ?, null)
    on conflict(machine_key) do update set
      user_id = excluded.user_id,
      machine_name = excluded.machine_name,
      last_seen_at = excluded.last_seen_at
    where excluded.last_seen_at >= attention_machine_links.last_seen_at
  `).bind(
    args.machineKey,
    args.userId,
    args.machineName,
    args.now,
    args.now,
  ).run());
}

async function activityItemsForMachine(
  env: AttentionRelayEnv,
  userId: string,
  machineKey: string,
  now: string,
): Promise<ParsedAttentionItem[]> {
  const rows = await env.DB.prepare(`
    select payload_json
    from attention_items
    where user_id = ? and machine_key = ?
      and seen_at is null and dismissed_at is null
      and (expires_at is null or expires_at > ?)
    order by updated_at desc
    limit ?
  `).bind(
    userId,
    machineKey,
    now,
    MAX_ACCOUNT_ATTENTION_ITEMS,
  ).all<{ payload_json: string }>();
  return rows.results.flatMap((row) => {
    try {
      return [JSON.parse(row.payload_json) as ParsedAttentionItem];
    } catch {
      return [];
    }
  });
}

type ActivityPublishAcknowledgment = {
  itemId: string;
  seenAt: string | null;
  dismissedAt: string | null;
  sourceRevision: number;
};

async function activityPublishAcknowledgments(
  env: AttentionRelayEnv,
  args: {
    userId: string;
    machineKey: string;
    requestItems: ParsedAttentionItem[];
  },
): Promise<ActivityPublishAcknowledgment[]> {
  type AckRow = {
    item_id: string;
    seen_at: string | null;
    dismissed_at: string | null;
    source_revision: number;
    account_revision: number;
  };
  const requestRows = args.requestItems.length > 0
    ? await env.DB.prepare(`
        select item_id, seen_at, dismissed_at, source_revision, account_revision
        from attention_items
        where user_id = ? and machine_key = ?
          and item_id in (${args.requestItems.map(() => "?").join(", ")})
      `).bind(
        args.userId,
        args.machineKey,
        ...args.requestItems.map((item) => item.id),
      ).all<AckRow>()
    : { results: [] as AckRow[] };
  const recentRows = await env.DB.prepare(`
    select item_id, seen_at, dismissed_at, source_revision, account_revision
    from attention_items
    where user_id = ? and machine_key = ?
      and (seen_at is not null or dismissed_at is not null)
    order by account_revision desc
    limit 64
  `).bind(args.userId, args.machineKey).all<AckRow>();
  const requestById = new Map(requestRows.results.map((row) => [row.item_id, row]));
  const acknowledgments = args.requestItems.map((item) => {
    const row = requestById.get(item.id);
    return {
      itemId: item.id,
      seenAt: row?.seen_at ?? null,
      dismissedAt: row?.dismissed_at ?? null,
      sourceRevision: Number(row?.source_revision ?? item.revision),
    };
  });
  const includedIds = new Set(acknowledgments.map((ack) => ack.itemId));
  for (const row of recentRows.results) {
    if (includedIds.has(row.item_id)) continue;
    acknowledgments.push({
      itemId: row.item_id,
      seenAt: row.seen_at,
      dismissedAt: row.dismissed_at,
      sourceRevision: Number(row.source_revision),
    });
  }
  return acknowledgments;
}

/**
 * A machine key the caller PROVED it holds, by signing the request with that
 * machine's relay secret (`assertMachineAuthorized`). Deliberately not just a
 * `string`: the point is that the value cannot be read off the request path.
 */
export type VerifiedMachineIdentity = {
  machineKey: string;
};

/** Marks are advisory: a failed read leaves them out instead of failing the publish. */
async function optionalAccountChangeMarks(
  env: AttentionRelayEnv,
  userId: string,
): Promise<Awaited<ReturnType<typeof accountChangeMarks>> | undefined> {
  return await accountChangeMarks(env, userId).catch(() => undefined);
}

export async function handleAttentionMachinePublish(
  request: Request,
  env: AttentionRelayEnv,
  machineKey: string,
  body: ArrayBuffer,
  verifiedMachine: VerifiedMachineIdentity,
): Promise<Response> {
  // THE PATH `machineKey` IS AN ASSERTION; THIS IS THE PROOF.
  //
  // The account bearer token says who the caller is, never which machine they
  // are speaking for, and machine keys are not secret — they ride published
  // items as `accountMachineKey` and appear in deeplink query strings. A publish
  // that reached `linkMachineToAccount` for an arbitrary key would let any
  // signed-in account write itself a `(caller, victimKey)` link row, which is
  // the first piece of evidence `accountKnowsMachine` accepts on the removal
  // route — a self-minted licence to terminal-403 a stranger's machine.
  //
  // `assertMachineAuthorized` (the HMAC signature the legacy machine routes
  // already require) is what actually binds the key, and the machine route
  // hands its result in here. Re-asserting it locally keeps the invariant a
  // property of this handler instead of a property of one caller: any future
  // route reaching this function has to produce the same proof.
  if (verifiedMachine.machineKey !== machineKey) {
    return json({
      ok: false,
      error: "machine key does not match the signed machine",
      code: "machine_key_unbound",
    }, { status: 403 });
  }
  const account = await authorizedUser(request, env);
  if ("response" in account) return account.response;
  // The machine key is taken from the request path and a removed machine keeps
  // a valid account token until it signs out, so membership has to be checked
  // here: without it a de-authorized install republishes itself (and relinks
  // through `linkMachineToAccount`) on its next 30 s heartbeat.
  const revokedAt = await accountMachineRevokedAt(env, account.userId, machineKey);
  if (revokedAt) {
    return json({
      ok: false,
      error: "machine removed from account",
      code: "machine_revoked",
      revokedAt,
      recovery: "This machine was removed from the DAEX account. Pair it again to publish activity.",
    }, { status: 403 });
  }
  if (body.byteLength > MAX_BODY_BYTES) {
    return json({ ok: false, error: "payload too large" }, { status: 413 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(payload)) return json({ ok: false, error: "invalid payload" }, { status: 400 });
  const machineName = boundedText(payload.machineName, 120) ?? "DAEX machine";
  const mode = payload.mode === "delta"
    || payload.mode === "reconcile"
    || payload.mode === "presence"
    ? payload.mode
    : null;
  if (payload.mode != null && !mode) {
    return json({ ok: false, error: "invalid publish mode" }, { status: 400 });
  }
  const fullSnapshot = payload.fullSnapshot === true;
  const rosterEpoch = mode ? Number(payload.rosterEpoch) : 0;
  if (mode && (!Number.isSafeInteger(rosterEpoch) || rosterEpoch <= 0)) {
    return json({ ok: false, error: "invalid roster epoch" }, { status: 400 });
  }
  if (mode === "reconcile") {
    if (
      payload.page != null
      && (!Number.isSafeInteger(Number(payload.page)) || Number(payload.page) < 0)
    ) {
      return json({ ok: false, error: "invalid reconcile page" }, { status: 400 });
    }
    if (payload.final != null && typeof payload.final !== "boolean") {
      return json({ ok: false, error: "invalid reconcile final flag" }, { status: 400 });
    }
  } else if (mode && (payload.page != null || payload.final != null)) {
    return json({ ok: false, error: "page and final require reconcile mode" }, { status: 400 });
  }
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const rawTombstones = Array.isArray(payload.tombstones) ? payload.tombstones : [];
  if (rawItems.length > MAX_ATTENTION_ITEMS || rawTombstones.length > MAX_ATTENTION_TOMBSTONES) {
    return json({ ok: false, error: "too many changes" }, { status: 400 });
  }
  if (mode === "presence" && (rawItems.length > 0 || rawTombstones.length > 0)) {
    return json({ ok: false, error: "presence cannot write items" }, { status: 400 });
  }
  const items = rawItems.map((entry) => parseAttentionItem(entry, machineKey));
  if (items.some((entry) => entry === null)) {
    return json({ ok: false, error: "invalid attention item" }, { status: 400 });
  }
  const parsedTombstones = rawTombstones.map((entry) => {
    if (!isRecord(entry)) return null;
    const id = requiredString(entry.id);
    const revision = Number(entry.revision);
    return id && Number.isSafeInteger(revision) && revision >= 0 ? { id, revision } : null;
  });
  if (parsedTombstones.some((entry) => entry === null)) {
    return json({ ok: false, error: "invalid attention tombstone" }, { status: 400 });
  }
  const ownsItemId = (id: string) =>
    id.startsWith(`agent:${machineKey}:`)
    || id.startsWith(`message:${machineKey}:`)
    || id.startsWith(`pull-request:${machineKey}:`);
  if ((parsedTombstones as Array<{ id: string }>).some((entry) => !ownsItemId(entry.id))) {
    return json({ ok: false, error: "foreign attention tombstone" }, { status: 403 });
  }
  const tombstonesById = new Map<string, IncomingAttentionTombstone>(
    (parsedTombstones as Array<{ id: string; revision: number }>).map((entry) => [
      entry.id,
      { ...entry, revivable: false },
    ]),
  );
  const publishedIds = new Set(
    (items as ParsedAttentionItem[]).map((item) => item.id),
  );
  if ([...tombstonesById.keys()].some((id) => publishedIds.has(id))) {
    return json({ ok: false, error: "an item cannot also be removed" }, { status: 400 });
  }
  let existingMachineItems: Array<{
    item_id: string;
    source_revision: number;
    fingerprint: string;
  }> = [];
  if (!mode && fullSnapshot) {
    const existing = await env.DB.prepare(`
      select item_id, source_revision, fingerprint
      from attention_items
      where user_id = ? and machine_key = ?
    `).bind(account.userId, machineKey).all<{
      item_id: string;
      source_revision: number;
      fingerprint: string;
    }>();
    existingMachineItems = existing.results;
    for (const row of existing.results) {
      if (!publishedIds.has(row.item_id) && !tombstonesById.has(row.item_id)) {
        tombstonesById.set(
          row.item_id,
          implicitFullSnapshotTombstone(row, rawItems.length),
        );
      }
    }
  }
  const tombstones = [...tombstonesById.values()];
  const firstItem = items.find((entry): entry is ParsedAttentionItem => entry !== null);
  const now = new Date().toISOString();
  if (mode === "presence") {
    await refreshActivityMachinePresence(env, {
      userId: account.userId,
      machineKey,
      machineName,
      now,
    });
    const storedItems = await activityItemsForMachine(
      env,
      account.userId,
      machineKey,
      now,
    );
    await deliverAttentionNotifications(env, account.userId, storedItems);
    // The heartbeat is also the retry for Live Activity counts the 5-minute
    // window held back: without it, a Working-to-Waiting change made just
    // after a push would sit unsent until the next real change. When nothing
    // is pending, this only reads.
    await deliverAccountLiveActivity(env, account.userId);
    const [current, acks, accountChanges] = await Promise.all([
      env.DB
        .prepare("select revision from attention_revisions where user_id = ? limit 1")
        .bind(account.userId)
        .first<{ revision: number }>(),
      activityPublishAcknowledgments(env, {
        userId: account.userId,
        machineKey,
        requestItems: [],
      }),
      optionalAccountChangeMarks(env, account.userId),
    ]);
    return json({
      ok: true,
      protocol: 2,
      features: ATTENTION_PUBLISH_FEATURES,
      revision: Number(current?.revision ?? 0),
      acks,
      upserted: 0,
      removed: 0,
      unchanged: true,
      accountChanges,
    });
  }
  await linkMachineToAccount(
    env,
    account.userId,
    machineKey,
    firstItem?.machine.name ?? machineName,
  );
  if (
    !mode
    && fullSnapshot
    && attentionFullSnapshotUnchanged(
      existingMachineItems,
      items as ParsedAttentionItem[],
      tombstones.length,
    )
  ) {
    // Identical heartbeats still drive desktop-first escalation. The delivery
    // path checks acknowledgments and durable receipts, so a due alert retries
    // without rewriting account state or duplicating an already-delivered push.
    await deliverAttentionNotifications(
      env,
      account.userId,
      items as ParsedAttentionItem[],
    );
    await deliverAccountLiveActivity(env, account.userId);
    const [current, acks, accountChanges] = await Promise.all([
      env.DB
        .prepare("select revision from attention_revisions where user_id = ? limit 1")
        .bind(account.userId)
        .first<{ revision: number }>(),
      activityPublishAcknowledgments(env, {
        userId: account.userId,
        machineKey,
        requestItems: items as ParsedAttentionItem[],
      }),
      optionalAccountChangeMarks(env, account.userId),
    ]);
    return json({
      ok: true,
      protocol: 2,
      features: ATTENTION_PUBLISH_FEATURES,
      revision: Number(current?.revision ?? 0),
      acks,
      upserted: 0,
      removed: 0,
      unchanged: true,
      accountChanges,
    });
  }
  let accountRevision = await commitAttentionMachineChanges(env, {
    userId: account.userId,
    machineKey,
    items: items as ParsedAttentionItem[],
    tombstones,
    sealCapacityTombstones:
      !mode && fullSnapshot && rawItems.length < MAX_ATTENTION_ITEMS,
    rosterEpoch,
    now,
  });
  if (mode === "reconcile" && payload.final === true) {
    accountRevision = await commitActivityReconcileFinal(env, {
      userId: account.userId,
      machineKey,
      rosterEpoch,
      now,
    });
  }
  const cap = await enforceActivityAccountItemCap(env, account.userId, now);
  if (cap.revision !== null) accountRevision = cap.revision;
  await deliverAttentionNotifications(
    env,
    account.userId,
    items as ParsedAttentionItem[],
  );
  await deliverAccountLiveActivity(env, account.userId);
  const [acks, accountChanges] = await Promise.all([
    activityPublishAcknowledgments(env, {
      userId: account.userId,
      machineKey,
      requestItems: items as ParsedAttentionItem[],
    }),
    optionalAccountChangeMarks(env, account.userId),
  ]);

  return json({
    ok: true,
    protocol: 2,
    features: ATTENTION_PUBLISH_FEATURES,
    revision: accountRevision,
    acks,
    upserted: items.length,
    removed: tombstones.length,
    ...(cap.itemsTruncated ? { itemsTruncated: true } : {}),
    accountChanges,
  });
}

/**
 * Message items reach only clients that ask for them with `include=message`.
 * Every older desktop, web and phone build validates the whole snapshot and
 * rejects it outright on an item kind it does not know, so sending one to them
 * would blank their Activity. They still get the push itself.
 */
function snapshotIncludesMessages(url: URL): boolean {
  return (url.searchParams.get("include") ?? "")
    .split(",")
    .some((entry) => entry.trim() === "message");
}

async function handleSnapshot(
  env: AttentionRelayEnv,
  userId: string,
  url: URL,
  request?: Request,
): Promise<Response> {
  const pageSize = 512;
  const requestedSince = Math.max(0, Number(url.searchParams.get("since") ?? 0) || 0);
  const requestedStreamId = url.searchParams.get("streamId")?.trim() || null;
  const revisionRow = await env.DB
    .prepare("select revision from attention_revisions where user_id = ? limit 1")
    .bind(userId)
    .first<{ revision: number }>();
  const headRevision = Number(revisionRow?.revision ?? 0);
  // Account cursors are scoped to one verified identity. A desktop that signs
  // out and into another account can legitimately present a cursor larger than
  // the new account's head; treat that as a new stream and return a full page.
  const since = normalizedSnapshotCursor(
    requestedSince,
    headRevision,
    requestedStreamId,
    userId,
  );
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const countStmt = env.DB.prepare(`
    select count(*) as count
    from attention_items
    where user_id = ?
  `).bind(userId);
  const linksStmt = env.DB.prepare(`
    select machine_key, machine_name, last_seen_at
    from attention_machine_links
    where user_id = ?
  `).bind(userId);

  let itemRowResults: AttentionItemRow[] = [];
  let tombstoneRowResults: AttentionTombstoneRow[] = [];
  let accountItemCountRow: { count: number } | undefined;
  let linkResults: Array<{
    machine_key: string;
    machine_name: string | null;
    last_seen_at: string;
  }> = [];

  if (since >= headRevision) {
    // At head revision, no item or tombstone can have account_revision > since.
    // Run the two metadata reads in parallel (1 D1 RTT instead of 4 sequential).
    const [countRes, linksRes] = await Promise.all([
      countStmt.first<{ count: number }>(),
      linksStmt.all<{
        machine_key: string;
        machine_name: string | null;
        last_seen_at: string;
      }>(),
    ]);
    accountItemCountRow = countRes ?? undefined;
    linkResults = linksRes.results ?? [];
  } else {
    const [itemsRes, tombstonesRes, countRes, linksRes] = await Promise.all([
      env.DB.prepare(`
        select payload_json, seen_at, dismissed_at, account_revision
        from attention_items
        where user_id = ?
          and account_revision > ?
          and (expires_at is null or expires_at > ?)
        order by account_revision asc
        limit ?
      `).bind(userId, since, nowIso, pageSize).all<AttentionItemRow>(),
      env.DB.prepare(`
        select item_id, source_revision, account_revision, deleted_at
        from attention_tombstones
        where user_id = ? and account_revision > ?
        order by account_revision asc
        limit ?
      `).bind(userId, since, pageSize).all<AttentionTombstoneRow>(),
      countStmt.first<{ count: number }>(),
      linksStmt.all<{
        machine_key: string;
        machine_name: string | null;
        last_seen_at: string;
      }>(),
    ]);
    itemRowResults = itemsRes.results ?? [];
    tombstoneRowResults = tombstonesRes.results ?? [];
    accountItemCountRow = countRes ?? undefined;
    linkResults = linksRes.results ?? [];
  }

  const itemBoundary = itemRowResults.length === pageSize
    ? Math.max(since, Number(itemRowResults.at(-1)?.account_revision ?? since) - 1)
    : Number.POSITIVE_INFINITY;
  const tombstoneBoundary = tombstoneRowResults.length === pageSize
    ? Math.max(since, Number(tombstoneRowResults.at(-1)?.account_revision ?? since) - 1)
    : Number.POSITIVE_INFINITY;
  const boundary = Math.min(itemBoundary, tombstoneBoundary);
  const responseRevision = Number.isFinite(boundary)
    ? Math.min(headRevision, boundary)
    : headRevision;
  const responseItemRows = itemRowResults.filter(
    (row) => row.account_revision <= responseRevision,
  );
  const responseTombstoneRows = tombstoneRowResults.filter(
    (row) => row.account_revision <= responseRevision,
  );
  const itemsTruncated = Number(accountItemCountRow?.count ?? 0)
    > MAX_ACCOUNT_ATTENTION_ITEMS;
  const machines = linkResults.map((row) => ({
    machineKey: row.machine_key,
    name: row.machine_name?.trim() || "DAEX machine",
    online: now - Date.parse(row.last_seen_at) <= ACCOUNT_MACHINE_ONLINE_WINDOW_MS,
    lastSeenAt: row.last_seen_at,
  }));
  const includeMessages = snapshotIncludesMessages(url);
  // Deterministic ASCII ETag for conditional polling (`If-None-Match` -> 304).
  // Hash with SHA-256 so non-ASCII machine names (e.g. curly apostrophe in
  // macOS default computer names), quotes, or large fleets never violate
  // HTTP ByteString header rules.
  const machineTag = machines
    .map((m) => `${m.machineKey}:${m.online ? 1 : 0}:${m.lastSeenAt}:${m.name}`)
    .sort()
    .join("|");
  const tagDigest = (await sha256Hex(
    `${since}|${responseRevision}|${itemsTruncated ? 1 : 0}|${includeMessages ? 1 : 0}|${machineTag}`,
  )).slice(0, 24);
  const etag = `"att-${since}-${responseRevision}-${tagDigest}"`;
  const ifNoneMatch = request?.headers.get("if-none-match")?.trim();
  if (since >= headRevision && ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === `W/${etag}`)) {
    return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
  }
  const presenceByMachine = new Map(
    machines.map((machine) => [
      machine.machineKey,
      { online: machine.online, lastSeenAt: machine.lastSeenAt },
    ]),
  );

  const items = responseItemRows.flatMap((row) => {
    try {
      const payload = JSON.parse(row.payload_json) as ParsedAttentionItem;
      if (payload.kind === "message" && !includeMessages) return [];
      return [{
        ...payload,
        machine: {
          ...payload.machine,
          online: presenceByMachine.get(payload.machine.machineKey)?.online ?? false,
          lastSeenAt: presenceByMachine.get(payload.machine.machineKey)?.lastSeenAt ?? null,
        },
        seenAt: row.seen_at,
        dismissedAt: row.dismissed_at,
      }];
    } catch {
      return [];
    }
  });
  return json({
    ok: true,
    contractVersion: 1,
    streamId: userId,
    revision: responseRevision,
    generatedAt: nowIso,
    machines,
    items,
    itemsTruncated,
    tombstones: responseTombstoneRows.map((row) => ({
      id: row.item_id,
      revision: row.source_revision,
      deletedAt: row.deleted_at,
    })),
  }, { headers: { etag } });
}

async function handleAcknowledgment(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(payload) || !Array.isArray(payload.itemIds) || payload.itemIds.length > 64) {
    return json({ ok: false, error: "invalid acknowledgment" }, { status: 400 });
  }
  if (
    Object.prototype.hasOwnProperty.call(payload, "expectedAccountOwnerId")
    && payload.expectedAccountOwnerId !== userId
  ) {
    return json({ ok: false, error: "account owner changed" }, { status: 409 });
  }
  const itemIds = payload.itemIds.map((value) => requiredString(value));
  if (itemIds.some((value) => value === null)) {
    return json({ ok: false, error: "invalid item id" }, { status: 400 });
  }
  const seenAt = optionalIsoDate(payload.seenAt ?? new Date().toISOString());
  const dismissedAt = optionalIsoDate(payload.dismissedAt);
  if (!seenAt || dismissedAt === undefined) {
    return json({ ok: false, error: "invalid timestamp" }, { status: 400 });
  }
  // `sourceRevisions` is accepted and ignored. Clients still send it, and the
  // revision fence it fed was deliberately removed (see the comment on the
  // update statement below), so validating it could only ever produce a 400 for
  // a field with no effect — a client one revision behind on a running agent is
  // the NORMAL case, not an error. No shape check either: there is nothing
  // downstream to protect.
  //
  // `alertFingerprints` is the fence that replaced it, and it IS validated,
  // because unlike a revision it changes what the statement does. It answers
  // "acknowledge this item only if it is still the alert I rendered", which is
  // the one lost update that can actually happen: a needs-you row that flipped
  // to a NEW question between the client's render and its tap must not arrive
  // pre-dismissed. Deliberately sparse — see `fencedAlertFingerprint` below.
  const rawAlertFingerprints = payload.alertFingerprints;
  const hasAlertFingerprints = rawAlertFingerprints !== undefined
    && rawAlertFingerprints !== null;
  if (hasAlertFingerprints && !isRecord(rawAlertFingerprints)) {
    return json({ ok: false, error: "invalid alert fingerprints" }, { status: 400 });
  }
  const alertFingerprints = new Map<string, string>();
  if (hasAlertFingerprints) {
    const quoted = rawAlertFingerprints as Record<string, unknown>;
    const batch = new Set(itemIds as string[]);
    for (const [itemId, value] of Object.entries(quoted)) {
      // Out-of-batch keys are a caller bug, not a fence: the client drops them
      // before sending, so their presence means the two sides disagree about
      // what is being acknowledged. Say so rather than silently ignoring them.
      if (!batch.has(itemId)) {
        return json({ ok: false, error: "invalid alert fingerprints" }, { status: 400 });
      }
      if (typeof value !== "string") {
        return json({ ok: false, error: "invalid alert fingerprints" }, { status: 400 });
      }
      const normalized = value.trim();
      // 1024 matches the desktop Activity item parser's bound on the same field.
      if (!normalized || normalized.length > 1024) {
        return json({ ok: false, error: "invalid alert fingerprints" }, { status: 400 });
      }
      alertFingerprints.set(itemId, normalized);
    }
  }
  /**
   * The fence for one item, or null for "apply unfenced".
   *
   * ABSENCE IS NOT A MISMATCH. The map is optional and sparse: a legacy
   * desktop, mobile, or TUI caller sends nothing, and even a current caller
   * omits items it never rendered a fingerprint for. Treating an absent entry
   * as a failed fence would break "Clear all" for every one of them, which is
   * the exact regression the removed revision fence caused.
   */
  const fencedAlertFingerprint = (itemId: string): string | null =>
    alertFingerprints.get(itemId) ?? null;
  if (itemIds.length === 0) {
    const current = await env.DB
      .prepare("select revision from attention_revisions where user_id = ? limit 1")
      .bind(userId)
      .first<{ revision: number }>();
    return json({
      ok: true,
      revision: Number(current?.revision ?? 0),
      itemIds,
      applied: [],
      stale: [],
    });
  }
  // Acknowledgments are keyed by item id alone. An item's `revision` is the raw
  // epoch-ms of its last source activity, so a running agent outruns any client
  // that read it a poll ago — fencing on `source_revision <= ?` rejected the
  // normal case and broke every dismiss (including "Clear all"). seen/dismissed
  // are monotonic and idempotent (the timestamp guards below never move a mark
  // backwards), so there is no lost update to protect. The only thing revision
  // still guards is revival: an acknowledgment must never bring back a row a
  // sealed tombstone already removed, which the tombstone predicate enforces.
  // If the item's alert identity changes after an ack, the next publish resets
  // seen/dismissed through the alert-fingerprint branch of the item upsert, so
  // a racing acknowledgment cannot swallow a genuinely new alert.
  const statements = (itemIds as string[]).map((itemId) => {
    const fence = fencedAlertFingerprint(itemId);
    // A fenced item whose stored identity moved on simply matches no row, so it
    // falls out of `applied` and into `stale` through the existing per-item
    // outcome check. No new response field, no new status code.
    return env.DB.prepare(`
      update attention_items
      set seen_at = case
          when seen_at is null or seen_at > ? then ?
          else seen_at
        end,
        dismissed_at = case
          when ? is null then dismissed_at
          when dismissed_at is null or dismissed_at > ? then ?
          else dismissed_at
        end,
        account_revision = (
          select revision
          from attention_revisions
          where user_id = ?
        )
      where user_id = ? and item_id = ?
        ${fence === null ? "" : "and alert_fingerprint = ?"}
        and not exists (
          select 1
          from attention_tombstones
          where user_id = attention_items.user_id
            and item_id = attention_items.item_id
            and revivable != 1
            and source_revision >= attention_items.source_revision
        )
      returning item_id
    `).bind(
      seenAt,
      seenAt,
      dismissedAt,
      dismissedAt,
      dismissedAt,
      userId,
      userId,
      itemId,
      ...(fence === null ? [] : [fence]),
    );
  });
  const [revisionResult, ...mutationResults] = await env.DB.batch<{
    revision?: number;
    item_id?: string;
  }>([
    attentionRevisionBumpStatement(env, userId, new Date().toISOString()),
    ...statements,
  ]);
  if (!revisionResult?.success || mutationResults.some((result) => !result.success)) {
    throw new Error("attention acknowledgment transaction failed");
  }
  const revision = Number(revisionResult.results[0]?.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("attention acknowledgment transaction did not return a revision");
  }
  // One batch, one revision: a bulk acknowledgment either commits for the whole
  // set or throws above, and the per-item outcome is reported back so a caller
  // clearing an inbox can tell which rows are simply gone. `stale` now means
  // only that: an id this account has no live row for (never published, already
  // swept, or sealed by a tombstone).
  const applied = (itemIds as string[]).filter(
    (_itemId, index) => mutationResults[index]?.results.length === 1,
  );
  const appliedIds = new Set(applied);
  const stale = (itemIds as string[]).filter((itemId) => !appliedIds.has(itemId));
  await deliverAccountLiveActivity(env, userId);
  return json({ ok: true, revision, itemIds, applied, stale });
}

async function handlePresence(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(payload)) return json({ ok: false, error: "invalid presence" }, { status: 400 });
  const deviceId = requiredString(payload.deviceId, 128);
  const reportedAt = optionalIsoDate(payload.observedAt ?? new Date().toISOString());
  // A device clock running ahead would keep its report "recent", and a
  // `userActive` hold on, until the relay's clock caught up; never later than now.
  const nowMs = Date.now();
  const observedAt = reportedAt && Date.parse(reportedAt) > nowMs ? new Date(nowMs).toISOString() : reportedAt;
  const visibleItemIds = Array.isArray(payload.visibleItemIds)
    ? payload.visibleItemIds.map((value) => requiredString(value)).filter(Boolean).slice(0, 64)
    : [];
  if (!deviceId || !observedAt) {
    return json({ ok: false, error: "invalid presence" }, { status: 400 });
  }
  const platform = payload.platform === "macOS"
    || payload.platform === "iOS"
    || payload.platform === "web"
    || payload.platform === "unknown"
    ? payload.platform
    : "unknown";
  const stored = {
    deviceId,
    platform,
    appForeground: payload.appForeground === true,
    // Read by the desktop-first hold; dropping it left the "this item is on
    // screen" hold dead since presence was introduced.
    ambientSurfaceVisible: payload.ambientSurfaceVisible === true,
    // Absent from older desktops and the web client: unknown, not idle.
    ...(typeof payload.userActive === "boolean" ? { userActive: payload.userActive } : {}),
    observedAt,
    visibleItemIds,
  };
  // Not retried: a replay could land after the device's next report and put
  // back an older state, and `observedAt` is the device's clock, so no
  // freshness guard is safe. A blip is a 503 and the next report lands.
  await env.DB.prepare(`
    insert into attention_presence(user_id, device_id, payload_json, observed_at)
    values (?, ?, ?, ?)
    on conflict(user_id, device_id) do update set
      payload_json = excluded.payload_json,
      observed_at = excluded.observed_at
  `).bind(userId, deviceId, JSON.stringify(stored), observedAt).run();
  return json({ ok: true, observedAt });
}

async function handlePreferences(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
): Promise<Response> {
  if (request.method === "GET") {
    const row = await env.DB
      .prepare("select payload_json, updated_at from attention_preferences where user_id = ? limit 1")
      .bind(userId)
      .first<{ payload_json: string; updated_at: string }>();
    let preferences: Record<string, unknown> | null = null;
    if (row) {
      try {
        const parsed = JSON.parse(row.payload_json);
        preferences = isRecord(parsed) ? parsed : null;
      } catch {
        preferences = null;
      }
    }
    return json({
      ok: true,
      preferences,
      updatedAt: row?.updated_at ?? null,
      features: ATTENTION_PREFERENCE_FEATURES,
    });
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(payload)) return json({ ok: false, error: "invalid preferences" }, { status: 400 });
  // What a client was told on read, never stored.
  delete payload.relayFeatures;
  delete payload.relayUpdatedAt;
  const preservesDevices = !Object.prototype.hasOwnProperty.call(payload, "devices");
  const preservesMachines = !Object.prototype.hasOwnProperty.call(payload, "machines");
  const result = await mutateAttentionPreferences(env, userId, (current) => ({
    ...payload,
    // A client that still sends its device map gets its overrides saved, but
    // a phone's name is written only by the device PATCH: the stored names
    // stay, and a name in the payload is ignored.
    ...(!preservesDevices ? { devices: keepDeviceCustomNames(payload.devices, current.devices) } : {}),
    // Only the per-chat route writes the account mute list. A whole-document
    // save carries whatever list that client loaded, and letting it through
    // would undo a mute made on another device in the meantime.
    mutedSessionIds: Array.isArray(current.mutedSessionIds) ? current.mutedSessionIds : [],
    ...(preservesDevices && isRecord(current.devices)
      ? { devices: current.devices }
      : {}),
    ...(preservesMachines && isRecord(current.machines)
      ? { machines: current.machines }
      : {}),
    // Project PATCH is the only writer once the collection exists. Older
    // clients still serialize the project map they loaded on account saves.
    projects: isRecord(current.projects) ? current.projects : payload.projects ?? {},
    ...(!preservesDevices || isRecord(current.devices) ? {} : { devices: {} }),
  }));
  if ("response" in result) return result.response;
  await deliverAccountLiveActivity(env, userId);
  return json({
    ok: true,
    preferences: result.preferences,
    updatedAt: result.updatedAt,
  });
}

/**
 * The device map a whole-document save sends, with each phone's stored
 * `customName` put back and any name the payload carried dropped. A map that
 * is not an object (`null`, a list, text) counts as no overrides, so it still
 * keeps the names and the stored map stays an object.
 */
function keepDeviceCustomNames(sent: unknown, stored: unknown): Record<string, unknown> {
  const storedDevices = isRecord(stored) ? stored : {};
  const next: Record<string, unknown> = {};
  for (const [deviceId, scope] of Object.entries(isRecord(sent) ? sent : {})) {
    if (deviceId === "__proto__") continue;
    if (!isRecord(scope)) {
      next[deviceId] = scope;
      continue;
    }
    const { customName: _sentName, ...rest } = scope;
    next[deviceId] = rest;
  }
  for (const [deviceId, scope] of Object.entries(storedDevices)) {
    if (deviceId === "__proto__" || !isRecord(scope) || typeof scope.customName !== "string") continue;
    const sentScope = next[deviceId];
    next[deviceId] = { ...(isRecord(sentScope) ? sentScope : {}), customName: scope.customName };
  }
  return next;
}

/**
 * A phone with a current registration on the account: a live lease and an
 * APNs token. Binds the user id, the device id and now (ISO).
 */
const REGISTERED_ATTENTION_DEVICE_SQL = `
  select 1 from attention_devices
  where user_id = ? and device_id = ? and lease_expires_at > ? and apns_token is not null
`;

async function attentionDeviceRegistered(
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
): Promise<boolean> {
  const found = await env.DB
    .prepare(`${REGISTERED_ATTENTION_DEVICE_SQL} limit 1`)
    .bind(userId, deviceId, new Date().toISOString())
    .first();
  return Boolean(found);
}

/**
 * Read, change and store the account's preferences document by
 * compare-and-swap, retrying when another save got in first.
 *
 * `device`: the write stores only while that phone has (`registered: true`)
 * or has not (`registered: false`) a current registration on the account,
 * checked inside the storing statement. When that no longer holds it stops
 * with `deviceMismatch`: a 404 for a rename (a phone's name must not land
 * after the phone moved away), and for a prune a sign that the phone is back
 * and its name must stay.
 */
async function mutateAttentionPreferences(
  env: AttentionRelayEnv,
  userId: string,
  mutate: (current: Record<string, unknown>) => Record<string, unknown>,
  device?: { id: string; registered: boolean },
): Promise<
  | { preferences: Record<string, unknown>; updatedAt: string }
  | { response: Response; deviceMismatch?: true }
> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const row = await env.DB
      .prepare("select payload_json, updated_at from attention_preferences where user_id = ? limit 1")
      .bind(userId)
      .first<{ payload_json: string; updated_at: string }>();
    let current: Record<string, unknown> = {};
    if (row) {
      try {
        const parsed = JSON.parse(row.payload_json);
        if (isRecord(parsed)) current = parsed;
      } catch {
        current = {};
      }
    }
    const preferences = mutate(current);
    if (
      preferences.machines != null
      && (
        !isRecord(preferences.machines)
        || Object.keys(preferences.machines).length > MAX_ATTENTION_MACHINE_PREFERENCES
      )
    ) {
      return {
        response: json(
          { ok: false, error: "invalid machine preferences" },
          { status: 400 },
        ),
      };
    }
    if (
      preferences.projects != null
      && (
        !isRecord(preferences.projects)
        || Object.keys(preferences.projects).length > MAX_ATTENTION_PROJECT_PREFERENCES
      )
    ) {
      return {
        response: json(
          { ok: false, error: "invalid project preferences" },
          { status: 400 },
        ),
      };
    }
    const serialized = JSON.stringify(preferences);
    if (serialized.length > 32_000) {
      return {
        response: json(
          { ok: false, error: "preferences too large" },
          { status: 413 },
        ),
      };
    }
    // The timestamp also orders receipts that reach clients out of order.
    const previousTime = row ? Date.parse(row.updated_at) : NaN;
    const updatedAt = new Date(
      Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0),
    ).toISOString();
    const registered = device
      ? {
          sql: `${device.registered ? "" : "not "}exists (${REGISTERED_ATTENTION_DEVICE_SQL})`,
          binds: [userId, device.id, new Date().toISOString()],
        }
      : null;
    const committed = row
      ? await env.DB.prepare(`
          update attention_preferences
          set payload_json = ?, updated_at = ?
          where user_id = ? and updated_at = ? and payload_json = ?
          ${registered ? `and ${registered.sql}` : ""}
          returning payload_json
        `).bind(serialized, updatedAt, userId, row.updated_at, row.payload_json, ...(registered?.binds ?? []))
        .first<{ payload_json: string }>()
      : await env.DB.prepare(`
          insert into attention_preferences(user_id, payload_json, updated_at)
          ${registered ? `select ?, ?, ? where ${registered.sql}` : "values (?, ?, ?)"}
          on conflict(user_id) do nothing
          returning payload_json
        `).bind(userId, serialized, updatedAt, ...(registered?.binds ?? []))
        .first<{ payload_json: string }>();
    if (committed) return { preferences, updatedAt };
    // Nothing stored. A phone whose registration no longer matches `device`
    // stops here; with it still matching, a save raced this one: retry.
    if (device && (await attentionDeviceRegistered(env, userId, device.id)) !== device.registered) {
      return {
        response: device.registered
          ? json({ ok: false, error: "device not found" }, { status: 404 })
          : json({ ok: false, error: "device registered" }, { status: 409 }),
        deviceMismatch: true,
      };
    }
  }
  return {
    response: json(
      { ok: false, error: "preferences changed concurrently; retry" },
      { status: 409 },
    ),
  };
}

/**
 * Apply one scope patch (a project, machine or phone) to what the scope holds.
 * `eventPolicies` merges per event, so changing one event keeps the others; a
 * `null`, for an event or a field, removes the override and the scope inherits
 * again. Unknown events and levels are refused rather than stored.
 */
export function applyAttentionScopePatch(
  existing: Record<string, unknown>,
  patch: Record<string, unknown>,
): { scope: Record<string, unknown> } | { error: string } {
  const next: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "__proto__") return { error: "invalid preference field" };
    if (key === "eventPolicies") {
      if (value === null) {
        delete next.eventPolicies;
        continue;
      }
      if (!isRecord(value)) return { error: "eventPolicies must be an object" };
      const policies: Record<string, unknown> = isRecord(existing.eventPolicies)
        ? { ...existing.eventPolicies }
        : {};
      for (const [kind, policy] of Object.entries(value)) {
        if (!EVENT_KINDS.has(kind) && !COMPUTER_ONLY_POLICY_EVENT_KINDS.has(kind)) {
          return { error: `unknown event ${kind}` };
        }
        if (policy === null) delete policies[kind];
        else if (typeof policy === "string" && EVENT_POLICIES.has(policy)) policies[kind] = policy;
        else return { error: `invalid policy for ${kind}` };
      }
      if (Object.keys(policies).length > 0) next.eventPolicies = policies;
      else delete next.eventPolicies;
      continue;
    }
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return { scope: next };
}

/**
 * `PATCH /attention/account/preferences/{devices|machines|projects}/:id`: one
 * scope's change, atomic against concurrent saves of the rest of the document.
 */
async function handleScopePreferences(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
  collection: "devices" | "machines" | "projects",
  id: string,
): Promise<Response> {
  const noun = collection === "devices" ? "device" : collection === "machines" ? "machine" : "project";
  if (!requiredString(id, 128) || id === "__proto__") {
    return json({ ok: false, error: `invalid ${noun} ${collection === "machines" ? "key" : "id"}` }, { status: 400 });
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(payload)) {
    return json({ ok: false, error: `invalid ${noun} preferences` }, { status: 400 });
  }
  const renames = Object.prototype.hasOwnProperty.call(payload, "customName");
  if (renames && collection !== "devices") {
    return json({ ok: false, error: "only a device has a custom name" }, { status: 400 });
  }
  const named = renames ? await readDeviceCustomNamePatch(env, userId, id, payload.customName) : null;
  if (named && "response" in named) return named.response;
  // `null` removes the key (`applyAttentionScopePatch`); the scope's other
  // fields stay.
  const scopePatch = named ? { ...payload, customName: named.customName } : payload;
  // Refuse a bad patch before touching the document; against an empty scope
  // it fails exactly when it would against the stored one.
  const check = applyAttentionScopePatch({}, scopePatch);
  if ("error" in check) return json({ ok: false, error: check.error }, { status: 400 });
  // A name is stored only while the phone is still registered here (the last
  // argument), so a rename that races the phone's move to another account
  // cannot put back the name the move removed. Clearing needs no registration.
  const result = await mutateAttentionPreferences(env, userId, (current) => {
    const scopes = isRecord(current[collection]) ? current[collection] as Record<string, unknown> : {};
    const existing = isRecord(scopes[id]) ? scopes[id] as Record<string, unknown> : {};
    const patched = applyAttentionScopePatch(existing, scopePatch);
    const next = "scope" in patched ? patched.scope : existing;
    const nextScopes = { ...scopes };
    // An empty scope is no override at all: drop it rather than keep `{}`.
    if (Object.keys(next).length > 0) nextScopes[id] = next;
    else delete nextScopes[id];
    return { ...current, [collection]: nextScopes };
  }, named?.customName ? { id, registered: true } : undefined);
  if ("response" in result) return result.response;
  await deliverAccountLiveActivity(env, userId);
  return json({
    ok: true,
    preferences: result.preferences,
    updatedAt: result.updatedAt,
  });
}

/**
 * A phone's custom name from a device PATCH, the way a computer's rename takes
 * one (`handleRename` in the account directory): a string or `null`, refused
 * when it is longer than the limit, then cleaned (`boundedDisplayText`).
 * Cleaning to nothing clears the name. Only a phone registered on this
 * account can get a name; clearing one (`null`, or a name that cleans to
 * nothing) is always allowed, so a phone that signed out never leaves a name
 * its account cannot remove.
 */
async function readDeviceCustomNamePatch(
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
  asked: unknown,
): Promise<{ customName: string | null } | { response: Response }> {
  if (asked !== null && typeof asked !== "string") {
    return { response: json({ ok: false, error: "invalid custom name" }, { status: 400 }) };
  }
  if (typeof asked === "string" && asked.trim().length > MAX_DEVICE_CUSTOM_NAME_CHARS) {
    return { response: json({ ok: false, error: "custom name too long" }, { status: 400 }) };
  }
  const customName = asked === null ? null : boundedDisplayText(asked, MAX_DEVICE_CUSTOM_NAME_CHARS);
  if (customName === null) return { customName };
  // The fast refusal; the write checks it again inside its own statement.
  if (!(await attentionDeviceRegistered(env, userId, deviceId))) {
    return { response: json({ ok: false, error: "device not found" }, { status: 404 }) };
  }
  return { customName };
}

/**
 * The account's phones and tablets, so Settings can choose which of them get
 * notifications. Only rows that can receive one (a current lease and an APNs
 * token), and only display fields: never a push token, bundle id or APNs
 * environment.
 *
 * `name` is the one to show: the account's custom name for the phone, else
 * the name the phone reports. The custom name lives in the account's
 * preferences (`devices[deviceId].customName`), so a registration renewal,
 * which rewrites `device_name`, never touches it.
 */
async function handleListAttentionDevices(
  env: AttentionRelayEnv,
  userId: string,
): Promise<Response> {
  const [result, preferencesRow] = await Promise.all([
    env.DB.prepare(`
      select device_id, device_name, updated_at
      from attention_devices
      where user_id = ? and lease_expires_at > ? and apns_token is not null
      order by updated_at desc
      limit ?
    `).bind(userId, new Date().toISOString(), MAX_ATTENTION_DEVICES).all<{
      device_id: string;
      device_name: string | null;
      updated_at: string;
    }>(),
    env.DB
      .prepare("select payload_json from attention_preferences where user_id = ? limit 1")
      .bind(userId)
      .first<{ payload_json: string }>(),
  ]);
  const preferences = readPreferences(preferencesRow?.payload_json);
  const deviceScopes = isRecord(preferences.devices) ? preferences.devices : {};
  return json({
    ok: true,
    devices: result.results.map((device) => {
      const reportedName = device.device_name?.trim() || null;
      const scope = Object.prototype.hasOwnProperty.call(deviceScopes, device.device_id)
        ? deviceScopes[device.device_id]
        : null;
      const customName = isRecord(scope) && typeof scope.customName === "string" && scope.customName.trim()
        ? scope.customName.trim()
        : null;
      return {
        deviceId: device.device_id,
        name: customName ?? reportedName,
        reportedName,
        customName,
        // iOS reports "iOS" for both; the reported name is the only hint of an iPad.
        kind: reportedName && /\bipad\b/i.test(reportedName) ? "tablet" : "phone",
        lastSeenAt: device.updated_at,
      };
    }),
  });
}

/** A custom notification's limits. The relay sends the text exactly as written. */
export const CUSTOM_NOTIFICATION_TITLE_MAX = 64;
export const CUSTOM_NOTIFICATION_BODY_MAX = 160;
const CUSTOM_NOTIFICATION_LINK_MAX = 1_024;

type CustomNotificationRequest = {
  title: string;
  body: string | null;
  deepLink: string | null;
  machineKey: string | null;
  projectSettingsKey: string | null;
  /**
   * Optional, from a DAEX scout's home: `needs_you` is filtered by the "needs
   * you" setting and counted in its own hourly bound; `message` by "agent
   * message". None (every older caller): a message, as before.
   */
  kind: "needs_you" | "message" | null;
};

function parseCustomNotification(
  payload: unknown,
): CustomNotificationRequest | { error: string } {
  if (!isRecord(payload)) return { error: "invalid notification" };
  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  if (!title) return { error: "title is required" };
  if (title.length > CUSTOM_NOTIFICATION_TITLE_MAX) {
    return { error: `title is longer than ${CUSTOM_NOTIFICATION_TITLE_MAX} characters` };
  }
  let body: string | null = null;
  if (payload.body !== undefined && payload.body !== null) {
    if (typeof payload.body !== "string") return { error: "body must be text" };
    body = payload.body.trim() || null;
    if (body && body.length > CUSTOM_NOTIFICATION_BODY_MAX) {
      return { error: `body is longer than ${CUSTOM_NOTIFICATION_BODY_MAX} characters` };
    }
  }
  let deepLink: string | null = null;
  if (payload.deepLink !== undefined && payload.deepLink !== null) {
    const raw = typeof payload.deepLink === "string" ? payload.deepLink.trim() : "";
    // Only ADE's own scheme: a tap must land inside ADE, never on a web page
    // or another app the caller chose.
    let parsed: URL | null = null;
    try {
      parsed = raw ? new URL(raw) : null;
    } catch {
      parsed = null;
    }
    // `ade://` (accepted forever) and `daex://`; the desktop's `ADE_DEEPLINK_SCHEMES`,
    // inlined because a Worker cannot import desktop code.
    if (!parsed || (parsed.protocol !== "ade:" && parsed.protocol !== "daex:") || raw.length > CUSTOM_NOTIFICATION_LINK_MAX) {
      return { error: "deepLink must be an ade:// or daex:// link" };
    }
    deepLink = raw;
  }
  let machineKey: string | null = null;
  if (payload.machineKey !== undefined && payload.machineKey !== null) {
    machineKey = requiredString(payload.machineKey, 128);
    if (!machineKey) return { error: "invalid machine key" };
  }
  const projectSettingsKey = requiredString(payload.projectSettingsKey, 128);
  if (payload.projectSettingsKey != null && !projectSettingsKey) {
    return { error: "invalid project settings key" };
  }
  let kind: CustomNotificationRequest["kind"] = null;
  if (payload.kind !== undefined && payload.kind !== null) {
    if (payload.kind !== "needs_you" && payload.kind !== "message") return { error: "kind must be needs_you or message" };
    kind = payload.kind;
  }
  return { title, body, deepLink, machineKey, projectSettingsKey, kind };
}

/**
 * `POST /attention/account/notify` — a push the caller wrote: `ade notify`, an
 * agent, or an automation's "Send notification" step.
 *
 * It goes to every phone on the account the way an urgent Activity alert does,
 * and it respects the same switches: notifications off, quiet hours, a muted
 * machine (when the caller names its machine), and Hide previews, which keeps
 * only the title on the lock screen. The relay adds nothing to the text. At
 * most `ACCOUNT_NOTIFY_LIMIT_PER_HOUR` are admitted per account per hour
 * window; past that it answers 429 with `retryAfterSeconds`. Always the
 * `active` interruption level, so Focus and Sleep hold it.
 *
 * An optional `kind` (a DAEX scout's home sends it): `needs_you` follows the
 * "needs you" setting and has its own bound (`ACCOUNT_NEEDS_YOU_NOTIFY_LIMIT_PER_HOUR`),
 * so other notifications never starve it; `message`, or no kind, follows
 * "agent message" and the shared bound.
 */
async function handleCustomNotification(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
  sendPush: typeof sendApnsPush = sendApnsPush,
): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  const parsed = parseCustomNotification(payload);
  if ("error" in parsed) return json({ ok: false, error: parsed.error }, { status: 400 });
  const config = apnsConfig(env);
  if (!config) {
    return json({ ok: false, error: "push notifications are not configured" }, { status: 503 });
  }
  // Counted before the fan-out, so a burst of parallel calls cannot all slip
  // under the cap while the first one is still sending.
  const needsYou = parsed.kind === "needs_you";
  const quota = await checkAccountNotifyQuota(env, userId, needsYou ? "needs_you" : "shared");
  if (!quota.allowed) {
    return json(
      {
        ok: false,
        error: "rate limited",
        limit: needsYou ? ACCOUNT_NEEDS_YOU_NOTIFY_LIMIT_PER_HOUR : ACCOUNT_NOTIFY_LIMIT_PER_HOUR,
        retryAfterSeconds: quota.retryAfterSeconds,
      },
      { status: 429, headers: { "retry-after": String(quota.retryAfterSeconds) } },
    );
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const [devicesResult, preferencesRow] = await Promise.all([
    env.DB.prepare(`
      select device_id, apns_token, bundle_id, aps_environment, preferences_json
      from attention_devices
      where user_id = ? and apns_token is not null and lease_expires_at > ?
      limit ?
    `).bind(userId, nowIso, MAX_ATTENTION_DEVICES).all<AttentionDeviceRow>(),
    env.DB
      .prepare("select payload_json from attention_preferences where user_id = ? limit 1")
      .bind(userId)
      .first<{ payload_json: string }>(),
  ]);
  const preferences = readPreferences(preferencesRow?.payload_json);
  const accountPreferences = isRecord(preferences.account) ? preferences.account : {};
  const collapseId = `ade-notify-${crypto.randomUUID()}`;
  let delivered = 0;
  let skipped = 0;
  let failed = 0;
  for (const device of devicesResult.results) {
    if (!device.apns_token) continue;
    const override = resolveScopedDeliveryPreferences(
      device,
      { projectIds: [parsed.projectSettingsKey], machineKey: parsed.machineKey },
      preferences,
    );
    const notificationsEnabled = preferenceBoolean(
      override,
      {},
      "notificationsEnabled",
      typeof override.enabled === "boolean" ? override.enabled : true,
    );
    if (
      !notificationsEnabled
      || override.quietHoursWindows.some((window) => quietWindowActive(window, nowMs))
      || effectiveEventPolicy(
        needsYou ? "agent_needs_you" : "agent_message",
        isRecord(override.eventPolicies) ? override.eventPolicies : {},
        override,
      ) !== "notify"
    ) {
      skipped += 1;
      continue;
    }
    const soundsEnabled = preferenceBoolean(override, accountPreferences, "soundsEnabled", false);
    // With Hide previews on, the lock screen shows the title only, so an agent
    // or automation cannot put private text on a locked phone.
    const hideDetails = preferenceBoolean(override, accountPreferences, "hideDetails", false);
    let result: ApnsSendResult;
    try {
      result = await sendPush(config, {
        environment: device.aps_environment as ApnsEnvironment,
        deviceToken: device.apns_token,
        topic: device.bundle_id || env.APNS_DEFAULT_TOPIC?.trim() || "",
        pushType: "alert",
        priority: 10,
        expiration: Math.floor(nowMs / 1_000) + 24 * 60 * 60,
        collapseId,
        payload: {
          aps: {
            alert: {
              title: parsed.title,
              ...(parsed.body && !hideDetails ? { body: parsed.body } : {}),
            },
            ...(soundsEnabled ? { sound: "default" } : {}),
            "thread-id": "ade-notify",
            "interruption-level": "active",
          },
          customNotification: true,
          ...(parsed.deepLink ? { deepLink: parsed.deepLink } : {}),
        },
      });
    } catch (error) {
      failed += 1;
      logAttentionDeliveryError("notification", device.device_id, error);
      continue;
    }
    if (result.ok) {
      delivered += 1;
      continue;
    }
    failed += 1;
    if (result.tokenInvalid) {
      await env.DB.prepare(`
        update attention_devices
        set apns_token = null, updated_at = ?
        where user_id = ? and device_id = ? and apns_token = ?
      `).bind(nowIso, userId, device.device_id, device.apns_token).run();
    }
  }
  return json({
    ok: true,
    devices: devicesResult.results.length,
    delivered,
    skipped,
    failed,
    remaining: quota.remaining,
  });
}

/**
 * `PATCH /attention/account/preferences/sessions/:sessionId` with
 * `{ muted: boolean }` — mute or unmute one chat on every device at once.
 * Atomic against concurrent saves, unlike a whole-document PUT.
 */
async function handleSessionMutePreference(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
  sessionId: string,
): Promise<Response> {
  const id = requiredString(sessionId, 256);
  if (!id) return json({ ok: false, error: "invalid session id" }, { status: 400 });
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(payload) || typeof payload.muted !== "boolean") {
    return json({ ok: false, error: "muted must be true or false" }, { status: 400 });
  }
  const muted = payload.muted;
  const result = await mutateAttentionPreferences(env, userId, (current) => {
    const existing = Array.isArray(current.mutedSessionIds)
      ? current.mutedSessionIds.filter(
        (entry): entry is string => typeof entry === "string" && entry !== id,
      )
      : [];
    const next = muted ? [...existing, id] : existing;
    return {
      ...current,
      mutedSessionIds: next.slice(-MAX_ACCOUNT_MUTED_SESSIONS),
    };
  });
  if ("response" in result) return result.response;
  return json({
    ok: true,
    preferences: result.preferences,
    updatedAt: result.updatedAt,
  });
}

/**
 * Did this account hold this machine? Any surface the machine touched counts:
 * its roster link, an item it published, an install it seeded, or the legacy
 * claim row `linkMachineToAccount` maintains. A legitimate removal — of a
 * machine the account could see well enough to click "remove" on — always
 * satisfies at least one of them.
 *
 * None of that evidence is writable by the account asking: every row is created
 * by a publish, and `handleAttentionMachinePublish` will only accept a machine
 * key the caller proved with that machine's relay secret
 * (`VerifiedMachineIdentity`). Without that binding this guard would read as
 * enforcement while being self-minted — name a stranger's key, publish an empty
 * delta to seed a link row, then "remove" it and terminal-403 their machine
 * through `machineKeyRevokedAt`'s any-account block.
 *
 * The `not exists` clause is the other half: evidence is HISTORICAL, and a key
 * that has since moved to another account must not still be revocable by the
 * account it left. Otherwise the previous owner can brick the new owner's
 * machine on the legacy routes at any time.
 */
async function accountKnowsMachine(
  env: AttentionRelayEnv,
  userId: string,
  machineKey: string,
): Promise<boolean> {
  const row = await env.DB.prepare(`
    select 1 as known
    where not exists (
        select 1 from attention_machine_links
         where machine_key = ? and user_id <> ?
      )
      and (
        exists (
          select 1 from attention_machine_links
           where user_id = ? and machine_key = ?
        )
        or exists (
          select 1 from attention_items
           where user_id = ? and machine_key = ?
        )
        or exists (
          select 1 from attention_devices
           where user_id = ? and source_machine_key = ?
        )
        or exists (
          select 1 from machines
           where machine_key = ? and account_user_id = ?
        )
      )
  `).bind(
    machineKey,
    userId,
    userId,
    machineKey,
    userId,
    machineKey,
    userId,
    machineKey,
    machineKey,
    userId,
  ).first<{ known: number }>();
  return row != null;
}

/**
 * Account-directory hook for "remove this machine from my account". The
 * directory owns the roster; the relay owns the feed, and the two live in
 * different workers over different databases, so removal has to be forwarded
 * here explicitly or the removed machine's rows stay in the account forever
 * (idle rows carry no expiry) and it keeps publishing new ones.
 */
async function handleAccountMachineRemoval(
  request: Request,
  env: AttentionRelayEnv,
  url: URL,
  userId: string,
  machineKey: string,
): Promise<Response> {
  if (!requiredString(machineKey, 128)) {
    return json({ ok: false, error: "invalid machine key" }, { status: 400 });
  }
  // The directory's three variants: `?revoke=0` ("Forget": Activity out, the
  // machine stays signed in and unblocked), `?signOut=1` ("Remove from
  // account": blocked and signed out; `&cloud=1` for a deleted DAEX Cloud
  // computer) and `?block=1` ("Sign out and wipe"
  // before the wipe is done: blocked, not yet signed out, so the computer
  // still collects its wipe). Each changes what a machine may do, so each
  // needs directory provenance; the plain purge keeps working for the clients
  // that call it themselves.
  const keepUnblocked = url.searchParams.get("revoke") === "0";
  const signOut = url.searchParams.get("signOut") === "1";
  const block = url.searchParams.get("block") === "1";
  if (keepUnblocked || signOut || block) {
    if (Number(keepUnblocked) + Number(signOut) + Number(block) > 1) {
      return json({ ok: false, error: "invalid removal" }, { status: 400 });
    }
    const provenance = assertDirectoryProvenance(request, env);
    if ("response" in provenance) return provenance.response;
    const now = new Date().toISOString();
    const revoke = signOut || block;
    // The directory checked that this account holds the key before asking.
    const purge = await purgeAccountMachineActivity(env, {
      userId,
      machineKey,
      now,
      revoke,
      signOut: signOut && url.searchParams.get("cloud") === "1" ? "cloud" : signOut,
    });
    return json({
      ok: true,
      machineKey,
      revision: purge.revision,
      removedItems: purge.removedItems,
      revokedAt: revoke ? now : null,
    });
  }
  const now = new Date().toISOString();
  // Revoke only a machine this account currently holds. `machineKey` is a path
  // parameter with no ownership check of its own, and machine keys are not
  // secret — they ride published items as `accountMachineKey` and appear in
  // deeplink query strings. Combined with `machineKeyRevokedAt`'s deliberate
  // any-account block, an unchecked insert would let any signed-in account
  // terminal-403 a stranger's machine by naming its key. `accountKnowsMachine`
  // answers it from rows only a signature-bound publish can create, so a
  // fabricated removal degrades to a no-op instead of a weapon; the purge itself
  // is already account-scoped and harmlessly empty for a key this account never
  // had.
  const knownMachine = await accountKnowsMachine(env, userId, machineKey);
  const purge = await purgeAccountMachineActivity(env, {
    userId,
    machineKey,
    now,
    revoke: knownMachine,
  });
  return json({
    ok: true,
    machineKey,
    revision: purge.revision,
    removedItems: purge.removedItems,
    revokedAt: knownMachine ? now : null,
  });
}

/**
 * Deliberate re-pair of a previously removed machine. The directory calls this
 * before it lets the machine register again, so the two revocation records
 * clear in the same user action instead of leaving a machine that is on the
 * roster but silently unable to publish.
 *
 * Directory provenance is mandatory here and checked BEFORE anything else: this
 * is the one account route whose effect is to un-revoke, so the account bearer
 * token a removed machine still holds must not be sufficient on its own. See
 * `assertDirectoryProvenance`.
 */
async function handleAccountMachinePairingRestore(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
  machineKey: string,
): Promise<Response> {
  const provenance = assertDirectoryProvenance(request, env);
  if ("response" in provenance) return provenance.response;
  if (!requiredString(machineKey, 128)) {
    return json({ ok: false, error: "invalid machine key" }, { status: 400 });
  }
  const revokedAt = await accountMachineRevokedAt(env, userId, machineKey);
  await env.DB
    .prepare("delete from attention_revoked_machines where user_id = ? and machine_key = ?")
    .bind(userId, machineKey)
    .run();
  return json({ ok: true, machineKey, restored: revokedAt !== null });
}

/**
 * `DELETE /directory/accounts/<userId>`: the account was deleted (Clerk
 * `user.deleted`, handled by the directory), so everything this relay keeps
 * for it goes: its vault, settings and passwords; its alerts, their history
 * and its tombstones; its machine links (machine names) and revocations; its
 * phones, their push tokens, Live Activity state and preferences; and the
 * legacy push rows of the machines it claimed. The directory calls this again
 * on each repeat of the deletion, so rows a still-valid token wrote go too.
 *
 * Directory provenance is the only credential. There is no account token to
 * check: the account no longer exists, and the directory names the account in
 * the path. The secret only the directory holds is what keeps any other caller
 * from deleting an account's data.
 *
 * Hard deletes, not tombstones: no machine of a deleted account syncs again,
 * and a tombstone would keep the account's item names. Every delete runs in one
 * batch, so they land together or not at all. Safe to repeat: a second call
 * finds nothing and answers the same `ok`.
 */
export async function handleDirectoryAccountPurge(
  request: Request,
  env: AttentionRelayEnv,
  url: URL,
): Promise<Response | null> {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "directory" || parts[1] !== "accounts") return null;
  if (parts.length === 4 && parts[3] === "notify" && request.method === "POST") {
    return await handleDirectoryAccountNotify(request, env, decodePathSegment(parts[2]));
  }
  if (parts.length === 5 && parts[3] === "machines" && request.method === "DELETE") {
    return await handleDirectoryMachineSignOut(request, env, decodePathSegment(parts[2]), decodePathSegment(parts[4]));
  }
  if (parts.length !== 3 || request.method !== "DELETE") return attentionRouteNotFound();
  const provenance = assertDirectoryProvenance(request, env);
  if ("response" in provenance) return provenance.response;
  const clerkUserId = requiredString(decodePathSegment(parts[2]), 256);
  if (!clerkUserId) return json({ ok: false, error: "invalid account" }, { status: 400 });
  // The directory names the raw Clerk id; the rows are keyed by the relay's
  // hash of issuer and id (`verifyAttentionBearerToken`), one per issuer.
  const accountKeys = await relayAccountKeysForClerkUser(env, clerkUserId);
  if (accountKeys.length === 0) {
    // No issuer configured: nothing can be matched, so the directory must try again later.
    return json({ ok: false, error: "account sign-in is not configured" }, { status: 503 });
  }
  const deletes = [
    ["vaultItems", "delete from account_vault_items where user_id = ?"],
    ["settings", "delete from account_settings where user_id = ?"],
    ["passwordItems", "delete from password_items where user_id = ?"],
    ["passwordKeys", "delete from password_keys where user_id = ?"],
    ["passwordKeyReleases", "delete from password_key_releases where user_id = ?"],
    // Legacy push rows of the machines this account claimed, before the claim is cleared below.
    ["legacyDevices", "delete from device_registrations where machine_key in (select machine_key from machines where account_user_id = ?)"],
    ["legacyActivityTokens", "delete from live_activity_tokens where machine_key in (select machine_key from machines where account_user_id = ?)"],
    ["legacySuppressions", "delete from publish_suppression where machine_key in (select machine_key from machines where account_user_id = ?)"],
    ["machineClaims", "update machines set account_user_id = null where account_user_id = ?"],
    ["attentionItems", "delete from attention_items where user_id = ?"],
    ["attentionTombstones", "delete from attention_tombstones where user_id = ?"],
    ["attentionRevisions", "delete from attention_revisions where user_id = ?"],
    ["machineLinks", "delete from attention_machine_links where user_id = ?"],
    ["revokedMachines", "delete from attention_revoked_machines where user_id = ?"],
    ["devices", "delete from attention_devices where user_id = ?"],
    ["deviceOwnership", "delete from attention_device_ownership where user_id = ?"],
    ["activityTokens", "delete from attention_activity_tokens where user_id = ?"],
    ["activityState", "delete from attention_activity_state where user_id = ?"],
    ["presence", "delete from attention_presence where user_id = ?"],
    ["preferences", "delete from attention_preferences where user_id = ?"],
    ["deliveryReceipts", "delete from attention_delivery_receipts where user_id = ?"],
    ["alertLog", "delete from attention_alert_log where user_id = ?"],
  ] as const;
  const results = await env.DB.batch(accountKeys.flatMap((accountKey) =>
    deletes.map(([, sql]) => env.DB.prepare(sql).bind(accountKey)),
  ));
  const counts = Object.fromEntries(deletes.map(([key], index) => [
    key,
    results
      .filter((_, resultIndex) => resultIndex % deletes.length === index)
      .reduce((sum, result) => sum + (result?.meta?.changes ?? 0), 0),
  ]));
  return json({ ok: true, ...counts });
}

/**
 * `DELETE /directory/accounts/<userId>/machines/<key>`: a wiped computer's
 * receipt reached the directory. Its key was blocked when the wipe was asked
 * for (`?block=1`); it is signed out now, as a removed one is. Only a key that
 * is still blocked changes, so one paired again meanwhile stays. Directory
 * provenance is the only credential: the receipt has no account token.
 */
async function handleDirectoryMachineSignOut(
  request: Request,
  env: AttentionRelayEnv,
  clerkUserIdRaw: string | null,
  machineKeyRaw: string | null,
): Promise<Response> {
  const provenance = assertDirectoryProvenance(request, env);
  if ("response" in provenance) return provenance.response;
  const clerkUserId = requiredString(clerkUserIdRaw, 256);
  const machineKey = requiredString(machineKeyRaw, 128);
  if (!clerkUserId || !machineKey) return json({ ok: false, error: "invalid machine" }, { status: 400 });
  const accountKeys = await relayAccountKeysForClerkUser(env, clerkUserId);
  if (accountKeys.length === 0) return json({ ok: false, error: "account sign-in is not configured" }, { status: 503 });
  const now = new Date().toISOString();
  await env.DB.batch(accountKeys.map((accountKey) =>
    env.DB.prepare(`
      update attention_revoked_machines set revoked_at = ?, sign_out = ${SIGNED_OUT}
      where user_id = ? and machine_key = ?
    `).bind(now, accountKey, machineKey)));
  return json({ ok: true, machineKey });
}

/**
 * `POST /directory/accounts/<userId>/notify`: ADE Cloud's server tells a
 * person something with nobody watching (an automation on ADE Cloud whose
 * run couldn't start). The same notification `POST /attention/account/notify`
 * sends, with its quota and the person's quiet hours and previews setting,
 * for each of the account's relay keys. Directory provenance is the only
 * credential: the cron that asks has no account token.
 */
async function handleDirectoryAccountNotify(
  request: Request,
  env: AttentionRelayEnv,
  clerkUserIdRaw: string | null,
): Promise<Response> {
  const provenance = assertDirectoryProvenance(request, env);
  if ("response" in provenance) return provenance.response;
  const clerkUserId = requiredString(clerkUserIdRaw, 256);
  if (!clerkUserId) return json({ ok: false, error: "invalid account" }, { status: 400 });
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  const accountKeys = await relayAccountKeysForClerkUser(env, clerkUserId);
  if (accountKeys.length === 0) return json({ ok: false, error: "account sign-in is not configured" }, { status: 503 });
  let delivered = 0;
  for (const accountKey of accountKeys) {
    const response = await handleCustomNotification(
      new Request("https://relay.invalid/notify", { method: "POST", body: JSON.stringify(payload) }),
      env,
      accountKey,
    );
    if (!response.ok) return response;
    const body = await response.json().catch(() => null) as { delivered?: unknown } | null;
    delivered += typeof body?.delivered === "number" ? body.delivered : 0;
  }
  return json({ ok: true, delivered });
}

async function deleteAttentionDeviceOwnership(
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
): Promise<void> {
  await env.DB.batch(attentionDeviceOwnershipDeleteStatements(env, userId, deviceId));
}

async function handleDeviceRegistration(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
): Promise<Response> {
  if (!requiredString(deviceId, 128)) {
    return json({ ok: false, error: "invalid device id" }, { status: 400 });
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(payload)) return json({ ok: false, error: "invalid device" }, { status: 400 });
  const ownershipEpoch = parsedOwnershipEpoch(payload.ownershipEpoch);
  if (ownershipEpoch === null) {
    return json({ ok: false, error: "invalid ownership epoch" }, { status: 400 });
  }
  const rawApnsToken = payload.apnsToken == null
    ? null
    : requiredString(payload.apnsToken, 512);
  if (
    rawApnsToken !== null
    && (!rawApnsToken || !APNS_TOKEN_PATTERN.test(rawApnsToken))
  ) {
    return json({ ok: false, error: "invalid device routing" }, { status: 400 });
  }
  const deviceKey = await parsedDeviceKeyRequest(payload);
  if (request.method === "DELETE") {
    const deviceOwnership = await attentionDeviceOwnershipRows(env, deviceId, null);
    const observedOwnership = deviceOwnership.find((row) => row.device_id === deviceId);
    // The proof is the APNs token this request sent, never the stored one.
    if (!attentionDeviceOwnershipProven(
      observedOwnership,
      userId,
      deviceKey.presentedKeyHash,
      rawApnsToken,
    )) {
      return attentionDeviceOwnershipUnproven();
    }
    const keyChange = await attentionDeviceKeyChange(observedOwnership, deviceKey);
    const registeredDevice = await env.DB.prepare(`
      select apns_token
      from attention_devices
      where device_id = ?
      limit 1
    `).bind(deviceId).first<{ apns_token: string | null }>();
    const apnsToken = deviceOwnership.find((row) => row.device_id === deviceId)?.apns_token
      ?? rawApnsToken
      ?? registeredDevice?.apns_token
      ?? null;
    const ownershipRows = apnsToken
      ? await attentionDeviceOwnershipRows(env, deviceId, apnsToken)
      : deviceOwnership;
    const staleEpoch = staleAttentionDeviceOwnershipEpoch(
      ownershipRows,
      userId,
      ownershipEpoch,
    );
    if (staleEpoch !== null) {
      return attentionDeviceOwnershipConflict(staleEpoch);
    }
    const conflicts = apnsToken
      ? await env.DB.prepare(`
          select user_id, device_id
          from attention_devices
          where device_id = ? or apns_token = ?
        `).bind(deviceId, apnsToken).all<{ user_id: string; device_id: string }>()
      : await env.DB.prepare(`
          select user_id, device_id
          from attention_devices
          where device_id = ?
        `).bind(deviceId).all<{ user_id: string; device_id: string }>();
    const now = new Date().toISOString();
    const statements: D1PreparedStatement[] = [];
    if (apnsToken) {
      statements.push(releasePriorApnsOwnershipStatement(env, {
        deviceId,
        userId,
        ownershipEpoch,
        apnsToken,
        updatedAt: now,
      }));
    }
    const upsertIndex = statements.length;
    statements.push(attentionDeviceOwnershipUpsertStatement(env, {
      deviceId,
      userId,
      ownershipEpoch,
      apnsToken,
      active: false,
      updatedAt: now,
      keyChange,
      observed: observedOwnership,
    }));
    statements.push(attentionDeviceOwnershipAssertStatement(env, deviceId, userId, ownershipEpoch));
    statements.push(...conflicts.results.flatMap((conflict) =>
      attentionDeviceOwnershipDeleteStatements(env, conflict.user_id, conflict.device_id)
    ));
    let issuedKey: string | null;
    try {
      const results = await env.DB.batch<{ pending_device_key_hash: string | null }>(statements);
      issuedKey = issuedDeviceKey(keyChange, results[upsertIndex]);
    } catch (error) {
      if (isAttentionDeviceOwnershipAssertError(error)) {
        return attentionDeviceOwnershipUnproven();
      }
      if (isStaleAttentionDeviceOwnershipError(error)) {
        return attentionDeviceOwnershipConflict(
          await latestAttentionDeviceOwnershipEpoch(
            env,
            deviceId,
            apnsToken,
            ownershipEpoch,
          ),
        );
      }
      throw error;
    }
    return json({
      ok: true,
      deviceId,
      ownershipEpoch,
      ...(issuedKey ? { deviceKey: issuedKey } : {}),
    });
  }
  const bundleId = requiredString(payload.bundleId, 200);
  const apsEnvironment = payload.apsEnvironment;
  const apnsToken = rawApnsToken;
  const pushToStartToken = payload.pushToStartToken == null
    ? null
    : requiredString(payload.pushToStartToken, 512);
  const clearPushToStartToken = payload.clearPushToStartToken === true;
  if (
    !bundleId
    || (apsEnvironment !== "sandbox" && apsEnvironment !== "production")
    || (apnsToken !== null && (!apnsToken || !APNS_TOKEN_PATTERN.test(apnsToken)))
    || (
      pushToStartToken !== null
      && (!pushToStartToken || !APNS_TOKEN_PATTERN.test(pushToStartToken))
    )
    || (pushToStartToken !== null && clearPushToStartToken)
  ) {
    return json({ ok: false, error: "invalid device routing" }, { status: 400 });
  }
  const ownershipRows = await attentionDeviceOwnershipRows(env, deviceId, apnsToken);
  const observedOwnership = ownershipRows.find((row) => row.device_id === deviceId);
  if (!attentionDeviceOwnershipProven(
    observedOwnership,
    userId,
    deviceKey.presentedKeyHash,
    apnsToken,
  )) {
    return attentionDeviceOwnershipUnproven();
  }
  const staleEpoch = staleAttentionDeviceOwnershipEpoch(
    ownershipRows,
    userId,
    ownershipEpoch,
  );
  if (staleEpoch !== null) {
    return attentionDeviceOwnershipConflict(staleEpoch);
  }
  const keyChange = await attentionDeviceKeyChange(observedOwnership, deviceKey);
  // A physical installation/APNs token belongs to exactly one authenticated
  // account stream at a time.
  const nowIso = new Date().toISOString();
  const conflicts = apnsToken
    ? await env.DB.prepare(`
        select user_id, device_id, lease_expires_at
        from attention_devices
        where not (user_id = ? and device_id = ?)
          and (device_id = ? or apns_token = ?)
      `).bind(userId, deviceId, deviceId, apnsToken).all<{ user_id: string; device_id: string; lease_expires_at: string }>()
    : await env.DB.prepare(`
        select user_id, device_id, lease_expires_at
        from attention_devices
        where not (user_id = ? and device_id = ?)
          and device_id = ?
      `).bind(userId, deviceId, deviceId).all<{ user_id: string; device_id: string; lease_expires_at: string }>();
  const existingDevice = await env.DB
    .prepare("select lease_expires_at from attention_devices where user_id = ? and device_id = ? limit 1")
    .bind(userId, deviceId)
    .first<{ lease_expires_at: string }>();
  const existingOwnership = ownershipRows.find((row) =>
    row.user_id === userId && row.device_id === deviceId
  );
  const ownershipChanged = Boolean(
    existingDevice
    && (
      !existingOwnership
      || existingOwnership.ownership_epoch !== ownershipEpoch
    ),
  );
  const deviceCount = await env.DB
    .prepare("select count(*) as count from attention_devices where user_id = ? and lease_expires_at > ?")
    .bind(userId, nowIso)
    .first<{ count: number }>();
  const destinationConflicts = new Set(
    conflicts.results
      .filter((conflict) => conflict.user_id === userId && conflict.lease_expires_at > nowIso)
      .map((conflict) => conflict.device_id),
  ).size;
  // An expired row re-registering becomes live again, so it takes a slot;
  // an expired conflict is not in the live count, so it is not subtracted.
  const projectedDeviceCount = Number(deviceCount?.count ?? 0)
    - destinationConflicts
    + (existingDevice && existingDevice.lease_expires_at > nowIso ? 0 : 1);
  if (projectedDeviceCount > MAX_ATTENTION_DEVICES) {
    return json({ ok: false, error: "account device limit reached" }, { status: 409 });
  }
  const now = nowIso;
  const leaseExpiresAt = new Date(Date.now() + ATTENTION_DEVICE_LEASE_MS).toISOString();
  const generation = crypto.randomUUID();
  const preferences = isRecord(payload.preferences) ? payload.preferences : {};
  const transferStatements: D1PreparedStatement[] = [];
  if (apnsToken) {
    transferStatements.push(releasePriorApnsOwnershipStatement(env, {
      deviceId,
      userId,
      ownershipEpoch,
      apnsToken,
      updatedAt: now,
    }));
  }
  const upsertIndex = transferStatements.length;
  transferStatements.push(attentionDeviceOwnershipUpsertStatement(env, {
    deviceId,
    userId,
    ownershipEpoch,
    apnsToken,
    active: true,
    updatedAt: now,
    keyChange,
    observed: observedOwnership,
  }));
  transferStatements.push(
    attentionDeviceOwnershipAssertStatement(env, deviceId, userId, ownershipEpoch),
  );
  transferStatements.push(...conflicts.results.flatMap((conflict) =>
    attentionDeviceOwnershipDeleteStatements(env, conflict.user_id, conflict.device_id)
  ));
  // The install now belongs to this account under this id, so an account it
  // leaves, with or without signing out there first, loses the name it gave
  // the phone, and so does an older id of it on this account (same push
  // token), whether its row is deleted here or it signed out before. The
  // pairs are the ones this request already acts on: every ownership row it
  // read (this id, or this push token; the stale-epoch check above passed for
  // each, and the batch releases the token's other rows) and every device row
  // it deletes. This id's own name on this account stays. The names go once
  // the batch below has committed (`forgetDeviceCustomName`).
  const formerOwners = new Map<string, { userId: string; deviceId: string }>();
  for (const former of [
    ...ownershipRows.map((row) => ({ userId: row.user_id, deviceId: row.device_id })),
    ...conflicts.results.map((conflict) => ({ userId: conflict.user_id, deviceId: conflict.device_id })),
  ]) {
    if (former.userId !== userId || former.deviceId !== deviceId) {
      formerOwners.set(`${former.userId}\n${former.deviceId}`, former);
    }
  }
  transferStatements.push(
    env.DB.prepare(`
      insert into attention_devices(
        user_id, device_id, source_machine_key, apns_token, push_to_start_token,
        bundle_id, aps_environment, platform, device_name, preferences_json,
        registered_at, updated_at, lease_expires_at, generation
      ) values (?, ?, null, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(user_id, device_id) do update set
        apns_token = coalesce(excluded.apns_token, attention_devices.apns_token),
        push_to_start_token = case
          when ? then null
          else coalesce(excluded.push_to_start_token, attention_devices.push_to_start_token)
        end,
        bundle_id = excluded.bundle_id,
        aps_environment = excluded.aps_environment,
        platform = excluded.platform,
        device_name = excluded.device_name,
        preferences_json = excluded.preferences_json,
        updated_at = excluded.updated_at,
        lease_expires_at = excluded.lease_expires_at,
        generation = case
          when ? then excluded.generation
          when excluded.apns_token is not null
            and excluded.apns_token is not attention_devices.apns_token
            then excluded.generation
          when excluded.push_to_start_token is not null
            and excluded.push_to_start_token is not attention_devices.push_to_start_token
            then excluded.generation
          when excluded.bundle_id is not attention_devices.bundle_id
            then excluded.generation
          when excluded.aps_environment is not attention_devices.aps_environment
            then excluded.generation
          else attention_devices.generation
        end
    `).bind(
      userId,
      deviceId,
      apnsToken,
      pushToStartToken,
      bundleId,
      apsEnvironment,
      requiredString(payload.platform, 32),
      boundedText(payload.deviceName, 120),
      JSON.stringify(preferences),
      now,
      now,
      leaseExpiresAt,
      generation,
      clearPushToStartToken ? 1 : 0,
      clearPushToStartToken || ownershipChanged ? 1 : 0,
    ),
  );
  if (!clearPushToStartToken) {
    transferStatements.push(
      env.DB.prepare(`
        delete from attention_activity_state
        where user_id = ? and device_id = ? and started = 0
          and exists (
            select 1
            from attention_devices
            where user_id = ? and device_id = ? and generation = ?
          )
      `).bind(userId, deviceId, userId, deviceId, generation),
    );
  }
  if (clearPushToStartToken) {
    transferStatements.push(
      env.DB
        .prepare("delete from attention_activity_tokens where user_id = ? and device_id = ?")
        .bind(userId, deviceId),
      env.DB
        .prepare("delete from attention_activity_state where user_id = ? and device_id = ?")
        .bind(userId, deviceId),
    );
  }
  // D1 batches are transactional: a failed destination insert rolls back all
  // ownership and Live Activity mutations, so a transfer cannot orphan the
  // previous account and an explicit token clear cannot leave stale state.
  let issuedKey: string | null;
  try {
    const results = await env.DB.batch<{ pending_device_key_hash: string | null }>(
      transferStatements,
    );
    issuedKey = issuedDeviceKey(keyChange, results[upsertIndex]);
  } catch (error) {
    if (isAttentionDeviceLimitError(error)) {
      return json({ ok: false, error: "account device limit reached" }, { status: 409 });
    }
    if (isAttentionDeviceOwnershipAssertError(error)) {
      return attentionDeviceOwnershipUnproven();
    }
    if (isStaleAttentionDeviceOwnershipError(error)) {
      return attentionDeviceOwnershipConflict(
        await latestAttentionDeviceOwnershipEpoch(
          env,
          deviceId,
          apnsToken,
          ownershipEpoch,
        ),
      );
    }
    throw error;
  }
  // The move has committed, so none of these entries has a registration any
  // more, and a name can be stored only with one (`mutateAttentionPreferences`'
  // `device`): no rename can put a name back unless the phone registers there
  // again, and then the prune leaves it. Awaited here, as this handler has no
  // `waitUntil`; it never throws.
  for (const former of formerOwners.values()) {
    await forgetDeviceCustomName(env, former.userId, former.deviceId);
  }
  await deliverAccountLiveActivity(env, userId);
  return json({
    ok: true,
    deviceId,
    ownershipEpoch,
    updatedAt: now,
    ...(issuedKey ? { deviceKey: issuedKey } : {}),
  });
}

async function handleActivityTokenRegistration(
  request: Request,
  env: AttentionRelayEnv,
  userId: string,
  deviceId: string,
  activityId: string,
): Promise<Response> {
  if (!requiredString(deviceId, 128) || !requiredString(activityId, 128)) {
    return json({ ok: false, error: "invalid activity target" }, { status: 400 });
  }
  const device = await env.DB
    .prepare("select 1 as found from attention_devices where user_id = ? and device_id = ? and lease_expires_at > ? limit 1")
    .bind(userId, deviceId, new Date().toISOString())
    .first<{ found: number }>();
  if (!device?.found) {
    return json({ ok: false, error: "attention device is not registered" }, { status: 404 });
  }
  if (request.method === "DELETE") {
    const generation = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(`
        update attention_devices
        set generation = ?, updated_at = ?
        where user_id = ? and device_id = ? and lease_expires_at > ?
      `).bind(
        generation,
        new Date().toISOString(),
        userId,
        deviceId,
        new Date().toISOString(),
      ),
      env.DB.prepare(`
        delete from attention_activity_tokens
        where user_id = ? and device_id = ? and activity_id = ?
          and exists (
            select 1
            from attention_devices
            where user_id = ? and device_id = ? and generation = ?
          )
      `).bind(userId, deviceId, activityId, userId, deviceId, generation),
      env.DB.prepare(`
        delete from attention_activity_state
        where user_id = ? and device_id = ? and activity_id = ?
          and exists (
            select 1
            from attention_devices
            where user_id = ? and device_id = ? and generation = ?
          )
      `).bind(userId, deviceId, activityId, userId, deviceId, generation),
    ]);
    // The device is the authority on whether ActivityKit actually materialized
    // an APNs-accepted start. Recompute immediately so active account work can
    // issue a fresh push-to-start instead of remaining stuck forever.
    await deliverAccountLiveActivity(env, userId);
    return json({ ok: true, removed: true });
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  const token = isRecord(payload) ? requiredString(payload.token, 512) : null;
  if (!token || !APNS_TOKEN_PATTERN.test(token)) {
    return json({ ok: false, error: "invalid activity token" }, { status: 400 });
  }
  const generation = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`
      update attention_devices
      set generation = ?, updated_at = ?
      where user_id = ? and device_id = ? and lease_expires_at > ?
    `).bind(generation, now, userId, deviceId, now),
    env.DB.prepare(`
      insert into attention_activity_tokens(
        user_id, device_id, activity_id, token, updated_at
      )
      select ?, ?, ?, ?, ?
      where exists (
        select 1
        from attention_devices
        where user_id = ? and device_id = ? and generation = ?
      )
      on conflict(user_id, device_id, activity_id) do update set
        token = excluded.token,
        updated_at = excluded.updated_at
    `).bind(
      userId,
      deviceId,
      activityId,
      token,
      now,
      userId,
      deviceId,
      generation,
    ),
    env.DB.prepare(`
      insert into attention_activity_state(
        user_id, device_id, activity_id, started, fingerprint, updated_at
      )
      select ?, ?, ?, 1, null, ?
      where exists (
        select 1
        from attention_devices
        where user_id = ? and device_id = ? and generation = ?
      )
      on conflict(user_id, device_id, activity_id) do update set
        started = 1,
        updated_at = excluded.updated_at
    `).bind(
      userId,
      deviceId,
      activityId,
      now,
      userId,
      deviceId,
      generation,
    ),
  ]);
  await deliverAccountLiveActivity(env, userId);
  return json({ ok: true, removed: false });
}

async function handleAuthorizedAttentionAccountRequest(
  request: Request,
  env: AttentionRelayEnv,
  url: URL,
  userId: string,
  /** When the verified bearer was issued (`iat`, epoch ms); null when it names none. */
  tokenIssuedAtMs: number | null,
): Promise<Response | null> {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "attention" || parts[1] !== "account") return null;
  const route = parts.slice(2);
  // A computer the account removed is signed out of the routes that hold the
  // account's secrets and settings (`refuseSignedOutMachine`).
  if (route[0] === "settings" || route[0] === "vault" || route[0] === "passwords") {
    const signedOut = await refuseSignedOutMachine(request, env, userId, tokenIssuedAtMs);
    if (signedOut) return signedOut;
  }
  // Account settings own their own module: they share this Worker's auth and
  // its D1 binding, but nothing else about Attention. Matched first because it
  // is a self-contained prefix and returns null when the path is not its own.
  const settings = await handleAccountSettingsRoute(request, env, url, userId, route);
  if (settings) return settings;
  // The vault is a sibling, never a section of settings: it holds ciphertext
  // this Worker cannot read, and keeping the two routers apart is what keeps a
  // credential from ever being returned by a settings query.
  const vault = await handleAccountVaultRoute(request, env, url, userId, route);
  if (vault) return vault;
  // Passwords: sealed items and the wrapped vault key; also its own module,
  // for the same reason as the vault.
  const passwords = await handlePasswordsRoute(request, env, url, userId, route);
  if (passwords) return passwords;
  if (route.length === 1 && route[0] === "snapshot" && request.method === "GET") {
    return await handleSnapshot(env, userId, url, request);
  }
  if (route.length === 1 && route[0] === "ack" && request.method === "POST") {
    return await handleAcknowledgment(request, env, userId);
  }
  if (route.length === 1 && route[0] === "presence" && request.method === "POST") {
    return await handlePresence(request, env, userId);
  }
  if (route.length === 1 && route[0] === "notify" && request.method === "POST") {
    return await handleCustomNotification(request, env, userId);
  }
  if (route.length === 1 && route[0] === "preferences" && (request.method === "GET" || request.method === "PUT")) {
    return await handlePreferences(request, env, userId);
  }
  if (
    route.length === 3
    && route[0] === "preferences"
    && route[1] === "devices"
    && request.method === "PATCH"
  ) {
    const deviceId = decodePathSegment(route[2]);
    if (deviceId === null) return attentionRouteNotFound();
    return await handleScopePreferences(request, env, userId, "devices", deviceId);
  }
  if (
    route.length === 3
    && route[0] === "preferences"
    && route[1] === "sessions"
    && request.method === "PATCH"
  ) {
    const sessionId = decodePathSegment(route[2]);
    if (sessionId === null) return attentionRouteNotFound();
    return await handleSessionMutePreference(
      request,
      env,
      userId,
      sessionId,
    );
  }
  if (
    route.length === 3
    && route[0] === "preferences"
    && route[1] === "machines"
    && request.method === "PATCH"
  ) {
    const machineKey = decodePathSegment(route[2]);
    if (machineKey === null) return attentionRouteNotFound();
    return await handleScopePreferences(request, env, userId, "machines", machineKey);
  }
  if (
    route.length === 3
    && route[0] === "preferences"
    && route[1] === "projects"
    && request.method === "PATCH"
  ) {
    const projectId = decodePathSegment(route[2]);
    if (projectId === null) return attentionRouteNotFound();
    return await handleScopePreferences(request, env, userId, "projects", projectId);
  }
  if (
    route.length === 2
    && route[0] === "machines"
    && request.method === "DELETE"
  ) {
    const machineKey = decodePathSegment(route[1]);
    if (machineKey === null) return attentionRouteNotFound();
    return await handleAccountMachineRemoval(
      request,
      env,
      url,
      userId,
      machineKey,
    );
  }
  if (
    route.length === 3
    && route[0] === "machines"
    && route[2] === "pairing"
    && request.method === "POST"
  ) {
    const machineKey = decodePathSegment(route[1]);
    if (machineKey === null) return attentionRouteNotFound();
    return await handleAccountMachinePairingRestore(
      request,
      env,
      userId,
      machineKey,
    );
  }
  if (route.length === 1 && route[0] === "devices" && request.method === "GET") {
    return await handleListAttentionDevices(env, userId);
  }
  if (
    route.length === 2
    && route[0] === "devices"
    && (request.method === "PUT" || request.method === "DELETE")
  ) {
    const deviceId = decodePathSegment(route[1]);
    if (deviceId === null) return attentionRouteNotFound();
    return await handleDeviceRegistration(
      request,
      env,
      userId,
      deviceId,
    );
  }
  if (
    route.length === 4
    && route[0] === "devices"
    && route[2] === "activities"
    && (request.method === "PUT" || request.method === "DELETE")
  ) {
    const deviceId = decodePathSegment(route[1]);
    if (deviceId === null) return attentionRouteNotFound();
    const activityId = decodePathSegment(route[3]);
    if (activityId === null) return attentionRouteNotFound();
    return await handleActivityTokenRegistration(
      request,
      env,
      userId,
      deviceId,
      activityId,
    );
  }
  return attentionRouteNotFound();
}

/** A malformed escape in a path segment is a route that does not exist, not a 500. */
function attentionRouteNotFound(): Response {
  return json({ ok: false, error: "not found" }, { status: 404 });
}

export async function handleAttentionAccountRequest(
  request: Request,
  env: AttentionRelayEnv,
  url: URL,
): Promise<Response | null> {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "attention" || parts[1] !== "account") return null;
  const account = await authorizedUser(request, env);
  if ("response" in account) return account.response;
  return await handleAuthorizedAttentionAccountRequest(
    request,
    env,
    url,
    account.userId,
    account.issuedAtMs,
  );
}

/**
 * Retire items whose publisher gave them a finite lifetime. Dropping the rows
 * alone is not enough: protocol 2 deltas never imply deletion, so a client that
 * already holds an expired row would keep it forever once the row stops
 * appearing in snapshot pages. Each account's expired rows leave as tombstones
 * inside one revision so every surface converges on the removal.
 */
async function sweepExpiredAttentionItems(
  env: AttentionRelayEnv,
  now: string,
): Promise<void> {
  const accounts = await env.DB.prepare(`
    select distinct user_id
    from attention_items
    where expires_at is not null and expires_at <= ?
    limit ?
  `).bind(now, MAX_SWEPT_ACCOUNTS_PER_PRUNE).all<{ user_id: string }>();
  for (const account of accounts.results) {
    await commitAttentionRevision(env, account.user_id, [
      env.DB.prepare(`
        insert into attention_tombstones(
          user_id, item_id, source_revision, account_revision, revivable, deleted_at
        )
        select user_id, item_id, source_revision,
          (select revision from attention_revisions where user_id = ?), 0, ?
        from attention_items
        where user_id = ? and expires_at is not null and expires_at <= ?
        on conflict(user_id, item_id) do update set
          source_revision = excluded.source_revision,
          account_revision = excluded.account_revision,
          revivable = 0,
          deleted_at = excluded.deleted_at
        where excluded.source_revision >= attention_tombstones.source_revision
      `).bind(account.user_id, now, account.user_id, now),
      env.DB.prepare(`
        delete from attention_items
        where user_id = ? and expires_at is not null and expires_at <= ?
      `).bind(account.user_id, now),
    ], now);
  }
}

/**
 * Retire rows whose owning machine is gone. The roster-epoch sweep is scoped to
 * one machine and only runs while that machine publishes, so rows survive both
 * a machine-key rotation (the old key never publishes again) and a link deleted
 * out from under them. This is the account-level counterpart: it needs no
 * cooperation from the source machine. Staleness is read from the machine's
 * presence when it still has a link, and from its newest item otherwise, so a
 * machine that is merely quiet between publishes is never swept.
 */
async function sweepOrphanedMachineActivity(
  env: AttentionRelayEnv,
  now: string,
): Promise<void> {
  const staleCutoff = new Date(
    Date.parse(now) - ORPHANED_MACHINE_ACTIVITY_MS,
  ).toISOString();
  const orphans = await env.DB.prepare(`
    select item.user_id as user_id, item.machine_key as machine_key
    from attention_items as item
    left join attention_machine_links as link
      on link.user_id = item.user_id
      and link.machine_key = item.machine_key
    group by item.user_id, item.machine_key
    having coalesce(max(link.last_seen_at), max(item.updated_at)) <= ?
    limit ?
  `).bind(staleCutoff, MAX_SWEPT_ACCOUNTS_PER_PRUNE).all<{
    user_id: string;
    machine_key: string;
  }>();
  for (const orphan of orphans.results) {
    // Not a revocation: the machine was never removed from the account, it just
    // stopped reporting. If it comes back, its next publish relinks and
    // republishes normally.
    await purgeAccountMachineActivity(env, {
      userId: orphan.user_id,
      machineKey: orphan.machine_key,
      now,
      revoke: false,
    });
  }
}

/**
 * The expensive half of Attention maintenance: CRON ONLY, never a request.
 *
 * The sweeps are unbounded scans that fan out into per-account work —
 * `sweepExpiredAttentionItems` runs up to `MAX_SWEPT_ACCOUNTS_PER_PRUNE` SERIAL
 * `commitAttentionRevision` batches, and `sweepOrphanedMachineActivity` runs an
 * unindexed full aggregate over `attention_items` and then calls
 * `purgeAccountMachineActivity` → `deliverAccountLiveActivity` → an outbound
 * APNs fetch per device for each orphan it finds. Hung off device registration
 * and publish (as they were) a routine re-registration paid dozens of
 * subrequests and could hit the Worker CPU/subrequest ceiling on someone else's
 * backlog. Neither sweep is latency-sensitive: retention is measured in days.
 */
export async function sweepAttentionState(env: AttentionRelayEnv): Promise<void> {
  const now = new Date();
  const nowIso = now.toISOString();
  await sweepExpiredAttentionItems(env, nowIso);
  await sweepOrphanedMachineActivity(env, nowIso);
  // Expired device leases fan out into six statements per device, so they are
  // cron work, never request work. A backlog drains over later passes.
  const expiredDevices = await env.DB.prepare(`
    select user_id, device_id
    from attention_devices
    where lease_expires_at <= ?
    order by lease_expires_at
    limit ?
  `).bind(nowIso, MAX_SWEPT_DEVICES_PER_PRUNE).all<{ user_id: string; device_id: string }>();
  for (const device of expiredDevices.results) {
    await deleteExpiredAttentionDeviceOwnership(env, device.user_id, device.device_id, nowIso);
  }
}

/**
 * The cheap half: bounded retention deletes, safe to run opportunistically from
 * a request. Anything added here must stay a pure DELETE over an indexed
 * predicate — per-account or per-device fan-out belongs in `sweepAttentionState`.
 */
export async function pruneAttentionState(env: AttentionRelayEnv): Promise<void> {
  const now = new Date();
  const tombstoneCutoff = new Date(now.getTime() - TOMBSTONE_RETENTION_MS).toISOString();
  const presenceCutoff = new Date(now.getTime() - 10 * 60 * 1_000).toISOString();
  const receiptCutoff = new Date(
    now.getTime() - ATTENTION_DELIVERY_RECEIPT_RETENTION_MS,
  ).toISOString();
  const alertLogCutoff = new Date(
    now.getTime() - ATTENTION_ALERT_LOG_RETENTION_MS,
  ).toISOString();
  await Promise.all([
    env.DB.batch([
      env.DB.prepare(`
        delete from attention_delivery_receipts
        where delivered_at <= ?
      `).bind(receiptCutoff),
      env.DB.prepare(`
        delete from attention_alert_log
        where delivered_at <= ?
      `).bind(alertLogCutoff),
    ]),
    env.DB.prepare("delete from attention_tombstones where deleted_at <= ?")
      .bind(tombstoneCutoff)
      .run(),
    env.DB.prepare("delete from attention_presence where observed_at <= ?")
      .bind(presenceCutoff)
      .run(),
  ]);
}

/** Pure contract helpers exposed only so relay tests can cover trust boundaries. */
export const attentionTestInternals = Object.freeze({
  accountMachineRevokedAt,
  activityPublishAcknowledgments,
  attentionAlertRoutingPayload,
  attentionFullSnapshotUnchanged,
  attentionTombstoneBlocksItem,
  commitAttentionMachineChanges,
  commitActivityReconcileFinal,
  deepLinkForItem,
  deliverAccountLiveActivity,
  deliverAttentionNotifications,
  desktopEscalationDelayMs,
  handleAuthorizedAttentionAccountRequest,
  resolvedMutedSessionIds,
  implicitFullSnapshotTombstone,
  linkMachineToAccount,
  attentionAlertCopy,
  normalizedSnapshotCursor,
  parseAttentionItem,
  purgeAccountMachineActivity,
  refreshActivityMachinePresence,
  resolveActivityDeliveryPreferences,
  sealCapacityTombstones,
  upsertAttentionTombstone,
  MAX_ALERT_AGE_MS,
});
