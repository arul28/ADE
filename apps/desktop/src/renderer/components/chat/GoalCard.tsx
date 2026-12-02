import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircle, Pause, PencilSimple, Play, Plus, Target, WarningCircle, X } from "@phosphor-icons/react";
import { normalizeGoalObjective, type ChatGoal } from "../../../shared/chatGoals";
import type { GoalControls } from "../../../shared/providerCapabilities";
import { BRAND } from "../../../shared/brand";
import { isImeComposing } from "../../lib/imeComposition";
import { cn } from "../ui/cn";

const OBJECTIVE_MAX_CHARS = 4000;

/**
 * The one goal card, for every provider whose profile has goals. The card is
 * the concept (`ChatGoal`); the profile row (`GoalControls`) decides which
 * controls show, so nothing here names a provider. A control whose handler is
 * absent is hidden; a provider with no goals gets no card at all.
 */
export type GoalCardProps = {
  /** The goal in force, or null (then only "Set a goal" shows, when `onSet` is given). */
  goal: ChatGoal | null;
  /** The provider's goal row; null renders the goal read-only. */
  controls: GoalControls | null;
  /** "Grok", "Claude": named in the lock and status-not-reported lines. */
  providerLabel: string;
  /** A turn is running and this provider takes goal changes between turns. */
  locked?: boolean;
  /** Pause, resume and clear are locked too (default: as `locked`); false when the provider takes them during a turn. */
  controlsLocked?: boolean;
  /** A change is on its way to the chat's machine. */
  pending?: boolean;
  onSet?: (objective: string) => void;
  onEdit?: (objective: string) => void;
  onPause?: () => void;
  onResume?: () => void;
  onClear?: () => void;
  /** Marking it reached or blocked by hand (profile `markOutcome`). */
  onMarkOutcome?: (outcome: "reached" | "blocked") => void;
};

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M tokens`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k tokens`;
  return `${Math.round(value)} tokens`;
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const remainder = Math.round(seconds % 60);
    return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function statusTag(goal: ChatGoal): { label: string; tone?: "ok" | "warn" | "crit" | "accent" } {
  const providerWord = goal.providerStatus?.replace(/_/g, " ").trim();
  switch (goal.status) {
    case "reached":
      return { label: "reached", tone: "ok" };
    case "blocked":
      return { label: "blocked", tone: "crit" };
    case "paused":
      return { label: providerWord && /limit/i.test(providerWord) ? providerWord : "paused" };
    default:
      // A provider that reports nothing back: the goal was sent, not confirmed.
      return goal.statusReported ? { label: "active", tone: "warn" } : { label: "sent" };
  }
}

/** The facts a provider reports beside the goal, as plain words. Never invented. */
function goalFacts(goal: ChatGoal): string[] {
  const facts: string[] = [];
  if (typeof goal.percentComplete === "number" && goal.percentComplete > 0) {
    facts.push(`${Math.round(goal.percentComplete)}% done`);
  }
  if (typeof goal.checks === "number" && goal.checks > 0) {
    facts.push(goal.checks === 1 ? "1 check" : `${goal.checks} checks`);
  }
  if (typeof goal.tokensUsed === "number" && goal.tokensUsed > 0) facts.push(formatTokens(goal.tokensUsed));
  if (typeof goal.timeUsedSeconds === "number" && goal.timeUsedSeconds > 0) facts.push(formatElapsed(goal.timeUsedSeconds));
  return facts;
}

function IconButton({
  label,
  title,
  onClick,
  disabled,
  danger = false,
  children,
}: {
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      // Keep a textarea's blur from saving when the click is on a control.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
      className={cn(
        "flex h-5 w-5 items-center justify-center rounded-sm text-fg/40 transition-colors",
        "hover:bg-fg/[0.06] disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent",
        danger ? "hover:text-rose-200/85" : "hover:text-fg/80",
      )}
    >
      {children}
    </button>
  );
}

function ObjectiveEditor({
  initial,
  label,
  disabled,
  onSave,
  onCancel,
}: {
  initial: string;
  label: string;
  disabled: boolean;
  onSave: (objective: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Set once the editor is done (saved, or Escape): the blur closing fires
  // must not save again.
  const doneRef = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const save = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    const next = normalizeGoalObjective(draft);
    if (next && next !== initial) onSave(next);
    else onCancel();
  };
  return (
    <>
      <textarea
        ref={ref}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
        disabled={disabled}
        maxLength={OBJECTIVE_MAX_CHARS}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            doneRef.current = true;
            onCancel();
          }
        }}
        rows={2}
        placeholder="Done when…"
        aria-label={label}
        className="block w-full resize-none rounded-md bg-fg/[0.04] px-2 py-1 font-sans text-[12.5px] leading-5 text-fg/85 outline-none ring-1 ring-inset ring-fg/[0.08] placeholder:text-fg/30 focus:ring-amber-300/35"
      />
      <div className="mt-1 font-sans text-[10px] leading-4 text-fg/35">Enter to save · Esc to cancel</div>
    </>
  );
}

