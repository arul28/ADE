import { useCallback, useEffect, useState } from "react";
import { GithubLogo } from "@phosphor-icons/react";
import { Banner } from "../ui/notice";
import { ModernRow, ModernRows, ModernSection, SettingsSelect, SettingsToggle } from "./primitives";
import { useSettingsMachineScope } from "./SettingsMachineScope";
import { captureError } from "../../../shared/sentry/capture";
import { saveProjectLocalConfig } from "../../lib/projectLocalConfig";
import { requirePin } from "../../state/repositoryScope";
import { AccountSettingNotices } from "./AccountSettingNotices";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";
import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey } from "../../../shared/accountSettingsScope";
import { fetchAccountStatus } from "../../lib/account";
import { WhereButton, useWhereComputers } from "./where/WhereButton";

/** The PR settings that follow the account (`projectConfigAccountLayer.ts`). */
const PR_ACCOUNT_KEYS = ["prs.deeplinkFooter", "prs.transcriptGists", "prs.pollIntervalSeconds", "prs.autoMapByBranch"] as const;
const PR_DEEPLINK_FOOTER_KEY = "prs.deeplinkFooter";

const CHECK_INTERVALS = [
  { value: "30", label: "30 seconds" },
  { value: "60", label: "1 minute" },
  { value: "120", label: "2 minutes" },
  { value: "300", label: "5 minutes" },
];
/** What `prPollingService` uses when nothing is set. */
const DEFAULT_CHECK_SECONDS = 60;

