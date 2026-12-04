/**
 * Everything that writes a movie file for a lane's display.
 *
 * One writer, the captioned recording a user or an agent starts deliberately.
 * The helper has exactly one recorder per lane, so every path that ends a
 * lane's work closes its recording rather than leaving the helper writing into
 * a file nobody will ever claim.
 *
 * The captioned recording follows the Apple device's rules (065f48808):
 *
 * 1. The chat that starts a recording owns it. The proof is filed under that
 *    chat, whichever chat stops it.
 * 2. No recording runs longer than five minutes (`maxSeconds` may ask for
 *    less), and one with no action for two minutes, or that fills the disk,
 *    stops too (`demoRecordingGuard.ts`). A chat's recording that a limit
 *    stopped files itself, so an agent that forgets `record stop` cannot
 *    leave the display recording.
 * 3. The helper records a raw file at wall clock. At the stop it becomes a
 *    demo (`demoRenderService.ts`): still stretches cut, waits sped up, zoom
 *    and a pointer on each action, step captions, under 10 MB. `plain` keeps
 *    the recording as it was, only sized to fit. Only the result is kept.
 *    `durationMs` is the video; `wallDurationMs` the real time it covers;
 *    `idleCutMs` the difference.
 *
 * Split out of `macDesktopService.ts` as pure code motion: the registries and
 * the gates are passed in.
 */

import fs from "node:fs";
import { demoProofSentence, isLimitStop, recordingStopSentence } from "../../../shared/demoVideo/demoProofText";
import type { DemoArtifactMetadata } from "../../../shared/demoVideo/demoContract";
import { RECORDING_MAX_MS } from "../../../shared/demoVideo/demoContract";
import { formatProofDuration, proofIdleCutLabel } from "../../../shared/proofProvenance";
import {
  type DesktopSeatProvider,
  type DesktopSeatReply,
  type MacDesktopEventPayload,
  type MacDesktopRecordStartArgs,
  type MacDesktopRecordingStatus,
  type MacDesktopRecordingStopReason,
  desktopProductName,
  macDesktopPaneCaption,
} from "../../../shared/types/macDesktop";
import type { DemoEngineSet } from "../demoVideo/demoEngines";
import { rawPathFor, recordingCapMsFor, watchDemoRecording } from "../demoVideo/demoRecordingGuard";
import {
  DemoRecordingUnusableError,
  demoLengths,
  produceDemoVideo,
  type DemoRecordingLengths,
} from "../demoVideo/demoRenderService";
import { demoRecordingKey, demoTrackRegistry } from "../demoVideo/demoTrackRegistry";
import type { Logger } from "../logging/logger";
import { isMacDesktopDriverStillRunning } from "./macDesktopDriverClient";
import type { MacDesktopObservations } from "./macDesktopObservations";
import { clampFps } from "./macDesktopStreamServer";

/** How long any recording may run, whoever started it. */
export const MAC_DESKTOP_RECORDING_MAX_MS = RECORDING_MAX_MS;

export type RecordingLengths = DemoRecordingLengths;

/** The helper's answer when its one recorder for the key is already taken. */
function isRecorderTakenError(error: unknown): boolean {
  if (error && typeof error === "object" && (error as { code?: unknown }).code === "capture_starting") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /is already recording|recording is already starting/i.test(message);
}

/** The file a `record.stop` reply names, if it names one. */
function stoppedFilePath(reply: DesktopSeatReply | null | undefined): string | null {
  return typeof reply?.filePath === "string" && reply.filePath ? reply.filePath : null;
}

/**
 * Starts the helper's recorder for one key, and never leaves it holding a
 * recording its caller does not know about.
 *
 * The helper's watchdog answers a `record.start` that runs past its budget
 * with `internal_error`, but the start keeps running and later installs its
 * recording. The caller has already recorded a failure, so nothing would ever
 * stop it: every later start was refused "already recording", and every stop
 * was refused "not recording" by the caller's own state. One stuck
 * ScreenCaptureKit call wedged the lane's recording until the helper died.
 *
 * So a start the watchdog answered is followed by a stop, which cancels it
 * while it still runs or ends it once it finished late. `stillOwned` is asked
 * first: by then the slot may belong to another recording, and that one is
 * not ours to stop.
 *
 * Only an `exclusive` caller — the only one that ever starts this key, one
 * start at a time — may also treat "already recording" as an orphan, stop it
 * and try once more. Anyone else can be refused by a real recording.
 */
