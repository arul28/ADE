/**
 * The quick prompt: a key for the whole computer that opens a small box over
 * whatever app is in front, to write to DAEX from anywhere
 * (`docs/features/quick-prompt/README.md`).
 *
 * The contract between main (the key, the box window, the relay), the box's
 * own small renderer, and the project window that sends (the host). Pure, so
 * main, both renderers and the tests read the same rules.
 */

import { BRAND } from "./brand";
import type { KeyboardPlatform } from "./keybindingEditor";

/**
 * Where a quick prompt goes. The first version writes to the CTO only. A new
 * chat (`"new-chat"`) and an existing chat (`"chat"`, with its session and
 * pin) join this union later; every switch over it is exhaustive, so adding a
 * kind is a compile error everywhere it must be handled.
 */
export type QuickPromptTarget = { kind: "cto" };

/**
 * Whether the quick prompt is on before the person has chosen. Off on every
 * platform until the box has been checked on a real Mac (focus return,
 * full-screen spaces, Stage Manager). Turning it on for macOS is this one line.
 */
export const QUICK_PROMPT_ON_BY_DEFAULT: Readonly<Record<KeyboardPlatform, boolean>> = {
  mac: false,
  windows: false,
  linux: false,
};

/**
 * The key Settings offers. Option+Space on a Mac. Windows keeps Alt+Space for
 * the window menu, and Ctrl+Alt is AltGr on many layouts, so Windows and Linux
 * are offered Ctrl+Shift+Space as a one-click pick, never registered unasked.
 */
export const QUICK_PROMPT_SUGGESTED_ACCELERATOR: Readonly<Record<KeyboardPlatform, string>> = {
  mac: "Alt+Space",
  windows: "Control+Shift+Space",
  linux: "Control+Shift+Space",
};

/** What this computer keeps (main's global state file). */
export type QuickPromptSettings = {
  enabled: boolean;
  /** An Electron accelerator ("Alt+Space"), or null when none was ever picked. */
  accelerator: string | null;
};

export function keyboardPlatformOf(platform: string): KeyboardPlatform {
  if (platform === "darwin") return "mac";
  return platform === "win32" ? "windows" : "linux";
}

export function defaultQuickPromptSettings(platform: KeyboardPlatform): QuickPromptSettings {
  return {
    enabled: QUICK_PROMPT_ON_BY_DEFAULT[platform],
    // Off by default, so no key is saved: the suggestion stays a suggestion.
    accelerator: QUICK_PROMPT_ON_BY_DEFAULT[platform] ? QUICK_PROMPT_SUGGESTED_ACCELERATOR[platform] : null,
  };
}

/** A saved value read back field by field; anything unreadable is the default. */
export function sanitizeQuickPromptSettings(raw: unknown, platform: KeyboardPlatform): QuickPromptSettings {
  const fallback = defaultQuickPromptSettings(platform);
  if (!raw || typeof raw !== "object") return fallback;
  const record = raw as { enabled?: unknown; accelerator?: unknown };
  const accelerator = typeof record.accelerator === "string" && record.accelerator.trim()
    ? record.accelerator.trim().slice(0, 64)
    : fallback.accelerator;
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : fallback.enabled,
    accelerator,
  };
}

export type QuickPromptSupport = { supported: true } | { supported: false; reason: string };

/**
 * Whether this computer can have the quick prompt. Wayland lets no app take a
 * key for the whole desktop without a portal, and places no window where it
 * is asked to, so the box is not offered there. The hosted web client has no
 * desktop process at all.
 */
export function quickPromptSupport(input: {
  platform: string;
  web?: boolean;
  sessionType?: string | null;
  waylandDisplay?: string | null;
}): QuickPromptSupport {
  if (input.web) {
    return { supported: false, reason: `Open ${BRAND.NAME} on your computer to use the quick prompt.` };
  }
  if (input.platform === "darwin" || input.platform === "win32") return { supported: true };
  if (input.platform === "linux") {
    const wayland = (input.sessionType ?? "").trim().toLowerCase() === "wayland"
      || Boolean(input.waylandDisplay?.trim());
    return wayland
      ? { supported: false, reason: "Your desktop (Wayland) doesn't let apps use a key across the whole system." }
      : { supported: true };
  }
  return { supported: false, reason: "The quick prompt isn't available on this computer." };
}

