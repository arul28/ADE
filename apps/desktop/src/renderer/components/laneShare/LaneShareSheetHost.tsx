import { lazy, Suspense, useEffect } from "react";
import { installAgentShareNotices } from "./laneShareAgentNotice";
import { closeLaneShareSheet, useLaneShareStore } from "./laneShareStore";

const LaneShareSheet = lazy(() =>
  import("./LaneShareSheet").then((m) => ({ default: m.LaneShareSheet })),
);

/**
 * The one share sheet of the window, opened by `openLaneShareSheet` from any
 * lane surface. It also installs the window's notice for a share an agent made.
 */
export function LaneShareSheetHost() {
  const request = useLaneShareStore((s) => s.sheet);
  useEffect(() => installAgentShareNotices(), []);
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <LaneShareSheet
        // A new lane or machine is a new sheet, with fresh drafts.
        key={`${request.listKey ?? ""}:${request.laneId}`}
        request={request}
        onClose={closeLaneShareSheet}
      />
    </Suspense>
  );
}
