/**
 * The computers an account is on, as small chips. A chip opens the provider on
 * that computer; the caret says how the account got to each one. A provider's
 * accounts list draws it inside a usage card (no title) and as a slim row (a
 * title, and the actions its caller gives it).
 */
import { Fragment, useId, useRef, useState, type ReactNode } from "react";
import { ArrowsClockwise, CaretDown, Plus } from "@phosphor-icons/react";
import type { ProviderLoginProvider } from "../../../../../shared/types/providerLogins";
import { AnchoredMenu } from "../../../ui/AnchoredMenu";
import { MachineAvatar, machineFormFactor } from "../../../remoteTargets/MachineIdentity";
import { CloudMark } from "../../../remoteTargets/cloudBrand";
import { useSettingsMachines } from "../../machines/settingsMachinesContext";
import { useProvidersPlace } from "../../SettingsMachineScope";
import { HintDot } from "../accounts/HintDot";
import { AccountComputersMenu, CheckMark, picksComputers, signInOnEachWords, SignInOnPicked } from "./AccountComputersMenu";
import { computerLabel, NAMES_SHOWN, type AccountPlace, type ProviderAccount, type ProviderAccounts, type SignInComputer } from "./computerSignInsModel";
import type { ComputerSignIns } from "./useComputerSignIns";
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
  providerLabel: string;
  /** Each computer's answer, and the way to it. */
  signIns: ComputerSignIns;
};

/** An account whose computers can be picked where it is shown. */
export type ChooseComputers = { where: AccountsWhere; account: ProviderAccount; onSignIn?: (computers: readonly SignInComputer[]) => void };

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
    const opens = computer.kind === "cloud" || (place === "everywhere" && machines.some((machine) => machine.machineId === computer.id));
    return opens ? () => openMachine(computer.id, "agents", { provider, from: "provider" }) : null;
  };
}

