import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CLOUD_COMPUTER_UNAVAILABLE_SENTENCE } from "../../../../../account-directory/src/cloud/contract";
import { WOKEN_MACHINE_STILL_STARTING, wokenMachineConnectWaitMs } from "../../../shared/wokenMachine";
import { cloudConnectionMachineKey, isCloudConnectionTarget, isSavedChatsMachineId, savedChatComputerGone } from "../../state/cloudSavedChats";
import { savedChatsMachineKey } from "../../../shared/cloudSavedChats";
import { useCloudViewOnScreen } from "../../state/crossMachineLanes";
import { useCloudLaneComputer } from "../../state/adeCloudLaneIndex";
import { cloudComputerResting, useCloudComputer } from "../remoteTargets/useCloudComputer";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import { clearCloudMachineWakeFailure, useCloudMachineWakeFailure, useCloudMachineWakeInFlight } from "../../lib/cloudMachineWake";
import { Banner } from "../ui/notice";
import { ipcErrorMessage } from "../../lib/format";
import { BRAND } from "../../../shared/brand";
import { noteCloudPersonStart } from "../../state/cloudAdsSent";

export type ChatMachineWake = {
  /** The chat's machine is an ADE Cloud computer that is asleep, stopped, or coming up. */
  resting: boolean;
  /** The chat's machine was an ADE Cloud computer that has been deleted. */
  gone: boolean;
  /**
   * The chat's machine is an ADE Cloud computer, awake or not: its cited
   * pictures are read from the account's saved copy first, so viewing them
   * never wakes it or keeps it awake (`useSavedChatProof`).
   */
  cloud?: boolean;
  /** That computer's account key, when `cloud`; null when not known. */
  cloudMachineKey?: string | null;
  /** The chat's machine is a DAEX Cloud Mac: it stops and starts, never sleeps or wakes. */
  mac?: boolean;
  /** A wake from here is under way: the connect, then the wait to read online. */
  waking: boolean;
  /** Why the last wake failed, as one sentence, or null. */
  error: string | null;
  /**
   * Wakes the chat's machine and connects it: the person's own Connect, so a
   * sleeping cloud computer wakes (`remoteConnectionService` wakes on an
   * explicit connect). True once the scope reads online. False, with `error`
   * set, when the connect fails, another wake already runs, or the machine
   * does not read online within `wokenMachineConnectWaitMs` (a Mac takes
   * minutes to start): the caller's
   * control comes back.
   *
   * `pressed`: a person pressed an explicit Start, Wake or Try again button,
   * so Pricing v3 counts the start as use (`noteCloudPersonStart`). Never for
   * an automatic wake, a list open or a tool that wakes on its own.
   */
  wake: (options?: ChatMachineWakeOptions) => Promise<boolean>;
  /** `wake()`, then `run` once the machine reads online. Resolves as `wake()` does. */
  wakeThen: (run: () => void, options?: ChatMachineWakeOptions) => Promise<boolean>;
};

export type ChatMachineWakeOptions = { pressed?: boolean };

const NOT_RESTING: ChatMachineWake = {
  resting: false,
  gone: false,
  waking: false,
  error: null,
  wake: async () => false,
  wakeThen: async () => false,
};

/** Why a cloud computer can't show a proof right now: asleep, waking from here, or deleted. */
export type ChatMachineReach = "asleep" | "waking" | "gone";

/** The chat's machine as a notice words it; null when it is not a sleeping or deleted cloud computer. */
export function chatMachineReach(machine: Pick<ChatMachineWake, "gone" | "waking" | "resting">): ChatMachineReach | null {
  if (machine.gone) return "gone";
  if (machine.waking) return "waking";
  return machine.resting ? "asleep" : null;
}

