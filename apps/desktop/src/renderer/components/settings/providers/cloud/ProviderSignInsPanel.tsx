/**
 * A computer's provider page (one-account providers: Grok, Cursor, Droid,
 * Copilot, Kimi, Devin, Qwen, Antigravity, OpenCode, Pi): the provider's
 * sign-ins in the ADE account, as cards, and which one this computer uses.
 *
 * - On an own computer, "In use here" is the sign-in this computer has: its
 *   own, or the account's that came down where it had none. The other cards
 *   say how to use them there, with no button that would fail.
 * - On a cloud computer, "In use here" is the one it applied, and the others
 *   offer "Use on ADE Cloud" (the choice is account-wide).
 * - Antigravity on a person's own computer: its OS keyring state (the
 *   Keychain, Credential Manager or the keyring), with "Allow on this
 *   computer" only on this computer's own page.
 * - Copilot: this computer's GitHub CLI login (`GitHubCliLoginRow`), turned
 *   on only on its own page, off from any page with that page's pin.
 *
 * Reads go to the page's machine (`useSettingsMachineScope().pin`), on open
 * and on `providerLogins.onChanged`, keyed on the pin's key. Writes are
 * account-wide and go through This computer, with the pin of the flow's start.
 * No timer and no poll.
 */
import React, { useCallback, useMemo, useRef } from "react";
import { UserCircle } from "@phosphor-icons/react";
import type { ProviderLoginProvider, ProviderLoginStatus } from "../../../../../shared/types/providerLogins";
import { COLORS, SANS_FONT, outlineButton } from "../../../lanes/laneDesignTokens";
import { useSettingsMachineScope } from "../../SettingsMachineScope";
import { signInMachineWords } from "../signInSheetParts";
import { COPILOT_REPO_LINE, keyringAllowWords } from "./adeCloudSignInModel";
import { inUseCard, previousPick, signInCardGroups, type SignInCardModel } from "./adeCloudPageModel";
import { SignInAccountCard } from "./SignInAccountCard";
import { confirmRemoveSignIn, confirmUseOnCloud, useSignInWrites } from "./signInWrites";
import { useAllowAntigravityKeychain } from "./useAllowKeychain";
import { Banner } from "../../../ui/notice/Banner";
import { usePinnedProviderLoginStatus } from "./usePinnedProviderLoginStatus";
import { GitHubCliLoginRow } from "./GitHubCliLoginRow";
import { useHeldWrites } from "./useHeldWrites";
import { useThisComputerPin } from "./useAdeCloudSignIns";
import { useAdeCloudEnabled } from "../../../../state/cloudAccess";
import { useAccountMachineNames, withMachineNames } from "./useAccountMachineNames";
import { BRAND } from "../../../../../shared/brand";
import type { WhereLabel } from "../computers/computerSignInsModel";

const noteStyle: React.CSSProperties = { fontSize: 12, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.45 };

