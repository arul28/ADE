import type { KeybindingDefinition, KeybindingsSnapshot } from "../../shared/types";
import { clientKeybindingDefault, KEYBINDING_UNASSIGNED } from "../../shared/keybindings";
import type { KeyboardPlatform } from "../../shared/keybindingEditor";
import { acceleratorChord } from "../../shared/globalAccelerator";
import { isMacPlatform, modifierKeyLabel } from "./platform";
import { isWebClientMode } from "./webClientMode";

type ParsedCombo = {
  key: string;
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
};

function normalizeKey(key: string): string {
  // Some keydowns carry no key at all (autofill, an IME, synthetic events).
  if (typeof key !== "string") return "";
  const k = key.trim();
  if (!k) return "";
  if (k.length === 1) return k.toLowerCase();
  return k.toLowerCase();
}

function normalizeToken(token: string): string {
  return token.trim().toLowerCase();
}

function parseOneCombo(raw: string): ParsedCombo | null {
  const parts = raw
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const combo: ParsedCombo = { key: "", mod: false, ctrl: false, meta: false, alt: false, shift: false };

  for (const part of parts) {
    const t = normalizeToken(part);
    if (t === "mod") {
      combo.mod = true;
      continue;
    }
    if (t === "ctrl" || t === "control") {
      combo.ctrl = true;
      continue;
    }
    if (t === "meta" || t === "cmd" || t === "command") {
      combo.meta = true;
      continue;
    }
    if (t === "alt" || t === "option") {
      combo.alt = true;
      continue;
    }
    if (t === "shift") {
      combo.shift = true;
      continue;
    }

    // Treat any unknown token as the key. If multiple unknown tokens exist,
    // prefer the last (e.g., "Mod+Shift+K").
    combo.key = normalizeKey(part);
  }

  if (!combo.key) return null;
  return combo;
}

function parseBinding(binding: string): ParsedCombo[] {
  return binding
    .split(",")
    .map((alt) => alt.trim())
    .filter(Boolean)
    .map(parseOneCombo)
    .filter((x): x is ParsedCombo => x != null);
}

/** A typed key made only of letters (and combining marks) of a script other than Latin. */
function isNonLatinLetterKey(key: string): boolean {
  return /^[\p{L}\p{M}]+$/u.test(key) && !/\p{Script=Latin}/u.test(key);
}

export type LayoutKeyEvent = Pick<KeyboardEvent, "key"> & {
  code?: string;
  altKey?: boolean;
  getModifierState?: (key: "AltGraph") => boolean;
};

/**
 * The keys a keydown can match. On a Russian, Hebrew or Greek layout the K key
 * types `л`, `ל` or `κ`, so a letter shortcut also accepts the physical key
 * (`code` `KeyK`). A Latin layout matches only what it types, so Dvorak and
 * AZERTY keep their own letters, and AltGr typing a character is text.
 *
 * On macOS, Option changes what a key types (⌥K types `˚`, ⌥1 types `¡`), so
 * with Option held a letter or digit shortcut is read by its physical key.
 * Settings › Keyboard records Option chords the same way
 * (`captureBinding` in `shared/keybindingEditor.ts`).
 */
export function eventKeyCandidates(event: LayoutKeyEvent): string[] {
  const key = normalizeKey(event.key);
  if (!key) return [];
  const code = event.code ?? "";
  if (event.altKey && isMacPlatform()) {
    const optionPhysical = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
    const physicalKey = (optionPhysical?.[1] ?? optionPhysical?.[2])?.toLowerCase();
    if (physicalKey && physicalKey !== key) return [key, physicalKey];
  }
  const physical = /^Key([A-Z])$/.exec(code)?.[1]?.toLowerCase();
  if (!physical || physical === key || !isNonLatinLetterKey(key)) return [key];
  if (event.getModifierState?.("AltGraph")) return [key];
  return [key, physical];
}

