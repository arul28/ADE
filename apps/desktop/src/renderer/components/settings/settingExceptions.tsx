/**
 * "Everywhere, except here": how any setting differs on one computer.
 *
 * The row keeps its one value. `AddComputerException` is the quiet + beside
 * it; each computer picked gets the same control on a line of its own below
 * (`ExceptionPlace` names it, `RemoveException` gives it the shared value
 * again). With one computer and no exception, nothing shows.
 */
import { useMemo, useState } from "react";
import { Plus, X } from "@phosphor-icons/react";
import { DAEX_CLOUD_WHERE_KEY, type WhereMachineOption } from "../../../shared/whereScope";
import { ComposerPopover, PopItem } from "../lanes/createLaneComposerChips";
import { CloudMark } from "../remoteTargets/cloudBrand";
import { MachineAvatar, machineFormFactor } from "../remoteTargets/MachineIdentity";
import "./settingExceptions.css";

/** The id a computer's own value is saved under: its sync device id, or the one id of every DAEX Cloud lane. */
export function exceptionComputerId(machine: WhereMachineOption): string | null {
  return machine.key === DAEX_CLOUD_WHERE_KEY ? DAEX_CLOUD_WHERE_KEY : machine.deviceId ?? null;
}

function ComputerFace({ machine }: { machine: WhereMachineOption }) {
  if (machine.key === DAEX_CLOUD_WHERE_KEY) return <CloudMark size={16} brand />;
  const { platform } = machine;
  return (
    <MachineAvatar
      colorKey={machine.key}
      name={machine.name}
      platform={platform === "mac" || platform === "windows" || platform === "linux" ? platform : "unknown"}
      formFactor={machineFormFactor({ name: machine.name })}
      size={16}
    />
  );
}

/** Where an exception applies. A computer that left the account still shows, so a difference is never hidden. */
export function ExceptionPlace({ computer, machines }: { computer: string; machines: readonly WhereMachineOption[] }) {
  const machine = machines.find((entry) => exceptionComputerId(entry) === computer);
  return (
    <span className="ade-sx-place">
      {machine ? <ComputerFace machine={machine} /> : null}
      <span className="ade-sx-name">{machine?.name ?? "A computer that was removed"}</span>
    </span>
  );
}

export function RemoveException({ place, onRemove, disabled }: { place: string; onRemove: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="ade-sx-btn"
      aria-label={`Use the same as everywhere else on ${place}`}
      title="Use the same as everywhere else"
      disabled={disabled}
      onClick={onRemove}
    >
      <X size={12} weight="bold" aria-hidden />
    </button>
  );
}

export function AddComputerException({
  setting,
  machines,
  taken,
  onAdd,
  disabled,
}: {
  /** What the setting is called, for the button's name. */
  setting: string;
  machines: readonly WhereMachineOption[];
  /** The computers that already differ. */
  taken: readonly string[];
  onAdd: (computer: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const free = useMemo(
    () => machines.flatMap((machine) => {
      const id = exceptionComputerId(machine);
      return id && !taken.includes(id) ? [{ id, machine }] : [];
    }),
    [machines, taken],
  );
  // DAEX Cloud is always in the list, so one entry means one place to run.
  if (free.length === 0 || (machines.length < 2 && taken.length === 0)) return null;
  return (
    <ComposerPopover
      open={open}
      onOpenChange={setOpen}
      mode="new"
      fit="content"
      restoreFocus
      trigger={(
        <button
          type="button"
          className="ade-sx-btn"
          aria-label={`${setting}: different on one computer`}
          title="Different on one computer"
          disabled={disabled}
        >
          <Plus size={12} weight="bold" aria-hidden />
        </button>
      )}
    >
      <div className="ade-sx-menu-title">Different on</div>
      {free.map(({ id, machine }) => (
        <PopItem
          key={id}
          icon={<ComputerFace machine={machine} />}
          title={machine.name}
          onSelect={() => {
            setOpen(false);
            onAdd(id);
          }}
        />
      ))}
    </ComposerPopover>
  );
}
