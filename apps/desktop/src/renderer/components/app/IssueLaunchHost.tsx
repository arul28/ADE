import React, { useEffect, useState } from "react";
import {
  clearPendingIssueLaunchRequest,
  subscribeIssueLaunchRequests,
  takePendingIssueLaunchRequest,
  type IssueLaunchRequest,
} from "../../lib/issueLaunchRequests";

type PendingIssueLaunchRequest = IssueLaunchRequest & { nonce: string };
type IssueLaunchHostContentComponent = typeof import("./IssueLaunchHostContent").IssueLaunchHostContent;

let cachedContent: IssueLaunchHostContentComponent | null = null;
let contentPromise: Promise<IssueLaunchHostContentComponent> | null = null;

function loadIssueLaunchHostContent(): Promise<IssueLaunchHostContentComponent> {
  if (cachedContent) return Promise.resolve(cachedContent);
  if (!contentPromise) {
    contentPromise = import("./IssueLaunchHostContent").then((module) => {
      cachedContent = module.IssueLaunchHostContent;
      return cachedContent;
    });
  }
  return contentPromise;
}

/** Warm the issue batch-launch modal chunk once an issue browser opens so Launch clicks are synchronous. */
export function preloadIssueLaunchHost(): void {
  void loadIssueLaunchHostContent().catch(() => undefined);
}

/**
 * Lazy shell for the issue batch-launch flow.
 *
 * Keeps `BatchLaunchModal`, `ModelPicker`, `AdeCloudComposerParts`, and
 * `linearBatchLaunch` (~350 KB+) out of the initial App bundle until the user
 * opens an issue browser or starts a launch from Linear, GitHub, or Jira.
 */
export function IssueLaunchHost() {
  const [activated, setActivated] = useState(false);
  const [initialRequest, setInitialRequest] = useState<PendingIssueLaunchRequest | null>(null);
  const [Content, setContent] = useState<IssueLaunchHostContentComponent | null>(() => cachedContent);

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

  useEffect(() => {
    if (!activated || Content) return undefined;
    let cancelled = false;
    void loadIssueLaunchHostContent().then((Loaded) => {
      if (!cancelled) setContent(() => Loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [activated, Content]);

  if (!activated) return null;
  const Resolved = Content ?? cachedContent;
  if (!Resolved) return null;
  return <Resolved initialRequest={initialRequest} />;
}