/** One sentence for a picture, video or proof on a cloud computer that is asleep, waking or deleted. */
export function chatMachineMediaSentence(reach: ChatMachineReach, noun: string, machineName: string, wakeError?: string | null, mac = false): string {
  switch (reach) {
    case "asleep":
      return `This ${noun} is on ${machineName}, which is ${mac ? "stopped" : "asleep"}.${wakeError ? ` ${wakeError}` : ""}`;
    case "waking":
      return mac ? `Starting ${machineName} to show this ${noun}…` : `Waking ${machineName} to show this ${noun}…`;
    case "gone":
      return `This ${noun} was on ${machineName}, which was deleted, so it can't be shown.`;
  }
}

const ChatMachineWakeContext = createContext<ChatMachineWake | null>(null);

/**
 * Whether the chat's machine is only asleep (a person's click may wake it) or
 * gone, as opposed to unreachable, worked out once for the chat: the proof
 * tiles, code blocks and model chips of a transcript read it from here. A
 * machine that is online reads `resting: false, gone: false` and nothing is
 * read for it. While it is offline, the computer list is watched once for
 * the chat; once the list says the machine is not a cloud computer, it is
 * not watched again for that machine.
 *
 * The wake is the explicit connect of the chat's own machine (the scope's
 * binding: the pin, or the tab's binding for an unpinned chat), never the
 * tab's machine in its place. One wake runs at a time for the chat.
 */
