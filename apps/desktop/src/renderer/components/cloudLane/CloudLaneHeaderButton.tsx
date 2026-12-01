import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowSquareOut, CheckCircle, Clock, Cloud, Coins, Cpu, Info, ListChecks, Moon, Pulse, SunHorizon, Trash, Warning } from "@phosphor-icons/react";
import { idleCleanupWhen, type CloudIdleCleanupEntry } from "../../../shared/adeCloud";
import type { CloudLaneMachine } from "../../../shared/cloudLaneLaunch";
import { useCloudAccount } from "../../state/cloudAccountStore";
import { useAppStore } from "../../state/appStore";
import type { OpenProjectBinding, TerminalSessionSummary } from "../../../shared/types";
import { navigateToAppTarget } from "../../lib/openExternal";
import { showToast } from "../app/toast/toastStore";
import { useCloudLaneComputer, type AdeCloudLaneComputer } from "../../state/adeCloudLaneIndex";
import { ChatMachineWakeProvider, useChatMachineWake } from "../chat/useChatMachineWake";
import { ChatRuntimeScopeProvider, useChatRuntimeScope } from "../chat/ChatRuntimeScope";
import { useAnchoredActionMenu, type AnchoredActionMenu } from "../remoteTargets/MachineActionsMenu";
import { callCloudMachineAction, confirmCloudSleep, type CloudSleepRunning } from "../remoteTargets/useCloudBoxActions";
import { refreshCloudMachines, useCloudMachines } from "../remoteTargets/useCloudMachines";
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { Z_LAYERS } from "../ui/zLayers";
import { WORK_HEADER_ICON_BUTTON_CLASS } from "../work/WorkHeaderPaneToggles";
import { CloudComputerPriceRow } from "./CloudComputerPriceRow";
import { CloudTierChangeDialog } from "./CloudTierChangeDialog";
import { cloudLaneChangesAvailable, cloudLaneMovesAvailable } from "./cloudLaneActions";
import { cloudLaneJobFor, openCloudLaneJobBar, useCloudLaneJobs } from "./cloudLaneStores";
import { cloudLanePower, cloudLanePowerOfState, cloudLanePowerText, cloudLaneStatusModel, type CloudLanePower, type CloudLaneStatusLine } from "./cloudLaneStatus";
import { useCloudMacFirstStopLine } from "./useCloudMacFirstStopLine";
import { CLOUD_COMPUTER_UNAVAILABLE_LABEL, CLOUD_MAC_NAME, cloudMachineAllows, cloudMacPhaseOf, type CloudComputerAction } from "../../../shared/cloudMac";
import { deleteCloudLaneWithCheck } from "./deleteCloudLane";
import { canDeleteIdleComputerAnyway, deleteIdleComputerAnyway, heldIdleEntry, heldIdleSentences } from "./cloudIdleHeld";
import { forgetCloudComputerStatus, useCloudComputerStatus } from "./useCloudComputerStatus";
import { cloudLanePendingPower, holdCloudLanePendingPower, useCloudLanePendingPower } from "./cloudLanePendingPower";
import { useCloudLaneAwakeWatch } from "./cloudLaneAwakeWatch";
import "../remoteTargets/cloudBrand.css";
import "../remoteTargets/connections.css";
import "./cloudLaneStatus.css";
import { BRAND } from "../../../shared/brand";

/**
 * A cloud lane's chat header: one cloud button for the lane's computer. Its
 * mark says asleep, waking or awake (the chat has no "asleep" banner; a
 * message still wakes it), with a warning dot while the idle cleanup plans to
 * delete it. Its menu opens on the computer's status (how long it is up, its
 * size, disk and the account's hours, its work, what runs, trouble only when
 * there is some) and then what can be done: wake it, keep it, change its
 * size, sleep it, the ADE Cloud page, delete the lane (B14-21).
 *
 * Account level, by the computer's ADE Cloud id, like the ADE Cloud page: no
 * pin. Reading never wakes the computer; the status is read once when the
 * menu opens (`useCloudComputerStatus`, and the account's list). Only Wake,
 * Sleep and Delete act on it. Wake is the chat's own wake (it also connects
 * the chat) when the chat's machine is this computer asleep, else the
 * account's wake by id. Nothing for a lane that isn't on ADE Cloud.
 *
 * `turnRunning`: this chat's turn (or, with `runningKind: "session"`, this CLI
 * session) is running, so Sleep asks first (sleep freezes the computer, and
 * the work may fail), as Sleep does everywhere.
 */
