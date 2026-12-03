/**
 * Shared "Where" machine-scoping picker for connected accounts:
 * - Everywhere (all computers + DAEX Cloud, skipping separate computers)
 * - Custom machine selection (stores `except` when unticking from Everywhere,
 *   or `only` when selecting specific machines — aligned with the Secrets
 *   trust-model contract in `shared/whereScope.ts`).
 */

import { useRef, useState } from "react";
import { Desktop, Cloud, CaretDown, Check } from "@phosphor-icons/react";
import {
  DAEX_CLOUD_WHERE_KEY,
  formatWhereLabel,
  type WhereMachineOption,
  type WhereScope,
} from "../../../../shared/whereScope";
import { AnchoredMenu } from "../../ui/AnchoredMenu";
import { Z_LAYERS } from "../../ui/zLayers";

export function WhereScopePicker({
  value,
  machines,
  disabled,
  onChange,
}: {
  value: WhereScope;
  machines: readonly WhereMachineOption[];
  disabled?: boolean;
  onChange: (next: WhereScope) => void;
}) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const label = formatWhereLabel(value, machines);

  const isIncluded = (key: string): boolean => {
    if (value.mode === "everywhere") return true;
    if (value.mode === "only") return value.machines.includes(key);
    return !value.machines.includes(key);
  };

  const toggleMachine = (key: string) => {
    if (value.mode === "everywhere") {
      // Starting from Everywhere and unticking one stores `except` so newly added machines stay included.
      onChange({ mode: "except", machines: [key] });
      return;
    }
    if (value.mode === "except") {
      const next = value.machines.includes(key)
        ? value.machines.filter((m) => m !== key)
        : [...value.machines, key];
      onChange(next.length === 0 ? { mode: "everywhere", machines: [] } : { mode: "except", machines: next });
      return;
    }
    const next = value.machines.includes(key)
      ? value.machines.filter((m) => m !== key)
      : [...value.machines, key];
    onChange({ mode: "only", machines: next });
  };

  return (
    <div className="ade-where-wrap">
      <button
        ref={chipRef}
        type="button"
        className="ade-where-chip"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Desktop size={12} weight="bold" />
        <span>{label}</span>
        <CaretDown size={11} weight="bold" />
      </button>

      <AnchoredMenu
        open={open}
        anchorRef={chipRef}
        onClose={() => setOpen(false)}
        placement="bottom-end"
        offset={6}
        zIndex={Z_LAYERS.popover}
        className="ade-where-menu"
        role="dialog"
        aria-label="Where this connection is available"
      >
        <div className="ade-where-modes">
          <button
            type="button"
            className="ade-where-mode-btn"
            aria-pressed={value.mode === "everywhere"}
            onClick={() => {
              onChange({ mode: "everywhere", machines: [] });
              setOpen(false);
            }}
          >
            Everywhere
          </button>
          <button
            type="button"
            className="ade-where-mode-btn"
            aria-pressed={value.mode === "only"}
            onClick={() => {
              if (value.mode !== "only") {
                const included = machines.map((m) => m.key).filter((k) => isIncluded(k));
                onChange({ mode: "only", machines: included.slice(0, 1) });
              }
            }}
          >
            Only selected
          </button>
        </div>
        <div className="ade-where-list">
          {machines.map((machine) => {
            const checked = isIncluded(machine.key);
            const isCloud = machine.key === DAEX_CLOUD_WHERE_KEY;
            return (
              <button
                key={machine.key}
                type="button"
                className="ade-where-item"
                aria-pressed={checked}
                onClick={() => toggleMachine(machine.key)}
              >
                {isCloud ? <Cloud size={13} weight="duotone" /> : <Desktop size={13} weight="duotone" />}
                <span className="ade-where-item-name">{machine.name}</span>
                <span className="ade-where-check">{checked ? <Check size={12} weight="bold" /> : null}</span>
              </button>
            );
          })}
        </div>
        <div className="ade-where-foot">
          <button type="button" className="ade-where-done" onClick={() => setOpen(false)}>
            Done
          </button>
        </div>
      </AnchoredMenu>
    </div>
  );
}
