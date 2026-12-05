import { useCallback, useRef, useState, type ReactNode } from "react";
import { cloudMacPhaseOf, cloudMachineAllows, isCloudMacMachine, type CloudComputerAction } from "../../../shared/cloudMac";
import { ArrowClockwise, ArrowsOutSimple, ArrowsLeftRight, CloudArrowUp, Copy, Moon, PlugsConnected, Sun, Trash } from "@phosphor-icons/react";
import {
  CLOUD_SHAPES,
  capitalizeCloudPhrase,
  cloudCatalogOf,
  cloudHoursRate,
  cloudMachineKindOf,
  formatCloudHoursRate,
  type CloudMachine,
  type CloudMachineActionArgs,
  type CloudMachineActionKind,
  type CloudMachineActionResult,
  type CloudShapeId,
  cloudShape,
  cloudShapeById,
  cloudShapeFor,
  cloudShapeRunsAndroid,
  cloudFullComputerSizeLabel,
  cloudSizeName,
} from "../../../shared/adeCloud";
import {
  ACCOUNT_MACHINE_FORGET_CONFIRM_LABEL,
  ACCOUNT_MACHINE_REMOVE_CONFIRM_LABEL,
  accountMachineDisplayName,
  accountMachineForgetConfirmBody,
  accountMachineForgetConfirmTitle,
  accountMachineForgottenToast,
  accountMachineRemovalConfirmBody,
  accountMachineRemoveConfirmTitle,
  accountMachineRemovedToast,
} from "../../../shared/accountDirectory";
import { captureError } from "../../../shared/sentry/capture";
import type { AdeAccountMachine } from "../../../shared/types/account";
import { scoutsLivingOnDeviceWarning } from "../../state/botsStore";
import type { AttentionItem } from "../../../shared/types/attention";
import { showToast } from "../app/toast/toastStore";
import { confirmDialog, Dialog } from "../ui/dialog";
import { Banner } from "../ui/notice";
import { machineErrorText } from "../../lib/machineErrorText";
import { cloudBoxWork, type CloudBoxWork } from "./cloudMachineModel";
import type { MachineAction } from "./MachineActionsMenu";
import { useCloudMachines, watchedCloudMachines } from "./useCloudMachines";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import { cloudTiers } from "../../../shared/cloudTiers";
import { cloudAdsViewOf, cloudPricingOf, cloudRateText, cloudTierRatePair } from "../../../shared/cloudAdPriceWords";
import { BRAND } from "../../../shared/brand";
import { noteCloudPersonStart } from "../../state/cloudAdsSent";

/** What one box is doing in the list right now, shown on its card. */
export type CloudBoxPending = CloudMachineActionKind | "remove" | "copy" | "move" | "reconnect";

export type CloudBoxActionError = {
  message: string;
  blocker: CloudMachineActionResult["blocker"];
  /** At the plan's computer limit: the refusal's computers, for the limit card. */
  computerLimit?: CloudMachineActionResult["computerLimit"];
};

/** One box's context in the list: its ADE row (if it has one) and what runs on it. */
export type CloudBoxContext = {
  box: CloudMachine;
  name: string;
  /** The account row the box is, or null for a box not (or no longer) in ADE. */
  accountMachine: AdeAccountMachine | null;
  /** This computer's saved connection to it, removed with it. */
  targetId: string | null;
  work: CloudBoxWork;
  /** The account list was read, so a null `accountMachine` really means "not in ADE". */
  accountKnown: boolean;
};

/**
 * A box's context from its account row (if any): the row's name wins, then
 * the provider's name, then the instance id. `name` overrides it (a saved
 * connection's own name).
 */
export function cloudBoxContext(args: {
  box: CloudMachine;
  accountMachine: AdeAccountMachine | null;
  targetId: string | null;
  activityItems: readonly AttentionItem[];
  accountKnown: boolean;
  name?: string | null;
}): CloudBoxContext {
  const { box, accountMachine } = args;
  return {
    box,
    name: args.name ?? (accountMachine ? accountMachineDisplayName(accountMachine) : null) ?? (box.name?.trim() || box.instanceId),
    accountMachine,
    targetId: args.targetId,
    work: cloudBoxWork(accountMachine, args.activityItems),
    accountKnown: args.accountKnown,
  };
}