export async function startHelperRecording(args: {
  start: () => Promise<void>;
  /** Resolves with the file a stopped recording left behind, if any. */
  stop: () => Promise<string | null>;
  logger: Logger;
  key: string;
  exclusive: boolean;
  stillOwned?: () => boolean;
}): Promise<void> {
  const clear = async (reason: string): Promise<void> => {
    try {
      const leftover = await args.stop();
      if (leftover) await fs.promises.rm(leftover, { force: true }).catch(() => {});
      args.logger.info("recording.helper_orphan_cleared", { key: args.key, reason });
    } catch {
      // "Not recording" is the common answer here, and it is the state we want.
    }
  };
  const clearIfTimedOut = async (error: unknown): Promise<void> => {
    if (isMacDesktopDriverStillRunning(error) && (args.stillOwned?.() ?? true)) await clear("timed_out");
  };
  try {
    await args.start();
    return;
  } catch (error) {
    await clearIfTimedOut(error);
    if (!args.exclusive || !isRecorderTakenError(error)) throw error;
    await clear("taken");
  }
  try {
    await args.start();
  } catch (retryError) {
    await clearIfTimedOut(retryError);
    throw retryError;
  }
}

/**
 * The three lengths from a `record.stop` reply.
 *
 * An older driver sends only `durationMs`. It never cuts idle time, so its
 * video length is the wall-clock length and nothing was cut.
 */
export function readLengths(reply: DesktopSeatReply): RecordingLengths {
  const number = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : null;
  const durationMs = number(reply.durationMs) ?? 0;
  return {
    durationMs,
    wallDurationMs: number(reply.wallDurationMs) ?? durationMs,
    idleCutMs: number(reply.idleCutMs) ?? 0,
  };
}

/** What a recording filed without a caption says first. Apple's, for this display. */
function defaultRecordingDescription(productName: string): string {
  return `Screen recording of the lane's ${productName}.`;
}

/**
 * "0:23" / "1:10 · idle cut 2:07" — the default caption's duration part. The
 * first number is the video's length, which is what the player shows.
 */
function captionDuration(status: MacDesktopRecordingStatus): string {
  const video = formatProofDuration(status.durationMs ?? 0);
  const idleCut = proofIdleCutLabel(status.idleCutMs);
  return idleCut ? `${video} · ${idleCut}` : video;
}

/**
 * The proof's description: the caption (or the default line), then why the
 * video is shorter than its wall-clock times, then the cap when the cap
 * stopped it. Same sentences as the Apple device's proof.
 */
function recordingProofDescription(
  lead: string,
  status: MacDesktopRecordingStatus,
  demo: DemoArtifactMetadata | null,
): string {
  return [
    lead,
    demoProofSentence(demo),
    recordingStopSentence(status.stopReason, status.maxDurationMs),
  ].filter(Boolean).join(" ");
}

/** A finished capture's size for the pane's receipt, or null if it cannot be read. */
export async function readCaptureBytes(filePath: string | null): Promise<number | null> {
  if (!filePath) return null;
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile() ? stat.size : null;
  } catch {
    return null;
  }
}

export type MacDesktopRecordingDeps = {
  logger: Logger;
  now: () => number;
  isDarwin: boolean;
  emit: (payload: MacDesktopEventPayload) => void;
  observations: MacDesktopObservations;
  ensureProvider: () => Promise<DesktopSeatProvider>;
  /** The backend only if it is already up: teardown must not start one. */
  activeProvider: () => DesktopSeatProvider | null;
  requireDisplay: (laneId: string) => void;
  assertPermission: (which: "screenRecording" | "accessibility") => void;
  /**
   * The `stop` refusal. The file path is the recording that failed to
   * finalise, when there is one: a second stop after a timeout must name the
   * partial file rather than pretending nothing was ever written.
   */
  recordingNotRunning: (laneId: string, partialFilePath?: string | null) => Error;
  /** The lane's name, for the caption of a recording the cap filed. */
  resolveLaneName?: (laneId: string) => Promise<string | null> | string | null;
  /**
   * A recording was filed as proof. No id: the caller is the service's
   * analytics emitter, and a scratch file that was not filed says nothing.
   */
  onRecordingFiled?: (() => void) | null;
  /** The engines that turn the raw file into the demo. Absent: the raw file is filed as it is. */
  demoEngines?: DemoEngineSet | null;
  /** The seat's host platform, which names the product in default captions. */
  seatPlatform: NodeJS.Platform;
};

