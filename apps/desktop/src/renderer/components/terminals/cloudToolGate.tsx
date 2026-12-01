import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Moon } from "@phosphor-icons/react";
import { cloudCatalogOf, cloudOutOfHours, cloudSmallUsesHours, type CloudMachine } from "../../../shared/adeCloud";
import { cloudTierOfMachine, cloudTiers, cloudTierUsesHours } from "../../../shared/cloudTiers";
import type { OpenProjectBinding } from "../../../shared/types";
import { openCloudPlanSettings } from "../remoteTargets/openCloudPlanSettings";
import { CloudLaneSavedWork } from "../cloudLane/CloudLaneSavedWork";
import { freeWithAdsNow, type CloudLaneMachine } from "../../../shared/cloudLaneLaunch";
import { computerIsDown, useCloudComputer } from "../remoteTargets/useCloudComputer";
import { Banner, type BannerModel } from "../ui/notice";
import { useNativeToolFeeds } from "./NativeToolFeedsContext";
import { BRAND } from "../../../shared/brand";
import {
  CloudFreeGithubHold,
  cloudFreeCreditsHoldActions,
  freePlanGithubHold,
  openGithubSettings,
  useCloudFreeUnlock,
} from "../settings/cloudDashboard/CloudFreeGithubNotice";
import { effectiveRuntimeBinding } from "../../lib/chatMachineRouting";
import { useAppStore } from "../../state/appStore";
import { noteCloudPersonStart } from "../../state/cloudAdsSent";
import { CLOUD_COMPUTER_UNAVAILABLE_LABEL, CLOUD_MAC_PHASE_LABEL, cloudMacPhaseOf, cloudMacSentence } from "../../../shared/cloudMac";

/**
 * ADE Cloud's half of a Work tool: a person opening a tool that needs the
 * computer wakes it (a stopped computer starts), a restored tab or a background
 * read never does, and at 0 hours the tool says so instead (a Small computer
 * never uses hours, so it still wakes).
 *
 * Account-level on the wake (ADE Cloud knows the machine by its id); the tool
 * itself keeps its `pin`. Everything here is a no-op off the machine list:
 * no ADE Cloud, or a machine that isn't a cloud computer, renders the tool.
 */

/**
 * Tools that run on the computer; PR and Issues don't need it awake. Apple
 * Development runs on a DAEX Cloud Mac itself (its own simulators), and on a
 * Linux one streams from another Mac: `needsComputerFor`.
 */
const TOOLS_NEEDING_COMPUTER = new Set<string>([
  "terminal", "git", "files", "android", "app-control", "mac-desktop", "windows-desktop", "side-chat", "browser",
]);

/** How long after a click a tool's mount still counts as that person opening it. */
const OPENED_BY_PERSON_WINDOW_MS = 4_000;
/** Once a minute, while the person is at this window and moved in the last few minutes. */
const STILL_WATCHING_MS = 60_000;

export type WorkToolOpen = { tool: string; at: number };

/** "Still watching": a real signal the computer's keep-awake counts as use. */
function needsComputerFor(tool: string, box: CloudMachine | null): boolean {
  return TOOLS_NEEDING_COMPUTER.has(tool) || (tool === "ios" && box?.os === "mac");
}

