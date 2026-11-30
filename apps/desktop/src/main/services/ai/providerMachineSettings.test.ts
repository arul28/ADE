import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateProviderMachineSettings, writePiSettingsCacheWarming } from "./providerMachineSettings";

// Pi's settings.json is the person's own file: a write from DAEX may change
// `cacheWarming` and nothing else, and must leave a file it cannot parse alone.
describe("writePiSettingsCacheWarming", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "daex-pi-settings-"));
    file = path.join(dir, "settings.json");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["adds the key", { defaultModel: "sonnet", packages: ["a", "b"], nested: { x: 1 } }],
    ["replaces the key", { defaultModel: "sonnet", cacheWarming: "streaming", nested: { x: 1 } }],
  ])("%s and keeps every other key as it was", (_label, before) => {
    fs.writeFileSync(file, JSON.stringify(before, null, 2));

    expect(writePiSettingsCacheWarming(file, "idle")).toEqual({ ok: true });

    const after = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const { cacheWarming, ...rest } = after;
    const { cacheWarming: _old, ...expectedRest } = before as Record<string, unknown>;
    expect(cacheWarming).toBe("idle");
    expect(rest).toEqual(expectedRest);
    // Key order is the person's too.
    expect(Object.keys(rest)).toEqual(Object.keys(expectedRest));
  });

  it.each([
    ["broken JSON", "{ \"defaultModel\": \"sonnet\", // a comment\n"],
    ["a JSON array", "[1, 2, 3]\n"],
  ])("leaves %s untouched and says why", (_label, text) => {
    fs.writeFileSync(file, text);

    const result = writePiSettingsCacheWarming(file, "idle");

    expect(result.ok).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe(text);
    expect(fs.readdirSync(dir)).toEqual(["settings.json"]);
  });

  it("through the page's save: the DAEX choice saves even when Pi's file is left alone", () => {
    const adeHome = path.join(dir, "ade-home");
    const piDir = path.join(dir, "pi-agent");
    fs.mkdirSync(piDir, { recursive: true });
    const piFile = path.join(piDir, "settings.json");
    fs.writeFileSync(piFile, "not json");
    const env = { ADE_HOME: adeHome, PI_CODING_AGENT_DIR: piDir } as NodeJS.ProcessEnv;

    const result = updateProviderMachineSettings({ patch: { piCacheWarmBetweenMessages: true }, writePiSettingsFile: true }, env);

    expect(result.settings.piCacheWarmBetweenMessages).toBe(true);
    expect(result.piSettingsFileError).toMatch(/not valid JSON/);
    expect(fs.readFileSync(piFile, "utf8")).toBe("not json");
  });
});