const PENDING_LABELS: Record<CloudBoxPending, string> = {
  sleep: "Putting it to sleep…",
  wake: "Waking it…",
  resize: "Resizing. The computer restarts…",
  backup: "Backing up. On a big disk this takes a few minutes…",
  delete: "Deleting the computer…",
  update: "Updating. It restarts…",
  remove: `Removing it from ${BRAND.NAME}…`,
  copy: "Copying it into a new machine. A big disk takes a few minutes…",
  move: "Moving it: a new machine, then every file copied over…",
  reconnect: "Signing it back in to your account…",
};

export function cloudPendingLabel(pending: CloudBoxPending): string {
  return PENDING_LABELS[pending];
}

function chatsLine(count: number, name: string): string {
  return `${count === 1 ? "A chat is" : `${count} chats are`} running on ${name}.`;
}

/** What is running where a Sleep was asked for: chats (the machine list, a chat header) or the CLI session whose header it is. */
export type CloudSleepRunning = "chats" | "session";

/**
 * Asks before a sleep when chats are running on the computer: sleep freezes
 * everything, so a turn in progress may fail. True with nothing running.
 * Every Sleep asks this way (the machine list, a cloud lane's chat or CLI
 * session header).
 */
export async function confirmCloudSleep(name: string, running: number, what: CloudSleepRunning = "chats", mac = false): Promise<boolean> {
  if (running <= 0) return true;
  // A Mac's sleep is its stop: its drive is saved, and the next message starts a new Mac with it.
  if (mac) {
    return await confirmDialog({
      title: `Stop ${name}?`,
      message: what === "session"
        ? `This session is running on ${name}. Stopping ends everything on the Mac, so its work in progress may not finish. The drive is saved; your next message starts the Mac again.`
        : `${chatsLine(running, name)} Stopping ends the turns in progress, and they show as Stopped. The drive is saved; your next message starts the Mac again.`,
      confirmLabel: "Stop",
    });
  }
  return await confirmDialog({
    title: `Sleep ${name}?`,
    message: what === "session"
      ? `This session is running on ${name}. Sleep stops everything on the computer, so its work in progress may not finish. It uses no credits while asleep.`
      : `${chatsLine(running, name)} Sleep stops the turns in progress first, and they show as Stopped. Send again after it wakes. It uses no credits while asleep.`,
    confirmLabel: "Sleep",
  });
}

/**
 * One box action through this desktop's main process. ADE Cloud's refusals
 * come back as results; a throw is the IPC itself, logged and turned into a
 * refusal. Null when this window has no route to ADE Cloud.
 */
export async function callCloudMachineAction(input: CloudMachineActionArgs): Promise<CloudMachineActionResult | null> {
  const machineAction = window.ade?.cloud?.machineAction;
  if (!machineAction) return null;
  try {
    return await machineAction(input);
  } catch (error) {
    captureError(error, { fingerprint: ["cloud", "machine_action_ipc"], handled: true });
    return { ok: false, blocker: null, message: machineErrorText(error) };
  }
}

/**
 * Sleep, wake, resize, back up and Delete computer for the ADE Cloud group,
 * and Remove from account / Forget for the other account machines, with the
 * confirmations each one needs. A live cloud computer gets neither Remove
 * nor Forget: Delete computer is how it leaves the account.
 *
 * The box actions go to ADE Cloud through this desktop's main process, and
 * Remove / Forget to the account directory; all are account level, so
 * nothing here takes a pin.
 */
