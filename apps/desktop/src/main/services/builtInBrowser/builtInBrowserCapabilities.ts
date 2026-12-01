import fs from "node:fs/promises";
import path from "node:path";
import { resolvePathWithinRoot } from "../shared/utils";
import { BRAND } from "../../../shared/brand";
import {
  BUILT_IN_BROWSER_MAX_RECORDING_MS,
  BUILT_IN_BROWSER_RECORDING_FPS_OPTIONS,
  isRedactedBuiltInBrowserQueryParam,
} from "../../../shared/types/builtInBrowser";
import type {
  BuiltInBrowserNetworkHeader,
  BuiltInBrowserNetworkLogArgs,
  BuiltInBrowserNetworkLogEntry,
  BuiltInBrowserRecordingFps,
} from "../../../shared/types";
import { resolveProjectAdeDir } from "../../../shared/adeDirNames";

/**
 * Pure helpers behind the browser capability surface (zoom, the opt-in full
 * network log, HAR export and upload-path validation). Kept free of Electron so
 * the interesting rules — clamping, redaction, HAR shape, allowed upload roots —
 * are unit-testable without a live `WebContentsView`.
 */

export const BUILT_IN_BROWSER_MIN_ZOOM_FACTOR = 0.25;
export const BUILT_IN_BROWSER_MAX_ZOOM_FACTOR = 5;
export const BUILT_IN_BROWSER_DEFAULT_ZOOM_FACTOR = 1;

export const BUILT_IN_BROWSER_NETWORK_LOG_CAPACITY = 500;
export const BUILT_IN_BROWSER_DEFAULT_NETWORK_LOG_LIMIT = 50;
export const BUILT_IN_BROWSER_MAX_NETWORK_LOG_LIMIT = BUILT_IN_BROWSER_NETWORK_LOG_CAPACITY;
export const BUILT_IN_BROWSER_OBSERVATION_NETWORK_LOG_LIMIT = 10;

export const BUILT_IN_BROWSER_REDACTED_HEADER_VALUE = `[redacted by ${BRAND.NAME}]`;

/**
 * Credential-bearing headers whose values never reach an observation, a HAR
 * file, or a chat transcript. The global browser profile is authenticated, so a
 * verbatim network log would otherwise hand an agent live session cookies and
 * bearer tokens for every site the human is signed into.
 */
export const BUILT_IN_BROWSER_REDACTED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  // `location` carries the OAuth `code` on every IdP redirect, which is the
  // whole sign-in in one header; the other two are the same class of secret.
  "location",
  "www-authenticate",
  "x-csrf-token",
]);

/*
  The credential-parameter list moved to `shared/types/builtInBrowser` so the
  renderer's recents store can refuse the same URLs this redacts. Re-exported
  here because every existing caller reads it from this module.
*/
export {
  BUILT_IN_BROWSER_REDACTED_QUERY_PARAMS,
  isRedactedBuiltInBrowserQueryParam,
} from "../../../shared/types/builtInBrowser";

/**
 * Same URL with credential-bearing query values replaced. Returns the input
 * unchanged when it does not parse or carries nothing to redact, so a log entry
 * never turns into `"[redacted by ADE]"` wholesale and lose its identity.
 */
export function redactBuiltInBrowserUrl(url: string): string {
  if (!url.includes("?")) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  let changed = false;
  for (const name of [...parsed.searchParams.keys()]) {
    if (!isRedactedBuiltInBrowserQueryParam(name)) continue;
    parsed.searchParams.set(name, BUILT_IN_BROWSER_REDACTED_HEADER_VALUE);
    changed = true;
  }
  return changed ? parsed.toString() : url;
}

export function clampBuiltInBrowserZoomFactor(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("Browser zoom factor must be a finite number.");
  }
  return Math.min(
    BUILT_IN_BROWSER_MAX_ZOOM_FACTOR,
    Math.max(BUILT_IN_BROWSER_MIN_ZOOM_FACTOR, value),
  );
}

export const BUILT_IN_BROWSER_MIN_EMULATION_VIEW_SCALE = 0.05;
export const BUILT_IN_BROWSER_MAX_EMULATION_VIEW_SCALE = 1;