function comboMatchesEvent(combo: ParsedCombo, event: KeyboardEvent): boolean {
  if (!eventKeyCandidates(event).includes(combo.key)) return false;

  const isMac = isMacPlatform();
  const requiredCtrl = combo.ctrl || (combo.mod && !isMac);
  const requiredMeta = combo.meta || (combo.mod && isMac);

  if (event.ctrlKey !== requiredCtrl) return false;
  if (event.metaKey !== requiredMeta) return false;
  if (event.altKey !== combo.alt) return false;
  if (event.shiftKey !== combo.shift) return false;

  return true;
}

export function eventMatchesBinding(event: KeyboardEvent, binding: string): boolean {
  const combos = parseBinding(binding);
  for (const combo of combos) {
    if (comboMatchesEvent(combo, event)) return true;
  }
  return false;
}

/**
 * The binding an action answers to. An override of `KEYBINDING_UNASSIGNED`
 * returns "", which matches no event and draws no chip.
 */
export function getEffectiveBinding(
  snapshot: KeybindingsSnapshot | null,
  actionId: string,
  desktopFallback: string
): string {
  // In the hosted web client a browser-reserved desktop default (⌘T, Ctrl+Tab)
  // never reaches the page, and off macOS a few defaults change (terminal
  // switching), so this client's default replaces the table's — including over
  // a snapshot that still carries the desktop table. An override still wins.
  const clientDefault = clientKeybindingDefault(actionId, { web: isWebClientMode(), mac: isMacPlatform() });
  const fallback = clientDefault ?? desktopFallback;
  if (!snapshot) return fallback;
  const def = snapshot.definitions.find((d) => d.id === actionId) as KeybindingDefinition | undefined;
  const defaultBinding = clientDefault ?? def?.defaultBinding;
  const override = snapshot.overrides.find((o) => o.id === actionId);
  if (override?.binding.trim().toLowerCase() === KEYBINDING_UNASSIGNED) return "";
  const candidate = (override?.binding ?? defaultBinding ?? fallback).trim();
  if (parseBinding(candidate).length > 0) return candidate;
  // Invalid/empty binding: fall back to default.
  const defBinding = (defaultBinding ?? fallback).trim() || fallback;
  return parseBinding(defBinding).length > 0 ? defBinding : fallback;
}

/** A resolved combo, platform modifiers already applied (`Mod` → ⌘ or Ctrl). */
export type ParsedBindingCombo = {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
};

/**
 * The first alternative of a binding ("Mod+K", "Mod+K,Ctrl+P"), resolved for
 * this platform the way `eventMatchesBinding` resolves it when matching.
 *
 * Display chips and code that has to *re-play* a binding (a surface with no
 * programmatic entry point, such as the command palette) both read this, so
 * what the chip shows and what the re-play sends cannot drift.
 */
export function parsePrimaryCombo(binding: string): ParsedBindingCombo | null {
  const first = binding.split(",")[0]?.trim();
  if (!first) return null;
  const mac = isMacPlatform();
  const combo: ParsedBindingCombo = { key: "", ctrl: false, meta: false, alt: false, shift: false };
  for (const raw of first.split("+")) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === "mod") {
      if (mac) combo.meta = true;
      else combo.ctrl = true;
      continue;
    }
    if (token === "ctrl" || token === "control") { combo.ctrl = true; continue; }
    if (token === "meta" || token === "cmd" || token === "command") { combo.meta = true; continue; }
    if (token === "alt" || token === "option") { combo.alt = true; continue; }
    if (token === "shift") { combo.shift = true; continue; }
    combo.key = raw.trim();
  }
  return combo.key ? combo : null;
}

/** The real glyphs the OS prints for named keys in its own menus. */
const MAC_KEY_GLYPHS: Record<string, string> = {
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  escape: "⎋",
  esc: "⎋",
  tab: "⇥",
  enter: "↵",
  return: "↵",
  backspace: "⌫",
  delete: "⌦",
};
const WINDOWS_KEY_GLYPHS: Record<string, string> = {
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  escape: "Esc",
  esc: "Esc",
  tab: "Tab",
  enter: "Enter",
  return: "Enter",
  backspace: "Backspace",
  delete: "Del",
  pageup: "PgUp",
  pagedown: "PgDn",
};