export function ChatMachineWakeProvider({ children }: { children: ReactNode }) {
  const scope = useChatRuntimeScope();
  const offline = scope.isRemote && !scope.online;
  // Non-reactive, as the composer reads it: it changes with the saved-chat
  // sync, which re-renders the chat anyway.
  const gone = offline && scope.sessionId != null && savedChatComputerGone(scope.pin, scope.sessionId);
  const targetId = scope.binding?.kind === "remote" ? scope.binding.targetId : null;
  const cloud = targetId != null && (isCloudConnectionTarget(targetId) || isSavedChatsMachineId(targetId));
  // An open chat on an ADE Cloud computer is watched for its sleep and its wake.
  useCloudViewOnScreen(cloud);
  // The target the list said is no cloud computer: not watched again.
  const [notCloudTargetId, setNotCloudTargetId] = useState<string | null>(null);
  const { box, known, refresh } = useCloudComputer(scope.binding, offline && !gone && targetId !== notCloudTargetId);
  useEffect(() => {
    if (known && !box && targetId) setNotCloudTargetId(targetId);
  }, [box, known, targetId]);
  const resting = offline && !gone && cloudComputerResting(box);
  // Both stamped with the target they are for: the single-chat view keeps
  // this provider mounted across chats, and another machine's chat must not
  // show this machine's wake or its late failure.
  const [wakingTargetId, setWakingTargetId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ targetId: string; message: string } | null>(null);
  // Opening the chat from a list wakes its computer (`wakeRestingCloudMachine`);
  // the computer reads "starting" while any wake runs. Either is this chat's
  // wake too, so the view shows its progress and its failure.
  const machineKey = box?.machineKey ?? null;
  const listWaking = useCloudMachineWakeInFlight(machineKey);
  const listFailure = useCloudMachineWakeFailure(machineKey);
  const error = (failure && failure.targetId === targetId ? failure.message : null) ?? (resting ? listFailure : null);
  // A list wake's failure is over once the computer is up. The computer is
  // not read while the chat is online, so its key is the last one read for
  // this chat's target.
  const lastMachineKeyRef = useRef<{ targetId: string | null; machineKey: string } | null>(null);
  // The computer keeps its key after it comes up, so the failure is cleared on
  // `online` either way; a stale one read as a failed wake at the next sleep.
  useEffect(() => {
    if (machineKey) lastMachineKeyRef.current = { targetId, machineKey };
    if (scope.online && lastMachineKeyRef.current?.targetId === targetId) {
      clearCloudMachineWakeFailure(lastMachineKeyRef.current.machineKey);
      setFailure((current) => (current?.targetId === targetId ? null : current));
    }
  }, [machineKey, scope.online, targetId]);
  // A failed wake from here wins over the inferred progress: a computer stuck
  // in "starting" must still show the failure and its Try again.
  const waking = (targetId != null && wakingTargetId === targetId)
    || (resting && error == null && (listWaking || box?.state === "starting"));
  // `scope.online` follows the connection snapshot: main pushes
  // `onConnectionSnapshotChanged` once the connect succeeds, and
  // `crossMachineLanes.ts` (`applySnapshot` → `applyReachability`) sets the
  // machine's entry online, which the scope reads. A wake waits for that.
  const onlineRef = useRef(scope.online);
  onlineRef.current = scope.online;
  const targetRef = useRef(targetId);
  targetRef.current = targetId;
  const pendingRef = useRef<{ resolve: (online: boolean) => void; timer: number } | null>(null);
  // From the click to the end of the wait: a second click on the same machine
  // meanwhile starts nothing.
  const inFlightTargetRef = useRef<string | null>(null);

  const settle = useCallback((online: boolean) => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    window.clearTimeout(pending.timer);
    pending.resolve(online);
  }, []);

  useEffect(() => {
    if (scope.online) settle(true);
  }, [scope.online, settle]);
  // A chat that closes, or a switch to another machine's chat, drops the wait:
  // the cleanup runs before the effect above reads the new chat's `online`.
  useEffect(() => () => settle(false), [settle, targetId]);

  const wake = useCallback(async (options?: ChatMachineWakeOptions): Promise<boolean> => {
    const connect = window.ade?.remoteRuntime?.connect;
    // An ADE Cloud computer wakes through the account connect, the same call
    // a list's wake uses: on ADE Web a plain connect only dials, and a
    // sleeping computer does not answer it.
    const connectCloud = machineKey ? window.ade?.machines?.connect : undefined;
    if (!targetId || (!connect && !connectCloud) || inFlightTargetRef.current === targetId) return false;
    inFlightTargetRef.current = targetId;
    const fail = (message: string) => setFailure({ targetId, message });
    try {
      setWakingTargetId(targetId);
      setFailure(null);
      if (machineKey) clearCloudMachineWakeFailure(machineKey);
      // A person's own button: the proof first (at most 1.5 s, never fails the wake).
      if (options?.pressed) await noteCloudPersonStart(box?.instanceId);
      try {
        if (machineKey && connectCloud) {
          const result = await connectCloud(machineKey);
          if (!result.ok) throw new Error(result.message);
        } else if (connect) {
          await connect(targetId);
        }
      } catch (connectFailure) {
        console.warn("[cloud] waking the chat's machine failed", connectFailure);
        // A refusal carries the server's sentence (hours, a block, too many awake).
        fail(cloudWakeFailureSentence(connectFailure, box?.os === "mac"));
        refresh();
        return false;
      }
      refresh();
      // The person opened another machine's chat meanwhile: its `online` is not this wake's.
      if (targetRef.current !== targetId) return false;
      if (onlineRef.current) return true;
      // One timer for this click, not a poll: the snapshot settles it sooner.
      const mac = box?.os === "mac";
      return await new Promise<boolean>((resolve) => {
        const timer = window.setTimeout(() => {
          fail(`Your ${BRAND.CLOUD_NAME} ${mac ? "Mac" : "computer"} hasn't answered yet. ${WOKEN_MACHINE_STILL_STARTING}`);
          settle(false);
        }, wokenMachineConnectWaitMs(mac));
        pendingRef.current = { resolve, timer };
      });
    } finally {
      if (inFlightTargetRef.current === targetId) inFlightTargetRef.current = null;
      setWakingTargetId((current) => (current === targetId ? null : current));
    }
  }, [box?.instanceId, box?.os, machineKey, refresh, settle, targetId]);

  const wakeThen = useCallback(async (run: () => void, options?: ChatMachineWakeOptions): Promise<boolean> => {
    const online = await wake(options);
    if (online) run();
    return online;
  }, [wake]);

  const mac = box?.os === "mac";
  const cloudMachineKey = !cloud || !targetId
    ? null
    : cloudConnectionMachineKey(targetId) ?? savedChatsMachineKey(targetId) ?? machineKey;
  const value = useMemo<ChatMachineWake>(
    () => ({ resting, gone, cloud, cloudMachineKey, mac, waking, error, wake, wakeThen }),
    [cloud, cloudMachineKey, error, gone, mac, resting, wake, wakeThen, waking],
  );
  return <ChatMachineWakeContext.Provider value={value}>{children}</ChatMachineWakeContext.Provider>;
}

