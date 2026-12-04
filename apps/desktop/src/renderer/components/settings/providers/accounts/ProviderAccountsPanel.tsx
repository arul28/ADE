/**
 * Settings → Agents & Models → Claude Code / Codex CLI → Accounts.
 *
 * One machine can hold several logins for these two providers, because both
 * keep their whole signed-in identity inside one config directory and both
 * honour an env var that names it. This panel is the only place that set of
 * accounts is visible: which ones exist, which one new chats use, how much room
 * each has left, and how to add another without disturbing the ones already
 * signed in.
 *
 * Layout: one slim routing strip (smart balance, auto-start), then one card per
 * account in a responsive grid, so a wide window shows accounts side by side
 * instead of stretching one row across it. Each card's usage IS the top-bar
 * popover's `UsageAccountRow` (email, pace pill, reset credit, meters), so the
 * two surfaces draw one account the same way.
 *
 * With `where` (the provider page), each card also names the computers its
 * account is on, and the accounts that are only on other computers follow as
 * cards with no actions: every action here runs on the page's machine.
 *
 * The routing switches are gated on the fact that makes them meaningful —
 * smart balance on there being more than one account, auto-start on the
 * provider reporting a five-hour window — because an inert switch still reads
 * as a promise.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowsClockwise } from "@phosphor-icons/react";
import { COLORS, SANS_FONT, outlineButton } from "../../../lanes/laneDesignTokens";
import { ProviderPanel } from "../../providerSectionPrimitives";
import { SettingsToggle } from "../../primitives/SettingsControls";
import { confirmDialog } from "../../../ui/dialog";
import { Banner } from "../../../ui/notice/Banner";
import { useUsageSnapshot } from "../../../usage/useUsageSnapshot";
import { usePrefersReducedMotion } from "../../../../hooks/usePrefersReducedMotion";
import {
  countProviderLogins,
  isBaseProviderInstance,
  providerAccountName,
  type ProviderInstance,
  type ProviderInstanceProvider,
} from "../../../../../shared/types/providerInstances";
import { accountLimitRow, accountSignedOut, providerOffersAutoStart } from "./accountPresentation";
import { HintDot } from "./HintDot";
import { AccountCard, type CardState, type ClaudeAccountSettingPatch, type RowMenuAction } from "./AccountCard";
import { useAccountSignInSheet } from "../AccountSignInSheet";
import { pinnedProviderInstances, useProviderInstances } from "./useProviderInstances";
import { useProvidersPlace, useSettingsMachineScope } from "../../SettingsMachineScope";
import { checkProviderSignIn } from "../../../../lib/providerSignInCheck";
import { providerActionMessage } from "../providerErrorMessage";
import { CompactionSettings } from "../CompactionSettings";
import { AdeCloudPassLink, passAccountLine, passAccountTitle, useComputerPassRows } from "../cloud/passAccounts";
import { claudePassKeyOfAccountId, isClaudePassAccountId } from "../../../../../shared/types/providerLogins";
import { BRAND } from "../../../../../shared/brand";
import { AccountPlaces, AccountRows, AddAccountButton, AskComputersButton, type AccountsWhere } from "../computers/AccountPlaces";
import { picksComputers } from "../computers/AccountComputersMenu";
import { ElsewhereAccountCard } from "./ElsewhereAccountCard";
import { accountOfInstance, countedAccounts, signsInOnEach, type ProviderAccount, type SignInComputer } from "../computers/computerSignInsModel";

export const SMART_BALANCE_HINT =
  "On: each new chat goes to the account furthest behind the pace needed to use its weekly room before it resets, after counting the chats already running there, so no account's room expires unused and no account is stacked with more work than it can finish. A chat that hits a usage limit moves to another account that still has room. Off: new chats use the account marked New chats. Click an account to use it.";
const AUTO_START_HINT =
  `When a 5-hour window ends, ${BRAND.NAME} sends one tiny request on the cheapest model so the next window starts right away. Each request is logged with its cost.`;

/** One routing switch in the strip: switch, name, (?). */
export function RoutingSwitch({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <SettingsToggle checked={checked} onChange={onChange} label={label} />
      <span style={{ fontSize: 12, fontWeight: 500, fontFamily: SANS_FONT, color: checked ? COLORS.textPrimary : COLORS.textSecondary }}>
        {label}
      </span>
      <HintDot label={label} text={hint} />
    </span>
  );
}

