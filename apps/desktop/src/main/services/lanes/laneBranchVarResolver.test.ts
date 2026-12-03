import { describe, expect, it } from "vitest";
import { parseBranchVarsOutput, toolBranchVarsFor } from "./laneBranchVarResolver";
import type { LaneBranchVarConfig } from "../../../shared/types";

// A model's answer is untrusted text: only the asked names, sanitized, and
// held to the allowed values reach a branch name.
describe("parseBranchVarsOutput", () => {
  const vars: Record<string, LaneBranchVarConfig> = {
    version: { source: "agent", allowedValues: ["v1.6.0", "v1.7.0"] },
    owner: { source: "agent" },
  };

  it.each([
    ["a values object", { values: { version: "v1.6.0", owner: "Sarah Jenkins" }, notes: "From Notion" }, { version: "v1.6.0", owner: "sarah-jenkins" }, "From Notion"],
    ["the identity call's branchVars", { laneTitle: "X", branchVars: { version: "v1.7.0", owner: "" } }, { version: "v1.7.0" }, null],
    ["JSON text", '```json\n{"values":{"owner":"bob"},"notes":""}\n```', { owner: "bob" }, null],
    ["a value outside the allowed list", { values: { version: "v9.9.9", owner: "x" } }, { owner: "x" }, null],
    ["names nobody asked for and unsafe text", { values: { evil: "x", owner: "../../etc..lock" } }, { owner: "etc-lock" }, null],
    ["garbage", "not json", {}, null],
  ])("%s", (_label, raw, values, notes) => {
    expect(parseBranchVarsOutput(raw, ["version", "owner"], vars)).toEqual({ values, notes });
  });
});

describe("toolBranchVarsFor", () => {
  it("lists only agent variables in the pattern that need tools and have no typed value", () => {
    const vars: Record<string, LaneBranchVarConfig> = {
      release: { source: "agent", needsTools: true },
      ticket: { source: "agent", needsTools: true },
      area: { source: "agent" },
      unused: { source: "agent", needsTools: true },
    };
    expect(toolBranchVarsFor({ pattern: "{release}/{ticket}_{area}_{slug}", vars, explicitValues: { ticket: "ENG-1" } })).toEqual(["release"]);
  });
});
