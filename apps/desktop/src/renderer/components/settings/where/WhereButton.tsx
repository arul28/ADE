/**
 * Where a setting applies: a button that names the computers (and projects),
 * and opens a checkmark list of them. The list looks like the one on an AI
 * account's computers (`AccountComputersMenu`). With nothing to choose, such
 * as one computer and no project choice, there is no button.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { DAEX_CLOUD_WHERE_KEY } from "../../../../shared/whereScope";
import { isWebClientMode } from "../../../lib/webClientMode";
import { CloudMark } from "../../remoteTargets/cloudBrand";
import { MachineAvatar, machineFormFactor } from "../../remoteTargets/MachineIdentity";
import { AnchoredMenu } from "../../ui/AnchoredMenu";
import { useIntegrationScopes } from "../integrations/useIntegrationScopes";
import { CheckMark } from "../providers/computers/AccountComputersMenu";
import "../machines/machinesPage.css";
import "../providers/computers/computerSignIns.css";
import "./where.css";

export type WhereComputer = {
  /** The computer's sync device id, or `DAEX_CLOUD_WHERE_KEY` for every DAEX Cloud lane. */
  id: string;
  name: string;
  platform?: "mac" | "windows" | "linux" | "unknown";
  cloud?: boolean;
  isThis?: boolean;
};

const RETRY_MS = 15_000;

/** Every computer on the account and DAEX Cloud. Empty until they are known. */
export function useWhereComputers(): { computers: WhereComputer[]; thisComputerId: string | null } {
  const { machines, machinesLoading, machinesError, retryMachines } = useIntegrationScopes();
  useEffect(() => {
    if (machinesLoading || !machinesError) return;
    const timer = setTimeout(retryMachines, RETRY_MS);
    return () => clearTimeout(timer);
  }, [machinesLoading, machinesError, retryMachines]);
  return useMemo(() => {
    const seen = new Set<string>();
    const computers: WhereComputer[] = [];
    for (const machine of machines) {
      const cloud = machine.key === DAEX_CLOUD_WHERE_KEY;
      const id = cloud ? DAEX_CLOUD_WHERE_KEY : machine.deviceId;
      // A computer with no device id yet has nowhere to save a value of its own.
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const { platform } = machine;
      computers.push({
        id,
        name: machine.name,
        cloud,
        isThis: machine.isThisMachine === true,
        platform: platform === "mac" || platform === "windows" || platform === "linux" ? platform : "unknown",
      });
    }
    // DAEX Cloud alone is an unread list, not an account with one place to choose.
    if (computers.every((computer) => computer.cloud)) return { computers: [], thisComputerId: null };
    return { computers, thisComputerId: isWebClientMode() ? null : computers.find((entry) => entry.isThis)?.id ?? null };
  }, [machines]);
}

function ComputerFace({ computer, size }: { computer: WhereComputer; size: number }) {
  if (computer.cloud) return <CloudMark size={size} brand />;
  return (
    <MachineAvatar
      colorKey={computer.id}
      name={computer.name}
      platform={computer.platform ?? "unknown"}
      formFactor={machineFormFactor({ name: computer.name })}
      size={size}
    />
  );
}

/** "All computers", "All but Studio", "Studio" or "3 computers". */
export function whereComputersLabel(computers: readonly WhereComputer[], on: readonly string[]): string {
  const ticked = computers.filter((computer) => on.includes(computer.id));
  const rest = computers.filter((computer) => !on.includes(computer.id));
  if (rest.length === 0) return "All computers";
  if (ticked.length === 0) return "No computer";
  if (ticked.length === 1) return ticked[0]!.name;
  return rest.length === 1 ? `All but ${rest[0]!.name}` : `${ticked.length} computers`;
}

const SEARCH_FROM = 9;

