import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ComputerUseArtifactView } from "../../../shared/types";
import {
  localArtifactMediaUrl,
  localArtifactStreamUrl,
  remoteArtifactMediaUrl,
} from "../../../shared/artifactStreamUrl";
import { playableMediaDataUrl } from "../../lib/playableMedia";
import { isWebClientMode } from "../../lib/webClientMode";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import { chatMachineMediaSentence, chatMachineReach, useChatMachineWake, type ChatMachineReach } from "./useChatMachineWake";
import { useChatPaneScope } from "./agentChatApi";
import { withChatPin } from "./chatMachinePin";
import { useSlowLinkActive } from "../../state/projectMachines";
import { BRAND } from "../../../shared/brand";

export function isImageArtifact(artifact: ComputerUseArtifactView): boolean {
  return artifact.kind === "screenshot" || (artifact.mimeType?.startsWith("image/") ?? false);
}

export function isVideoArtifact(artifact: ComputerUseArtifactView): boolean {
  return artifact.kind === "video_recording" || (artifact.mimeType?.startsWith("video/") ?? false);
}

export function externalArtifactUrl(uri: string): string | null {
  return /^https?:\/\//i.test(uri) ? uri : null;
}

/**
 * Hosts that predate availability reporting omit the field. Treat that as
 * "available" and let the preview read decide, rather than showing a broken
 * state we have no evidence for.
 */
function artifactAvailability(artifact: ComputerUseArtifactView): "available" | "missing_file" | "unimported" {
  return artifact.availability ?? "available";
}

export function isBrokenArtifact(artifact: ComputerUseArtifactView): boolean {
  return artifactAvailability(artifact) !== "available";
}

function localSourceValue(value: unknown): string | null {
  const source = typeof value === "string" ? value.trim() : "";
  return source && !externalArtifactUrl(source) ? source : null;
}

export function recoverableArtifactSource(artifact: ComputerUseArtifactView): string | null {
  return localSourceValue(artifact.metadata?.sourcePath)
    ?? localSourceValue(artifact.metadata?.sourceUri);
}

function shortSourcePath(artifact: ComputerUseArtifactView): string | null {
  const value = recoverableArtifactSource(artifact)
    ?? localSourceValue(artifact.metadata?.absolutePath);
  if (!value) return null;
  const segments = value.split(/[\\/]/).filter(Boolean);
  return segments.length > 2 ? `…/${segments.slice(-2).join("/")}` : value;
}

/**
 * Why a preview that should exist did not load, when we know.
 *
 * `offline`: the proof is on a paired computer that is not reachable.
 * `unsent`: that computer answered but did not send the bytes.
 * `unplayable`: the bytes arrived and the browser refused them.
 */
type ArtifactPreviewFailure = "offline" | "unsent" | "unplayable";

type ArtifactPreviewProblem = {
  /**
   * An offline paired machine that is an ADE Cloud computer reads `asleep`
   * (`waking` while a wake from here runs), or `gone` once deleted.
   */
  reason: ArtifactPreviewFailure | ChatMachineReach | null;
  machineName: string;
  /** Why the last wake failed, for `asleep`. */
  wakeError?: string | null;
  /** A DAEX Cloud Mac: stopped and starting, not asleep and waking. */
  mac?: boolean;
};

function artifactMediaNoun(artifact: ComputerUseArtifactView): string {
  if (isVideoArtifact(artifact)) return "video";
  if (isImageArtifact(artifact)) return "image";
  return "file";
}

/**
 * Keep canonical storage availability separate from preview generation.
 * A missing preview can mean unsupported media or a size cap even when the
 * stored proof is intact. The generic line is only for a cause we do not know.
 */
function artifactPreviewExplanation(
  artifact: ComputerUseArtifactView,
  problem: ArtifactPreviewProblem,
): string {
  const where = shortSourcePath(artifact);
  if (artifactAvailability(artifact) === "unimported") {
    return where
      ? `Never copied into ${BRAND.NAME}'s storage — it was left at ${where} in the lane it was captured in.`
      : `Never copied into ${BRAND.NAME}'s storage, so there are no bytes to show.`;
  }
  if (artifactAvailability(artifact) === "missing_file") {
    return "The stored file has since been deleted.";
  }
  const noun = artifactMediaNoun(artifact);
  switch (problem.reason) {
    case "offline":
      return `This ${noun} is on ${problem.machineName}, which is offline.`;
    case "asleep":
    case "waking":
    case "gone":
      return chatMachineMediaSentence(problem.reason, noun, problem.machineName, problem.wakeError, problem.mac);
    case "unsent":
      return `${problem.machineName} could not send this ${noun}.`;
    case "unplayable":
      return noun === "video" ? `${BRAND.NAME} could not play this video.` : `${BRAND.NAME} could not show this ${noun}.`;
    default:
      return "A preview is unavailable, but the stored proof is still attached.";
  }
}

