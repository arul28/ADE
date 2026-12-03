import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, PlugsConnected, X } from "@phosphor-icons/react";
import {
  DEFAULT_LANE_BRANCH_PATTERN,
  LANE_BRANCH_ISSUE_FIELDS,
  LANE_BRANCH_VAR_SOURCES,
  laneBranchPatternProblem,
} from "../../../shared/laneBranchName";
import type {
  LaneBranchFallbackConfig,
  LaneBranchVarConfig,
  LaneBranchVarSource,
} from "../../../shared/types";
import {
  BRANCH_VAR_ISSUE_FIELD_LABEL,
  BRANCH_VAR_SOURCE_HINT,
  BRANCH_VAR_SOURCE_LABEL,
  BRANCH_VAR_TONE_BADGE,
  BRANCH_VAR_TONE_ICON,
  SAMPLE_LANE_NAME,
  branchVarSource,
  branchVarTone,
  type BranchSamplePiece,
} from "../lanes/branchVarDisplay";
import "../lanes/createLaneComposer.css";
import "../lanes/branchVarTones.css";

/** Arrow keys, Home and End move between the buttons of one role in a group, and pick the one they land on. */
function roveButtons(event: KeyboardEvent<HTMLElement>, role: "tab" | "radio") {
  let step = 0;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") step = 1;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") step = -1;
  else if (event.key !== "Home" && event.key !== "End") return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(`button[role="${role}"]:not(:disabled)`));
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  event.preventDefault();
  let index = (current + step + buttons.length) % buttons.length;
  if (event.key === "Home") index = 0;
  if (event.key === "End") index = buttons.length - 1;
  buttons[index]?.focus();
  buttons[index]?.click();
}

/**
 * Settings › Lanes › New lanes › Branch names → Custom: one tab per custom
 * `{variable}` in the pattern, and below it the selected one's source (four
 * cards) beside only the fields that source needs. Nothing here runs code: an
 * agent variable is a sentence for the AI, never a command.
 */
export function BranchVarsEditor({
  names,
  configs,
  selected,
  onSelect,
  onChange,
  disabled,
}: {
  names: string[];
  configs: Record<string, LaneBranchVarConfig>;
  /** The variable shown below the tabs; the first one when null or gone from the pattern. */
  selected: string | null;
  onSelect: (name: string) => void;
  onChange: (name: string, config: LaneBranchVarConfig) => void;
  disabled?: boolean;
}) {
  const active = selected && names.includes(selected) ? selected : names[0];
  if (!active) return null;
  return (
    <div className="kit-panel ade-nl-vars">
      <div className="ade-nl-var-tabs" role="tablist" aria-label="Branch variables" onKeyDown={(event) => roveButtons(event, "tab")}>
        {names.map((name) => {
          const tone = branchVarTone(configs[name]);
          const Icon = BRANCH_VAR_TONE_ICON[tone];
          const isActive = name === active;
          return (
            <button
              key={name}
              type="button"
              role="tab"
              id={`ade-nl-var-tab-${name}`}
              aria-selected={isActive}
              aria-controls="ade-nl-var-panel"
              tabIndex={isActive ? 0 : -1}
              className="ade-nl-var-tab"
              data-bv-tone={tone}
              onClick={() => onSelect(name)}
            >
              <Icon size={12} weight={isActive ? "fill" : "duotone"} aria-hidden />
              <code>{`{${name}}`}</code>
              <span className="ade-nl-var-tab-src">{BRANCH_VAR_TONE_BADGE[tone]}</span>
            </button>
          );
        })}
      </div>
      <BranchVarInspector
        key={active}
        name={active}
        config={configs[active]}
        onChange={(config) => onChange(active, config)}
        disabled={disabled}
      />
    </div>
  );
}

