import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CaretDown, CaretUp, Check, ListChecks, Paperclip, PencilSimple, X } from "@phosphor-icons/react";
import type { PendingInputQuestion, PendingInputRequest } from "../../../shared/types";
import {
  answerState,
  answeredQuestionCount,
  buildAnswers,
  foldedSummary,
  isLoneTypedReply,
  isQuestionAnswered,
  loneTypedReplyAnswers,
  notePlaceholder,
  optionsForQuestion,
  ownQuestionValue,
  sendLabel,
} from "../../../shared/pendingInputAnswers";
import { pendingInputHeaderLabel } from "../../../shared/pendingInputLabels";
import { CtoAvatar } from "../cto/avatar/CtoAvatar";
import { useCtoLook } from "../cto/ctoLook";
import { ProviderLogo } from "../shared/ProviderLogos";
import { cn } from "../ui/cn";
import { useChatPaneScope } from "./agentChatApi";
import { QuestionOptionPreview } from "./questionOptionPreview";
import { ADE_CLOUD_APPROVAL_METADATA_KEY } from "../../../shared/adeCloud";
import { navigateToAppTarget } from "../../lib/openExternal";
import { isImeComposing } from "../../lib/imeComposition";

/**
 * The ask-question surface, anchored in the composer.
 *
 * The card is not a card any more — it IS the composer. While a question
 * blocks, this replaces the textarea inside the same prompt-box frame (same
 * border, same radius, same width), so nothing shifts when the question
 * resolves back into a textarea. The old shape put an interactive card in the
 * transcript AND a second "answer in the card above" banner on a composer that
 * was already hard-locked: the composer was dead and wearing a sign saying so.
 *
 * Three behaviours here are load-bearing, each fixing a specific defect:
 *
 * 1. **Select marks; it does not advance.** The previous card submitted
 *    immediately on click for a single single-select question — unless the
 *    freeform field happened to hold text, in which case the same click only
 *    selected. One gesture, two outcomes, no signal. `Next` / `Enter` advances
 *    now, and the note field stays reachable the whole time.
 *
 * 2. **Hover mutates no state.** Options used to set the focused option on
 *    `mouseEnter`, which swapped the preview, which changed the card's height,
 *    which made the virtualizer re-measure and reconcile scroll — so the row
 *    walked out from under the cursor and the click landed on its neighbour.
 *    Nothing here is driven by `:hover`. Previews open on an explicit
 *    disclosure click that neither selects the option nor advances the
 *    question.
 *
 * 3. **Only the option list scrolls.** Header, note row, and footer are pinned
 *    outside the scroll region, so Decline / Next / Send are reachable at any
 *    list length. The list's budget comes from the chat *surface*
 *    (transcript + composer, whose sum is invariant to how the two divide it),
 *    never from the transcript viewport — the viewport shrinks as the card
 *    grows, and feeding that back in is a runaway loop that eats the screen.
 *    iOS learned this the hard way; see `workPendingInputMaxHeight`.
 */

/**
 * Fraction of the chat surface the option viewport may claim.
 *
 * The minimum is deliberately large enough for an ordinary three-option
 * question plus one disclosed preview. Nested scrolling should be the long-
 * list fallback, not the default experience for the common case.
 */
const OPTIONS_HEIGHT_FRACTION = 0.55;
const OPTIONS_MIN_HEIGHT = 260;
const OPTIONS_MAX_HEIGHT = 520;

/**
 * Measure the chat surface — the flex column that holds the transcript and the
 * composer — and derive the option list's budget from it.
 *
 * `[data-chat-appearance-root]` is that column. Its height does not change when
 * the card grows (the transcript simply gets less of it), which is exactly the
 * property that makes it safe to feed back in. Falling back to the window is
 * fine and equally invariant; falling back to the transcript viewport would
 * not be.
 */
function useOptionsMaxHeight(anchor: HTMLElement | null): number {
  const [surfaceHeight, setSurfaceHeight] = useState<number>(() => (
    typeof window === "undefined" ? 720 : window.innerHeight
  ));

  useEffect(() => {
    if (typeof window === "undefined") return;
    const surface = anchor?.closest<HTMLElement>("[data-chat-appearance-root]") ?? null;
    const read = () => {
      const next = surface?.clientHeight || window.innerHeight;
      setSurfaceHeight((prev) => (Math.abs(prev - next) < 2 ? prev : next));
    };
    read();
    window.addEventListener("resize", read);
    let observer: ResizeObserver | null = null;
    if (surface && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(read);
      observer.observe(surface);
    }
    return () => {
      window.removeEventListener("resize", read);
      observer?.disconnect();
    };
  }, [anchor]);

  return Math.round(Math.min(
    OPTIONS_MAX_HEIGHT,
    Math.max(OPTIONS_MIN_HEIGHT, surfaceHeight * OPTIONS_HEIGHT_FRACTION),
  ));
}