export function CloudLaneHeaderButton({ laneId, turnRunning, runningKind = "chats" }: { laneId: string | null; turnRunning: boolean; runningKind?: CloudSleepRunning }) {
  const computer = useCloudLaneComputer(laneId);
  const account = useCloudAccount();
  const machine = useChatMachineWake();
  const scope = useChatRuntimeScope();
  const menu = useAnchoredActionMenu();
  const [sizing, setSizing] = useState(false);
  // A stop or start asked for here (or in the lane's panel) shows from the click.
  const pendingPower = useCloudLanePendingPower(computer?.instanceId);
  if (!computer) return null;
  const name = computer.laneName || "this lane";
  const idle = account?.dueForDeletion?.find((entry) => entry.instanceId === computer.instanceId) ?? null;
  const held = heldIdleEntry(idle);
  const power = pendingPower ?? cloudLanePower({
    state: computer.state,
    waking: machine.waking,
    resting: machine.resting,
    online: scope.isRemote && scope.online,
    macPhase: computer.macPhase ?? null,
    unavailable: computer.unavailable === true,
  });
  // While it moves between states, the account's list reads again until it rests (bounded in `useCloudMachines`).
  const settling = power === "waking" || power === "stopping";
  const powerText = computer.unavailable && power === "trouble" ? CLOUD_COMPUTER_UNAVAILABLE_LABEL : cloudLanePowerText(power, computer.macPhase);
  const noun = computer.os === "mac" ? CLOUD_MAC_NAME : `${BRAND.CLOUD_NAME} computer`;
  const title = [
    `${noun} · ${powerText}`,
    idle ? (held ? heldIdleSentences(held, Date.now()) : `It will be ${idleCleanupWhen(idle.deletesAt, Date.now())} because it isn't used`) : null,
  ].filter(Boolean).join(". ");

  const wakeNow = async () => {
    if (cloudLanePendingPower(computer.instanceId)) return;
    forgetCloudComputerStatus(computer.instanceId);
    // The chat's own wake connects it too, and its failure shows in the chat (with Try again).
    if (machine.resting) {
      await machine.wake();
      return;
    }
    // A Mac's start (Start, Try again) reads Starting from the click, not after the server answers.
    const hold = holdCloudLanePendingPower(computer.instanceId, "waking");
    if (!hold) return;
    const result = await callCloudMachineAction({ instanceId: computer.instanceId, action: "wake" });
    if (result?.ok) hold.answered();
    else {
      hold.release();
      showToast({
        tone: "warning",
        title: `Couldn't wake ${name}'s computer`,
        message: result?.message || `This window can't reach ${BRAND.CLOUD_NAME}. Try it from the ${BRAND.NAME} desktop app.`,
      });
    }
    refreshCloudMachines();
  };

  return (
    <>
      <button
        {...menu.triggerProps}
        type="button"
        className={WORK_HEADER_ICON_BUTTON_CLASS}
        aria-label={`${noun} of ${name}: ${powerText}`}
        title={title}
      >
        <span className="adecl-power">
          <Cloud size={16} weight="bold" />
          <i aria-hidden="true" data-power={power} />
          {idle ? <i aria-hidden="true" data-due="true" /> : null}
        </span>
      </button>
      {menu.open ? (
        <CloudLaneStatusMenu
          menu={menu}
          computer={computer}
          name={name}
          power={power}
          idle={idle}
          turnRunning={turnRunning}
          runningKind={runningKind}
          onWake={() => void wakeNow()}
          onSize={() => setSizing(true)}
        />
      ) : null}
      {sizing ? <CloudTierChangeDialog instanceId={computer.instanceId} laneName={name} onClose={() => setSizing(false)} /> : null}
      {settling ? <CloudLaneSettleWatch /> : null}
      <CloudLaneAwakeWatch awake={power === "awake"} online={scope.isRemote && scope.online} />
    </>
  );
}