export function useCloudBoxActions(args: {
  /** Read the boxes again. */
  refresh: () => void;
  /** Read the account's machines again. */
  onAccountChanged?: () => void;
  /** Forget this computer's saved connection to a machine that left ADE. */
  forgetTarget: (targetId: string) => Promise<void>;
}) {
  const { refresh, onAccountChanged, forgetTarget } = args;
  const [pendingById, setPendingById] = useState<Record<string, CloudBoxPending>>({});
  const [errorById, setErrorById] = useState<Record<string, CloudBoxActionError>>({});
  /** A long action's sign-in link, while its new computer waits for the person's approval. */
  const [approvalById, setApprovalById] = useState<Record<string, string>>({});
  const setApproval = useCallback((instanceId: string, url: string | null) => {
    setApprovalById((current) => {
      if ((current[instanceId] ?? null) === url) return current;
      const next = { ...current };
      if (url) next[instanceId] = url;
      else delete next[instanceId];
      return next;
    });
  }, []);
  const [resizing, setResizing] = useState<CloudBoxContext | null>(null);

  const setPending = useCallback((instanceId: string, pending: CloudBoxPending | null) => {
    setPendingById((current) => {
      const next = { ...current };
      if (pending) next[instanceId] = pending;
      else delete next[instanceId];
      return next;
    });
  }, []);
  const setError = useCallback((instanceId: string, error: CloudBoxActionError | null) => {
    setErrorById((current) => {
      if (!error && !(instanceId in current)) return current;
      const next = { ...current };
      if (error) next[instanceId] = error;
      else delete next[instanceId];
      return next;
    });
  }, []);

  const run = useCallback(async (
    ctx: CloudBoxContext,
    action: CloudMachineActionKind,
    extra: { shape?: CloudShapeId; disk?: number; computerIdle?: boolean } = {},
  ): Promise<CloudMachineActionResult | null> => {
    if (!window.ade?.cloud?.machineAction) return null;
    const { instanceId } = ctx.box;
    setPending(instanceId, action);
    setError(instanceId, null);
    let result: CloudMachineActionResult | null;
    try {
      // Every wake here is a person's Wake or Start (a row's menu, a card, a parked row): Pricing v3 counts it as use.
      if (action === "wake") await noteCloudPersonStart(instanceId);
      result = await callCloudMachineAction({
        instanceId,
        action,
        ...extra,
        ...(action === "delete" ? { machineKey: ctx.accountMachine?.machineKey ?? null } : {}),
      });
    } finally {
      setPending(instanceId, null);
    }
    if (!result) return null;
    if (result.ok) {
      const title = action === "resize" && extra.disk !== undefined && extra.shape === undefined
        ? `Growing the disk of ${ctx.name}`
        : toastTitle(action, ctx.name);
      showToast({ tone: "success", title, message: result.message, replayMask: { title: true } });
    } else {
      setError(instanceId, { message: result.message, blocker: result.blocker, computerLimit: result.computerLimit ?? null });
    }
    refresh();
    return result;
  }, [refresh, setError, setPending]);

  const sleep = useCallback(async (ctx: CloudBoxContext) => {
    if (!(await confirmCloudSleep(ctx.name, ctx.work.runningChats, "chats", isCloudMacMachine(ctx.box)))) return;
    await run(ctx, "sleep");
  }, [run]);

  /**
   * Grows the disk to `toGb` at the same size, once the person agrees to the
   * restart it takes. That agreement is what `computerIdle` tells the server:
   * without it, a grow waits for the computer to be idle. The server's answer,
   * with its `diskRefusal` when refused; null when the person said no.
   */
  const growDisk = useCallback(async (ctx: CloudBoxContext, toGb: number): Promise<CloudMachineActionResult | null> => {
    const ok = await confirmDialog({
      title: `Grow the disk of ${ctx.name} to ${toGb} GB?`,
      message: `${ctx.name} restarts to grow its disk, so everything running on it stops: a chat turn in progress may fail and need a retry. It is back in a few minutes. A disk can't shrink later.`,
      confirmLabel: "Grow the disk",
    });
    if (!ok) return null;
    return await run(ctx, "resize", { disk: toGb, computerIdle: true });
  }, [run]);

  const deleteBox = useCallback(async (ctx: CloudBoxContext) => {
    const ok = await confirmDialog({
      title: `Delete ${ctx.name}?`,
      message: `${BRAND.NAME} deletes ${ctx.name} on ${BRAND.CLOUD_NAME} and removes it from your computers. Everything on its disk is gone for good: repos, lanes, and any work you have not pushed.`,
      children: ctx.work.runningChats > 0
        ? <Banner layout="inline" model={{ id: "cloud-delete-running", tone: "warning", title: `${chatsLine(ctx.work.runningChats, ctx.name)} They stop for good.` }} />
        : undefined,
      confirmLabel: "Delete computer",
      destructive: true,
      size: "md",
    });
    if (!ok) return;
    const result = await run(ctx, "delete");
    if (result?.ok) {
      if (ctx.targetId) {
        await forgetTarget(ctx.targetId).catch((error: unknown) =>
          captureError(error, { fingerprint: ["cloud", "forget_deleted_target"], handled: true }));
      }
      onAccountChanged?.();
    }
  }, [forgetTarget, onAccountChanged, run]);

  // Machine keys with a removal running (its confirmation included), so a second click starts nothing.
  const removing = useRef(new Set<string>());
  /**
   * Remove from account: the machine is signed out of DAEX and its row goes
   * on every device, and this computer's saved connection with it. Never
   * offered for a live cloud computer (Delete computer is the way).
   */
  const removeFromAde = useCallback(async (input: {
    machine: AdeAccountMachine;
    name: string;
    targetId: string | null;
    onError: (message: string) => void;
  }) => {
    const key = input.machine.machineKey;
    if (removing.current.has(key)) return;
    removing.current.add(key);
    try {
      const scoutWarning = scoutsLivingOnDeviceWarning(input.machine.deviceId);
      const ok = await confirmDialog({
        title: accountMachineRemoveConfirmTitle(input.name),
        message: <span style={{ whiteSpace: "pre-line" }}>{accountMachineRemovalConfirmBody(input.machine)}</span>,
        children: scoutWarning
          ? <Banner layout="inline" model={{ id: "machine-remove-scouts", tone: "warning", title: scoutWarning }} />
          : undefined,
        confirmLabel: ACCOUNT_MACHINE_REMOVE_CONFIRM_LABEL,
        destructive: true,
        size: "md",
      });
      if (!ok) return;
      const removeMachine = window.ade?.account?.removeMachine;
      if (!removeMachine) return;
      try {
        await removeMachine(input.machine.machineKey);
        if (input.targetId) {
          await forgetTarget(input.targetId).catch((error: unknown) =>
            captureError(error, { fingerprint: ["cloud", "forget_removed_target"], handled: true }));
        }
        showToast({ tone: "success", title: accountMachineRemovedToast(input.name), replayMask: { title: true } });
      } catch (error) {
        captureError(error, { fingerprint: ["cloud", "remove_from_ade"], handled: true });
        input.onError(machineErrorText(error));
      } finally {
        onAccountChanged?.();
        refresh();
      }
    } finally {
      removing.current.delete(key);
    }
  }, [forgetTarget, onAccountChanged, refresh]);

  /**
   * Forget: the machine leaves the list on every device and stays signed in;
   * this computer drops its saved connection to it. Also the cleanup for a
   * cloud row whose computer was deleted on the provider's side.
   */
  const forgetFromAccount = useCallback(async (input: {
    machine: AdeAccountMachine;
    name: string;
    targetId: string | null;
    /** The row is a box deleted on the provider site: only its entry is left. */
    deletedOnCloud?: boolean;
    onError: (message: string) => void;
  }) => {
    const key = input.machine.machineKey;
    if (removing.current.has(key)) return;
    removing.current.add(key);
    try {
      const ok = await confirmDialog({
        title: accountMachineForgetConfirmTitle(input.name),
        message: input.deletedOnCloud
          ? `${input.name} was deleted on ${BRAND.CLOUD_NAME}, so it no longer exists. This takes its entry off your machine list on every device.`
          : accountMachineForgetConfirmBody(input.name),
        confirmLabel: ACCOUNT_MACHINE_FORGET_CONFIRM_LABEL,
        size: "md",
      });
      if (!ok) return;
      const forgetMachine = window.ade?.account?.forgetMachine;
      if (!forgetMachine) return;
      try {
        await forgetMachine(input.machine.machineKey);
        if (input.targetId) {
          await forgetTarget(input.targetId).catch((error: unknown) =>
            captureError(error, { fingerprint: ["cloud", "forget_forgotten_target"], handled: true }));
        }
        showToast({ tone: "success", title: accountMachineForgottenToast(input.name), replayMask: { title: true } });
      } catch (error) {
        captureError(error, { fingerprint: ["cloud", "forget_from_account"], handled: true });
        input.onError(machineErrorText(error));
      } finally {
        onAccountChanged?.();
        refresh();
      }
    } finally {
      removing.current.delete(key);
    }
  }, [forgetTarget, onAccountChanged, refresh]);

  /**
   * Copy, Move and Reconnect run for minutes in the main process and report
   * like a create; the card shows the step meanwhile and a toast says how it
   * ended.
   */
  const runLong = useCallback(async (ctx: CloudBoxContext, kind: "copy" | "move" | "reconnect", start: (requestId: string) => Promise<{ started: boolean }>) => {
    const bridge = window.ade?.cloud;
    if (!bridge?.onCreateProgress) return;
    // A UUID: a copy or move ADE's server runs takes it as its own id, so a start sent twice is one copy.
    const requestId = crypto.randomUUID();
    const { instanceId } = ctx.box;
    setPending(instanceId, kind);
    setError(instanceId, null);
    const off = bridge.onCreateProgress((progress) => {
      if (progress.requestId !== requestId) return;
      // The new computer's sign-in stopped on the person: the card offers Approve until it goes on.
      setApproval(instanceId, progress.stage === "approve_elsewhere" ? progress.approvalUrl ?? null : null);
      if (progress.stage === "done") {
        off();
        setPending(instanceId, null);
        showToast({ tone: "success", title: kind === "copy" ? `Copied ${ctx.name}` : kind === "move" ? `Moved ${ctx.name}` : `Reconnected ${ctx.name}`, message: progress.message, replayMask: { title: true } });
        refresh();
        onAccountChanged?.();
      } else if (progress.stage === "failed") {
        off();
        setPending(instanceId, null);
        setError(instanceId, { message: progress.error ?? progress.message, blocker: null });
        refresh();
      }
    });
    try {
      const started = await start(requestId);
      if (!started.started) throw new Error(`${BRAND.NAME} couldn't start that.`);
    } catch (error) {
      off();
      setPending(instanceId, null);
      setApproval(instanceId, null);
      setError(instanceId, { message: machineErrorText(error), blocker: null });
    }
  }, [onAccountChanged, refresh, setApproval, setError, setPending]);

  const copyBox = useCallback(async (ctx: CloudBoxContext) => {
    const copyMachine = window.ade.cloud?.copyMachine;
    if (!copyMachine) return;
    // The cards that offer Copy keep the list watched, so its account gives the words.
    // A copy is a new computer at the same size: its rate is the size's, both prices under Pricing v3.
    const account = watchedCloudMachines()?.account;
    const words = cloudUnitWords(account);
    const view = cloudPricingOf(account) ? cloudAdsViewOf(account) : null;
    const shape = view && ctx.box.shapeId ? cloudShapeById(ctx.box.shapeId) : null;
    const tier = shape ? cloudTiers(cloudCatalogOf(account)).find((entry) => entry.cpu === shape.cpu && entry.memoryGb === shape.memoryGb && entry.multiplierMilli === Math.round((ctx.box.hoursRate ?? -1) * 1000)) : null;
    const rate = tier ? `uses ${cloudRateText(cloudTierRatePair(tier), view, words)}`
      : ctx.box.hoursRate != null ? formatCloudHoursRate(ctx.box.hoursRate, words) : null;
    const ok = await confirmDialog({
      title: `Copy ${ctx.name}?`,
      message: `${BRAND.NAME} makes a new computer with the same files (repos, lanes, installed dependencies) and signs it in as a new computer${rate ? `. It ${rate} while awake` : ""}. A big disk takes a few minutes.`,
      confirmLabel: "Copy",
    });
    if (!ok) return;
    await runLong(ctx, "copy", (requestId) => copyMachine({ requestId, instanceId: ctx.box.instanceId, name: `${ctx.name} copy` }));
  }, [runLong]);

  const updateBox = useCallback(async (ctx: CloudBoxContext) => {
    const ok = await confirmDialog({
      title: `Update ${ctx.name}?`,
      message: `${ctx.name} restarts on the current ${BRAND.NAME} now. Its files and repos stay; running chats, terminals and processes stop. It also updates itself when it's idle or asleep.`,
      confirmLabel: "Update",
    });
    if (ok) await run(ctx, "update");
  }, [run]);

  /**
   * Move to the other kind. `shape` picks the new computer's size (the
   * Android notice asks for the smallest full computer that runs it, Large);
   * without it the new one keeps this size.
   */
  const moveBox = useCallback(async (ctx: CloudBoxContext, shape?: CloudShapeId | null) => {
    const moveMachine = window.ade.cloud?.moveMachine;
    if (!moveMachine) return;
    const to = ctx.box.type === "vm" ? "box" : "vm";
    // The size the new computer gets: the one asked for, else this one's
    // (main falls back to Small the same way).
    const target = (shape ? cloudShapeById(shape) : null)
      ?? cloudShape(ctx.box.shapeId)
      ?? cloudShapeFor(ctx.box.resources)
      ?? cloudShapeById("2x4");
    // A full computer smaller than Large runs Docker but not Android: say so.
    const runs = cloudShapeRunsAndroid(target.id)
      ? "Android and Docker; it uses credits faster"
      : "Docker; it uses credits faster. Android needs a Large or X-Large full computer: resize it after the move, or use Move in the Android pane";
    const ok = await confirmDialog({
      title: to === "vm" ? `Move ${ctx.name} to a full computer?` : `Move ${ctx.name} to a standard computer?`,
      message: to === "vm"
        ? `${BRAND.NAME} makes a ${cloudFullComputerSizeLabel(target)} full computer (${runs}), copies every repo, lane and chat on ${ctx.name} into it, then deletes ${ctx.name}. Running processes stop.`
        : `${BRAND.NAME} makes a standard computer, copies every repo, lane and chat on ${ctx.name} into it, then deletes ${ctx.name}. Docker images and volumes stay behind, and running processes stop.`,
      confirmLabel: "Move",
      destructive: true,
      size: "md",
    });
    if (!ok) return;
    await runLong(ctx, "move", (requestId) => moveMachine({
      requestId,
      instanceId: ctx.box.instanceId,
      machineKey: ctx.accountMachine?.machineKey ?? null,
      to,
      ...(shape ? { shape } : {}),
    }));
  }, [runLong]);

  /**
   * Reconnect: a box removed from ADE keeps its files and identity, and its
   * ADE refuses the account until it is signed in again. ADE does that on the
   * box and approves it with this computer's account; it comes back as the
   * same machine under Your computers.
   */
  const reconnectBox = useCallback(async (ctx: CloudBoxContext) => {
    const reconnectMachine = window.ade.cloud?.reconnectMachine;
    if (!reconnectMachine) return;
    await runLong(ctx, "reconnect", (requestId) => reconnectMachine({ requestId, instanceId: ctx.box.instanceId }));
  }, [runLong]);

  /** The ⋯ menu items for a box, after the row's own (Rename, Test…). */
  const actionsFor = useCallback((ctx: CloudBoxContext, _onAccountError: (message: string) => void): MachineAction[] => {
    const { box } = ctx;
    const busy = pendingById[box.instanceId] != null;
    const suspended = box.pastDue;
    const items: MachineAction[] = [];
    // The server lists what this computer refuses (a Mac: size, copy, move, update, backups).
    const allows = (action: CloudComputerAction) => cloudMachineAllows(box, action);
    const mac = isCloudMacMachine(box);
    if (box.state === "running") {
      // A Mac's sleep is its stop: the server saves its drive and lets the Mac go.
      items.push({ key: "cloud-sleep", label: mac ? "Stop now" : "Sleep", icon: <Moon size={14} />, disabled: busy, onSelect: () => void sleep(ctx) });
    }
    // A computer the server can't wake now says why on its row (`unavailable`), with no Wake;
    // so does a Mac whose drive is gone or that is still saving it.
    const macPhase = mac ? cloudMacPhaseOf(box.mac, box.state) : null;
    const macCantStart = macPhase === "drive_lost" || macPhase === "stopping";
    if ((box.state === "asleep" || box.state === "stopped") && !suspended && !box.unavailable && !macCantStart) {
      items.push({
        key: "cloud-wake",
        label: box.state === "stopped" ? "Start" : "Wake",
        icon: <Sun size={14} />,
        disabled: busy,
        onSelect: () => void run(ctx, "wake"),
      });
    }
    if (box.state === "running" && box.resources && allows("resize")) {
      items.push({ key: "cloud-resize", label: "Resize…", icon: <ArrowsOutSimple size={14} />, disabled: busy, onSelect: () => setResizing(ctx) });
    }
    if (box.machineKey && allows("copy") && (box.state === "running" || box.state === "asleep" || box.state === "stopped")) {
      items.push({ key: "cloud-copy", label: "Copy…", icon: <Copy size={14} />, disabled: busy, onSelect: () => void copyBox(ctx) });
    }
    if (box.machineKey && allows("move") && (box.state === "running" || box.state === "asleep" || box.state === "stopped")) {
      items.push({
        key: "cloud-move",
        label: box.type === "vm" ? "Move to a standard computer…" : "Move to a full computer…",
        icon: <ArrowsLeftRight size={14} />,
        disabled: busy,
        onSelect: () => void moveBox(ctx),
      });
    }
    if (allows("update") && (box.state === "running" || box.state === "asleep" || box.state === "stopped")) {
      items.push({ key: "cloud-update", label: "Update this computer", icon: <ArrowClockwise size={14} />, disabled: busy, onSelect: () => void updateBox(ctx) });
    }
    if (allows("backup") && (box.state === "running" || box.state === "asleep" || box.state === "stopped")) {
      items.push({ key: "cloud-backup", label: "Back up now", icon: <CloudArrowUp size={14} />, disabled: busy, onSelect: () => void run(ctx, "backup") });
    }
    // A box that joined once (it carries its machine key) and left the account.
    if (ctx.accountKnown && !ctx.accountMachine && box.machineKey && !suspended && window.ade?.cloud?.reconnectMachine
      && (box.state === "running" || box.state === "asleep" || box.state === "stopped")) {
      items.push({ key: "cloud-reconnect", label: `Reconnect to ${BRAND.NAME}`, icon: <PlugsConnected size={14} />, disabled: busy, onSelect: () => void reconnectBox(ctx) });
    }
    // No Remove or Forget for a live cloud computer: hiding a computer that
    // still uses credits would be a trap. Delete computer is the way out.
    items.push({
      key: "cloud-delete",
      label: "Delete computer",
      ariaLabel: `Delete ${ctx.name} on ${BRAND.CLOUD_NAME}`,
      icon: <Trash size={14} />,
      danger: true,
      disabled: busy || box.state === "deleting",
      onSelect: () => void deleteBox(ctx),
    });
    return items;
  }, [copyBox, deleteBox, moveBox, pendingById, reconnectBox, run, sleep, updateBox]);

  const dialog: ReactNode = resizing ? (
    <CloudResizeDialog
      ctx={resizing}
      onCancel={() => setResizing(null)}
      onResize={(shape) => {
        const ctx = resizing;
        setResizing(null);
        void run(ctx, "resize", { shape });
      }}
    />
   ) : null;

  return {
    pendingById,
    errorById,
    /** A copy's or move's sign-in link, while the new computer waits for the person (its card's Approve). */
    approvalById,
    dismissError: (instanceId: string) => setError(instanceId, null),
    /** Shows a failure of an action run outside this hook (a lane job) where its own failures show. */
    reportError: (instanceId: string, message: string) => setError(instanceId, { message, blocker: null }),
    actionsFor,
    wake: (ctx: CloudBoxContext) => run(ctx, "wake"),
    /** The person's update, with its confirm: Retry on a failed update line. */
    update: updateBox,
    removeFromAde,
    forgetFromAccount,
    moveBox,
    /** Opens the Resize dialog (rendered by `dialog`). */
    resize: (ctx: CloudBoxContext) => setResizing(ctx),
    growDisk,
    dialog,
  };
}