function BranchVarInspector({
  name,
  config,
  onChange,
  disabled,
}: {
  name: string;
  config: LaneBranchVarConfig | undefined;
  onChange: (config: LaneBranchVarConfig) => void;
  disabled?: boolean;
}) {
  const source = branchVarSource(config);
  const current: LaneBranchVarConfig = config ?? { source: "manual" };
  const patch = (next: Partial<LaneBranchVarConfig>) => onChange({ ...current, ...next });
  const pickSource = (next: LaneBranchVarSource) => {
    if (next === source) return;
    // Keep what carries over (default, allowed values); add what the new source needs.
    onChange({
      ...current,
      source: next,
      ...(next === "issue" && !current.issueField ? { issueField: "identifier" as const } : {}),
    });
  };
  const allowedValues = (placeholder: string) => (
    <Field label="Allowed values">
      <AllowedValuesField
        values={current.allowedValues ?? []}
        onChange={(values) => patch({ allowedValues: values.length ? values : undefined })}
        ariaLabel={`Allowed values for {${name}}`}
        placeholder={placeholder}
        disabled={disabled}
      />
    </Field>
  );
  const defaultField = (label: string) => (
    <Field label={label} grow>
      <VarTextField
        value={current.defaultValue ?? ""}
        onChange={(defaultValue) => patch({ defaultValue: defaultValue || undefined })}
        placeholder="Optional"
        ariaLabel={`${label} of {${name}}`}
        disabled={disabled}
      />
    </Field>
  );

  return (
    <div className="ade-nl-var-inspector" role="tabpanel" id="ade-nl-var-panel" aria-labelledby={`ade-nl-var-tab-${name}`}>
      <div
        className="ade-nl-src-grid"
        role="radiogroup"
        aria-label={`Where {${name}} comes from`}
        onKeyDown={(event) => roveButtons(event, "radio")}
      >
        {LANE_BRANCH_VAR_SOURCES.map((option) => {
          const Icon = BRANCH_VAR_TONE_ICON[option];
          const checked = option === source;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              className="ade-nl-src"
              data-active={checked ? "true" : undefined}
              data-bv-tone={option}
              disabled={disabled}
              onClick={() => pickSource(option)}
            >
              <span className="ade-nl-src-icon"><Icon size={13} weight={checked ? "fill" : "duotone"} aria-hidden /></span>
              <span className="ade-nl-src-title">{BRANCH_VAR_SOURCE_LABEL[option]}</span>
              <span className="ade-nl-src-sub">{BRANCH_VAR_SOURCE_HINT[option]}</span>
            </button>
          );
        })}
      </div>

      <div className="ade-nl-var-fields">
        {source === "agent" ? (
          <>
            <Field label="Instruction">
              <textarea
                className="kit-input ade-nl-var-text"
                rows={2}
                value={current.agentInstruction ?? ""}
                onChange={(event) => patch({ agentInstruction: event.target.value })}
                placeholder="Pull the target release version from our Notion roadmap"
                aria-label={`What the AI puts in {${name}}`}
                maxLength={500}
                spellCheck
                disabled={disabled}
              />
            </Field>
            {allowedValues("Any value")}
            <div className="ade-nl-fld-row">
              {defaultField("Default")}
              <button
                type="button"
                className="ade-nl-tools"
                data-bv-tone="tools"
                aria-pressed={current.needsTools === true}
                disabled={disabled}
                title={current.needsTools
                  ? "The lane's agent looks it up with your MCP servers and integrations first."
                  : "A quick AI call fills it from the request, in a second or two. Turn on when the value lives in another tool."}
                onClick={() => patch({ needsTools: current.needsTools ? undefined : true })}
              >
                <PlugsConnected size={12} weight={current.needsTools ? "fill" : "regular"} aria-hidden />
                Uses MCP / integrations
              </button>
            </div>
          </>
        ) : null}

        {source === "manual" ? (
          <>
            {allowedValues("feat, fix, test")}
            {defaultField("Default")}
          </>
        ) : null}

        {source === "fixed" ? (
          <Field label="Value">
            <VarTextField
              value={current.defaultValue ?? ""}
              onChange={(defaultValue) => patch({ defaultValue })}
              placeholder="v1.6.0"
              ariaLabel={`Value of {${name}}`}
              disabled={disabled}
            />
          </Field>
        ) : null}

        {source === "issue" ? (
          <>
            <Field label="Field">
              <div
                className="ade-nl-picks"
                role="radiogroup"
                aria-label={`Issue field for {${name}}`}
                onKeyDown={(event) => roveButtons(event, "radio")}
              >
                {LANE_BRANCH_ISSUE_FIELDS.map((field) => {
                  const checked = (current.issueField ?? "identifier") === field;
                  return (
                    <button
                      key={field}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      className="ade-nl-pick"
                      data-bv-tone="issue"
                      disabled={disabled}
                      onClick={() => patch({ issueField: field })}
                    >
                      {BRANCH_VAR_ISSUE_FIELD_LABEL[field]}
                    </button>
                  );
                })}
              </div>
            </Field>
            {defaultField("If not on the issue")}
          </>
        ) : null}
      </div>
    </div>
  );
}

