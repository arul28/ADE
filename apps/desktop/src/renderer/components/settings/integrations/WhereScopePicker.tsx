/**
 * Shared "Computers" (`WhereScope`) picker for connected apps and MCP servers:
 * - Three-way `.kit-seg`: All | Only | All but
 * - Real faces: `MachineAvatar` for computers and `CloudMark` for DAEX Cloud
 * - Preserves ticked selections when switching modes
 * - Marks `keptSeparate` computers with a `.kit-tag` ("Kept separate")
 * - Preserves unknown/removed keys as "Removed computer" with a Remove button
 *   so an "All but" list never silently widens access
 * - Refuses empty "Only" ("Pick at least one")
 * - Shows an inline error + Retry if the computer list failed to load
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { CaretDown, Check, Desktop, X } from "@phosphor-icons/react";
import {
  DAEX_CLOUD_WHERE_KEY,
  formatWhereLabel,
  type WhereMachineOption,
  type WhereMode,
  type WhereScope,
} from "../../../../shared/whereScope";
import { AnchoredMenu } from "../../ui/AnchoredMenu";
import { Z_LAYERS } from "../../ui/zLayers";
import { MachineAvatar, machineFormFactor } from "../../remoteTargets/MachineIdentity";
import { CloudMark } from "../../remoteTargets/cloudBrand";

export function WhereScopePicker({
  value,
  machines,
  loading = false,
  disabled,
  error,
  onRetry,
  inDialog = false,
  onChange,
}: {
  value: WhereScope;
  machines: readonly WhereMachineOption[];
  loading?: boolean;
  disabled?: boolean;
  error?: string | null;
  onRetry?: () => void;
  inDialog?: boolean;
  onChange: (next: WhereScope) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draftMode, setDraftMode] = useState<WhereMode>(value.mode);
  const [draftMachines, setDraftMachines] = useState<string[]>(value.machines);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const label = formatWhereLabel(value, machines);

  useEffect(() => {
    if (!open) {
      setDraftMode(value.mode);
      setDraftMachines(value.machines);
    }
  }, [open, value.mode, value.machines]);

  const knownKeys = useMemo(() => new Set(machines.map((m) => m.key)), [machines]);
  // Never treat keys as removed while the computer list is still loading or failed to load.
  const removedKeys = useMemo(
    () => (loading || error ? [] : draftMachines.filter((key) => key !== DAEX_CLOUD_WHERE_KEY && !knownKeys.has(key))),
    [draftMachines, error, knownKeys, loading],
  );

  const commit = (mode: WhereMode, list: string[]) => {
    if (mode === "only" && list.length === 0) return;
    if (mode === "everywhere") {
      onChange({ mode: "everywhere", machines: [] });
      return;
    }
    if (mode === "except" && list.length === 0) {
      onChange({ mode: "everywhere", machines: [] });
      return;
    }
    onChange({ mode, machines: list });
  };

  const isTicked = (machine: WhereMachineOption): boolean => {
    if (draftMode === "everywhere") return !machine.keptSeparate;
    if (draftMode === "only") return draftMachines.includes(machine.key);
    return !machine.keptSeparate && !draftMachines.includes(machine.key);
  };

  const switchMode = (nextMode: WhereMode) => {
    if (nextMode === draftMode) return;
    if (nextMode === "everywhere") {
      setDraftMode("everywhere");
      setDraftMachines([]);
      commit("everywhere", []);
      return;
    }
    // Preserve the exact set of currently ticked computers when switching modes
    // so changing modes never quietly widens or narrows access.
    if (nextMode === "only") {
      const ticked = machines.filter((m) => isTicked(m)).map((m) => m.key);
      const next = ticked.length > 0
        ? ticked
        : machines.filter((m) => m.isThisMachine).map((m) => m.key);
      const fallback = next.length > 0 ? next : machines.slice(0, 1).map((m) => m.key);
      setDraftMode("only");
      setDraftMachines(fallback);
      if (fallback.length > 0) commit("only", fallback);
      return;
    }
    // `except`: exclude every non-separate computer that is currently unticked.
    const unticked = machines.filter((m) => !m.keptSeparate && !isTicked(m)).map((m) => m.key);
    setDraftMode("except");
    setDraftMachines(unticked);
    if (unticked.length > 0) commit("except", unticked);
  };

  const toggleMachine = (machine: WhereMachineOption) => {
    if (draftMode === "everywhere") {
      if (machine.keptSeparate) {
        // Explicit opt-in for a separate computer keeps every already-ticked computer too.
        const next = [
          ...machines.filter((m) => !m.keptSeparate).map((m) => m.key),
          machine.key,
        ];
        setDraftMode("only");
        setDraftMachines(next);
        commit("only", next);
        return;
      }
      // Unticking from All moves to All but [this computer].
      const next = [machine.key];
      setDraftMode("except");
      setDraftMachines(next);
      commit("except", next);
      return;
    }

    if (draftMode === "except") {
      if (machine.keptSeparate) return;
      const next = draftMachines.includes(machine.key)
        ? draftMachines.filter((k) => k !== machine.key)
        : [...draftMachines, machine.key];
      if (next.length === 0) {
        // Keep segmented mode and chip in sync when no exclusions remain.
        setDraftMode("everywhere");
        setDraftMachines([]);
        commit("everywhere", []);
        return;
      }
      setDraftMachines(next);
      commit("except", next);
      return;
    }

    // `only`
    const next = draftMachines.includes(machine.key)
      ? draftMachines.filter((k) => k !== machine.key)
      : [...draftMachines, machine.key];
    setDraftMachines(next);
    if (next.length > 0) commit("only", next);
  };

  const removeUnknown = (key: string) => {
    const next = draftMachines.filter((k) => k !== key);
    if (draftMode === "except" && next.length === 0) {
      setDraftMode("everywhere");
      setDraftMachines([]);
      commit("everywhere", []);
      return;
    }
    setDraftMachines(next);
    if (draftMode === "except") commit("except", next);
    else if (draftMode === "only" && next.length > 0) commit("only", next);
  };

  const emptyOnly = draftMode === "only" && draftMachines.length === 0;
  const emptyExcept = draftMode === "except" && draftMachines.length === 0;

  return (
    <div className="ade-where-wrap">
      <button
        ref={chipRef}
        type="button"
        className="ade-where-chip"
        disabled={disabled || loading}
        title={loading ? "Loading your computers…" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="where-scope-trigger"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Desktop size={12} weight="bold" aria-hidden />
        <span>{loading ? "Loading…" : label}</span>
        <CaretDown size={11} weight="bold" aria-hidden />
      </button>

      <AnchoredMenu
        open={open}
        anchorRef={chipRef}
        onClose={() => setOpen(false)}
        placement="bottom-end"
        offset={6}
        zIndex={inDialog ? Z_LAYERS.dialogPopover : Z_LAYERS.popover}
        className="ade-where-menu"
        role="dialog"
        aria-label="Computers that can use this connection"
      >
        <div className="kit-seg ade-scope-seg" data-case="sentence" role="group" aria-label="Computer scope mode">
          {([
            ["everywhere", "All"],
            ["only", "Only"],
            ["except", "All but"],
          ] as const).map(([mode, text]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={draftMode === mode}
              onClick={() => switchMode(mode)}
            >
              {text}
            </button>
          ))}
        </div>

        <div className="ade-where-list">
          {machines.map((machine) => {
            const isCloud = machine.key === DAEX_CLOUD_WHERE_KEY;
            const checked = isTicked(machine);
            const lockedSeparate = Boolean(machine.keptSeparate) && draftMode === "except";
            return (
              <button
                key={machine.key}
                type="button"
                role="checkbox"
                aria-checked={checked}
                className="ade-where-item"
                disabled={lockedSeparate}
                onClick={() => toggleMachine(machine)}
              >
                <span className="ade-where-check" data-checked={checked ? "true" : "false"} aria-hidden>
                  {checked ? <Check size={10} weight="bold" /> : null}
                </span>
                <span className="ade-scope-face" aria-hidden>
                  {isCloud ? (
                    <CloudMark size={16} brand />
                  ) : (
                    <MachineAvatar
                      colorKey={machine.key}
                      name={machine.name}
                      platform={machine.platform === "mac" || machine.platform === "windows" || machine.platform === "linux" ? machine.platform : "unknown"}
                      formFactor={machineFormFactor({ name: machine.name })}
                      size={16}
                    />
                  )}
                </span>
                <span className="ade-where-item-name">{machine.name}</span>
                {machine.keptSeparate ? (
                  <span className="kit-tag ade-scope-badge">Kept separate</span>
                ) : machine.isThisMachine ? (
                  <span className="ade-scope-sub">This computer</span>
                ) : null}
              </button>
            );
          })}

          {removedKeys.map((key) => (
            <div key={key} className="ade-where-removed">
              <span className="ade-where-item-name">Removed computer</span>
              <button
                type="button"
                className="kit-btn kit-btn-ghost"
                data-size="xs"
                aria-label="Remove missing computer from scope"
                onClick={() => removeUnknown(key)}
              >
                <X size={11} aria-hidden /> Remove
              </button>
            </div>
          ))}
        </div>

        {error ? (
          <div className="ade-scope-footer-warn">
            <span>{error}</span>
            {onRetry ? (
              <button type="button" className="kit-btn kit-btn-ghost" data-size="xs" onClick={onRetry}>
                Retry
              </button>
            ) : null}
          </div>
        ) : null}

        {emptyOnly ? (
          <div className="ade-scope-footer-warn">
            <span>Pick at least one computer.</span>
          </div>
        ) : emptyExcept ? (
          <div className="ade-scope-footer-hint">
            <span>Untick any computer to leave it out.</span>
          </div>
        ) : null}
      </AnchoredMenu>
    </div>
  );
}