function toastTitle(action: CloudMachineActionKind, name: string): string {
  switch (action) {
    case "sleep":
      return `${name} is asleep`;
    case "wake":
      return `${name} is waking`;
    case "resize":
      return `Resized ${name}`;
    case "backup":
      return `Backed up ${name}`;
    case "delete":
      return `Deleted ${name}`;
    case "update":
      return `Updating ${name}`;
  }
}

/**
 * Pick a new size. The box restarts to change it: files stay, running work
 * stops. Said plainly every time, and louder when Activity shows chats running.
 */
function CloudResizeDialog({
  ctx,
  onCancel,
  onResize,
}: {
  ctx: CloudBoxContext;
  onCancel: () => void;
  onResize: (shape: CloudShapeId) => void;
}) {
  const { box, name, work } = ctx;
  const current = box.shapeId;
  const [picked, setPicked] = useState<CloudShapeId | null>(null);
  const choice = picked ?? CLOUD_SHAPES.find((shape) => shape.id !== current)?.id ?? null;
  const kind = cloudMachineKindOf(box.type);
  const account = useCloudMachines(true).result?.account;
  const catalog = cloudCatalogOf(account);
  const words = cloudUnitWords(account);
  const view = cloudPricingOf(account) ? cloudAdsViewOf(account) : null;
  const tiers = cloudTiers(catalog);
  const running = work.runningChats > 0;
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onCancel(); }}
      title={`Resize ${name}`}
      description={`${name} restarts to change size. Its files stay; running chats, terminals and processes stop, and ${BRAND.NAME} on it starts again in a few seconds.`}
      size="sm"
      actions={[
        {
          label: running ? "Resize anyway" : "Resize",
          onClick: () => { if (choice) onResize(choice); },
          disabled: !choice || choice === current,
          autoFocus: true,
        },
        { label: "Cancel", onClick: onCancel, variant: "secondary" },
      ]}
    >
      <div style={{ display: "grid", gap: 10 }}>
        {running ? (
          <Banner layout="inline" model={{ id: "cloud-resize-running", tone: "warning", title: chatsLine(work.runningChats, name), detail: "Resizing stops them. Wait for them to finish, or resize anyway." }} />
        ) : null}
        <div role="radiogroup" aria-label="Size" className="ade-cx-cloud-shapes">
          {CLOUD_SHAPES.map((shape) => {
            const full = cloudHoursRate(kind, shape.id, catalog);
            // Under Pricing v3, both prices of the size (the one the person pays now first).
            const tier = view ? tiers.find((entry) => entry.cpu === shape.cpu && entry.memoryGb === shape.memoryGb && entry.multiplierMilli === Math.round(full * 1000)) : null;
            const rate = tier ? cloudRateText(cloudTierRatePair(tier), view, words) : capitalizeCloudPhrase(formatCloudHoursRate(full, words));
            const isCurrent = shape.id === current;
            return (
              <button
                key={shape.id}
                type="button"
                role="radio"
                aria-checked={shape.id === choice}
                className="ade-cx-cloud-shape"
                data-current={isCurrent ? "true" : undefined}
                onClick={() => setPicked(shape.id)}
              >
                <span className="ade-cx-cloud-shape-size kit-num">{[cloudSizeName(kind, shape, catalog), `${shape.cpu} CPU · ${shape.memoryGb} GB`].filter(Boolean).join(" · ")}</span>
                <span className="ade-cx-cloud-shape-price kit-num">{rate}</span>
                {isCurrent ? <span className="kit-tag">Now</span> : null}
              </button>
            );
          })}
        </div>
      </div>
    </Dialog>
  );
}