function keyLabel(key: string, mac: boolean): string {
  const table = mac ? MAC_KEY_GLYPHS : WINDOWS_KEY_GLYPHS;
  const glyph = table[key.toLowerCase()];
  if (glyph) return glyph;
  return key.length === 1 ? key.toUpperCase() : key;
}

/**
 * `⌘K` on macOS, `Ctrl+K` elsewhere — display only. Named keys render as the
 * OS glyphs (`⌘↑`, `⌃⇥`, `⎋`), so a chip reads the way the system's own menus
 * read rather than as a spelled-out token.
 */
export function bindingChipLabel(binding: string): string | null {
  const keys = bindingKeyCaps(binding);
  if (!keys) return null;
  return isMacPlatform() ? keys.join("") : keys.join("+");
}

/** The keys of a binding's first chord, one label per key ("⌘", "K"), in the OS's order. */
export function bindingKeyCaps(binding: string): string[] | null {
  const combo = parsePrimaryCombo(binding);
  if (!combo) return null;
  return chordKeyCaps(combo, isMacPlatform());
}

/** A resolved chord's keys, one label per key, in the OS's order: the Shortcuts card's glyphs. */
function chordKeyCaps(combo: ParsedBindingCombo, mac: boolean): string[] {
  const parts: string[] = [];
  if (combo.ctrl) parts.push(mac ? "⌃" : modifierKeyLabel);
  if (combo.alt) parts.push(mac ? "⌥" : "Alt");
  if (combo.shift) parts.push(mac ? "⇧" : "Shift");
  // Off macOS there is no Meta key on the keyboard. A binding that spells the
  // modifier out ("Cmd+K", "Meta+K") resolves to the same key "Mod" does, so
  // it has to print as that key. Skipped when Ctrl already claimed the slot so
  // "Ctrl+Cmd+K" is not printed twice.
  if (combo.meta && !(!mac && combo.ctrl)) {
    parts.push(mac ? "⌘" : modifierKeyLabel);
  }
  parts.push(keyLabel(combo.key, mac));
  return parts;
}

/**
 * A key for the whole computer (an Electron accelerator, "Alt+Space") as
 * keycaps, with the same glyphs as the Shortcuts card. Arrows, Escape and
 * Enter come back from `acceleratorChord` in the binding's names, so they get
 * the card's glyphs; any other key keeps the accelerator's own spelling.
 */
export function acceleratorKeyCaps(accelerator: string, platform: KeyboardPlatform): string[] {
  const chord = acceleratorChord(accelerator, platform);
  if (!chord) return [];
  const written = accelerator.split("+").map((part) => part.trim()).filter(Boolean).at(-1) ?? chord.key;
  const key = chord.key === written.toLowerCase() ? written : chord.key;
  return chordKeyCaps({ ...chord, key }, platform === "mac");
}

/** One line for an accelerator ("⌥ Space", "Ctrl+Shift+Space"). */
export function acceleratorLabel(accelerator: string, platform: KeyboardPlatform): string {
  const caps = acceleratorKeyCaps(accelerator, platform);
  return platform === "mac" ? caps.join(" ") : caps.join("+");
}

/**
 * Play a binding as a real keydown, for the surfaces that own no programmatic
 * entry point of their own (the command palette's `open` lives in `AppShell`
 * state and listens on the window). The user's own binding goes in, so a
 * rebound action still works from a button that points at it.
 */
export function fireBinding(binding: string): boolean {
  const combo = parsePrimaryCombo(binding);
  if (!combo || typeof window === "undefined") return false;
  window.dispatchEvent(new KeyboardEvent("keydown", {
    key: combo.key,
    ctrlKey: combo.ctrl,
    metaKey: combo.meta,
    altKey: combo.alt,
    shiftKey: combo.shift,
    bubbles: true,
    cancelable: true,
  }));
  return true;
}
