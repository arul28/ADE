import { formatChatOutputContextBlock } from "../shared/chatOutputContext";

/**
 * `?mockScoutChatPolish=1`: seeds `mock-cto-session` with realistic scout
 * messages covering quoted mid-task replies, multi-paragraph spacing, two
 * consecutive scout replies, reply-to references, and reactions.
 */
const POLISH_BASE_MS = Date.now() - 8 * 60_000;

export function browserMockScoutChatPolishEvents(sessionId: string, enabled: boolean): any[] {
  if (!enabled || sessionId !== "mock-cto-session") return [];
  let tick = 0;
  let seq = 1;
  const at = () => new Date(POLISH_BASE_MS + (tick += 12_000)).toISOString();
  const out: any[] = [];
  const push = (event: Record<string, unknown>) =>
    out.push({ sessionId, timestamp: at(), sequence: seq++, event });

  const quote = formatChatOutputContextBlock(
    "I'd build all of these together before Friday. Should I start an agent on it now?",
  )!;
  const quotedUserTyped = `${quote} yea also the reaction seems to be the whole block whereas on mobile you can long-press chunks of it?`;
  const wrappedMidTaskText =
    `The person sent this while you were working:\n\n${quotedUserTyped}\n\n`
    + "If it asks something or changes the plan, answer briefly with the replyNow tool, then continue the task. "
    + "Otherwise take it into account and keep going.";

  push({
    type: "user_message",
    messageId: "polish-u1",
    turnId: "polish-t1",
    text: "Can you check the release blockers and the reaction UX?",
  });
  push({
    type: "text",
    messageId: "polish-m1",
    itemId: "polish-m1",
    turnId: "polish-t1",
    text: [
      "The release branch has two open issues before Friday's cut. First, the login retry race still flakes on cold starts in `apps/desktop/src/main/services/auth/session.ts`.",
      "",
      "Second, scout reactions on mobile apply to the whole reply even when you long-press one chunk. Desktop only shows the smiley on hover.",
      "",
      "The fix has three parts:",
      "",
      "- Let people react to a single paragraph or selected span.",
      "- Show a subtle reply-to line when a scout answers an older message.",
      "- Tighten paragraph and consecutive-reply spacing.",
      "",
      "I'd build all of these together before Friday. Should I start an agent on it now?",
    ].join("\n"),
  });
  push({
    type: "done",
    turnId: "polish-t1",
    status: "completed",
    model: "claude-opus-5-5",
    modelId: "anthropic/claude-opus-5-5",
    usage: { inputTokens: 14_200, outputTokens: 480 },
  });

  // Second consecutive scout reply (e.g. from a wake / child completion) with no user bubble in between.
  push({
    type: "text",
    messageId: "polish-m2",
    itemId: "polish-m2",
    turnId: "polish-t2",
    text: [
      "Quick follow-up: the iOS build finished on the Mac Studio and passed every unit test.",
      "",
      "I kept the release notes draft in the release lane so nothing gets overwritten.",
    ].join("\n"),
  });
  push({
    type: "done",
    turnId: "polish-t2",
    status: "completed",
    model: "claude-opus-5-5",
    modelId: "anthropic/claude-opus-5-5",
    usage: { inputTokens: 9_800, outputTokens: 210 },
  });

  // Mid-task quoted user reply (wrapped for the model, raw quote in displayText).
  push({
    type: "user_message",
    messageId: "polish-u2",
    steerId: "polish-steer-u2",
    turnId: "polish-t3",
    text: wrappedMidTaskText,
    displayText: quotedUserTyped,
    deliveryState: "inline",
    metadata: { ctoMidTask: true },
  });
  push({
    type: "tool_call",
    tool: "mcp__ade__finishWork",
    args: { id: "ow-1", outcome: "Moved into the scout chat fixes lane" },
    itemId: "polish-t3:fw",
    logicalItemId: "polish-t3:fw",
    turnId: "polish-t3",
  });
  push({
    type: "tool_result",
    tool: "mcp__ade__finishWork",
    result: {
      success: true,
      id: "ow-1",
      title: "Scout chat follow-up",
      text: "After Friday's stable, on desktop, web and iPhone, fix quotes, spacing and reactions.",
      outcome: "Moved into the scout chat fixes lane",
    },
    itemId: "polish-t3:fw",
    logicalItemId: "polish-t3:fw",
    status: "completed",
    turnId: "polish-t3",
  });
  push({
    type: "tool_call",
    tool: "mcp__ade__trackWork",
    args: {
      title: "Scout chat fixes",
      text: "Quote tags, reply spacing, reply-to line, and chunk reactions across desktop, web and iPhone.",
    },
    itemId: "polish-t3:tw",
    logicalItemId: "polish-t3:tw",
    turnId: "polish-t3",
  });
  push({
    type: "tool_result",
    tool: "mcp__ade__trackWork",
    result: {
      success: true,
      id: "ow-2",
      title: "Scout chat fixes",
      text: "Quote tags, reply spacing, reply-to line, and chunk reactions across desktop, web and iPhone.",
      owner: "cto",
      link: null,
    },
    itemId: "polish-t3:tw",
    logicalItemId: "polish-t3:tw",
    status: "completed",
    turnId: "polish-t3",
  });
  push({
    type: "subagent_started",
    taskId: "chat:child-pr-links",
    agentId: "child-pr-links",
    agentType: "codex",
    provider: "codex",
    description: "PR links in scout chats open the PR",
    model: "gpt-6-luna",
    turnId: "polish-t3",
  });
  push({
    type: "tool_call",
    tool: "mcp__ade__trackWork",
    args: {
      title: "PR links in scout chats",
      text: "A PR link in a scout chat must open the PR tab directly instead of the browser.",
      chatSessionId: "child-pr-links",
    },
    itemId: "polish-t3:tw-linked",
    logicalItemId: "polish-t3:tw-linked",
    turnId: "polish-t3",
  });
  push({
    type: "tool_result",
    tool: "mcp__ade__trackWork",
    result: {
      success: true,
      id: "ow-3",
      title: "PR links in scout chats",
      text: "A PR link in a scout chat must open the PR tab directly instead of the browser.",
      owner: "cto",
      link: { kind: "chat", sessionId: "child-pr-links" },
    },
    itemId: "polish-t3:tw-linked",
    logicalItemId: "polish-t3:tw-linked",
    status: "completed",
    turnId: "polish-t3",
  });
  push({
    type: "text",
    messageId: "polish-m3",
    itemId: "polish-m3",
    turnId: "polish-t3",
    text: [
      "Good catch on the mobile chunks — right now long-pressing a block still stamps the reaction on the full message.",
      "",
      "I'll update both desktop text selection and iOS chunk long-press so each reaction sticks to the exact part you chose.",
    ].join("\n"),
  });
  push({
    type: "done",
    turnId: "polish-t3",
    status: "completed",
    model: "claude-opus-5-5",
    modelId: "anthropic/claude-opus-5-5",
    usage: { inputTokens: 16_400, outputTokens: 320 },
  });

  // Follow-up person message, then a scout reply answering the EARLIER message (`polish-u2`),
  // so the subtle `↩ preview` reply-to indicator appears and jumps back on click.
  push({
    type: "user_message",
    messageId: "polish-u3",
    turnId: "polish-t4",
    text: "Also check the build numbers before we tag.",
  });
  push({
    type: "text",
    messageId: "polish-m4",
    itemId: "polish-m4",
    turnId: "polish-t4",
    replyTo: {
      targetKey: "message:polish-u2",
      preview: "yea also the reaction seems to be the whole block whereas on mobile you can long-press chunks of it?",
    },
    text: "Confirmed — on desktop and web you can now select any span and click React, and on iPhone each paragraph chunk long-presses independently. Should I start the PR polish pass next?",
  });
  push({
    type: "done",
    turnId: "polish-t4",
    status: "completed",
    model: "claude-opus-5-5",
    modelId: "anthropic/claude-opus-5-5",
    usage: { inputTokens: 8_900, outputTokens: 140 },
  });

  return out;
}

