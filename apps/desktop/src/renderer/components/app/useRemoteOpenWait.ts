import { useEffect, useState } from "react";
import { useAppStore } from "../../state/appStore";
import { useRemoteConnectionSnapshot } from "../../state/projectMachines";

/**
 * How long a first remote open waits before its cover says what it waits
 * for. A healthy open lands well under this, so the line and its Cancel
 * appear only for an open that is stuck, and early enough that the person
 * is not left watching a spinner they cannot leave.
 */
export const STILL_CONNECTING_AFTER_MS = 3_000;

/**
 * A first open of a tab on another machine that is taking long (the machine
 * may be stalled): "Still connecting to <machine>…" once it has waited
 * `STILL_CONNECTING_AFTER_MS`, else null. The cover shows it with Cancel
 * (`cancelRemoteOpen`). One timer while such an open is on its way, none
 * otherwise; the connection snapshot is read only for a machine with no name
 * on its tab.
 */
export function useRemoteOpenStillConnecting(): string | null {
  const remoteOpen = useAppStore((s) => s.projectTransition?.remoteOpen ?? null);
  const startedAtMs = useAppStore((s) => (s.projectTransition?.remoteOpen ? s.projectTransition.startedAtMs : null));
  const [stalledFor, setStalledFor] = useState<number | null>(null);
  useEffect(() => {
    if (startedAtMs == null) return undefined;
    const wait = STILL_CONNECTING_AFTER_MS - (Date.now() - startedAtMs);
    if (wait <= 0) {
      setStalledFor(startedAtMs);
      return undefined;
    }
    const timer = setTimeout(() => setStalledFor(startedAtMs), wait);
    return () => clearTimeout(timer);
  }, [startedAtMs]);
  const stalled = startedAtMs != null && stalledFor === startedAtMs;
  const { snapshot } = useRemoteConnectionSnapshot(stalled && !remoteOpen?.machineName);
  if (!stalled || !remoteOpen) return null;
  const target = snapshot?.connections.find((entry) => entry.target.id === remoteOpen.targetId)?.target;
  const name = remoteOpen.machineName || target?.name?.trim() || target?.hostname?.trim() || "its machine";
  return `Still connecting to ${name}…`;
}

/**
 * Escape gives up a first remote open still on its way (`cancelRemoteOpen`),
 * on whatever page the window shows. Listens only while such an open is on
 * its way; a key another handler took (a dialog's Escape) is left alone.
 */
export function useEscapeCancelsRemoteOpen(): void {
  const pending = useAppStore((s) => s.projectTransition?.remoteOpen != null);
  useEffect(() => {
    if (!pending) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      useAppStore.getState().cancelRemoteOpen();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pending]);
}