/**
 * Where a tile's picture comes from.
 *
 * An image on this computer streams through `ade-artifact://project/`. Every
 * other picture and every video plays from main's loopback media server, which
 * answers every Range read (a long recording loads, seeks, and costs only what
 * the player reads) and keeps a paired machine's pictures in memory. The
 * capped data URL read is the fallback: the web client, a paired machine too
 * old to stream, and a main process with no media server.
 */
type ArtifactPreviewSource = "local-stream" | "remote-stream" | "data-url";

type PreviewState = {
  preview: string | null;
  /**
   * The original, when `preview` is a paired machine's smaller display copy
   * of a picture. The full-size viewer shows it; the tile shows the copy.
   */
  original?: string | null;
  source: ArtifactPreviewSource | null;
  loading: boolean;
  loaded: boolean;
  failure: ArtifactPreviewFailure | null;
  /** The read threw (IPC, a file held open) rather than finding nothing. */
  readThrew: boolean;
};

const EMPTY_PREVIEW: PreviewState = {
  preview: null,
  source: null,
  loading: false,
  loaded: false,
  failure: null,
  readThrew: false,
};

/** Waits before another size read of a held picture that found nothing. */
const HELD_SIZE_RETRY_MS = [2_000, 6_000, 15_000];

/** `E` is the element the caller attaches `containerRef` to; a tile uses a div, an inline citation a span. */
export function useArtifactPreview<E extends HTMLElement = HTMLDivElement>(
  artifact: ComputerUseArtifactView,
  allowLocalArtifactProtocol: boolean,
  options: {
    /**
     * In slow-connection mode a paired machine's picture waits for a tap
     * (`held`), so a chat full of pictures does not fill a slow link.
     */
    holdOnSlowLink?: boolean;
  } = {},
): {
  containerRef: RefObject<E>;
  preview: string | null;
  /** What the full-size viewer shows: the original picture, not the tile's copy. */
  fullPreview: string | null;
  loading: boolean;
  failed: boolean;
  explanation: string;
  onMediaError: () => void;
  /**
   * Loads again from the start. Null when another try cannot help: no stored
   * bytes, a file at its source, this computer's own read found nothing, or
   * the computer was deleted. On a sleeping cloud computer it wakes it first.
   */
  retry: (() => void) | null;
  /** The retry's label: "Wake" on a sleeping cloud computer. */
  retryLabel: "Retry" | "Wake";
  /**
   * Set while a picture waits for a tap on a slow connection, with the bytes
   * it will take (null until known). `showHeld` loads it.
   */
  held: { bytes: number | null } | null;
  showHeld: () => void;
} {
  const scope = useChatRuntimeScope();
  const paneScope = useChatPaneScope();
  // A scout's chat: the file comes from its home, never the tab's machine.
  const ownProof = paneScope?.kind === "bot" ? paneScope.proof ?? null : undefined;
  const blobUrl = useRef<string | null>(null);
  useEffect(() => () => {
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
  }, []);
  const containerRef = useRef<E>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<PreviewState>(EMPTY_PREVIEW);
  // Set once a stream failed, so the retry takes the data URL read.
  const [streamRefused, setStreamRefused] = useState(false);
  const remote = scope.binding?.kind === "remote" ? scope.binding : null;
  const targetId = remote?.targetId ?? null;
  const projectId = remote?.projectId ?? null;
  const remoteRoot = remote?.rootPath ?? null;
  const remoteOffline = scope.isRemote && !scope.online;
  const { preview, original, source, loading, loaded, failure, readThrew } = state;
  const slowLink = useSlowLinkActive(targetId);
  const [released, setReleased] = useState(false);
  const [heldBytes, setHeldBytes] = useState<number | null>(null);
  // Held only before the first load: a picture already shown stays shown
  // when the link turns slow.
  const holding = options.holdOnSlowLink === true
    && slowLink
    && !released
    && !loaded
    && !allowLocalArtifactProtocol
    && !isWebClientMode()
    && Boolean(targetId && projectId)
    && isImageArtifact(artifact)
    && !isBrokenArtifact(artifact);
  const showHeld = useCallback(() => setReleased(true), []);

  // The size a held picture will take: one small read of its display copy.
  // A read can find nothing while the link is still coming up after a
  // reload, or while the machine makes the copy; it tries again a few times.
  const [heldSizeTry, setHeldSizeTry] = useState(0);
  // A machine that comes back gets fresh tries.
  useEffect(() => {
    if (!remoteOffline) setHeldSizeTry(0);
  }, [remoteOffline]);
  useEffect(() => {
    if (!holding || !visible || heldBytes !== null || remoteOffline) return;
    if (heldSizeTry >= HELD_SIZE_RETRY_MS.length + 1) return;
    const mediaSize = window.ade.computerUse.mediaSize;
    if (typeof mediaSize !== "function") return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const tryAgain = () => {
      const wait = HELD_SIZE_RETRY_MS[heldSizeTry];
      if (cancelled || wait === undefined) return;
      retryTimer = setTimeout(() => setHeldSizeTry((n) => n + 1), wait);
    };
    void window.ade.computerUse.mediaBaseUrl()
      .then((base) => {
        if (!base || cancelled) return null;
        const url = remoteArtifactMediaUrl(base, {
          uri: artifact.uri,
          targetId: targetId ?? "",
          projectId: projectId ?? "",
          remoteProjectRoot: remoteRoot,
          display: true,
        });
        return url ? mediaSize(url) : null;
      })
      .then((bytes) => {
        if (cancelled) return;
        if (typeof bytes === "number") setHeldBytes(bytes);
        else tryAgain();
      })
      .catch(tryAgain);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [artifact.uri, heldBytes, heldSizeTry, holding, projectId, remoteOffline, remoteRoot, targetId, visible]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || visible) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setVisible(true);
      observer.disconnect();
    }, { rootMargin: "220px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    setState(EMPTY_PREVIEW);
    setStreamRefused(false);
    setReleased(false);
    setHeldBytes(null);
    setHeldSizeTry(0);
  }, [artifact.id, artifact.uri]);

  // The machine came back: load again instead of keeping "is offline".
  useEffect(() => {
    if (!remoteOffline && failure === "offline") setState(EMPTY_PREVIEW);
  }, [failure, remoteOffline]);

  // A scout's home woke: load again what could not come while it rested.
  const scoutHomeAnswers = Boolean(ownProof);
  useEffect(() => {
    if (scoutHomeAnswers) setState((s) => (s.failure === "unsent" ? EMPTY_PREVIEW : s));
  }, [scoutHomeAnswers]);

  useEffect(() => {
    if (
      !visible
      || holding
      || loaded
      || !artifact.uri
      // The host already told us there are no bytes; asking for them anyway
      // just burns an IPC round trip per tile to get null back.
      || isBrokenArtifact(artifact)
      || (!isImageArtifact(artifact) && !isVideoArtifact(artifact))
    ) return;
    if (ownProof !== undefined) {
      let stopped = false;
      setState((s) => ({ ...s, loading: true }));
      void (ownProof?.read(artifact, () => stopped) ?? Promise.resolve(null))
        .then((blob) => {
          if (stopped) return;
          if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
          blobUrl.current = blob ? URL.createObjectURL(blob) : null;
          setState((s) => ({ ...s, preview: blobUrl.current, source: "data-url", failure: blob ? null : "unsent", loading: false, loaded: true }));
        })
        .catch(() => {
          if (!stopped) setState((s) => ({ ...s, preview: null, source: null, failure: "unsent", loading: false, loaded: true, readThrew: true }));
        });
      return () => {
        stopped = true;
      };
    }
    const video = isVideoArtifact(artifact);
    // Images only: `protocol.handle` cannot serve the tail read a long video needs.
    const localStream = allowLocalArtifactProtocol && !video && !streamRefused
      ? localArtifactStreamUrl(artifact.uri, scope.rootPath)
      : null;
    if (localStream) {
      setState((s) => ({ ...s, preview: localStream, source: "local-stream", loaded: true }));
      return;
    }
    if (!allowLocalArtifactProtocol && remoteOffline) {
      setState((s) => ({ ...s, preview: null, failure: "offline", loaded: true }));
      return;
    }
    let cancelled = false;
    const readDataUrl = () => {
      setState((s) => ({ ...s, loading: true }));
      void withChatPin(scope.pin, (pin) => window.ade.computerUse.readArtifactPreview({ uri: artifact.uri }, pin))
        .then((dataUrl) => {
          if (cancelled) return;
          setState((s) => ({
            preview: playableMediaDataUrl(dataUrl),
            source: dataUrl ? "data-url" : null,
            // A machine that refused to stream and then sent nothing is the cause.
            failure: !dataUrl && streamRefused && scope.isRemote ? "unsent" : s.failure,
            loading: false,
            loaded: true,
            readThrew: false,
          }));
        })
        .catch(() => {
          if (cancelled) return;
          setState((s) => ({
            preview: null,
            source: null,
            failure: scope.isRemote ? "unsent" : s.failure,
            loading: false,
            loaded: true,
            readThrew: true,
          }));
        });
    };
    // A video, and an image on a paired machine, play from the media server:
    // no 10 MiB cap, no base64 copy in this page, and main keeps a paired
    // machine's picture so showing it again does not fetch it again. A local
    // image already streamed above.
    const mediaServer = !isWebClientMode()
      && !streamRefused
      && (video
        ? allowLocalArtifactProtocol || Boolean(targetId && projectId)
        : !allowLocalArtifactProtocol && Boolean(targetId && projectId));
    if (!mediaServer) {
      readDataUrl();
      return () => {
        cancelled = true;
      };
    }
    void window.ade.computerUse.mediaBaseUrl()
      .catch(() => null)
      .then((base) => {
        if (cancelled) return;
        let url: string | null = null;
        let original: string | null = null;
        if (base && allowLocalArtifactProtocol) {
          url = localArtifactMediaUrl(base, artifact.uri, scope.rootPath);
        } else if (base) {
          const remote = {
            uri: artifact.uri,
            targetId: targetId ?? "",
            projectId: projectId ?? "",
            remoteProjectRoot: remoteRoot,
          };
          original = remoteArtifactMediaUrl(base, remote);
          // A picture's tile shows the machine's display copy: a fifth of the
          // bytes on the link. The full-size viewer reads the original.
          url = video ? original : remoteArtifactMediaUrl(base, { ...remote, display: true });
        }
        if (!url) {
          readDataUrl();
          return;
        }
        setState((s) => ({
          ...s,
          preview: url,
          original: original !== url ? original : null,
          source: allowLocalArtifactProtocol ? "local-stream" : "remote-stream",
          loaded: true,
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [
    allowLocalArtifactProtocol,
    artifact,
    holding,
    loaded,
    ownProof,
    projectId,
    remoteOffline,
    remoteRoot,
    streamRefused,
    scope.isRemote,
    scope.pin,
    scope.rootPath,
    targetId,
    visible,
  ]);

  const onMediaError = useCallback(() => {
    if (source === "remote-stream" || source === "local-stream") {
      // A paired machine on an older ADE has no range read, and an older main
      // may refuse a stream it cannot place. Try the capped data URL once,
      // which the host reads for this chat's project, before calling the
      // preview broken.
      setStreamRefused(true);
      setState((s) => ({ ...s, preview: null, original: null, source: null, loaded: false }));
      return;
    }
    setState((s) => ({ ...s, failure: "unplayable" }));
  }, [source]);

  // "unplayable" is only set on a loaded preview and cleared with it (a new
  // artifact resets the state).
  const failed = failure === "unplayable" || (loaded && !preview);
  const retry = useCallback(() => {
    setStreamRefused(false);
    setState(EMPTY_PREVIEW);
  }, []);
  // Offline explains any failure on a paired machine, whatever broke first.
  const offlineFailure = failed && !allowLocalArtifactProtocol && remoteOffline;
  // Read only for a tile that failed offline: is the chat's machine a cloud computer asleep, or deleted?
  const machine = useChatMachineWake();
  const offlineReason = !offlineFailure ? null : chatMachineReach(machine) ?? "offline";
  const explanation = useMemo(() => artifactPreviewExplanation(artifact, {
    reason: offlineReason ?? failure,
    machineName: paneScope?.machineName ?? scope.machineName,
    wakeError: machine.error,
    mac: machine.mac,
  }), [artifact, failure, machine.error, machine.mac, offlineReason, paneScope?.machineName, scope.machineName]);
  const { wakeThen } = machine;
  // The person's click on Wake wakes the computer (a press: it counts as use); once it is connected, load again.
  const wakeThenRetry = useCallback(() => void wakeThen(retry, { pressed: true }), [retry, wakeThen]);

  // Retry only where another try can differ: a paired machine that was
  // slow, away or did not send, a read that threw, or a player that refused
  // what arrived. This computer's own read finding nothing will again. A
  // sleeping cloud computer is woken first; a deleted or waking one offers
  // nothing.
  const action: { retry: (() => void) | null; retryLabel: "Retry" | "Wake" } = offlineReason === "asleep"
    ? { retry: wakeThenRetry, retryLabel: "Wake" }
    : {
      retry: offlineReason !== "gone" && offlineReason !== "waking"
        && failed
        && !isBrokenArtifact(artifact)
        && !externalArtifactUrl(artifact.uri)
        && (failure !== null || readThrew || !allowLocalArtifactProtocol)
        ? retry
        : null,
      retryLabel: "Retry",
    };
  const fullPreview = original ?? preview;
  return {
    containerRef,
    preview,
    fullPreview,
    loading,
    failed,
    explanation,
    onMediaError,
    ...action,
    held: holding ? { bytes: heldBytes } : null,
    showHeld,
  };
}
