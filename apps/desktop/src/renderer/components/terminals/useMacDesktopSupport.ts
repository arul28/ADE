import { useEffect, useRef, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { MacDesktopStatus } from "../../../shared/types/macDesktop";
import { CLOUD_MAC_NAME } from "../../../shared/cloudMac";
import { useAppStore } from "../../state/appStore";
import { adeCloudLaneForBinding } from "../../state/adeCloudLaneIndex";
import { effectiveRuntimeBinding } from "../../lib/chatMachineRouting";
import { BRAND } from "../../../shared/brand";

/**
 * Whether the machine behind `pin` is a DAEX Cloud Mac. No pin is the tab's
 * bound project (`bound`, read now when not given), which may itself be one.
 */
export function isCloudMacBinding(
  pin: OpenProjectBinding | null | undefined,
  bound: OpenProjectBinding | null = useAppStore.getState().projectBinding ?? null,
): boolean {
  return adeCloudLaneForBinding(effectiveRuntimeBinding(pin, bound))?.os === "mac";
}

/**
 * Why a host can't show its screen, in words for the tools pane. A driver
 * missing from the install says so plainly: the host's own message lists
 * every folder it searched, with that machine's home folder in each path,
 * which belongs in its log and health card, not on a tile. A DAEX Cloud Mac
 * gets its driver with a DAEX update, installed when that Mac next starts, so
 * it says that instead of asking a person to update it. `bound`: the tab's
 * bound project when the request was made (a null pin's machine).
 */
export function macDesktopUnsupportedText(
  status: Pick<MacDesktopStatus, "supported" | "unsupportedReason"> & { driver?: Pick<MacDesktopStatus["driver"], "state"> | null },
  pin: OpenProjectBinding | null,
  bound?: OpenProjectBinding | null,
): string | null {
  if (status.supported) return null;
  if (status.driver?.state === "missing") {
    return isCloudMacBinding(pin, bound)
      ? `The ${CLOUD_MAC_NAME} gets its screen at its next start after an update`
      : `${BRAND.NAME} on this lane's machine is missing its screen driver. Update ${BRAND.NAME} there, then restart it.`;
  }
  return status.unsupportedReason ?? null;
}

/**
 * Can the lane's runtime host host a Mac Desktop display?
 *
 * One read per machine, cached for the life of the renderer, and never a
 * poller. The answer is a property of a machine's OS and its driver install —
 * it changes when ADE is updated or a helper is installed, which is a restart
 * either way — so re-asking on an interval would spend an RPC round-trip per
 * tick to learn the same thing.
 *
 * `getStatus` is the one Mac Desktop call that answers on every platform, which
 * is exactly why the capability gate is a read rather than a rejection: a
 * Windows host has to be able to say "no display here" without throwing.
 *
 * Deliberately NOT folded into `useNativeToolSessions`: that hook opens live
 * event subscriptions for three tools, and this needs no subscription at all.
 */

/**
 * The host's answer: whether it can host a display and, when it cannot, its
 * own reason. A driver missing from the install and a Linux host are both
 * "no", and the pane must say which — "isn't a Mac" on a Mac is a lie.
 */
export type MacDesktopSupport = {
  supported: boolean;
  reason: string | null;
  /**
   * The runtime host's platform, from the same `getStatus` read. The Work tool
   * picker uses it to show Windows Desktop in place of Mac Desktop on a
   * Windows host, so it is carried here rather than fetched twice.
   */
  platform: NodeJS.Platform;
};

/**
 * The desktop-tool half of a `WorkToolContext`, from one support read: which
 * lane-screen tool this host has (`hostPlatform`), and whether it can run now.
 * The Work tools pane and the command palette both build theirs here, so they
 * agree about which desktop tool exists.
 */
export function desktopToolContext(support: MacDesktopSupport | null): {
  supportsMacDesktop: boolean | null;
  macDesktopUnsupportedReason: string | null;
  supportsWindowsDesktop: boolean | null;
  windowsDesktopUnsupportedReason: string | null;
  hostPlatform: NodeJS.Platform | null;
} {
  return {
    // A Linux host's lane screen is served by the same pane (as Linux Desktop).
    supportsMacDesktop: support ? (support.platform === "darwin" || support.platform === "linux") && support.supported : null,
    macDesktopUnsupportedReason: support?.platform === "darwin" || support?.platform === "linux"
      ? support.reason
      : "This lane's computer isn't a Mac",
    // The same read answers both seats: a Windows host that can host a screen
    // shows Windows Desktop, a Mac host shows Mac Desktop, and only one is
    // available at a time because one platform answers.
    supportsWindowsDesktop: support ? support.platform === "win32" && support.supported : null,
    windowsDesktopUnsupportedReason: support?.platform === "win32" ? support.reason : "This lane's computer isn't a Windows PC",
    // Which tools exist on this host at all; `supports*` says whether the ones
    // that exist can run right now.
    hostPlatform: support?.platform ?? null,
  };
}

const cache = new Map<string, MacDesktopSupport>();

/** A few spaced re-reads after a failed one, then the answer stays unknown. */
const SUPPORT_RETRY_DELAYS_MS = [1_500, 5_000, 15_000] as const;

/** Test-only reset for the module-level capability cache. */
export function resetMacDesktopSupportCache(): void {
  cache.clear();
}

export function useMacDesktopSupport(args: {
  runtimePin: OpenProjectBinding | null;
  /** The Work route is on screen. Nothing is read otherwise. */
  enabled: boolean;
}): MacDesktopSupport | null {
  // With no pin the call goes to the window's bound project, and one window
  // holds several project tabs on different machines: the answer is cached per
  // binding, or a Mac project's answer would name the tool on a Windows one.
  const boundKey = useAppStore((state) => state.projectBinding?.key ?? "");
  const key = args.runtimePin?.key ?? `bound:${boundKey}`;
  const [supported, setSupported] = useState<MacDesktopSupport | null>(() => cache.get(key) ?? null);
  const pinRef = useRef(args.runtimePin);
  pinRef.current = args.runtimePin;
  const bound = useAppStore((state) => state.projectBinding ?? null);
  const boundRef = useRef(bound);
  boundRef.current = bound;

  useEffect(() => {
    const cached = cache.get(key);
    if (cached !== undefined) {
      setSupported(cached);
      return;
    }
    // A key with no answer yet (a project tab on another machine): the last
    // key's answer is not this one's, so the tools wait for the read.
    setSupported(null);
    if (!args.enabled) return;
    // Optional call, not an assertion. A surface whose `window.ade` predates
    // this namespace — an older packaged shell, a partially stubbed host —
    // must lose the capability answer, not the whole Work pane.
    const api = window.ade?.macDesktop;
    if (!api) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    // The machine this key names, kept for every read and its words: a tab
    // switch during a read must not word (and cache) this answer as another's.
    const pin = pinRef.current;
    const machineBound = boundRef.current;
    const read = (attempt: number): void => {
      void api
        .getStatus({}, pin)
        .then((status) => {
          const answer: MacDesktopSupport = {
            supported: status.supported,
            reason: macDesktopUnsupportedText(status, pin, machineBound),
            platform: status.platform,
          };
          cache.set(key, answer);
          if (!cancelled) setSupported(answer);
        })
        .catch(() => {
          // An unreachable host is not a "no". Leaving it unknown keeps the tool
          // visible, and the panel says what actually went wrong when it is opened.
          if (cancelled) return;
          setSupported(null);
          // The first read often lands while the tab is still switching to
          // the machine ("Project is switching"); without another try the
          // tools named the wrong platform for as long as the tab stayed open.
          const delay = SUPPORT_RETRY_DELAYS_MS[attempt];
          if (delay != null) retryTimer = setTimeout(() => read(attempt + 1), delay);
        });
    };
    read(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [args.enabled, key]);

  return supported;
}
