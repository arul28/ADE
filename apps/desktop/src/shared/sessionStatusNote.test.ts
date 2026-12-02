import { describe, expect, it } from "vitest";
import { isStatusLineNonAnswer } from "./sessionStatusNote";

describe("isStatusLineNonAnswer", () => {
  it.each([
    ["Incomplete context provided", true],
    ["Insufficient context for status", true],
    ["Reviewing recent output; no clear update", true],
    ["Unable to determine current status.", true],
    ["No new progress yet", true],
    ["N/A", true],
    ["Fixed missing context menu in sidebar", false],
    ["Missing context menu restored", false],
    ["Added insufficient context error handling", false],
    ["Reviewing PR comments on lane delete", false],
    ["Tests pass after OpenCode release fix", false],
    ["", false],
  ])("%j -> %s", (line, expected) => {
    expect(isStatusLineNonAnswer(line)).toBe(expected);
  });
});
