import { CaretDown, CircleNotch, Sparkle } from "@phosphor-icons/react";
import type { LaneBranchVarConfig } from "../../../shared/types";
import type { CreateLaneMode } from "./CreateLaneDialog";
import { ComposerPopover, PopItem } from "./createLaneComposerChips";
import {
  BRANCH_VAR_TONE_BADGE,
  BRANCH_VAR_TONE_ICON,
  branchVarPlaceholder,
  branchVarTone,
} from "./branchVarDisplay";

/*
 * The New lane dialog's branch variables: a token per custom `{variable}` of
 * the project's branch pattern, and "Auto-fill". The host
 * (`useCreateLaneBranchVars`) owns the values; this file only shows them.
 */

/** One custom `{variable}` of the project's branch pattern, as the dialog shows it. */
export type CreateLaneBranchVarField = {
  name: string;
  config?: LaneBranchVarConfig;
  /** What the field holds: the person's value, or the one the config and issue give. */
  value: string;
  /** True while the value comes from the config or the issue, not the person. */
  auto: boolean;
};

/** The branch pattern's custom variables; null when the pattern has none (nothing shows). */
export type CreateLaneBranchVars = {
  fields: CreateLaneBranchVarField[];
  /** Variables with no value; the branch leaves them out (or uses the fallback). */
  missingVars: string[];
  /** Variables marked required that have no value. */
  requiredMissing: string[];
  onChange: (name: string, value: string) => void;
  /** "Auto-fill": the lane's machine fills the variables with AI. */
  ai: {
    running: boolean;
    error: string | null;
    notes: string | null;
    /** No lane name or issue yet: ask what the lane is for first. */
    needsHint: boolean;
    /** What the person typed there. Kept by the host, so a project switch keeps it. */
    hint: string;
    onHintChange: (hint: string) => void;
    onRun: (hint?: string) => void;
  };
};

/** The open/closed state of one of the strip's popovers, from the dialog's one-at-a-time chip state. */
export type BranchVarPopoverState = { open: boolean; mode: CreateLaneMode; onOpenChange: (next: boolean) => void };

/**
 * The pattern's custom variables as a row of tokens under the branch name,
 * with "Auto-fill" at the end.
 */
export function BranchVarsStrip({
  branchVars,
  popoverFor,
  onClosePopover,
}: {
  branchVars: CreateLaneBranchVars;
  /** One popover open at a time: the dialog keeps which one. */
  popoverFor: (chip: "ai" | `var:${string}`) => BranchVarPopoverState;
  onClosePopover: () => void;
}) {
  return (
    <div className="cl-vars" role="group" aria-label="Branch variables">
      {branchVars.fields.map((field) => (
        <BranchVarToken
          key={field.name}
          field={field}
          required={branchVars.requiredMissing.includes(field.name)}
          onChange={branchVars.onChange}
          popover={popoverFor(`var:${field.name}`)}
          onPicked={onClosePopover}
        />
      ))}
      <AutoFillButton ai={branchVars.ai} popover={popoverFor("ai")} onDone={onClosePopover} />
    </div>
  );
}

/** One line under the variables: Auto-fill's note or failure, else what is still empty. */
export function branchVarsHint(branchVars: CreateLaneBranchVars): string | null {
  if (branchVars.ai.error) return branchVars.ai.error;
  if (branchVars.ai.running) return "Auto-filling…";
  if (branchVars.requiredMissing.length) {
    return `${branchVars.requiredMissing.map((name) => `{${name}}`).join(", ")} ${branchVars.requiredMissing.length === 1 ? "is" : "are"} required.`;
  }
  if (branchVars.ai.notes) return branchVars.ai.notes;
  if (branchVars.missingVars.length) {
    const names = branchVars.missingVars.map((name) => `{${name}}`).join(", ");
    return `${names} ${branchVars.missingVars.length === 1 ? "has" : "have"} no value yet.`;
  }
  return null;
}

/**
 * One `{variable}` as a token in its source's tint: a list of allowed values
 * opens as a one-click menu; any other value is typed in place, and the token
 * grows with it.
 */