/** A small label over one control. */
function Field({ label, grow, children }: { label: string; grow?: boolean; children: ReactNode }) {
  return (
    <div className="ade-nl-fld" data-grow={grow ? "true" : undefined}>
      <span className="ade-nl-fld-label">{label}</span>
      {children}
    </div>
  );
}

function VarTextField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <input
      className="kit-input ade-nl-var-input"
      data-size="sm"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-label={ariaLabel}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      maxLength={80}
      disabled={disabled}
    />
  );
}

/** Values as chips; type and press Enter or a comma to add one, Backspace to drop the last. */
function AllowedValuesField({
  values,
  onChange,
  ariaLabel,
  placeholder,
  disabled,
}: {
  values: string[];
  onChange: (values: string[]) => void;
  ariaLabel: string;
  placeholder: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState("");
  const add = (raw: string) => {
    const incoming = raw.split(",").map((entry) => entry.trim()).filter(Boolean);
    if (!incoming.length) return;
    const next = [...values];
    for (const entry of incoming) if (!next.includes(entry)) next.push(entry);
    onChange(next.slice(0, 50));
    setText("");
  };
  return (
    <div className="kit-input ade-nl-chips" data-size="sm" data-disabled={disabled ? "true" : undefined}>
      {values.map((value) => (
        <span key={value} className="kit-tag ade-nl-chip">
          {value}
          <button
            type="button"
            aria-label={`Remove ${value}`}
            disabled={disabled}
            onClick={() => onChange(values.filter((entry) => entry !== value))}
          >
            <X size={9} weight="bold" />
          </button>
        </span>
      ))}
      <input
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          if (next.includes(",")) add(next);
          else setText(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add(text);
          } else if (event.key === "Backspace" && !text && values.length) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => add(text)}
        placeholder={values.length ? "" : placeholder}
        aria-label={ariaLabel}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        maxLength={80}
        disabled={disabled}
      />
    </div>
  );
}

/**
 * The live preview under a custom pattern: `SAMPLE_LANE_NAME` as a branch, each
 * variable tinted by its source (a click opens its tab). With variables, the
 * right end picks what a missing value does; Fallback opens its pattern below.
 */
