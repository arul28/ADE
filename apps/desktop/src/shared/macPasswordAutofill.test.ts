import { describe, expect, it } from "vitest";
import { supportsMacPasswordAutofill } from "./macPasswordAutofill";

describe("supportsMacPasswordAutofill", () => {
  // The cards' "From Apple Passwords…" is a macOS capability: Sonoma (14) and
  // later only. Windows and Linux keep the saved-items picker without it.
  it.each([
    ["darwin", "14.0", true],
    ["darwin", "15.3.1", true],
    ["darwin", "26.1", true],
    ["darwin", "13.6.4", false],
    ["win32", "10.0.26100", false],
    ["linux", "6.8.0", false],
  ] as const)("%s %s → %s", (platform, version, offered) => {
    expect(supportsMacPasswordAutofill(platform, version)).toBe(offered);
  });
});
