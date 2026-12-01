/**
 * A key for the whole computer, as Electron registers it (`globalShortcut`),
 * recorded from a key press in Settings.
 *
 * The in-app recorder (`keybindingEditor.captureBinding`) saves what a key
 * TYPES, refuses Space, and writes `Mod`. A global key is different: the OS
 * matches the physical key, Space is the usual choice (Option+Space types a
 * no-break space on a Mac, so `event.key` cannot be used), and Electron wants
 * its own names. So this reads `event.code` and writes an accelerator.
 *
 * A global key also fires while DAEX itself is in front, before its own
 * shortcuts see the press, so it must not be any chord DAEX already uses.
 */

import type { KeybindingDefinition } from "./types";
import {
  chordId,
  quickSlotChordConflict,
  reservedChord,
  resolveBindingChords,
  type KeyboardPlatform,
  type ResolvedChord,
} from "./keybindingEditor";
import { quickSlotLeaderLabel, type QuickSlotsPreferences } from "./quickSlots";
import { BRAND } from "./brand";

export type GlobalAcceleratorKeyEvent = {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  getModifierState?: (key: string) => boolean;
};

export type GlobalAcceleratorCapture =
  | { kind: "ignore" }
  | { kind: "modifiers" }
  | { kind: "refuse"; reason: string }
  | { kind: "accelerator"; accelerator: string };

const MODIFIER_KEYS = new Set(["Control", "Meta", "Alt", "Shift", "OS", "AltGraph", "CapsLock", "Fn"]);

/** `event.code` → Electron's key name, for every key a global shortcut may use. */
const CODE_TO_KEY: Readonly<Record<string, string>> = {
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Escape: "Escape",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

/** Electron's key name → the key a keybinding names (`resolveBindingChords` lowercases it). */
const KEY_TO_BINDING_KEY: Readonly<Record<string, string>> = {
  Up: "arrowup",
  Down: "arrowdown",
  Left: "arrowleft",
  Right: "arrowright",
  Esc: "escape",
  Return: "enter",
  Plus: "+",
};

function keyFromCode(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1]!;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return CODE_TO_KEY[code] ?? null;
}

function needsModifierReason(platform: KeyboardPlatform): string {
  return platform === "mac"
    ? "A key for the whole computer needs ⌘, ⌃ or ⌥."
    : "A key for the whole computer needs Ctrl or Alt.";
}

/** Turn one keydown into an Electron accelerator, or say why it cannot be one. */
export function captureGlobalAccelerator(event: GlobalAcceleratorKeyEvent, platform: KeyboardPlatform): GlobalAcceleratorCapture {
  if (event.isComposing || event.keyCode === 229 || event.repeat) return { kind: "ignore" };
  if (MODIFIER_KEYS.has(event.key)) return { kind: "modifiers" };
  if (platform !== "mac" && event.getModifierState?.("AltGraph")) {
    return { kind: "refuse", reason: "AltGr types characters on this keyboard layout. Pick a chord without it." };
  }
  if (platform !== "mac" && event.metaKey) {
    return {
      kind: "refuse",
      reason: platform === "windows"
        ? "The Windows key belongs to Windows. Use Ctrl, Alt or Shift."
        : "The Super key belongs to the desktop. Use Ctrl, Alt or Shift.",
    };
  }
  const key = keyFromCode(event.code ?? "");
  if (!key) return { kind: "refuse", reason: "That key can't be used for the quick prompt. Pick a letter, digit, Space or a named key." };
  if (!event.ctrlKey && !event.altKey && !(platform === "mac" && event.metaKey)) {
    return { kind: "refuse", reason: needsModifierReason(platform) };
  }
  const parts: string[] = [];
  if (platform === "mac" && event.metaKey) parts.push("Command");
  if (event.ctrlKey) parts.push("Control");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  parts.push(key);
  return { kind: "accelerator", accelerator: parts.join("+") };
}

/** An accelerator as the chord the keybinding rules compare, or null when it is not one. */
export function acceleratorChord(accelerator: string, platform: KeyboardPlatform): ResolvedChord | null {
  const chord: ResolvedChord = { key: "", ctrl: false, meta: false, alt: false, shift: false };
  for (const raw of accelerator.split("+")) {
    const part = raw.trim();
    if (!part) continue;
    const token = part.toLowerCase();
    if (token === "commandorcontrol" || token === "cmdorctrl") {
      if (platform === "mac") chord.meta = true;
      else chord.ctrl = true;
    } else if (token === "command" || token === "cmd" || token === "super" || token === "meta") chord.meta = true;
    else if (token === "control" || token === "ctrl") chord.ctrl = true;
    else if (token === "alt" || token === "option" || token === "altgr") chord.alt = true;
    else if (token === "shift") chord.shift = true;
    else if (chord.key) return null;
    else chord.key = KEY_TO_BINDING_KEY[part] ?? token;
  }
  return chord.key ? chord : null;
}