/**
 * Clamp for the pane's device-fit factor: (0, 1], `1` for anything non-finite.
 *
 * Beside `clampBuiltInBrowserZoomFactor` on purpose — both sides of the
 * service/capability seam compute it (`setBounds` in the window service when the
 * pane is resized, `sendEmulationCommands` when a preset is applied), so it
 * belongs in the module both already import rather than in one of them.
 */
export function clampBuiltInBrowserEmulationViewScale(value: number): number {
  return Number.isFinite(value) && value > 0
    ? Math.min(
      BUILT_IN_BROWSER_MAX_EMULATION_VIEW_SCALE,
      Math.max(BUILT_IN_BROWSER_MIN_EMULATION_VIEW_SCALE, value),
    )
    : 1;
}

export function isRedactedBuiltInBrowserHeader(name: string): boolean {
  return BUILT_IN_BROWSER_REDACTED_HEADERS.has(name.trim().toLowerCase());
}

export function normalizeBuiltInBrowserHeaders(
  raw: unknown,
): BuiltInBrowserNetworkHeader[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const headers: BuiltInBrowserNetworkHeader[] = [];
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const normalizedName = name.trim();
    if (!normalizedName) continue;
    const redacted = isRedactedBuiltInBrowserHeader(normalizedName);
    headers.push({
      name: normalizedName,
      value: redacted
        ? BUILT_IN_BROWSER_REDACTED_HEADER_VALUE
        : stringifyHeaderValue(value),
      redacted,
    });
  }
  return headers;
}

function stringifyHeaderValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((entry) => String(entry)).join(", ");
  if (value == null) return "";
  return String(value);
}

/** Bounded per-tab request log. Oldest entries fall off the front. */
export function createBuiltInBrowserNetworkLog(
  capacity = BUILT_IN_BROWSER_NETWORK_LOG_CAPACITY,
) {
  let entries: BuiltInBrowserNetworkLogEntry[] = [];
  let droppedCount = 0;
  return {
    get size(): number {
      return entries.length;
    },
    get droppedCount(): number {
      return droppedCount;
    },
    push(entry: BuiltInBrowserNetworkLogEntry): void {
      entries.push(entry);
      if (entries.length > capacity) {
        droppedCount += entries.length - capacity;
        entries = entries.slice(-capacity);
      }
    },
    /** Updates an existing entry in place, or appends when it is new. */
    upsert(entry: BuiltInBrowserNetworkLogEntry): void {
      const index = entries.findIndex((existing) => existing.id === entry.id);
      if (index >= 0) {
        entries[index] = entry;
        return;
      }
      this.push(entry);
    },
    find(id: string): BuiltInBrowserNetworkLogEntry | null {
      return entries.find((entry) => entry.id === id) ?? null;
    },
    list(): BuiltInBrowserNetworkLogEntry[] {
      return [...entries];
    },
    clear(): void {
      entries = [];
      droppedCount = 0;
    },
  };
}

export type BuiltInBrowserNetworkLogStore = ReturnType<typeof createBuiltInBrowserNetworkLog>;

export function normalizeNetworkLogLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return BUILT_IN_BROWSER_DEFAULT_NETWORK_LOG_LIMIT;
  }
  const rounded = Math.floor(value);
  if (rounded <= 0) return BUILT_IN_BROWSER_DEFAULT_NETWORK_LOG_LIMIT;
  return Math.min(BUILT_IN_BROWSER_MAX_NETWORK_LOG_LIMIT, rounded);
}

export function filterBuiltInBrowserNetworkLog(
  entries: readonly BuiltInBrowserNetworkLogEntry[],
  args: Pick<BuiltInBrowserNetworkLogArgs, "filter" | "failedOnly"> = {},
): BuiltInBrowserNetworkLogEntry[] {
  const needle = typeof args.filter === "string" ? args.filter.trim().toLowerCase() : "";
  return entries.filter((entry) => {
    if (args.failedOnly && !isFailedNetworkEntry(entry)) return false;
    if (!needle) return true;
    const haystack = [
      entry.method ?? "",
      entry.url,
      entry.status == null ? "" : String(entry.status),
      entry.mimeType ?? "",
      entry.resourceType ?? "",
      entry.error ?? "",
    ].join(" ").toLowerCase();
    return haystack.includes(needle);
  });
}

export function isFailedNetworkEntry(entry: BuiltInBrowserNetworkLogEntry): boolean {
  return Boolean(entry.error) || (entry.status != null && entry.status >= 400);
}

