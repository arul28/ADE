import { useEffect, useMemo, useState } from "react";

import type { OpenProjectBinding } from "../../../shared/types";
import { useMachineLabelForBinding } from "../../state/adeCloudLaneIndex";
import { useAppStore } from "../../state/appStore";
import { useMachineEntryForBinding } from "../../state/crossMachineLanes";

/**
 * Who is on the other end of a pinned Mac Desktop call.
 *
 * The version matters for exactly one failure: a brain older than this app has
 * no `mac_desktop` domain, and the only useful sentence then names the machine
 * and the ADE running on it.
 *
 * Read through a ref-like effect keyed on the target id, never on the pin
 * object: callers hand in a fresh binding object on many renders, and this is
 * not a poller.
 */
export type MacDesktopMachineFacts = {
  machineName: string;
  machineVersion: string | null;
};

/** The connection snapshot's version for one target, or null. Pure for tests. */
export function macDesktopMachineVersion(
  snapshot: { connections?: readonly { target: { id: string }; version: string | null }[] } | null,
  targetId: string | null,
): string | null {
  if (!snapshot || !targetId) return null;
  const connection = snapshot.connections?.find((entry) => entry.target.id === targetId);
  return connection?.version?.trim() || null;
}

export function useMacDesktopMachineFacts(
  pin: OpenProjectBinding | null,
): MacDesktopMachineFacts {
  // eslint-disable-next-line no-restricted-syntax -- with no pin, the screen's machine IS the tab's.
  const bound = useAppStore((state) => state.projectBinding);
  const binding = pin ?? bound;
  const label = useMachineLabelForBinding(binding);
  const machineName = useMachineEntryForBinding(binding)?.machineName?.trim() || label;
  const [machineVersion, setMachineVersion] = useState<string | null>(null);
  const targetId = binding?.kind === "remote" ? binding.targetId : null;

  useEffect(() => {
    if (!targetId) {
      setMachineVersion(null);
      return undefined;
    }
    const api = window.ade?.remoteRuntime;
    // An older packaged shell with no snapshot bridge loses the version, not
    // the panel: the sentence degrades to "an older ADE" instead of vanishing.
    if (!api?.getConnectionSnapshot) {
      setMachineVersion(null);
      return undefined;
    }
    let cancelled = false;
    const apply = (snapshot: Parameters<typeof macDesktopMachineVersion>[0]) => {
      if (!cancelled) setMachineVersion(macDesktopMachineVersion(snapshot, targetId));
    };
    void api.getConnectionSnapshot().then(apply).catch(() => {});
    const unsubscribe = api.onConnectionSnapshotChanged?.(apply);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [targetId]);

  return useMemo(
    () => ({ machineName, machineVersion }),
    [machineName, machineVersion],
  );
}
