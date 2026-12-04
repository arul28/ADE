import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Key, LockKey, SpinnerGap } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { PasswordItemSummary } from "../../../shared/types/passwords";
import { PASSWORDS_PERSON_CHECK_DECLINED } from "../../../shared/types/passwords";
import { ipcErrorMessage } from "../../lib/format";
import { isWebClientMode } from "../../lib/webClientMode";
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { AppleLogo } from "../ui/appleIcons";
import { cn } from "../ui/cn";
import { MENU_LABEL_CLASS, MENU_SEPARATOR_CLASS, MENU_SURFACE_CLASS } from "../ui/paneMenuTokens";
import { Z_LAYERS } from "../ui/zLayers";
import { withChatPin } from "./chatMachinePin";

/**
 * The key button on a card's password field: fill it from something the
 * person already saved, instead of copying it over by hand.
 *
 * - **Passwords & Secrets**: the list comes from the computer that runs the
 *   chat (its pin), so it holds exactly what that computer can use: synced
 *   items plus its own "this computer only" ones, never another computer's.
 *   A pick goes back to that computer by id (`onPick`), which reads the value
 *   there and answers the card. No value reaches this window.
 * - **Apple Passwords** (a Mac on Sonoma or later): the native menu under the
 *   field, where macOS offers AutoFill → Passwords. macOS fills the field;
 *   nothing is sent until the person saves.
 *
 * Not drawn on the web client, which never reads the vault.
 */
export function SavedValueKeyButton({
  pin,
  mode,
  site,
  allowLogins = true,
  disabled,
  fieldRef,
  ensureMasked,
  onPick,
  className,
  testIdPrefix,
}: {
  pin: OpenProjectBinding | null;
  /** `secret`: secrets (and logins' passwords when allowed); `login`: saved logins. */
  mode: "secret" | "login";
  /** The sign-in card's site: its own logins are listed first. */
  site?: string;
  /** False while the secret card writes a file the agent reads: no website passwords. */
  allowLogins?: boolean;
  disabled: boolean;
  /** The password field Apple AutoFill fills. */
  fieldRef: RefObject<HTMLInputElement | null>;
  /** Mask the field first: macOS offers Passwords only on a password field. */
  ensureMasked?: () => void;
  onPick: (item: PasswordItemSummary) => Promise<void>;
  className?: string;
  testIdPrefix: string;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PasswordItemSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const appleAutofill = window.ade?.passwords?.appleAutofillMenu;
  const hidden = isWebClientMode() || typeof window.ade?.passwords?.list !== "function";

  // Read fresh each time it opens, from the chat's computer.
  useEffect(() => {
    if (!open || hidden) return;
    let cancelled = false;
    setItems(null);
    setError(null);
    void withChatPin(pin, (chatPin) => window.ade.passwords.list({}, chatPin))
      .then((list) => { if (!cancelled) setItems(list); })
      .catch((cause: unknown) => { if (!cancelled) setError(ipcErrorMessage(cause)); });
    return () => { cancelled = true; };
  }, [open, hidden, pin?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => pickable(items ?? [], { mode, site, allowLogins, query }), [items, mode, site, allowLogins, query]);

  if (hidden) return null;

  const close = () => {
    setOpen(false);
    setQuery("");
    setError(null);
  };

  const pick = async (item: PasswordItemSummary) => {
    if (busyId) return;
    setBusyId(item.id);
    setError(null);
    try {
      await onPick(item);
      close();
    } catch (cause) {
      const message = ipcErrorMessage(cause);
      // The person's own "no" at Touch ID is not an error to show.
      if (message !== PASSWORDS_PERSON_CHECK_DECLINED) setError(message);
    } finally {
      setBusyId(null);
    }
  };

  const openAppleAutofill = () => {
    close();
    // After the menu has closed and given focus back: macOS offers Passwords
    // only while the password field itself has focus.
    requestAnimationFrame(() => {
      const field = fieldRef.current;
      if (!field || !appleAutofill) return;
      ensureMasked?.();
      field.focus();
      field.select();
      const rect = field.getBoundingClientRect();
      void appleAutofill({ x: rect.left, y: rect.bottom }).catch(() => undefined);
    });
  };

  const secrets = shown.filter((item) => item.kind === "secret");
  const logins = shown.filter((item) => item.kind === "login");
  const total = (items ?? []).length;

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        disabled={disabled}
        title="Use one you already saved"
        aria-label="Use one you already saved"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={`${testIdPrefix}-saved`}
        // Keep focus in the field, so Apple AutoFill still has its target.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => (open ? close() : setOpen(true))}
        className={className}
      >
        <Key size={12} weight={open ? "fill" : "regular"} />
      </button>
      <AnchoredMenu
        open={open}
        anchorRef={anchorRef}
        onClose={close}
        placement="top-end"
        zIndex={Z_LAYERS.popover}
        remeasureKey={`${items?.length ?? -1}:${shown.length}:${error ?? ""}`}
        role="menu"
        aria-label="Use one you already saved"
        data-testid={`${testIdPrefix}-saved-menu`}
        // React bubbles through the portal: the card under it must not take
        // Escape as "decline" or Enter as its own save.
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          }
        }}
        className={cn(MENU_SURFACE_CLASS, "flex w-[300px] max-w-[calc(100vw-16px)] flex-col")}
      >
        {total > 6 ? (
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={mode === "login" ? "Search logins" : "Search saved items"}
            aria-label="Search saved items"
            spellCheck={false}
            className="mx-1 mb-1 mt-0.5 h-7 rounded-md border border-fg/[0.08] bg-black/20 px-2 text-[11.5px] text-fg/85 outline-none placeholder:text-fg/30"
          />
        ) : null}
        <div className="max-h-[260px] overflow-y-auto">
          {items === null && !error ? (
            <div className="flex items-center gap-2 px-2 py-2 text-fg/45">
              <SpinnerGap size={12} className="motion-safe:animate-spin" /> Loading…
            </div>
          ) : null}
          {items !== null && shown.length === 0 ? (
            <div className="px-2 py-2 leading-[1.45] text-fg/45">
              {query ? "Nothing matches." : emptyLine(mode, allowLogins, total)}
            </div>
          ) : null}
          {secrets.length ? <div className={MENU_LABEL_CLASS}>Secrets</div> : null}
          {secrets.map((item) => (
            <SavedRow key={item.id} item={item} busy={busyId === item.id} disabled={Boolean(busyId)} onPick={pick} />
          ))}
          {logins.length ? <div className={MENU_LABEL_CLASS}>{mode === "login" ? "Saved logins" : "Logins (their password)"}</div> : null}
          {logins.map((item) => (
            <SavedRow key={item.id} item={item} busy={busyId === item.id} disabled={Boolean(busyId)} onPick={pick} matchSite={site} />
          ))}
        </div>
        {error ? <div role="alert" className="px-2 py-1.5 leading-[1.45] text-[color:var(--color-danger,#f87171)]">{error}</div> : null}
        {mode === "login" && items !== null ? (
          <div className="px-2 pb-1 pt-1 leading-[1.45] text-fg/38">Adds {site ?? "this site"} to the login you pick.</div>
        ) : null}
        {appleAutofill ? (
          <>
            <div className={MENU_SEPARATOR_CLASS} />
            <button
              type="button"
              role="menuitem"
              data-testid={`${testIdPrefix}-apple`}
              onClick={openAppleAutofill}
              className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left hover:bg-fg/[0.07]"
            >
              <AppleLogo size={12} />
              <span className="flex-1">From Apple Passwords…</span>
            </button>
          </>
        ) : null}
      </AnchoredMenu>
    </>
  );
}

