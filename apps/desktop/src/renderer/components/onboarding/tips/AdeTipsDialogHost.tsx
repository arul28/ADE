import React, { useEffect, useState } from "react";
import { OPEN_ADE_TIPS_EVENT } from "./adeTipsEvents";

const AdeTipsDialog = React.lazy(() =>
  import("./AdeTipsDialog").then((module) => ({ default: module.AdeTipsDialog })),
);

/** The one ADE Tips dialog host, mounted once in the app shell. Loads the dialog chunk only when opened. */
export function AdeTipsDialogHost() {
  const [request, setRequest] = useState<{ focusTipId: string | null; seq: number } | null>(null);
  useEffect(() => {
    let seq = 0;
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<string | null>).detail;
      seq += 1;
      setRequest({ focusTipId: typeof detail === "string" ? detail : null, seq });
    };
    window.addEventListener(OPEN_ADE_TIPS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ADE_TIPS_EVENT, onOpen);
  }, []);
  if (!request) return null;
  return (
    <React.Suspense fallback={null}>
      <AdeTipsDialog
        // A second open (another tip from the widget) starts on that tip's group.
        key={request.seq}
        open
        onOpenChange={(next) => {
          if (!next) setRequest(null);
        }}
        focusTipId={request.focusTipId}
      />
    </React.Suspense>
  );
}