export function ProviderSignInsPanel({
  provider,
  providerLabel,
  whereOf = null,
}: {
  provider: ProviderLoginProvider;
  providerLabel: string;
  /** Each card's read-only "where" (the computers it is on), from "On each computer". */
  whereOf?: ((keys: readonly string[]) => WhereLabel) | null;
}) {
  const { pin, isThisMachine, machineName } = useSettingsMachineScope();
  const pageKey = pin?.key ?? null;
  const { accountPin, keyringIsThisComputer } = useThisComputerPin();
  const { held, hold } = useHeldWrites();
  const cloudOn = useAdeCloudEnabled();

  // ── The page machine's read ──
  const { status, apply: applyPageStatus, refresh } = usePinnedProviderLoginStatus({
    provider,
    pin,
    warning: "[providers] reading the account's sign-ins for this page failed",
  });

  // ── Writes: through This computer; its status is this page's only when the page is This computer ──
  const pageKeyRef = useRef(pageKey);
  pageKeyRef.current = pageKey;
  const { busy, runWrite } = useSignInWrites({
    keyRef: pageKeyRef,
    onStatus: useCallback((next: ProviderLoginStatus | undefined, keyAtStart: string | null) => {
      // The write answered from This computer: that status is this page's only on This computer's page.
      if (next && isThisMachine) applyPageStatus(keyAtStart, next);
      else refresh();
    }, [applyPageStatus, isThisMachine, refresh]),
    warning: "[providers] changing a sign-in from a computer's page failed",
  });
  const { allowing, allow } = useAllowAntigravityKeychain(runWrite, accountPin);
  // A GitHub CLI write answers from the page's own machine: `applyPageStatus` keeps it while the page still shows that machine.

  // Each sign-in's computer by the name the account's machine list gives it now.
  const machineNames = useAccountMachineNames();
  const account = useMemo(
    () => (status ? { state: "ok" as const, status: withMachineNames(status, machineNames) } : { state: "loading" as const }),
    [machineNames, status],
  );
  const now = Date.now();
  const groups = useMemo(
    () => signInCardGroups(provider, account, held, now),
    // `now` changes every render; the cards only need it when a read lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [account, held, provider],
  );

  if (!status) return null;
  const row = status.providers.find((entry) => entry.provider === provider) ?? null;
  // Copilot (and any provider) follows its carry state: a provider the account doesn't carry has no cards.
  if (row?.carry !== "carried") return null;
  const cardCount = groups.reduce((sum, group) => sum + group.cards.length, 0);
  const cloudComputer = status.thisComputer.cloudComputer;
  const keychain = provider === "antigravity" ? row.keychain ?? null : null;
  // Copilot's GitHub CLI login: on an own computer its row, on a cloud computer where to turn it on.
  // Only Copilot on ADE Cloud uses the copy, so without ADE Cloud there is no row.
  const ghCli = provider === "copilot" && cloudOn ? row.ghCli ?? null : null;
  const ghCliCloudLine = provider === "copilot" && !ghCli && cloudComputer;
  // This computer's copy in the account can't be read here (another key wrote it, or a newer ADE):
  // capture keeps it, so the person removes it, and this computer saves its own sign-in again.
  const unreadableKey = row.local.state === "account_unreadable" ? row.local.key : null;
  // Nothing to show: no sign-in in the account, nothing is captured here, no keyring to allow, no GitHub CLI login.
  if (cardCount === 0 && status.thisComputer.capture === "off" && !keychain && !ghCli && !ghCliCloudLine && !unreadableKey) return null;

  const machineWords = signInMachineWords(isThisMachine, machineName);
  const keyringWords = keyringAllowWords(keychain?.store);
  const inUseHere = (card: SignInCardModel): boolean => {
    if (!cloudComputer) return row.local.key != null && card.keys.includes(row.local.key);
    const applied = (status.applied ?? []).find((entry) => entry.place === card.place);
    return applied?.state === "applied" && applied.key != null && card.keys.includes(applied.key);
  };

  const pickOnCloud = (card: SignInCardModel) => {
    const current = inUseCard(groups, card.place);
    void confirmUseOnCloud({
      provider,
      key: card.key,
      slot: card.slot,
      name: card.name,
      current: current ? { key: current.key, name: current.name } : null,
      previous: previousPick(account, card.place),
      place: card.place,
      busyId: `use:${card.key}`,
      pin: accountPin,
      runWrite,
    });
  };

  return (
    <section className="kit-card" data-testid="provider-sign-ins-panel" data-provider={provider}>
      {/* Not the provider's sign-in (that comes first on the page): the
          copies the person's account keeps for their computers. */}
      <header className="kit-card-head">
        <UserCircle size={14} />
        {providerLabel} sign-ins across your computers
        {cardCount ? <span className="kit-card-head-count">{cardCount}</span> : null}
      </header>
      <div className="kit-card-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <span style={noteStyle}>
          Your {BRAND.NAME} account keeps a copy of each {providerLabel} sign-in, so your other computers can use it.
        </span>
        {unreadableKey ? (
          <Banner
            layout="inline"
            model={{
              id: `sign-in-unreadable-${unreadableKey}`,
              tone: "warning",
              title: `${BRAND.NAME} can't read this computer's ${providerLabel} sign-in in your account.`,
              detail: `Remove it, and ${BRAND.NAME} saves this computer's sign-in again.`,
              actions: [{
                label: "Remove from account",
                busy: busy.has(`remove:${unreadableKey}`),
                onClick: () => {
                  void confirmRemoveSignIn({
                    keys: [unreadableKey],
                    providerLabel,
                    origin: "this computer",
                    originIsThisComputer: true,
                    pin: accountPin,
                    hold,
                    runWrite,
                  });
                },
              }],
            }}
          />
        ) : null}
        {cardCount === 0 ? (
          unreadableKey ? null : <span style={noteStyle}>None yet.</span>
        ) : (
          groups.map((group) => (
            <div key={group.place} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {group.title ? (
                <span style={{ fontSize: 12, fontWeight: 600, fontFamily: SANS_FONT, color: COLORS.textSecondary }}>{group.title}</span>
              ) : null}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12, alignItems: "stretch" }}>
                {group.cards.map((card) => (
                  <SignInAccountCard
                    key={card.key}
                    card={card}
                    busy={busy.has(`use:${card.key}`) || busy.has(`remove:${card.key}`)}
                    whereLabel={whereOf ? whereOf(card.keys) : null}
                    where={cloudComputer
                      ? { kind: "cloud-computer", inUseHere: inUseHere(card) }
                      : { kind: "own-computer", inUseHere: inUseHere(card), machineWords }}
                    onUse={cloudComputer ? () => pickOnCloud(card) : undefined}
                    onRemove={() => {
                      void confirmRemoveSignIn({
                        keys: card.keys,
                        name: card.name,
                        providerLabel,
                        origin: card.origin,
                        originIsThisComputer: card.originIsThisComputer,
                        pin: accountPin,
                        hold,
                        runWrite,
                      });
                    }}
                  />
                ))}
              </div>
            </div>
          ))
        )}
        {provider === "copilot" && cardCount > 0 ? <span style={noteStyle}>{COPILOT_REPO_LINE}</span> : null}
        {provider === "pi" ? <span style={noteStyle}>Pi's Claude sign-in stays on each computer.</span> : null}
        {ghCli ? (
          <GitHubCliLoginRow
            row={row}
            gh={ghCli}
            status={status}
            pin={pin}
            pageKey={pageKey}
            isThisMachine={isThisMachine}
            machineName={machineName}
            onStatus={applyPageStatus}
          />
        ) : null}
        {ghCliCloudLine ? (
          <span style={{ ...noteStyle, borderTop: `1px solid ${COLORS.borderMuted}`, paddingTop: 12 }}>
            A cloud computer does not copy a GitHub CLI login. Turn it on on the computer where you use the GitHub CLI.
          </span>
        ) : null}
        {keychain ? (
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", borderTop: `1px solid ${COLORS.borderMuted}`, paddingTop: 12 }}>
            <span style={{ ...noteStyle, flex: "1 1 240px" }}>
              {/* Only this computer's ADE can ask its OS keyring; another computer's page says where to do it. */}
              {isThisMachine ? keychain.message : `Allow it on ${machineName}. ${BRAND.NAME} reads a computer's OS keyring only on that computer.`}
            </span>
            {isThisMachine && keyringIsThisComputer && keychain.canAllow ? (
              <button
                type="button"
                disabled={allowing}
                aria-busy={allowing || undefined}
                aria-label={keyringWords.aria}
                onClick={allow}
                style={outlineButton({ height: 28, padding: "0 11px", fontSize: 12 })}
              >
                {/* A copy is in the account: copying again is only for a newer sign-in here. */}
                {allowing ? keyringWords.waiting : keychain.allowedAt ? "Copy again" : keyringWords.label}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