function SavedRow({
  item,
  busy,
  disabled,
  onPick,
  matchSite,
}: {
  item: PasswordItemSummary;
  busy: boolean;
  disabled: boolean;
  onPick: (item: PasswordItemSummary) => void;
  matchSite?: string;
}) {
  const detail = item.kind === "secret"
    ? secretScopeLabel(item)
    : [item.username, item.sites[0]].filter(Boolean).join(" · ");
  const matches = Boolean(matchSite && item.sites.includes(matchSite));
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      data-testid="saved-value-item"
      onClick={() => onPick(item)}
      className="flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left hover:bg-fg/[0.07] disabled:opacity-60"
    >
      {busy ? <SpinnerGap size={12} className="flex-none motion-safe:animate-spin" /> : item.kind === "secret" ? <LockKey size={12} className="flex-none text-fg/45" /> : <Key size={12} className="flex-none text-fg/45" />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-fg/88", item.kind === "secret" && "font-mono")}>{item.title}</span>
        {detail ? <span className="truncate text-[10.5px] text-fg/42">{detail}</span> : null}
      </span>
      {matches ? <span className="flex-none text-[10px] text-fg/42">this site</span> : null}
    </button>
  );
}

/** Where a secret lives, in a few words: "Every project", "owner/repo", "this computer". */
function secretScopeLabel(item: Pick<PasswordItemSummary, "projectScope" | "deviceOnly">): string {
  const scope = item.projectScope;
  const where = scope === null
    ? "Every project"
    : scope.startsWith("repo:")
      ? scope.slice("repo:".length).split("/").slice(-2).join("/")
      : scope.startsWith("path:")
        ? scope.slice("path:".length).split(/[\\/]/).filter(Boolean).pop() ?? scope
        : scope;
  return item.deviceOnly ? `${where} · this computer only` : where;
}

/** What the menu lists, in order. Passkeys are never listed: they have no value to give. */
function pickable(
  items: readonly PasswordItemSummary[],
  options: { mode: "secret" | "login"; site?: string; allowLogins: boolean; query: string },
): PasswordItemSummary[] {
  const needle = options.query.trim().toLowerCase();
  const hit = (item: PasswordItemSummary) => !needle || [item.title, item.username ?? "", ...item.sites, item.projectScope ?? ""]
    .some((text) => text.toLowerCase().includes(needle));
  const logins = items
    .filter((item) => item.kind === "login" && item.hasPassword && hit(item))
    .sort((a, b) => {
      const aSite = options.site && a.sites.includes(options.site) ? 0 : 1;
      const bSite = options.site && b.sites.includes(options.site) ? 0 : 1;
      return aSite - bSite || a.title.localeCompare(b.title);
    });
  if (options.mode === "login") return logins;
  const secrets = items
    .filter((item) => item.kind === "secret" && hit(item))
    .sort((a, b) => a.title.localeCompare(b.title));
  return options.allowLogins ? [...secrets, ...logins] : secrets;
}

function emptyLine(mode: "secret" | "login", allowLogins: boolean, total: number): string {
  if (mode === "login") return "No saved logins on the computer running this chat.";
  if (total > 0 && !allowLogins) return "No saved secrets here. A login's password can't go to a file the agent reads.";
  return "Nothing saved in Passwords & Secrets on the computer running this chat.";
}