/** An accelerator as keycaps, in the order the OS prints modifiers. */
export function acceleratorKeyCaps(accelerator: string, platform: KeyboardPlatform): string[] {
  const chord = acceleratorChord(accelerator, platform);
  if (!chord) return [];
  const key = accelerator.split("+").map((part) => part.trim()).filter(Boolean).at(-1) ?? "";
  const keyLabel = key.length === 1 ? key.toUpperCase() : key;
  if (platform === "mac") {
    return [chord.ctrl && "⌃", chord.alt && "⌥", chord.shift && "⇧", chord.meta && "⌘", keyLabel]
      .filter((part): part is string => Boolean(part));
  }
  return [chord.ctrl && "Ctrl", chord.alt && "Alt", chord.shift && "Shift", keyLabel]
    .filter((part): part is string => Boolean(part));
}

/** One line for an accelerator ("⌥ Space", "Ctrl+Shift+Space"). */
export function acceleratorLabel(accelerator: string, platform: KeyboardPlatform): string {
  const caps = acceleratorKeyCaps(accelerator, platform);
  return platform === "mac" ? caps.join(" ") : caps.join("+");
}

/** Chords the OS keeps that the in-app reserved list does not name (it is about keys inside DAEX). */
const EXTRA_SYSTEM_CHORDS: Readonly<Record<KeyboardPlatform, ReadonlyArray<{ chord: string; what: string }>>> = {
  mac: [
    { chord: "Command+Alt+Space", what: "a Finder search window" },
  ],
  windows: [
    { chord: "Control+Space", what: "switching the input method" },
  ],
  linux: [
    { chord: "Control+Space", what: "switching the input method" },
  ],
};

/**
 * Why a recorded key cannot be the quick prompt's, or null. Checks the OS's
 * own chords, AltGr, every DAEX shortcut (all of them: a global key reaches
 * DAEX's windows too), and the Quick slots leader.
 */
export function globalAcceleratorRefusal(input: {
  accelerator: string;
  platform: KeyboardPlatform;
  definitions: readonly KeybindingDefinition[];
  effectiveBinding: (definition: KeybindingDefinition) => string;
  leader: QuickSlotsPreferences["leader"];
}): string | null {
  const { platform } = input;
  const chord = acceleratorChord(input.accelerator, platform);
  if (!chord) return "That key can't be used for the quick prompt.";
  if (!chord.ctrl && !chord.alt && !(platform === "mac" && chord.meta)) return needsModifierReason(platform);
  // Ctrl+Alt is AltGr on many layouts: AltGr+Space and AltGr+a letter type a character.
  if (platform === "windows" && chord.ctrl && chord.alt && !chord.meta && (chord.key.length === 1 || chord.key === "space")) {
    return "Ctrl+Alt is AltGr on many keyboard layouts, so this would take a character from every app.";
  }
  const system = platform === "mac" ? "macOS" : platform === "windows" ? "Windows" : "Your desktop";
  const id = chordId(chord);
  for (const row of EXTRA_SYSTEM_CHORDS[platform]) {
    const reserved = acceleratorChord(row.chord, platform);
    if (reserved && chordId(reserved) === id) return `${system} uses this for ${row.what}.`;
  }
  const reserved = reservedChord(chord, platform);
  if (reserved) return reserved.reason;
  const slot = quickSlotChordConflict(chord, input.leader, platform);
  if (slot != null) {
    return `Quick slot ${slot} uses ${quickSlotLeaderLabel(input.leader, platform === "mac")} ${slot}. Pick another key.`;
  }
  for (const definition of input.definitions) {
    const chords = resolveBindingChords(input.effectiveBinding(definition), platform);
    if (chords.some((candidate) => chordId(candidate) === id)) {
      return `${BRAND.NAME}'s “${definition.description}” uses this key, and a key for the whole computer would take it from ${BRAND.NAME} too.`;
    }
  }
  return null;
}
