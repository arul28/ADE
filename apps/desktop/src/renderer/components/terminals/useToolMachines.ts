import { useEffect, useMemo, useRef, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { AdeAccountMachine } from "../../../shared/types/account";
import { accountMachineDisplayName } from "../../../shared/accountDirectory";
import { accountMachinePresence } from "../../../shared/machinePresence";
import { machineNameForBinding, remoteMachineHostPlatform } from "../../../shared/machineIdentity";
import { sameMachineKey } from "../../../shared/machineAddress";
import { fetchAccountMachines } from "../../lib/account";
import { useReadRetryOnReconnect, useRemoteConnectionSnapshot } from "../../state/projectMachines";
import { useAppStore } from "../../state/appStore";
import { adeCloudLaneComputerForMachine, isAdeCloudComputer, useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { ADE_CLOUD_NAME } from "../../../shared/adeCloudMachine";
import { CLOUD_MAC_NAME } from "../../../shared/cloudMac";
import { isCloudPhoneMissingAnswer } from "../../../shared/types/deviceSources";
import { BRAND } from "../../../shared/brand";
import { cloudMachineRunsAndroid } from "../../../shared/adeCloud";
import { useCloudComputer } from "../remoteTargets/useCloudComputer";

/**
 * One machine on the person's ADE account, as the tools pane's "runs on" rails
 * name it.
 *
 * `isChat` is the chat's own machine: `here` for `ade devices use`, the machine
 * a device runs on when the chat chose nothing. `isViewer` is the computer
 * this window runs on (the browser tool's machine).
 */
export type ToolMachine = {
  key: string;
  name: string;
  platform: NodeJS.Platform | null;
  online: boolean;
  isChat: boolean;
  isViewer: boolean;
  /** The chat's machine is one of the account's DAEX Cloud computers (named "DAEX Cloud", or "DAEX Cloud Mac"). */
  adeCloud?: boolean;
  /** ADE Cloud: the account's cloud iPhone, not a machine of the person's (`ios@cloud`). */
  isCloudIphone?: boolean;
  /**
   * The chat's DAEX Cloud Linux computer can't run the Android emulator (a
   * standard computer, or a full one too small: `cloudMachineRunsAndroid`).
   * Unset while the account's computers are not read: no refusal before then.
   */
  cloudNoAndroid?: true;
};

/** The DAEX Cloud iPhone as a chip in the iPhone's "runs on" row. Only the iPhone has it. */
export const ADE_CLOUD_TOOL_MACHINE: ToolMachine = {
  key: "ade-cloud",
  name: `${BRAND.CLOUD_NAME} iPhone`,
  platform: "darwin",
  online: true,
  isChat: false,
  isViewer: false,
  isCloudIphone: true,
};

export type ToolMachines = {
  machines: ToolMachine[];
  /** The account's machine list: not read yet, read, or unreadable (signed out, offline). */
  read: "pending" | "ok" | "failed";
  /**
   * The ADE Cloud iPhone on this account, as the chat's brain reads it: `on`
   * (its chip is in `machines`), `off`, `update` (the chat's machine runs an
   * ADE from before the cloud iPhone, so it can't drive one until it
   * updates), or null before the read or when the brain can't say.
   */
  cloudIphone: "on" | "off" | "update" | null;
  /**
   * The ADE Cloud iPhone's read lost its link and runs again when the link is
   * back. Until then nobody knows whether a Mac can run the iPhone, so no tile
   * says none is online.
   */
  cloudIphoneLinkLost: boolean;
};

/** The account's iPhone access from the account server (no pin), or null when that can't be read. */
async function readAccountPhoneAccess(): Promise<"on" | "off" | null> {
  const read = typeof window === "undefined" ? undefined : window.ade?.cloud?.phoneAccountState;
  if (!read) return null;
  try {
    const state = await read();
    return state ? (state.access === "on" ? "on" : "off") : null;
  } catch (error) {
    console.warn("[tools-pane] could not read the account's cloud iPhone", error);
    return null;
  }
}

let localKeyCache: string | null = null;
let localKeyRead: Promise<string | null> | null = null;

function readLocalMachineKey(): Promise<string | null> {
  if (localKeyCache) return Promise.resolve(localKeyCache);
  localKeyRead ??= (window.ade?.account?.getLocalMachineIdentity?.() ?? Promise.resolve(null))
    .then((identity) => {
      localKeyCache = identity?.machineKey?.trim() || null;
      return localKeyCache;
    })
    .catch((error: unknown) => {
      // Without it this computer is not marked as the viewer; the rest still lists.
      console.warn("[tools-pane] could not read this machine's identity", error);
      return null;
    })
    .finally(() => { localKeyRead = null; });
  return localKeyRead;
}

function viewerPlatformGuess(): NodeJS.Platform | null {
  if (typeof navigator === "undefined") return null;
  const text = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  if (/Win/i.test(text)) return "win32";
  if (/Mac/i.test(text)) return "darwin";
  if (/Linux/i.test(text)) return "linux";
  return null;
}

/**
 * Every machine a device could run on for this chat: the account directory's
 * machines (one cached read per activation, `fetchAccountMachines`), joined
 * with this window's connection snapshot (a push feed) and this computer's
 * identity (read once). Nothing here polls.
 *
 * `runtimePin` is the chat's machine. A remote pin names its machine through
 * the connection whose target it addresses; a local pin, or none, is this
 * computer.
 */
export function useToolMachines(runtimePin: OpenProjectBinding | null, active: boolean, hostPlatform: NodeJS.Platform | null): ToolMachines {
  const { snapshot } = useRemoteConnectionSnapshot(active);
  const projectBinding = useAppStore((state) => state.projectBinding);
  const [directory, setDirectory] = useState<AdeAccountMachine[] | null>(null);
  const [read, setRead] = useState<ToolMachines["read"]>("pending");
  const [localKey, setLocalKey] = useState<string | null>(localKeyCache);
  const cloudIndex = useAdeCloudLaneComputers();

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    void Promise.all([
      fetchAccountMachines().catch((error: unknown) => {
        // Signed out or offline: only the chat's own machine (and connections) list.
        console.warn("[tools-pane] could not read the account's machines", error);
        return null;
      }),
      readLocalMachineKey(),
    ]).then(([result, key]) => {
      if (cancelled) return;
      setDirectory(result?.state === "ok" ? result.machines : null);
      setRead(result?.state === "ok" ? "ok" : "failed");
      if (key) setLocalKey(key);
    });
    return () => { cancelled = true; };
  }, [active]);

  const binding = runtimePin ?? projectBinding ?? null;
  const bindingKey = binding?.key ?? null;

  // The ADE Cloud iPhone, read once each time the pane opens, from the chat's
  // own brain (its account's beta list and minutes). Keyed on the pin's key.
  // Each answer names the pin it was read for: one read for another pin never shows here.
  // A read that lost its link (sent as the link dropped, or before it was
  // ready) runs again when the link to that machine is back: a null pin goes
  // to the tab's machine, so that is the link it waits on.
  const [cloudIphoneRead, setCloudIphoneRead] = useState<{ pinKey: string | null; access: ToolMachines["cloudIphone"]; linkLost: boolean } | null>(null);
  const cloudIphoneRetry = useReadRetryOnReconnect(binding);
  const pinRef = useRef(runtimePin);
  pinRef.current = runtimePin;
  const runtimePinKey = runtimePin?.key ?? null;
  useEffect(() => {
    if (!active) return undefined;
    const api = typeof window === "undefined" ? undefined : window.ade?.cloudPhone;
    if (!api?.status) return undefined;
    let cancelled = false;
    const pinKey = runtimePinKey;
    const failed = cloudIphoneRetry.begin();
    void api.status(pinRef.current).then(
      // Access is on or off; an older server's `soon` reads as off.
      (status) => { if (!cancelled) setCloudIphoneRead({ pinKey, access: status.access === "on" ? "on" : "off", linkLost: false }); },
      (error: unknown) => {
        // An older brain answers that it has no `cloud_phone` domain: the
        // panes say to update that machine. Anything else (signed out) shows nothing.
        console.warn("[tools-pane] could not read the ADE Cloud iPhone", error);
        const linkLost = failed(error);
        const access = isCloudPhoneMissingAnswer(error instanceof Error ? error.message : String(error ?? "")) ? "update" : null;
        if (!cancelled) setCloudIphoneRead({ pinKey, access, linkLost });
        // The chat's machine can't answer (asleep, offline, or a stand-in host that reads as an
        // older one): the account server says whether the account has the iPhone, so its pane
        // (and a live phone's Stop) still opens. The pane's own read then says what is wrong.
        void readAccountPhoneAccess().then((accountAccess) => {
          if (!cancelled && accountAccess === "on") setCloudIphoneRead({ pinKey, access: "on", linkLost });
        });
      },
    );
    return () => { cancelled = true; };
    // `begin` is stable; `retryKey` is the read again after a lost link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, runtimePinKey, cloudIphoneRetry.retryKey]);
  const cloudIphoneForPin = cloudIphoneRead?.pinKey === runtimePinKey ? cloudIphoneRead : null;
  const cloudIphone = cloudIphoneForPin?.access ?? null;
  const cloudIphoneLinkLost = cloudIphoneForPin?.linkLost === true;
  const targetId = binding?.kind === "remote" ? binding.targetId : null;
  const bindingName = binding ? machineNameForBinding(binding) : null;

  const listed = useMemo<ToolMachines>(() => {
    const connections = snapshot?.connections ?? [];
    const connectedKeys = connections
      .filter((entry) => entry.state === "connected")
      .map((entry) => entry.target.pairedMachine?.machineKey ?? null)
      .filter((key): key is string => Boolean(key));
    const chatKey = targetId
      ? connections.find((entry) => entry.target.id === targetId)?.target.pairedMachine?.machineKey ?? `target:${targetId}`
      : localKey ?? "this-machine";
    const isConnected = (key: string) => connectedKeys.some((entry) => sameMachineKey(entry, key));
    const out: ToolMachine[] = [];
    const seen = (key: string) => out.some((machine) => sameMachineKey(machine.key, key));
    // ADE Cloud computers are never a machine to pick by name. The chat's own
    // one stays, as "ADE Cloud", so the panes can say what runs there.
    const cloudOf = (key: string, hostname: string | null) => isAdeCloudComputer({ machineKey: key, hostname }, cloudIndex);
    const chatTarget = targetId ? connections.find((entry) => entry.target.id === targetId)?.target ?? null : null;
    const chatOnCloud = chatTarget != null && cloudOf(chatKey, chatTarget.hostname);
    // A cloud computer is Linux unless it is a DAEX Cloud Mac: the chat's host
    // answers first, then the account's listing, then the lane's record.
    const cloudChatPlatform = (key: string, hostname: string | null, listed: string | null): NodeJS.Platform =>
      hostPlatform
        ?? remoteMachineHostPlatform(listed)
        ?? (adeCloudLaneComputerForMachine({ machineKey: key, hostname }, cloudIndex.computers)?.os === "mac" ? "darwin" : "linux");
    const cloudChatMachine = (key: string, hostname: string | null, listed: string | null, online: boolean): ToolMachine => {
      const platform = cloudChatPlatform(key, hostname, listed);
      return { key, name: platform === "darwin" ? CLOUD_MAC_NAME : ADE_CLOUD_NAME, platform, online, isChat: true, isViewer: false, adeCloud: true };
    };
    for (const machine of directory ?? []) {
      if (seen(machine.machineKey)) continue;
      if (cloudOf(machine.machineKey, null)) {
        if (!sameMachineKey(machine.machineKey, chatKey)) continue;
        out.push(cloudChatMachine(machine.machineKey, null, machine.platform ?? null, true));
        continue;
      }
      const isViewer = Boolean(localKey && sameMachineKey(machine.machineKey, localKey));
      const connected = isConnected(machine.machineKey);
      const presence = accountMachinePresence(machine, { connected });
      out.push({
        key: machine.machineKey,
        name: accountMachineDisplayName(machine) ?? machine.machineKey.slice(0, 8),
        platform: remoteMachineHostPlatform(machine.platform),
        online: isViewer || connected || presence === "online",
        isChat: sameMachineKey(machine.machineKey, chatKey),
        isViewer,
      });
    }
    // Connected machines the directory did not list (signed out, an SSH box).
    for (const entry of connections) {
      const key = entry.target.pairedMachine?.machineKey;
      if (!key || seen(key)) continue;
      if (cloudOf(key, entry.target.hostname)) {
        if (!sameMachineKey(key, chatKey)) continue;
        out.push(cloudChatMachine(key, entry.target.hostname, entry.target.lastSeenArch ?? null, entry.state === "connected"));
        continue;
      }
      out.push({
        key,
        name: entry.target.name,
        platform: remoteMachineHostPlatform(entry.target.lastSeenArch ?? null),
        online: entry.state === "connected",
        isChat: sameMachineKey(key, chatKey),
        isViewer: false,
      });
    }
    // The chat's machine always has a chip, whatever the directory said.
    if (!out.some((machine) => machine.isChat)) {
      const isViewer = !targetId;
      out.unshift(chatOnCloud ? cloudChatMachine(chatKey, chatTarget?.hostname ?? null, null, true) : {
        key: chatKey,
        name: isViewer ? "This computer" : bindingName ?? "This chat's machine",
        platform: hostPlatform ?? (isViewer ? viewerPlatformGuess() : null),
        online: true,
        isChat: true,
        isViewer,
      });
    }
    // The chat's machine, then this computer, then the online, then the rest.
    const rank = (machine: ToolMachine) => (machine.isChat ? 0 : machine.isViewer ? 1 : machine.online ? 2 : 3);
    out.sort((a, b) => rank(a) - rank(b));
    const chatMachine = out.find((machine) => machine.isChat) ?? null;
    if (chatMachine && !chatMachine.platform && hostPlatform) chatMachine.platform = hostPlatform;
    // A chat on a DAEX Cloud Mac runs its own simulators at no extra cost: the cloud iPhone would charge on top.
    const onCloudMac = Boolean(chatMachine?.adeCloud && chatMachine.platform === "darwin");
    if (cloudIphone === "on" && !onCloudMac) out.push(ADE_CLOUD_TOOL_MACHINE);
    return { machines: out, read, cloudIphone, cloudIphoneLinkLost };
    // `bindingKey` stands for the binding's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bindingKey, bindingName, cloudIndex, cloudIphone, cloudIphoneLinkLost, directory, hostPlatform, localKey, read, snapshot, targetId]);

  // A chat on a DAEX Cloud Linux computer: whether that computer runs the
  // Android emulator comes from the account's computer list, found by the
  // chat's pin (the same read and pin as the Android pane's notice). A cloud
  // Mac never runs it, which its platform already says.
  const chatOnCloudLinux = listed.machines.some((machine) => machine.isChat && machine.adeCloud === true && machine.platform !== "darwin");
  const { box: chatCloudBox } = useCloudComputer(runtimePin, active && chatOnCloudLinux);
  const noAndroid = chatOnCloudLinux && chatCloudBox != null && !cloudMachineRunsAndroid(chatCloudBox);
  return useMemo<ToolMachines>(() => (noAndroid
    ? { ...listed, machines: listed.machines.map((machine) => (machine.isChat ? { ...machine, cloudNoAndroid: true as const } : machine)) }
    : listed), [listed, noAndroid]);
}
