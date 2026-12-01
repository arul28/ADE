import type { CloudDb } from "./store";

/**
 * Instant server switches (rows of `cloud_settings`, beside the server's own keys): the owner flips
 * one with the account test tool (`POST /cloud/owner/settings`,
 * `scripts/cloud-owner.mjs`) and the next request reads it, no deploy.
 *
 * A switch with a deploy variable is held under it: the variable is the
 * highest the switch may go (`off` there is a hard off whatever the row
 * says). A switch with no row reads its first value, which is always off;
 * for the numbers (`ad_discount_pct`, `ad_window_minutes`, the `*_minutes`
 * ones) it is the starting value.
 */
export const CLOUD_SETTINGS = {
  /** Sponsored cards and the Index (`gravity.ts`); held under `GRAVITY_ADS`. */
  gravity_ads: ["off", "testers", "all"],
  /** Real ads and real Index picks instead of Gravity's test ads; held under `GRAVITY_LIVE` (`1`). */
  gravity_live: ["off", "on"],
  /**
   * Where sponsored cards show (`CloudSponsoredFormat`): one format for
   * everyone, or `split`, each account held to one of the three by its id. An
   * account the owner set (`cloud_sponsored_formats`) keeps its own.
   */
  gravity_format: ["below_reply", "above_prompt", "inline", "split"],
  /**
   * The split's weights in percent, in the order under the reply, inline,
   * above the prompt box. Only new accounts follow a change: an account keeps
   * the arm it was first given (`cloud_sponsored_formats`).
   */
  gravity_format_split: ["70-20-10", "80-15-5", "60-25-15", "50-30-20", "34-33-33"],
  /**
   * ADE Free Models (`freeModels.ts`), Gravity's hosted models; held under
   * `GRAVITY_INFERENCE`. `all` reaches accounts that aren't testers only
   * while `gravity_live` is in force: no free inference behind test ads.
   */
  gravity_inference: ["off", "testers", "all"],
  /**
   * DAEX Free Models' paid fallback (`freeModelsFallback.ts`): at `on`, a call
   * Gravity's capacity refused goes to a second upstream DAEX pays for; at
   * `only`, every call the fallback serves goes there first and Gravity is
   * asked only when it can't take one. Held under `FREE_MODELS_FALLBACK`, and
   * off without `OPENROUTER_FREE_MODELS_KEY`.
   */
  free_models_fallback: ["off", "on", "only"],
  /** The fallback's spend a UTC day for every account together, in dollars. The first value is the start (20). */
  free_models_fallback_daily_usd: ["20", "5", "10", "40", "80"],
  /** The fallback's spend a UTC day for one account, in dollars. The first value is the start (5). */
  free_models_fallback_account_daily_usd: ["5", "1", "2", "10", "20"],
  /**
   * Pricing v3 (`adPrice.ts`): the ad price, the credit scale of 10, the
   * iPhone at 5 credits a minute and ads on every plan. `testers` reaches the
   * accounts in `cloud_sponsored_testers`. Held under `PRICING_V3` (unset or
   * `off`: a hard off). At `off` every answer is today's.
   */
  pricing_v3: ["off", "testers", "all"],
  /**
   * The ad price's discount in percent. Not a switch: the first value is the
   * start (20), and the ad rates round down to whole shown credits
   * (`adRateMilli` in `plans.ts`). A change applies from the next minute.
   */
  ad_discount_pct: ["20", "0", "5", "10", "15", "25", "30", "35", "40", "45", "50"],
  /** How long a message sent or a finished reply keeps a computer at the ad price, in minutes. The first value is the start (60). */
  ad_window_minutes: ["60", "5", "10", "15", "30", "45", "90", "120", "240", "480", "720", "1440"],
  /**
   * Timed cards (`sponsoredCards.ts`): a running turn's card, docked above the
   * prompt box, every `gravity_timed_minutes` while a person is there, only
   * for a turn whose own card request was sent with its message. `testers`
   * reaches the accounts in `cloud_sponsored_testers`. At `off` every answer
   * is today's.
   */
  gravity_timed_cards: ["off", "testers", "all"],
  /**
   * Routed cards (`sponsoredCards.ts`): a card in the chat that made a lane on
   * its own cloud computer, for that lane's computer. At `off` every answer is today's.
   */
  gravity_routed_cards: ["off", "testers", "all"],
  /** Minutes between a chat's (and a computer's) timed cards. The first value is the start (15). */
  gravity_timed_minutes: ["15", "5", "10", "20", "30", "45", "60"],
  /** Minutes between two timed or routed cards of one account, across its chats and devices. The first value is the start (5). */
  gravity_card_gap_minutes: ["5", "2", "3", "10", "15", "30"],
  /**
   * Timed card requests one account may make a UTC day, their own count
   * (`card_request`), apart from a reply's. The first value is the start (60).
   */
  gravity_card_daily: ["60", "20", "30", "40", "90", "120"],
  /**
   * Routed card requests one account may make a UTC day, their own count
   * (`routed_request`), apart from a reply's and a timed card's. The first
   * value is the start (96).
   */
  gravity_routed_daily: ["96", "24", "48", "72", "120", "144", "192"],
  /** Minutes since the person's last key or pointer input in the window for a timed or routed card (only those). The first value is the start (5). */
  gravity_active_minutes: ["5", "2", "3", "10", "15", "30"],
  /**
   * The DAEX Cloud Mac (`macSwitch.ts`): nobody, the owner's testers by email
   * (`cloud_mac_testers`), or everyone. Held under the NoMac key: no key, off.
   */
  mac_computers: ["off", "testers", "all"],
  /** Minutes with no work before a Mac stops (it keeps only its drive). */
  mac_idle_stop_minutes: ["5", "3", "10", "15"],
} as const satisfies Record<string, readonly [string, ...string[]]>;

