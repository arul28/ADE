/**
 * ADE's pinned copy of one provider's tool on one machine, for a Settings row
 * or a chat card.
 *
 * ADE never runs a CLI the user installed: each provider runs a pinned,
 * checksum-verified build ADE downloads into the tools cache of the machine
 * that runs it. So "is it installed" is really "has that machine downloaded
 * it", and the answer lives on that machine — the caller passes the pin of the
 * machine that owns the chat, lane or Settings page (`useChatRuntimeScope().pin`,
 * `useSettingsMachineScope().pin`; null = the tab's own machine).
 *
 * One read when the surface mounts (per machine), a 1 s poll only while a
 * download runs, nothing otherwise. A model surface (`open`) makes that first
 * read an ask: the machine starts a missing copy it shows signs of using, so
 * the read already reports the download and the surface fills itself in. A host that predates the action leaves
 * `status` null, and the surface keeps its connection-status sentence.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { OpenProjectBinding } from "../../shared/types";
import type { PinnedProviderToolStatus } from "../../shared/types/config";
import { usePolling } from "./usePolling";
import { BRAND } from "../../shared/brand";

/** How often a running download's progress is re-read. */
const DOWNLOAD_POLL_MS = 1_000;

export type PinnedToolStatusHandle = {
  status: PinnedProviderToolStatus | null;
  /**
   * The first read finished (an answer, a failed read, or a host with no
   * action). Until then a null `status` means "still asking".
   */
  settled: boolean;
  /** The Download/Retry call itself failed (not the download). */
  error: string | null;
  /** A Download/Retry call is in flight. */
  starting: boolean;
  download: () => Promise<void>;
};

