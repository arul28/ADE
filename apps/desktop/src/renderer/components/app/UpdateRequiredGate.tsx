import React from "react";
import { useClientUpdateGate } from "../../state/clientUpdateGateStore";
import { isWebClientMode } from "../../lib/webClientMode";
import { ViewportOverlayHost } from "../ui/ViewportOverlayHost";

const UpdateRequiredScreen = React.lazy(() =>
  import("./UpdateRequiredScreen").then((module) => ({ default: module.UpdateRequiredScreen })),
);

/**
 * "Update DAEX to keep working": the full window, with no way past it, while
 * this build is below the owner's minimum (`desktopUpdateRequirement`, read by
 * main). Signed in or not; above the launch gate, under dialogs and toasts.
 *
 * The screen itself is lazy-loaded so ordinary launches do not pull the update
 * backdrop, gate CSS, or updater UI into `app-boot`.
 */
export function UpdateRequiredGate() {
  const gate = useClientUpdateGate();
  if (isWebClientMode() || !gate.self.required) return null;
  return (
    <React.Suspense
      fallback={(
        <ViewportOverlayHost layer="updateRequired" testId="update-required-gate">
          <div
            ref={(el) => el?.focus()}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-busy="true"
            aria-label="Update required"
            onKeyDown={(event) => {
              if (event.key === "Tab") event.preventDefault();
            }}
            style={{
              position: "absolute",
              inset: 0,
              pointerEvents: "auto",
              outline: "none",
              backgroundColor: "var(--bg-canvas, #0d0e11)",
            }}
          />
        </ViewportOverlayHost>
      )}
    >
      <UpdateRequiredScreen gate={gate} requirement={gate.self} />
    </React.Suspense>
  );
}
