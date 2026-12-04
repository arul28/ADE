/**
 * The quick prompt: a key for the whole computer that opens DAEX's own
 * new-chat box over whatever app is in front
 * (`docs/features/quick-prompt/README.md`).
 *
 * The contract between main (the key, the pop-up window), the pop-up's
 * renderer (the Work new-chat box alone), and the project window a launch is
 * handed to. Pure, so main, the renderers and the tests read the same rules.
 */

import { BRAND } from "./brand";
import { acceleratorShapeRefusal } from "./globalAccelerator";
import type { KeyboardPlatform } from "./keybindingEditor";
import { sanitizeRendererProjectBinding } from "./projectBinding";
import type { AppNavigationTarget, OpenProjectBinding } from "./types";

/**
 * Whether the quick prompt is on before the person chooses. Only in the
 * normal installed app, on either update track (`mayBeOnByDefault`): Alpha and
 * source builds run beside it, and a Mac hands one key to every app that asks.
 */
export const QUICK_PROMPT_ON_BY_DEFAULT: Readonly<Record<KeyboardPlatform, boolean>> = {
  mac: true,
  windows: false,
  linux: false,
};

/**
 * The key Settings offers. Option+Space on a Mac. Windows keeps Alt+Space for
 * the window menu, and Ctrl+Alt is AltGr on many layouts, so Windows is
 * offered Ctrl+Shift+Space as a one-click pick, never registered unasked.
 * None on Linux, which can't have the quick prompt (`quickPromptSupport`).
 */
export const QUICK_PROMPT_SUGGESTED_ACCELERATOR: Readonly<Partial<Record<KeyboardPlatform, string>>> = {
  mac: "Alt+Space",
  windows: "Control+Shift+Space",
};

/** "Check it" listens this long for a press, then stops on its own (main and Settings). */
export const QUICK_PROMPT_CHECK_MS = 15_000;

/**
 * The pop-up window's size in CSS pixels (main multiplies it by the page's
 * zoom, so the box is as big as in the main window). The box sits at its top;
 * the rest is see-through and lets clicks through, and is there so the box's
 * menus open fully inside the window.
 */
export const QUICK_PROMPT_POPUP_SIZE = { width: 720, height: 790 } as const;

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

export function defaultQuickPromptSettings(platform: KeyboardPlatform, mayBeOnByDefault: boolean): QuickPromptSettings {
  const on = mayBeOnByDefault && QUICK_PROMPT_ON_BY_DEFAULT[platform];
  // Off by default, so no key is saved: the suggestion stays a suggestion. On
  // by default, the suggested key still has to pass the shape check.
  const accelerator = on
    ? usableAccelerator(QUICK_PROMPT_SUGGESTED_ACCELERATOR[platform], platform)
    : null;
  return { enabled: on && accelerator != null, accelerator };
}

/**
 * A saved value read back field by field; anything unreadable is the default.
 * A key that fails the shape check (a hand-edited bare "Escape") is dropped:
 * main would otherwise register it, and unregistering it later would release
 * a hotkey another part of DAEX holds.
 */
export function sanitizeQuickPromptSettings(raw: unknown, platform: KeyboardPlatform, mayBeOnByDefault: boolean): QuickPromptSettings {
  const fallback = defaultQuickPromptSettings(platform, mayBeOnByDefault);
  if (!raw || typeof raw !== "object") return fallback;
  const record = raw as { enabled?: unknown; accelerator?: unknown };
  const saved = usableAccelerator(record.accelerator, platform);
  const accelerator = saved ?? (record.accelerator === null ? null : fallback.accelerator);
  const enabled = typeof record.enabled === "boolean" ? record.enabled : fallback.enabled;
  return { enabled: enabled && accelerator != null, accelerator };
}

export type QuickPromptSupport = { supported: true } | { supported: false; reason: string };

