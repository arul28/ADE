import { describe, expect, it } from "vitest";
import { sanitizeQuickPromptSettings, type QuickPromptSettings } from "../../../shared/quickPrompt";
import type { KeyboardPlatform } from "../../../shared/keybindingEditor";
import { createQuickPromptHotkey } from "./quickPromptHotkey";

/** The OS's side: what DAEX holds, and keys another app already has. */
function fakeOs(takenByOthers: readonly string[] = []) {
  const held = new Map<string, () => void>();
  const calls: string[] = [];
  const taken = new Set(takenByOthers);
  return {
    held,
    calls,
    register: (accelerator: string, handler: () => void): boolean => {
      calls.push(`register ${accelerator}`);
      if (accelerator === "Bogus+Key") throw new TypeError("Accelerator conversion failed");
      if (taken.has(accelerator) || held.has(accelerator)) return false;
      held.set(accelerator, handler);
      return true;
    },
    unregister: (accelerator: string): void => {
      calls.push(`unregister ${accelerator}`);
      held.delete(accelerator);
    },
  };
}

type Step = {
  apply: { enabled: boolean; accelerator: string | null } | "dispose";
  held: string[];
  registered: string | null;
  refused: string | null;
};

describe("createQuickPromptHotkey", () => {
  // One person's afternoon with the setting, against an OS where another app
  // owns Alt+Space. What the OS holds is the contract: a refused change keeps
  // the key that worked, off and quit hold nothing.
  it.each<[string, Step[]]>([
    ["off holds nothing, on holds the key, off gives it back", [
      { apply: { enabled: false, accelerator: "Control+Shift+Space" }, held: [], registered: null, refused: null },
      { apply: { enabled: true, accelerator: "Control+Shift+Space" }, held: ["Control+Shift+Space"], registered: "Control+Shift+Space", refused: null },
      { apply: { enabled: true, accelerator: "Control+Shift+Space" }, held: ["Control+Shift+Space"], registered: "Control+Shift+Space", refused: null },
      { apply: { enabled: false, accelerator: "Control+Shift+Space" }, held: [], registered: null, refused: null },
    ]],
    ["a refused first key holds nothing and says so", [
      { apply: { enabled: true, accelerator: "Alt+Space" }, held: [], registered: null, refused: "Alt+Space" },
      { apply: { enabled: false, accelerator: "Alt+Space" }, held: [], registered: null, refused: null },
    ]],
    ["a change to a free key moves, a change to a taken key keeps the old one", [
      { apply: { enabled: true, accelerator: "Control+Shift+Space" }, held: ["Control+Shift+Space"], registered: "Control+Shift+Space", refused: null },
      { apply: { enabled: true, accelerator: "Alt+K" }, held: ["Alt+K"], registered: "Alt+K", refused: null },
      { apply: { enabled: true, accelerator: "Alt+Space" }, held: ["Alt+K"], registered: "Alt+K", refused: "Alt+Space" },
      { apply: { enabled: true, accelerator: "Bogus+Key" }, held: ["Alt+K"], registered: "Alt+K", refused: "Bogus+Key" },
      { apply: { enabled: true, accelerator: "Alt+K" }, held: ["Alt+K"], registered: "Alt+K", refused: null },
    ]],
    ["quit gives the key back", [
      { apply: { enabled: true, accelerator: "Alt+K" }, held: ["Alt+K"], registered: "Alt+K", refused: null },
      { apply: "dispose", held: [], registered: null, refused: null },
      { apply: "dispose", held: [], registered: null, refused: null },
    ]],
  ])("%s", (_name, steps) => {
    const os = fakeOs(["Alt+Space"]);
    const hotkey = createQuickPromptHotkey({ register: os.register, unregister: os.unregister, onPress: () => {} });
    for (const step of steps) {
      if (step.apply === "dispose") hotkey.dispose();
      else hotkey.apply(step.apply);
      expect([...os.held.keys()]).toEqual(step.held);
      expect(hotkey.state()).toEqual({ registered: step.registered, refused: step.refused });
    }
  });

  it("asks for the new key before it lets the old one go, and a press of the held key reaches onPress", () => {
    const os = fakeOs();
    let presses = 0;
    const hotkey = createQuickPromptHotkey({ register: os.register, unregister: os.unregister, onPress: () => { presses += 1; } });
    hotkey.apply({ enabled: true, accelerator: "Alt+K" });
    hotkey.apply({ enabled: true, accelerator: "Alt+J" });
    expect(os.calls).toEqual(["register Alt+K", "register Alt+J", "unregister Alt+K"]);
    os.held.get("Alt+J")!();
    expect(presses).toBe(1);
  });
});

describe("sanitizeQuickPromptSettings", () => {
  // What main registers at launch comes from the state file, which a person
  // can edit by hand. A key of the wrong shape never reaches the OS: a bare
  // Escape would take the Mac desktop takeover's panic key, and unregistering
  // it later would release that hotkey.
  it.each<[string, KeyboardPlatform, unknown, QuickPromptSettings]>([
    ["a usable key stays", "mac", { enabled: true, accelerator: "Alt+Space" }, { enabled: true, accelerator: "Alt+Space" }],
    ["a bare Escape is dropped", "mac", { enabled: true, accelerator: "Escape" }, { enabled: false, accelerator: null }],
    ["a bare letter is dropped", "windows", { enabled: true, accelerator: "K" }, { enabled: false, accelerator: null }],
    ["an AltGr chord is dropped", "linux", { enabled: true, accelerator: "AltGr+Space" }, { enabled: false, accelerator: null }],
    ["a chord every app uses is dropped", "windows", { enabled: true, accelerator: "Control+S" }, { enabled: false, accelerator: null }],
    ["Option with a letter types a character on a Mac", "mac", { enabled: true, accelerator: "Alt+Shift+K" }, { enabled: false, accelerator: null }],
    ["Option with a digit types a character on a Mac", "mac", { enabled: true, accelerator: "Alt+7" }, { enabled: false, accelerator: null }],
    ["an unreadable value is the default", "windows", "nonsense", { enabled: false, accelerator: null }],
  ])("%s", (_name, platform, raw, expected) => {
    expect(sanitizeQuickPromptSettings(raw, platform, false)).toEqual(expected);
  });
});