/**
 * Mounted only while the header's computer moves between states: it keeps the
 * account's list watched with the settle re-reads (`useCloudMachines`), so the
 * mark reaches Stopped or On by itself. Unmounted once it rests, and with it
 * the re-reads stop.
 */
function CloudLaneSettleWatch() {
  useCloudMachines(true);
  return null;
}

/** While the header shows its computer On: a stop by the server shows without a click (`cloudLaneAwakeWatch.ts`). */
function CloudLaneAwakeWatch({ awake, online }: { awake: boolean; online: boolean }) {
  useCloudLaneAwakeWatch(awake, online);
  return null;
}

/**
 * The cloud button for a CLI session or shell on a cloud lane, in its header
 * (`CliSessionWorkSurfaceHeader`): the chat's own button and menu, given the
 * scope a chat pane gives it. `runtimePin` is the session's machine (the Work
 * row's pin; null for the tab's own machine), so the menu's Wake connects the
 * session's machine, never the tab's. Nothing for a lane that isn't on
 * DAEX Cloud, and nothing is mounted (no scope, no watch) until it is.
 *
 * Sleep asks first while the session is open: its output-based state reads
 * idle during a quiet build, so only an ended session skips the question.
 */
export function SessionCloudLaneButton({ session, runtimePin }: { session: Pick<TerminalSessionSummary, "laneId" | "status">; runtimePin: OpenProjectBinding | null }) {
  const laneId = session.laneId ?? null;
  const computer = useCloudLaneComputer(laneId);
  const boundBinding = useAppStore((state) => state.projectBinding);
  const pendingPower = useCloudLanePendingPower(computer?.instanceId);
  if (!computer) return null;
  // A Mac costs nothing from its stop on (asked here, or the server's saving phase).
  const charged = cloudLanePowerOfState(computer.state) === "awake" && pendingPower !== "stopping" && computer.macPhase !== "stopping";
  return (
    <ChatRuntimeScopeProvider pin={runtimePin} binding={runtimePin ?? boundBinding} laneId={laneId} sessionId={null}>
      <ChatMachineWakeProvider>
        <SessionWakeFailureToast name={computer.laneName || "this lane"} />
        {/* What this computer costs now, next to its cloud button; asleep it costs nothing, so the button's mark says enough. */}
        {charged ? <CloudComputerPriceRow instanceId={computer.instanceId} compact mac={computer.macPhase != null} /> : null}
        <CloudLaneHeaderButton laneId={laneId} turnRunning={session.status === "running"} runningKind="session" />
      </ChatMachineWakeProvider>
    </ChatRuntimeScopeProvider>
  );
}

/**
 * A terminal has no wake banner (`ChatMachineWakeBanner` is a chat's), so a
 * wake of the session's machine that fails says why in a toast. A failure
 * already standing when the header mounts is not told again.
 */
function SessionWakeFailureToast({ name }: { name: string }) {
  const { error } = useChatMachineWake();
  const toldRef = useRef(error);
  useEffect(() => {
    if (error && error !== toldRef.current) {
      showToast({ tone: "warning", title: `Couldn't wake ${name}'s computer`, message: error });
    }
    toldRef.current = error;
  }, [error, name]);
  return null;
}

/** How often the menu's relative times ("up 42m", "sleeps in ~2 min") move while it is open. */
const MENU_TICK_MS = 30_000;

/**
 * The open menu. Mounted only while open, so its reads (the account's list,
 * the status) and its clock run only then. Focus, Escape and focus return are
 * the shared action menu's (`useAnchoredActionMenu`).
 */
