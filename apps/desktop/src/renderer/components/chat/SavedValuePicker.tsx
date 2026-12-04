import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CaretDown, CaretRight, Key, LockKey, SpinnerGap } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { PasswordItemSummary } from "../../../shared/types/passwords";
import { PASSWORDS_PERSON_CHECK_DECLINED } from "../../../shared/types/passwords";
import { captureError } from "../../../shared/sentry/capture";
import { BRAND } from "../../../shared/brand";
import { isUnknownAdeActionMessage, isUnsupportedAdeActionError } from "../../../shared/codedError";
import { ipcErrorMessage } from "../../lib/format";
import { isWebClientMode } from "../../lib/webClientMode";
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { AppleLogo } from "../ui/appleIcons";
import { cn } from "../ui/cn";
import { Banner } from "../ui/notice";
import { MENU_LABEL_CLASS, MENU_SEPARATOR_CLASS, MENU_SURFACE_CLASS } from "../ui/paneMenuTokens";
import { Z_LAYERS } from "../ui/zLayers";
import { withChatPin } from "./chatMachinePin";

/** A plain menu row: `MENU_ITEM_CLASS` highlights through Radix, which this menu is not. */
const ROW_CLASS = "flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left hover:bg-fg/[0.07] disabled:opacity-60";
/** From this many items on, the menu gets a search box. */
const SEARCH_MIN_ITEMS = 7;

/** A brain with no Passwords (sync off, or none there): its domain or action is not callable. */
const PASSWORDS_DOMAIN_UNAVAILABLE = /Domain '[^']+' is unavailable in this runtime/i;

/**
 * The sentence the menu shows for a failed list or pick. A refusal of the
 * call itself is not an error to read out: on the list, the chat's computer
 * has no Passwords; on a pick (the list worked), it runs an older version
 * without the saved-pick actions.
 */
function savedPickErrorText(cause: unknown, step: "list" | "pick"): string {
  const message = ipcErrorMessage(cause);
  const refused = isUnknownAdeActionMessage(message) || isUnsupportedAdeActionError(cause) || PASSWORDS_DOMAIN_UNAVAILABLE.test(message);
  if (!refused) return message;
  return step === "pick" || isUnknownAdeActionMessage(message)
    ? `The computer running this chat needs a ${BRAND.NAME} update to use saved items.`
    : "Passwords & Secrets isn't available on the computer running this chat.";
}

/** A pick, and whether the person chose a login saved for another site than the card's. */
export type SavedValuePick = { item: PasswordItemSummary; otherSite: boolean };

/**
 * The key button on a card's password field: fill it from something the
 * person already saved, instead of copying it over by hand.
 *
 * - **Passwords & Secrets**: the list comes from the computer that runs the
 *   chat (its pin), so it holds exactly what that computer can use: synced
 *   items plus its own "this computer only" ones, never another computer's.
 *   A pick goes back to that computer by id (`onPick`), which reads the value
 *   there and answers the card. No value reaches this window. The secret
 *   card lists secrets only; the sign-in card lists the card site's logins,
 *   and other sites' behind "Other sites".
 * - **Apple Passwords** (a Mac on Sonoma or later): the native menu under the
 *   field, where macOS offers AutoFill → Passwords. macOS fills the field;
 *   nothing is sent until the person saves.
 *
 * Not drawn on the web client, which never reads the vault, nor where the
 * chat's computer is unknown.
 */
