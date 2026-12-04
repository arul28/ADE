import { useEffect, useState } from "react";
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

/** The PR settings that follow the account (`projectConfigAccountLayer.ts`). */
const PR_ACCOUNT_KEYS = ["prs.transcriptGists", "prs.pollIntervalSeconds", "prs.autoMapByBranch"] as const;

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
  const [configBusy, setConfigBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [transcriptGistsEnabled, setTranscriptGistsEnabled] = useState<boolean | null>(null);
  const [checkSeconds, setCheckSeconds] = useState(DEFAULT_CHECK_SECONDS);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pinKey = pin?.key ?? null;

  useEffect(() => {
    let cancelled = false;
    setTranscriptGistsEnabled(null);
    setLoadFailed(false);
    Promise.resolve()
      .then(() => window.ade.projectConfig.get(requirePin(pin)))
      .then((snapshot) => {
        if (cancelled) return;
        setTranscriptGistsEnabled(snapshot.effective.github?.prTranscriptGists?.enabled === true);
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
