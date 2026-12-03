/**
 * Shared 3-tier Read / Write / Delete permission controls used by both
 * Composio app pages and Mac native app pages.
 */

import type { ComposioActionPolicy, ComposioReadPolicy } from "../../../../shared/composioConnections";

export function ActionTierControl({
  value,
  disabled,
  onChange,
}: {
  value: ComposioActionPolicy;
  disabled?: boolean;
  onChange: (next: ComposioActionPolicy) => void;
}) {
  return (
    <div className="kit-seg" data-case="sentence" role="group">
      {([
        ["ask", "Ask first"],
        ["auto", "Run automatically"],
        ["off", "Off"],
      ] as const).map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          disabled={disabled}
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function ReadTierControl({
  value,
  disabled,
  onChange,
}: {
  value: ComposioReadPolicy;
  disabled?: boolean;
  onChange: (next: ComposioReadPolicy) => void;
}) {
  return (
    <div className="kit-seg" data-case="sentence" role="group">
      {([
        ["auto", "Run automatically"],
        ["off", "Off"],
      ] as const).map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          disabled={disabled}
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
