/**
 * The computers an account is on, as a button that opens a checkmark list: a
 * checked computer has the account, an unchecked one is signed out of it and
 * stays so. Computers that are offline without it fold into one line.
 */
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { ArrowUpRight, CaretDown, Check } from "@phosphor-icons/react";
import type { ProviderLoginProvider } from "../../../../../shared/types/providerLogins";
import { DAEX_CLOUD_WHERE_KEY, type WhereScope } from "../../../../../shared/whereScope";
import { BRAND } from "../../../../../shared/brand";
import { isUnsupportedAdeActionError } from "../../../../../shared/codedError";
import { ipcErrorMessage } from "../../../../lib/format";
import { showToast } from "../../../app/toast/toastStore";
import { AnchoredMenu } from "../../../ui/AnchoredMenu";
import { ComputerTile, useOpenOnComputer, type AccountsWhere } from "./AccountPlaces";
import { computerLabel, computerWords, signsInOnEach, type ProviderAccount, type SignInComputer } from "./computerSignInsModel";
import { useAccountComputers } from "./useAccountComputers";

/** Why a check can't sign a computer in by itself. */
export const signInOnEachWords = (providerLabel: string) => `${providerLabel} can't be copied, so you sign in once on each computer.`;

/** "Sign in on 5 computers": their sign-ins open one after another. */
export function SignInOnPicked({ computers, onClick }: { computers: readonly SignInComputer[]; onClick: () => void }) {
  if (!computers.length) return null;
  return (
    <div className="ade-acm-foot">
      {computers.length > 1 ? <span className="ade-acm-sub ade-acm-next">Their sign-ins open here, one after another.</span> : null}
      <button type="button" className="kit-btn kit-btn-primary ade-acm-go" data-ph-mask="" onClick={onClick}>
        Sign in on {computers.length === 1 ? computerWords(computers[0]!) : `${computers.length} computers`}
      </button>
    </div>
  );
}

/** One checkmark must mean one account: not a row of several that name nobody, nor a login with nothing to send or switch. */
export function picksComputers(provider: ProviderLoginProvider, account: Pick<ProviderAccount, "named" | "keys" | "kind">): boolean {
  if (provider === "claude") return account.kind !== "pass";
  if (provider === "copilot" || provider === "muse") return account.kind !== "key";
  return account.keys.length === 1 || (account.named && account.keys.length > 1);
}

const CHIPS_SHOWN = 3;

export function CheckMark({ on }: { on: boolean }) {
  return <span aria-hidden className="ade-acm-check" data-on={on || undefined}>{on ? <Check size={11} weight="bold" /> : null}</span>;
}

export function AccountComputersMenu({ where, account, name, onSignIn }: {
  where: AccountsWhere;
  account: ProviderAccount;
  /** What the row calls it. */
  name: string;
  /** Sign in on each of these; default: the first one's own page for the provider. */
  onSignIn?: (computers: readonly SignInComputer[]) => void;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [showOffline, setShowOffline] = useState(false);
  const openOn = useOpenOnComputer(where.provider);
  const signInOn = (computers: readonly SignInComputer[]) => {
    setOpen(false);
    if (onSignIn) onSignIn(computers);
    else openOn(computers[0]!)?.();
  };
  const { rows, toggle, picked, signOutEverywhere } = useAccountComputers({
    where,
    account,
    providerLabel: where.providerLabel,
    shown: open,
    onSignIn: signInOn,
  });
  const each = signsInOnEach(where.provider);
  const on = rows.filter((row) => row.on && !picked.includes(row.computer));
  const folded = rows.filter((row) => !row.on && !row.computer.online && row.computer.kind === "own" && !account.places.some((place) => place.computer.id === row.computer.id));
  const folds = folded.length > 1 && !showOffline;
  const shown = folds ? rows.filter((row) => !folded.includes(row)) : rows;
  const off = where.signIns.account?.thisComputer;
  const copyOff = !each && off?.capture === "off" ? off.message : null;

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="ade-acm-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${name}: choose its computers`}
        onClick={() => setOpen((value) => !value)}
      >
        {on.length ? on.slice(0, CHIPS_SHOWN).map(({ computer }) => (
          <span key={computer.id} className="ade-acm-chip">
            <ComputerTile computer={computer} size={16} />
            <span className="ade-onpc-chip-name" data-ph-mask="">{computerLabel(computer)}</span>
          </span>
        )) : <span className="ade-onpc-note">On no computer</span>}
        {on.length > CHIPS_SHOWN ? <span className="ade-onpc-note">+{on.length - CHIPS_SHOWN}</span> : null}
        <CaretDown size={11} weight="bold" className="ade-onpc-caret" aria-hidden />
      </button>
      <AnchoredMenu open={open} anchorRef={anchorRef} onClose={() => setOpen(false)} placement="bottom-start" remeasureKey={`${shown.length}:${Math.min(picked.length, 2)}`} role="dialog" aria-label={`Computers with ${name}`} className="ade-mpick-menu ade-acm-menu">
        <div className="ade-acm-head">
          <span className="ade-acm-title" data-ph-mask="">{name}</span>
          <span className="ade-acm-sub">{copyOff ?? `${each ? `${signInOnEachWords(where.providerLabel)} ` : ""}Uncheck one to sign out there.`}</span>
        </div>
        {shown.map((row) => {
          const { computer } = row;
          const visit = openOn(computer);
          const label = computerLabel(computer);
          return (
            <div key={computer.id} className="ade-acm-row">
              <button
                type="button"
                role="checkbox"
                aria-checked={row.on}
                aria-busy={row.busy || undefined}
                disabled={row.fixed}
                className="ade-acm-pick"
                onClick={() => toggle(row)}
              >
                <CheckMark on={row.on} />
                <ComputerTile computer={computer} size={26} />
                <span className="ade-acm-text">
                  <span className="ade-acm-name" data-ph-mask="">{label}</span>
                  <span className="ade-acm-status" data-problem={row.problem || undefined} role={row.problem ? "alert" : undefined} data-ph-mask="">{row.status}</span>
                </span>
              </button>
              {visit ? (
                <button type="button" className="ade-acm-visit" title={`Open ${label}`} aria-label={`Open ${label}`} onClick={visit}>
                  <ArrowUpRight size={13} />
                </button>
              ) : null}
            </div>
          );
        })}
        {folds ? (
          <button type="button" className="ade-acm-fold" onClick={() => setShowOffline(true)}>
            {folded.length} more, offline <CaretDown size={10} weight="bold" aria-hidden />
          </button>
        ) : null}
        <SignInOnPicked computers={picked} onClick={() => signInOn(picked)} />
        {signOutEverywhere ? (
          <div className="ade-acm-foot">
            <button type="button" className="ade-acm-out" onClick={() => { setOpen(false); signOutEverywhere(); }}>Sign out everywhere</button>
          </div>
        ) : null}
      </AnchoredMenu>
    </>
  );
}