function useStillWatching(tool: string, pin: OpenProjectBinding | null | undefined, box: CloudMachine | null, needsComputer: boolean): void {
  // No pin is the tab's bound project, the same computer `useCloudComputer` read.
  const bound = useAppStore((state) => state.projectBinding ?? null);
  const machine = effectiveRuntimeBinding(pin, bound);
  const pinRef = useRef(machine);
  pinRef.current = machine;
  const pinKey = machine?.key ?? null;
  const { browserStatus } = useNativeToolFeeds();
  // The Browser counts only on the lane's own dev server; a local page keeps it awake, the open web does not.
  const onLanePreview = tool !== "browser" || isLocalPreviewUrl(browserStatus?.url ?? null);
  const watching = Boolean(box && box.state === "running") && onLanePreview && needsComputer;
  useEffect(() => {
    if (!watching) return;
    const beat = () => {
      void (async () => {
        const here = await window.ade.cloud?.personIsHere?.().catch((error: unknown) => {
          console.warn("[cloud] still-watching check failed", error);
          return false;
        });
        const pin = pinRef.current;
        if (here && pin) {
          await window.ade.workTools?.noteWatching?.(pin, tool).catch((error: unknown) => {
            console.warn("[cloud] still-watching signal failed", error);
          });
        }
      })();
    };
    beat();
    const timer = window.setInterval(beat, STILL_WATCHING_MS);
    return () => window.clearInterval(timer);
    // Keyed on the stable pin key; the pin object is read through `pinRef`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinKey, watching, tool]);
}

function isLocalPreviewUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** Wraps one Work tool panel. Renders the tool itself when the computer can answer. */
export function CloudToolGate({
  tool,
  pin,
  opened,
  runsElsewhere = false,
  children,
}: {
  tool: string;
  pin: OpenProjectBinding | null | undefined;
  /**
   * This chat's device for the tool is on another machine (its choice in the
   * Runs on row): the tool never needs this computer, so it never wakes it.
   * Null while that choice is still being read: the tool may need this
   * computer, but opening it doesn't wake it until the choice is known (the
   * gate's own Start or Wake button still does).
   */
  runsElsewhere?: boolean | null;
  /** The last tool a person clicked open, and when. */
  opened: WorkToolOpen | null;
  children: ReactNode;
}) {
  // Apple Development is read too, to learn whether the computer is a Mac.
  const { box, account, refresh } = useCloudComputer(pin, TOOLS_NEEDING_COMPUTER.has(tool) || tool === "ios");
  const needsComputer = runsElsewhere !== true && needsComputerFor(tool, box);
  // A device whose machine isn't known yet: a stopped computer is never started for it on open.
  const choiceUnknown = runsElsewhere == null;
  useStillWatching(tool, pin, box, needsComputer);

  const down = computerIsDown(box);
  // Out of hours stops the sizes that use them; a Small computer keeps working.
  const tier = box ? cloudTierOfMachine(box, cloudTiers(cloudCatalogOf(account))) : null;
  // A free plan the GitHub rule holds has no hours for any size, Small too: the hold says why, not "out of credits".
  const hold = account && cloudOutOfHours(account) && !account.extraHours?.enabled ? freePlanGithubHold(account) : null;
  const outOfHours = hold != null || (cloudOutOfHours(account) && !(tier && !cloudTierUsesHours(tier)));
  // At 0 credits a person's own Wake of a size free with ads (Free's Small, ads
  // on) is its own proof of use, so the gate offers it; the server decides.
  // A wake on opening the tool stays blocked (`outOfHours`): it is no press.
  const pressWakes = outOfHours && hold == null && box?.os !== "mac" && account != null && tier != null && freeWithAdsNow(account, tier);
  const { busy: cardBusy, addCard } = useCloudFreeUnlock({ purpose: "credits", onUnlocked: refresh });
  const instanceId = box?.instanceId ?? null;
  // A computer the server can't wake now, or a Mac whose drive is lost: no wake to offer, its sentence instead.
  const unwakeable = box?.unavailable != null || (box?.os === "mac" && cloudMacPhaseOf(box.mac, box.status) === "drive_lost");
  const openedByPerson = opened != null && opened.tool === tool && Date.now() - opened.at < OPENED_BY_PERSON_WINDOW_MS;
  const [waking, setWaking] = useState(false);
  const [wakeError, setWakeError] = useState<string | null>(null);
  const wakeTriedFor = useRef<string | null>(null);

  // `pressed`: the gate's own Start or Wake button, which Pricing v3 counts as
  // use. A wake on opening the tool is not a press.
  const wake = useCallback((pressed = false) => {
    const machineAction = window.ade.cloud?.machineAction;
    if (!instanceId || !machineAction) return;
    setWaking(true);
    setWakeError(null);
    void (pressed ? noteCloudPersonStart(instanceId) : Promise.resolve()).then(() => machineAction({ instanceId, action: "wake" })).then(
      (result) => {
        setWaking(false);
        if (result && !result.ok) setWakeError(result.message);
        refresh();
      },
      (error: unknown) => {
        setWaking(false);
        setWakeError(error instanceof Error ? error.message : `${BRAND.NAME} couldn't wake this computer. Try again.`);
      },
    );
  }, [instanceId, refresh]);

  // A click that opened the tool while its device choice (or the computer)
  // was still being read: that click, kept until both are known, so a slow
  // read doesn't drop the wake the person asked for. Only a click sets it, so
  // a restored tab never wakes; it is used once.
  const heldOpenAt = useRef<number | null>(null);
  const openedAt = opened?.tool === tool ? opened.at : null;

  // A click wakes once; a reopened tab shows the button instead. A tool that
  // doesn't run on this computer (Apple on a Linux one), or whose device is
  // on another machine, never wakes it.
  useEffect(() => {
    if (openedByPerson && openedAt != null) heldOpenAt.current = openedAt;
    if (choiceUnknown || !instanceId) return;
    const clicked = openedByPerson || (openedAt != null && heldOpenAt.current === openedAt);
    heldOpenAt.current = null;
    if (!needsComputer || !down || outOfHours || unwakeable || !clicked || wakeTriedFor.current === instanceId) return;
    wakeTriedFor.current = instanceId;
    wake();
  }, [choiceUnknown, down, instanceId, needsComputer, openedAt, openedByPerson, outOfHours, unwakeable, wake]);

  if (!needsComputer || !box || (!down && !waking && box.state !== "starting")) return <>{children}</>;
  // ADE Cloud is one machine: the lane's computer is "This lane's computer", never its own name.
  const name = "This lane's computer";
  // A computer the account can't wake: why, and the lane's saved work, which needs no wake.
  const laneId = (box as CloudLaneMachine).lane?.laneId ?? null;
  const restingGate = (model: Pick<BannerModel, "id" | "title" | "detail" | "actions">) => (
    <div className="flex h-full min-h-0 flex-col justify-center gap-3 px-4">
      <Banner layout="inline" model={{ ...model, tone: "warning", report: false }} />
      {laneId ? <CloudLaneSavedWork laneId={laneId} /> : null}
    </div>
  );
  if (unwakeable && down) {
    return restingGate({
      id: "cloud-tool-unwakeable",
      title: box.unavailable ? CLOUD_COMPUTER_UNAVAILABLE_LABEL : CLOUD_MAC_PHASE_LABEL.drive_lost,
      detail: box.unavailable ?? cloudMacSentence(box.mac) ?? undefined,
    });
  }
  if (hold && down) {
    return (
      <div className="flex h-full min-h-0 flex-col justify-center gap-3 px-4">
        <CloudFreeGithubHold
          hold={hold}
          purpose="credits"
          plusIncludedMilli={account?.catalog?.plans?.plus?.includedMilli ?? null}
          actions={cloudFreeCreditsHoldActions(hold, {
            addCard: () => void addCard(),
            cardBusy,
            connectGithub: openGithubSettings,
            seePlans: openCloudPlanSettings,
            checkAgain: refresh,
          })}
        />
        {laneId ? <CloudLaneSavedWork laneId={laneId} /> : null}
      </div>
    );
  }
  if (outOfHours && down && !pressWakes) {
    return restingGate({
      id: "cloud-tool-out-of-hours",
      title: "Out of credits",
      detail: box.os === "mac"
        ? `${name} uses ${BRAND.CLOUD_NAME} credits each minute it runs, so it can't start until your credits reset.`
        : `${name} needs ${BRAND.CLOUD_NAME} credits to wake at its size. They come back when your credits reset${cloudSmallUsesHours(cloudCatalogOf(account)) ? "." : "; a Small computer never uses them."}`,
      actions: [{ label: "Plans and credits", onClick: openCloudPlanSettings }],
    });
  }
  const comingUp = waking || box.state === "starting";
  return (
    <div className="flex h-full min-h-0 flex-col justify-center gap-3 px-4">
      <Banner
        layout="inline"
        model={{
          id: "cloud-tool-asleep",
          tone: "info",
          icon: <Moon size={15} />,
          busy: comingUp,
          title: box.os === "mac"
            ? comingUp ? "Starting this lane's Mac…" : "This lane's Mac is stopped"
            : comingUp ? "Waking this lane's computer…" : "This lane's computer is asleep",
          // Out of credits, but a Small with ads on still wakes from this button.
          detail: pressWakes && !comingUp ? "You're out of credits. With ads on, a Small computer still wakes when you wake it." : undefined,
          actions: comingUp ? undefined : [{ label: box.os === "mac" ? "Start" : "Wake", variant: "solid", onClick: () => wake(true) }],
        }}
      />
      {wakeError ? <Banner layout="inline" model={{ id: "cloud-tool-wake-failed", tone: "error", title: box.os === "mac" ? `${BRAND.NAME} couldn't start this Mac` : `${BRAND.NAME} couldn't wake this computer`, detail: wakeError, report: { surface: "cloud_tool_wake" } }} /> : null}
    </div>
  );
}