export function usePinnedToolStatus(
  provider: string | null,
  pin: OpenProjectBinding | null,
  options: {
    /** Runs once when a download this surface watched lands. */
    onReady?: () => void;
    /** Off: no read, no poll (e.g. while the parent is still checking). */
    enabled?: boolean;
    /**
     * The surface lists or sets up this provider's models (the picker's
     * provider page, its Settings page): the first read asks the machine to
     * start the download (`ai.pinnedToolStatus` `open`). Never on a poll.
     */
    open?: boolean;
  } = {},
): PinnedToolStatusHandle {
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const pinKey = pin?.key ?? null;
  const onReadyRef = useRef(options.onReady);
  onReadyRef.current = options.onReady;
  const enabled = options.enabled !== false && Boolean(provider);
  const open = options.open === true;
  const [status, setStatus] = useState<PinnedProviderToolStatus | null>(null);
  const [settled, setSettled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const watchedDownloadRef = useRef(false);

  const apply = useCallback((next: PinnedProviderToolStatus | null | undefined) => {
    if (!next) return;
    setStatus(next);
    if (next.downloading || next.state === "downloading") {
      watchedDownloadRef.current = true;
      return;
    }
    if (watchedDownloadRef.current) {
      watchedDownloadRef.current = false;
      if (next.state === "ready") onReadyRef.current?.();
    }
  }, []);

  // One read per provider and machine.
  useEffect(() => {
    setStatus(null);
    setError(null);
    watchedDownloadRef.current = false;
    const read = window.ade?.ai?.pinnedToolStatus;
    setSettled(!read);
    if (!enabled || !provider || !read) return undefined;
    let cancelled = false;
    void read(open ? { provider, open: true } : { provider }, pinRef.current)
      .then((next) => {
        if (!cancelled) apply(next);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, [apply, enabled, open, pinKey, provider]);

  const downloading = status?.downloading === true || status?.state === "downloading";
  usePolling(async () => {
    const read = window.ade?.ai?.pinnedToolStatus;
    if (!read || !provider) return;
    apply(await read({ provider }, pinRef.current).catch(() => null));
  }, DOWNLOAD_POLL_MS, enabled && downloading);

  const download = useCallback(async () => {
    if (!provider) return;
    const start = window.ade?.ai?.pinnedToolDownload;
    if (!start) {
      setError(`This ${BRAND.NAME} build cannot download agents on that machine. Update ${BRAND.NAME} there and try again.`);
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const next = await start({ provider }, pinRef.current);
      // A start that finds the copy already there is a landing too.
      if (next && next.state === "ready" && !next.downloading) watchedDownloadRef.current = true;
      apply(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  }, [apply, provider]);

  return { status, settled, error, starting, download };
}

export function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

/** Percent of a download that reports its size, else null. */
export function pinnedToolDownloadPercent(status: PinnedProviderToolStatus | null | undefined): number | null {
  const total = status?.totalBytes ?? null;
  const received = status?.receivedBytes ?? null;
  return total && received != null ? Math.min(100, Math.floor((received / total) * 100)) : null;
}

export type PinnedToolLine = {
  tone: "ready" | "busy" | "error" | "muted";
  text: string;
  /** The button the line offers, if any. */
  action: "download" | "retry" | null;
};

/**
 * The one line a surface shows for a provider's pinned tool: Ready (pinned
 * vX), Getting <Tool> on <machine>… (with progress when the download
 * reports it), Couldn't download <Tool>: <reason> (Retry), or <Tool> is not
 * available on this machine. `runtimeReady` is the connection status's own
 * verdict: a source checkout or a developer override runs a copy the tools
 * cache does not know about, and that still counts as ready.
 */
export function pinnedToolLine(
  status: PinnedProviderToolStatus,
  options: { runtimeReady?: boolean; machineName?: string | null } = {},
): PinnedToolLine {
  const where = options.machineName?.trim() ? options.machineName.trim() : "this machine";
  const label = status.label;
  if (status.state === "ready" || options.runtimeReady) {
    // ADE moved past its pin because the vendor refused it; say so loudly.
    if (status.notice) return { tone: "error", text: status.notice, action: null };
    const running = status.runningVersion ?? status.version;
    // Copilot's and Claude Code's pin is their SDK's version: name the runtime's
    // own version, and the SDK's only as the SDK's.
    const sdk = status.pinIsSdk ? "SDK " : "";
    const pinned = status.pinIsSdk && status.runtimeVersion
      ? `v${status.runtimeVersion}${running ? `, SDK v${running}` : ""}`
      : running ? `${sdk}v${running}` : null;
    const ready = pinned ? `Ready (pinned ${pinned})` : "Ready";
    const upgrading = status.downloading && status.version && status.version !== running
      ? `. Downloading ${sdk}v${status.version}…`
      : "";
    return { tone: "ready", text: `${ready}${upgrading}`, action: null };
  }
  switch (status.state) {
    case "downloading": {
      const percent = pinnedToolDownloadPercent(status);
      const progress = percent != null && status.totalBytes && status.receivedBytes != null
        ? ` ${megabytes(status.receivedBytes)} of ${megabytes(status.totalBytes)} (${percent}%)`
        : "";
      return { tone: "busy", text: `Getting ${label} on ${where}…${progress}`, action: null };
    }
    case "failed":
      return {
        tone: "error",
        text: `Couldn't download ${label}: ${status.failureReason ?? status.errorKind ?? "unknown error"}.`,
        action: "retry",
      };
    case "unavailable":
      return {
        tone: "muted",
        text: status.message ?? `${capitalized(label)} is not available on ${where}.`,
        action: null,
      };
    case "missing":
      return status.fetchAllowed
        ? { tone: "muted", text: `${BRAND.NAME} downloads ${label} for ${where} the first time it is used.`, action: "download" }
        : { tone: "muted", text: status.message ?? `${BRAND.NAME} has not downloaded ${label} for ${where}.`, action: null };
  }
}

type ToolNotice = {
  tone: "info" | "error" | "neutral";
  title: string;
  detail: string;
  /** 0-100 for a download that reports its size. */
  progress: number | null;
  busy: boolean;
  action: { label: string; run: () => void } | null;
};

/**
 * What a model surface says about a provider whose agent is not on the
 * machine yet, or null when there is nothing to say (it is there, the read
 * has not answered, or this DAEX process does not download it, as in a source
 * checkout where it comes from `node_modules`).
 */
export function toolNotice(
  handle: PinnedToolStatusHandle,
  label: string,
  where: string,
): ToolNotice | null {
  const { status, starting, download } = handle;
  const run = () => void download();
  if (starting) {
    return { tone: "info", title: `Getting ${label} on ${where}…`, detail: "Starting the download.", progress: null, busy: true, action: null };
  }
  if (!status || status.state === "ready") return null;
  switch (status.state) {
    case "downloading": {
      const percent = pinnedToolDownloadPercent(status);
      const detail = percent != null && status.totalBytes && status.receivedBytes != null
        ? `${percent}% · ${megabytes(status.receivedBytes)} of ${megabytes(status.totalBytes)}. Its models show here when it finishes.`
        : "Its models show here when it finishes.";
      return { tone: "info", title: `Getting ${label} on ${where}…`, detail, progress: percent, busy: true, action: null };
    }
    case "failed":
      return {
        tone: "error",
        title: `Couldn't download ${label}`,
        detail: status.failureReason ? `${capitalized(status.failureReason)}.` : status.message ?? "The download stopped.",
        progress: null,
        busy: false,
        action: { label: "Retry", run },
      };
    case "unavailable":
      return { tone: "neutral", title: `${capitalized(label)} is not available on ${where}`, detail: status.message ?? "", progress: null, busy: false, action: null };
    case "missing":
      if (!status.fetchAllowed) return null;
      return {
        tone: "info",
        title: `${capitalized(label)} isn't downloaded on ${where} yet`,
        detail: `${BRAND.NAME} downloads it once, then lists its models here.`,
        progress: null,
        busy: false,
        action: { label: `Download ${label}`, run },
      };
  }
}