/**
 * Whether this computer can have the quick prompt: macOS and Windows only.
 * The pop-up is a see-through window that lets clicks through its empty part,
 * which DAEX has not built or checked on Linux; Wayland also lets no app take
 * a key for the whole desktop or place a window. The hosted web client has no
 * desktop process.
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
      : { supported: false, reason: "The quick prompt isn't on Linux yet." };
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
  /** The key Settings offers here; null where none is offered. */
  suggestedAccelerator: string | null;
  keyState: QuickPromptKeyState;
  /** The key registered with the OS now; after a refused change, the old one. */
  activeAccelerator: string | null;
  /** The key the OS last refused, while it is still the one asked for. */
  refusedAccelerator: string | null;
};

/* ── The pop-up ──────────────────────────────────────────────────────────── */

/**
 * Main's word to the pop-up that it is about to show. Main has bound the
 * pop-up's window session to the project the chat starts in (the project
 * window the person used last, at the press), so the page reads it with
 * `app.getWindowSession()`, as any DAEX window does. The page answers `ready`
 * with the same `seq` once that project's box is on screen and takes typing;
 * main shows the window only then.
 */
export type QuickPromptShow = {
  seq: number;
  /**
   * The project's key as main keys a project window (its binding's key); null
   * when no project window shows a project. Main alone derives it: the page
   * hands it back as it came with an open (`QuickPromptOpenInMain`).
   */
  projectKey: string | null;
  /**
   * The notch this show hangs from, in screen points (macOS, a built-in screen
   * with a notch); null or absent for the centred pop-up. The page then draws
   * the box as the notch's own surface: its first row sits in the band beside
   * the notch, `height` tall, around a gap `width` wide.
   */
  notch?: { width: number; height: number } | null;
};

/** The page's answer to a show: its box is on screen at this zoom (main sizes the window by it). */
/**
 * Where the box (the bar, the composer or a card) sits in the pop-up window, in
 * CSS pixels; main multiplies by the page's zoom. On a Mac with a notch the
 * notch grows to hold exactly this, and the window is placed so the box
 * hangs from it.
 */
export type QuickPromptBox = { x: number; y: number; width: number; height: number };

export type QuickPromptReady = { seq: number; zoomFactor: number; box?: QuickPromptBox | null };

/** A box from the page, or null when it is not one (main trusts no shape from a renderer). */
export function readQuickPromptBox(input: unknown): QuickPromptBox | null {
  if (!input || typeof input !== "object") return null;
  const { x, y, width, height } = input as Record<string, unknown>;
  const values = [x, y, width, height];
  if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  const box = { x: x as number, y: y as number, width: width as number, height: height as number };
  if (box.width <= 0 || box.height <= 0 || box.width > 4000 || box.height > 4000) return null;
  return box;
}

/**
 * Why the pop-up hides. Main logs each hide with its reason.
 * - `escape`: Escape in the box with nothing else open in it.
 * - `sent-timeout`: the "Started" card's few seconds ran out.
 * - `toggle`: the key pressed again while the box is on screen.
 * - `blur`: another app took the keyboard (a click outside the box).
 * - `other-window`: another DAEX window took the keyboard.
 * - `notch-gone`: the notch helper stopped while the box hung from it (the box has no black behind it then).
 * - `open`: something opens in a project window, which comes forward.
 */
export type QuickPromptHideReason = "escape" | "sent-timeout" | "toggle" | "blur" | "other-window" | "open" | "notch-gone";

/** The hides the pop-up's page asks for; main sees the others itself. */
export type QuickPromptPopupHideReason = Extract<QuickPromptHideReason, "escape" | "sent-timeout">;

/** A hide the page asked for, read as sent (it crosses a process); null for anything else. */
export function readQuickPromptPopupHideReason(value: unknown): QuickPromptPopupHideReason | null {
  return value === "escape" || value === "sent-timeout" ? value : null;
}

