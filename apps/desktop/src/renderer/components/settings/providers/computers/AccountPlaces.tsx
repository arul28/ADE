/**
 * The computers an account is on, as small chips; a click shows how it got to
 * each one. A provider's accounts list draws it inside a usage card (no title)
 * and as a slim row (a title, and the actions its caller gives it).
 *
 * Read-only: it never changes what is on a computer. An account that is only
 * on another computer gets "Open", which goes to that computer's own page.
 */
import { useId, useState, type ReactNode } from "react";
import { ArrowsClockwise, CaretDown } from "@phosphor-icons/react";
import { MachineAvatar, machineFormFactor } from "../../../remoteTargets/MachineIdentity";
import { CloudMark } from "../../../remoteTargets/cloudBrand";
import { useSettingsMachines } from "../../machines/settingsMachinesContext";
import { HintDot } from "../accounts/HintDot";
import { computerLabel, type AccountPlace, type ProviderAccount, type ProviderAccounts, type SignInComputer } from "./computerSignInsModel";
import "./computerSignIns.css";

/** What a provider page gives its accounts list: each account's computers, and the way to ask them again. */
export type AccountsWhere = ProviderAccounts & {
  /** The page's own computer. */
  computerId: string;
  refreshing: boolean;
  refresh: () => void;
};

export function AskComputersButton({ where }: { where: AccountsWhere }) {
  const label = where.refreshing ? "Asking each computer…" : "Ask each computer again";
  return (
    <button type="button" className="kit-icon-btn" disabled={where.refreshing} aria-busy={where.refreshing || undefined} aria-label={label} title={label} onClick={where.refresh}>
      <ArrowsClockwise size={13} className={where.refreshing ? "animate-spin motion-reduce:animate-none" : undefined} />
    </button>
  );
}

function ComputerTile({ computer, size }: { computer: SignInComputer; size: number }) {
  if (computer.kind === "cloud") {
    return <span aria-hidden className="ade-where-cloud" style={{ width: size, height: size }}><CloudMark brand size={Math.round(size * 0.85)} /></span>;
  }
  return (
    <MachineAvatar
      colorKey={computer.machineKey ?? computer.id}
      name={computer.name}
      platform={computer.platform}
      formFactor={machineFormFactor({ name: computer.name })}
      size={size}
      dimmed={!computer.online}
    />
  );
}

export function AccountPlaces({
  account,
  title = null,
  places,
  badge = null,
  actions = null,
  lines = null,
}: {
  /** Who it is, for a screen reader. */
  account: string;
  /** Shown before the chips; a usage card has its own title. */
  title?: string | null;
  places: readonly AccountPlace[];
  badge?: ReactNode;
  /** Beside the row: its menu or button. */
  actions?: ReactNode;
  /** More about the account, shown when it is open. */
  lines?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const { machines, openMachine } = useSettingsMachines();
  if (!title && !places.length) return null;
  const canOpen = places.length > 0 || lines != null;
  const face = (
    <>
      {title ? <span className="ade-where-title" data-ph-mask="" title={title}>{title}</span> : null}
      {badge}
      <span className="ade-where-chips">
        {places.map(({ computer, lastKnown }) => (
          <span key={computer.id} className="ade-where-chip" data-dim={lastKnown || undefined}>
            <ComputerTile computer={computer} size={16} />
            <span className="ade-where-chip-name" data-ph-mask="">{computerLabel(computer)}</span>
          </span>
        ))}
      </span>
      {canOpen ? <CaretDown size={11} weight="bold" className="ade-where-caret" aria-hidden /> : null}
    </>
  );
  return (
    <div className="ade-where-account" data-row={title ? "true" : undefined} data-open={open || undefined}>
      <div className="ade-where-line">
        {canOpen ? (
          <button
            type="button"
            className="ade-where-toggle"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={`${account}: ${places.length ? `on ${places.map((place) => computerLabel(place.computer)).join(", ")}` : "details"}`}
            onClick={() => setOpen((value) => !value)}
          >
            {face}
          </button>
        ) : <div className="ade-where-toggle">{face}</div>}
        {actions}
      </div>
      {open ? (
        <div id={detailsId} className="ade-where-details">
          {places.map(({ computer, how, note }) => (
            <div key={computer.id} className="ade-where-detail">
              <ComputerTile computer={computer} size={20} />
              <span className="ade-where-detail-text">
                <span className="ade-where-detail-name" data-ph-mask="">{computerLabel(computer)}</span>
                <span data-ph-mask="">{how}{note ? `. ${note}` : ""}</span>
              </span>
              {computer.kind === "own" && computer.online && machines.some((machine) => machine.machineId === computer.id) ? (
                <button
                  type="button"
                  className="kit-btn"
                  data-size="sm"
                  aria-label={`Open the providers on ${computer.name}`}
                  onClick={() => openMachine(computer.id, "agents")}
                >
                  Open
                </button>
              ) : null}
            </div>
          ))}
          {lines ? <div className="ade-where-lines">{lines}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** "Not signed in: Work server · Offline: Old PC (last seen 3 days ago)". */
function ComputerGaps({ gaps }: { gaps: ProviderAccounts["gaps"] }) {
  if (!gaps.length) return null;
  return (
    <p className="ade-where-gaps">
      {gaps.map((gap) => (
        <span key={`${gap.label}|${gap.detail ?? ""}`}>
          {gap.label}: <span data-ph-mask="">{gap.computers.map(computerLabel).join(", ")}</span>
          {gap.detail ? ` (${gap.detail})` : ""}
          {gap.note ? <HintDot label={gap.label} text={gap.note} /> : null}
        </span>
      ))}
    </p>
  );
}

/** The rows of a provider's accounts list: the caller's own (`children`), accounts with no card, the Claude passes, and the computers with none. */
export function AccountRows({ accounts, where, children = null }: { accounts: readonly ProviderAccount[]; where: ProviderAccounts | null; children?: ReactNode }) {
  if (!children && !accounts.length && !where?.passes.length && !where?.gaps.length) return null;
  return (
    <div className="ade-where-rest">
      {children}
      {accounts.map((account) => (
        <AccountPlaces
          key={account.id}
          account={account.title}
          title={account.group ? `${account.title} · ${account.group}` : account.title}
          places={account.places}
        />
      ))}
      {where?.passes.length ? (
        <AccountPlaces
          account="Claude passes"
          title={where.passes.length === 1 ? "Claude pass" : `${where.passes.length} Claude passes`}
          places={where.passPlaces}
          lines={(
            <>
              {where.passes.map((pass) => (
                <span key={pass.key}>
                  <span className="ade-where-detail-name" data-ph-mask="">{pass.title}</span>
                  {pass.detail ? ` · ${pass.detail}` : ""}
                </span>
              ))}
              <span>Claude&apos;s own sign-in is never copied to another computer.</span>
            </>
          )}
        />
      ) : null}
      {where ? <ComputerGaps gaps={where.gaps} /> : null}
    </div>
  );
}
