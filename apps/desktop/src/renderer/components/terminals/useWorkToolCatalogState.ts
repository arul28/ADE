import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { activeRemoteWorkOnRow } from "../../../shared/chatRemoteWork";
import type { OpenProjectBinding, TerminalSessionSummary } from "../../../shared/types";
import { deviceKindRunsOnPlatform, type DeviceKind } from "../../../shared/types/deviceSources";
import { useRemoteWorkPinResolver } from "../../lib/remoteWorkPins";
import { setChatDeviceSource, useChatDeviceSources } from "./chatDeviceSources";
import { cleanUpRemoteWork } from "./remoteWorkCleanup";
import type { ToolMachine } from "./useToolMachines";
import { currentRemoteDeviceMachines, leftoverMachines, newestDeviceUseAt } from "./workToolCatalog";

/** One switch slot: the chat's machine, the chat, and the device kind. */
function pendingSlotOf(pinKey: string | null, sessionId: string | null | undefined, kind: DeviceKind | ""): string {
  return `${pinKey ?? "bound"}\u0000${sessionId ?? ""}\u0000${kind}`;
}

/**
 * Where this chat's devices are, and what it left on other machines: the tools
 * pane's device choice and Clean up wiring.
 *
 * - Where its devices are NOW: its device choice per kind (the same setting
 *   as `ade devices use`, kept by the chat's brain), read on the chat's
 *   machine, else the machine its CURRENT turn drives that kind on
 *   (`--machine` on each command). Never an earlier turn's machine.
 * - A pick in the open tool's machine row sets that choice. When the chat's
 *   brain keeps no choices (`unsupported`: an older ADE there), the pick is
 *   this panel's own view instead (`viewOnly`), so a device on another
 *   machine stays viewable after the turn that drove it.
 * - What it left on machines it is not using now: one Clean up line.
 *
 * `session` is the Work row on screen (its `remoteWork` and the machines its
 * turn uses now).
 */