export function GoalCard({
  goal,
  controls,
  providerLabel,
  locked = false,
  controlsLocked = locked,
  pending = false,
  onSet,
  onEdit,
  onPause,
  onResume,
  onClear,
  onMarkOutcome,
}: GoalCardProps) {
  const objective = goal?.objective.trim() ?? "";
  const [editing, setEditing] = useState(false);
  // A turn starting or a change in flight closes the editor without saving.
  useEffect(() => {
    if (locked || pending) setEditing(false);
  }, [locked, pending]);
  // A goal that arrives (or goes) while the setter is open closes it.
  useEffect(() => {
    setEditing(false);
  }, [objective]);

  const busy = locked || pending;
  const controlsBusy = controlsLocked || pending;
  const lockedTitle = `${providerLabel} takes goal changes between turns`;
  const titleFor = (label: string) => (locked ? lockedTitle : label);
  const controlTitleFor = (label: string) => (controlsLocked ? lockedTitle : label);

  if (!goal || !objective) {
    if (!controls || !onSet) return null;
    return (
      <section className="pb-2.5" data-testid="chat-goal-card">
        {editing ? (
          <div className="px-3.5 pt-2.5">
            <ObjectiveEditor
              initial=""
              label="New goal"
              disabled={busy}
              onSave={(next) => {
                setEditing(false);
                onSet(next);
              }}
              onCancel={() => setEditing(false)}
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            disabled={busy}
            title={titleFor(`Give ${providerLabel} a goal to keep working toward`)}
            className="mx-2 mt-1.5 flex w-[calc(100%-1rem)] items-center gap-1.5 rounded-md px-1.5 py-1 text-left font-sans text-[11.5px] text-fg/45 transition-colors hover:bg-fg/[0.04] hover:text-fg/75 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <Plus aria-hidden size={11} weight="bold" className="shrink-0 text-amber-300/70" />
            Set a goal
          </button>
        )}
      </section>
    );
  }

  const tag = statusTag(goal);
  const facts = goalFacts(goal);
  const detail = goal.currentWork?.trim() || goal.lastReason?.trim() || null;
  const canEdit = Boolean(controls?.edit && onEdit);
  const canPauseResume = Boolean(controls?.pauseResume);
  const finished = goal.status === "reached";
  const showPause = canPauseResume && onPause && goal.status === "active";
  const showResume = canPauseResume && onResume && (goal.status === "paused" || goal.status === "blocked");
  const showOutcome = Boolean(controls?.markOutcome && onMarkOutcome) && !finished;

  // Laid out like the drawer's other sections (Tasks, Schedule): an uppercase
  // header with the status, then the objective. Controls show on hover.
  return (
    <section className={cn("group pb-2.5", pending && "opacity-75")} data-testid="chat-goal-card">
      <div className="flex items-center gap-1.5 px-3.5 pb-1 pt-2.5">
        <Target aria-hidden size={12} weight="bold" className="shrink-0 text-amber-300/75" />
        <span className="font-sans text-[10px] font-medium uppercase tracking-[0.06em] text-fg/45">Goal</span>
        <span className="kit-tag ml-1" data-tone={tag.tone}>{pending ? "updating" : tag.label}</span>
        {!editing ? (
          <span className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            {showPause ? (
              <IconButton label="Pause goal" title={controlTitleFor("Pause goal")} onClick={() => onPause?.()} disabled={controlsBusy}>
                <Pause aria-hidden size={10} weight="fill" />
              </IconButton>
            ) : null}
            {showResume ? (
              <IconButton label="Resume goal" title={controlTitleFor("Resume goal")} onClick={() => onResume?.()} disabled={controlsBusy}>
                <Play aria-hidden size={10} weight="fill" />
              </IconButton>
            ) : null}
            {showOutcome && goal.status !== "blocked" ? (
              <IconButton label="Mark goal blocked" title={titleFor("Mark blocked")} onClick={() => onMarkOutcome?.("blocked")} disabled={busy}>
                <WarningCircle aria-hidden size={11} />
              </IconButton>
            ) : null}
            {showOutcome ? (
              <IconButton label="Mark goal reached" title={titleFor("Mark reached")} onClick={() => onMarkOutcome?.("reached")} disabled={busy}>
                <CheckCircle aria-hidden size={11} />
              </IconButton>
            ) : null}
            {canEdit ? (
              <IconButton label="Edit goal" title={titleFor("Edit goal")} onClick={() => setEditing(true)} disabled={busy}>
                <PencilSimple aria-hidden size={11} weight="bold" />
              </IconButton>
            ) : null}
            {controls?.clear && onClear ? (
              <IconButton label="Clear goal" title={controlTitleFor("Clear goal")} onClick={onClear} disabled={controlsBusy} danger>
                <X aria-hidden size={11} weight="bold" />
              </IconButton>
            ) : null}
          </span>
        ) : null}
      </div>

      <div className="px-3.5">
        {editing && onEdit ? (
          <ObjectiveEditor
            initial={objective}
            label="Edit goal"
            disabled={busy}
            onSave={(next) => {
              setEditing(false);
              onEdit(next);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <p className={cn("font-sans text-[12.5px] leading-5", finished ? "text-fg/55" : "text-fg/85")}>{objective}</p>
        )}
        {!editing && detail ? (
          <div className="mt-0.5 line-clamp-2 font-sans text-[10.5px] leading-4 text-fg/40" title={detail}>
            {detail}
          </div>
        ) : null}
        {!editing && facts.length ? (
          <div className="kit-num mt-1 text-[10px] leading-4 text-fg/35">{facts.join(" · ")}</div>
        ) : null}
        {!editing && !goal.statusReported ? (
          <div className="mt-1 font-sans text-[10px] leading-4 text-fg/32">
            {controls?.status === "reported"
              ? `${providerLabel} hasn't confirmed this goal yet; this is what ${BRAND.NAME} sent.`
              : `${providerLabel} doesn't report goal status; this is what ${BRAND.NAME} sent.`}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export default GoalCard;