/** The recording's key in the demo track registry. */
export function macDesktopDemoKey(laneId: string): string {
  return demoRecordingKey("mac-desktop", laneId);
}

type RawRecording = {
  rawPath: string;
  finalPath: string;
  plain: boolean;
  stopWatch: () => void;
};

export function createMacDesktopRecording(deps: MacDesktopRecordingDeps) {
  /** "Mac Desktop" or "Windows Desktop": the lane screen this seat records. */
  const productName = desktopProductName(deps.seatPlatform);
  /** laneId → the user-facing recording, running or just finished. */
  const recordings = new Map<string, MacDesktopRecordingStatus>();
  /**
   * laneId → the path `record.start` handed the helper.
   *
   * The status only carries a path once a stop returns one, but a stop that
   * fails still leaves a file at this path — and that is the path the caller
   * is told about so a partial recording is not invisible.
   */
  const recordingPaths = new Map<string, string>();
  /** laneId → the timer that stops the recording at its cap. */
  const capTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** laneId → the stop in flight. Serialises a stop against the cap firing. */
  const stopping = new Map<string, Promise<MacDesktopRecordingStatus>>();
  /** Told once the helper has closed a lane's recording file (`saveBeforeClose`). */
  const fileClosed = new Map<string, () => void>();
  /** laneId → where the running recording's raw file goes and what it becomes. */
  const raws = new Map<string, RawRecording>();
  /**
   * laneIds whose `record.start` has not answered yet.
   *
   * The helper's media thread starts inside `record.start`, before its reply
   * reaches the brain, so its recorder can die while this side still has no
   * status to fail.
   */
  const starting = new Set<string>();
  /**
   * laneId → the helper's one `recording-interrupted` report, seen before the
   * start it belongs to settled. The helper sends it once, so dropping it
   * would leave a recording that is `running: true` while its frames are not
   * being written.
   */
  const pendingInterrupts = new Map<string, string>();

  const endRaw = (laneId: string): RawRecording | null => {
    const raw = raws.get(laneId) ?? null;
    raw?.stopWatch();
    raws.delete(laneId);
    return raw;
  };

  const isUserRecording = (laneId: string): boolean =>
    recordings.get(laneId)?.running === true;

  const clearCap = (laneId: string): void => {
    const timer = capTimers.get(laneId);
    if (timer) clearTimeout(timer);
    capTimers.delete(laneId);
  };

  const armCap = (laneId: string, ms: number): void => {
    clearCap(laneId);
    const timer = setTimeout(() => {
      capTimers.delete(laneId);
      deps.logger.info("mac_desktop.recording.cap_reached", { laneId, maxDurationMs: ms });
      void stopUserRecording(laneId, null, "cap").catch((error: unknown) => {
        deps.logger.warn("mac_desktop.recording.cap_stop_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, ms);
    // A ten-minute timer must not be the reason Electron refuses to quit.
    (timer as unknown as { unref?: () => void }).unref?.();
    capTimers.set(laneId, timer);
  };

  /**
   * Stops the lane's recording and files it under the chat that started it.
   *
   * `stopperChatSessionId` only matters for a recording no chat owns: it is
   * then the chat the proof is filed under, as before owners were kept.
   * `fileProof: false` files nothing here: a caller on another machine files
   * the video in its own drawer, with the caption the status still carries.
   */
  const stopUserRecording = (
    laneId: string,
    stopperChatSessionId: string | null,
    reason: MacDesktopRecordingStopReason,
    fileProof = true,
  ): Promise<MacDesktopRecordingStatus> => {
    const inFlight = stopping.get(laneId);
    if (inFlight) return inFlight;
    const run = finishUserRecording(laneId, stopperChatSessionId, reason, fileProof);
    stopping.set(laneId, run);
    const forget = (): void => {
      if (stopping.get(laneId) === run) stopping.delete(laneId);
    };
    run.then(forget, forget);
    return run;
  };

  const finishUserRecording = async (
    laneId: string,
    stopperChatSessionId: string | null,
    reason: MacDesktopRecordingStopReason,
    fileProof: boolean,
  ): Promise<MacDesktopRecordingStatus> => {
    const existing = recordings.get(laneId);
    if (!existing?.running) {
      // Only a failed recording has a partial file worth naming; a clean
      // stop's path is a finished movie and needs no warning attached.
      throw deps.recordingNotRunning(laneId, existing?.lastError ? existing.filePath : null);
    }
    clearCap(laneId);
    let reply: DesktopSeatReply;
    try {
      const provider = await deps.ensureProvider();
      reply = await provider.stopRecording({ laneId });
    } catch (error) {
      // One truth for recording state. The helper removes its recorder
      // before it finalises, so a stop that fails still means no recording is
      // running — leaving the local status on `running: true` made `status`
      // and the next `stop` disagree, and the pane kept showing a stop
      // button that could only fail. The intended path is kept because a
      // partial file is still inspectable.
      const partialFilePath = recordingPaths.get(laneId) ?? existing.filePath;
      endRaw(laneId);
      demoTrackRegistry.discard(macDesktopDemoKey(laneId));
      const failed: MacDesktopRecordingStatus = {
        ...existing,
        running: false,
        filePath: partialFilePath,
        lastError: error instanceof Error ? error.message : String(error),
        stopReason: reason,
      };
      recordings.set(laneId, failed);
      // Cleared before the event: a listener that asks to stop again on
      // "stopped" must hear "not running", not get this finished stop back.
      stopping.delete(laneId);
      deps.emit({ type: "recording-changed", status: failed });
      throw error;
    }
    // Wall clock, like the Apple recorder's: the idle cut shortens the video,
    // never the span of real time the proof says it covers.
    const stoppedAtMs = deps.now();
    const recordedTo = new Date(stoppedAtMs).toISOString();
    recordingPaths.delete(laneId);
    const rawFilePath = typeof reply.filePath === "string" && reply.filePath.trim().length
      ? reply.filePath.trim()
      : null;
    // A driver that sends no lengths (or none yet) still recorded from the
    // start to now: the wall clock is the honest fallback, and the demo (or
    // the raw file's own index) replaces the video length below.
    const replyLengths = readLengths(reply);
    const startedAtMs = existing.startedAt ? Date.parse(existing.startedAt) : Number.NaN;
    const rawLengths: RecordingLengths = replyLengths.wallDurationMs > 0 || !Number.isFinite(startedAtMs)
      ? replyLengths
      : { ...replyLengths, wallDurationMs: Math.max(0, stoppedAtMs - startedAtMs) };
    const raw = endRaw(laneId);
    const demoKey = macDesktopDemoKey(laneId);
    // The raw file is recorded at wall clock, so its first frame was its
    // length before the stop. The track is measured from that frame.
    demoTrackRegistry.markFirstFrame(demoKey, stoppedAtMs - rawLengths.wallDurationMs);
    const track = demoTrackRegistry.end(demoKey, { durationSeconds: rawLengths.wallDurationMs / 1000, atMs: stoppedAtMs });
    fileClosed.get(laneId)?.();
    const making: MacDesktopRecordingStatus = { ...existing, running: false, makingDemo: true, stopReason: reason };
    recordings.set(laneId, making);
    deps.emit({ type: "recording-changed", status: making });

    let filePath = rawFilePath;
    let lengths = rawLengths;
    let demo: DemoArtifactMetadata | null = null;
    let demoError: string | null = null;
    if (rawFilePath) {
      try {
        const produced = await produceDemoVideo({
          rawPath: rawFilePath,
          outputPath: raw?.finalPath ?? rawFilePath,
          track,
          plain: raw?.plain ?? false,
          engines: deps.demoEngines?.engines() ?? [],
          missingEngineReason: deps.demoEngines?.missingEngineReason?.() ?? null,
          logger: deps.logger,
        });
        filePath = produced.path;
        demo = produced.metadata;
        lengths = demoLengths(produced.metadata);
      } catch (error) {
        demoError = error instanceof Error ? error.message : String(error);
        deps.logger.warn("mac_desktop.recording_demo_failed", { laneId, error: demoError });
        // An empty or unfinished movie is never proof, and nothing reads it.
        if (error instanceof DemoRecordingUnusableError) {
          filePath = null;
          lengths = { durationMs: 0, wallDurationMs: rawLengths.wallDurationMs, idleCutMs: 0 };
          await fs.promises.rm(rawFilePath, { force: true }).catch(() => {});
        }
      }
    }
    const finished: MacDesktopRecordingStatus = {
      ...existing,
      running: false,
      makingDemo: false,
      filePath,
      ...lengths,
      lastError: demoError,
      stopReason: reason,
      // Filed, but not as a demo: say so where the caller reads the result.
      demoNote: demo?.fallbackReason ? demoProofSentence(demo) : null,
    };
    // A caption is the opt-in that makes the file reviewer-facing evidence.
    // Without one it stays a scratch file and nothing reaches the drawer.
    // The pane always sends one; an agent has to write its own. The one
    // exception is the cap: a chat's recording that ran out files itself, as
    // the Apple device's does, under "Mac Desktop recording · {lane} · 0:23".
    const capFiled = !existing.caption && isLimitStop(reason) && Boolean(existing.chatSessionId);
    const caption = existing.caption
      ?? (capFiled
        ? `${macDesktopPaneCaption("recording", await Promise.resolve(deps.resolveLaneName?.(laneId)).catch(() => null), productName)} · ${captionDuration(finished)}`
        : null);
    let proofArtifactId: string | null = null;
    if (caption && filePath && fileProof) {
      const filed = await deps.observations.ingestProof({
        laneId,
        // The owner, not whoever stopped it: a recording started in one chat
        // and stopped from another (or by the cap) is still the first chat's.
        chatSessionId: existing.chatSessionId ?? stopperChatSessionId,
        toolName: "desktop record",
        title: caption,
        caption: recordingProofDescription(existing.caption ?? defaultRecordingDescription(productName), finished, demo),
        filePath,
        kind: "video_recording",
        metadata: {
          durationMs: lengths.durationMs,
          wallDurationMs: lengths.wallDurationMs,
          idleCutMs: lengths.idleCutMs,
          stopReason: reason,
          ...(demo ? { demo } : {}),
        },
        // ADE's own recorder wrote this file between these two times. Without
        // it the broker read an agent's recording started in an earlier turn
        // as a video "recorded before this request".
        provenance: {
          source: "ade-recorder",
          recordedFrom: existing.startedAt,
          recordedTo,
        },
      }).catch((error: unknown) => {
        deps.logger.warn("mac_desktop.recording_proof_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      });
      proofArtifactId = filed?.artifacts[0]?.id ?? null;
      if (proofArtifactId) deps.onRecordingFiled?.();
    }
    const status: MacDesktopRecordingStatus = {
      ...finished,
      caption,
      proofArtifactId,
      bytes: await readCaptureBytes(filePath),
    };
    recordings.set(laneId, status);
    stopping.delete(laneId);
    deps.emit({ type: "recording-changed", status });
    return status;
  };

  /**
   * The helper's encoder died mid-recording (ffmpeg exited: disk full, an
   * OOM kill, a codec error). Run the ordinary stop so the helper drops its
   * dead recorder (the next start would otherwise be refused as "already
   * recording") and the failure lands in the status through the stop's own
   * error path, instead of a running recording whose frames are dropped.
   */
  const reportInterruption = (laneId: string, message: string): void => {
    deps.logger.warn("mac_desktop.recording.interrupted", { laneId, message });
    void stopUserRecording(laneId, null, "requested").catch((error: unknown) => {
      deps.logger.warn("mac_desktop.recording.interrupted_stop_failed", {
        laneId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  /** Applies a report the helper sent before the start had a status to fail. */
  const applyPendingInterrupt = (laneId: string): void => {
    const message = pendingInterrupts.get(laneId);
    if (message === undefined) return;
    pendingInterrupts.delete(laneId);
    reportInterruption(laneId, message);
  };

  return {
    recordings,

    /**
     * The helper reports this once per recorder. Until `record.start` has
     * answered there is no status to fail — the media thread starts inside
     * that request — so the report is kept for the start to apply; dropping it
     * would leave a "running" recording that had already lost its encoder.
     */
    interruptRecording(laneId: string, message: string): void {
      if (!recordings.get(laneId)?.running) {
        if (starting.has(laneId)) pendingInterrupts.set(laneId, message);
        return;
      }
      reportInterruption(laneId, message);
    },

    async startRecording(args: MacDesktopRecordStartArgs): Promise<MacDesktopRecordingStatus> {
      const laneId = args.laneId.trim();
      deps.requireDisplay(laneId);
      const provider = await deps.ensureProvider();
      deps.assertPermission("screenRecording");
      // A stop still making its demo ends first. Its status would otherwise
      // land on top of this new recording's, which then could not be stopped.
      const inFlight = stopping.get(laneId);
      if (inFlight) await inFlight.catch(() => null);
      const existing = recordings.get(laneId);
      if (existing?.running) return existing;
      // A captioned recording is played back in the thread before it is ever
      // filed as proof.
      const finalPath = deps.observations.artifactPath(`mac-desktop-recording-${laneId}`, "mp4");
      // The helper writes the raw recording (wall clock, nothing cut); the
      // stop turns it into the demo at `finalPath` and deletes it.
      const filePath = rawPathFor(finalPath);
      const fps = clampFps(args.fps, 15);
      const chatSessionId = args.chatSessionId?.trim() || null;
      const plain = args.plain === true || args.keepIdle === true;
      const demoKey = macDesktopDemoKey(laneId);
      demoTrackRegistry.begin(demoKey, { surface: "mac-desktop", chatSessionId, laneId });
      // A plain recording is still fitted to 10 MB by an engine, so it fetches too.
      deps.demoEngines?.prepare?.();
      // From here until the status exists, the helper may report the recorder
      // it has already started; `interruptRecording` keeps that report for the
      // drain below instead of dropping it.
      starting.add(laneId);
      try {
        await startHelperRecording({
          start: () => provider.startRecording({ laneId, fps, filePath, keepIdle: true }),
          stop: async () => stoppedFilePath(await provider.stopRecording({ laneId })),
          logger: deps.logger,
          key: laneId,
          exclusive: false,
          stillOwned: () => !isUserRecording(laneId),
        });
      } catch (error) {
        starting.delete(laneId);
        // The report belonged to a start that failed; the caller gets that
        // failure directly, and a later start must not inherit the stop.
        pendingInterrupts.delete(laneId);
        demoTrackRegistry.discard(demoKey);
        throw error;
      }
      recordingPaths.set(laneId, filePath);
      raws.get(laneId)?.stopWatch();
      raws.set(laneId, {
        rawPath: filePath,
        finalPath,
        plain,
        stopWatch: watchDemoRecording({
          key: demoKey,
          rawPath: filePath,
          logger: deps.logger,
          now: deps.now,
          onLimit: (limit) => {
            void stopUserRecording(laneId, null, limit).catch((error: unknown) => {
              deps.logger.warn("mac_desktop.recording.limit_stop_failed", {
                laneId,
                limit,
                error: error instanceof Error ? error.message : String(error),
              });
            });
          },
        }),
      });
      const maxDurationMs = recordingCapMsFor(args.maxSeconds);
      const status: MacDesktopRecordingStatus = {
        laneId,
        running: true,
        startedAt: new Date(deps.now()).toISOString(),
        filePath: null,
        durationMs: null,
        caption: args.caption?.trim() || null,
        lastError: null,
        chatSessionId,
        maxDurationMs,
        plain,
      };
      recordings.set(laneId, status);
      starting.delete(laneId);
      armCap(laneId, maxDurationMs);
      deps.emit({ type: "recording-changed", status });
      applyPendingInterrupt(laneId);
      return status;
    },

    async stopRecording(args: { laneId: string; chatSessionId?: string | null; proof?: boolean | null }): Promise<MacDesktopRecordingStatus> {
      return await stopUserRecording(args.laneId.trim(), args.chatSessionId?.trim() || null, "requested", args.proof !== false);
    },

    /**
     * The lane's screen is about to close: ends a running recording first, so
     * its video is kept and filed. Resolves once the file is whole (the demo
     * is made after the screen is gone), or after `timeoutMs`.
     */
    async saveBeforeClose(laneId: string, timeoutMs = 10_000): Promise<void> {
      if (!recordings.get(laneId)?.running) return;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          // A late end of this save must not take a newer save's place.
          if (fileClosed.get(laneId) === done) fileClosed.delete(laneId);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        fileClosed.set(laneId, done);
        void stopUserRecording(laneId, null, "requested").catch((error: unknown) => {
          deps.logger.warn("mac_desktop.recording_save_before_close_failed", {
            laneId,
            error: error instanceof Error ? error.message : String(error),
          });
        }).finally(done);
      });
    },

    forgetLane(laneId: string): void {
      clearCap(laneId);
      endRaw(laneId);
      demoTrackRegistry.discard(macDesktopDemoKey(laneId));
      recordings.delete(laneId);
      recordingPaths.delete(laneId);
      starting.delete(laneId);
      pendingInterrupts.delete(laneId);
    },

    clear(): void {
      for (const laneId of [...capTimers.keys()]) clearCap(laneId);
      for (const laneId of [...raws.keys()]) {
        endRaw(laneId);
        demoTrackRegistry.discard(macDesktopDemoKey(laneId));
      }
      recordings.clear();
      recordingPaths.clear();
      starting.clear();
      pendingInterrupts.clear();
    },
  };
}

export type MacDesktopRecording = ReturnType<typeof createMacDesktopRecording>;
