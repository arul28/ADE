import { useState, type ReactNode } from "react";
import { ArrowSquareOut, Clock, Cpu, Moon, Package, Trash } from "@phosphor-icons/react";
import { idleCleanupWhen } from "../../../shared/adeCloud";
import type { TerminalSessionSummary } from "../../../shared/types";
import type { OpenProjectBinding } from "../../../shared/types/core";
import { navigateToAppTarget } from "../../lib/openExternal";
import { useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { rootAppStoreApi, useRootAppStore } from "../../state/appStore";
import { useCloudAccount } from "../../state/cloudAccountStore";
import { CloudMark } from "../remoteTargets/cloudBrand";
import { refreshCloudMachines } from "../remoteTargets/useCloudMachines";
import { CloudTierChangeDialog } from "./CloudTierChangeDialog";
import { keepLaneComputer, sleepLaneComputer } from "./CloudLaneHeaderButton";
import { cloudLaneChangesAvailable, cloudLaneComputerOfLane, cloudLaneMovesAvailable } from "./cloudLaneActions";
import { CLOUD_MACHINE_STATE_TEXT } from "./CloudLaneConnectionRow";
import { cloudLanePower, cloudLanePowerText } from "./cloudLaneStatus";
import { useCloudLanePendingPower } from "./cloudLanePendingPower";
import { CLOUD_MAC_NAME, cloudMachineAllows, cloudMacOfferOf } from "../../../shared/cloudMac";
import { freeCloudLaneWithConfirm } from "./deleteCloudLane";
import { canDeleteIdleComputerAnyway, deleteIdleComputerAnyway, heldIdleEntry, heldIdleSentences } from "./cloudIdleHeld";
import "./cloudLane.css";
import "./cloudLaneStatus.css";
import { BRAND } from "../../../shared/brand";

/**
 * Manage lane's Computer tab for an ADE Cloud lane: what a person can do with
 * the lane's computer, one row each (size, sleep, keep the lane and free the
 * computer, the ADE Cloud page). The Delete tab deletes the lane and its
 * computer together. Account level, by the computer's ADE Cloud id: it works
 * for a lane on any machine. Nothing when the lane has no computer.
 */
export function CloudLaneComputerPanel({
  pin,
  laneId,
  laneName,
  onClose,
  onDelete,
}: {
  pin: OpenProjectBinding | null | undefined;
  laneId: string;
  laneName: string;
  /** Closes Manage lane: after a step that ends the computer, or opens another page. */
  onClose: () => void;
  /** Opens Manage lane's Delete tab, where the lane, its computer and its chats go together. */
  onDelete: () => void;
}) {
  const { computers } = useAdeCloudLaneComputers();
  const owned = cloudLaneComputerOfLane(pin, laneId, computers);
  const computer = owned ? computers.find((entry) => entry.instanceId === owned.instanceId) ?? null : null;
  const account = useCloudAccount();
  // The lane's chats with a turn running, in a project's list or another machine's: Sleep asks first.
  const runningChats = useRootAppStore((state) => runningChatIds([
    ...Object.values(state.sessionsCacheByProject).flat(),
    ...Object.values(state.crossMachineLanesByMachineId).flatMap((entry) => entry.sessions),
  ], laneId)).split(" ").filter(Boolean).length;
  const [sizing, setSizing] = useState(false);
  const [freeing, setFreeing] = useState(false);
  const [deletingAnyway, setDeletingAnyway] = useState(false);
  // A stop asked for here or in the chat header: no second one while it runs.
  const pendingPower = useCloudLanePendingPower(computer?.instanceId);
  if (!computer) {
    return <p className="adecl-muted">{BRAND.NAME} can&apos;t find this lane&apos;s computer right now. Open the {BRAND.CLOUD_NAME} page to see it.</p>;
  }
  const life = cloudLaneChangesAvailable();
  const awake = computer.state === "running" && pendingPower == null;
  const mac = computer.os === "mac";
  const idle = account?.dueForDeletion?.find((entry) => entry.instanceId === computer.instanceId) ?? null;
  const held = heldIdleEntry(idle);

  const free = async () => {
    setFreeing(true);
    try {
      const mac = computer.os === "mac" ? { stopped: computer.macPhase === "stopped" || computer.macPhase === "start_failed" } : null;
      if (await freeCloudLaneWithConfirm({ instanceId: computer.instanceId, laneName, onDone: refreshCloudMachines, mac })) onClose();
    } finally {
      setFreeing(false);
    }
  };

  /** A computer the idle cleanup kept: only the computer goes, after one confirm. */
  const deleteAnyway = async (entry: NonNullable<typeof held>) => {
    setDeletingAnyway(true);
    try {
      if (await deleteIdleComputerAnyway(entry)) onClose();
    } finally {
      setDeletingAnyway(false);
    }
  };

  return (
    <div className="adecl-manage">
      <div className="adecl-manage-head">
        <CloudMark size={16} brand />
        <span>{mac ? CLOUD_MAC_NAME : `${BRAND.CLOUD_NAME} computer`}</span>
        {/* "Deleting" is on its way out, not in trouble: the going-to-sleep mark. */}
        <span
          className="adecl-status-state"
          data-power={computer.state === "deleting"
            ? "stopping"
            : pendingPower ?? cloudLanePower({ state: computer.state, waking: false, resting: false, online: false, macPhase: computer.macPhase ?? null })}
        >
          <i aria-hidden />
          {mac && computer.state !== "deleting" && computer.macPhase
            ? cloudLanePowerText(pendingPower ?? cloudLanePower({ state: computer.state, waking: false, resting: false, online: false, macPhase: computer.macPhase }), computer.macPhase)
            : pendingPower === "stopping" ? CLOUD_MACHINE_STATE_TEXT.stopping
            : pendingPower === "waking" ? CLOUD_MACHINE_STATE_TEXT.starting
            : CLOUD_MACHINE_STATE_TEXT[computer.state]}
        </span>
      </div>
      <ul className="adecl-manage-rows">
        {idle && window.ade.cloud?.keepIdleComputer ? (
          <ManageRow
            icon={<Clock size={14} />}
            title="Keep this computer"
            hint={held ? heldIdleSentences(held, Date.now()) : `It isn't used, so it is ${idleCleanupWhen(idle.deletesAt, Date.now())}.`}
            tone="warn"
          >
            <button type="button" className="kit-btn" data-size="sm" onClick={() => void keepLaneComputer(computer.instanceId, laneName)}>Keep it</button>
          </ManageRow>
        ) : null}
        {held && canDeleteIdleComputerAnyway() ? (
          <ManageRow icon={<Trash size={14} />} title="Delete only the computer" hint="The lane and its chats stay. Your next message makes a new computer." tone="crit">
            <button type="button" className="kit-btn" data-size="sm" data-tone="crit" disabled={deletingAnyway} onClick={() => void deleteAnyway(held)}>
              {deletingAnyway ? "Deleting…" : "Delete anyway"}
            </button>
          </ManageRow>
        ) : null}
        {(life || cloudLaneMovesAvailable()) && cloudMachineAllows(computer, "resize") ? (
          <ManageRow icon={<Cpu size={14} />} title="Size" hint="More CPU and memory use credits faster.">
            <button type="button" className="kit-btn" data-size="sm" onClick={() => setSizing(true)}>Change size</button>
          </ManageRow>
        ) : null}
        {mac ? (
          <ManageRow icon={<Moon size={14} />} title="Stops on its own" hint={cloudMacOfferOf(account)?.keeps ?? "A Mac stops a few minutes after work ends. Only its drive is kept."}>
            {awake ? <button type="button" className="kit-btn" data-size="sm" onClick={() => void sleepLaneComputer(computer.instanceId, laneName, runningChats, "chats", true)}>Stop now</button> : <span />}
          </ManageRow>
        ) : awake ? (
          <ManageRow icon={<Moon size={14} />} title="Sleep" hint="A sleeping computer uses no credits. A message wakes it.">
            <button type="button" className="kit-btn" data-size="sm" onClick={() => void sleepLaneComputer(computer.instanceId, laneName, runningChats)}>Put to sleep</button>
          </ManageRow>
        ) : null}
        {/* A Mac whose drive is lost can't be freed (nothing to push from): the server refuses it. */}
        {life && computer.macPhase !== "drive_lost" ? (
          <ManageRow
            icon={<Package size={14} />}
            title={mac ? "Keep the lane, delete the Mac and its drive" : "Keep the lane, free its computer"}
            hint={mac
              ? `${BRAND.NAME} pushes the lane's work to GitHub, then deletes the Mac and its drive. Your next message starts a new Mac.`
              : `${BRAND.NAME} pushes its work, then removes the computer. Your next message makes a new one.`}
          >
            <button type="button" className="kit-btn" data-size="sm" disabled={freeing} onClick={() => void free()}>
              {freeing ? "Freeing…" : mac ? "Delete the Mac" : "Free computer"}
            </button>
          </ManageRow>
        ) : null}
        <ManageRow icon={<ArrowSquareOut size={14} />} title={mac ? "Drive and credits" : "Disk and credits"} hint={mac ? "Its drive, and the account's credits." : "What uses its disk, and the account's credits."}>
          <button
            type="button"
            className="kit-btn kit-btn-ghost"
            data-size="sm"
            onClick={() => {
              onClose();
              navigateToAppTarget({ kind: "settings", tab: "ade-cloud", anchor: "cloud-lanes" });
            }}
          >
            Open {BRAND.CLOUD_NAME}
          </button>
        </ManageRow>
        {life ? (
          <ManageRow icon={<Trash size={14} />} title="Delete lane and computer" hint="Its chats go too, unless you keep them." tone="crit">
            <button type="button" className="kit-btn" data-size="sm" data-tone="crit" onClick={onDelete}>Delete…</button>
          </ManageRow>
        ) : null}
      </ul>
      {sizing ? <CloudTierChangeDialog instanceId={computer.instanceId} laneName={laneName} onClose={() => setSizing(false)} /> : null}
    </div>
  );
}

/** How many of a lane's chats run a turn now, read once (a menu's Stop now asks first when any do). */
export function laneRunningChatCountNow(laneId: string): number {
  const state = rootAppStoreApi.getState();
  return runningChatIds([
    ...Object.values(state.sessionsCacheByProject).flat(),
    ...Object.values(state.crossMachineLanesByMachineId).flatMap((entry) => entry.sessions),
  ], laneId).split(" ").filter(Boolean).length;
}

/** The ids of a lane's chats whose turn runs, once each, as one string: a store read that only changes when they do. */
function runningChatIds(sessions: readonly TerminalSessionSummary[], laneId: string): string {
  const ids = new Set(sessions.filter((session) => session.laneId === laneId && session.runtimeState === "running").map((session) => session.id));
  return [...ids].sort().join(" ");
}

function ManageRow({ icon, title, hint, tone, children }: { icon: ReactNode; title: string; hint: string; tone?: "warn" | "crit"; children: ReactNode }) {
  return (
    <li className="adecl-manage-row" data-tone={tone}>
      <span className="adecl-manage-ic" aria-hidden>{icon}</span>
      <span className="adecl-manage-text">
        <b>{title}</b>
        <span>{hint}</span>
      </span>
      {children}
    </li>
  );
}
