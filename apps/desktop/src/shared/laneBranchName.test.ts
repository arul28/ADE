import { describe, expect, it } from "vitest";
import {
  extractCustomBranchVars,
  laneBranchPatternProblem,
  laneBranchVarsProblem,
  normalizeLaneBranchPattern,
  renderBranchPattern,
  renderLaneBranchPrefix,
  resolveDeterministicBranchVars,
  sanitizeBranchVarValue,
  temporaryLaneBranchPrefix,
} from "./laneBranchName";
import type { LaneBranchVarConfig } from "./types/lanes";

describe("branch pattern grammar", () => {
  it.each([
    ["daex/{slug}", null],
    ["ade/{slug}", null],
    ["{user}/{slug}", null],
    ["{slug}", null],
    ["team/fix-{slug}", null],
    ["feature/{version}_{issue}_{slug}", null],
    ["{slug}-wip", null],
    ["feature/{version}", "Put {slug}, the lane name, in the pattern."],
    ["{slug}/{slug}", "Use {slug} only once in the pattern."],
    ["feature/{Version}_{slug}", expect.stringContaining("Write each variable")],
    ["feature/{version_{slug}", expect.stringContaining("Write each variable")],
    ["feature/}{slug}", expect.stringContaining("Write each variable")],
    ["bad name/{slug}", expect.stringContaining("unsupported characters (a space)")],
    // Fixed text reaches the `daex lanes rename-branch '<branch>'` line an agent runs: no shell syntax.
    ["a$(id)/{slug}", expect.stringContaining('unsupported characters ("$", "(", ")")')],
    ["x`id`/{slug}", expect.stringContaining("unsupported characters")],
    ["it's/{slug}", expect.stringContaining("unsupported characters")],
    ["a;b|c/{slug}", expect.stringContaining("unsupported characters")],
    ["rel@v+1#_x/{slug}", null],
    ["feature/..{slug}", "The pattern has characters a branch name can't contain."],
    [`${"a".repeat(121)}{slug}`, expect.stringContaining("Keep the pattern under")],
  ])("%s → %s", (pattern, problem) => {
    expect(laneBranchPatternProblem(pattern)).toEqual(problem);
  });

  it("lists custom variables once, in order, never slug or user", () => {
    expect(extractCustomBranchVars("{team}/{version}_{issue}_{user}_{version}_{slug}")).toEqual(["team", "version", "issue"]);
  });

  it("falls back to the default for anything unusable", () => {
    expect(normalizeLaneBranchPattern("feature/{version}")).toBe("daex/{slug}");
    expect(normalizeLaneBranchPattern(undefined)).toBe("daex/{slug}");
    expect(normalizeLaneBranchPattern(" feature/{version}_{slug} ")).toBe("feature/{version}_{slug}");
  });
});

describe("sanitizeBranchVarValue", () => {
  it.each([
    ["v1.6.0", "v1.6.0"],
    ["Sarah Jenkins", "sarah-jenkins"],
    ["release_2", "release_2"],
    ["ENG-123", "eng-123"],
    ["José  Núñez", "jose-nunez"],
    ["..hidden..", "hidden"],
    ["a..b", "a-b"],
    ["-x-", "x"],
    ["feature.lock", "feature"],
    ["con", "con_"],
    ["LPT1", "lpt1_"],
    ["a/b", "a-b"],
    ["", ""],
    [null, ""],
    ["   ", ""],
  ])("%j → %j", (input, output) => {
    expect(sanitizeBranchVarValue(input)).toBe(output);
  });
});