export function PrChatTranscriptsSection() {
  // Follows the ADE account for this repository; read and saved through the
  // machine the page shows.
  const { pin } = useSettingsMachineScope();
  const { computers } = useWhereComputers();
  const [configBusy, setConfigBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [transcriptGistsEnabled, setTranscriptGistsEnabled] = useState<boolean | null>(null);
  const [deeplinkFooterEnabled, setDeeplinkFooterEnabled] = useState<boolean | null>(null);
  const [accountUserId, setAccountUserId] = useState<string | null>(null);
  const [deeplinkFooterDefault, setDeeplinkFooterDefault] = useState<boolean>(true);
  /** True when the account holds an account-wide footer value, not just the built-in default. */
  const [deeplinkFooterDefaultSaved, setDeeplinkFooterDefaultSaved] = useState(false);
  const [deeplinkFooterByComputer, setDeeplinkFooterByComputer] = useState<Record<string, boolean>>({});
  const [checkSeconds, setCheckSeconds] = useState(DEFAULT_CHECK_SECONDS);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pinKey = pin?.key ?? null;
  const computerIdsKey = computers.map((c) => c.id).join(",");

  useEffect(() => {
    let cancelled = false;
    setTranscriptGistsEnabled(null);
    setDeeplinkFooterEnabled(null);
    setLoadFailed(false);
    Promise.resolve()
      .then(() => window.ade.projectConfig.get(requirePin(pin)))
      .then((snapshot) => {
        if (cancelled) return;
        setTranscriptGistsEnabled(snapshot.effective.github?.prTranscriptGists?.enabled === true);
        setDeeplinkFooterEnabled(snapshot.effective.github?.prDeeplinkFooter !== false);
        setCheckSeconds(snapshot.effective.github?.prPollingIntervalSeconds ?? DEFAULT_CHECK_SECONDS);
      })
      .catch((error: unknown) => {
        captureError(error, {
          tags: { feature: "pr_transcripts", action: "load" },
          fingerprint: ["pr_transcripts", "settings_load"],
          handled: true,
        });
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // Keyed on the pin's key: a rebuilt pin for the same machine is no reason to reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinKey, attempt]);

  const loadComputerOverrides = useCallback(async () => {
    try {
      const status = await fetchAccountStatus();
      const userId = status?.signedIn ? status.userId?.trim() || null : null;
      if (!userId || !window.ade.accountSettings?.get) {
        setAccountUserId(null);
        setDeeplinkFooterDefault(true);
        setDeeplinkFooterDefaultSaved(false);
        setDeeplinkFooterByComputer({});
        return;
      }
      const defaultRow = await window.ade.accountSettings.get({ scope: ACCOUNT_SCOPE_ALL, key: PR_DEEPLINK_FOOTER_KEY });
      const savedDefault = defaultRow?.ok && typeof defaultRow.value === "boolean" ? defaultRow.value : null;
      const baseDefault = savedDefault ?? true;
      const overrides: Record<string, boolean> = {};
      await Promise.all(computers.map(async (computer) => {
        const key = accountDeviceSettingKey(computer.id, PR_DEEPLINK_FOOTER_KEY);
        if (!key) return;
        const row = await window.ade.accountSettings?.get({ scope: ACCOUNT_SCOPE_ALL, key });
        if (row?.ok && typeof row.value === "boolean") overrides[computer.id] = row.value;
      }));
      setAccountUserId(userId);
      setDeeplinkFooterDefault(baseDefault);
      setDeeplinkFooterDefaultSaved(savedDefault !== null);
      setDeeplinkFooterByComputer(overrides);
    } catch (error) {
      captureError(error, {
        tags: { feature: "pr_deeplink_footer", action: "load_overrides" },
        fingerprint: ["pr_deeplink_footer", "load_overrides"],
        handled: true,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computerIdsKey]);

  useEffect(() => {
    void loadComputerOverrides();
    const stopRows = window.ade?.accountSettings?.onChanged?.(() => { void loadComputerOverrides(); });
    return () => { stopRows?.(); };
  }, [loadComputerOverrides, attempt]);

  const handleToggleDeeplinkFooter = async (enabled: boolean) => {
    setConfigBusy(true);
    setActionError(null);
    try {
      const hasPerComputerDiff = computers.some((c) => (deeplinkFooterByComputer[c.id] ?? deeplinkFooterDefault) !== (deeplinkFooterEnabled ?? true));
      // A refused removal leaves that computer on its old value, so report the
      // partial save instead of showing the cleanup as complete.
      let clearFailure: string | null = null;
      if (accountUserId && !hasPerComputerDiff && window.ade.accountSettings?.set) {
        const res = await window.ade.accountSettings.set({
          scope: ACCOUNT_SCOPE_ALL,
          key: PR_DEEPLINK_FOOTER_KEY,
          value: enabled,
          expectedAccountUserId: accountUserId,
        });
        if (!res?.ok) throw new Error(res?.message || `${BRAND.NAME} couldn't save the setting.`);
        // Clear any stale explicit per-computer rows so every computer follows the new account default.
        if (window.ade.accountSettings.remove) {
          const removed = await Promise.all(
            Object.keys(deeplinkFooterByComputer).map(async (computerId) => {
              const key = accountDeviceSettingKey(computerId, PR_DEEPLINK_FOOTER_KEY);
              if (!key) return null;
              return window.ade.accountSettings?.remove?.({
                scope: ACCOUNT_SCOPE_ALL,
                key,
                expectedAccountUserId: accountUserId,
              });
            }),
          );
          const failed = removed.find((row) => row != null && !row.ok);
          if (failed && !failed.ok) {
            clearFailure = failed.message
              || `${BRAND.NAME} saved the new default but couldn't clear a computer's own setting.`;
          }
        }
        setDeeplinkFooterDefault(enabled);
        setDeeplinkFooterDefaultSaved(true);
        if (!clearFailure) setDeeplinkFooterByComputer({});
      }
      const next = await saveProjectLocalConfig((snapshot) => ({
        ...snapshot.local,
        github: {
          ...(snapshot.local.github ?? {}),
          prDeeplinkFooter: enabled,
        },
      }), pin);
      setDeeplinkFooterEnabled(next.effective.github?.prDeeplinkFooter !== false);
      await loadComputerOverrides();
      if (clearFailure) setActionError(clearFailure);
    } catch (error) {
      setActionError(plainErrorText(error, `${BRAND.NAME} couldn't save the setting.`));
    } finally {
      setConfigBusy(false);
    }
  };

  const handleToggleDeeplinkFooterComputer = async (computerId: string, enabled: boolean) => {
    if (!accountUserId || !window.ade.accountSettings?.set) return;
    const key = accountDeviceSettingKey(computerId, PR_DEEPLINK_FOOTER_KEY);
    if (!key) return;
    setConfigBusy(true);
    setActionError(null);
    try {
      // Removing the override means "follow the account default", which is only
      // the value the person picked when the account actually holds that default.
      // With no saved row the project's own file can still say otherwise, so a
      // computer turned on against the built-in default keeps an explicit value.
      const followsDefault = enabled === deeplinkFooterDefault;
      const removeOverride = window.ade.accountSettings.remove;
      const clearOverride = followsDefault && deeplinkFooterDefaultSaved && removeOverride != null;
      const result = clearOverride
        ? await removeOverride({
            scope: ACCOUNT_SCOPE_ALL,
            key,
            expectedAccountUserId: accountUserId,
          })
        : await window.ade.accountSettings.set({
            scope: ACCOUNT_SCOPE_ALL,
            key,
            value: enabled,
            expectedAccountUserId: accountUserId,
          });
      if (!result?.ok) throw new Error(result?.message || `${BRAND.NAME} couldn't save the setting.`);
      setDeeplinkFooterByComputer((prev) => {
        if (clearOverride) {
          const { [computerId]: _removed, ...rest } = prev;
          return rest;
        }
        return { ...prev, [computerId]: enabled };
      });
      setAttempt((value) => value + 1);
    } catch (error) {
      setActionError(plainErrorText(error, `${BRAND.NAME} couldn't save the setting.`));
    } finally {
      setConfigBusy(false);
    }
  };

  const handleToggleTranscriptGists = async (enabled: boolean) => {
    setConfigBusy(true);
    setActionError(null);
    try {
      const next = await saveProjectLocalConfig((snapshot) => ({
        ...snapshot.local,
        github: {
          ...(snapshot.local.github ?? {}),
          prTranscriptGists: { enabled },
        },
      }), pin);
      setTranscriptGistsEnabled(next.effective.github?.prTranscriptGists?.enabled === true);
    } catch (error) {
      setActionError(plainErrorText(error, `${BRAND.NAME} couldn't save the setting.`));
    } finally {
      setConfigBusy(false);
    }
  };

  const handleCheckSeconds = async (seconds: number) => {
    setConfigBusy(true);
    setActionError(null);
    try {
      const next = await saveProjectLocalConfig((snapshot) => ({
        ...snapshot.local,
        github: { ...(snapshot.local.github ?? {}), prPollingIntervalSeconds: seconds },
      }), pin);
      setCheckSeconds(next.effective.github?.prPollingIntervalSeconds ?? DEFAULT_CHECK_SECONDS);
    } catch (error) {
      setActionError(plainErrorText(error, `${BRAND.NAME} couldn't save the setting.`));
    } finally {
      setConfigBusy(false);
    }
  };
  // A value set by hand or by an agent still shows as what it is.
  const checkOptions = CHECK_INTERVALS.some((option) => option.value === String(checkSeconds))
    ? CHECK_INTERVALS
    : [{ value: String(checkSeconds), label: `${checkSeconds} seconds` }, ...CHECK_INTERVALS];

  return (
    <ModernSection
      group="Pull requests"
      title="Pull requests"
      hint={`Chat links on pull requests, and how often ${BRAND.NAME} checks them.`}
    >
      <AccountSettingNotices pin={pin} keys={PR_ACCOUNT_KEYS} onResolved={() => setAttempt((value) => value + 1)} />
      {actionError ? (
        <Banner layout="inline" model={{ id: "pr-settings-error", tone: "error", title: actionError }} />
      ) : null}
      <ModernRows>
        {loadFailed ? (
          <ModernRow
            title="Couldn't load this setting"
            control={(
              <button type="button" className="ade-modern-btn" data-size="sm" onClick={() => setAttempt((value) => value + 1)}>
                Try again
              </button>
            )}
          />
        ) : (
          <>
            <ModernRow
              anchor="pr-deeplink-footer"
              title={`Open in ${BRAND.NAME} links on PRs`}
              hint={`Adds an "Open in ${BRAND.NAME}" footer to pull requests created or linked from ${BRAND.NAME}.`}
              control={(
                <div className="flex items-center gap-2">
                  {accountUserId && computers.length > 1 ? (
                    <WhereButton
                      setting={`Open in ${BRAND.NAME} links on PRs`}
                      computers={computers}
                      on={computers.filter((c) => (deeplinkFooterByComputer[c.id] ?? deeplinkFooterDefault) !== false).map((c) => c.id)}
                      notes={Object.fromEntries(
                        computers
                          .filter((c) => (deeplinkFooterByComputer[c.id] ?? deeplinkFooterDefault) === false)
                          .map((c) => [c.id, "Off"]),
                      )}
                      onToggle={(id, on) => { void handleToggleDeeplinkFooterComputer(id, on); }}
                      disabled={configBusy || deeplinkFooterEnabled === null}
                    />
                  ) : null}
                  <SettingsToggle
                    label={`Include "Open in ${BRAND.NAME}" footer links when creating or linking PRs.`}
                    checked={deeplinkFooterEnabled !== false}
                    disabled={configBusy || deeplinkFooterEnabled === null}
                    onChange={(enabled) => { void handleToggleDeeplinkFooter(enabled); }}
                  />
                </div>
              )}
            />
            <ModernRow
              anchor="pr-chat-transcripts"
              title="Transcript links on PRs"
              hint="Published as secret gists: anyone with the link can read them. Chat turns only, never terminal logs."
              control={
                <SettingsToggle
                  label={`Attach ${BRAND.NAME} chat transcript links when creating or linking PRs.`}
                  checked={transcriptGistsEnabled === true}
                  disabled={configBusy || transcriptGistsEnabled === null}
                  onChange={(enabled) => { void handleToggleTranscriptGists(enabled); }}
                />
              }
            >
              {/* Only mount the detail block when it has something to say, so the
                  row doesn't grow an empty band under it. */}
              {transcriptGistsEnabled ? (
                <div className="ade-modern-note">
                  <GithubLogo size={14} weight="fill" />
                  <span>Needs the gist scope on your GitHub sign-in (Gists read and write for fine-grained tokens).</span>
                </div>
              ) : null}
            </ModernRow>
          </>
        )}
        {loadFailed ? null : (
          <ModernRow
            anchor="pr-check-interval"
            title="Check pull requests every"
            hint="Used while GitHub isn't sending live updates."
            control={(
              <SettingsSelect
                ariaLabel="Check pull requests every"
                value={String(checkSeconds)}
                options={checkOptions}
                disabled={configBusy || transcriptGistsEnabled === null}
                onChange={(value) => void handleCheckSeconds(Number(value))}
              />
            )}
          />
        )}
      </ModernRows>
    </ModernSection>
  );
}
