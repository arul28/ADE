import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchContext, parseDocMap, validateDocMapPaths } from "./lane-context.mjs";

const SAMPLE_MAP = `
| Path pattern | Feature docs | Perf skill |
|---|---|---|
| \`apps/desktop/src/main/services/lanes/\` | \`docs/features/lanes/README.md\` | \`ade-perf-lanes\` |
| \`apps/desktop/src/main/services/prs/\` (keywords: pull requests, stack) | \`docs/features/pull-requests/README.md\` | \`ade-perf-prs\` |
`;

describe("lane-context", () => {
  it("parses doc-map table rows and matches changed files and keywords", () => {
    const rules = parseDocMap(SAMPLE_MAP);
    assert.equal(rules.length, 2);

    const byFile = matchContext({
      rules,
      changedFiles: ["apps/desktop/src/main/services/lanes/laneService.ts"],
    });
    assert.deepEqual(byFile, {
      docs: ["docs/features/lanes/README.md"],
      perfSkills: ["ade-perf-lanes"],
    });

    const byKw = matchContext({ rules, queryKeywords: ["stack"] });
    assert.deepEqual(byKw, {
      docs: ["docs/features/pull-requests/README.md"],
      perfSkills: ["ade-perf-prs"],
    });
  });

  it("validates that every doc and perf-skill referenced in doc-map.md exists", () => {
    assert.deepEqual(validateDocMapPaths(process.cwd()), []);
  });
});
