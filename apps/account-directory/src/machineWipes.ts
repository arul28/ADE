/**
 * "Sign out and wipe" one computer from another computer of the same account.
 * Everything here is per account: a wipe is asked, delivered, listed and
 * confirmed only within the account that owns the computer's row.
 *
 * The account server decides. Asking for a wipe is a removal first: the
 * `revoked_machines` row, the roster delete, the Activity purge and the account
 * project copies all go exactly as `DELETE /account/machines/:key` does, so the
 * computer is refused at once, online or not, whatever code it runs. This
 * module adds the wipe that rides on that removal:
 *
 * 1. `recordMachineWipe` writes the revocation, the wipe and the roster delete
 *    in ONE batch, so there is never a wipe without a revocation or a revoked
 *    computer that kept its row.
 * 2. `pendingWipeForRegister` hands the wipe to the computer on its next
 *    register call (the heartbeat it already makes; no new poll), and only to
 *    a register authenticated as the same account.
 * 3. `handleWipeReceipt` takes the computer's receipt once it wiped. The
 *    receipt is signed with the computer's own Ed25519 identity key, recorded
 *    from its roster row at request time, so no other caller can mark a wipe
 *    done. The compare-then-write is one statement.
 * 4. `listMachineWipes` and `recentlyWipedDeviceIds` give the owner's other
 *    computers the status line and the device ids to drop pairings with.
 */

import { readBoundedBody } from "./sinkUtils";

/** How long a finished or abandoned wipe stays on the machine list. */
export const MACHINE_WIPE_LIST_WINDOW_MS = 30 * 24 * 60 * 60_000;
/** The receipt is a nonce and a signature; anything bigger is not one. */
const MAX_RECEIPT_BODY_BYTES = 4 * 1024;
const MAX_WIPES_LISTED = 50;
/** The same bound the directory puts on a machine key. */
const MAX_MACHINE_KEY_CHARS = 128;
const MAX_DEVICE_IDS = 50;

/** The bytes the computer signs. Kept in step with `machineWipeReceiptMessage` in the brain. */
export function machineWipeReceiptMessage(machineKey: string, nonce: string): string {
  return `daex-machine-wipe-receipt-v1\n${machineKey}\n${nonce}`;
}

export type MachineWipeStatus = {
  machineKey: string;
  deviceId: string | null;
  name: string | null;
  requestedAt: number;
  /** The computer received the wipe on a register call. */
  deliveredAt: number | null;
  /** The computer's signed receipt arrived: its DAEX data is gone. */
  confirmedAt: number | null;
  state: "pending" | "delivered" | "wiped";
  /** What the computer reported it could not remove (codes, never paths); empty before its receipt. */
  gaps: string[];
};

type WipeRow = {
  machine_key: string;
  device_id: string | null;
  name: string | null;
  requested_at: number;
  delivered_at: number | null;
  confirmed_at: number | null;
  gaps: string | null;
};

/** At most this many gap codes, each a short snake_case code. */
const MAX_GAPS = 20;
const GAP_CODE = /^[a-z][a-z_]{0,39}$/;

function parseGaps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((gap): gap is string => typeof gap === "string" && GAP_CODE.test(gap)))].slice(0, MAX_GAPS);
}

function statusOf(row: WipeRow): MachineWipeStatus {
  return {
    machineKey: row.machine_key,
    deviceId: row.device_id,
    name: row.name,
    requestedAt: row.requested_at,
    deliveredAt: row.delivered_at,
    confirmedAt: row.confirmed_at,
    state: row.confirmed_at != null ? "wiped" : row.delivered_at != null ? "delivered" : "pending",
    gaps: (() => {
      try {
        return row.gaps ? parseGaps(JSON.parse(row.gaps)) : [];
      } catch {
        return [];
      }
    })(),
  };
}

