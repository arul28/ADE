import { afterEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({ preferredLanguages: ["en-GB"] as string[] }));
vi.mock("electron", () => ({ app: { getPreferredSystemLanguages: () => electron.preferredLanguages } }));
vi.mock("../logging/machineLogger", () => ({ logMachineEvent: vi.fn() }));

import { applyOsSpellCheckerLanguages, resolveSpellCheckerLanguages } from "./spellCheckerLanguages";

// Chromium lists a bare "en" (the en-US dictionary) beside the regional ones.
const AVAILABLE = ["de-DE", "en", "en-AU", "en-GB", "en-US", "fr", "pl", "pt-BR", "pt-PT"];

function fakeSession(current: string[], available: string[] = AVAILABLE) {
  return {
    availableSpellCheckerLanguages: available,
    getSpellCheckerLanguages: vi.fn(() => current),
    setSpellCheckerLanguages: vi.fn(),
  };
}

describe("resolveSpellCheckerLanguages", () => {
  it.each([
    { preferred: ["en-GB"], expected: ["en-GB"] },
    { preferred: ["en-GB", "pt-BR"], expected: ["en-GB", "pt-BR"] },
    { preferred: ["fr-CA"], expected: ["fr"] },
    { preferred: ["de-AT"], expected: ["de-DE"] },
    { preferred: ["de-DE"], expected: ["de-DE"] },
    { preferred: ["pl-PL"], expected: ["pl"] },
    { preferred: ["en_GB.UTF-8"], expected: ["en-GB"] },
    { preferred: ["pt_BR.UTF-8@euro"], expected: ["pt-BR"] },
    // GLib's generated base-language fallback adds no second English dictionary.
    { preferred: ["en_GB", "en"], expected: ["en-GB"] },
    { preferred: ["en", "en-GB"], expected: ["en-GB"] },
    { preferred: ["en-GB", "en-US"], expected: ["en-GB", "en-US"] },
    // Nothing to change or nothing that matches.
    { preferred: ["en-US"], expected: null },
    { preferred: ["tlh"], expected: null },
    { preferred: [], expected: null },
  ])("$preferred -> $expected", ({ preferred, expected }) => {
    expect(resolveSpellCheckerLanguages(preferred, AVAILABLE)).toEqual(expected);
  });

  it("returns null when no dictionaries are available", () => {
    expect(resolveSpellCheckerLanguages(["en-GB"], [])).toBeNull();
  });
});

describe("applyOsSpellCheckerLanguages", () => {
  const originalPlatform = process.platform;

  function runOn(platform: NodeJS.Platform, preferredLanguages: string[], session: ReturnType<typeof fakeSession>) {
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    electron.preferredLanguages = preferredLanguages;
    applyOsSpellCheckerLanguages(session);
  }

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    electron.preferredLanguages = ["en-GB"];
  });

  it.each(["win32", "linux"] as const)("replaces the en-US default with the OS languages on %s", (platform) => {
    const session = fakeSession(["en-US"]);
    runOn(platform, ["en-GB", "fr-CA"], session);
    expect(session.setSpellCheckerLanguages).toHaveBeenCalledWith(["en-GB", "fr"]);
  });

  it.each([
    { name: "macOS", current: ["en-US"], platform: "darwin" as const },
    { name: "a user-chosen language", current: ["en-AU"], platform: "win32" as const },
    { name: "a user-chosen list", current: ["en-US", "fr"], platform: "linux" as const },
  ])("leaves the session alone for $name", ({ current, platform }) => {
    const session = fakeSession(current);
    runOn(platform, ["en-GB"], session);
    expect(session.setSpellCheckerLanguages).not.toHaveBeenCalled();
  });

  it("keeps the default when no dictionary matches or none are available", () => {
    const unmatched = fakeSession(["en-US"]);
    runOn("linux", ["tlh"], unmatched);
    const empty = fakeSession(["en-US"], []);
    runOn("win32", ["en-GB"], empty);
    expect(unmatched.setSpellCheckerLanguages).not.toHaveBeenCalled();
    expect(empty.setSpellCheckerLanguages).not.toHaveBeenCalled();
  });

  it("never throws when the session refuses", () => {
    const session = fakeSession(["en-US"]);
    session.setSpellCheckerLanguages.mockImplementation(() => {
      throw new Error("dictionary download failed");
    });
    expect(() => runOn("win32", ["de-DE"], session)).not.toThrow();
  });
});
