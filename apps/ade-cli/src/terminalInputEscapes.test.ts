import { describe, expect, it } from "vitest";
import { decodeTerminalInputEscapes } from "./terminalInputEscapes";

describe("decodeTerminalInputEscapes", () => {
  it.each([
    ["Enter as \\r", "ok\\r", "ok\r"],
    ["newline and tab", "a\\nb\\tc", "a\nb\tc"],
    ["hex byte (Ctrl+C)", "\\x03", "\u0003"],
    ["escaped backslash stays one backslash", "C:\\\\new", "C:\\new"],
    ["escaped backslash before n is not a newline", "\\\\n", "\\n"],
    ["unknown escape kept as typed", "C:\\Users\\a", "C:\\Users\\a"],
    ["short hex kept as typed", "\\x4", "\\x4"],
    ["plain text unchanged", "y", "y"],
  ])("%s", (_label, input, expected) => {
    expect(decodeTerminalInputEscapes(input)).toBe(expected);
  });
});
