import React, { useId, useState } from "react";
import { COLORS, MONO_FONT, SANS_FONT } from "../../lanes/laneDesignTokens";

/**
 * The settings control vocabulary. Before this file, ADE shipped four separate
 * toggle implementations (one in `settingsSectionUi.tsx`, a local one inside
 * `LaneBehaviorSection`, raw checkboxes, and ad-hoc segmented buttons), so two
 * adjacent rows could disagree about what "on" looks like.
 *
 * Every control here is uncontrolled-free and instant: there is no draft state
 * and no Save button anywhere in settings. `onChange` persists immediately and
 * the caller shows a `SavedFlash`.
 */

export function SettingsToggle({
  checked,
  onChange,
  id,
  disabled = false,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  id?: string;
  disabled?: boolean;
  /** Accessible name when the control isn't adjacent to a visible label. */
  label?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      style={{
        position: "relative",
        width: 36,
        height: 20,
        borderRadius: 10,
        border: "none",
        background: checked ? COLORS.accent : COLORS.outlineBorder,
        cursor: disabled ? "not-allowed" : "pointer",
        padding: 0,
        flexShrink: 0,
        opacity: disabled ? 0.5 : 1,
        transition: "background 150ms ease",
      }}
    >
      <span
        style={{
          position: "absolute",
          top: 2,
          left: checked ? 18 : 2,
          width: 16,
          height: 16,
          borderRadius: 8,
          background: checked ? "var(--color-bg)" : COLORS.textMuted,
          transition: "left 150ms ease",
        }}
      />
    </button>
  );
}

/**
 * The settings text field.
 *
 * Four of these were hand-rolled — the budget cap editor, lane templates, the
 * GitHub token box, and secrets — at three different heights (30, 36 and 40),
 * two different fonts, and two different focus treatments, so a form built from
 * two sections looked assembled from two products. `mono` is the one real
 * variation: a path, a command or a token is read character by character and
 * belongs in the monospace face.
 */
export function SettingsTextField({
  value,
  onChange,
  id,
  type = "text",
  placeholder,
  disabled = false,
  readOnly = false,
  ariaLabel,
  /** Paths, commands, tokens — anything read character by character. */
  mono = false,
  /** Fills its container instead of sizing to the default width. */
  fullWidth = true,
  autoFocus = false,
  maxLength,
  spellCheck,
  autoComplete,
  autoCapitalize,
  autoCorrect,
  onKeyDown,
  onBlur,
  style,
}: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  type?: "text" | "password" | "url" | "email";
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  ariaLabel?: string;
  mono?: boolean;
  fullWidth?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  spellCheck?: boolean;
  autoComplete?: string;
  autoCapitalize?: string;
  autoCorrect?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
  style?: React.CSSProperties;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <input
      id={id}
      type={type}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      readOnly={readOnly}
      aria-label={ariaLabel}
      autoFocus={autoFocus}
      maxLength={maxLength}
      spellCheck={spellCheck}
      autoComplete={autoComplete}
      autoCapitalize={autoCapitalize}
      autoCorrect={autoCorrect}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      style={{
        height: 32,
        width: fullWidth ? "100%" : undefined,
        minWidth: 0,
        padding: "0 10px",
        fontFamily: mono ? MONO_FONT : SANS_FONT,
        fontSize: mono ? 11.5 : 12,
        color: COLORS.textPrimary,
        background: COLORS.recessedBg,
        border: `1px solid ${focused ? COLORS.accent : COLORS.outlineBorder}`,
        borderRadius: 8,
        outline: "none",
        opacity: disabled ? 0.5 : 1,
        transition: "border-color 150ms ease, box-shadow 150ms ease",
        boxShadow: focused ? "0 0 0 3px color-mix(in srgb, var(--color-accent) 18%, transparent)" : "none",
        ...style,
      }}
    />
  );
}

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  /** Optional second line — keep it to a few words or the control gets tall. */
  hint?: string;
};