const ACCENT_TEXT = "text-[color:color-mix(in_srgb,var(--chat-accent)_78%,white_22%)]";
const HAIRLINE = "border-[color:color-mix(in_srgb,white_6.5%,transparent)]";

function OptionRow({
  index,
  option,
  checked,
  multi,
  expanded,
  disabled,
  questionId,
  onToggle,
  onTogglePreview,
}: {
  index: number;
  option: NonNullable<PendingInputQuestion["options"]>[number];
  checked: boolean;
  multi: boolean;
  expanded: boolean;
  disabled: boolean;
  questionId: string;
  onToggle: () => void;
  onTogglePreview: () => void;
}) {
  return (
    <div
      data-ask-question-option-row=""
      className={cn("border-t first:border-t-0", HAIRLINE)}
    >
      <button
        type="button"
        role={multi ? "checkbox" : "radio"}
        aria-checked={checked}
        disabled={disabled}
        data-testid={`ask-question-option-${questionId}-${option.value}`}
        onClick={onToggle}
        className={cn(
          "grid w-full grid-cols-[26px_minmax(0,1fr)_auto] items-baseline gap-2.5 px-3.5 py-2.5 text-left transition-colors",
          "hover:bg-fg/[0.028] focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-[color:color-mix(in_srgb,var(--chat-accent)_55%,transparent)]",
          "disabled:pointer-events-none disabled:opacity-45",
          checked ? "bg-fg/[0.038]" : null,
        )}
      >
        <span
          className={cn(
            "text-right font-mono text-[length:calc(var(--chat-font-size)*11/14)] font-semibold",
            checked ? "text-fg/62" : "text-fg/26",
          )}
        >
          {index + 1}
        </span>
        <span className="min-w-0">
          <span
            className={cn(
              "block font-mono text-[length:calc(var(--chat-font-size)*12/14)] font-bold uppercase leading-[1.35] tracking-[0.055em]",
              checked ? "text-fg/92" : "text-fg/62",
            )}
          >
            {option.label}
          </span>
          {option.description ? (
            <span className="mt-0.5 line-clamp-2 block text-[length:calc(var(--chat-font-size)*12/14)] leading-[1.5] text-fg/40">
              {option.description}
            </span>
          ) : null}
        </span>
        <span className="flex items-center gap-2">
          {option.recommended && !checked ? (
            <span className="whitespace-nowrap text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/40">
              Recommended
            </span>
          ) : null}
          {checked ? (
            <Check size={12} weight="bold" className="text-[color:var(--chat-accent)]" />
          ) : null}
        </span>
      </button>
      {option.preview ? (
        <div className="-mt-1.5 pb-1.5 pl-[50px] pr-3.5">
          <button
            type="button"
            aria-expanded={expanded}
            disabled={disabled}
            data-testid={`ask-question-preview-toggle-${questionId}-${option.value}`}
            /* Neither selects nor advances. Preview visibility is a deliberate
               click on its own control, never a hover side-effect — that is
               half the fix for the row running away from the cursor. */
            onClick={(event) => {
              event.stopPropagation();
              onTogglePreview();
            }}
            className="rounded px-1.5 py-1 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-bold uppercase tracking-[0.12em] text-fg/26 transition-colors hover:bg-fg/[0.05] hover:text-fg/62 disabled:pointer-events-none disabled:opacity-45"
          >
            {expanded ? "▾ hide preview" : "▸ preview"}
          </button>
        </div>
      ) : null}
      {expanded && option.preview ? (
        <div
          data-testid={`ask-question-preview-${questionId}-${option.value}`}
          /* Explicit disclosure may grow the option region up to its cap.
             Hover and focus never open this panel, so that deliberate growth
             cannot recreate the old runaway-row interaction. */
          className={cn("mb-3 ml-[50px] mr-3.5 max-h-[168px] overflow-auto rounded-lg border bg-black/[0.28] px-3 py-2.5", HAIRLINE)}
        >
          <QuestionOptionPreview preview={option.preview} previewFormat={option.previewFormat} />
        </div>
      ) : null}
    </div>
  );
}