function BranchVarToken({
  field,
  required,
  onChange,
  popover,
  onPicked,
}: {
  field: CreateLaneBranchVarField;
  required: boolean;
  onChange: (name: string, value: string) => void;
  popover: BranchVarPopoverState;
  onPicked: () => void;
}) {
  const allowed = field.config?.allowedValues ?? [];
  const tone = branchVarTone(field.config);
  const Icon = BRANCH_VAR_TONE_ICON[tone];
  const label = `{${field.name}}`;
  const title = `${label} · ${BRANCH_VAR_TONE_BADGE[tone]} · ${branchVarPlaceholder(field.config)}`;
  if (allowed.length > 0) {
    const current = allowed.find((value) => value.toLowerCase() === field.value.toLowerCase()) ?? "";
    const pick = (value: string) => {
      onChange(field.name, value);
      onPicked();
    };
    return (
      <ComposerPopover
        {...popover}
        fit="content"
        restoreFocus
        trigger={(
          <button
            type="button"
            className="cl-var"
            data-bv-tone={tone}
            data-auto={field.auto ? "true" : undefined}
            data-tone={required ? "warn" : undefined}
            aria-label={`${label}: ${current || "none"}`}
            title={title}
          >
            <Icon size={11} weight="fill" aria-hidden />
            {current || <span className="cl-var-empty">{field.name}</span>}
            <CaretDown size={9} weight="bold" className="cl-var-caret" aria-hidden />
          </button>
        )}
      >
        <div role="radiogroup" aria-label={label}>
          {allowed.map((value) => (
            <PopItem key={value} radio title={<span className="font-mono">{value}</span>} selected={value === current} onSelect={() => pick(value)} />
          ))}
          {current ? (
            <>
              <div className="cl-pop-rule" />
              <PopItem title="None" muted onSelect={() => pick("")} />
            </>
          ) : null}
        </div>
      </ComposerPopover>
    );
  }
  return (
    <label
      className="cl-var"
      data-bv-tone={tone}
      data-auto={field.auto ? "true" : undefined}
      data-tone={required ? "warn" : undefined}
      title={title}
    >
      <Icon size={11} weight="fill" aria-hidden />
      <input
        value={field.value}
        onChange={(event) => onChange(field.name, event.target.value)}
        placeholder={field.name}
        aria-label={label}
        size={Math.max(3, (field.value || field.name).length)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        maxLength={80}
      />
    </label>
  );
}

/**
 * "Auto-fill": runs at once from the lane name or issue; with neither yet,
 * it first asks in one line what the lane is for.
 */
function AutoFillButton({
  ai,
  popover,
  onDone,
}: {
  ai: CreateLaneBranchVars["ai"];
  popover: BranchVarPopoverState;
  onDone: () => void;
}) {
  const { hint } = ai;
  const run = (text?: string) => {
    onDone();
    ai.onRun(text);
  };
  return (
    <ComposerPopover
      open={popover.open}
      mode={popover.mode}
      fit="content"
      onOpenChange={(next) => {
        if (next && ai.running) return;
        if (next && !ai.needsHint) {
          run();
          return;
        }
        popover.onOpenChange(next);
      }}
      trigger={(
        <button
          type="button"
          className="cl-ai"
          aria-busy={ai.running || undefined}
          disabled={ai.running}
          title="Fill the variables from the lane name, the issue and each variable's instruction"
        >
          {ai.running
            ? <CircleNotch size={11} weight="bold" className="animate-spin motion-reduce:animate-none" />
            : <Sparkle size={11} weight="fill" />}
          {ai.running ? "Filling…" : "Auto-fill"}
        </button>
      )}
    >
      <form
        className="cl-ai-ask"
        onSubmit={(event) => {
          event.preventDefault();
          if (hint.trim()) run(hint);
        }}
      >
        <input
          className="kit-input"
          data-size="sm"
          value={hint}
          onChange={(event) => ai.onHintChange(event.target.value)}
          placeholder="What is this lane for?"
          aria-label="What is this lane for?"
          autoFocus
          spellCheck
        />
        <button type="submit" className="kit-btn kit-btn-primary" data-size="sm" disabled={!hint.trim()}>
          Fill
        </button>
      </form>
    </ComposerPopover>
  );
}
