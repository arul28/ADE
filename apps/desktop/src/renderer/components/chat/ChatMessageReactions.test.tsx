// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeChatReactionPart } from "../../../shared/types/chat";
import { AssistantReplyFooter } from "./ChatMessageReactions";

afterEach(() => {
  cleanup();
});

function renderReplyWithReactions({
  whole = null,
  partReactions = [],
  onReact = vi.fn(async () => {}),
}: {
  whole?: "👍" | "🎉" | null;
  partReactions?: Array<{ id: string; quote: string; emoji: "👍" | "🎉" | "❤️" }>;
  onReact?: ReturnType<typeof vi.fn>;
}) {
  const result = render(
    <div className="group relative">
      <div data-assistant-output="true">
        <div className="ade-prose-themed">
          <p>First paragraph introducing the fix.</p>
          <p>Second paragraph about inline Slack-style reaction chips.</p>
          <ul>
            <li>Alpha bullet item</li>
            <li>Beta bullet item</li>
          </ul>
          <p>Closing paragraph at the end of the reply.</p>
        </div>
      </div>
      <AssistantReplyFooter
        className="pointer-events-none absolute left-0 top-full z-20 flex min-h-5 items-center gap-1"
        floating
        hoverActions={<span>Copy</span>}
        reaction={{
          targetKey: "item:m-1",
          current: whole,
          partReactions,
          messageText: "First paragraph\n\nSecond paragraph\n\n- Alpha\n- Beta\n\nClosing paragraph",
          onReact,
        }}
      />
    </div>,
  );
  return { ...result, onReact };
}

describe("AssistantReplyFooter inline Slack-style reaction chips", () => {
  it("attaches a part reaction chip directly under the matched middle paragraph without repeating quote text, and clicking removes it", () => {
    const part = normalizeChatReactionPart({
      quote: "Second paragraph about inline Slack-style reaction chips.",
    })!;
    const { container, onReact } = renderReplyWithReactions({
      partReactions: [{ ...part, emoji: "👍" }],
    });

    const paragraphs = container.querySelectorAll("p");
    const middleP = paragraphs[1]!;
    const host = middleP.nextElementSibling as HTMLElement | null;
    expect(host?.hasAttribute("data-chat-inline-part-reactions")).toBe(true);

    const chip = host!.querySelector('[data-testid="chat-assistant-part-reaction"]') as HTMLButtonElement | null;
    expect(chip).not.toBeNull();
    // Compact Slack-style chip: emoji + count, NO repeated quote text.
    expect(chip!.textContent).toBe("👍1");
    expect(chip!.textContent).not.toContain("Second paragraph");

    // Not mixed into the hover footer.
    const hoverFooter = screen.getByTestId("assistant-text-hover-footer");
    expect(hoverFooter.querySelector('[data-testid="chat-assistant-part-reaction"]')).toBeNull();

    // Clicking the chip removes the reaction directly.
    fireEvent.click(chip!);
    expect(onReact).toHaveBeenCalledWith("item:m-1", null, { id: part.id, quote: part.quote });
  });

  it("attaches a list-item reaction directly inside the matched list item", () => {
    const part = normalizeChatReactionPart({ quote: "Beta bullet item" })!;
    const { container } = renderReplyWithReactions({
      partReactions: [{ ...part, emoji: "❤️" }],
    });

    const items = container.querySelectorAll("li");
    const betaLi = items[1]!;
    const host = betaLi.querySelector("[data-chat-inline-part-reactions]") as HTMLElement | null;
    expect(host).not.toBeNull();
    expect(host!.textContent).toBe("❤️1");
  });

  it("places whole-message and unmatched fallback part reactions in a dedicated always-visible row under the last line, separate from the hover row", () => {
    const missingPart = normalizeChatReactionPart({
      quote: "Text that no longer exists anywhere in the message.",
    })!;
    const { onReact } = renderReplyWithReactions({
      whole: "🎉",
      partReactions: [{ ...missingPart, emoji: "👍" }],
    });

    const bar = screen.getByTestId("chat-assistant-reactions-bar");
    const wholeChip = bar.querySelector('[data-testid="chat-assistant-message-reaction"]') as HTMLButtonElement | null;
    const fallbackChip = bar.querySelector('[data-testid="chat-assistant-part-reaction"]') as HTMLButtonElement | null;
    expect(wholeChip?.textContent).toBe("🎉1");
    expect(fallbackChip?.textContent).toBe("👍1");

    // Hover row stays separate with Copy + Smiley only.
    const hoverFooter = screen.getByTestId("assistant-text-hover-footer");
    expect(hoverFooter.querySelector('[data-testid="chat-assistant-message-reaction"]')).toBeNull();
    expect(hoverFooter.querySelector('[data-testid="chat-assistant-part-reaction"]')).toBeNull();

    // Clicking whole-message chip removes it directly.
    fireEvent.click(wholeChip!);
    expect(onReact).toHaveBeenCalledWith("item:m-1", null);
  });

  it("renders no extra sibling between prose and hover footer when a message has no reactions", () => {
    const { container } = renderReplyWithReactions({});
    const prose = container.querySelector('[data-assistant-output="true"]') as HTMLElement;
    expect(prose.nextElementSibling?.getAttribute("data-testid")).toBe("assistant-text-hover-footer");
  });
});
