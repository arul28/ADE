/**
 * The computers an account is on, as small chips. A chip opens the provider on
 * that computer; the caret says how the account got to each one. A provider's
 * accounts list draws it inside a usage card (no title) and as a slim row (a
 * title, and the actions its caller gives it).
 */
import { useId, useRef, useState, type ReactNode } from "react";
import { ArrowsClockwise, CaretDown, Plus } from "@phosphor-icons/react";
import type { ProviderLoginProvider } from "../../../../../shared/types/providerLogins";
import { AnchoredMenu } from "../../../ui/AnchoredMenu";
import { MachineAvatar, machineFormFactor } from "../../../remoteTargets/MachineIdentity";
import { CloudMark } from "../../../remoteTargets/cloudBrand";
import { useSettingsMachines } from "../../machines/settingsMachinesContext";
import { ADE_CLOUD_PLACE_ID, useProvidersPlace } from "../../SettingsMachineScope";
import { HintDot } from "../accounts/HintDot";
import { computerLabel, type AccountPlace, type ProviderAccount, type ProviderAccounts, type SignInComputer } from "./computerSignInsModel";
import "../../machines/machinesPage.css";
import "./computerSignIns.css";

/** What a provider page gives its accounts list: each account's computers, and the way to ask them again. */
export type AccountsWhere = ProviderAccounts & {
  provider: ProviderLoginProvider;
  /** The page's own computer. */
  computerId: string;
  /** Every computer, this one first, DAEX Cloud last. */
  computers: readonly SignInComputer[];
  refreshing: boolean;
  refresh: () => void;
};

export function AskComputersButton({ where }: { where: Pick<AccountsWhere, "refreshing" | "refresh"> }) {
  const label = where.refreshing ? "Asking each computer…" : "Ask each computer again";
  return (
    <button type="button" className="kit-icon-btn" disabled={where.refreshing} aria-busy={where.refreshing || undefined} aria-label={label} title={label} onClick={where.refresh}>
      <ArrowsClockwise size={13} className={where.refreshing ? "animate-spin motion-reduce:animate-none" : undefined} />
    </button>
  );
}

