import { useState } from "react";
import { Chat, ChatCircleDots, Check, Prohibit } from "@phosphor-icons/react";
import type { PendingInputRequest } from "../../../shared/types";
import { pendingInputHeaderLabel, providerDisplayName } from "../../../shared/pendingInputLabels";
import { ownQuestionValue, splitAnswerForQuestion } from "../../../shared/pendingInputAnswers";
import { cn } from "../ui/cn";
import { useChatPaneScope } from "./agentChatApi";
import {
  CHAT_CARD_MICRO_TEXT,
  ChatCard,
  ChatCardRow,
  ChatCardSub,
  ChatCardTitle,
} from "./chatCardPrimitives";

/**
 * The transcript record of a question, once it is no longer the composer's
 * problem.
 *
 * Built from `chatCardPrimitives` on the `AdeCard` convention so it lines up
 * column-for-column with every other transcript row rather than inventing its
 * own indent and width. Per that file's own rule — *"a quiet result is ONE
 * line, no box, hairline rule"* — the resolved state is a single expandable
 * line: the header verb and what was sent, with the per-question detail
 * (header · answer · note) behind a click.
 *
 * A declined request records as declined rather than vanishing. The model is
 * told to stop and ask in plain text, not to choose for the user.
 *
 * The answers come off the `pending_input_resolved` event, which is durable,
 * so this survives a reload. An `isSecret` question's answer never reaches
 * that event, so it renders as "answer hidden" — the absence is the feature.
 */

function answerSummary(
  request: PendingInputRequest,
  answers: Record<string, string | string[]> | undefined,
): string {
  const parts: string[] = [];
  for (const [questionIndex, question] of request.questions.entries()) {
    if (question.isSecret) {
      parts.push("answer hidden");
      continue;
    }
    const { pickLabels, note } = splitAnswerForQuestion(
      request,
      question,
      questionIndex,
      ownQuestionValue(answers, question.id),
    );
    const first = pickLabels[0] ?? note;
    if (first) parts.push(first);
  }
  return parts.join(" · ");
}

export function AnsweredQuestionReceipt({
  request,
  resolution,
  answers,
  headerLabel,
}: {
  request: PendingInputRequest;
  resolution: "accepted" | "declined" | "cancelled";
  answers?: Record<string, string | string[]> | undefined;
  headerLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const questions = request.questions;
  const scoutName = useChatPaneScope()?.scoutName;
  const provider = scoutName ?? providerDisplayName(request.source);
  const label = scoutName ? `${scoutName} asked` : headerLabel ?? pendingInputHeaderLabel(request.source, request.kind);
  const summary = resolution === "accepted" ? answerSummary(request, answers) : "";

  const meta = resolution === "accepted"
    ? (open ? "hide" : "answered")
    : resolution === "declined" ? "declined" : "closed";

  return (
    <ChatCard skin="line" data-testid="answered-question-receipt">
      <button
        type="button"
        aria-expanded={open}
        data-testid="answered-question-receipt-toggle"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full rounded-md py-0.5 text-left transition-colors hover:bg-fg/[0.03]"
      >
        <ChatCardRow
          tone={resolution === "accepted" ? "ok" : "idle"}
          icon={resolution === "accepted" ? Check : resolution === "declined" ? Prohibit : ChatCircleDots}
          meta={meta}
        >
          {resolution === "accepted" ? (
            <ChatCardTitle>
              <span className="font-normal text-fg/55">{label} · </span>
              {summary || "answered"}
            </ChatCardTitle>
          ) : (
            <ChatCardSub>
              {resolution === "declined"
                ? `${provider} asked — you declined to answer`
                : `${provider} asked — the request closed before it was answered`}
            </ChatCardSub>
          )}
        </ChatCardRow>
      </button>
      {open ? (
        <div
          data-testid="answered-question-receipt-detail"
          className="ml-[26px] mt-1 border-l border-fg/[0.06] pl-3"
        >
          {questions.map((question, questionIndex) => {
            const { pickLabels, note } = question.isSecret
              ? { pickLabels: [] as string[], note: "" }
              : splitAnswerForQuestion(
                  request,
                  question,
                  questionIndex,
                  ownQuestionValue(answers, question.id),
                );
            return (
              <div key={question.id} className="py-1">
                <div className={cn("font-mono font-bold uppercase tracking-[0.16em] text-fg/26", CHAT_CARD_MICRO_TEXT)}>
                  {question.header?.trim() || question.question}
                </div>
                {question.isSecret && resolution === "accepted" ? (
                  <div className="mt-0.5 flex items-center gap-1.5 text-[length:calc(var(--chat-font-size)*12/14)] text-fg/40">
                    <Chat size={11} weight="regular" /> answer hidden
                  </div>
                ) : (
                  <>
                    {pickLabels.length ? (
                      <div className="mt-0.5 text-[length:calc(var(--chat-font-size)*12/14)] text-fg/72">
                        {pickLabels.join(" · ")}
                      </div>
                    ) : null}
                    {note ? (
                      <div className="mt-1 text-[length:calc(var(--chat-font-size)*12/14)] italic text-fg/62">
                        note: “{note}”
                      </div>
                    ) : null}
                    {!pickLabels.length && !note ? (
                      <div className="mt-0.5 text-[length:calc(var(--chat-font-size)*12/14)] text-fg/26">
                        {resolution === "accepted" ? "no answer recorded" : "unanswered"}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </ChatCard>
  );
}

/**
 * The transcript placeholder while the question is still open. The card itself
 * lives in the composer now, so this row exists only to keep the transcript's
 * record continuous and to name where the controls went — a queued second
 * question surfaces here until it becomes the composer's primary gate.
 */
export function OpenQuestionReceipt({
  request,
  headerLabel,
}: {
  request: PendingInputRequest;
  headerLabel?: string;
}) {
  const scoutName = useChatPaneScope()?.scoutName;
  const label = scoutName ? `${scoutName} asks` : headerLabel ?? pendingInputHeaderLabel(request.source, request.kind);
  const first = request.questions[0];
  return (
    <ChatCard skin="line" data-testid="open-question-receipt">
      <ChatCardRow tone="running" icon={ChatCircleDots} meta="awaiting you">
        <ChatCardTitle>
          <span className="font-normal text-fg/55">{label} · </span>
          {first?.header?.trim() || first?.question || request.description || "Waiting for your answer"}
        </ChatCardTitle>
      </ChatCardRow>
    </ChatCard>
  );
}
