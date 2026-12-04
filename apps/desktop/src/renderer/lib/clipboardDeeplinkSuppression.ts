import { looksLikeAdeDeeplink } from "../../shared/deeplinks";

const STORAGE_KEY = "ade.clipboardDeeplink.suppressed";
const MAX_REMEMBERED = 50;

const suppressed = new Set<string>();
const listeners = new Set<(url: string) => void>();
let hydrated = false;

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  try {
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === "string" && item) suppressed.add(item);
      }
    }
  } catch {
    // Best-effort persistence only.
  }
}

function persist(): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    const entries = [...suppressed];
    const trimmed = entries.length > MAX_REMEMBERED ? entries.slice(-MAX_REMEMBERED) : entries;
    if (trimmed.length !== entries.length) {
      suppressed.clear();
      for (const item of trimmed) suppressed.add(item);
    }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore quota / unavailable storage.
  }
}

/**
 * Mark a DAEX deeplink as already handled (copied inside DAEX, opened, or
 * dismissed) so `ClipboardDeeplinkBanner` never prompts the user to open it.
 */
export function suppressClipboardDeeplink(text: string | null | undefined): void {
  if (!text) return;
  const trimmed = text.trim();
  if (!trimmed || !looksLikeAdeDeeplink(trimmed)) return;
  hydrate();
  suppressed.add(trimmed);
  persist();
  for (const listener of listeners) {
    try {
      listener(trimmed);
    } catch {
      // ignore
    }
  }
}

export function isClipboardDeeplinkSuppressed(text: string | null | undefined): boolean {
  if (!text) return false;
  hydrate();
  return suppressed.has(text.trim());
}

export function subscribeClipboardDeeplinkSuppressed(listener: (url: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Test helper. */
export function resetSuppressedClipboardDeeplinksForTests(): void {
  suppressed.clear();
  hydrated = true;
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