export function AskQuestionComposer({
  request,
  responding = false,
  onSubmit,
  onDecline,
  renderAnswerEditor,
  answerValue,
  onAnswerValueChange,
  onAttachFiles,
  onDismiss,
  attachDisabled = false,
  attachBlockedReason,
  onFocusLost,
}: {
  request: PendingInputRequest;
  responding?: boolean;
  /** Answering disables or removes the focused control; this returns focus to the composer. */
  onFocusLost?: () => void;
  onSubmit: (answers: Record<string, string | string[]>) => void;
  onDecline: () => void;
  /**
   * Throw the question away without answering it.
   *
   * Supplied only for a card the provider marked dismissible, and it REPLACES
   * decline on the header ✕ rather than adding a second one: two ✕ glyphs side
   * by side would make the user guess which one is destructive. Decline is
   * still reachable — on a dismissible card the two mean the same thing, since
   * no provider request is waiting on either.
   */
  onDismiss?: (() => void) | null;
  /**
   * The composer's own rich editor, handed in as a slot.
   *
   * The free-text answer is not a second, poorer text field: it IS the
   * composer's contentEditable editor — @-mentions, `#` PR menu, smart-link
   * chips, paste-image, drag-drop — mounted inside this card. Nothing is
   * duplicated here; the editor stays owned by `AgentChatComposer`, which
   * renders it into whichever of its two homes is live. When the slot is not
   * supplied (mobile, tests, any non-composer host) the plain textarea below
   * is the fallback, so this component still stands alone.
   *
   * `answerValue` is that editor's canonically serialized text — the string
   * that goes out through `respondToInput`, chip tokens and all.
   */
  renderAnswerEditor?: (api: { placeholder: string; onSubmitAnswer: () => void }) => ReactNode;
  answerValue?: string;
  /** Programmatic writes only (page switches). Typing flows in via `answerValue`. */
  onAnswerValueChange?: (text: string) => void;
  onAttachFiles?: () => void;
  attachDisabled?: boolean;
  attachBlockedReason?: string | null;
}) {
  const onFocusLostRef = useRef(onFocusLost);
  onFocusLostRef.current = onFocusLost;
  const reclaimLostFocus = useCallback(() => {
    const active = document.activeElement;
    if (!active || active === document.body || (active as HTMLButtonElement).disabled) onFocusLostRef.current?.();
  }, []);
  useEffect(() => {
    if (responding) reclaimLostFocus();
  }, [reclaimLostFocus, responding]);
  // After the commit that removed this card, so the composer it gave way to is mounted.
  useEffect(() => () => {
    requestAnimationFrame(reclaimLostFocus);
  }, [reclaimLostFocus]);
  const questions = request.questions;
  const scoutLook = useCtoLook();
  const scoutName = useChatPaneScope()?.scoutName;
  const [page, setPage] = useState(0);
  const [picksById, setPicks] = useState<Record<string, string[]>>({});
  const [notesById, setNotes] = useState<Record<string, string>>({});
  const [openPreview, setOpenPreview] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [folded, setFolded] = useState(false);
  const [rootNode, setRootNode] = useState<HTMLDivElement | null>(null);

  const optionsMaxHeight = useOptionsMaxHeight(rootNode);

  const safePage = Math.min(Math.max(page, 0), Math.max(questions.length - 1, 0));
  const question = questions[safePage];
  const picks = useMemo(() => (question ? ownQuestionValue(picksById, question.id) ?? [] : []), [picksById, question]);

  /*
   * Rich answers live in the host's editor, not in this component's state.
   *
   * A secret answer is deliberately excluded: a masked single-line input is the
   * whole contract there, and a contentEditable cannot be masked, cannot be
   * kept out of the DOM text, and would happily tokenize a token into a chip.
   * `allowsFreeform === false` has no field at all.
   */
  const richAnswerAvailable = Boolean(renderAnswerEditor && onAnswerValueChange && answerValue !== undefined);
  const isRichQuestion = useCallback(
    (entry: PendingInputQuestion | undefined): boolean => Boolean(
      richAnswerAvailable && entry && entry.isSecret !== true && entry.allowsFreeform !== false,
    ),
    [richAnswerAvailable],
  );
  const richAnswerActive = isRichQuestion(question);
  const note = question
    ? (richAnswerActive ? answerValue ?? "" : ownQuestionValue(notesById, question.id) ?? "")
    : "";
  /* The host owns the current question's text; every read that walks all the
     questions (progress dots, answered count, the final payload) has to see it
     there or the card reports itself unanswered while the field holds an
     answer. */
  const effectiveNotes = useMemo(
    () => (question && richAnswerActive ? { ...notesById, [question.id]: answerValue ?? "" } : notesById),
    [answerValue, notesById, question, richAnswerActive],
  );
  const isLast = safePage === questions.length - 1;
  const options = useMemo(
    () => optionsForQuestion(request, question, safePage),
    [question, request, safePage],
  );

  // Allow or Deny and nothing to type: the two answers are the two buttons.
  // Mark-then-Send and a Decline beside Deny would only say them again.
  const answerButtons = questions.length === 1 && !question?.multiSelect && question?.allowsFreeform === false
    && options.length === 2 && options.some((option) => option.value === "deny")
    && options.every((option) => !option.description && !option.preview)
    ? options
    : null;

  const answered = answeredQuestionCount(questions, picksById, effectiveNotes);
  const canProceed = answerState(picks, note) !== "EMPTY";
  const canSend = questions.length > 1 ? answered === questions.length : canProceed;
  const loneTypedReply = isLoneTypedReply({ picks, note, totalAnswered: answered, totalQuestions: questions.length });

  /* Select MARKS. It never advances — the note field is right below it, and
     yanking the card away mid-thought is the behaviour being deleted. */
  const toggle = useCallback((value: string) => {
    if (!question) return;
    setPicks((prev) => {
      const current = ownQuestionValue(prev, question.id) ?? [];
      if (question.multiSelect) {
        return {
          ...prev,
          [question.id]: current.includes(value)
            ? current.filter((entry) => entry !== value)
            : [...current, value],
        };
      }
      return { ...prev, [question.id]: current.includes(value) ? [] : [value] };
    });
  }, [question]);

  const submit = useCallback(() => {
    onSubmit(buildAnswers(questions, picksById, effectiveNotes));
  }, [effectiveNotes, onSubmit, picksById, questions]);
  const submitLoneReply = useCallback(() => {
    if (!question) return;
    onSubmit(loneTypedReplyAnswers(questions, question.id, note));
  }, [note, onSubmit, question, questions]);

  /* Paging is the one place the host-owned answer has to be moved by hand:
     stash what the shared editor holds under the question being left, then hand
     it whatever the question being entered had. Without this the single editor
     would carry one answer across every page of a multi-question request. */
  const goToPage = useCallback((index: number) => {
    const target = Math.min(Math.max(index, 0), Math.max(questions.length - 1, 0));
    setOpenPreview(null);
    if (target === safePage) return;
    if (question && richAnswerActive) {
      setNotes((prev) => ({ ...prev, [question.id]: answerValue ?? "" }));
    }
    const next = questions[target];
    // Hand the shared editor the destination's own answer — and EMPTY it when
    // the destination has no editor at all. A secret or option-only page does
    // not render the rich editor, so skipping this left the previous page's
    // answer sitting in the host draft, where it would resurface as an ordinary
    // prompt once the card went away.
    onAnswerValueChange?.(
      next && isRichQuestion(next) ? ownQuestionValue(notesById, next.id) ?? "" : "",
    );
    setPage(target);
  }, [answerValue, isRichQuestion, notesById, onAnswerValueChange, question, questions, richAnswerActive, safePage]);

  const advance = useCallback(() => {
    if (!isLast) {
      goToPage(safePage + 1);
      return;
    }
    if (canSend) submit();
  }, [canSend, goToPage, isLast, safePage, submit]);

  /* Whether the list has more below the fold, and how many rows fall fully
     under it. Measured, not guessed, so a short list gets no false affordance —
     and rendered on its own line rather than floating, so the count can never
     cover a row the user meant to click. */
  const optionsRef = useRef<HTMLDivElement | null>(null);
  const [optionsNode, setOptionsNode] = useState<HTMLDivElement | null>(null);
  const [hiddenBelow, setHiddenBelow] = useState(0);
  const attachOptions = useCallback((node: HTMLDivElement | null) => {
    optionsRef.current = node;
    setOptionsNode(node);
  }, []);
  // An effect rather than work inside the ref callback: the callback's teardown
  // call passes `null`, so anything registered against the old node has to be
  // torn down from a closure that still holds it. Registering there once leaked
  // a live ResizeObserver and scroll listener per resolved question, each still
  // calling setState on an unmounted tree.
  useEffect(() => {
    if (!optionsNode || typeof window === "undefined") return;
    const check = () => {
      const fold = optionsNode.getBoundingClientRect().bottom;
      const rows = [...optionsNode.querySelectorAll("[data-ask-question-option-row]")];
      setHiddenBelow(rows.filter((row) => row.getBoundingClientRect().top >= fold - 4).length);
    };
    check();
    optionsNode.addEventListener("scroll", check, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    observer?.observe(optionsNode);
    return () => {
      optionsNode.removeEventListener("scroll", check);
      observer?.disconnect();
    };
  }, [optionsNode, options, question?.id]);

  const previewable = options.filter((option) => option.preview);
  const canCompare = previewable.length >= 2;
  const comparePair = comparing ? previewable.slice(0, 2) : [];

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (responding) return;
    const target = event.target as HTMLElement | null;
    // `textarea` and `isContentEditable` both count: the free-text answer is a
    // textarea when this card stands alone and the composer's contentEditable
    // editor when it is hosted by one. Without covering both, the card steals
    // the digits of a typed answer as option shortcuts and handles Enter a
    // second time after the field already did.
    const tagName = target?.tagName?.toLowerCase();
    // `closest`, not just `isContentEditable`: the event target inside a rich
    // editor is routinely a descendant element, and `isContentEditable` is an
    // inherited computed flag that not every environment implements. The
    // explicit `="true"` matters — chips are `contenteditable="false"`, and a
    // bare attribute selector would count a click on one as being in a field.
    const inField = tagName === "input"
      || tagName === "textarea"
      || target?.isContentEditable === true
      || Boolean(target?.closest?.("[contenteditable='true']"));
    if (event.key === "Escape") {
      event.preventDefault();
      onDecline();
      return;
    }
    if (answerButtons) return;
    if (!inField && /^[1-9]$/.test(event.key)) {
      const option = options[Number(event.key) - 1];
      if (option) {
        event.preventDefault();
        toggle(option.value);
      }
      return;
    }
    if (!inField && questions.length > 1 && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      goToPage(event.key === "ArrowRight" ? safePage + 1 : safePage - 1);
      return;
    }
    // `!inField` is load-bearing, not symmetry with the branches above: the note
    // input handles its own Enter, and `preventDefault` does not stop
    // propagation — without this guard the same keystroke advances twice and
    // sends two `chat.respondToInput` for one itemId (Codex answers the second
    // with "That request is no longer active"; OpenCode throws).
    if (event.key === "Enter" && !event.shiftKey && !inField) {
      event.preventDefault();
      if (isLast ? canSend : canProceed) advance();
    }
  };

  if (!question) return null;

  // A scout's own card wears its face and name, not the app's.
  const askerMark = scoutName
    ? <CtoAvatar look={scoutLook} state="idle" size={22} />
    : <ProviderLogo family={request.source} size={10} />;
  const askerLabel = scoutName
    ? `${scoutName} ${request.blocking === false ? "has a question" : "asks"}`
    : pendingInputHeaderLabel(request.source, request.kind, { blocking: request.blocking });

  /* FOLDED. The gate is still open and still blocking — it has just collapsed
     to one line so the transcript gets the screen back. Deliberately NOT a
     dismiss: `×` declines, this only hides. */
  if (folded) {
    const { label, text } = foldedSummary(question, safePage);
    return (
      <div data-testid="ask-question-composer-folded" className="px-1 py-0.5">
        <button
          type="button"
          onClick={() => setFolded(false)}
          className="grid w-full grid-cols-[17px_minmax(0,1fr)_auto_auto] items-center gap-2.5 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-fg/[0.03]"
        >
          <span className={cn("inline-flex h-[17px] w-[17px] items-center justify-center rounded-full", !scoutName && "bg-[color:color-mix(in_srgb,var(--chat-accent)_16%,transparent)]")}>
            {askerMark}
          </span>
          <span className="min-w-0 truncate text-[length:calc(var(--chat-font-size)*12.5/14)] text-fg/62">
            <b className="font-medium text-fg/90">{label}</b> — {text}
          </span>
          <span
            className={cn(
              "whitespace-nowrap rounded-full border px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] font-medium",
              "border-[color:color-mix(in_srgb,var(--chat-accent)_32%,transparent)]",
              ACCENT_TEXT,
            )}
          >
            {questions.length > 1 ? `${answered}/${questions.length}` : "Answer"}
          </span>
          <CaretUp size={11} weight="bold" className="text-fg/26" />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={setRootNode}
      role="group"
      aria-label={askerLabel}
      data-testid="ask-question-composer"
      onKeyDown={onKeyDown}
      /* The footer advertises "1-9 pick · ↵ send · esc decline", but the
         handler is on THIS element: unless focus was already inside the card,
         every one of those keystrokes went to whatever had focus instead —
         usually the chat composer. A click anywhere on the card that is not
         itself a control arms the shortcuts, which is the gesture a user
         reaching for "1" has already made. Focus is never taken on its own:
         stealing it from a composer mid-sentence would be the worse bug. */
      tabIndex={-1}
      onMouseDown={(event) => {
        const target = event.target as HTMLElement | null;
        if (!target) return;
        if (target.closest("button, a, input, textarea, select, [contenteditable='true']")) return;
        event.currentTarget.focus({ preventScroll: true });
      }}
      /* The one structural use of accent: a hairline top edge saying "you are
         in answer mode". Not a glow, not a fill. */
      className="border-t-[1.5px] border-[color:color-mix(in_srgb,var(--chat-accent)_30%,transparent)] outline-none"
    >
      <div className="flex items-center gap-2.5 px-3.5 pt-3">
        <span className={cn("inline-flex flex-none items-center justify-center rounded-full", scoutName ? "h-[22px] w-[22px]" : "h-[17px] w-[17px] bg-[color:color-mix(in_srgb,var(--chat-accent)_16%,transparent)]")}>
          {askerMark}
        </span>
        <span className={scoutName
          ? "min-w-0 truncate text-[length:calc(var(--chat-font-size)*12.5/14)] font-medium text-fg/75"
          : cn("font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-bold uppercase tracking-[0.15em]", ACCENT_TEXT)}>
          {askerLabel}
        </span>
        <span className="flex-1" />
        {questions.length > 1 ? (
          <span role="tablist" aria-label="Questions" className="flex items-center gap-1.5">
            {questions.map((entry, index) => {
              const entryAnswered = isQuestionAnswered(
                ownQuestionValue(picksById, entry.id) ?? [],
                ownQuestionValue(effectiveNotes, entry.id) ?? "",
              );
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={index === safePage}
                  aria-label={`Question ${index + 1}: ${entry.header ?? entry.question}`}
                  title={entry.header ?? entry.question}
                  data-testid={`ask-question-dot-${entry.id}`}
                  onClick={() => goToPage(index)}
                  className={cn(
                    "h-[5px] w-[5px] rounded-full transition-transform hover:scale-[1.35]",
                    index === safePage
                      ? "bg-[color:var(--chat-accent)]"
                      : entryAnswered
                        ? "bg-emerald-300"
                        : "bg-fg/26",
                  )}
                />
              );
            })}
          </span>
        ) : null}
        <button
          type="button"
          title="Minimize — keeps the question open so you can scroll the chat"
          aria-label="Minimize question"
          data-testid="ask-question-minimize"
          onClick={() => setFolded(true)}
          className="rounded px-1 py-0.5 text-fg/26 transition-colors hover:bg-fg/[0.05] hover:text-fg/62"
        >
          <CaretDown size={13} weight="bold" />
        </button>
        <button
          type="button"
          title={onDismiss ? "Dismiss without answering" : "Decline"}
          aria-label={onDismiss ? "Dismiss question" : "Decline question"}
          disabled={responding}
          data-testid={onDismiss ? "ask-question-dismiss-x" : "ask-question-decline-x"}
          onClick={onDismiss ?? onDecline}
          className="rounded px-1 py-0.5 text-fg/26 transition-colors hover:bg-fg/[0.05] hover:text-fg/62 disabled:pointer-events-none disabled:opacity-40"
        >
          <X size={13} weight="bold" />
        </button>
      </div>

      {question.header && !(answerButtons && scoutName) ? (
        <div className="px-3.5 pt-3 font-mono text-[length:calc(var(--chat-font-size)*9.5/14)] font-bold uppercase tracking-[0.17em] text-fg/26">
          {question.header}
        </div>
      ) : null}
      <div className="px-3.5 pb-3 pt-1.5 text-[length:calc(var(--chat-font-size)*15/14)] font-semibold leading-[1.42] tracking-[-0.008em] text-fg/92">
        {question.question}
      </div>
      {/* The request-level description renders only when it adds something the
          question text does not already say. */}
      {request.description && !questions.some((entry) => entry.question.trim() === request.description?.trim()) ? (
        <div className="-mt-1.5 px-3.5 pb-3 text-[length:calc(var(--chat-font-size)*12.5/14)] leading-[1.55] text-fg/62">
          {request.description}
        </div>
      ) : null}
      {question.impact ? (
        /* Pre-line: an impact may list its items one per line (the lanes whose work isn't on GitHub). */
        <div data-testid="ask-question-impact" className="-mt-1.5 whitespace-pre-line px-3.5 pb-2.5 text-[length:calc(var(--chat-font-size)*11.5/14)] leading-relaxed text-fg/55">
          {question.impact}
        </div>
      ) : null}
      {question.defaultAssumption ? (
        <div data-testid="ask-question-default-assumption" className="-mt-1 px-3.5 pb-2.5 text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/40">
          Default: {question.defaultAssumption}
        </div>
      ) : null}
      {question.multiSelect ? (
        <div className={cn("mx-3.5 mb-2.5 inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] font-medium text-fg/40", HAIRLINE)}>
          <ListChecks size={10} weight="bold" /> Pick all that apply
        </div>
      ) : null}

      {answerButtons ? (
        <div className="flex items-center justify-between gap-2 px-3.5 pb-3 pt-1">
          {request.providerMetadata?.[ADE_CLOUD_APPROVAL_METADATA_KEY] === true ? (
            <button
              type="button"
              data-testid="ask-question-cloud-limits-link"
              onClick={() => navigateToAppTarget({ kind: "settings", entryId: "integrations.ade-cloud-agent-limits" })}
              className="text-[length:calc(var(--chat-font-size)*11.5/14)] font-medium text-fg/45 underline decoration-fg/25 underline-offset-2 transition-colors hover:text-fg/80 hover:decoration-fg/60"
            >
              What agents may do
            </button>
          ) : <span />}
          <div className="flex justify-end gap-2">
          {[...answerButtons].sort((a, b) => Number(b.value === "deny") - Number(a.value === "deny")).map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={responding}
              data-testid={`ask-question-answer-${option.value}`}
              onClick={() => onSubmit(buildAnswers(questions, { [question.id]: [option.value] }, {}))}
              className={cn(
                "rounded-lg px-3.5 py-1.5 text-[length:calc(var(--chat-font-size)*12.5/14)] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40",
                option.value === "deny"
                  ? "text-fg/70 hover:bg-fg/[0.06] hover:text-fg/90"
                  : "bg-[color:color-mix(in_srgb,var(--chat-accent)_92%,black_8%)] text-black hover:bg-[color:var(--chat-accent)]",
              )}
            >
              {option.label}
            </button>
          ))}
          </div>
        </div>
      ) : (
        <>
          <div className={cn("border-t", HAIRLINE)}>
            <div
              data-testid={`ask-question-options-viewport-${question.id}`}
              className="flex flex-col overflow-hidden"
              /* Natural height avoids a blank reserved preview well. Explicitly
                 opened previews may grow this region once, up to the invariant
                 surface-derived cap; genuinely long content scrolls inside it. */
              style={{ maxHeight: optionsMaxHeight }}
            >
              {/* Only this region scrolls. Note row and footer stay pinned below it. */}
              <div
                ref={attachOptions}
                role={question.multiSelect ? "group" : "radiogroup"}
                aria-label={question.question}
                data-testid={`ask-question-options-${question.id}`}
                className="min-h-0 flex-auto overflow-y-auto overscroll-contain"
              >
                {options.map((option, index) => (
                  <OptionRow
                    key={option.value}
                    index={index}
                    option={option}
                    questionId={question.id}
                    multi={question.multiSelect === true}
                    checked={picks.includes(option.value)}
                    expanded={openPreview === option.value && !comparing}
                    disabled={responding}
                    onToggle={() => toggle(option.value)}
                    onTogglePreview={() => setOpenPreview((prev) => (prev === option.value ? null : option.value))}
                  />
                ))}
                {comparing && comparePair.length === 2 ? (
                  <div
                    data-testid="ask-question-compare"
                    className={cn("m-3 ml-[50px] grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-[color:color-mix(in_srgb,white_6.5%,transparent)]", HAIRLINE)}
                  >
                    {comparePair.map((option) => (
                      <div key={option.value} className="min-w-0 bg-black/[0.28]">
                        <div className={cn("truncate border-b px-2.5 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-bold uppercase tracking-[0.13em] text-fg/26", HAIRLINE)}>
                          {option.label}
                        </div>
                        <div className="max-h-[140px] overflow-auto px-2.5 py-2">
                          <QuestionOptionPreview preview={option.preview ?? ""} previewFormat={option.previewFormat} />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              {hiddenBelow > 0 ? (
                <button
                  type="button"
                  data-testid="ask-question-more-options"
                  onClick={() => optionsRef.current?.scrollBy({
                    top: optionsRef.current.clientHeight - 40,
                    behavior: "smooth",
                  })}
                  className={cn("block w-full flex-none border-t py-1.5 pl-[50px] pr-3.5 text-left font-mono text-[length:calc(var(--chat-font-size)*9.5/14)] font-bold uppercase tracking-[0.14em] text-fg/26 transition-colors hover:bg-fg/[0.03] hover:text-fg/62", HAIRLINE)}
                >
                  ⌄ {hiddenBelow} more {hiddenBelow === 1 ? "option" : "options"}
                </button>
              ) : null}
            </div>

            {question.allowsFreeform !== false ? (
              <div className={cn("grid grid-cols-[26px_minmax(0,1fr)_auto] items-start gap-2.5 border-t px-3.5 py-1", HAIRLINE)}>
                <PencilSimple size={12} weight="regular" className="mt-[11px] justify-self-end text-fg/26" />
                {richAnswerActive ? (
                /* The composer's editor, not a copy of it. Everything the main
                   prompt box can do — @-mentions, PR chips, smart links, pasted
                   images, dropped files — works here because it is literally the
                   same editor, re-homed for as long as the question blocks. */
                <div data-testid={`ask-question-rich-answer-${question.id}`} className="min-w-0 py-1">
                  {renderAnswerEditor!({
                    placeholder: notePlaceholder({
                      hasOptions: options.length > 0,
                      picks,
                      multi: question.multiSelect === true,
                    }),
                    onSubmitAnswer: () => {
                      if (responding) return;
                      if (isLast ? canSend : canProceed) advance();
                    },
                  })}
                </div>
                ) : question.isSecret ? (
                <input
                  type="password"
                  value={note}
                  disabled={responding}
                  data-testid={`ask-question-note-${question.id}`}
                  /* The field has two jobs and the placeholder says which one is
                     live: an ANSWER when nothing is picked, a QUALIFIER once
                     something is. No disabled state, no mode switch. */
                  placeholder={notePlaceholder({
                    hasOptions: options.length > 0,
                    picks,
                    multi: question.multiSelect === true,
                  })}
                  onChange={(event) => setNotes((prev) => ({ ...prev, [question.id]: event.target.value }))}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (isLast ? canSend : canProceed) advance();
                  }}
                  className="w-full bg-transparent py-2.5 text-[length:calc(var(--chat-font-size)*12.5/14)] text-fg/85 outline-none placeholder:text-fg/26"
                />
                ) : (
                /* A textarea, not an input: an answer is regularly a paragraph, a
                   pasted stack trace, or a short list, and a single-line field
                   silently swallowed every newline. Enter still sends, so the
                   common one-line answer is unchanged; Shift+Enter adds a line. */
                <textarea
                  // Keyed per question: without it the inline height set while
                  // answering question N carries into question N+1, and a note
                  // restored by navigating back renders at one row until edited.
                  key={`note-${question.id}`}
                  ref={(node) => {
                    if (!node) return;
                    node.style.height = "auto";
                    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
                  }}
                  rows={1}
                  value={note}
                  disabled={responding}
                  data-testid={`ask-question-note-${question.id}`}
                  placeholder={notePlaceholder({
                    hasOptions: options.length > 0,
                    picks,
                    multi: question.multiSelect === true,
                  })}
                  onChange={(event) => {
                    setNotes((prev) => ({ ...prev, [question.id]: event.target.value }));
                    const node = event.currentTarget;
                    node.style.height = "auto";
                    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
                  }}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if (event.key !== "Enter" || event.shiftKey) return;
                    event.preventDefault();
                    if (isLast ? canSend : canProceed) advance();
                  }}
                  className="w-full resize-none bg-transparent py-2.5 text-[length:calc(var(--chat-font-size)*12.5/14)] leading-[1.5] text-fg/85 outline-none placeholder:text-fg/26"
                />
                )}
                {/* A pending question locks TEXT, not files. Attaching while you
                    answer is the one moment you most want it — the agent just
                    asked which of two screenshots to use — and the files ride the
                    next turn, because no provider adapter carries one inside an
                    answer. The secret field keeps its own bare row: a password
                    prompt has nothing to attach. */}
                {onAttachFiles && !question.isSecret ? (
                  <button
                    type="button"
                    data-testid="ask-question-attach"
                    disabled={responding || attachDisabled}
                    title={attachBlockedReason ?? "Attach a file — it rides your next message"}
                    aria-label="Attach a file"
                    onClick={onAttachFiles}
                    className="mt-[7px] inline-flex h-6 w-6 items-center justify-center rounded-lg text-fg/26 transition-colors hover:bg-fg/[0.05] hover:text-fg/62 disabled:pointer-events-none disabled:opacity-40"
                  >
                    <Paperclip size={13} weight="bold" />
                  </button>
                ) : <span />}
              </div>
            ) : null}
          </div>

          <div className={cn("flex items-center gap-2.5 border-t px-3 py-2.5", HAIRLINE)}>
            <button
              type="button"
              disabled={responding}
              data-testid="ask-question-decline"
              onClick={onDecline}
              className="rounded-lg px-3 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-bold uppercase tracking-[0.11em] text-fg/40 transition-colors hover:bg-fg/[0.05] hover:text-fg/62 disabled:pointer-events-none disabled:opacity-40"
            >
              Decline
            </button>
            {canCompare ? (
              <button
                type="button"
                disabled={responding}
                data-testid="ask-question-compare-toggle"
                onClick={() => setComparing((prev) => !prev)}
                className="rounded-lg px-3 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-bold uppercase tracking-[0.11em] text-fg/40 transition-colors hover:bg-fg/[0.05] hover:text-fg/62 disabled:pointer-events-none disabled:opacity-40"
              >
                {comparing ? "⇄ Single" : "⇄ Compare"}
              </button>
            ) : null}
            {request.providerMetadata?.[ADE_CLOUD_APPROVAL_METADATA_KEY] === true ? (
              <button
                type="button"
                data-testid="ask-question-cloud-limits-link"
                onClick={() => navigateToAppTarget({ kind: "settings", entryId: "integrations.ade-cloud-agent-limits" })}
                className="text-[length:calc(var(--chat-font-size)*11/14)] font-medium text-fg/45 underline decoration-fg/25 underline-offset-2 transition-colors hover:text-fg/80 hover:decoration-fg/60"
              >
                What agents may do
              </button>
            ) : null}
            <span className="flex-1" />
            <span className="hidden font-mono text-[length:calc(var(--chat-font-size)*10/14)] tracking-[0.04em] text-fg/26 sm:inline">
              <kbd className="text-fg/40">1-9</kbd> pick · <kbd className="text-fg/40">↵</kbd> {isLast ? "send" : "next"} · <kbd className="text-fg/40">esc</kbd> decline
            </span>
            {questions.length > 1 ? (
              <span className="font-mono text-[length:calc(var(--chat-font-size)*10/14)] tracking-[0.1em] text-fg/26">
                {safePage + 1} / {questions.length}
              </span>
            ) : null}
            {loneTypedReply ? (
              <button
                type="button"
                disabled={responding}
                data-testid="ask-question-send-reply"
                title="Send just this reply; the other questions stay unanswered"
                onClick={submitLoneReply}
                className="rounded-lg px-3 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-bold uppercase tracking-[0.11em] text-fg/62 transition-colors hover:bg-fg/[0.05] hover:text-fg/85 disabled:pointer-events-none disabled:opacity-40"
              >
                Send note
              </button>
            ) : null}
            <button
              type="button"
              disabled={responding || (isLast ? !canSend : !canProceed)}
              data-testid="ask-question-send"
              onClick={advance}
              className={cn(
                "rounded-lg px-3 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-medium transition-colors",
                "bg-[color:color-mix(in_srgb,var(--chat-accent)_92%,black_8%)] text-black",
                "hover:bg-[color:var(--chat-accent)]",
                "disabled:pointer-events-none disabled:bg-fg/[0.055] disabled:text-fg/26",
              )}
            >
              {responding ? "Sending…" : sendLabel({
                picks,
                note,
                isLast,
                totalAnswered: answered,
                totalQuestions: questions.length,
              })}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
