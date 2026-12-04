import { describe, expect, it } from "vitest";
import {
  addCtoReactionFeedback,
  ctoReactableMessage,
  ctoReactionFeedbackSection,
  ctoReactionFeedbackSinceLastTurn,
  parseCtoReactionFeedback,
  recordCtoReactionChange,
  removeCtoReactionFeedback,
  restoreCtoReactionFeedback,
  settleCtoReactionFeedback,
  stageCtoReactionFeedback,
  type CtoReactionFeedback,
  type CtoReactionFeedbackQueue,
} from "./ctoReactionFeedback";
import { assistantTextInvitesApproval, buildCtoReactionWakePrompt, decideCtoReactionAction } from "./ctoReactionActions";
import { assistantReactionPartId, type AgentChatEvent } from "../../../shared/types/chat";

describe("the CTO's untold reactions", () => {
  it("a send clears only what it told, a refused send gives it back, and the saved list survives a restart", () => {
    const queue: CtoReactionFeedbackQueue = { pending: [], staged: null };
    addCtoReactionFeedback(queue.pending, { targetKey: "message:m-1", emoji: "👍", quote: "Intro" });

    // The context is built, then the person reacts again while it is sent:
    // a new message, and a newer emoji on the message already told.
    const section = stageCtoReactionFeedback(queue);
    expect(section).toContain('👍 (got it) on: "Intro"');
    addCtoReactionFeedback(queue.pending, { targetKey: "message:m-2", emoji: "👎", quote: "Plan" });
    addCtoReactionFeedback(queue.pending, { targetKey: "message:m-1", emoji: "❤️", quote: "Intro" });

    // A send that did not deliver the section keeps everything.
    settleCtoReactionFeedback(queue, false);
    expect(queue.pending.map((item) => `${item.targetKey} ${item.emoji}`)).toEqual([
      "message:m-2 👎",
      "message:m-1 ❤️",
    ]);
    expect(queue.staged).toBeNull();

    // A delivered send clears what it told, never what came in after.
    stageCtoReactionFeedback(queue);
    addCtoReactionFeedback(queue.pending, { targetKey: "message:m-3", emoji: "🎉", quote: "Done" });
    const told = settleCtoReactionFeedback(queue, true);
    expect(queue.pending).toEqual([{ targetKey: "message:m-3", emoji: "🎉", quote: "Done" }]);

    // The provider then refuses that send: what it told comes back, but a
    // newer reaction on the same message stays instead.
    addCtoReactionFeedback(queue.pending, { targetKey: "message:m-1", emoji: "😂", quote: "Intro" });
    restoreCtoReactionFeedback(queue, told);
    expect(queue.pending.map((item) => `${item.targetKey} ${item.emoji}`)).toEqual([
      "message:m-2 👎",
      "message:m-3 🎉",
      "message:m-1 😂",
    ]);

    // The chat state saves `pending` as JSON; a restart reads it back.
    const saved = JSON.parse(JSON.stringify([
      ...queue.pending,
      { targetKey: "message:m-4", emoji: "❤", quote: "Thanks" },
      { targetKey: "message:m-5", emoji: "🦄", quote: "x" },
      { targetKey: "", emoji: "👍", quote: "x" },
      "junk",
    ])) as unknown[];
    expect(parseCtoReactionFeedback(saved)).toEqual([
      { targetKey: "message:m-2", emoji: "👎", quote: "Plan" },
      { targetKey: "message:m-3", emoji: "🎉", quote: "Done" },
      { targetKey: "message:m-1", emoji: "😂", quote: "Intro" },
      { targetKey: "message:m-4", emoji: "❤️", quote: "Thanks" },
    ]);
  });

  it("tracks per-part reactions, removals, and formats exact part quotes for the scout", () => {
    const quote = "Should I start an agent on it now?";
    const part = { id: assistantReactionPartId(quote), quote };
    const events: AgentChatEvent[] = [
      { type: "text", messageId: "m-1", turnId: "t-1", text: `Looks good. ${quote}` },
      { type: "done", turnId: "t-1", status: "completed" },
      { type: "assistant_message_reaction", targetKey: "message:m-1", emoji: "👍", part },
      { type: "assistant_message_reaction", targetKey: "message:m-1", emoji: "🔥" },
      { type: "assistant_message_reaction", targetKey: "message:m-1", emoji: "", removed: true },
    ];
    const info = ctoReactableMessage(events, "message:m-1");
    expect(info?.current).toBeNull();
    expect(info?.partReactions.get(part.id)).toEqual({ id: part.id, quote, emoji: "👍" });
    expect(info?.isNewestAssistantMessage).toBe(true);

    const rebuilt = ctoReactionFeedbackSinceLastTurn(events);
    expect(rebuilt).toEqual([
      { targetKey: "message:m-1", emoji: "👍", quote: `Looks good. ${quote}`, partId: part.id, partQuote: quote },
    ]);
    expect(ctoReactionFeedbackSection(rebuilt)).toContain(`on the part "${quote}"`);

    expect(removeCtoReactionFeedback(rebuilt, "message:m-1", part.id)).toBe(true);
    expect(rebuilt).toEqual([]);
  });
});