describe("renderBranchPattern", () => {
  it.each([
    ["simple patterns render as before", "daex/{slug}", {}, "daex/fix-login"],
    ["user is slugged", "{user}/{slug}", {}, "arul-sharma/fix-login"],
    ["all values present", "feature/{version}_{issue}_{slug}", { version: "v1.6.0", issue: "ENG-12" }, "feature/v1.6.0_eng-12_fix-login"],
    ["an empty middle value leaves one separator", "feature/{version}_{issue}_{slug}", { version: "v1.6.0" }, "feature/v1.6.0_fix-login"],
    ["an empty first value drops its separator", "feature/{version}_{issue}_{slug}", { issue: "ENG-12" }, "feature/eng-12_fix-login"],
    ["two empty values collapse to the folder", "feature/{version}_{issue}_{slug}", {}, "feature/fix-login"],
    ["an empty value at the start", "{issue}-{slug}", {}, "fix-login"],
    ["an empty value at the end", "{slug}_{issue}", {}, "fix-login"],
    ["a folder outranks an underscore", "{version}_{issue}/{slug}", { version: "v2" }, "v2/fix-login"],
    ["adjacent tokens", "feature/{a}{b}_{slug}", { b: "x" }, "feature/x_fix-login"],
  ])("%s", (_label, pattern, values, branch) => {
    const rendered = renderBranchPattern({ pattern, slug: "Fix login", user: "Arul Sharma", values });
    expect(rendered.branch).toBe(branch);
    expect(rendered.usedFallback).toBe(false);
  });

  it("uses defaults and holds values to allowedValues", () => {
    const vars: Record<string, LaneBranchVarConfig> = {
      version: { source: "manual", defaultValue: "v1.0", allowedValues: ["v1.0", "v2.0"] },
    };
    expect(renderBranchPattern({ pattern: "{version}/{slug}", slug: "x", vars, values: { version: "v2.0" } }).branch).toBe("v2.0/x");
    expect(renderBranchPattern({ pattern: "{version}/{slug}", slug: "x", vars, values: { version: "v9" } }).branch).toBe("v1.0/x");
  });

  it("switches to the fallback pattern when a value is missing", () => {
    const rendered = renderBranchPattern({
      pattern: "feature/{version}_{slug}",
      slug: "fix login",
      fallback: { mode: "fallback-pattern", fallbackPattern: "" },
    });
    expect(rendered).toEqual({ branch: "daex/fix-login", missingVars: ["version"], usedFallback: true });
    expect(renderBranchPattern({
      pattern: "feature/{version}_{slug}",
      slug: "fix login",
      values: { version: "v1" },
      fallback: { mode: "fallback-pattern", fallbackPattern: "wip/{slug}" },
    }).branch).toBe("feature/v1_fix-login");
  });
});

describe("prefixes", () => {
  it.each([
    ["daex/{slug}", "daex/", "daex/"],
    ["{user}/{slug}", "arul/", "arul/"],
    ["{slug}", "", ""],
    ["feature/{version}_{slug}", "feature/", "feature/"],
    ["{user}/{version}/{slug}", "arul/", "arul/"],
    ["{version}/{slug}", "", "daex/"],
    ["feature/v{version}_{slug}", "feature/", "feature/"],
    ["rel-{version}_{slug}", "", "daex/"],
  ])("%s", (pattern, prefix, temporary) => {
    expect(renderLaneBranchPrefix(pattern, "Arul")).toBe(prefix);
    expect(temporaryLaneBranchPrefix(pattern, "Arul")).toBe(temporary);
  });
});

describe("resolveDeterministicBranchVars", () => {
  const vars: Record<string, LaneBranchVarConfig> = {
    team: { source: "issue", issueField: "team" },
    issue: { source: "issue", issueField: "identifier", required: true },
    who: { source: "issue", issueField: "assignee" },
    version: { source: "agent", agentInstruction: "Current release", defaultValue: "next" },
    kind: { source: "fixed", defaultValue: "feat" },
    note: { source: "manual" },
  };
  const pattern = "{kind}/{team}/{version}_{issue}_{who}_{note}_{slug}";

  it("reads a Linear issue and leaves agent variables to the AI", () => {
    const result = resolveDeterministicBranchVars({
      pattern,
      vars,
      issue: { identifier: "ENG-12", teamKey: "ENG", assigneeName: "Sarah Jenkins", labels: ["Bug"], title: "Fix it" },
    });
    expect(result).toEqual({
      values: { kind: "feat", team: "eng", version: "next", issue: "eng-12", who: "sarah-jenkins" },
      agentVars: ["version"],
      missingVars: ["note"],
      requiredMissing: [],
    });
  });

  it("lets typed values win and reports required gaps", () => {
    const result = resolveDeterministicBranchVars({ pattern, vars, explicitValues: { note: "Spike!", version: "v1.6.0" } });
    expect(result.values).toMatchObject({ note: "spike", version: "v1.6.0", kind: "feat" });
    expect(result.requiredMissing).toEqual(["issue"]);
  });
});

describe("laneBranchVarsProblem", () => {
  it.each([
    [{ version: { source: "agent" } }, null],
    [{ Version: { source: "agent" } }, expect.stringContaining("can't be a variable name")],
    [{ slug: { source: "fixed", defaultValue: "x" } }, expect.stringContaining("built in")],
    [{ v: { source: "shell" } }, expect.stringContaining("needs a source")],
    [{ v: { source: "issue" } }, expect.stringContaining("needs an issueField")],
    [{ v: { source: "issue", issueField: "priority" } }, expect.stringContaining("unknown issue field")],
    [{ v: { source: "fixed" } }, expect.stringContaining("needs a defaultValue")],
    [{ v: { source: "manual", defaultValue: "x", allowedValues: ["y"] } }, expect.stringContaining("not one of its allowed")],
    [[], expect.stringContaining("must be an object")],
  ])("%j", (vars, problem) => {
    expect(laneBranchVarsProblem(vars)).toEqual(problem);
  });
});
