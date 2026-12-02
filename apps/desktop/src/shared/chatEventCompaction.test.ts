import { describe, expect, it } from "vitest";
import { compactRunningCommandOutput } from "./chatEventCompaction";

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("compactRunningCommandOutput", () => {
  // Every shift moves the head and tail cuts across a different code unit of
  // the 4-byte emoji, so one of them lands between its two halves.
  it.each([0, 1, 2, 3])("never splits an emoji at the cut (shift %i)", (shift) => {
    const output = `${"a".repeat(shift)}${"😀".repeat(4_000)}${"b".repeat(shift)}`;
    const compacted = compactRunningCommandOutput(output);
    expect(compacted).not.toBeNull();
    const text = compacted!.text;
    expect(LONE_SURROGATE.test(text)).toBe(false);
    expect(Buffer.from(text, "utf8").toString("utf8")).toBe(text);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(4 * 1024);
  });
});
