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
import { formatAttachmentSize } from "./chatAttachmentLimits";
import { acceleratorShapeRefusal } from "./globalAccelerator";
import type { KeyboardPlatform } from "./keybindingEditor";

/**
 * Where a quick prompt goes. The first version writes to the CTO only. A new
 * chat (`"new-chat"`) and an existing chat (`"chat"`, with its session and
 * pin) join this union later; every switch over it is exhaustive, so adding a
 * kind is a compile error everywhere it must be handled.
 */
export type QuickPromptTarget = { kind: "cto" };

/** The rollout switch: whether the quick prompt is on before the person chooses (off everywhere until checked on a real Mac). */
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

/** "Check it" listens this long for a press, then stops on its own (main and Settings). */
export const QUICK_PROMPT_CHECK_MS = 15_000;

/** The longest message the box sends; a longer one is refused, never cut. */
export const QUICK_PROMPT_MAX_TEXT_CHARS = 100_000;

/** At most this many files per prompt; each is held to the chat attachment limit. */
export const QUICK_PROMPT_MAX_FILES = 5;

/** What this computer keeps (main's global state file). */
export type QuickPromptSettings = {
  enabled: boolean;
  /** An Electron accelerator ("Alt+Space"), or null when none was ever picked. */
  accelerator: string | null;
};

/** A change from Settings: only the fields it names. */
export type QuickPromptSettingsPatch = Partial<QuickPromptSettings>;

export function keyboardPlatformOf(platform: string): KeyboardPlatform {
  if (platform === "darwin") return "mac";
  return platform === "win32" ? "windows" : "linux";
}

/** A key that passes the shape check, or null. Every saved, sent or default key goes through it. */
function usableAccelerator(value: unknown, platform: KeyboardPlatform): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, 64);
  return trimmed && !acceleratorShapeRefusal(trimmed, platform) ? trimmed : null;
}

export function defaultQuickPromptSettings(platform: KeyboardPlatform): QuickPromptSettings {
  // Off by default, so no key is saved: the suggestion stays a suggestion. On
  // by default, the suggested key still has to pass the shape check.
  const accelerator = QUICK_PROMPT_ON_BY_DEFAULT[platform]
    ? usableAccelerator(QUICK_PROMPT_SUGGESTED_ACCELERATOR[platform], platform)
    : null;
  return { enabled: QUICK_PROMPT_ON_BY_DEFAULT[platform] && accelerator != null, accelerator };
}

/**
 * A saved value read back field by field; anything unreadable is the default.
 * A key that fails the shape check (a hand-edited bare "Escape") is dropped:
 * main would otherwise register it, and unregistering it later would release
 * a hotkey another part of DAEX holds.
 */
