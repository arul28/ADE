import { useMemo, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { useAppStore } from "../../state/appStore";
import { Dialog } from "../ui/dialog";
import { showToast } from "../app/toast/toastStore";
import { PathPicker } from "./PathPicker";
import {
  startWorkPath,
  useCompletedChatWorkPathRuns,
  useCopyWorkPathRuns,
  useWorkPathDefinitions,
  useWorkPathRunChats,
  workPathCopyKey,
  workPathError,
} from "./useWorkPathRuns";

/**
 * "Run a Path" for one chat. Everything goes to the chat's machine through
 * `pin`: the Paths it can start, the runs a needed Path can bind to (v1 binds
 * only runs on that machine and project, on the same chat or lane), and the
 * start itself.
 */
export default function WorkPathPickerDialog({ pin, chatSessionId, laneId, onClose }: {
  pin: OpenProjectBinding | null;
  chatSessionId: string;
  laneId: string | null;
  onClose: () => void;
}) {
  const boundKey = useAppStore((state) => state.projectBinding?.key ?? null);
  const copyKey = workPathCopyKey(pin, boundKey);
  const { definitions, error: readError } = useWorkPathDefinitions(copyKey, pin, chatSessionId);
  useWorkPathRunChats(useMemo(() => [pin], [pin?.key])); // eslint-disable-line react-hooks/exhaustive-deps
  // Current while the picker is open: a run cancelled or finished meanwhile leaves the choices.
  const copyRuns = useCopyWorkPathRuns(copyKey);
  // Completed runs of this chat bind too; the store holds active runs only.
  const completedRuns = useCompletedChatWorkPathRuns(copyKey, pin, chatSessionId);
  const runs = useMemo(() => {
    const active = copyRuns.filter((run) => run.chatSessionId === chatSessionId || (laneId != null && run.laneId === laneId));
    const ids = new Set(active.map((run) => run.id));
    return [...active, ...completedRuns.filter((run) => !ids.has(run.id))];
  }, [copyRuns, completedRuns, chatSessionId, laneId]);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  async function start(pathId: string, bindings: Record<string, string>) {
    if (busy) return;
    setBusy(true);
    setStartError(null);
    try {
      const definition = definitions?.find((item) => item.id === pathId);
      if (!definition) throw new Error("This Path is no longer listed. Close the picker and open it again.");
      const started = await startWorkPath(copyKey, pin, chatSessionId, definition, bindings);
      // A reply from before an account change says nothing to this account.
      if (started.stale) return;
      showToast({ tone: "success", title: `Started ${started.run.pathName}` });
      onClose();
    } catch (failure) {
      setStartError(workPathError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Run a Path" hideHeader size="lg" stopClickPropagation>
      {definitions == null && !readError ? <p role="status">Reading Paths…</p> : (
        <PathPicker
          definitions={definitions ?? []}
          runs={runs}
          busy={busy}
          error={startError ?? readError}
          onStart={(pathId, bindings) => void start(pathId, bindings)}
          onClose={() => { if (!busy) onClose(); }}
        />
      )}
    </Dialog>
  );
}