export function useWorkToolCatalogState(args: {
  sessionId: string | null;
  chatPin: OpenProjectBinding | null;
  active: boolean;
  machines: readonly ToolMachine[];
  session: TerminalSessionSummary | null;
}) {
  const { sessionId, chatPin, active, machines, session } = args;
  const deviceSources = useChatDeviceSources(sessionId, chatPin, active);
  const chatPinKey = chatPin?.key ?? null;
  const chatPinRef = useRef(chatPin);
  chatPinRef.current = chatPin;

  const [viewPicks, setViewPicks] = useState<Partial<Record<DeviceKind, ToolMachine>>>({});
  useEffect(() => { setViewPicks({}); }, [sessionId, chatPinKey]);
  const viewOnly = Boolean(sessionId) && deviceSources.unsupported;
  const viewOnlyRef = useRef(viewOnly);
  viewOnlyRef.current = viewOnly;

  const activeRemoteUses = useMemo(() => activeRemoteWorkOnRow(session), [session]);
  const activeRemoteUsesRef = useRef(activeRemoteUses);
  activeRemoteUsesRef.current = activeRemoteUses;
  // A kept pick of the chat's own machine clears the kind's choice, which
  // would fall back to where this turn drove it: that use is set aside (per
  // kind, up to its `lastStartedAt`), so the pick stays until a newer one.
  const [pickedHere, setPickedHere] = useState<Partial<Record<DeviceKind, number>>>({});
  useEffect(() => { setPickedHere({}); }, [sessionId, chatPinKey]);
  // The cloud iPhone picked while the chat's machine can't keep the choice
  // (asleep, offline): shown here anyway, since the phone is the account's and
  // its pane reads and stops it through the account server.
  const [unkeptCloudPicks, setUnkeptCloudPicks] = useState<Partial<Record<DeviceKind, ToolMachine>>>({});
  useEffect(() => { setUnkeptCloudPicks({}); }, [sessionId, chatPinKey]);
  const chosenRemote = useMemo(() => {
    const out = currentRemoteDeviceMachines(deviceSources.sources, machines, activeRemoteUses, pickedHere);
    for (const [kind, pick] of Object.entries(unkeptCloudPicks) as Array<[DeviceKind, ToolMachine]>) out[kind] = pick;
    if (!viewOnly) return out;
    for (const [kind, pick] of Object.entries(viewPicks) as Array<[DeviceKind, ToolMachine]>) {
      if (pick.isChat) delete out[kind];
      else if (deviceKindRunsOnPlatform(kind, pick.platform)) out[kind] = pick;
    }
    return out;
  }, [activeRemoteUses, deviceSources.sources, machines, pickedHere, unkeptCloudPicks, viewOnly, viewPicks]);

  // One switch per kind at a time, per chat and machine: a click while one is
  // out is ignored, so a slow or dropped link answers once, not once per
  // click. Keyed by chat, so a switch still out on the chat left behind does
  // not hold this one. A ref for the guard (two clicks land before a render),
  // state for the chip that shows it.
  const pendingRef = useRef(new Set<string>());
  const [pendingSlots, setPendingSlots] = useState<Readonly<Record<string, string>>>({});
  const pendingMachineKeys = useMemo(() => {
    const out: Partial<Record<DeviceKind, string>> = {};
    if (!sessionId) return out;
    const prefix = pendingSlotOf(chatPinKey, sessionId, "");
    for (const [slot, machineKey] of Object.entries(pendingSlots)) {
      if (slot.startsWith(prefix)) out[slot.slice(prefix.length) as DeviceKind] = machineKey;
    }
    return out;
  }, [chatPinKey, pendingSlots, sessionId]);

  // The open tool's machine switch: `ade devices use <kind>@<machine>`, on the
  // chat's machine (its pin), the same setting the agent's commands read and
  // the tile shows. A view-only pick changes this panel alone.
  const chooseDeviceMachine = useCallback((kind: DeviceKind, machine: ToolMachine) => {
    if (!sessionId) return;
    if (viewOnlyRef.current) {
      setViewPicks((current) => ({ ...current, [kind]: machine }));
      return;
    }
    const slot = pendingSlotOf(chatPinRef.current?.key ?? null, sessionId, kind);
    if (pendingRef.current.has(slot)) return;
    pendingRef.current.add(slot);
    setPendingSlots((current) => ({ ...current, [slot]: machine.key }));
    const newestUse = newestDeviceUseAt(kind, activeRemoteUsesRef.current);
    setPickedHere((current) => {
      const next = { ...current };
      if (machine.isChat && Number.isFinite(newestUse)) next[kind] = newestUse;
      else delete next[kind];
      return next;
    });
    void setChatDeviceSource({
      sessionId,
      pin: chatPinRef.current,
      kind,
      machine: machine.isCloudIphone ? "cloud" : machine.isChat ? null : { key: machine.key, name: machine.name },
    }).then((kept) => {
      setUnkeptCloudPicks((current) => {
        if (!kept && machine.isCloudIphone) return { ...current, [kind]: machine };
        if (!(kind in current)) return current;
        const { [kind]: _dropped, ...rest } = current;
        return rest;
      });
      // Not kept: the device is where it was, so this turn's use counts again.
      if (!kept && machine.isChat) {
        setPickedHere((current) => {
          if (current[kind] !== newestUse) return current;
          const next = { ...current };
          delete next[kind];
          return next;
        });
      }
    }).finally(() => {
      pendingRef.current.delete(slot);
      setPendingSlots(({ [slot]: _done, ...rest }) => rest);
    });
  }, [sessionId]);

  let chooseUnavailableReason: string | null = null;
  if (!sessionId) chooseUnavailableReason = "A terminal session picks the machine on each command (--machine).";
  else if (viewOnly) chooseUnavailableReason = "This chat's machine can't keep a device choice; a pick here only changes what you see.";

  const remoteWork = session?.remoteWork;
  const [cleanedMachines, setCleanedMachines] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => { setCleanedMachines(new Set()); }, [sessionId, chatPinKey]);
  const activeMachineKeys = useMemo(() => activeRemoteUses.map((use) => use.machineKey), [activeRemoteUses]);
  const leftovers = useMemo(
    () => leftoverMachines(remoteWork, deviceSources.sources, activeMachineKeys, cleanedMachines),
    [activeMachineKeys, cleanedMachines, deviceSources.sources, remoteWork],
  );
  const resolveLeftoverPin = useRemoteWorkPinResolver(active && leftovers.length > 0);
  const [cleaningUp, setCleaningUp] = useState(false);
  const cleanUp = useCallback(() => {
    if (!sessionId || cleaningUp) return;
    setCleaningUp(true);
    void cleanUpRemoteWork({ sessionId, leftovers, resolvePin: resolveLeftoverPin })
      .then((cleaned) => {
        if (!cleaned.length) return;
        setCleanedMachines((current) => {
          const next = new Set(current);
          for (const key of cleaned) next.add(key);
          return next;
        });
      })
      .finally(() => setCleaningUp(false));
  }, [cleaningUp, leftovers, sessionId, resolveLeftoverPin]);

  return {
    sources: deviceSources.sources,
    /** Re-reads the choice after the agent's own `ade devices use`. */
    refreshDeviceSources: deviceSources.refresh,
    chosenRemote,
    /**
     * This chat's kept choices are read (or it has none to read: no chat, or
     * its machine can't keep one). Until then a kind missing from
     * `chosenRemote` is not known to be on the chat's machine.
     */
    // A switch's own kind shows at once, but the other kinds are known only once the brain's map came back.
    choicesKnown: !sessionId || deviceSources.unsupported || deviceSources.loaded,
    chooseDeviceMachine,
    /** Per kind, the machine a switch is going to now; the row shows it busy and takes no other pick. */
    pendingMachineKeys,
    /** A machine can be picked in the open tool's row (kept, or for this view only). */
    canChoose: Boolean(sessionId),
    viewOnly,
    chooseUnavailableReason,
    leftovers,
    cleaningUp,
    onCleanUp: sessionId ? cleanUp : null,
  };
}
