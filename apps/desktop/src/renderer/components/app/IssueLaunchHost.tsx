import React, { lazy, Suspense, useEffect, useState } from "react";
import {
  clearPendingIssueLaunchRequest,
  subscribeIssueLaunchRequests,
  takePendingIssueLaunchRequest,
  type IssueLaunchRequest,
} from "../../lib/issueLaunchRequests";

type PendingIssueLaunchRequest = IssueLaunchRequest & { nonce: string };

const IssueLaunchHostContent = lazy(() =>
  import("./IssueLaunchHostContent").then((module) => ({ default: module.IssueLaunchHostContent })),
);

/**
 * Lazy shell for the issue batch-launch flow.
 *
 * Keeps `BatchLaunchModal`, `ModelPicker`, `AdeCloudComposerParts`, and
 * `linearBatchLaunch` (~350 KB+) out of the initial App bundle until the user
 * actually starts a launch from Linear, GitHub, or Jira.
 */
export function IssueLaunchHost() {
  const [activated, setActivated] = useState(false);
  const [initialRequest, setInitialRequest] = useState<PendingIssueLaunchRequest | null>(null);

  useEffect(() => {
    if (activated) return undefined;
    const pending = takePendingIssueLaunchRequest();
    if (pending) {
      setInitialRequest(pending);
      setActivated(true);
      return undefined;
    }
    return subscribeIssueLaunchRequests((next) => {
      clearPendingIssueLaunchRequest();
      setInitialRequest(next);
      setActivated(true);
    });
  }, [activated]);

  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <IssueLaunchHostContent initialRequest={initialRequest} />
    </Suspense>
  );
}