export function SavedValueKeyButton({
  pin,
  mode,
  site,
  disabled,
  fieldRef,
  ensureMasked,
  onPick,
  className,
  testIdPrefix,
}: {
  pin: OpenProjectBinding | null;
  /** `secret`: saved secrets; `login`: saved logins. */
  mode: "secret" | "login";
  /** The sign-in card's site: its own logins are listed first. */
  site?: string;
  disabled: boolean;
  /** The password field Apple AutoFill fills. */
  fieldRef: RefObject<HTMLInputElement | null>;
  /** Mask the field first: macOS offers Passwords only on a password field. */
  ensureMasked?: () => void;
  onPick: (pick: SavedValuePick) => Promise<void>;
  className?: string;
  testIdPrefix: string;
}) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PasswordItemSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showOtherSites, setShowOtherSites] = useState(false);
  const appleAutofill = window.ade?.passwords?.appleAutofillMenu;
  const hidden = !pin || isWebClientMode() || typeof window.ade?.passwords?.list !== "function";

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setError(null);
    setShowOtherSites(false);
  }, []);

  // Read fresh each time it opens, from the chat's computer.
  useEffect(() => {
    if (!open || hidden) return;
    let cancelled = false;
    setItems(null);
    setError(null);
    void withChatPin(pin, (chatPin) => window.ade.passwords.list({}, chatPin))
      .then((list) => { if (!cancelled) setItems(list); })
      .catch((cause: unknown) => { if (!cancelled) setError(savedPickErrorText(cause, "list")); });
    return () => { cancelled = true; };
  }, [open, hidden, pin?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // The card under the menu takes Escape as "decline": catch it first, close
  // only the menu, and give focus back to the field.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
      fieldRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, close, fieldRef]);

  // Keyboard users land in the menu once it has its rows: the search box
  // (which focuses itself) or the first item.
  const contentRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open || items === null) return;
    const content = contentRef.current;
    if (!content || content.contains(document.activeElement)) return;
    content.querySelector<HTMLElement>("input, [role=menuitem]:not(:disabled)")?.focus();
  }, [open, items]);

  const searching = query.trim().length > 0;
  const eligible = useMemo(() => pickable(items ?? [], { mode, site }), [items, mode, site]);
  const groups = useMemo(() => matching(eligible, query), [eligible, query]);
  const total = eligible.primary.length + eligible.others.length;

  if (hidden) return null;

  const pick = async (item: PasswordItemSummary, otherSite: boolean) => {
    if (busyId) return;
    setBusyId(item.id);
    setError(null);
    try {
      await onPick({ item, otherSite });
      close();
    } catch (cause) {
      // The person's own "no" at Touch ID is not an error to show.
      if (ipcErrorMessage(cause) !== PASSWORDS_PERSON_CHECK_DECLINED) setError(savedPickErrorText(cause, "pick"));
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
      void appleAutofill({ x: rect.left, y: rect.bottom }).catch((cause: unknown) => {
        captureError(cause, { level: "warning", handled: true, fingerprint: ["saved-value-picker", "apple-autofill-menu"] });
      });
    });
  };

  const othersShown = mode === "login" && (showOtherSites || searching);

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
        // No focus flicker out of the field; the menu takes focus once it has rows.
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
        remeasureKey={`${items?.length ?? -1}:${groups.primary.length}:${groups.others.length}:${othersShown}:${error ?? ""}`}
        role="menu"
        aria-label="Use one you already saved"
        data-testid={`${testIdPrefix}-saved-menu`}
        // React bubbles through the portal: the card under it must not take
        // Enter in the search box as its own save.
        onKeyDown={(event) => event.stopPropagation()}
        className={cn(MENU_SURFACE_CLASS, "w-[300px] max-w-[calc(100vw-16px)]")}
      >
        <div ref={contentRef} className="flex flex-col">
          {total >= SEARCH_MIN_ITEMS ? (
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={mode === "login" ? "Search logins" : "Search secrets"}
              aria-label={mode === "login" ? "Search logins" : "Search secrets"}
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
            {items !== null && searching && groups.primary.length === 0 && groups.others.length === 0 ? (
              <div className="px-2 py-2 leading-[1.45] text-fg/45">Nothing matches.</div>
            ) : null}
            {items !== null && !searching && groups.primary.length === 0 && !showOtherSites ? (
              <div className="px-2 py-2 leading-[1.45] text-fg/45">{emptyLine(mode, site, eligible.others.length)}</div>
            ) : null}
            {groups.primary.length ? (
              <div className={MENU_LABEL_CLASS}>{mode === "login" ? `Logins for ${site ?? "this site"}` : "Saved secrets"}</div>
            ) : null}
            {groups.primary.map((item) => (
              <SavedRow key={item.id} item={item} busy={busyId === item.id} disabled={Boolean(busyId)} onPick={(picked) => void pick(picked, false)} />
            ))}
            {mode === "login" && groups.others.length && !searching ? (
              <button
                type="button"
                aria-expanded={showOtherSites}
                data-testid={`${testIdPrefix}-other-sites`}
                onClick={() => setShowOtherSites((prev) => !prev)}
                className={cn(ROW_CLASS, "text-fg/55")}
              >
                {showOtherSites ? <CaretDown size={11} /> : <CaretRight size={11} />}
                <span className="flex-1">Other sites ({groups.others.length})</span>
              </button>
            ) : null}
            {othersShown && groups.others.length ? (
              <>
                <div className="px-2 pb-1 pt-0.5 leading-[1.45] text-fg/38">
                  You confirm it is you, then {site ?? "this site"} is added to the login you pick.
                </div>
                {groups.others.map((item) => (
                  <SavedRow key={item.id} item={item} busy={busyId === item.id} disabled={Boolean(busyId)} onPick={(picked) => void pick(picked, true)} />
                ))}
              </>
            ) : null}
          </div>
          {error ? (
            <div className="px-1 pt-1">
              <Banner layout="inline" model={{ id: `${testIdPrefix}-saved-error`, tone: "error", title: error, report: false }} />
            </div>
          ) : null}
          {mode === "login" && groups.primary.length ? (
            <div className="px-2 pb-1 pt-1 leading-[1.45] text-fg/38">Adds this page&apos;s exact address to the login you pick.</div>
          ) : null}
          {appleAutofill ? (
            <>
              <div className={MENU_SEPARATOR_CLASS} />
              <button type="button" role="menuitem" data-testid={`${testIdPrefix}-apple`} onClick={openAppleAutofill} className={ROW_CLASS}>
                <AppleLogo size={12} />
                <span className="flex-1">From Apple Passwords…</span>
              </button>
            </>
          ) : null}
        </div>
      </AnchoredMenu>
    </>
  );
}