export function ComputerTile({ computer, size }: { computer: SignInComputer; size: number }) {
  if (computer.kind === "cloud") {
    return <span aria-hidden className="ade-onpc-cloud" style={{ width: size, height: size }}><CloudMark brand size={Math.round(size * 0.85)} /></span>;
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

/** The way to a provider's page on a computer; null for one that has none (this page's own, or one this window doesn't list). */
export function useOpenOnComputer(provider: ProviderLoginProvider): (computer: SignInComputer) => (() => void) | null {
  const { machines, openMachine } = useSettingsMachines();
  const place = useProvidersPlace();
  return (computer) => {
    const id = computer.kind === "cloud"
      ? ADE_CLOUD_PLACE_ID
      : place === "everywhere" && machines.some((machine) => machine.machineId === computer.id) ? computer.id : null;
    return id ? () => openMachine(id, "agents", { provider, from: "provider" }) : null;
  };
}

/** "Add account": on This computer at once, or on the computer picked when there are several. */
export function AddAccountButton({ where, style, onAddHere }: { where: AccountsWhere | null; style: React.CSSProperties; onAddHere: () => void }) {
  const { openMachine } = useSettingsMachines();
  const place = useProvidersPlace();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const computers = place === "everywhere" && where ? where.computers.filter((computer) => computer.kind !== "cloud") : [];
  const asks = computers.length > 1;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        style={style}
        aria-haspopup={asks ? "menu" : undefined}
        aria-expanded={asks ? open : undefined}
        onClick={asks ? () => setOpen((value) => !value) : onAddHere}
      >
        <Plus size={11} weight="bold" /> Add account
      </button>
      <AnchoredMenu open={open} anchorRef={anchorRef} onClose={() => setOpen(false)} placement="bottom-end" role="menu" aria-label="Add an account on" className="ade-mpick-menu">
        <div className="ade-onpc-menu-title">Sign in on</div>
        {computers.map((computer) => (
          <button
            key={computer.id}
            type="button"
            role="menuitem"
            className="ade-mpick-item"
            disabled={!computer.online}
            onClick={() => {
              setOpen(false);
              if (computer.kind === "this") onAddHere();
              else if (where) openMachine(computer.id, "agents", { provider: where.provider, from: "provider", addAccount: true });
            }}
          >
            <ComputerTile computer={computer} size={22} />
            <span className="ade-mpick-item-name" data-ph-mask="">
              {computerLabel(computer)}
              {computer.online ? null : <span className="ade-onpc-menu-note"> · Offline</span>}
            </span>
            <span aria-hidden />
          </button>
        ))}
      </AnchoredMenu>
    </>
  );
}

export function AccountPlaces({
  provider,
  account,
  title = null,
  places,
  note = null,
  badge = null,
  actions = null,
  lines = null,
}: {
  provider: ProviderLoginProvider;
  /** Who it is, for a screen reader. */
  account: string;
  /** Shown before the chips; a usage card has its own title. */
  title?: string | null;
  places: readonly AccountPlace[];
  /** In place of the chips, on one computer's own page. */
  note?: string | null;
  badge?: ReactNode;
  /** Beside the row: its menu or button. */
  actions?: ReactNode;
  /** More about the account, shown when it is open. */
  lines?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const openOn = useOpenOnComputer(provider);
  if (!title && !places.length) return null;
  return (
    <div className="ade-onpc-account" data-row={title ? "true" : undefined} data-open={open || undefined}>
      <div className="ade-onpc-line">
        {title ? <span className="ade-onpc-title" data-ph-mask="" title={title}>{title}</span> : null}
        {badge}
        <span className="ade-onpc-chips">
          {note ? <span className="ade-onpc-note" data-ph-mask="">{note}</span> : null}
          {places.map(({ computer, how, lastKnown }) => {
            const label = computerLabel(computer);
            const onOpen = openOn(computer);
            const face = (
              <>
                <ComputerTile computer={computer} size={16} />
                <span className="ade-onpc-chip-name" data-ph-mask="">{label}</span>
              </>
            );
            return onOpen ? (
              <button key={computer.id} type="button" className="ade-onpc-chip" data-dim={lastKnown || undefined} title={`${how}. Open on ${label}`} aria-label={`${account}: open on ${label}`} onClick={onOpen}>
                {face}
              </button>
            ) : (
              <span key={computer.id} className="ade-onpc-chip" data-dim={lastKnown || undefined} title={how}>{face}</span>
            );
          })}
        </span>
        {places.length || lines != null ? (
          <button type="button" className="ade-onpc-more" aria-expanded={open} aria-controls={detailsId} aria-label={`${account}: details`} title="Details" onClick={() => setOpen((value) => !value)}>
            <CaretDown size={11} weight="bold" className="ade-onpc-caret" aria-hidden />
          </button>
        ) : null}
        {actions}
      </div>
      {open ? (
        <div id={detailsId} className="ade-onpc-details">
          {places.map((entry) => (
            <div key={entry.computer.id} className="ade-onpc-detail">
              <ComputerTile computer={entry.computer} size={20} />
              <span className="ade-onpc-detail-text">
                <span className="ade-onpc-detail-name" data-ph-mask="">{computerLabel(entry.computer)}</span>
                <span data-ph-mask="">{entry.how}{entry.note ? `. ${entry.note}` : ""}</span>
              </span>
            </div>
          ))}
          {lines ? <div className="ade-onpc-lines">{lines}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** "Not signed in: Work server · Offline: Old PC (last seen 3 days ago)". Each name opens the provider there. */
function ComputerGaps({ provider, gaps }: { provider: ProviderLoginProvider; gaps: ProviderAccounts["gaps"] }) {
  const openOn = useOpenOnComputer(provider);
  if (!gaps.length) return null;
  return (
    <p className="ade-onpc-gaps">
      {gaps.map((gap) => (
        <span key={`${gap.label}|${gap.detail ?? ""}`}>
          {gap.label}:
          {gap.computers.map((computer, index) => {
            const onOpen = openOn(computer);
            const name = `${computerLabel(computer)}${index < gap.computers.length - 1 ? "," : ""}`;
            return onOpen
              ? <button key={computer.id} type="button" className="ade-onpc-gap-link" data-ph-mask="" onClick={onOpen}>{name}</button>
              : <span key={computer.id} data-ph-mask="">{name}</span>;
          })}
          {gap.detail ? ` (${gap.detail})` : ""}
          {gap.note ? <HintDot label={gap.label} text={gap.note} /> : null}
        </span>
      ))}
    </p>
  );
}

/** The rows of a provider's accounts list: the caller's own (`children`), accounts with no card, the Claude passes, and the computers with none. */
export function AccountRows({ provider, accounts, where, children = null }: {
  provider: ProviderLoginProvider;
  accounts: readonly ProviderAccount[];
  where: ProviderAccounts | null;
  children?: ReactNode;
}) {
  if (!children && !accounts.length && !where?.passes.length && !where?.gaps.length) return null;
  return (
    <div className="ade-onpc-rest">
      {children}
      {accounts.map((account) => (
        <AccountPlaces
          key={account.id}
          provider={provider}
          account={account.title}
          title={account.group ? `${account.title} · ${account.group}` : account.title}
          places={account.places}
        />
      ))}
      {where?.passes.length ? (
        <AccountPlaces
          provider={provider}
          account="Claude passes"
          title={where.passes.length === 1 ? "Claude pass" : `${where.passes.length} Claude passes`}
          places={where.passPlaces}
          lines={(
            <>
              {where.passes.map((pass) => (
                <span key={pass.key}>
                  <span className="ade-onpc-detail-name" data-ph-mask="">{pass.title}</span>
                  {pass.detail ? ` · ${pass.detail}` : ""}
                </span>
              ))}
              <span>Claude&apos;s own sign-in is never copied to another computer.</span>
            </>
          )}
        />
      ) : null}
      {where ? <ComputerGaps provider={provider} gaps={where.gaps} /> : null}
    </div>
  );
}