function CloudLaneStatusMenu({
  menu,
  computer,
  name,
  power,
  idle,
  turnRunning,
  runningKind,
  onWake,
  onSize,
}: {
  menu: AnchoredActionMenu;
  computer: AdeCloudLaneComputer;
  name: string;
  power: CloudLanePower;
  idle: CloudIdleCleanupEntry | null;
  turnRunning: boolean;
  runningKind: CloudSleepRunning;
  onWake: () => void;
  onSize: () => void;
}) {
  const account = useCloudAccount();
  // The account's list once on open (no settle polling): the size, disk, work and up-since.
  const { result } = useCloudMachines(true, { settle: false });
  const box = (result?.state === "ok" ? result.machines.find((entry) => entry.instanceId === computer.instanceId) ?? null : null) as CloudLaneMachine | null;
  const { status, loading, failed: statusFailed, retry: retryStatus } = useCloudComputerStatus(computer.instanceId);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), MENU_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  // A size change or move of this lane: its step now, a way to its steps, and no sleep countdown.
  const jobs = useCloudLaneJobs();
  const job = cloudLaneJobFor(jobs, { instanceId: computer.instanceId, laneId: computer.laneId });
  const mac = computer.os === "mac" || box?.os === "mac";
  const macPhase = box?.os === "mac" ? cloudMacPhaseOf(box.mac, box.status) : computer.macPhase ?? null;
  const macFirstStop = useCloudMacFirstStopLine(mac && macPhase === "stopped" && box != null);
  const model = cloudLaneStatusModel({ power, box, status, account, now, job, macFirstStop });
  const life = cloudLaneChangesAvailable();
  const held = heldIdleEntry(idle);
  // What the server refuses on this computer (`unsupported`); a Mac shows none of it before the list read says.
  const allows = (action: CloudComputerAction) => cloudMachineAllows(box ?? computer, action);

  const { run } = menu;

  const sleepNow = () => {
    forgetCloudComputerStatus(computer.instanceId);
    void sleepLaneComputer(computer.instanceId, name, turnRunning ? 1 : 0, runningKind, mac);
  };

  return (
    <AnchoredMenu
      open
      anchorRef={menu.anchorRef}
      onClose={menu.close}
      placement="bottom-end"
      role="menu"
      aria-label={`${BRAND.CLOUD_NAME} computer of ${name}`}
      className="ade-cx-menu adecl-status-menu"
      zIndex={Z_LAYERS.contextMenu}
      onKeyDown={menu.closeOnEscape}
      remeasureKey={`${box ? 1 : 0}${loading ? 1 : 0}${statusFailed ? 1 : 0}${model.lines.length}${model.job ? 1 : 0}`}
    >
      <div ref={menu.menuRef} style={{ display: "contents" }}>
        {mac ? (
          // A Mac starts again with its drive; a lost drive can't (its saved work is in Lanes without a computer).
          // A Mac the server can't start now (`unavailable`) offers no start: its line says why.
          // A start already asked for reads "waking": no second one.
          (power === "asleep" || (macPhase === "start_failed" && power === "trouble")) && !box?.unavailable && !computer.unavailable ? (
            <button type="button" role="menuitem" className="ade-cx-menu-item" onClick={run(onWake)}>
              <span className="ade-cx-menu-icon"><SunHorizon size={13} /></span>
              {macPhase === "start_failed" ? "Couldn't start · Try again" : "Stopped · Start the Mac"}
            </button>
          ) : null
        ) : power === "asleep" ? (
          <button type="button" role="menuitem" className="ade-cx-menu-item" onClick={run(onWake)}>
            <span className="ade-cx-menu-icon"><SunHorizon size={13} /></span>
            Asleep · Wake now
          </button>
        ) : null}
        <div className="adecl-status-head" role="presentation">
          <div className="adecl-status-title">
            <b title={name}>{name}</b>
            {power !== "asleep" || mac ? (
              <span className="adecl-status-state" data-power={power}>
                <i aria-hidden="true" />
                <span className="kit-num" data-face="ui">{model.stateText}</span>
              </span>
            ) : null}
          </div>
          {model.job ? <StatusLine line={model.job} /> : null}
          {model.sizeText ? <div className="adecl-status-row"><span>{model.sizeText}</span></div> : null}
          {model.disk || model.hours ? (
            <div className="adecl-status-row">
              {model.disk ? <span className="kit-num" data-face="ui" data-tone={model.disk.tone ?? undefined}>{model.disk.text}</span> : null}
              {model.hours ? <span className="kit-num" data-face="ui" data-tone={model.hours.tone ?? undefined}>{model.hours.text}</span> : null}
            </div>
          ) : null}
          {model.lines.map((line) => <StatusLine key={line.key} line={line} />)}
          {loading && !box ? <div className="adecl-status-line"><small>Reading its status…</small></div> : null}
          {statusFailed && !loading ? (
            <div className="adecl-status-line">
              <small>Couldn&apos;t load this computer&apos;s status</small>
              <small aria-hidden="true">·</small>
              <button type="button" role="menuitem" className="adecl-status-retry" onClick={retryStatus}>Try again</button>
            </div>
          ) : null}
        </div>
        <div className="ade-cx-menu-rule" />
        {power === "waking" ? (
          <button type="button" role="menuitem" className="ade-cx-menu-item" disabled>
            <span className="ade-cx-menu-icon"><SunHorizon size={13} /></span>
            {mac ? `${cloudLanePowerText(power, macPhase)}…` : "Waking…"}
          </button>
        ) : null}
        {idle && window.ade.cloud?.keepIdleComputer ? (
          <button
            type="button"
            role="menuitem"
            className="ade-cx-menu-item"
            aria-label={idle.held ? `Keep this computer. ${BRAND.NAME} couldn't save its work, so it wasn't deleted.` : `Keep this computer. Otherwise it is ${idleCleanupWhen(idle.deletesAt, Date.now())}.`}
            onClick={run(() => void keepLaneComputer(computer.instanceId, name))}
          >
            <span className="ade-cx-menu-icon"><Clock size={13} /></span>
            Keep this computer
          </button>
        ) : null}
        {held && canDeleteIdleComputerAnyway() ? (
          <button
            type="button"
            role="menuitem"
            className="ade-cx-menu-item"
            data-tone="danger"
            aria-label="Delete this computer anyway. The lane and its chats stay."
            onClick={run(() => void deleteIdleComputerAnyway(held))}
          >
            <span className="ade-cx-menu-icon"><Trash size={13} /></span>
            Delete anyway
          </button>
        ) : null}
        <div className="adecl-status-actions">
          {job && model.job ? (
            <button
              type="button"
              role="menuitem"
              className="ade-cx-menu-item"
              // The chat's bar above the prompt box opens on its steps; with none on screen, the ADE Cloud page shows them.
              onClick={run(() => {
                if (!openCloudLaneJobBar(job.jobId)) navigateToAppTarget({ kind: "settings", tab: "ade-cloud", anchor: "cloud-lanes" });
              })}
            >
              <span className="ade-cx-menu-icon"><ListChecks size={13} /></span>
              {job.kind === "move" ? "Show the move's steps" : "Show the change's steps"}
            </button>
          ) : null}
          {(life || cloudLaneMovesAvailable()) && !model.changing && allows("resize") ? (
            <button type="button" role="menuitem" className="ade-cx-menu-item" onClick={run(onSize)}>
              <span className="ade-cx-menu-icon"><Cpu size={13} /></span>
              Change size
            </button>
          ) : null}
          {/* A Mac also stops on its own a few minutes after work ends; "Stop now" saves its drive at once. */}
          {power === "awake" && !model.changing ? (
            <button type="button" role="menuitem" className="ade-cx-menu-item" onClick={run(sleepNow)}>
              <span className="ade-cx-menu-icon"><Moon size={13} /></span>
              {mac ? "Stop now" : "Sleep now"}
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="ade-cx-menu-item"
            aria-label={`Disk, credits and more on the ${BRAND.CLOUD_NAME} page`}
            onClick={run(() => navigateToAppTarget({ kind: "settings", tab: "ade-cloud", anchor: "cloud-lanes" }))}
          >
            <span className="ade-cx-menu-icon"><ArrowSquareOut size={13} /></span>
            {BRAND.CLOUD_NAME} page
          </button>
        </div>
        {life ? (
          <>
            <div className="ade-cx-menu-rule" />
            <button
              type="button"
              role="menuitem"
              className="ade-cx-menu-item"
              data-tone="danger"
              onClick={run(() => void deleteCloudLaneWithCheck({ instanceId: computer.instanceId, laneName: name, askFirst: true }))}
            >
              <span className="ade-cx-menu-icon"><Trash size={13} /></span>
              Delete lane
            </button>
          </>
        ) : null}
      </div>
    </AnchoredMenu>
  );
}

/** A status line's mark: trouble first, then the lane's change, its work on GitHub, and a pulse for the rest. */
function statusLineIcon(line: CloudLaneStatusLine): ReactNode {
  if (line.tone === "warn" || line.tone === "crit") return <Warning size={12} weight="fill" />;
  if (line.key === "job") return <Cloud size={12} weight="bold" />;
  if (line.key === "work" && line.tone === "ok") return <CheckCircle size={12} weight="fill" />;
  // Pricing v3: what the computer costs now, and why the full price.
  if (line.key === "price") return <Coins size={12} />;
  if (line.key === "price-reason") return <Info size={12} />;
  return <Pulse size={12} />;
}

/** One status line of the menu: its mark, its text, and a quieter detail after it. */
function StatusLine({ line }: { line: CloudLaneStatusLine }) {
  return (
    <div className="adecl-status-line" data-tone={line.tone ?? undefined} title={line.hint}>
      <span className="adecl-status-ic" aria-hidden="true">{statusLineIcon(line)}</span>
      <span>
        {line.text}
        {line.detail ? <small> · {line.detail}</small> : null}
      </span>
    </div>
  );
}

/** "Keep it" (the chat header, Manage lane): the server restarts the computer's idle clock with no wake. */
export async function keepLaneComputer(instanceId: string, name: string): Promise<void> {
  const result = await window.ade.cloud?.keepIdleComputer?.(instanceId).catch((error: unknown) => {
    console.warn("[cloud] keeping a lane's computer failed", error);
    return { ok: false, message: error instanceof Error ? error.message : undefined };
  });
  if (result?.ok) showToast({ tone: "success", title: `Kept ${name}'s computer`, message: `${BRAND.CLOUD_NAME} won't delete it. Its unused days count again from now.` });
  else showToast({ tone: "warning", title: `Couldn't keep ${name}'s computer`, message: result?.message || "Send a message in the lane to keep it." });
  refreshCloudMachines();
}

/**
 * Sleep (the chat header, Manage lane): the shared confirm, which asks when
 * chats run there, the IPC call, a toast either way, then the list read again.
 */
export async function sleepLaneComputer(instanceId: string, name: string, running: number, what: CloudSleepRunning = "chats", mac = false): Promise<void> {
  // One already in flight: its mark and toast say where it is.
  if (cloudLanePendingPower(instanceId)) return;
  // A Mac's sleep is its stop (the server saves its drive and lets the Mac go).
  if (!(await confirmCloudSleep(mac ? `${name}'s Mac` : `${name}'s computer`, running, what, mac))) return;
  // The stop takes seconds to answer (a Mac's longer): it reads Stopping from the click, with no second Stop.
  const hold = holdCloudLanePendingPower(instanceId, "stopping");
  if (!hold) return;
  const result = await callCloudMachineAction({ instanceId, action: "sleep" });
  if (result?.ok) {
    hold.answered();
    showToast({ tone: "info", title: mac ? `${name}'s Mac is stopping. Its drive is saved.` : `${name}'s computer is going to sleep.` });
  } else {
    hold.release();
    showToast({
      // A wait the server names (the Mac still saving its drive) is a notice, not a failure.
      tone: result?.retryLater ? "info" : "warning",
      title: mac ? `Couldn't stop ${name}'s Mac` : `Couldn't put ${name}'s computer to sleep`,
      message: result?.message || `This window can't reach ${BRAND.CLOUD_NAME}. Try it from the ${BRAND.NAME} desktop app.`,
    });
  }
  refreshCloudMachines();
}
