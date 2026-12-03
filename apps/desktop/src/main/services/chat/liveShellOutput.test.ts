import { describe, expect, it } from "vitest";
import { appendLiveShellOutput, LIVE_SHELL_OUTPUT_MAX_CHARS, liveShellOutputChunks } from "./liveShellOutput";

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("live shell output", () => {
  it.each([0, 1])("keeps whole emojis when the cap cuts the joined start (shift %i)", (shift) => {
    const live = appendLiveShellOutput(undefined, `${"😀".repeat(LIVE_SHELL_OUTPUT_MAX_CHARS)}${"b".repeat(shift)}`);
    expect(live.overflowed).toBe(true);
    expect(live.length).toBe(shift + LIVE_SHELL_OUTPUT_MAX_CHARS * 2);
    expect(live.text.length).toBeLessThanOrEqual(LIVE_SHELL_OUTPUT_MAX_CHARS);
    expect(LONE_SURROGATE.test(live.text)).toBe(false);
  });

  it.each([0, 1])("splits an overflowed chunk only between code points (shift %i)", (shift) => {
    const live = appendLiveShellOutput(undefined, "x".repeat(LIVE_SHELL_OUTPUT_MAX_CHARS + 1));
    const delta = `${"a".repeat(shift)}${"😀".repeat(LIVE_SHELL_OUTPUT_MAX_CHARS)}`;
    const pieces = liveShellOutputChunks(delta, live);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).toBe(delta);
    for (const piece of pieces) {
      expect(piece.length).toBeGreaterThan(0);
      expect(piece.length).toBeLessThan(live.length);
      expect(LONE_SURROGATE.test(piece)).toBe(false);
    }
  });
});