/**
 * Something the pop-up hands to a project window, which comes forward with it:
 * the chat it started (on the machine of `pin`, the one its launch was sent
 * to; never left out), a route of the app the pop-up can't show (Settings,
 * from the voice setup), or an in-app link clicked in the box (a chip, a
 * menu's "Settings…" row), which the window opens as if clicked there.
 */
export type QuickPromptOpenInMain =
  | { kind: "chat"; sessionId: string; laneId: string; pin: OpenProjectBinding; projectKey: string | null }
  | { kind: "route"; route: string; projectKey: string | null }
  | { kind: "target"; target: AppNavigationTarget; projectKey: string | null }
  | { kind: "deeplink"; url: string; projectKey: string | null };

/**
 * What a project window gets: the open, and the project it belongs to when
 * that window shows another one. The window opens that project first, so a
 * chat started in a project picked in the pop-up opens there.
 */
export type QuickPromptOpenInWindow = QuickPromptOpenInMain & { project: OpenProjectBinding | null };

/** A project picked in the pop-up's project menu: a folder here, a copy on another machine, or the DAEX Cloud tab. */
export type QuickPromptProjectPick =
  | { kind: "local"; rootPath: string }
  | { kind: "remote"; targetId: string; projectId: string }
  | { kind: "cloud"; binding: OpenProjectBinding };

/** The screen the pop-up is on, as a picture for the box; `permission`: the Mac does not let this app record the screen. */
export type QuickPromptScreenshot =
  | { ok: true; png: Uint8Array; filename: string }
  | { ok: false; reason: "permission" | "failed" };

/** The longest route the pop-up may ask a project window to open. */
export const QUICK_PROMPT_MAX_ROUTE_CHARS = 2_000;

/** The largest in-app link (as JSON, or a link's URL) the pop-up may hand over. */
const QUICK_PROMPT_MAX_LINK_CHARS = 16_000;

/** An open request from the pop-up, read field by field (it crosses a process); null when malformed. */
export function readQuickPromptOpenInMain(value: unknown): QuickPromptOpenInMain | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const projectKey = typeof record.projectKey === "string" && record.projectKey ? record.projectKey : null;
  if (record.kind === "route") {
    const route = typeof record.route === "string" ? record.route : "";
    // A route of the app: a path, never a URL or a protocol.
    if (!route.startsWith("/") || route.startsWith("//") || route.length > QUICK_PROMPT_MAX_ROUTE_CHARS) return null;
    return { kind: "route", route, projectKey };
  }
  if (record.kind === "target") {
    // The window's own link handler reads the fields, as it does for a link
    // on an agent's card; here only its size and that it names a kind.
    const target = record.target as { kind?: unknown } | null | undefined;
    if (!target || typeof target !== "object" || typeof target.kind !== "string") return null;
    if (JSON.stringify(target).length > QUICK_PROMPT_MAX_LINK_CHARS) return null;
    return { kind: "target", target: target as AppNavigationTarget, projectKey };
  }
  if (record.kind === "deeplink") {
    const url = typeof record.url === "string" ? record.url.trim() : "";
    if (!url || url.length > QUICK_PROMPT_MAX_LINK_CHARS) return null;
    return { kind: "deeplink", url, projectKey };
  }
  if (record.kind === "chat") {
    const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
    const laneId = typeof record.laneId === "string" ? record.laneId.trim() : "";
    if (!sessionId || !laneId || sessionId.length > 200 || laneId.length > 200) return null;
    // A chat opens on its own machine or not at all: never on whichever
    // machine the window happens to show.
    // The whole local or remote shape, rebuilt field by field as main reads
    // every binding a renderer sends, under the key the launch used.
    const pin = sanitizeRendererProjectBinding(record.pin, () => null);
    if (!pin) return null;
    const rawKey = (record.pin as { key?: unknown }).key;
    const key = typeof rawKey === "string" ? rawKey.trim() : "";
    if (!key) return null;
    return { kind: "chat", sessionId, laneId, pin: { ...pin, key }, projectKey };
  }
  return null;
}