export function sanitizeQuickPromptSettings(raw: unknown, platform: KeyboardPlatform): QuickPromptSettings {
  const fallback = defaultQuickPromptSettings(platform);
  if (!raw || typeof raw !== "object") return fallback;
  const record = raw as { enabled?: unknown; accelerator?: unknown };
  const saved = usableAccelerator(record.accelerator, platform);
  const accelerator = saved ?? (record.accelerator === null ? null : fallback.accelerator);
  const enabled = typeof record.enabled === "boolean" ? record.enabled : fallback.enabled;
  return { enabled: enabled && accelerator != null, accelerator };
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
 * - `taken`: the OS refused the key last asked for (another app has it). The
 *   saved key (`activeAccelerator`) still works when there is one.
 * - `unsupported`: this computer can't have it (`support.reason`).
 */
export type QuickPromptKeyState = "off" | "ready" | "taken" | "unsupported";

export function quickPromptKeyState(input: {
  supported: boolean;
  settings: QuickPromptSettings;
  registered: string | null;
  refused: string | null;
}): QuickPromptKeyState {
  if (!input.supported) return "unsupported";
  if (input.refused) return "taken";
  const { enabled, accelerator } = input.settings;
  return enabled && accelerator && input.registered === accelerator ? "ready" : "off";
}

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

export type QuickPromptSubmit = {
  target: QuickPromptTarget;
  text: string;
  files: QuickPromptFile[];
  /**
   * One id per message, made by the box: the same id for every retry of the
   * same text and files, a new one after "Sent" or an edit. The host sends it
   * as `clientSendId`, so a retry of a send that already landed is a no-op.
   */
  clientSendId: string;
  /**
   * The project this message is for (`QuickPromptContext.projectKey`, the one
   * the box showed when the message was first sent). Main sends it through a
   * window showing that project, and the host refuses it before any machine
   * call when the project it would send for is another one.
   */
  projectKey: string;
  /**
   * On a retry: the CTO home and chat its first attempt may have reached. The
   * host refuses the retry before any send when the CTO's home or chat is
   * another one now (the send id only dedupes within one chat).
   */
  sentTo?: QuickPromptSentTo | null;
};

/** The CTO home (its pin's key) and chat a send went to, and the home's name to show. */
export type QuickPromptSentTo = { homeKey: string; sessionId: string; machineName: string | null };

export const QUICK_PROMPT_ERROR_KINDS = [
  "no-project",
  "project-opening",
  "project-changed",
  "no-window",
  "context-failed",
  "cto-not-set-up",
  "cto-offline",
  "cto-home-unconfirmed",
  "cto-moved",
  "cto-waking",
  "cto-free-models",
  "attachment-failed",
  "queue-full",
  "too-long",
  "send-failed",
  "send-unconfirmed",
  "steer-unconfirmed",
  "send-in-flight",
  "window-closed",
  "timed-out",
] as const;

export type QuickPromptErrorKind = (typeof QUICK_PROMPT_ERROR_KINDS)[number];

/**
 * Failures after the message may have reached the CTO (the send call was
 * made, or the window doing it went away or stopped answering). The box says
 * it couldn't confirm the send and offers the CTO first. Every other kind is
 * known to be before any send.
 */
export function quickPromptSendUnconfirmed(kind: QuickPromptErrorKind): boolean {
  return kind === "send-unconfirmed" || kind === "steer-unconfirmed" || kind === "send-in-flight"
    || kind === "window-closed" || kind === "timed-out";
}

/**
 * Whether the box may submit the same message (the same send id) again after
 * this error, by any route: Enter, the Send button, "Send again". The box
 * decides, so it holds whichever window sends next.
 *
 * Yes for every "not sent" error, and for an unconfirmed plain send: it
 * reuses the send id, and the brain makes a repeat of a send that landed a
 * no-op. No wherever a steer may have gone out, because a steer has no send
 * id: an unanswered steer, a message still on its way, and a window that
 * closed or stopped answering (main can't know whether that window steered).
 * An edit makes a new message, which may go.
 */
export function quickPromptMaySendAgain(error: Pick<QuickPromptError, "kind" | "steerAttempted">): boolean {
  if (!quickPromptSendUnconfirmed(error.kind)) return true;
  return error.kind === "send-unconfirmed" && !error.steerAttempted;
}

/** The chip's tone for an error: a wait-and-retry state is a warning, the rest are errors. */
export function quickPromptErrorTone(kind: QuickPromptErrorKind): "warning" | "error" {
  return kind === "project-opening" || kind === "project-changed" || kind === "cto-waking" || kind === "cto-home-unconfirmed"
    || quickPromptSendUnconfirmed(kind)
    ? "warning"
    : "error";
}

/** What the box offers beside an error. */
type QuickPromptErrorAction = "open-daex" | "open-cto" | "retry";

export type QuickPromptError = {
  kind: QuickPromptErrorKind;
  message: string;
  action?: QuickPromptErrorAction;
  /** A steer may have gone out for this message (or nobody can tell): it is never sent again as it is. */
  steerAttempted?: true;
  /** An unconfirmed send: the CTO home and chat it went to, so a retry can only go there. */
  sentTo?: QuickPromptSentTo;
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
  | {
      ok: true;
      projectName: string;
      /**
       * Which project, as the host scopes the CTO's home: a remote copy's
       * binding key (its machine and project), else the checkout's root. Two
       * projects, and two copies of one project on different machines, differ.
       */
      projectKey: string;
      ctoMachineName: string | null;
    }
  | { ok: false; error: QuickPromptError };

/**
 * Which context reply the box may show: only the one for its latest request.
 * An older request answered late (or one from before the box was hidden and
 * shown again) never replaces a newer answer, so the box never shows one
 * project while a send would carry another.
 */
export function createQuickPromptContextRequests() {
  let latest = 0;
  return {
    /** A new request; its number is the only one whose answer counts. */
    begin(): number {
      latest += 1;
      return latest;
    },
    isCurrent(request: number): boolean {
      return request === latest;
    },
  };
}

/** The send id a message carries and the project it is bound to, with that project's name to show. */
export type QuickPromptSendBinding = {
  clientSendId: string;
  projectKey: string;
  projectName: string;
  ctoMachineName: string | null;
  /** An attempt with this id may have reached a CTO: it stays bound to its project until an edit. */
  mayHaveGone: boolean;
  /** The CTO home and chat an unconfirmed attempt went to; a retry may go there only. */
  sentTo?: QuickPromptSentTo | null;
};

/**
 * The id and project a send carries. A message already bound keeps both, so
 * "Send again" (and Enter on the same message) goes to the project of its
 * first attempt, never to the one shown now. A new message takes a new id and
 * the project the box shows; with none shown, nothing is sent.
 */
export function quickPromptBindingForSend(
  binding: QuickPromptSendBinding | null,
  shown: QuickPromptContext | null,
  newId: () => string,
): QuickPromptSendBinding | null {
  if (binding) return binding;
  if (!shown?.ok) return null;
  return {
    clientSendId: newId(),
    projectKey: shown.projectKey,
    projectName: shown.projectName,
    ctoMachineName: shown.ctoMachineName,
    mayHaveGone: false,
  };
}

/** Where a send would go, as the box shows it above the text. */
export type QuickPromptDestination = {
  projectKey: string;
  projectName: string;
  ctoMachineName: string | null;
  /** The message is bound to its first attempt's project, which may not be the one in front. */
  bound: boolean;
};

/**
 * What the box shows as the destination: a bound message's own project for as
 * long as the binding holds, whatever project is in front (that is where
 * "Send again" and Enter send it); otherwise the project in front. The box
 * never names one project while a send would go to another.
 */
export function quickPromptDestination(
  binding: QuickPromptSendBinding | null,
  shown: QuickPromptContext | null,
): QuickPromptDestination | null {
  if (binding) {
    return { projectKey: binding.projectKey, projectName: binding.projectName, ctoMachineName: binding.ctoMachineName, bound: true };
  }
  if (!shown?.ok) return null;
  return { projectKey: shown.projectKey, projectName: shown.projectName, ctoMachineName: shown.ctoMachineName, bound: false };
}

/**
 * The binding after a result. Sent: none (the next message is new). A failure
 * after which it may have gone keeps the binding, now marked. A failure where
 * nothing could have gone keeps it only when an earlier attempt may have gone;
 * otherwise it is dropped, so the next send takes the project shown then.
 */
export function quickPromptBindingAfterResult(
  binding: QuickPromptSendBinding | null,
  result: QuickPromptResult,
): QuickPromptSendBinding | null {
  if (!binding || result.ok) return null;
  if (quickPromptSendUnconfirmed(result.error.kind)) {
    // The first attempt's CTO home and chat stay with the message (and its
    // home's name is shown); a later attempt never replaces them.
    const sentTo = binding.sentTo ?? result.error.sentTo ?? null;
    return {
      ...binding,
      mayHaveGone: true,
      sentTo,
      ctoMachineName: sentTo?.machineName ?? binding.ctoMachineName,
    };
  }
  return binding.mayHaveGone ? binding : null;
}

/** "Open in DAEX" after a send (`sessionId` null: just bring the project forward). */
export type QuickPromptOpenRef = {
  target: QuickPromptTarget;
  sessionId: string | null;
  /**
   * The project whose CTO to open (the message's, or the one shown). Main
   * brings forward a window showing it; a window on another project comes
   * forward without opening a CTO, never another project's.
   */
  projectKey: string | null;
};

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
type QuickPromptBoxResult = { requestId: string; result: QuickPromptResult };

/** Why the box went away: only a hide the person asked for from another app may hand focus back (`quickPromptWindow.ts`). */
export type QuickPromptBoxHideReason = "escape" | "sent-timeout";

/** What `preload/quickPromptPreload.ts` gives the box. The box has no `window.ade`. */
export type QuickPromptBridge = {
  getContext: () => Promise<QuickPromptContext>;
  submit: (submit: QuickPromptSubmit) => Promise<{ requestId: string }>;
  onResult: (cb: (result: QuickPromptBoxResult) => void) => () => void;
  open: (ref: QuickPromptOpenRef) => Promise<{ ok: boolean }>;
  pickFiles: () => Promise<{ files: QuickPromptFile[]; refused: string | null }>;
  hide: (reason: QuickPromptBoxHideReason) => void;
  fit: (height: number) => void;
  onShown: (cb: () => void) => () => void;
};

/** The box's height is its content's, inside these bounds. */
export const QUICK_PROMPT_BOX_WIDTH = 620;
export const QUICK_PROMPT_BOX_MIN_HEIGHT = 112;
export const QUICK_PROMPT_BOX_MAX_HEIGHT = 420;

/** Every sentence the quick prompt shows, in the box, the host, main, Settings and the banner. */
export const QUICK_PROMPT_COPY = {
  noProject: `Open a project in ${BRAND.NAME} first.`,
  projectOpening: `${BRAND.NAME} is still opening this project. Try again in a moment.`,
  projectChanged: `${BRAND.NAME} is now on another project, so this wasn't sent. Check where it goes, then send it again.`,
  filesWhileSending: "Wait for this message to go out before adding files.",
  contextFailed: `${BRAND.NAME} couldn't tell where this message would go. Try again in a moment.`,
  ctoNotSetUp: (projectName: string) => `The CTO isn't set up for ${projectName} yet.`,
  ctoOffline: (machineName: string | null) =>
    `The CTO runs on ${machineName || "another computer"}, which can't be reached right now.`,
  ctoHomeUnconfirmed: `${BRAND.NAME} couldn't confirm which computer the CTO runs on. Try again.`,
  ctoMoved: "The CTO has moved to another computer or chat since this message was first sent, so it wasn't sent again. Check the CTO, then change the message to send it again.",
  ctoWaking: "The CTO chat is still waking up. Try again in a moment.",
  ctoFreeModels: `The CTO runs on ${BRAND.NAME} Free Models, which answer only while the chat is open. Open the CTO to send this.`,
  attachmentFailed: (fileName: string, reason: string) => `${fileName} couldn't be attached. ${reason}`,
  attachmentRefusedFallback: "The CTO's computer refused it.",
  queueFull: "The CTO has too many messages waiting. Wait for its current turn to finish, then send again.",
  tooLong: `The message is longer than ${QUICK_PROMPT_MAX_TEXT_CHARS.toLocaleString("en-US")} characters. Shorten it, then send.`,
  writeFirst: "Write a message first.",
  sendFailed: "The message didn't go out. Try again.",
  unconfirmed: `${BRAND.NAME} couldn't confirm the message was sent. Check the CTO before sending again.`,
  /** No "Send again": the message may still reach the CTO, maybe as a steer, which has no send id. */
  unconfirmedLocked: `${BRAND.NAME} couldn't confirm the message was sent, and it may still reach the CTO. Check the CTO. To send it again, change the message first.`,
  inFlight: "This message is still on its way to the CTO. Check the CTO. To send it again, change the message first.",
  /** A retry of a message that went to a working CTO whose arrival is unknown: that path has no send id. */
  steerUnconfirmed: `The CTO was working when this went out, and ${BRAND.NAME} couldn't confirm it arrived. Check the CTO. To send it anyway, change the message first.`,
  tooManyFiles: `Only ${QUICK_PROMPT_MAX_FILES} files can go with one message.`,
  fileTooLarge: (fileName: string, limitBytes: number) => `${fileName || "That file"} is larger than ${formatAttachmentSize(limitBytes)}.`,
  fileUnreadable: (fileName: string) => `${fileName || "That file"} couldn't be read.`,
  notAFile: (fileName: string) => `${fileName} isn't a file.`,
  filesUnreadable: "Those files couldn't be read.",
  hint: "Enter to send · Shift+Enter for a new line · Esc to close",
  saveFailed: `${BRAND.NAME} couldn't save the key.`,
  recording: "Press the new keys. Esc cancels.",
  keyTakenHint: (label: string) => `Another app has ${label}. Pick another key.`,
  noKeyHint: "No key yet. Pick one, or use the suggested key.",
  suggestedHint: "Suggested for this Mac. Turn the quick prompt on to use it.",
  readyHint: `Works in every app, ${BRAND.NAME} too.`,
  offHint: (label: string) => `The quick prompt is off. Turn it on to use ${label}.`,
  boundDestination: (projectName: string) => `Still goes to ${projectName}, where it was first sent`,
  checkIdle: (label: string) => `Some apps take keys without the system saying so. Press ${label} to be sure it reaches ${BRAND.NAME}.`,
  checkListening: (label: string) => `Press ${label} now.`,
  checkHeard: (label: string) => `It works: ${label} reached ${BRAND.NAME}.`,
  checkSilent: (label: string) => `Nothing arrived. Another app may take ${label} first. Pick another key.`,
  bannerTitle: (label: string) => `${label} is taken by another app`,
  bannerStillOpensWith: (label: string) => `The quick prompt still opens with ${label}. Pick another key in Settings › Keyboard.`,
  bannerCantOpen: "The quick prompt can't open with it. Pick another key in Settings › Keyboard.",
} as const;