export function SettingsSegmented<T extends string>({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const hasHints = options.some((option) => !!option.hint);
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="ade-settings-segmented"
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => { if (!active) onChange(option.value); }}
            className="ade-settings-segmented-option"
            style={{
              alignItems: hasHints ? "flex-start" : "center",
              minHeight: hasHints ? 40 : 26,
              padding: hasHints ? "5px 12px" : "0 12px",
              cursor: disabled ? "not-allowed" : "pointer",
            }}
          >
            <span>{option.label}</span>
            {option.hint ? (
              <span style={{ fontSize: 10, fontWeight: 400, color: COLORS.textDim }}>{option.hint}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A number field that always shows its real value.
 *
 * Storage's rule inputs used to render an empty box with a placeholder ("No
 * limit", "Never", "Disabled"), so an unset value and a value you couldn't
 * read looked the same. Here the sentinel is rendered as text beside the
 * field, and clearing the field means "use the sentinel".
 *
 * `commitOnBlur` holds what is typed and calls `onChange` only on blur or
 * Enter (Escape drops it), for a value whose in-between digits must never be
 * saved: typing 30 passes through 3.
 */
export function SettingsNumber({
  value,
  onChange,
  id,
  min = 0,
  max,
  step = 1,
  suffix,
  /** Shown when the value equals `sentinelValue` — e.g. "No limit". */
  sentinelLabel,
  sentinelValue = 0,
  disabled = false,
  ariaLabel,
  commitOnBlur = false,
}: {
  value: number;
  onChange: (value: number) => void;
  id?: string;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  sentinelLabel?: string;
  sentinelValue?: number;
  disabled?: boolean;
  ariaLabel?: string;
  commitOnBlur?: boolean;
}) {
  const atSentinel = sentinelLabel != null && value === sentinelValue;
  // Only with `commitOnBlur`: the text typed since the last commit.
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (text: string): number | null => {
    const raw = text.trim();
    if (raw === "") return sentinelValue;
    const next = Number(raw);
    if (!Number.isFinite(next)) return null;
    const clampedLow = Math.max(min, next);
    return max == null ? clampedLow : Math.min(max, clampedLow);
  };
  const commitDraft = () => {
    if (draft == null) return;
    setDraft(null);
    const next = parse(draft);
    if (next != null && next !== value) onChange(next);
  };
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        aria-label={ariaLabel}
        value={draft ?? String(value)}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(event) => {
          if (commitOnBlur) {
            setDraft(event.target.value);
            return;
          }
          const next = parse(event.target.value);
          if (next != null) onChange(next);
        }}
        onBlur={commitOnBlur ? commitDraft : undefined}
        onKeyDown={commitOnBlur ? (event) => {
          if (event.key === "Enter") commitDraft();
          else if (event.key === "Escape") setDraft(null);
        } : undefined}
        style={{
          width: 72,
          height: 30,
          padding: "0 8px",
          fontFamily: SANS_FONT,
          fontSize: 12,
          color: COLORS.textPrimary,
          background: COLORS.recessedBg,
          border: `1px solid ${COLORS.outlineBorder}`,
          borderRadius: 8,
          textAlign: "right",
        }}
      />
      {/* One width for the unit and the "off" word, so a column of these
          fields keeps its boxes lined up whichever word each one shows. */}
      {sentinelLabel != null || suffix ? (
        <span
          style={{
            minWidth: 48,
            fontFamily: SANS_FONT,
            fontSize: 11,
            color: atSentinel ? COLORS.textDim : COLORS.textMuted,
            whiteSpace: "nowrap",
          }}
        >
          {atSentinel ? sentinelLabel : suffix}
        </span>
      ) : null}
    </span>
  );
}

export function SettingsSelect<T extends string>({
  value,
  options,
  onChange,
  id,
  disabled = false,
  ariaLabel,
  style,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  id?: string;
  disabled?: boolean;
  ariaLabel?: string;
  style?: React.CSSProperties;
}) {
  return (
    <select
      id={id}
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as T)}
      className="ade-settings-select"
      style={{
        height: 30,
        minWidth: 128,
        padding: "0 28px 0 10px",
        fontFamily: SANS_FONT,
        fontSize: 12,
        color: COLORS.textPrimary,
        border: `1px solid ${COLORS.outlineBorder}`,
        borderRadius: 8,
        cursor: disabled ? "not-allowed" : "pointer",
        ...style,
      }}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

export function SettingsSlider({
  value,
  onChange,
  min,
  max,
  step = 1,
  id,
  ariaLabel,
  valueLabel,
}: {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  id?: string;
  ariaLabel?: string;
  valueLabel?: string;
}) {
  const fallbackId = useId();
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, minWidth: 200 }}>
      <input
        id={id ?? fallbackId}
        type="range"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="ade-settings-slider"
        style={{
          flex: 1,
          // The filled part of the track, as a percentage for the CSS gradient.
          ["--fill" as string]: `${max > min ? ((value - min) / (max - min)) * 100 : 0}%`,
        } as React.CSSProperties}
      />
      {valueLabel ? (
        <span
          style={{
            fontFamily: SANS_FONT,
            fontSize: 11,
            color: COLORS.textMuted,
            minWidth: 38,
            textAlign: "right",
          }}
        >
          {valueLabel}
        </span>
      ) : null}
    </span>
  );
}