/**
 * "Can't wake: <the server's sentence>" for a wake that failed, else a plain
 * try-again line. Never the computer's own name.
 */
export function cloudWakeFailureSentence(error: unknown, mac = false): string {
  const reason = ipcErrorMessage(error).trim();
  // The server's whole sentence for a computer it can't wake now: shown as it is.
  if (reason.includes(CLOUD_COMPUTER_UNAVAILABLE_SENTENCE)) return CLOUD_COMPUTER_UNAVAILABLE_SENTENCE;
  // It was started and is still coming up: not a wake that failed.
  if (reason.includes(WOKEN_MACHINE_STILL_STARTING)) return `Your ${BRAND.CLOUD_NAME} ${mac ? "Mac" : "computer"} hasn't answered yet. ${WOKEN_MACHINE_STILL_STARTING}`;
  if (mac) return reason ? `Can't start the Mac: ${reason}` : `${BRAND.NAME} couldn't start your ${BRAND.CLOUD_NAME} Mac. Try again.`;
  return reason ? `Can't wake: ${reason}` : `${BRAND.NAME} couldn't wake your ${BRAND.CLOUD_NAME} computer. Try again.`;
}

/** The chat's machine as `ChatMachineWakeProvider` found it; outside a chat, never resting. */
export function useChatMachineWake(): ChatMachineWake {
  return useContext(ChatMachineWakeContext) ?? NOT_RESTING;
}

/**
 * The opened chat's line for a failed wake of its ADE Cloud computer (with
 * Try again). Asleep and waking are not problems, so a lane computer shows
 * them on the chat header's cloud button instead (`CloudLaneHeaderButton`),
 * and sending a message still wakes it. Only where that button isn't shown
 * (`headerLaneId` null: no header, or a cloud computer that holds no lane)
 * does this line say asleep (with Wake) and waking. Nothing for a machine
 * that is up or not a cloud computer.
 */
export function ChatMachineWakeBanner({ style, headerLaneId }: {
  style?: CSSProperties;
  /** The lane the chat header's cloud button is for, or null when the chat shows no header. */
  headerLaneId: string | null;
}) {
  const machine = useChatMachineWake();
  const onHeader = useCloudLaneComputer(headerLaneId) != null;
  if (machine.gone || !machine.resting) return null;
  if (machine.waking) {
    if (onHeader) return null;
    return (
      <Banner
        layout="inline"
        style={style}
        model={{ id: "chat-machine-waking", tone: "info", busy: true, title: `Waking your ${BRAND.CLOUD_NAME} computer…`, detail: "You can leave this chat. Your work goes on when it is up." }}
      />
    );
  }
  if (!machine.error) {
    if (onHeader) return null;
    // Asleep, nobody woke it yet, and no header button says so: offer the wake here.
    return (
      <Banner
        layout="inline"
        style={style}
        model={{
          id: "chat-machine-asleep",
          tone: "info",
          title: `This ${BRAND.CLOUD_NAME} computer is asleep`,
          detail: "Wake it to keep working. Sending a message wakes it too.",
          actions: [{ label: "Wake", onClick: () => void machine.wake({ pressed: true }) }],
        }}
      />
    );
  }
  return (
    <Banner
      layout="inline"
      style={style}
      model={{
        id: "chat-machine-wake-failed",
        tone: "error",
        title: machine.error,
        report: false,
        actions: [{ label: "Try again", onClick: () => void machine.wake({ pressed: true }) }],
      }}
    />
  );
}
