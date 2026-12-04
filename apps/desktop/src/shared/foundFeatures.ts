/**
 * Features a person has found: the ADE Tips they have actually used, not just
 * read. A tip is found the first time its feature does its job (a phone pairs,
 * a scheduled send goes out, a PR is opened from DAEX), wherever that happens:
 * this computer, another one, DAEX Cloud, the phone or the `daex` CLI.
 *
 * Each writer keeps its own account-wide setting, `features.found.<writer>`:
 * a brain writes `m-<sync device id>` for what ran on its machine, a window
 * writes `w-<window install id>` for what only a window can see (home
 * widgets, grid view, shortcuts). One writer per key, so two machines finding
 * something in the same minute never overwrite each other; a reader joins
 * every key, keeping the earliest time for each feature.
 *
 * Nothing is backfilled: a feature counts from the first time it is used after
 * this shipped. Ids are ADE Tips ids (`renderer/onboarding/adeTips.ts`).
 */

/** The ADE Tips that can be found, grouped as ADE Tips groups them. */
export const FOUND_FEATURE_IDS = [
  // Agents
  "at-menu",
  "handoff",
  "side-chats",
  "import-chats",
  "voice",
  "run-code-block",
  "ios-simulator",
  "cli-chats",
  "comments",
  "rewind",
  "scenes",
  "steer",
  "terminal-watch",
  "another-account",
  "custom-provider",
  "recently-deleted",
  // Project brain
  "cto",
  "automations",
  "scheduled-sends",
  // Machines
  "phone",
  "connect-machine",
  "ade-cloud",
  "other-machine-commands",
  "sign-in-once",
  "keep-awake",
  "simulator-on-phone",
  "web-app",
  "beta-track",
  // Integrations
  "connect-cards",
  "ade-mcp",
  "issues",
  "mcp-once",
  "cloud-agents",
  // Git
  "lanes",
  "prs",
  "stacked-prs",
  "files",
  "share-lane",
  "pr-watch",
  "deep-links",
  // Make it yours
  "home-widgets",
  "grid-view",
  "quick-slots",
  "keyboard",
  "music",
  // Safety
  "proof",
  "private-desktop",
  "secrets",
] as const;

export type FoundFeatureId = (typeof FOUND_FEATURE_IDS)[number];

const FOUND_IDS: ReadonlySet<string> = new Set(FOUND_FEATURE_IDS);

export function isFoundFeatureId(value: unknown): value is FoundFeatureId {
  return typeof value === "string" && FOUND_IDS.has(value);
}

/** When `id` (any tip id) was first found, or undefined. */
export function foundAt(found: FoundFeatures, id: string): number | undefined {
  return isFoundFeatureId(id) ? found[id] : undefined;
}

/** Overall progress across every findable tip, without loading the full tips catalog. */
export function totalFoundProgress(found: FoundFeatures): { found: number; total: number } {
  let count = 0;
  for (const id of FOUND_FEATURE_IDS) {
    if (found[id] !== undefined) count += 1;
  }
  return { found: count, total: FOUND_FEATURE_IDS.length };
}

/** Feature id → when it was first found (epoch ms). */
export type FoundFeatures = Partial<Record<FoundFeatureId, number>>;

/** The stored value of one writer's key. */
export type FoundFeaturesRecord = { v: 1; found: FoundFeatures };

const KEY_PREFIX = "features.found.";
/** The relay's key alphabet (`accountSettingsScope.ts`), with room for the prefix. */
const WRITER_PATTERN = /^[A-Za-z0-9_-]{1,96}$/;
/** Before this shipped; an earlier time is not one this wrote. */
const EARLIEST_MS = Date.UTC(2026, 10, 1);

/** The account-wide key one writer keeps; null when the id would not make a valid key. */
export function foundFeaturesKey(kind: "machine" | "window", writerId: string | null | undefined): string | null {
  const id = writerId?.trim();
  if (!id) return null;
  const writer = `${kind === "machine" ? "m" : "w"}-${id}`;
  return WRITER_PATTERN.test(writer) ? `${KEY_PREFIX}${writer}` : null;
}

function isFoundFeaturesKey(key: string): boolean {
  return key.startsWith(KEY_PREFIX) && WRITER_PATTERN.test(key.slice(KEY_PREFIX.length));
}

/** The valid part of one stored value: known ids with plausible times. */
export function readFoundFeatures(value: unknown, now = Date.now()): FoundFeatures {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as { found?: unknown }).found : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: FoundFeatures = {};
  for (const [id, at] of Object.entries(raw as Record<string, unknown>)) {
    if (!isFoundFeatureId(id)) continue;
    // A clock a little ahead is fine; a time far in the future is not one this wrote.
    if (typeof at !== "number" || !Number.isFinite(at) || at < EARLIEST_MS || at > now + 24 * 3_600_000) continue;
    out[id] = at;
  }
  return out;
}

/** Both in one, keeping the earlier time for a feature in both. */
function mergeFoundFeatures(left: FoundFeatures, right: FoundFeatures): FoundFeatures {
  const out: FoundFeatures = { ...left };
  for (const [id, at] of Object.entries(right) as Array<[FoundFeatureId, number]>) {
    const current = out[id];
    out[id] = current === undefined ? at : Math.min(current, at);
  }
  return out;
}

/** Every writer's key in a settings list, joined. */
export function joinFoundFeatures(rows: ReadonlyArray<{ key: string; value: unknown }>, now = Date.now()): FoundFeatures {
  let out: FoundFeatures = {};
  for (const row of rows) {
    if (isFoundFeaturesKey(row.key)) out = mergeFoundFeatures(out, readFoundFeatures(row.value, now));
  }
  return out;
}