/**
 * An account in a sentence: its email, or "this account" when it has none.
 * `startsSentence` capitalizes the fallback.
 */
function accountPhrase(instance: ProviderInstance, startsSentence = false): string {
  return instance.account?.email?.trim() || (startsSentence ? "This account" : "this account");
}

const CARD_MIN_WIDTH = 290;
const CARD_GAP = 10;

/**
 * How many card columns the grid uses. As many as fit, then evened out over
 * the rows: four cards that fit three across go two by two instead of three
 * and a widow, and two cards never leave an empty column beside them.
 */
function balancedColumns(count: number, width: number): number {
  if (count <= 1 || width <= 0) return 1;
  const fit = Math.max(1, Math.floor((width + CARD_GAP) / (CARD_MIN_WIDTH + CARD_GAP)));
  const rows = Math.ceil(count / Math.min(fit, count));
  return Math.ceil(count / rows);
}

/** The grid's content width, kept current as the window resizes. */
function useElementWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next !== undefined) setWidth(next);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export function ProviderAccountsPanel({
  provider,
  providerLabel,
  signIn = null,
  where = null,
  onAddOpened = null,
  focusInstanceId = null,
  onFocusHandled = null,
}: {
  provider: ProviderInstanceProvider;
  providerLabel: string;
  /** The provider's own sign-in on the page's machine. Never folded: it can hold an open sheet. */
  signIn?: React.ReactNode;
  /** The computers each account is on. */
  where?: AccountsWhere | null;
  /** Set when the link here asks to add an account: the sheet opens once, then this runs. */
  onAddOpened?: (() => void) | null;
  /** Set when a link targets one account's card (e.g. top-bar signed-out chip). */
  focusInstanceId?: string | null;
  /** Clears the link parameter once the target card has been focused. */
  onFocusHandled?: (() => void) | null;
}) {
  // Accounts belong to the machine the Settings page is showing.
  const { pin } = useSettingsMachineScope();
  const place = useProvidersPlace();
  const { instances, settings, loading, bridgeMissing, error, reload, saveSettings } =
    useProviderInstances(provider);
  // The usage numbers come from the same machine as the accounts.
  const { snapshot } = useUsageSnapshot({ pin });
  /** The computers an account can be put on, when there is more than one. */
  const choosing = place === "everywhere" && where != null && where.computers.length > 1;
  const signInSheet = useAccountSignInSheet({
    provider,
    providerLabel,
    // DAEX Cloud uses the main account, never an added one.
    useOn: choosing && !signsInOnEach(provider) ? where.computers.filter((computer) => computer.kind !== "cloud") : null,
    onChanged: (signedIn) => {
      void reload();
      where?.refresh();
      // A new login may be another account: the provider's own check on this
      // machine, which also drops the caches the pickers and cards read.
      if (signedIn) void checkProviderSignIn(provider, pin);
    },
  });
  const openSheet = signInSheet.open;
  const reducedMotion = usePrefersReducedMotion();
  const nowMs = Date.now();

  const [actionError, setActionError] = useState<string | null>(null);
  const [highlightedInstanceId, setHighlightedInstanceId] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const gridWidth = useElementWidth(gridRef);

  // A copy of another account's login is a card, not an account: it adds no
  // quota, so it neither counts in the header nor makes balancing meaningful.
  const loginCount = countProviderLogins(instances);
  // Also while it is on: hiding a switch that is still on (two accounts that
  // became copies of one login) left balancing armed with no way to see it.
  const showSmartBalance = loginCount >= 2 || settings.smartBalance === true;
  const showAutoStart = providerOffersAutoStart(snapshot, provider);
  const nextPickId = snapshot?.balanceNext?.find((entry) => entry.provider === provider)?.instanceId ?? null;
  // A cloud computer holds each Claude pass as an account; their state comes from its own status, read only then.
  const hasPassAccounts = provider === "claude" && instances.some((instance) => isClaudePassAccountId(instance.id));
  const passRows = useComputerPassRows(hasPassAccounts, pin);

  useEffect(() => {
    if (!onAddOpened || loading || bridgeMissing) return;
    openSheet({ existing: null });
    onAddOpened();
  }, [bridgeMissing, loading, onAddOpened, openSheet]);

  useEffect(() => {
    if (!focusInstanceId || loading || bridgeMissing) return;
    const matched = instances.find((entry) => entry.id === focusInstanceId);
    if (!matched) {
      if (instances.length > 0) onFocusHandled?.();
      return;
    }
    const card = cardRefs.current.get(matched.id);
    if (card) {
      card.scrollIntoView?.({ block: "center", behavior: reducedMotion ? "auto" : "smooth" });
      const signInButton = card.querySelector<HTMLButtonElement>("[data-account-sign-in-button]");
      (signInButton ?? card).focus?.({ preventScroll: true });
    }
    setHighlightedInstanceId(matched.id);
    onFocusHandled?.();
  }, [bridgeMissing, focusInstanceId, instances, loading, onFocusHandled, reducedMotion]);

  useEffect(() => {
    if (!highlightedInstanceId) return;
    const timer = window.setTimeout(() => {
      setHighlightedInstanceId((current) => (current === highlightedInstanceId ? null : current));
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [highlightedInstanceId]);

  const run = useCallback(
    async (work: () => Promise<unknown>) => {
      setActionError(null);
      try {
        await work();
        await reload();
      } catch (err) {
        // The store is the authority on what is allowed, so its sentence is
        // shown verbatim rather than replaced with a guess about why.
        setActionError(providerActionMessage(err, "That account change did not go through."));
      }
    },
    [reload],
  );

  const onAction = useCallback(
    (action: RowMenuAction, instance: ProviderInstance) => {
      const api = pinnedProviderInstances(pin);
      if (!api) return;
      if (action === "signIn") {
        openSheet({ existing: instance });
        return;
      }
      if (action === "signOut") {
        void confirmDialog({
          title: "Sign out",
          message: isBaseProviderInstance(instance)
            ? `Sign ${accountPhrase(instance)} out of ${providerLabel}? This is this computer's own login, so the ${providerLabel} command in your terminal is signed out too.`
            : `Sign ${accountPhrase(instance)} out of ${providerLabel}? The card stays; Sign in puts a login back.`,
          confirmLabel: "SIGN OUT",
          destructive: true,
        }).then((ok) => {
          if (ok) void run(() => api.signOut({ id: instance.id }));
        });
        return;
      }
      const signedIn = instance.signedIn || instance.loginBroken === true;
      void confirmDialog({
        title: "Remove account",
        message: signedIn
          ? `Remove ${accountPhrase(instance)} from ${providerLabel}? It is signed out first, so adding it again starts from a fresh sign-in.`
          : `Remove ${accountPhrase(instance)} from ${providerLabel}?`,
        confirmLabel: "REMOVE",
        destructive: true,
      }).then((ok) => {
        if (!ok) return;
        let signOutError: string | undefined;
        void run(async () => {
          signOutError = (await api.remove({ id: instance.id })).signOutError;
        }).then(() => {
          if (signOutError) setActionError(`${accountPhrase(instance, true)} was removed, but its sign-in could not be cleared. ${signOutError}`);
        });
      });
    },
    [openSheet, pin, providerLabel, run],
  );

  const setClaudeSetting = useCallback(
    (instance: ProviderInstance, settings: ClaudeAccountSettingPatch) => {
      const api = pinnedProviderInstances(pin);
      if (!api) return;
      void run(async () => {
        await api.setSettings({ provider, instanceId: instance.id, settings });
        // An older ADE on the target machine accepts a setting it does not
        // know and saves nothing. Read the account back, so that is an error
        // and not a menu that closes with the old value still in it.
        const saved = (await api.list({ provider })).find((entry) => entry.id === instance.id);
        const dropped = (Object.keys(settings) as Array<keyof ClaudeAccountSettingPatch>)
          .some((key) => (saved?.[key] ?? null) !== (settings[key] ?? null));
        if (dropped) throw new Error(`That setting was not saved — update ${BRAND.NAME} on that computer and try again.`);
      });
    },
    [pin, provider, run],
  );

  const signedOutById = useMemo(() => {
    const out = new Map<string, boolean>();
    for (const instance of instances) out.set(instance.id, accountSignedOut(snapshot, provider, instance));
    return out;
  }, [instances, provider, snapshot]);

  /**
   * Picking an account means "use this one": it turns smart balance off when
   * it was on, then makes the account the one new chats start on.
   */
  const selectAccount = useCallback(
    async (instance: ProviderInstance) => {
      const api = pinnedProviderInstances(pin);
      if (!api) return;
      if (!settings.smartBalance && instance.isDefault) return;
      if (settings.smartBalance) await saveSettings({ smartBalance: false });
      if (!instance.isDefault) await run(() => api.setDefault({ id: instance.id }));
    },
    [pin, run, saveSettings, settings.smartBalance],
  );

  /**
   * Bring a replaced login back. A copy of THIS account is the natural slot:
   * signing it in to the replaced email turns two cards of one login back into
   * two accounts. A copy of a different login is not that slot, and neither is
   * the machine's own login (re-signing it would move the terminal's `claude`
   * too), so without one a new account is added, named after the email.
   */
  const restoreReplaced = useCallback(
    (instance: ProviderInstance, email: string) => {
      const slot = instances.find((candidate) => (
        candidate.sameLoginAs === instance.id && !isBaseProviderInstance(candidate)
      ));
      if (slot) openSheet({ existing: slot });
      else openSheet({ existing: null, email });
    },
    [instances, openSheet],
  );

  /**
   * One notice for each lost login. A login copied into several accounts, then
   * replaced in each, would otherwise warn on every card. The notice goes on
   * the card that lost it last.
   */
  const replacedNoticeIds = useMemo(() => {
    const latest = new Map<string, ProviderInstance>();
    for (const instance of instances) {
      const email = instance.replacedAccount?.email.trim().toLowerCase();
      if (!email) continue;
      const held = latest.get(email);
      if (!held || (held.replacedAccount?.replacedAt ?? "") < (instance.replacedAccount?.replacedAt ?? "")) {
        latest.set(email, instance);
      }
    }
    return new Set([...latest.values()].map((instance) => instance.id));
  }, [instances]);

  /** Dismissing the notice forgets the lost login on every card that held it. */
  const dismissReplaced = useCallback(
    (email: string) => {
      const api = pinnedProviderInstances(pin);
      if (!api?.dismissReplaced) return;
      const key = email.trim().toLowerCase();
      const ids = instances
        .filter((instance) => instance.replacedAccount?.email.trim().toLowerCase() === key)
        .map((instance) => instance.id);
      void run(async () => {
        for (const id of ids) await api.dismissReplaced({ id });
      });
    },
    [instances, pin, run],
  );

  // A refusal is filed at the top of the panel, which on a machine with ten
  // accounts is far above the card whose menu you just used. Scrolled out of
  // sight it reads as "nothing happened", so the alert brings itself into view.
  useEffect(() => {
    const node = errorRef.current;
    if (!node || typeof node.scrollIntoView !== "function") return;
    node.scrollIntoView({ block: "nearest" });
  }, [actionError, error]);

  // No bridge means no accounts to talk about. The page is still complete
  // without this panel, so it says nothing rather than apologising.
  if (bridgeMissing) {
    return signIn || where ? (
      <ProviderPanel title="Accounts" lead={signIn} actions={where ? <AskComputersButton where={where} /> : null}>
        {where ? <AccountRows provider={provider} accounts={where.accounts} where={where} /> : null}
      </ProviderPanel>
    ) : null;
  }

  const shownError = actionError ?? error;
  /** A checked computer signs in right here when the login can't be copied to it. */
  const signInOn = (email: string | null) => (computers: readonly SignInComputer[]) => signInSheet.openEach(computers.flatMap((computer) => {
    const read = where?.signIns.reads.get(computer.id);
    const reach = where?.signIns.reach(computer.id);
    if (!reach) return [];
    // Its signed-out login first, so the sign-in lands there and not beside it.
    const empty = read?.state === "ok" ? read.instances?.find((entry) => entry.provider === provider && !entry.signedIn && !isClaudePassAccountId(entry.id)) : undefined;
    return [{
      existing: empty ?? null,
      ...(email ? { email } : {}),
      machine: { pin: reach.pin, isThisMachine: computer.kind === "this", machineName: computer.name },
    }];
  }));
  const chooseFor = (account: ProviderAccount) => (choosing && picksComputers(provider, account)
    ? { where, account, onSignIn: signInOn(account.kind === "account" ? account.title : null) }
    : null);
  /** The account of each card, as the computers list names it. A pass is DAEX Cloud's, not a computer's login. */
  const whereOf = new Map(where
    ? instances.flatMap((instance) => {
        const account = isClaudePassAccountId(instance.id) ? null : accountOfInstance(where.accounts, instance, where.computerId);
        return account ? [[instance.id, account] as const] : [];
      })
    : []);
  const carded = new Set(whereOf.values());
  const elsewhere = !where || (loading && instances.length === 0)
    ? []
    : where.accounts.filter((account) => !carded.has(account)
      && (!account.named || !account.places.length || account.places.some((entry) => entry.computer.id !== where.computerId)));
  // A card shows an account's usage; a saved key, a copy in the account alone and a sign-in that names nobody are slim rows.
  const elsewhereCards = elsewhere.filter((account) => account.kind === "account" && account.named && account.places.length > 0);
  const elsewhereRows = elsewhere.filter((account) => !elsewhereCards.includes(account));
  const columns = balancedColumns(instances.length + elsewhereCards.length, gridWidth);
  const titles = where?.accounts.map((account) => account.title) ?? [];
  /** Usage is kept per email, so two accounts with one email have none to show apart. */
  const usageEmail = (title: string) => (title.includes("@") && titles.filter((entry) => entry === title).length === 1 ? title : null);

  return (
    <>
      <ProviderPanel
        title="Accounts"
        count={where ? countedAccounts(where.accounts).length : loginCount}
        bodyStyle={{ gap: 12 }}
        lead={signIn}
        actions={
          <>
            {where ? <AskComputersButton where={where} /> : null}
            <AddAccountButton
              where={signsInOnEach(provider) ? where : null}
              style={outlineButton({ height: 26, padding: "0 10px", fontSize: 12 })}
              onAddHere={() => openSheet({ existing: null })}
              onAddOn={signInOn(null)}
            />
          </>
        }
      >
        {shownError ? (
          <div ref={errorRef} tabIndex={-1}>
            <Banner
              layout="inline"
              model={{ id: "provider-accounts-error", tone: "error", title: shownError }}
            />
          </div>
        ) : null}

        {showSmartBalance || showAutoStart ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              columnGap: 22,
              rowGap: 8,
              padding: "8px 12px",
              borderRadius: 10,
              border: `1px solid ${COLORS.borderMuted}`,
              background: COLORS.recessedBg,
            }}
          >
            {place === "everywhere" ? (
              <span style={{ fontSize: 12, fontFamily: SANS_FONT, color: COLORS.textMuted }}>On this computer:</span>
            ) : null}
            {showSmartBalance ? (
              <RoutingSwitch
                label="Smart balance"
                hint={SMART_BALANCE_HINT}
                checked={settings.smartBalance}
                onChange={(next) => void saveSettings({ smartBalance: next })}
              />
            ) : null}
            {showAutoStart ? (
              <RoutingSwitch
                label="Auto-start 5-hour windows"
                hint={AUTO_START_HINT}
                checked={settings.autoStartWindows}
                onChange={(next) => void saveSettings({ autoStartWindows: next })}
              />
            ) : null}
            {showSmartBalance ? (
              <span style={{ marginLeft: "auto", fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textDim }}>
                {settings.smartBalance
                  ? "New chats go to the account furthest behind the pace needed to use its weekly room before it resets."
                  : "New chats use the account marked New chats."}
              </span>
            ) : null}
          </div>
        ) : null}

        {loading && instances.length === 0 ? (
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textDim }}>
            <ArrowsClockwise size={12} className="animate-spin motion-reduce:animate-none" />
            Reading accounts…
          </div>
        ) : null}

        <div
          ref={gridRef}
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gap: CARD_GAP,
            // Cards in one row share a height, so the grid's edges line up.
            alignItems: "stretch",
          }}
        >
          {instances.map((instance) => {
            const signedOut = signedOutById.get(instance.id) === true;
            const state: CardState = signedOut
              ? { kind: "signedOut" }
              : instance.sameLoginAs
                ? { kind: "copy" }
                : { kind: "ok" };
            const usable = state.kind === "ok";
            const badge = !usable
              ? null
              : settings.smartBalance && showSmartBalance
                ? (nextPickId === instance.id ? "Next chat" : null)
                : instance.isDefault ? "New chats" : null;
            const replaced = replacedNoticeIds.has(instance.id) ? instance.replacedAccount : undefined;
            const replacedNote = replaced ? (
              <Banner
                layout="inline"
                model={{
                  id: `replaced-${instance.id}`,
                  tone: "warning",
                  title: `${replaced.email} is signed out on this computer`,
                  detail: `A sign-in to ${providerAccountName(instance)} took its place, for example /login in a terminal. To change the account of a running CLI, use its actions pane.`,
                  actions: [{ label: "Sign it back in", onClick: () => restoreReplaced(instance, replaced.email) }],
                  dismiss: { onDismiss: () => dismissReplaced(replaced.email), label: `Dismiss: ${replaced.email} is signed out` },
                }}
              />
            ) : null;
            return (
              <AccountCard
                key={instance.id}
                instance={instance}
                cardRef={(node) => {
                  if (node) cardRefs.current.set(instance.id, node);
                  else cardRefs.current.delete(instance.id);
                }}
                highlighted={highlightedInstanceId === instance.id}
                compactionControl={instances.length > 1 ? <CompactionSettings provider={provider} account value={instance.compaction} onChange={async (compaction) => { await window.ade.providerInstances.setSettings({ provider, instanceId: instance.id, settings: { compaction } }, pin); await reload(); }} /> : null}
                onSetClaudeSetting={provider === "claude" ? setClaudeSetting : undefined}
                limitRow={accountLimitRow(snapshot, provider, instance, nowMs)}
                pin={pin}
                state={state}
                badge={badge}
                selectable={usable && !(!settings.smartBalance && instance.isDefault)}
                nowMs={nowMs}
                reducedMotion={reducedMotion}
                onSelect={() => void selectAccount(instance)}
                onAction={onAction}
                onSignIn={(target) => openSheet({ existing: target })}
                replacedNote={replacedNote}
                places={state.kind !== "copy" && whereOf.has(instance.id)
                  ? <AccountPlaces provider={provider} account={providerAccountName(instance)} places={whereOf.get(instance.id)!.places} choose={chooseFor(whereOf.get(instance.id)!)} />
                  : null}
                pass={isClaudePassAccountId(instance.id)
                  ? {
                    title: passAccountTitle(passRows.get(claudePassKeyOfAccountId(instance.id) ?? ""), nowMs),
                    line: <AdeCloudPassLink state={passAccountLine(passRows.get(claudePassKeyOfAccountId(instance.id) ?? ""), nowMs)} />,
                  }
                  : null}
              />
            );
          })}
          {elsewhereCards.map((account) => (
            <ElsewhereAccountCard
              key={account.id}
              provider={provider}
              name={account.title}
              email={usageEmail(account.title)}
              snapshot={snapshot}
              places={<AccountPlaces provider={provider} account={account.title} places={account.places} choose={chooseFor(account)} />}
              nowMs={nowMs}
              reducedMotion={reducedMotion}
            />
          ))}
        </div>

        {where ? <AccountRows provider={provider} accounts={elsewhereRows} where={where} /> : null}
      </ProviderPanel>

      {/* Outside the panel: a folded panel must still open its own sheet. */}
      {signInSheet.element}
    </>
  );
}