/**
 * `?mockScoutStall=1`: seeds `mock-cto-session` with stall-nudge wakes (quiet
 * check, steered fix, failed check, and running check) for visual verification.
 */
export function browserMockScoutStallEvents(sessionId: string, enabled: boolean): any[] {
  if (!enabled || sessionId !== "mock-cto-session") return [];
  let tick = 0;
  let seq = 500;
  const at = () => new Date(POLISH_BASE_MS + (tick += 10_000)).toISOString();
  const out: any[] = [];
  const push = (event: Record<string, unknown>) =>
    out.push({ sessionId, timestamp: at(), sequence: seq++, event });

  // 1. Stall nudge where scout checked the chat and saw it was still working (quiet completion).
  push({
    type: "user_message",
    messageId: "stall-u1",
    turnId: "stall-t1",
    text: [
      "Stall nudge: a chat you started is stuck.",
      "- \"Scout chat: quotes, spacing, replies, reactions\" (child-1) is mid-turn with no output for 20 min, for 20 min. Last message: \"Running the desktop build and Vitest checks now.\"",
      "",
      "Fix what is not the person's call by steering the chat (failing checks, conflicts, a branch behind its base, a question you can answer from what the person already said). If it needs the person, setNeed it with one line. Otherwise stay quiet.",
    ].join("\n"),
    metadata: { hostContinuation: { reason: "cto_stall_nudge", label: "A chat it started looks stuck" } },
  });
  push({
    type: "tool_call",
    tool: "mcp__ade__getChatStatus",
    args: { sessionId: "child-1" },
    itemId: "stall-t1:status",
    turnId: "stall-t1",
  });
  push({
    type: "tool_result",
    tool: "mcp__ade__getChatStatus",
    result: { success: true, turnActive: true },
    itemId: "stall-t1:status",
    status: "completed",
    turnId: "stall-t1",
  });
  push({
    type: "tool_call",
    tool: "mcp__ade__noReply",
    args: {},
    itemId: "stall-t1:nr",
    turnId: "stall-t1",
  });
  push({
    type: "tool_result",
    tool: "mcp__ade__noReply",
    result: { success: true, quiet: true },
    itemId: "stall-t1:nr",
    status: "completed",
    turnId: "stall-t1",
  });
  push({
    type: "done",
    turnId: "stall-t1",
    status: "completed",
    quiet: true,
    model: "claude-opus-5-5",
  });

  // 2. Stall nudge where scout sent a fix to the stuck child and stayed quiet.
  push({
    type: "user_message",
    messageId: "stall-u2",
    turnId: "stall-t2",
    text: [
      "Stall nudge: a chat you started is stuck.",
      "- \"PR links in scout chats\" (child-2) is idle while PR #2911 has failing checks, for 5 min.",
      "",
      "Fix what is not the person's call by steering the chat (failing checks, conflicts, a branch behind its base, a question you can answer from what the person already said). If it needs the person, setNeed it with one line. Otherwise stay quiet.",
    ].join("\n"),
    metadata: { hostContinuation: { reason: "cto_stall_nudge", label: "A chat it started looks stuck" } },
  });
  push({
    type: "tool_call",
    tool: "mcp__ade__messageChat",
    args: { sessionId: "child-2", text: "CI failed on lint; please fix and push." },
    itemId: "stall-t2:msg",
    turnId: "stall-t2",
  });
  push({
    type: "tool_result",
    tool: "mcp__ade__messageChat",
    result: { success: true },
    itemId: "stall-t2:msg",
    status: "completed",
    turnId: "stall-t2",
  });
  push({
    type: "done",
    turnId: "stall-t2",
    status: "completed",
    quiet: true,
    model: "claude-opus-5-5",
  });

  // 3. Stall nudge whose turn failed — must NEVER claim "Checked" or "handled".
  push({
    type: "user_message",
    messageId: "stall-u3",
    turnId: "stall-t3",
    text: [
      "Stall nudge: a chat you started is stuck.",
      "- \"Release notes\" (child-3) is waiting on a question, for 4 min.",
      "",
      "Fix what is not the person's call by steering the chat (failing checks, conflicts, a branch behind its base, a question you can answer from what the person already said). If it needs the person, setNeed it with one line. Otherwise stay quiet.",
    ].join("\n"),
    metadata: { hostContinuation: { reason: "cto_stall_nudge", label: "A chat it started looks stuck" } },
  });
  push({
    type: "done",
    turnId: "stall-t3",
    status: "failed",
    model: "claude-opus-5-5",
  });

  return out;
}
