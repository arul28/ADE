/**
 * Shared layout shell for the Computers (`WhereScopePicker`) and Projects
 * (`ProjectScopePicker`) popover pickers so both render identical chrome,
 * segmented mode controls, removed-item rows, and footer messaging.
 */

import type { MutableRefObject, ReactNode } from "react";
import { CaretDown, X } from "@phosphor-icons/react";
import { AnchoredMenu } from "../../ui/AnchoredMenu";
import { Z_LAYERS } from "../../ui/zLayers";

export type ScopeModeOption<TMode extends string> = readonly [TMode, string];

export function ScopeMenuShell<TMode extends string>({
  open,
  onToggle,
  onClose,
  chipRef,
  icon,
  label,
  disabled,
  testId,
  menuAriaLabel,
  segmentAriaLabel,
  modes,
  activeMode,
  onSelectMode,
  inDialog,
  children,
  removedKeys,
  removedLabel,
  removedAriaLabel,
  onRemoveUnknown,
  afterList,
  footer,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  chipRef: MutableRefObject<HTMLButtonElement | null>;
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  testId: string;
  menuAriaLabel: string;
  segmentAriaLabel: string;
  modes: readonly ScopeModeOption<TMode>[];
  activeMode: TMode;
  onSelectMode: (mode: TMode) => void;
  inDialog?: boolean;
  children: ReactNode;
  removedKeys: readonly string[];
  removedLabel: string;
  removedAriaLabel: string;
  onRemoveUnknown: (key: string) => void;
  afterList?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="ade-where-wrap">
      <button
        ref={chipRef}
        type="button"
        className="ade-where-chip"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={testId}
        onClick={onToggle}
      >
        {icon}
        <span>{label}</span>
        <CaretDown size={11} weight="bold" aria-hidden />
      </button>

      <AnchoredMenu
        open={open}
        anchorRef={chipRef}
        onClose={onClose}
        placement="bottom-end"
        offset={6}
        zIndex={inDialog ? Z_LAYERS.dialogPopover : Z_LAYERS.popover}
        className="ade-where-menu"
        role="dialog"
        aria-label={menuAriaLabel}
      >
        <div className="kit-seg ade-scope-seg" data-case="sentence" role="group" aria-label={segmentAriaLabel}>
          {modes.map(([mode, text]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={activeMode === mode}
              onClick={() => onSelectMode(mode)}
            >
              {text}
            </button>
          ))}
        </div>

        <div className="ade-where-list">
          {children}
          {removedKeys.map((key) => (
            <div key={key} className="ade-where-removed">
              <span className="ade-where-item-name">{removedLabel}</span>
              <button
                type="button"
                className="kit-btn kit-btn-ghost"
                data-size="xs"
                aria-label={removedAriaLabel}
                onClick={() => onRemoveUnknown(key)}
              >
                <X size={11} aria-hidden /> Remove
              </button>
            </div>
          ))}
        </div>

        {afterList}
        {footer}
      </AnchoredMenu>
    </div>
  );
}