export type CloudSettingKey = keyof typeof CLOUD_SETTINGS;
export type CloudSettingValue<K extends CloudSettingKey> = (typeof CLOUD_SETTINGS)[K][number];
export type CloudSettings = { [K in CloudSettingKey]: CloudSettingValue<K> };

export const isCloudSettingKey = (value: unknown): value is CloudSettingKey =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(CLOUD_SETTINGS, value);

export function isCloudSettingValue<K extends CloudSettingKey>(key: K, value: unknown): value is CloudSettingValue<K> {
  return typeof value === "string" && (CLOUD_SETTINGS[key] as readonly string[]).includes(value);
}

/** Every switch as stored, each missing or unknown one at its first value (off). One read. */
export async function readCloudSettings(env: CloudDb): Promise<CloudSettings> {
  const rows = await env.DB.prepare("select key, value from cloud_settings where key in (select value from json_each(?))")
    .bind(JSON.stringify(Object.keys(CLOUD_SETTINGS))).all<{ key: string; value: string }>();
  const stored = new Map((rows.results ?? []).map((row) => [row.key, row.value]));
  const settings = {} as Record<CloudSettingKey, string>;
  for (const key of Object.keys(CLOUD_SETTINGS) as CloudSettingKey[]) {
    const value = stored.get(key);
    settings[key] = isCloudSettingValue(key, value) ? value : CLOUD_SETTINGS[key][0];
  }
  return settings as CloudSettings;
}

/** When a switch last changed, or null for one never set. */
export async function settingChangedAt(env: CloudDb, key: CloudSettingKey): Promise<number | null> {
  const row = await env.DB.prepare("select updated_at from cloud_settings where key = ?").bind(key).first<{ updated_at: number }>();
  return row?.updated_at ?? null;
}

/** `value`, held under `ceiling` (both in the switch's own order): the lower of the two. */
export function heldUnder<K extends CloudSettingKey>(key: K, value: CloudSettingValue<K>, ceiling: CloudSettingValue<K>): CloudSettingValue<K> {
  const order = CLOUD_SETTINGS[key] as readonly string[];
  return order.indexOf(value) <= order.indexOf(ceiling) ? value : ceiling;
}

/** Writes one switch and its change log row in one batch. */
export async function writeCloudSetting<K extends CloudSettingKey>(env: CloudDb, key: K, value: CloudSettingValue<K>, note: string | null, now: number): Promise<void> {
  await env.DB.batch([
    // `updated_at` is when the value last changed (a re-ask keys on it): writing the same value again keeps it.
    env.DB.prepare(`
      insert into cloud_settings (key, value, updated_at) values (?, ?, ?)
      on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at where cloud_settings.value <> excluded.value
    `).bind(key, value, now),
    ownerLogStatement(env, now, "setting", null, { key, value, note }),
  ]);
}

/** One row of the owner's change log: every switch and account test change. */
export function ownerLogStatement(env: CloudDb, now: number, action: string, userId: string | null, detail: Record<string, unknown>): D1PreparedStatement {
  return env.DB.prepare("insert into cloud_owner_log (at, action, user_id, detail) values (?, ?, ?, ?)")
    .bind(now, action, userId, JSON.stringify(detail));
}