/**
 * How the key stands right now.
 * - `off`: switched off, or no key picked; nothing is registered.
 * - `ready`: registered with the OS.
 * - `taken`: the OS refused it (another app has it). Nothing is registered,
 *   or the previous key still is (`activeAccelerator`).
 * - `unsupported`: this computer can't have it (`support.reason`).
 */
export type QuickPromptKeyState = "off" | "ready" | "taken" | "unsupported";

export type QuickPromptStatus = {
  platform: KeyboardPlatform;
  support: QuickPromptSupport;
  settings: QuickPromptSettings;
  suggestedAccelerator: string;
  keyState: QuickPromptKeyState;
  /** The key registered with the OS now; after a refused change, the old one. */
  activeAccelerator: string | null;
  /** The key the OS last refused, while it is still the one asked for. */
  refusedAccelerator: string | null;
};

/** One file the box attaches, carried inline because the host saves it on the CTO's machine. */
export type QuickPromptFile = {
  name: string;
  mimeType: string;
  /** Raw base64, never a data URL (the renderer CSP has no `data:` connect source). */
  dataBase64: string;
  size: number;
};

/** At most this many files per prompt; each is held to the chat attachment limit. */
export const QUICK_PROMPT_MAX_FILES = 5;

export type QuickPromptSubmit = {
  target: QuickPromptTarget;
  text: string;
  files: QuickPromptFile[];
};

export type QuickPromptErrorKind =
  | "no-project"
  | "project-opening"
  | "no-window"
  | "cto-not-set-up"
  | "cto-offline"
  | "cto-not-ready"
  | "cto-waking"
  | "cto-free-models"
  | "attachment-failed"
  | "queue-full"
  | "send-failed"
  | "window-closed"
  | "timed-out";

/** What the box offers beside an error. */
export type QuickPromptErrorAction = "open-daex" | "open-cto" | "retry";

export type QuickPromptError = {
  kind: QuickPromptErrorKind;
  message: string;
  action?: QuickPromptErrorAction;
};

export type QuickPromptSent = {
  target: QuickPromptTarget;
  sessionId: string;
  projectName: string;
  machineName: string | null;
};

export type QuickPromptResult = { ok: true; sent: QuickPromptSent } | { ok: false; error: QuickPromptError };

/** What the box shows above the text: where the message will go. */
export type QuickPromptContext =
  | { ok: true; projectName: string; ctoMachineName: string | null }
  | { ok: false; error: QuickPromptError };

/** "Open in DAEX" after a send (`sessionId` null: just bring the project forward). */
export type QuickPromptOpenRef = { target: QuickPromptTarget; sessionId: string | null };

/** What main asks the project window that sends for the box. */
export type QuickPromptHostRequest =
  | { requestId: string; kind: "context" }
  | { requestId: string; kind: "submit"; submit: QuickPromptSubmit }
  | { requestId: string; kind: "open"; open: QuickPromptOpenRef };

export type QuickPromptHostAnswer =
  | { kind: "context"; context: QuickPromptContext }
  | { kind: "submit"; result: QuickPromptResult }
  | { kind: "open"; ok: boolean };

/** The relay's answer to the box for one submit. */
export type QuickPromptBoxResult = { requestId: string; result: QuickPromptResult };

/** The box's height is its content's, inside these bounds. */
export const QUICK_PROMPT_BOX_WIDTH = 620;
export const QUICK_PROMPT_BOX_MIN_HEIGHT = 112;
export const QUICK_PROMPT_BOX_MAX_HEIGHT = 420;

/** The copy shared by main (a relay failure) and the host. */
export const QUICK_PROMPT_COPY = {
  noWindow: `Open a project in ${BRAND.NAME} first.`,
  windowClosed: `The ${BRAND.NAME} window closed before the message went out. Your text is still here.`,
  timedOut: `${BRAND.NAME} didn't confirm the send. Open the CTO to check before you send it again.`,
} as const;