/* ── HAR 1.2 ──────────────────────────────────────────────────────────────── */

export type BuiltInBrowserHarLog = {
  log: {
    version: "1.2";
    creator: { name: string; version: string };
    pages: Array<{
      startedDateTime: string;
      id: string;
      title: string;
      pageTimings: { onContentLoad: number; onLoad: number };
    }>;
    entries: unknown[];
  };
};

export function buildBuiltInBrowserHar(args: {
  entries: readonly BuiltInBrowserNetworkLogEntry[];
  pageUrl: string | null;
  pageTitle: string | null;
  creatorVersion: string;
  exportedAt: string;
}): BuiltInBrowserHarLog {
  const pageId = "page_1";
  const pageStartedDateTime = args.entries[0]?.timings.startedAt ?? args.exportedAt;
  return {
    log: {
      version: "1.2",
      creator: { name: `${BRAND.NAME} built-in browser`, version: args.creatorVersion },
      pages: [
        {
          startedDateTime: pageStartedDateTime,
          id: pageId,
          title: args.pageTitle ?? args.pageUrl ?? `${BRAND.NAME} browser tab`,
          pageTimings: { onContentLoad: -1, onLoad: -1 },
        },
      ],
      entries: args.entries.map((entry) => harEntry(entry, pageId)),
    },
  };
}

function harEntry(entry: BuiltInBrowserNetworkLogEntry, pageId: string): Record<string, unknown> {
  const waitMs = entry.timings.waitMs ?? -1;
  const receiveMs = entry.timings.receiveMs ?? -1;
  const totalMs = entry.timings.durationMs ?? (waitMs >= 0 && receiveMs >= 0 ? waitMs + receiveMs : -1);
  return {
    pageref: pageId,
    startedDateTime: entry.timings.startedAt,
    time: totalMs,
    request: {
      method: entry.method ?? "GET",
      url: entry.url,
      httpVersion: entry.protocol ?? "HTTP/1.1",
      cookies: [],
      headers: harHeaders(entry.requestHeaders),
      queryString: harQueryString(entry.url),
      headersSize: -1,
      bodySize: entry.requestBodySize ?? -1,
    },
    response: {
      status: entry.status ?? 0,
      statusText: entry.statusText ?? "",
      httpVersion: entry.protocol ?? "HTTP/1.1",
      cookies: [],
      headers: harHeaders(entry.responseHeaders),
      content: {
        size: entry.responseBodySize ?? -1,
        mimeType: entry.mimeType ?? "",
      },
      redirectURL: "",
      headersSize: entry.responseHeaderSize ?? -1,
      bodySize: entry.responseBodySize ?? -1,
    },
    cache: entry.fromCache ? { beforeRequest: null, afterRequest: null } : {},
    timings: {
      send: 0,
      wait: waitMs,
      receive: receiveMs,
    },
    ...(entry.error ? { comment: `error: ${entry.error}` } : {}),
  };
}

function harHeaders(headers: readonly BuiltInBrowserNetworkHeader[]): Array<{ name: string; value: string }> {
  return headers.map((header) => ({ name: header.name, value: header.value }));
}

function harQueryString(url: string): Array<{ name: string; value: string }> {
  try {
    const parsed = new URL(url);
    return [...parsed.searchParams.entries()].map(([name, value]) => ({
      name,
      value: isRedactedBuiltInBrowserQueryParam(name) ? BUILT_IN_BROWSER_REDACTED_HEADER_VALUE : value,
    }));
  } catch {
    return [];
  }
}

/* ── Upload path validation ───────────────────────────────────────────────── */

/**
 * `uploadFile` hands real filesystem paths to a page's `<input type=file>`, so
 * a bad target would exfiltrate arbitrary files to whatever site the tab is on.
 * Only the project worktree, its `.ade/tmp` scratch dir, the tab's observation
 * cache, and the OS temp dir are allowed, and each candidate must resolve
 * inside one of them.
 */

/** The most files one upload or drop may name. */
export const MAX_UPLOAD_FILE_COUNT = 20;

/**
 * Resolve and validate the files an upload, drop or clipboard image names.
 *
 * One jail (`builtInBrowserUploadRoots`), one count cap and one readability
 * check; only the noun in the error differs.
 */
