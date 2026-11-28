import { createKeyedPromiseCache } from "../../../../shared/expiringPromiseCache";

/**
 * The live read of one PR's detail through one machine, shared by every pane
 * that shows it. A pane that mounts again (a page shown again, a row that
 * changed shape) joins a read in flight, or reuses one that finished in the
 * last 30 s, instead of sending the PR's GitHub reads again.
 */
const DETAIL_LIVE_LOAD_FRESH_MS = 30_000;
const DETAIL_LIVE_LOAD_MAX_ENTRIES = 50;

const liveLoads = createKeyedPromiseCache<void>({
  ttlMs: DETAIL_LIVE_LOAD_FRESH_MS,
  maxEntries: DETAIL_LIVE_LOAD_MAX_ENTRIES,
});

/** The machine the pane reads through, the PR's coordinates, and the row id it is shown under. */
export function prDetailLiveLoadKey(
  pinKey: string,
  pr: { id: string; repoOwner: string; repoName: string; githubPrNumber: number },
): string {
  return `${pinKey}|${pr.repoOwner.toLowerCase()}/${pr.repoName.toLowerCase()}#${pr.githubPrNumber}|${pr.id}`;
}

/**
 * Runs `load` unless a read of `key` is in flight or finished in the last
 * 30 s. `"loaded"` means this call ran it; `"shared"` means another pane's
 * read answered, and the caller shows what that read kept.
 */
export async function readPrDetailLive(key: string, load: () => Promise<void>): Promise<"loaded" | "shared"> {
  let ran = false;
  await liveLoads.read(key, async () => {
    ran = true;
    await load();
  });
  return ran ? "loaded" : "shared";
}

/** The next read of `key` asks again (what the last one kept is gone). */
export function forgetPrDetailLive(key: string): void {
  liveLoads.delete(key);
}
