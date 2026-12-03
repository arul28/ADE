import { describe, expect, it } from "vitest";
import {
  formatPendingAttachmentToken,
  parsePendingAttachmentTokens,
  stripPendingAttachmentTokens,
} from "./composerPendingAttachmentChip";

// An upload's placeholder keeps its spot in a saved draft, and must never
// reach an agent as words.
describe("pending attachment placeholder", () => {
  it("round-trips through the draft text and is stripped, with its trailing space, before a send", () => {
    const token = formatPendingAttachmentToken("pending-image-1733150000000-3");
    const text = `before ${token} after and [Image #1] ${formatPendingAttachmentToken("pending-image-2")}`;
    expect(parsePendingAttachmentTokens(text).map((entry) => entry.pendingId))
      .toEqual(["pending-image-1733150000000-3", "pending-image-2"]);
    expect(stripPendingAttachmentTokens(text)).toBe("before after and [Image #1] ");
  });

  it("leaves text without a placeholder exactly as it was", () => {
    const text = "[[not a placeholder]] [Image #2]";
    expect(stripPendingAttachmentTokens(text)).toBe(text);
  });
});