export async function resolveReadableBrowserFiles(
  rawPaths: readonly unknown[],
  verb: string,
  roots: readonly string[],
): Promise<string[]> {
  const paths = resolveBuiltInBrowserUploadPaths(rawPaths, roots);
  if (paths.length > MAX_UPLOAD_FILE_COUNT) {
    throw new Error(`Browser ${verb} accepts at most ${MAX_UPLOAD_FILE_COUNT} files.`);
  }
  for (const filePath of paths) {
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat?.isFile()) throw new Error(`Browser ${verb} path is not a readable file: ${filePath}`);
  }
  return paths;
}

export function builtInBrowserUploadRoots(args: {
  projectRoot: string | null;
  observationRoot: string | null;
  tmpDir: string;
}): string[] {
  const roots = new Set<string>();
  const add = (value: string | null | undefined): void => {
    if (typeof value !== "string" || !value.trim()) return;
    roots.add(path.resolve(value));
  };
  add(args.projectRoot);
  if (args.projectRoot) add(path.join(resolveProjectAdeDir(args.projectRoot), "tmp"));
  add(args.observationRoot);
  add(args.tmpDir);
  return [...roots];
}

/**
 * Resolve every candidate against the real filesystem layout and keep only the
 * ones that land inside an allowed root.
 *
 * The containment check has to realpath: an agent can write inside the project
 * root by design, so `ln -s ~/.ssh/id_ed25519 .ade/tmp/report.txt` would pass a
 * lexical `path.relative` test and upload the private key to whatever origin
 * the tab is on. `resolvePathWithinRoot` walks the candidate segment by segment
 * through `realpath`, and is the same helper the rest of the main process uses
 * (it also handles the Windows `\\?\` spellings a hand-rolled compare misses).
 *
 * Returns the resolved real paths, which are what CDP is handed.
 */
export function resolveBuiltInBrowserUploadPaths(
  rawPaths: readonly unknown[],
  roots: readonly string[],
): string[] {
  if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
    throw new Error("Browser upload requires at least one file path.");
  }
  if (roots.length === 0) {
    throw new Error("Browser upload is unavailable because no allowed file root is configured.");
  }
  const normalizedRoots = roots.map((root) => path.resolve(root));
  return rawPaths.map((value) => {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error("Browser upload paths must be non-empty strings.");
    }
    if (value.includes("\0")) {
      throw new Error("Browser upload paths cannot contain null bytes.");
    }
    const candidate = value.trim();
    for (const root of normalizedRoots) {
      try {
        // `allowMissing` keeps the "not a readable file" error at the caller,
        // where it names the path; a missing root just fails this root.
        return resolvePathWithinRoot(root, candidate, { allowMissing: true });
      } catch {
        // Outside this root (or the root does not exist) — try the next one.
      }
    }
    throw new Error(
      `Browser upload path is outside the allowed roots (${normalizedRoots.join(", ")}): ${path.resolve(candidate)}`,
    );
  });
}

/* ── Recording ────────────────────────────────────────────────────────────── */

/**
 * Re-exported from `shared/types/builtInBrowser` so main-side call sites keep
 * importing the recording rules from the module that enforces them, while the
 * renderer (which cannot import from `main/`) reads the same single definition.
 */
export { BUILT_IN_BROWSER_MAX_RECORDING_MS, BUILT_IN_BROWSER_RECORDING_FPS_OPTIONS };
export type { BuiltInBrowserRecordingFps };

/** Frame budget the wall-clock cap implies at the highest supported rate. */
export const BUILT_IN_BROWSER_MAX_RECORDING_FRAMES =
  (BUILT_IN_BROWSER_MAX_RECORDING_MS / 1_000) * Math.max(...BUILT_IN_BROWSER_RECORDING_FPS_OPTIONS);

const RECORDING_FPS_ERROR = `Browser recording fps must be ${BUILT_IN_BROWSER_RECORDING_FPS_OPTIONS.join(" or ")}.`;

export function normalizeBuiltInBrowserRecordingFps(value: unknown): BuiltInBrowserRecordingFps {
  if (value == null) return BUILT_IN_BROWSER_RECORDING_FPS_OPTIONS[0];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(RECORDING_FPS_ERROR);
  }
  const rounded = Math.round(value);
  const match = BUILT_IN_BROWSER_RECORDING_FPS_OPTIONS.find((option) => option === rounded);
  if (match == null) throw new Error(RECORDING_FPS_ERROR);
  return match;
}
