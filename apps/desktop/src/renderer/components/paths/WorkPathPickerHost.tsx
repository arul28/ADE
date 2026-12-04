import { lazy, Suspense } from "react";
import { openWorkPathPicker, useWorkPathPickerTarget } from "./useWorkPathRuns";

const WorkPathPickerDialog = lazy(() => import("./WorkPathPickerDialog"));

/** Draws the "Run a Path" picker opened from a row menu or a runs block. Mounted once, with the Work row menu. */
export function WorkPathPickerHost() {
  const target = useWorkPathPickerTarget();
  if (!target) return null;
  return (
    <Suspense fallback={null}>
      <WorkPathPickerDialog
        key={`${target.pin?.key ?? ""}:${target.chatSessionId}`}
        pin={target.pin}
        chatSessionId={target.chatSessionId}
        laneId={target.laneId}
        onClose={() => openWorkPathPicker(null)}
      />
    </Suspense>
  );
}