/** "Add account": on This computer at once, or on the computers checked when there are several. */
export function AddAccountButton({ where, style, onAddHere, onAddOn }: {
  where: AccountsWhere | null;
  style: React.CSSProperties;
  onAddHere: () => void;
  onAddOn: (computers: readonly SignInComputer[]) => void;
}) {
  const place = useProvidersPlace();
  const [open, setOpen] = useState(false);
  const [picks, setPicks] = useState<ReadonlySet<string>>(new Set());
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const computers = place === "everywhere" && where ? where.computers.filter((computer) => computer.kind !== "cloud") : [];
  const asks = computers.length > 1;
  const picked = computers.filter((computer) => computer.online && picks.has(computer.id));
  const toggle = (id: string) => setPicks((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const show = () => {
    setPicks(new Set(computers.filter((computer) => computer.kind === "this").map((computer) => computer.id)));
    setOpen((value) => !value);
  };
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        style={style}
        aria-haspopup={asks ? "dialog" : undefined}
        aria-expanded={asks ? open : undefined}
        onClick={asks ? show : onAddHere}
      >
        <Plus size={11} weight="bold" /> Add account
      </button>
      {where ? (
        <AnchoredMenu open={open} anchorRef={anchorRef} onClose={() => setOpen(false)} placement="bottom-end" role="dialog" aria-label="Add an account on" className="ade-mpick-menu ade-acm-menu">
          <div className="ade-acm-head">
            <span className="ade-acm-title">Add an account on</span>
            <span className="ade-acm-sub">{signInOnEachWords(where.providerLabel)}</span>
          </div>
          {computers.map((computer) => {
            const reachable = computer.online && where.signIns.reach(computer.id) != null;
            return (
              <div key={computer.id} className="ade-acm-row">
                <button type="button" role="checkbox" aria-checked={picks.has(computer.id)} disabled={!reachable} className="ade-acm-pick" onClick={() => toggle(computer.id)}>
                  <CheckMark on={picks.has(computer.id)} />
                  <ComputerTile computer={computer} size={22} />
                  <span className="ade-acm-text">
                    <span className="ade-acm-name" data-ph-mask="">{computerLabel(computer)}</span>
                    {reachable ? null : <span className="ade-acm-status">{computer.online ? "Can't be reached now" : "Offline"}</span>}
                  </span>
                </button>
              </div>
            );
          })}
          <SignInOnPicked computers={picked} onClick={() => { setOpen(false); onAddOn(picked); }} />
        </AnchoredMenu>
      ) : null}
    </>
  );
}

/** An account no listed computer has: the copy in the account is all there is. */
export const SAVED_ONLY = "Saved to your account";
/** More chips than this read as "+3"; the details list every one. */
const CHIPS_SHOWN = 4;

export function AccountPlaces({
  provider,
  account,
  title = null,
  places,
  note = null,
  badge = null,
  actions = null,
  lines = null,
  choose = null,
}: {
  provider: ProviderLoginProvider;
  choose?: ChooseComputers | null;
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
  if (!title && !places.length && !choose) return null;
  const chips = places.length > CHIPS_SHOWN ? places.slice(0, CHIPS_SHOWN - 1) : places;
  return (
    <div className="ade-onpc-account" data-row={title ? "true" : undefined} data-open={open || undefined}>
      <div className="ade-onpc-line">
        {title ? <span className="ade-onpc-title" data-ph-mask="" title={title}>{title}</span> : null}
        {badge}
        <span className="ade-onpc-chips">
          {note && !choose ? <span className="ade-onpc-note" data-ph-mask="">{note}</span> : null}
          {choose ? <AccountComputersMenu {...choose} name={account} /> : chips.map(({ computer, how, lastKnown }) => {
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
          {!choose && places.length > chips.length ? <span className="ade-onpc-note">+{places.length - chips.length}</span> : null}
        </span>
        {(places.length && !choose) || lines != null ? (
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

/** "Not signed in: Work server", or "6 computers offline", which opens to their names. Each name opens the provider there. */
function ComputerGaps({ provider, gaps }: { provider: ProviderLoginProvider; gaps: ProviderAccounts["gaps"] }) {
  const openOn = useOpenOnComputer(provider);
  const namesId = useId();
  const [openLabel, setOpenLabel] = useState<string | null>(null);
  if (!gaps.length) return null;
  const opened = gaps.find((gap) => gap.label === openLabel && gap.computers.length > NAMES_SHOWN) ?? null;
  const name = (computer: SignInComputer, after = "") => {
    const onOpen = openOn(computer);
    const text = `${computerLabel(computer)}${after}`;
    return onOpen
      ? <button type="button" className="ade-onpc-gap-link" data-ph-mask="" onClick={onOpen}>{text}</button>
      : <span data-ph-mask="">{text}</span>;
  };
  return (
    <>
      <div className="ade-onpc-gaps">
        {gaps.map((gap) => (
          <span key={gap.label}>
            {gap.computers.length > NAMES_SHOWN ? (
              <button
                type="button"
                className="ade-onpc-gap-link"
                aria-expanded={gap === opened}
                aria-controls={namesId}
                onClick={() => setOpenLabel(gap === opened ? null : gap.label)}
              >
                {gap.computers.length} computers {gap.many}
                <CaretDown size={10} weight="bold" className="ade-onpc-caret" aria-hidden />
              </button>
            ) : (
              <>
                {gap.label}:
                {gap.computers.map(({ computer }, index) => <Fragment key={computer.id}>{name(computer, index < gap.computers.length - 1 ? "," : "")}</Fragment>)}
              </>
            )}
            {gap.note ? <HintDot label={gap.label} text={gap.note} /> : null}
          </span>
        ))}
      </div>
      {opened ? (
        <div id={namesId} className="ade-onpc-details">
          {opened.computers.map(({ computer, detail }) => (
            <div key={computer.id} className="ade-onpc-detail">
              <ComputerTile computer={computer} size={20} />
              <span className="ade-onpc-detail-text">{name(computer)}</span>
              {detail ? <span>{detail}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** The rows of a provider's accounts list: the caller's own (`children`), accounts with no card, the Claude passes, and the computers with none. */
export function AccountRows({ provider, accounts, where, choose = null, children = null }: {
  provider: ProviderLoginProvider;
  /** Set when an account's computers can be picked here. */
  choose?: Omit<ChooseComputers, "account"> | null;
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
          title={account.group ? (account.named ? `${account.title} · ${account.group}` : account.group) : account.title}
          places={account.places}
          note={account.places.length ? null : SAVED_ONLY}
          choose={choose && picksComputers(provider, account) ? { ...choose, account } : null}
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
