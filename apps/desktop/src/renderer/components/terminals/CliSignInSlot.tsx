/**
 * The sign-in slot of a tracked agent CLI terminal: the same strip and card a
 * chat shows over its prompt box, in the CLI's prompt-box place.
 *
 * The CLI's machine read its provider as signed out (`signInNeeded` on the
 * row): before the CLI started (no saved sign-in on disk, so DAEX did not
 * start it), or after it drew its signed-out screen or refused the first
 * message. The card runs that machine's sign-in through the chat card's own
 * flows, by the terminal's pin; once the machine reads the login back,
 * `pty.releaseSignInHold` on that machine starts the CLI (again) and sends
 * the held first message once. "Open anyway" starts it as it is, for a setup
 * the disk read cannot see; for a CLI already on its signed-out screen it
 * leaves the card and signs in there.
 *
 * Nothing polls here: the row's `signInNeeded` comes and goes with the
 * session list, which the machine refreshes when the wait starts and ends.
 */
import { useCallback, useRef, useState } from "react";
import type { OpenProjectBinding, TerminalSessionSummary, TerminalSignInNeed } from "../../../shared/types";
import { machineIdForBinding, THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { useMachineLabelForBinding } from "../../state/adeCloudLaneIndex";
import { LAUNCH_PROFILE_TITLE } from "../../../shared/cliLaunch";
import { useAppStore } from "../../state/appStore";
import { isWebClientMode } from "../../lib/webClientMode";
import { navigateToAppTarget } from "../../lib/openExternal";
import { plainErrorText } from "../../lib/plainError";
import { ProviderSignInCardHolder, ProviderSignInStrip } from "../chat/ProviderSignInSlot";
import { ChatSignInCard } from "../chat/ProviderLoginRecoveryCards";
import { providerSettingsEntryId } from "../chat/ProviderSignInCard";
import { Banner } from "../ui/notice/Banner";
import { BRAND } from "../../../shared/brand";

function needKey(sessionId: string, need: TerminalSignInNeed): string {
  return `${sessionId}:${need.provider}:${need.reason}:${need.since}`;
}

export function CliSignInSlot({
  session,
  runtimePin,
}: {
  session: TerminalSessionSummary;
  /** The CLI's machine; null is the tab's own. */
  runtimePin: OpenProjectBinding | null;
}) {
  const need = session.signInNeeded ?? null;
  const boundBinding = useAppStore((state) => state.projectBinding);
  const binding = runtimePin ?? boundBinding ?? null;
  const machineName = useMachineLabelForBinding(binding);
  const runsHere = !isWebClientMode() && machineIdForBinding(binding) === THIS_MACHINE_ID;
  const pinRef = useRef(runtimePin);
  pinRef.current = runtimePin;
  const sessionId = session.id;
  // Per wait: a new wait (another reason, a new launch) starts from its own state.
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  const release = useCallback(async (key: string, action: "signed-in" | "open-anyway") => {
    setBusyKey(key);
    setFailure(null);
    try {
      await window.ade.pty.releaseSignInHold({ sessionId, action }, pinRef.current);
    } catch (error) {
      setFailure({ key, message: plainErrorText(error, `${BRAND.NAME} couldn't start the CLI.`) });
    } finally {
      setBusyKey((current) => (current === key ? null : current));
    }
  }, [sessionId]);

  const openSettings = useCallback(() => {
    if (!need) return;
    navigateToAppTarget({
      kind: "settings",
      entryId: providerSettingsEntryId(need.provider),
      machineId: machineIdForBinding(binding),
    });
  }, [binding, need]);

  if (!need) return null;
  const key = needKey(sessionId, need);
  const busy = busyKey === key;
  // A CLI that is up and signed out opens the card at once, as a failed
  // chat turn does; one DAEX held before it started shows the strip first.
  const cardShown = openedKey === key || (need.reason !== "no-login" && dismissedKey !== key);
  const label = LAUNCH_PROFILE_TITLE[need.provider] ?? need.provider;
  const secondary = need.reason === "no-login"
    ? { label: "Open anyway", onClick: () => void release(key, "open-anyway"), disabled: busy }
    : { label: `Continue in ${label}`, onClick: () => void release(key, "open-anyway"), disabled: busy };
  const instanceId = session.resumeMetadata?.launch?.instanceId?.trim() || session.resumeMetadata?.instanceId?.trim() || null;

  return (
    <div className="shrink-0 bg-[color:var(--chat-canvas-bg)] px-3 pb-3 pt-2" data-testid="cli-sign-in-slot" data-reason={need.reason}>
      <div className="mx-auto w-full max-w-[var(--chat-column,46rem)] space-y-2">
        {failure?.key === key ? (
          <Banner
            layout="inline"
            model={{
              id: "cli-sign-in-release",
              tone: "error",
              title: `${BRAND.NAME} couldn't start ${label}.`,
              error: failure.message,
              dismiss: { onDismiss: () => setFailure(null) },
            }}
          />
        ) : null}
        {cardShown ? (
          <ProviderSignInCardHolder key={key} openedFromStrip={openedKey === key} onReturnFocus={() => undefined}>
            <ChatSignInCard
              need={{ provider: need.provider, reason: need.reason === "no-login" ? "no-login" : "failed-turn" }}
              pin={runtimePin}
              runsHere={runsHere}
              machineName={machineName}
              instanceId={instanceId}
              accountEmail={null}
              onSignedIn={() => void release(key, "signed-in")}
              onDismiss={() => {
                setOpenedKey(null);
                setDismissedKey(key);
              }}
              onOpenSettings={openSettings}
            />
          </ProviderSignInCardHolder>
        ) : (
          <ProviderSignInStrip
            key={key}
            provider={need.provider}
            machineName={machineName}
            runsHere={runsHere}
            onSignIn={() => setOpenedKey(key)}
            secondaryAction={secondary}
          />
        )}
      </div>
    </div>
  );
}