function randomNonce(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Record the revocation and the wipe, and drop the roster row, in one batch.
 * A retry of an unfinished wipe keeps its nonce, time and delivery (the
 * computer may already hold that nonce). A finished one starts over: the same
 * key back on the roster means a computer that still has to be wiped.
 */
async function recordMachineWipe(
  db: D1Database,
  args: {
    userId: string;
    machineKey: string;
    deviceId: string | null;
    name: string | null;
    pubkey: string | null;
    requestedBy: string | null;
    nowMs: number;
  },
): Promise<MachineWipeStatus | null> {
  await db.batch([
    db.prepare(`
      -- Not sign_out = 1 (as Remove writes) until the receipt: that answer
      -- signs the computer out on whatever it asks first, and a signed-out
      -- computer can no longer make the register call that hands it the wipe.
      insert into revoked_machines(user_id, machine_key, device_id, pubkey, revoked_at)
      values (?, ?, ?, ?, ?)
      on conflict(user_id, machine_key) do update set
        device_id = coalesce(excluded.device_id, revoked_machines.device_id),
        pubkey = coalesce(excluded.pubkey, revoked_machines.pubkey),
        revoked_at = excluded.revoked_at
    `).bind(args.userId, args.machineKey, args.deviceId, args.pubkey, args.nowMs),
    db.prepare(`
      insert into machine_wipes(user_id, machine_key, device_id, name, pubkey, nonce, requested_at, requested_by)
      values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      on conflict(user_id, machine_key) do update set
        -- Read from the roster row in this batch too: a re-pair may have
        -- brought a new device id, the one other computers must drop.
        device_id = coalesce(
          (select m.device_id from machines m where m.user_id = ?1 and m.machine_key = ?2),
          ?3,
          machine_wipes.device_id
        ),
        name = coalesce(?4, machine_wipes.name),
        -- The re-paired computer's current key, read from its roster row in
        -- this batch: a receipt is verified against the key it holds now.
        pubkey = coalesce(
          (select m.pubkey from machines m where m.user_id = ?1 and m.machine_key = ?2),
          ?5,
          machine_wipes.pubkey
        ),
        nonce = ?6,
        requested_at = ?7,
        requested_by = ?8,
        delivered_at = null,
        confirmed_at = null,
        gaps = null
      -- A finished wipe starts over only when the computer is back on the
      -- roster (it re-paired). A retry after the row went keeps the finished
      -- result: the wiped computer holds no key to sign a new receipt with.
      -- Read here, inside the batch, before its last statement drops the row.
      where machine_wipes.confirmed_at is not null
        and exists (select 1 from machines m where m.user_id = ?1 and m.machine_key = ?2)
    `).bind(
      args.userId,
      args.machineKey,
      args.deviceId,
      args.name,
      args.pubkey,
      randomNonce(),
      args.nowMs,
      args.requestedBy,
    ),
    db.prepare("delete from machines where user_id = ? and machine_key = ?").bind(args.userId, args.machineKey),
    // Removing wins over hiding, as on a plain Remove.
    db.prepare("delete from forgotten_machines where user_id = ? and machine_key = ?").bind(args.userId, args.machineKey),
  ]);
  const row = await db.prepare(`
    select machine_key, device_id, name, requested_at, delivered_at, confirmed_at, gaps
      from machine_wipes
     where user_id = ? and machine_key = ?
  `).bind(args.userId, args.machineKey).first<WipeRow>();
  return row ? statusOf(row) : null;
}

/**
 * `DELETE /account/machines/:key?wipe=1&from=<caller's key>`: the removal plus
 * a wipe. Writes the revocation, the wipe and the roster delete in one batch,
 * so the rest of the removal only purges. Answers a Response when it refuses.
 *
 * Refused for the caller's own computer (it signs out the normal way) and for
 * a DAEX Cloud computer (its Delete destroys the whole disk, which is more than
 * a wipe). `from` is the client's word and guards only against a mistake.
 */
export async function requestMachineWipe(
  db: D1Database,
  args: {
    userId: string;
    machineKey: string;
    /** The computer's roster row, or null on a retry after it went. */
    existing: { device_id: string | null; name: string | null; custom_name: string | null; pubkey: string | null } | null;
    from: string | null;
  },
): Promise<MachineWipeStatus | Response> {
  const { userId, machineKey, existing } = args;
  const from = args.from?.trim().slice(0, MAX_MACHINE_KEY_CHARS) || null;
  if (from && from === machineKey) {
    return jsonResponse({
      error: "This is the computer you are using. Sign out of it from its own Account page instead.",
      code: "cannot_wipe_self",
    }, 409);
  }
  const cloud = await db.prepare(`
    select 1 as found from cloud_computers
     where user_id = ? and lower(machine_key) = lower(?) and deleted_at is null
  `).bind(userId, machineKey).first<{ found: number }>();
  if (cloud) {
    return jsonResponse({
      error: "This is a DAEX Cloud computer. Delete it from DAEX Cloud instead; that erases its whole disk.",
      code: "cloud_computer",
    }, 409);
  }
  if (!existing && !(await machineWipeExists(db, userId, machineKey))) {
    return jsonResponse({ error: "machine not found" }, 404);
  }
  const status = await recordMachineWipe(db, {
    userId,
    machineKey,
    deviceId: existing?.device_id ?? null,
    name: existing ? (existing.custom_name ?? existing.name) : null,
    pubkey: existing?.pubkey ?? null,
    requestedBy: from,
    nowMs: Date.now(),
  });
  return status ?? jsonResponse({ error: "wipe was not stored" }, 500);
}

/** Whether this account already asked to wipe this computer (a retry after the row went). */
async function machineWipeExists(db: D1Database, userId: string, machineKey: string): Promise<boolean> {
  const row = await db.prepare("select 1 as found from machine_wipes where user_id = ? and machine_key = ?")
    .bind(userId, machineKey)
    .first<{ found: number }>();
  return Boolean(row);
}

/**
 * This account's unfinished wipe of this machine key, or null. Marks it
 * delivered the first time (one statement, guarded on `delivered_at is
 * null`). Called only when the gate saw one, so a healthy heartbeat pays the
 * gate's one read and nothing here. Never across accounts: see the gate.
 */
export async function pendingWipeForRegister(
  db: D1Database,
  userId: string,
  machineKey: string,
  nowMs: number,
): Promise<{ nonce: string; requestedAt: number } | null> {
  const row = await db.prepare(`
    select nonce, requested_at, delivered_at
      from machine_wipes
     where user_id = ? and machine_key = ? and confirmed_at is null
  `).bind(userId, machineKey).first<{ nonce: string; requested_at: number; delivered_at: number | null }>();
  if (!row) return null;
  if (row.delivered_at == null) {
    await db.prepare(`
      update machine_wipes set delivered_at = ?
       where user_id = ? and machine_key = ? and nonce = ? and delivered_at is null
    `).bind(nowMs, userId, machineKey, row.nonce).run();
  }
  return { nonce: row.nonce, requestedAt: row.requested_at };
}

export async function listMachineWipes(db: D1Database, userId: string, nowMs: number): Promise<MachineWipeStatus[]> {
  const rows = (await db.prepare(`
    select machine_key, device_id, name, requested_at, delivered_at, confirmed_at, gaps
      from machine_wipes
     where user_id = ? and requested_at > ?
     order by requested_at desc
     limit ?
  `).bind(userId, nowMs - MACHINE_WIPE_LIST_WINDOW_MS, MAX_WIPES_LISTED).all<WipeRow>()).results ?? [];
  return rows.map(statusOf);
}

/**
 * Device ids of this account's wiped computers, newest first, for the
 * heartbeat answer. No time window: a computer that was off for months must
 * still learn to drop its pairing with them. Bounded by count instead.
 */
export async function listWipedDeviceIds(db: D1Database, userId: string): Promise<string[]> {
  const rows = (await db.prepare(`
    select device_id
      from machine_wipes
     where user_id = ? and device_id is not null
     order by requested_at desc
     limit ?
  `).bind(userId, MAX_DEVICE_IDS).all<{ device_id: string }>()).results ?? [];
  return rows.map((row) => row.device_id);
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

export async function verifyEd25519Signature(pubkey: string, message: string, signature: string): Promise<boolean> {
  // Computers publish `ed25519:<base64>` (`accountMachinePublisherService.ts`); a bare key is accepted too.
  const keyBytes = decodeBase64(pubkey.startsWith("ed25519:") ? pubkey.slice("ed25519:".length) : pubkey);
  const signatureBytes = decodeBase64(signature);
  if (!keyBytes || keyBytes.byteLength !== 32 || !signatureBytes || signatureBytes.byteLength !== 64) return false;
  try {
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signatureBytes, new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

/**
 * `POST /account/machines/:key/wipe-receipt`, from the wiped computer. No
 * bearer: the computer signed out before it sent this. The nonce names the
 * wipe and the signature proves the computer itself sent it.
 */
export async function handleWipeReceipt(
  request: Request,
  db: D1Database,
  machineKey: string,
  nowMs: number,
  /**
   * Runs once, when this receipt is the one that confirmed the wipe: the
   * computer's kept sign-ins end only now, since ending them earlier would
   * stop it from collecting the wipe. A failure here never fails the receipt.
   */
  onConfirmed?: (userId: string) => Promise<void>,
): Promise<Response> {
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  let raw: unknown;
  try {
    const body = await readBoundedBody(request, MAX_RECEIPT_BODY_BYTES);
    if (!body.ok) return jsonResponse({ error: "request body too large" }, 413);
    raw = JSON.parse(body.text);
  } catch {
    return jsonResponse({ error: "invalid request body" }, 400);
  }
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  const nonce = typeof record?.nonce === "string" ? record.nonce.trim() : "";
  const signature = typeof record?.signature === "string" ? record.signature.trim() : "";
  if (!nonce || nonce.length > 128 || signature.length > 256) {
    return jsonResponse({ error: "invalid request body" }, 400);
  }
  const row = await db.prepare(`
    select user_id, pubkey, confirmed_at
      from machine_wipes
     where machine_key = ? and nonce = ?
  `).bind(machineKey, nonce).first<{ user_id: string; pubkey: string | null; confirmed_at: number | null }>();
  if (!row) return jsonResponse({ error: "no such wipe", code: "wipe_not_found" }, 404);
  if (row.confirmed_at != null) return jsonResponse({ ok: true, confirmedAt: row.confirmed_at });
  // Only the computer's own key proves it wiped. A computer that never
  // published one stays "wiping": the nonce alone went to any register under
  // this account and this key, which is not proof the computer itself acted.
  if (!row.pubkey || !(await verifyEd25519Signature(row.pubkey, machineWipeReceiptMessage(machineKey, nonce), signature))) {
    return jsonResponse({ error: "receipt signature does not match this computer", code: "wipe_receipt_invalid" }, 403);
  }
  // Compare and write in one statement: a second receipt changes nothing.
  // The gaps are the computer's word (not covered by the signature, which it
  // made before it knew them); they only ever weaken the "wiped" claim.
  // The same batch signs the old key out from now (as Remove does) and queues its kept
  // grants for the minute cron, so a confirmed wipe never leaves a sign-in
  // with nothing left to end it. Both run only when this receipt confirmed.
  const confirmedNow = `exists (
        select 1 from machine_wipes w
         where w.user_id = ?1 and w.machine_key = ?2 and w.nonce = ?3 and w.confirmed_at = ?4
      )`;
  const [confirmed] = await db.batch([
    db.prepare(`
      update machine_wipes
         set confirmed_at = ?4, delivered_at = coalesce(delivered_at, ?4), gaps = ?5
       where user_id = ?1 and machine_key = ?2 and nonce = ?3 and confirmed_at is null
    `).bind(row.user_id, machineKey, nonce, nowMs, JSON.stringify(parseGaps(record?.gaps))),
    db.prepare(`
      update revoked_machines set reason = 'removed', sign_out = 1, revoked_at = ?4
       where user_id = ?1 and machine_key = ?2 and ${confirmedNow}
    `).bind(row.user_id, machineKey, nonce, nowMs),
    db.prepare(`
      update machine_grants
         set revoke_requested_at = coalesce(revoke_requested_at, ?4),
             revoke_next_at = case when revoke_next_at is null or revoke_next_at > ?4 then ?4 else revoke_next_at end
       where user_id = ?1 and machine_key = ?2 and ${confirmedNow}
    `).bind(row.user_id, machineKey, nonce, nowMs),
  ]);
  if (onConfirmed && Number(confirmed?.meta?.changes ?? 0) > 0) {
    try {
      await onConfirmed(row.user_id);
    } catch {
      // The wipe is confirmed either way; the caller reports its own failure.
    }
  }
  return jsonResponse({ ok: true, confirmedAt: nowMs });
}