describe("actionable scout reactions", () => {
  it("distinguishes real questions from statements, code, and URLs", () => {
    expect(assistantTextInvitesApproval("I'd build all of these together. Should I start now?")).toBe(true);
    expect(assistantTextInvitesApproval("Done. I opened PR #42.")).toBe(false);
    expect(assistantTextInvitesApproval("See https://example.com/builds?id=123 for logs.")).toBe(false);
    expect(assistantTextInvitesApproval("Updated `foo?: string` in types.")).toBe(false);
  });

  it("decides approve / stop_and_ask / cancel strictly on message freshness and emoji", () => {
    // 👍 on newest question -> approve
    expect(decideCtoReactionAction({
      emoji: "👍",
      isNewestAssistantMessage: true,
      hasNewerPersonMessage: false,
      turnActive: false,
      messageText: "Should I start now?",
    })).toBe("approve");
    // 👍 must NEVER approve while a tool-permission request or structured input card is pending
    expect(decideCtoReactionAction({
      emoji: "👍",
      isNewestAssistantMessage: true,
      hasNewerPersonMessage: false,
      turnActive: false,
      hasPendingInput: true,
      messageText: "Should I start now?",
    })).toBe("cancel");
    // 👍 on old message or non-question -> cancel (quiet feedback only)
    expect(decideCtoReactionAction({
      emoji: "👍",
      isNewestAssistantMessage: false,
      hasNewerPersonMessage: false,
      turnActive: false,
      messageText: "Should I start now?",
    })).toBe("cancel");
    expect(decideCtoReactionAction({
      emoji: "👍",
      isNewestAssistantMessage: true,
      hasNewerPersonMessage: false,
      turnActive: false,
      messageText: "Fixed the spacing issue.",
    })).toBe("cancel");
    // 👎 on active turn or newest reply -> stop_and_ask; on old idle message -> cancel
    expect(decideCtoReactionAction({
      emoji: "👎",
      isNewestAssistantMessage: false,
      hasNewerPersonMessage: false,
      turnActive: true,
      messageText: "Working on it",
    })).toBe("stop_and_ask");
    expect(decideCtoReactionAction({
      emoji: "👎",
      isNewestAssistantMessage: false,
      hasNewerPersonMessage: true,
      turnActive: false,
      messageText: "Old reply",
    })).toBe("cancel");
    // Undo or other emoji -> cancel
    expect(decideCtoReactionAction({
      emoji: null,
      isNewestAssistantMessage: true,
      hasNewerPersonMessage: false,
      turnActive: false,
      messageText: "Should I start now?",
    })).toBe("cancel");
    expect(decideCtoReactionAction({
      emoji: "🔥",
      isNewestAssistantMessage: true,
      hasNewerPersonMessage: false,
      turnActive: false,
      messageText: "Should I start now?",
    })).toBe("cancel");
  });

  it("coalesces reaction adds, changes, removals, and net no-ops for silent wakes", () => {
    const pending: CtoReactionFeedback[] = [];
    // Add then remove before the scout hears -> net no-op.
    recordCtoReactionChange(pending, { targetKey: "message:m-1", emoji: "👍", previousEmoji: null, quote: "Deployed" });
    expect(pending).toHaveLength(1);
    recordCtoReactionChange(pending, { targetKey: "message:m-1", emoji: null, previousEmoji: "👍", quote: "Deployed" });
    expect(pending).toEqual([]);

    // Add then swap before the scout hears -> single entry with final emoji.
    recordCtoReactionChange(pending, { targetKey: "message:m-1", emoji: "👍", previousEmoji: null, quote: "Deployed" });
    recordCtoReactionChange(pending, { targetKey: "message:m-1", emoji: "🔥", previousEmoji: "👍", quote: "Deployed" });
    expect(pending).toEqual([{ targetKey: "message:m-1", emoji: "🔥", quote: "Deployed" }]);

    // Removing or changing a reaction the scout ALREADY saw stays in pending.
    const afterSeen: CtoReactionFeedback[] = [];
    recordCtoReactionChange(afterSeen, { targetKey: "message:m-2", emoji: null, previousEmoji: "👍", quote: "Ready?" });
    recordCtoReactionChange(afterSeen, { targetKey: "message:m-3", emoji: "👎", previousEmoji: "👍", quote: "Plan" });
    const prompt = buildCtoReactionWakePrompt(afterSeen);
    expect(prompt).toContain('Removed 👍 reaction on: "Ready?"');
    expect(prompt).toContain('Changed reaction 👍 → 👎');
    expect(prompt).toContain("call noReply immediately");
  });
});
