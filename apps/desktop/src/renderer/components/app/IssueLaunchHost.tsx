import React, { useEffect, useState } from "react";
import {
  clearPendingIssueLaunchRequest,
  notifyIssueLaunchRequestClosed,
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

  const Resolved = Content ?? cachedContent;
  const contentReady = activated && Resolved !== null;

  useEffect(() => {
    // Keep listening until the lazy content chunk actually mounts and installs
    // its own subscription, so a second request arriving mid-load is never
    // dropped and the superseded request is closed cleanly.
    if (contentReady) return undefined;
    const accept = (next: PendingIssueLaunchRequest) => {
      setInitialRequest((prev) => {
        if (prev && prev.nonce !== next.nonce) {
          notifyIssueLaunchRequestClosed(prev.nonce);
        }
        return next;
      });
      setActivated(true);
    };
    const pending = takePendingIssueLaunchRequest();
    if (pending) {
      accept(pending);
    }
    return subscribeIssueLaunchRequests((next) => {
      clearPendingIssueLaunchRequest();
      accept(next);
    });
  }, [contentReady]);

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

  if (!activated || !Resolved) return null;
  return <Resolved initialRequest={initialRequest} />;
}
