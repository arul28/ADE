import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeTestSource, compareHygieneCounts } from "./check-test-hygiene.mjs";

describe("check-test-hygiene", () => {
  it("flags readFileSync/readFile on source files", () => {
    const src = `
      import fs from "node:fs";
      const code = fs.readFileSync(path.join(__dirname, "foo.tsx"), "utf8");
      expect(code).toContain("Bar");
    `;
    assert.deepEqual(analyzeTestSource(src), { "no-source-file-read": 1 });
  });

  it("allows reading fixture JSON or plain data files", () => {
    const src = `
      const data = fs.readFileSync(path.join(tmpDir, "fixture.json"), "utf8");
      expect(JSON.parse(data).ok).toBe(true);
    `;
    assert.deepEqual(analyzeTestSource(src), {});
  });

  it("flags tests with more vi.mock calls than expect calls", () => {
    const src = `
      vi.mock("./a");
      vi.mock("./b");
      vi.mock("./c");
      expect(1).toBe(1);
    `;
    assert.deepEqual(analyzeTestSource(src), { "no-over-mocked-test": 1 });
  });

  it("ratchets growth while allowing drops", () => {
    const baseline = { "a.test.ts": { "no-source-file-read": 2 } };
    assert.deepEqual(compareHygieneCounts(baseline, { "a.test.ts": { "no-source-file-read": 1 } }), {
      grown: [],
      dropped: 1,
    });
    const regressed = compareHygieneCounts(baseline, {
      "a.test.ts": { "no-source-file-read": 3 },
      "b.test.ts": { "no-over-mocked-test": 1 },
    });
    assert.equal(regressed.grown.length, 2);
  });
});