function SavedRow({
  item,
  busy,
  disabled,
  onPick,
}: {
  item: PasswordItemSummary;
  busy: boolean;
  disabled: boolean;
  onPick: (item: PasswordItemSummary) => void;
}) {
  const detail = item.kind === "secret"
    ? secretScopeLabel(item)
    : [item.username, item.sites[0]].filter(Boolean).join(" · ");
  const Icon = item.kind === "secret" ? LockKey : Key;
  return (
    <button type="button" role="menuitem" disabled={disabled} data-testid="saved-value-item" onClick={() => onPick(item)} className={ROW_CLASS}>
      {busy ? <SpinnerGap size={12} className="flex-none motion-safe:animate-spin" /> : <Icon size={12} className="flex-none text-fg/45" />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-fg/88", item.kind === "secret" && "font-mono")}>{item.title}</span>
        {detail ? <span className="truncate text-[10.5px] text-fg/42">{detail}</span> : null}
      </span>
    </button>
  );
}

/** Where a secret lives, in a few words: "Every project", "owner/repo", "only on the chat's computer". */
function secretScopeLabel(item: Pick<PasswordItemSummary, "projectScope" | "deviceOnly">): string {
  const scope = item.projectScope;
  const where = scope === null
    ? "Every project"
    : scope.startsWith("repo:")
      ? scope.slice("repo:".length).split("/").slice(-2).join("/")
      : scope.startsWith("path:")
        ? scope.slice("path:".length).split(/[\\/]/).filter(Boolean).pop() ?? scope
        : scope;
  return item.deviceOnly ? `${where} · only on the chat's computer` : where;
}

/**
 * What the menu lists. The secret card: secrets. The sign-in card: logins with
 * a password, the card site's first (`primary`) and the rest (`others`).
 * Passkeys are never listed: they have no value to give.
 */
function pickable(
  items: readonly PasswordItemSummary[],
  options: { mode: "secret" | "login"; site?: string },
): { primary: PasswordItemSummary[]; others: PasswordItemSummary[] } {
  const byTitle = (a: PasswordItemSummary, b: PasswordItemSummary) => a.title.localeCompare(b.title);
  if (options.mode === "secret") {
    return { primary: items.filter((item) => item.kind === "secret").sort(byTitle), others: [] };
  }
  const logins = items.filter((item) => item.kind === "login" && item.hasPassword).sort(byTitle);
  const forSite = (item: PasswordItemSummary) => Boolean(options.site && item.sites.includes(options.site));
  return { primary: logins.filter(forSite), others: logins.filter((item) => !forSite(item)) };
}

/** The listed items that match the search box. */
function matching(
  groups: { primary: PasswordItemSummary[]; others: PasswordItemSummary[] },
  query: string,
): { primary: PasswordItemSummary[]; others: PasswordItemSummary[] } {
  const needle = query.trim().toLowerCase();
  if (!needle) return groups;
  const hit = (item: PasswordItemSummary) => [item.title, item.username ?? "", ...item.sites, item.projectScope ?? ""]
    .some((text) => text.toLowerCase().includes(needle));
  return { primary: groups.primary.filter(hit), others: groups.others.filter(hit) };
}

function emptyLine(mode: "secret" | "login", site: string | undefined, otherSites: number): string {
  if (mode === "secret") return "No saved secrets on the computer running this chat.";
  if (otherSites > 0) return `No saved login for ${site ?? "this site"} yet.`;
  return "No saved logins on the computer running this chat.";
}