const whereKey = (computer: SignInComputer) => (computer.kind === "cloud" ? DAEX_CLOUD_WHERE_KEY : computer.machineKey);

/** Every computer but the unchecked ones; a computer added later gets it too. */
export function whereWithout(computers: readonly SignInComputer[], off: ReadonlySet<string>): WhereScope {
  const machines = computers.flatMap((computer) => (off.has(computer.id) ? whereKey(computer) ?? [] : []));
  return machines.length ? { mode: "except", machines } : { mode: "everywhere", machines: [] };
}

/**
 * "Use it on" under a provider's own sign-in: which computers get the account
 * that is about to be signed in. A choice lapses after a while, so the sign-in
 * above it sends it again (`resendRef`) when it is clicked.
 */
export function SignInUsedOn({ where, resendRef }: { where: AccountsWhere; resendRef: MutableRefObject<(() => void) | null> }) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const computers = where.computers.filter((computer) => whereKey(computer) || computer.kind === "this");
  const send = async (next: ReadonlySet<string>) => {
    const reach = where.signIns.reach(where.computerId);
    if (!reach) throw new Error(`${BRAND.NAME} can't reach that computer now. Try again.`);
    await window.ade?.providerLogins?.chooseComputers?.({ provider: where.provider, where: next.size ? whereWithout(computers, next) : null }, reach.pin);
  };
  const toggle = (id: string) => {
    const next = new Set(off);
    if (!next.delete(id)) next.add(id);
    setOff(next);
    void send(next).catch((error: unknown) => {
      setOff(off);
      showToast({
        tone: "error",
        title: "Couldn't save that choice",
        message: isUnsupportedAdeActionError(error) ? `Update ${BRAND.NAME} on this computer first.` : ipcErrorMessage(error) || "Try again.",
      });
    });
  };
  useEffect(() => {
    resendRef.current = off.size ? () => void send(off).catch(() => undefined) : null;
    return () => { resendRef.current = null; };
  });
  return (
    <div className="ade-acm-signin">
      <button ref={anchorRef} type="button" className="ade-acm-trigger" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {off.size ? `Signs in on ${computers.length - off.size} of ${computers.length} computers` : "Signs in on every computer"}
        <CaretDown size={11} weight="bold" className="ade-onpc-caret" aria-hidden />
      </button>
      <AnchoredMenu open={open} anchorRef={anchorRef} onClose={() => setOpen(false)} placement="bottom-start" role="dialog" aria-label="Use the new sign-in on" className="ade-mpick-menu ade-acm-menu">
        <div className="ade-acm-head"><span className="ade-acm-title">Use the new sign-in on</span></div>
        {computers.map((computer) => {
          const here = computer.id === where.computerId;
          const checked = here || !off.has(computer.id);
          return (
            <div key={computer.id} className="ade-acm-row">
              <button type="button" role="checkbox" aria-checked={checked} disabled={here} className="ade-acm-pick" onClick={() => toggle(computer.id)}>
                <CheckMark on={checked} />
                <ComputerTile computer={computer} size={22} />
                <span className="ade-acm-name" data-ph-mask="">{computerLabel(computer)}</span>
              </button>
            </div>
          );
        })}
      </AnchoredMenu>
    </div>
  );
}

/** "Use it on", while adding an account: every computer starts checked. */
export function UseItOn({ computers, off, onToggle }: {
  computers: readonly SignInComputer[];
  off: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  return (
    <div className="ade-acm-useon" role="group" aria-label="Use it on">
      <span className="ade-acm-useon-title">Use it on</span>
      <div className="ade-acm-useon-grid">
        {computers.map((computer) => {
          const here = computer.kind === "this";
          const checked = here || !off.has(computer.id);
          return (
            <button key={computer.id} type="button" role="checkbox" aria-checked={checked} disabled={here} className="ade-acm-tile" onClick={() => onToggle(computer.id)}>
              <ComputerTile computer={computer} size={22} />
              <span className="ade-acm-name" data-ph-mask="">{computerLabel(computer)}</span>
              <CheckMark on={checked} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