/** Every sentence the quick prompt shows, in the pop-up, Settings and the banner. */
export const QUICK_PROMPT_COPY = {
  noProject: `Pick a project above, or open one in ${BRAND.NAME}.`,
  noProjectTitle: "No project open",
  openDaex: `Open ${BRAND.NAME}`,
  started: "Started",
  startedWhere: (laneName: string, machineName: string | null) =>
    machineName ? `In ${laneName} on ${machineName}` : `In ${laneName}`,
  startedOpen: "Open",
  /** Open on a new cloud lane, until its computer has the project (the chat's machine is not known before). */
  startedOpenAwaitsComputer: `Starting the ${BRAND.CLOUD_NAME} computer…`,
  startedMachineUnknown: `It's in the Work tab. ${BRAND.NAME} can't tell which machine it's on, so it can't open it from here.`,
  newPrompt: "New prompt",
  /** A parallel launch: one chat per model, each in its own new lane. */
  startedParallel: (chats: number) => `Started ${chats} chats in ${chats} lanes`,
  startedInLanes: (laneNames: readonly string[]) => `In ${laneNames.join(", ")}`,
  startedInProject: (laneName: string, projectName: string | null) =>
    projectName ? `In ${laneName} in ${projectName}` : `In ${laneName} in the project it was sent from`,
  projectLabel: "Project",
  projectHint: "New chats start in this project.",
  projectNone: "Pick a project",
  projectsLoading: "Loading your projects…",
  projectsEmpty: "No other projects",
  projectsFailed: "Couldn't load all your projects",
  projectsTitle: "Projects",
  projectOpening: (name: string) => `Opening ${name}…`,
  projectOpenFailed: (name: string) => `Couldn't open ${name}`,
  screenshot: "Add a screenshot",
  screenshotHint: "Takes a picture of this screen, without this box, and attaches it.",
  screenshotFailed: "The screenshot didn't work. Try again.",
  screenshotPermission: `${BRAND.NAME} can't see your screen yet`,
  screenshotPermissionHint: `Turn on ${BRAND.NAME} under Screen & System Audio Recording, then restart ${BRAND.NAME}.`,
  screenshotOpenSettings: "Open System Settings",
  openFailed: `${BRAND.NAME} couldn't open it. Try again, or find it in the Work tab.`,
  starting: "Starting",
  startingIn: "Starting…",
  startFailed: "It didn't start",
  startFailedHint: "Retry it, or put the prompt back in the box.",
  startCancelled: "Cancelled",
  retry: "Retry",
  putBack: "Put back",
  actionFailed: (action: string) => `${action} didn't work.`,
  saveFailed: `${BRAND.NAME} couldn't save the key.`,
  recording: "Press the new keys. Esc cancels.",
  keyTakenHint: (label: string) => `Another app has ${label}. Pick another key.`,
  noKeyHint: "No key yet. Pick one, or use the suggested key.",
  suggestedHint: "Suggested for this Mac. Turn the quick prompt on to use it.",
  readyHint: `Works in every app, ${BRAND.NAME} too.`,
  offHint: (label: string) => `The quick prompt is off. Turn it on to use ${label}.`,
  checkIdle: (label: string) => `Some apps take keys without the system saying so. Press ${label} to be sure it reaches ${BRAND.NAME}.`,
  checkListening: (label: string) => `Press ${label} now.`,
  checkHeard: (label: string) => `It works: ${label} reached ${BRAND.NAME}.`,
  checkSilent: (label: string) => `Nothing arrived. Another app may take ${label} first. Pick another key.`,
  bannerTitle: (label: string) => `${label} is taken by another app`,
  bannerStillOpensWith: (label: string) => `The quick prompt still opens with ${label}. Pick another key in Settings › Keyboard.`,
  bannerCantOpen: "The quick prompt can't open with it. Pick another key in Settings › Keyboard.",
} as const;
