import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { NotchEventKind, NotchMachine } from "../../../shared/notch";
import type { Logger } from "../logging/logger";
import type { NotchAvatar } from "./notchAvatars";

/**
 * The notch on this Mac's built-in screen, as the helper measured it, in
 * Electron's points: `centerX` and `top` place the notch, `height` is how far
 * it hangs down.
 */
export type NotchInfo = { width: number; height: number; centerX: number; top: number; simulated: boolean };

/** One row of a peek, as the helper draws it. */
export type NotchPeek = {
  id: string;
  kind: NotchEventKind | "summary";
  title: string;
  detail?: string;
  lane?: string | null;
  laneColor?: string | null;
  insertions?: number | null;
  deletions?: number | null;
  machine?: NotchMachine | null;
  avatar?: NotchAvatar | null;
};

/** What DAEX tells the helper (`ADENotchHelperCore/Protocol.swift`). */
export type NotchCommand =
  | ({ type: "peek" } & NotchPeek)
  | { type: "dismiss" }
  | { type: "settings"; peekSeconds: number; sound: boolean }
  | { type: "compose-open"; width?: number; height?: number }
  | { type: "compose-resize"; width?: number; height: number }
  | { type: "compose-close" }
  | { type: "quit" };

/** What the person, or the Mac, did with a peek. */
export type NotchPeekEvent =
  | { type: "open"; id: string }
  /** Their text is on screen, or the person (or the clock) put them away. */
  | { type: "shown"; ids: string[] }
  /** It could not show: no notched screen now, or a Focus or screen sharing is on. */
  | { type: "dropped"; id: string; reason: string };

export type NotchHelper = {
  /** The notch now; null with no notched screen, or before the helper answered. */
  notch(): NotchInfo | null;
  send(command: NotchCommand): void;
  dispose(): void;
};

/** `<resources>/native/ade-notch-helper` packaged; the dev build's copy otherwise. */
export function resolveNotchHelperPath(input: { packaged: boolean; resourcesPath: string; appPath: string }): string {
  return input.packaged
    ? path.join(input.resourcesPath, "native", "ade-notch-helper")
    : path.join(input.appPath, "resources", "native", "ade-notch-helper");
}

function readNotch(value: unknown): NotchInfo | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const numbers = [record.width, record.height, record.centerX, record.top];
  if (!numbers.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return {
    width: record.width as number,
    height: record.height as number,
    centerX: record.centerX as number,
    top: record.top as number,
    simulated: record.simulated === true,
  };
}

function simulateArgs(simulate: boolean | number): string[] {
  if (!simulate) return [];
  return typeof simulate === "number" ? ["--simulate-notch", `--display=${simulate}`] : ["--simulate-notch"];
}

const MAX_RESTARTS = 3;
/** A helper that ran this long was healthy: its crash starts a new count. */
const HEALTHY_MS = 10 * 60_000;
const LINE_CAP = 64 * 1024;

/**
 * The notch helper as a child of main: macOS only, started once and restarted
 * up to three times in a row if it dies. It exits by itself when main goes (stdin
 * closes), so it cannot outlive DAEX. Commands sent while it is down are
 * dropped: the quick prompt then simply opens without the notch, and a chat's
 * banner shows in place of its peek.
 */
export function createNotchHelper(args: {
  executablePath: string;
  /** Development: draw a notch on a screen that has none; a number names the display. */
  simulate: boolean | number;
  logger: Logger;
  /**
   * The notch went away under whatever hung from it: the helper stopped (it
   * may restart) or the notched screen did (the lid closed). There is no black
   * shape behind the box then.
   */
  onLost?: () => void;
  /** The helper measured the screens: at its start, and whenever the notched one comes or goes. */
  onScreen?: (notch: NotchInfo | null) => void;
  onPeek?: (event: NotchPeekEvent) => void;
}): NotchHelper | null {
  const { logger } = args;
  if (process.platform !== "darwin") return null;
  if (!fs.existsSync(args.executablePath)) {
    logger.info("notch.helper_missing", { executablePath: args.executablePath });
    return null;
  }

  let child: ChildProcessWithoutNullStreams | null = null;
  let notch: NotchInfo | null = null;
  let buffer = "";
  let restarts = 0;
  let disposed = false;

  const onLine = (line: string): void => {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      logger.warn("notch.helper_unreadable_line", { length: line.length });
      return;
    }
    if (event.type === "ready" || event.type === "screen") {
      const had = notch != null;
      notch = readNotch(event.notch);
      if (had && !notch) args.onLost?.();
      logger.info("notch.helper_screen", { hasNotch: notch != null, simulated: notch?.simulated ?? false });
      args.onScreen?.(notch);
    } else if (event.type === "open" && typeof event.id === "string") {
      args.onPeek?.({ type: "open", id: event.id });
    } else if ((event.type === "shown" || event.type === "dismissed") && Array.isArray(event.ids)) {
      args.onPeek?.({ type: "shown", ids: event.ids.map(String) });
    } else if (event.type === "dropped" && typeof event.id === "string") {
      args.onPeek?.({ type: "dropped", id: event.id, reason: String(event.reason) });
    }
  };

  const start = (): void => {
    if (disposed) return;
    const spawned = spawn(args.executablePath, simulateArgs(args.simulate), { stdio: ["pipe", "pipe", "pipe"] });
    child = spawned;
    buffer = "";
    const startedAt = performance.now();
    spawned.stdout.setEncoding("utf8");
    spawned.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > LINE_CAP) buffer = buffer.slice(-LINE_CAP);
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) onLine(line);
        newline = buffer.indexOf("\n");
      }
    });
    spawned.stderr.setEncoding("utf8");
    spawned.stderr.on("data", (chunk: string) => logger.warn("notch.helper_stderr", { message: chunk.slice(0, 2_000) }));
    spawned.stdin.on("error", () => undefined);
    spawned.once("error", (error) => logger.warn("notch.helper_error", { error: error.message }));
    spawned.once("close", (code, signal) => {
      if (child !== spawned) return;
      child = null;
      notch = null;
      logger.info("notch.helper_exited", { code, signal, disposed });
      if (!disposed) args.onLost?.();
      if (performance.now() - startedAt >= HEALTHY_MS) restarts = 0;
      if (disposed || restarts >= MAX_RESTARTS) return;
      restarts += 1;
      setTimeout(start, 1_000 * restarts).unref();
    });
  };

  start();

  return {
    notch: () => notch,
    send(command: NotchCommand): void {
      if (!child || child.stdin.destroyed) return;
      child.stdin.write(`${JSON.stringify(command)}\n`);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      const current = child;
      child = null;
      notch = null;
      if (!current) return;
      current.stdin.end();
      setTimeout(() => {
        if (current.exitCode == null && current.signalCode == null) current.kill();
      }, 500).unref();
    },
  };
}