export function WhereButton({
  setting,
  computers = [],
  on = [],
  locked = [],
  notes,
  onToggle,
  project,
  disabled = false,
}: {
  /** What it is for, as its row says it. */
  setting: string;
  computers?: readonly WhereComputer[];
  /** The ticked computers. */
  on?: readonly string[];
  /** Ticked computers that can't be unticked. */
  locked?: readonly string[];
  /** What an unticked computer uses instead. */
  notes?: Readonly<Record<string, string>>;
  onToggle?: (id: string, on: boolean) => void;
  project?: { name: string; all: boolean; onChange: (all: boolean) => void };
  disabled?: boolean;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const projectName = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const pickComputers = computers.length > 1 && onToggle !== undefined;
  if (!pickComputers && !project) return null;

  const wanted = query.trim().toLowerCase();
  const shown = wanted ? computers.filter((computer) => computer.name.toLowerCase().includes(wanted)) : computers;
  const projectLabel = project ? (project.all ? "All projects" : `Only ${project.name}`) : null;
  const computersLabel = pickComputers ? whereComputersLabel(computers, on) : null;
  const label = computersLabel && projectLabel
    ? (project!.all ? computersLabel : `${computersLabel}, ${projectLabel.toLowerCase().replace(project!.name.toLowerCase(), project!.name)}`)
    : computersLabel ?? projectLabel!;
  const only = pickComputers && on.length === 1 ? computers.find((computer) => computer.id === on[0]) : undefined;

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="ade-where-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${setting}: applies to ${label}. Change`}
        disabled={disabled}
        onClick={() => { setQuery(""); setOpen((value) => !value); }}
      >
        {only ? <ComputerFace computer={only} size={16} /> : null}
        <span className="ade-where-label" data-ph-mask="">{label}</span>
        <CaretDown size={10} weight="bold" aria-hidden />
      </button>
      <AnchoredMenu
        open={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        placement="bottom-start"
        remeasureKey={shown.length}
        role="dialog"
        aria-label={`Where ${setting} applies`}
        className="ade-mpick-menu ade-acm-menu ade-where-menu"
      >
        {pickComputers ? (
          <>
            <div className="ade-acm-head">
              <span className="ade-acm-title">Computers</span>
              <span className="ade-acm-sub">An unticked computer keeps its own.</span>
            </div>
            {computers.length >= SEARCH_FROM ? (
              <input
                type="text"
                className="kit-input ade-where-search"
                data-size="sm"
                value={query}
                placeholder="Find a computer"
                aria-label="Find a computer"
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : null}
            <div className="ade-where-list">
              {shown.map((computer) => {
                const ticked = on.includes(computer.id);
                const note = ticked ? null : notes?.[computer.id];
                return (
                  <div key={computer.id} className="ade-acm-row">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={ticked}
                      disabled={disabled || locked.includes(computer.id)}
                      className="ade-acm-pick"
                      onClick={() => onToggle!(computer.id, !ticked)}
                    >
                      <CheckMark on={ticked} />
                      <ComputerFace computer={computer} size={22} />
                      <span className="ade-acm-text">
                        <span className="ade-acm-name" data-ph-mask="">{computer.name}</span>
                        {computer.isThis || note ? (
                          <span className="ade-acm-status" data-ph-mask="">{note ?? "This computer"}</span>
                        ) : null}
                      </span>
                    </button>
                  </div>
                );
              })}
              {shown.length === 0 ? <p className="ade-acm-sub ade-where-none">No computer with that name</p> : null}
            </div>
          </>
        ) : null}
        {project ? (
          <div className={pickComputers ? "ade-acm-foot" : undefined} role="radiogroup" aria-labelledby={projectName}>
            <div className="ade-acm-head"><span id={projectName} className="ade-acm-title">Projects</span></div>
            {[true, false].map((all) => (
              <div key={String(all)} className="ade-acm-row">
                <button
                  type="button"
                  role="radio"
                  aria-checked={project.all === all}
                  disabled={disabled}
                  className="ade-acm-pick"
                  onClick={() => { if (project.all !== all) project.onChange(all); }}
                >
                  <span aria-hidden className="ade-where-radio" data-on={project.all === all || undefined} />
                  <span className="ade-acm-name" data-ph-mask="">{all ? "All projects" : `Only ${project.name}`}</span>
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </AnchoredMenu>
    </>
  );
}