export function BranchPreviewBar({
  pieces,
  branch,
  selectedVar,
  onPickVar,
  missing,
}: {
  pieces: BranchSamplePiece[];
  /** The whole branch, as one string, for screen readers and the tooltip. */
  branch: string;
  selectedVar: string | null;
  onPickVar: (name: string) => void;
  /** The "If missing" switch; null when the pattern has no variables. */
  missing: {
    fallback: LaneBranchFallbackConfig;
    onChange: (fallback: LaneBranchFallbackConfig) => void;
    omitExample: string;
    fallbackExample: string;
    disabled?: boolean;
  } | null;
}) {
  const fallbackPattern = missing?.fallback.mode === "fallback-pattern" ? missing.fallback.fallbackPattern : null;
  const usesPattern = fallbackPattern !== null;
  return (
    <div className="kit-panel ade-nl-preview">
      <div className="ade-nl-preview-row">
        <span className="ade-nl-preview-from">“{SAMPLE_LANE_NAME}”</span>
        <ArrowRight size={11} className="ade-nl-preview-arrow" aria-hidden />
        <span className="ade-nl-preview-branch" title={branch} aria-label={`Branch: ${branch}`}>
          {pieces.map((piece, index) => {
            if (piece.kind === "text") return <span key={index} className="ade-nl-tok-sep">{piece.text}</span>;
            if (piece.kind !== "var") {
              return <span key={index} className="ade-nl-tok" data-kind={piece.kind}>{piece.text}</span>;
            }
            const Icon = BRANCH_VAR_TONE_ICON[piece.tone];
            return (
              <button
                key={index}
                type="button"
                className="ade-nl-tok"
                data-kind="var"
                data-bv-tone={piece.tone}
                data-selected={piece.name === selectedVar ? "true" : undefined}
                title={`{${piece.name}} · ${BRANCH_VAR_TONE_BADGE[piece.tone]}`}
                aria-label={`{${piece.name}}: ${piece.text}`}
                onClick={() => onPickVar(piece.name)}
              >
                <Icon size={10} weight="fill" aria-hidden />
                {piece.text}
              </button>
            );
          })}
        </span>
        {missing ? (
          <span className="ade-nl-missing">
            If missing
            <span className="kit-seg" data-case="sentence" role="radiogroup" aria-label="If a variable is missing">
              <button
                type="button"
                role="radio"
                aria-checked={!usesPattern}
                disabled={missing.disabled}
                title={`Leave the missing part out: ${missing.omitExample}`}
                onClick={() => { if (usesPattern) missing.onChange({ mode: "omit" }); }}
              >
                Omit
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={usesPattern}
                disabled={missing.disabled}
                title="Use a whole other pattern when a value is missing"
                onClick={() => {
                  if (!usesPattern) {
                    missing.onChange({ mode: "fallback-pattern", fallbackPattern: DEFAULT_LANE_BRANCH_PATTERN });
                  }
                }}
              >
                Fallback
              </button>
            </span>
          </span>
        ) : null}
      </div>
      {missing && fallbackPattern !== null ? (
        <FallbackPatternField
          key={fallbackPattern}
          savedPattern={fallbackPattern}
          onChange={missing.onChange}
          example={missing.fallbackExample}
          disabled={missing.disabled}
        />
      ) : null}
    </div>
  );
}

/** The fallback pattern, saved on Enter or blur; Escape puts the saved one back. */
function FallbackPatternField({
  savedPattern,
  onChange,
  example,
  disabled,
}: {
  savedPattern: string;
  onChange: (fallback: LaneBranchFallbackConfig) => void;
  example: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(savedPattern);
  const [problem, setProblem] = useState<string | null>(null);
  const commit = () => {
    const next = draft.trim();
    if (next === savedPattern) return;
    const invalid = laneBranchPatternProblem(next);
    setProblem(invalid);
    if (!invalid) onChange({ mode: "fallback-pattern", fallbackPattern: next });
  };
  return (
    <div className="ade-nl-preview-fallback">
      <span className="ade-nl-fld-label">Fallback</span>
      <input
        className="kit-input ade-nl-var-input"
        data-size="sm"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setProblem(null);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
          if (event.key === "Escape") {
            setDraft(savedPattern);
            setProblem(null);
          }
        }}
        aria-label="Fallback branch pattern"
        aria-invalid={problem ? true : undefined}
        placeholder={DEFAULT_LANE_BRANCH_PATTERN}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        disabled={disabled}
      />
      <span className={problem ? "ade-nl-warn" : "ade-nl-preview-then"}>
        {problem ?? <><ArrowRight size={10} aria-hidden /> <code className="ade-nl-code">{example}</code></>}
      </span>
    </div>
  );
}
