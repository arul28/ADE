import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { LaneTemplate } from "../../../shared/types";
import { createLaneTemplateSecrets } from "./laneTemplateSecrets";
import { createNewLaneSettingsStore, type NewLaneAccountStore } from "./newLaneSettingsStore";

// Cross-machine contract: the account store is shared with older brains,
// which rewrite `lanes.newLaneDefaults` in their own shape.
function memoryStore(): NewLaneAccountStore & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  return {
    rows,
    get: (scope, key) => rows.get(`${scope}|${key}`),
    set: (scope, key, value) => rows.set(`${scope}|${key}`, value),
  };
}

function settings(store: NewLaneAccountStore) {
  return createNewLaneSettingsStore({
    projectRoot: "/repo",
    store,
    accountBacked: false,
    readOriginUrl: () => null,
    legacy: () => ({}),
  });
}

describe("keys in lane templates", () => {
  it("another computer keeps a key an older version shared when this one saves the templates, and a new key stays here", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-template-secrets-"));
    const store = memoryStore();
    const computer = (name: string) => createNewLaneSettingsStore({
      projectRoot: "/repo",
      store,
      readOriginUrl: () => null,
      legacy: () => ({}),
      templateSecrets: createLaneTemplateSecrets(path.join(dir, `${name}.json`)),
    });
    const template = (name: string, envVars: Record<string, string>): LaneTemplate => ({ id: "t1", name, envVars });
    const keys = (lanes: ReturnType<typeof computer>) => lanes.getTemplates()[0]?.envVars;
    const laptop = computer("laptop");
    store.set("all", [...(laptop.setTemplates([]), store.rows.keys())].find((key) => key.includes("lanes.templates"))!.slice("all|".length), [template("Web", { API_TOKEN: "old" })]);

    laptop.setTemplates([{ ...laptop.getTemplates()[0]!, name: "Web app" }]);
    expect(keys(computer("desktop"))).toEqual({ API_TOKEN: "old" });

    laptop.setTemplates([template("Web app", { API_TOKEN: "new" })]);
    expect([keys(laptop), keys(computer("desktop"))]).toEqual([{ API_TOKEN: "new" }, { API_TOKEN: "old" }]);
    expect(JSON.stringify([...store.rows.values()])).not.toContain("new");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

const VARS = { version: { source: "agent" as const, agentInstruction: "The release", needsTools: true } };

describe("new-lane branch variables", () => {
  it("keeps variables and fallback when an older brain rewrites the combined defaults", () => {
    const store = memoryStore();
    const lanes = settings(store);
    lanes.setDefaults(
      { ...lanes.getDefaults(), branchPattern: "feature/{version}_{slug}" },
      { patternPicked: true, branchVars: VARS, branchFallback: { mode: "fallback-pattern", fallbackPattern: "wip/{slug}" } },
    );
    // An older brain saves only `{ start, templateId }` under the combined key.
    for (const key of store.rows.keys()) {
      if (key.includes("lanes.newLaneDefaults")) store.rows.set(key, { start: { from: "default", on: "local" }, templateId: null });
    }
    expect(lanes.getDefaults()).toMatchObject({
      branchPattern: "feature/{version}_{slug}",
      branchVars: VARS,
      branchFallback: { mode: "fallback-pattern", fallbackPattern: "wip/{slug}" },
    });
  });

  it("reads rows saved before variables existed without them, and a save of the start leaves them alone", () => {
    const store = memoryStore();
    const lanes = settings(store);
    const before = lanes.getDefaults();
    expect(before).not.toHaveProperty("branchVars");
    expect(before).not.toHaveProperty("branchFallback");

    lanes.setDefaults(before, { branchVars: VARS });
    // A save that carries no variable options (the start, a template) keeps them.
    lanes.setDefaults({ ...lanes.getDefaults(), branchVars: {}, templateId: "t1" });
    expect(lanes.getDefaults().branchVars).toEqual(VARS);

    lanes.setDefaults(lanes.getDefaults(), { branchVars: null, branchFallback: null });
    expect(lanes.getDefaults()).not.toHaveProperty("branchVars");
    expect(lanes.getDefaults()).not.toHaveProperty("branchFallback");
  });

  it("drops invalid saved entries instead of failing the read", () => {
    const store = memoryStore();
    const lanes = settings(store);
    lanes.setDefaults(lanes.getDefaults(), { branchVars: VARS });
    for (const key of store.rows.keys()) {
      if (key.includes("lanes.newLaneBranchVars")) {
        store.rows.set(key, { ...VARS, Bad: { source: "agent" }, cmd: { source: "shell", command: "rm -rf /" } });
      }
    }
    expect(lanes.getDefaults().branchVars).toEqual(VARS);
  });
});
