import { useMemo, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { useAppStore } from "../../state/appStore";
import { Dialog } from "../ui/dialog";
import { showToast } from "../app/toast/toastStore";
import { PathPicker } from "./PathPicker";
import {
  startWorkPath,
  useBindableWorkPathRuns,
  useWorkPathDefinitions,
  useWorkPathRunChats,
  workPathCopyKey,
  workPathError,
} from "./useWorkPathRuns";

/**
 * "Run a Path" for one chat. Everything goes to the chat's machine through
 * `pin`: the Paths it can start, the runs a needed Path can bind to (every
 * run on the chat's lane, read with `scope: "bindable"` and read again on each
 * change while the picker is open), and the start itself, which carries the
 * digest the person reviewed.
 */
export default function WorkPathPickerDialog({ pin, chatSessionId, onClose }: {
  pin: OpenProjectBinding | null;
  chatSessionId: string;
  /** The chat's lane. The bindable-runs read finds it from the chat on its machine. */
  laneId: string | null;
  onClose: () => void;
}) {
  const boundKey = useAppStore((state) => state.projectBinding?.key ?? null);
  const copyKey = workPathCopyKey(pin, boundKey);
  const { definitions, error: readError, reload } = useWorkPathDefinitions(copyKey, pin, chatSessionId);
  // Keeps the copy's events (and resyncs) flowing while the picker is open.
  useWorkPathRunChats(useMemo(() => [pin], [pin?.key])); // eslint-disable-line react-hooks/exhaustive-deps
  const runs = useBindableWorkPathRuns(copyKey, pin, chatSessionId);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  async function start(pathId: string, bindings: Record<string, string>, digest: string) {
    if (busy) return;
    setBusy(true);
    setStartError(null);
    try {
      const definition = definitions?.find((item) => item.id === pathId);
      if (!definition) throw new Error("This Path is no longer listed. Close the picker and open it again.");
      // The digest the picker showed, so a Path edited meanwhile is refused.
      const started = await startWorkPath(copyKey, pin, chatSessionId, { id: pathId, digest, source: definition.source }, bindings);
      // A reply from before an account change says nothing to this account.
      if (started.stale) return;
      showToast({ tone: "success", title: `Started ${started.run.pathName}` });
      onClose();
    } catch (failure) {
      const message = workPathError(failure);
      setStartError(message);
      // The Path changed since it was opened: show its new version to review.
      if (/changed since you opened it/i.test(message)) reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Run a Path" hideHeader
          material="none"
          bodyPadding={false} size="lg" stopClickPropagation>
      {definitions == null && !readError ? <p role="status">Reading Paths…</p> : (
        <PathPicker
          definitions={definitions ?? []}
          runs={runs}
          busy={busy}
          error={startError ?? readError}
          onStart={(pathId, bindings, digest) => void start(pathId, bindings, digest)}
          onClose={() => { if (!busy) onClose(); }}
        />
      )}
    </Dialog>
  );
}
