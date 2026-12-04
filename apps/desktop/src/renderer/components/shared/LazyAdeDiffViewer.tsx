import React, { forwardRef, lazy, Suspense } from "react";
import type { AdeDiffViewerHandle } from "./AdeDiffViewer";

const AdeDiffViewerInner = lazy(() =>
  import("./AdeDiffViewer").then((m) => ({ default: m.AdeDiffViewer })),
);

type AdeDiffViewerProps = React.ComponentPropsWithoutRef<typeof import("./AdeDiffViewer").AdeDiffViewer>;

/**
 * Lazy wrapper around `AdeDiffViewer` (251 KB + 189 KB syntax highlighter).
 * Keeps diff rendering out of Lanes and PRs until a file diff is actually opened.
 */
export const LazyAdeDiffViewer = forwardRef<AdeDiffViewerHandle, AdeDiffViewerProps>(
  function LazyAdeDiffViewer(props, ref) {
    return (
      <Suspense fallback={null}>
        <AdeDiffViewerInner {...props} ref={ref} />
      </Suspense>
    );
  },
);
