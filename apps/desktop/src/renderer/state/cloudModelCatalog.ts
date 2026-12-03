import { useEffect, useSyncExternalStore } from "react";
import type { CloudModelCatalog } from "../../shared/accountCloudLaunches";
import { decodePiRegistryId } from "../../shared/modelRegistry";
import { isAdeAvailable } from "../lib/adeAvailability";
import { BRAND } from "../../shared/brand";

/**
 * The model list for a chat on ADE Cloud before any computer exists
 * (`GET /cloud/models?freeModels=1`), read once per page and kept. The same
 * for every account except the DAEX Free Models rows, which come only where
 * their switch reaches the account (the picker also checks the account
 * state). Plus the person's last pick, so the next chat starts on it.
 */

type CatalogState = { catalog: CloudModelCatalog | null; error: string | null; loading: boolean };

let state: CatalogState = { catalog: null, error: null, loading: false };
const listeners = new Set<() => void>();

function set(next: CatalogState): void {
  state = next;
  for (const listener of listeners) listener();
}

/** ADE Web reads the account server itself; the desktop asks its main process, which holds the account sign-in. */
function catalogReader(): (() => Promise<CloudModelCatalog | null>) | null {
  if (typeof window === "undefined") return null;
  const web = window.ade?.cloudLaunches?.models;
  if (isAdeAvailable(web)) return web;
  const desktop = window.ade?.cloud?.modelCatalog;
  return isAdeAvailable(desktop) ? desktop : null;
}

async function load(): Promise<void> {
  const read = catalogReader();
  if (!read || state.loading) return;
  set({ ...state, loading: true, error: null });
  try {
    const catalog = await read();
    if (!catalog) throw new Error(`${BRAND.CLOUD_NAME} didn't list its models.`);
    set({ catalog, error: null, loading: false });
  } catch (error) {
    set({ ...state, error: error instanceof Error ? error.message : String(error), loading: false });
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const read = () => state;

export function useCloudModelCatalog(enabled: boolean): CatalogState & { retry: () => void } {
  const snapshot = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    // Each time a reader turns on, so a list that failed (signed out, offline) is asked for again.
    if (enabled && !state.catalog && !state.loading) void load();
  }, [enabled]);
  return { ...snapshot, retry: () => void load() };
}

const LAST_MODEL_KEY = "ade.cloudChat.lastModel.v1";

export type CloudModelPick = { provider: string; modelId: string };

export function readLastCloudModel(): CloudModelPick | null {
  try {
    const raw = window.localStorage.getItem(LAST_MODEL_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<CloudModelPick>) : null;
    return parsed && typeof parsed.provider === "string" && typeof parsed.modelId === "string"
      ? { provider: parsed.provider, modelId: parsed.modelId }
      : null;
  } catch {
    return null;
  }
}

export function saveLastCloudModel(pick: CloudModelPick): void {
  try {
    window.localStorage.setItem(LAST_MODEL_KEY, JSON.stringify(pick));
  } catch {
    // This browser's copy only.
  }
}

/** The pick to start on: the last one while the list still has it, else the first provider's default. */
export function defaultCloudModel(catalog: CloudModelCatalog | null): CloudModelPick | null {
  if (!catalog) return null;
  const last = readLastCloudModel();
  if (last) {
    const provider = catalog.providers.find((entry) => entry.provider === last.provider);
    if (provider?.models.some((model) => model.id === last.modelId)) return last;
  }
  // Providers that sign in on the computer come first; a key or desktop sign-in needs a step before.
  const first = catalog.providers.find((entry) => entry.remoteSignIn === "device" || entry.remoteSignIn === "url_paste")
    ?? catalog.providers[0];
  // The default only when the list has it: the picker shows and sends the same model.
  const modelId = (first?.models.some((model) => model.id === first.defaultModelId) ? first.defaultModelId : null)
    ?? first?.models[0]?.id
    ?? null;
  return first && modelId ? { provider: first.provider, modelId } : null;
}

/** Runtime-discovered prefixes whose carried/API-key models can extend `/cloud/models` on desktop. */
const CLOUD_RUNTIME_UNION_PREFIXES: Readonly<Record<string, string>> = {
  cursor: "cursor/",
  droid: "droid/",
  copilot: "github-copilot/",
  grok: "xai/",
  devin: "devin/",
  kimi: "moonshot/",
};

const LOCAL_ONLY_PI_PROVIDERS = new Set(["ollama", "lmstudio"]);

function isCloudEligiblePiRuntimeModelId(id: string): boolean {
  const decoded = decodePiRegistryId(id);
  if (!decoded) return false;
  return !LOCAL_ONLY_PI_PROVIDERS.has(decoded.providerId.trim().toLowerCase());
}

/**
 * Model ids a new DAEX Cloud draft may pick from.
 *
 * Every provider in `GET /cloud/models` contributes its listed ids:
 * - Antigravity on DAEX Cloud runs on the Google sign-in carried from the
 *   person's own computer, so when this computer's runtime catalog has live
 *   `antigravity/*` models those lead (so account-specific models and picker
 *   Refresh work at once); otherwise `GET /cloud/models` leads, falling back
 *   to this build's curated Antigravity rows when an older account-directory
 *   deploy returned none.
 * - Pi (`pi/*`, excluding local Ollama/LM Studio providers) and the other
 *   live-catalog cloud providers (Cursor, Droid, Copilot, Grok, Devin, Kimi)
 *   union their runtime-discovered models with `GET /cloud/models` so desktop
 *   drafts see the account's full live list instead of only fallback rows.
 */
export function resolveAdeCloudDraftModelIds(
  catalog: CloudModelCatalog | null | undefined,
  runtimeModelIds: readonly string[] = [],
  antigravityFallbackIds: readonly string[] = [],
): string[] {
  if (!catalog) return [];
  const normalizedRuntimeIds = runtimeModelIds.map((id) => id.trim()).filter(Boolean);
  const liveAntigravityIds = normalizedRuntimeIds.filter((id) => id.startsWith("antigravity/"));
  const ids: string[] = [];
  for (const provider of catalog.providers) {
    if (provider.provider === "antigravity") {
      if (liveAntigravityIds.length > 0) {
        ids.push(...liveAntigravityIds);
      } else if (provider.models.length > 0) {
        ids.push(...provider.models.map((model) => model.id));
      } else {
        ids.push(...antigravityFallbackIds);
      }
      continue;
    }
    ids.push(...provider.models.map((model) => model.id));
    if (provider.provider === "pi") {
      ids.push(...normalizedRuntimeIds.filter(isCloudEligiblePiRuntimeModelId));
      continue;
    }
    const unionPrefix = CLOUD_RUNTIME_UNION_PREFIXES[provider.provider];
    if (unionPrefix) {
      ids.push(...normalizedRuntimeIds.filter((id) => id.startsWith(unionPrefix)));
    }
  }
  return [...new Set(ids)];
}
