import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { OpenProjectBinding } from "../../../../shared/types";
import {
  displayUrlForTunnel,
  EPHEMERAL_LOOPBACK_PORT_MIN,
  parseLoopbackUrl,
  type RemoteLoopbackTunnel,
} from "../../../../shared/remoteLoopbackUrl";
import { reconcileTabTunnels, setTabTunnel, type TabTunnelMap } from "../browserRemoteTunnels";
import { registerAccountOwnedCache } from "../../../state/accountOwnedCaches";
import { isWebClientMode } from "../../../lib/webClientMode";

/*
  Each tab's tunnel, kept across restarts.

  Tabs keep their id across a restart, and main restores each one at the
  address it last loaded, which for a tunneled tab is the forward
  (\`127.0.0.1:<ephemeral>\`). Forwards die with the app, so after a restart
  that address showed as is, Reload failed on it, and Enter asked the other
  machine for the forward's port. Saved here, the tab is described as the
  other machine's again, and Reload goes through a new forward
  (\`ChatBuiltInBrowserPanel\`'s \`handleReload\`).

  Another machine's data, so it belongs to the account: a sign-out or a change
  of account drops it (\`registerAccountOwnedCache\`). Never saved on the
  hosted web client. Bounded, newest kept.
*/
const SAVED_TUNNELS_KEY = "ade.browser.tabTunnels.v1";
const SAVED_TUNNELS_MAX = 64;

type SavedTunnel = RemoteLoopbackTunnel & { savedAt: number };

/** Read once per renderer, then kept in step with every write. */
let savedTunnelsCache: Record<string, SavedTunnel> | null = null;

function readSavedTunnels(): Record<string, SavedTunnel> {
  if (isWebClientMode()) return {};
  if (savedTunnelsCache) return { ...savedTunnelsCache };
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SAVED_TUNNELS_KEY) ?? "{}") as unknown;
    savedTunnelsCache = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, SavedTunnel> : {};
  } catch {
    savedTunnelsCache = {};
  }
  return { ...savedTunnelsCache };
}

function writeSavedTunnels(saved: Record<string, SavedTunnel>): void {
  if (isWebClientMode()) return;
  const newest = Object.entries(saved)
    .sort(([, a], [, b]) => (b.savedAt ?? 0) - (a.savedAt ?? 0))
    .slice(0, SAVED_TUNNELS_MAX);
  savedTunnelsCache = Object.fromEntries(newest);
  try {
    if (newest.length === 0) window.localStorage.removeItem(SAVED_TUNNELS_KEY);
    else window.localStorage.setItem(SAVED_TUNNELS_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    // A renderer without storage keeps tunnels for this run only.
  }
}

/**
 * The address to show for a tab anywhere outside its panel (the Work pane's
 * status line): the other machine's address when the tab is on one of its
 * forwards, else the tab's own. A saved tunnel only applies while the tab is
 * still on that forward's address (`displayUrlForTunnel` checks the origin).
 */
export function browserTabDisplayUrl(tabId: string | null | undefined, url: string | null | undefined): string | null {
  const text = (url ?? "").trim();
  if (!text) return null;
  if (!tabId || isWebClientMode()) return text;
  const tunnel = (savedTunnelsCache ?? readSavedTunnels())[tabId];
  return (tunnel && displayUrlForTunnel(text, tunnel)) || text;
}

/** Mirror one commit of the in-memory map: tabs that gained, changed or lost a tunnel. */
function saveTunnelChanges(previous: TabTunnelMap, next: TabTunnelMap): void {
  const saved = readSavedTunnels();
  let changed = false;
  for (const tabId of Object.keys(previous)) {
    if (!(tabId in next) && tabId in saved) {
      delete saved[tabId];
      changed = true;
    }
  }
  for (const [tabId, entry] of Object.entries(next)) {
    if (previous[tabId] === entry) continue;
    saved[tabId] = { ...entry.tunnel, savedAt: Date.now() };
    changed = true;
  }
  if (changed) writeSavedTunnels(saved);
}

registerAccountOwnedCache("browserTabTunnels", () => {
  savedTunnelsCache = {};
  try {
    window.localStorage.removeItem(SAVED_TUNNELS_KEY);
  } catch {
    // Nothing saved where there is no storage.
  }
});

type TabUrl = { id: string; url?: string | null };

export type BrowserTabTunnels = {
  /** Which tabs are looking at the pinned machine, and through which forward. */
  tabTunnels: TabTunnelMap;
  /** The same map, current between renders (IPC callbacks read it). */
  tabTunnelsRef: MutableRefObject<TabTunnelMap>;
  /** Record (or clear, with null) the tunnel a tab is now showing. */
  rememberTabTunnel: (tabId: string | null, tunnel: RemoteLoopbackTunnel | null) => void;
  /** Drop tabs that closed or left the forwarded origin for a real site. */
  reconcileTabTunnelsWith: (tabs: readonly TabUrl[]) => void;
};

/**
 * Per-tab memory of "this tab is really looking at another machine".
 *
 * The map lives in the panel, so a panel that mounts while a tab is already
 * on a forward (another tool and back, a reconnect, the Browser tab and the
 * Work pane) starts empty and would show the raw `127.0.0.1:<ephemeral>`
 * forward. Each such tab is described once from the preload's record of its
 * own forwards (`describeOwnForward`, which makes no forward and loads
 * nothing); `onRecovered` lets the panel refresh the address bar.
 *
 * The map is written ref first: `applyStatus` runs from an IPC callback that
 * can land before React re-renders, and it reads this map to build the
 * omnibox string.
 */
export function useBrowserTabTunnels(
  remotePin: Extract<OpenProjectBinding, { kind: "remote" }> | null,
  tabs: readonly TabUrl[] | undefined,
  onRecovered: (tabId: string) => void,
): BrowserTabTunnels {
  const [tabTunnels, setTabTunnels] = useState<TabTunnelMap>({});
  const tabTunnelsRef = useRef<TabTunnelMap>(tabTunnels);
  const commit = useCallback((next: TabTunnelMap) => {
    const previous = tabTunnelsRef.current;
    if (next === previous) return;
    tabTunnelsRef.current = next;
    setTabTunnels(next);
    saveTunnelChanges(previous, next);
  }, []);
  const rememberTabTunnel = useCallback((tabId: string | null, tunnel: RemoteLoopbackTunnel | null) => {
    commit(setTabTunnel(tabTunnelsRef.current, tabId, tunnel));
  }, [commit]);
  const reconcileTabTunnelsWith = useCallback((nextTabs: readonly TabUrl[]) => {
    if (Object.keys(tabTunnelsRef.current).length === 0) return;
    commit(reconcileTabTunnels(tabTunnelsRef.current, nextTabs));
  }, [commit]);

  const onRecoveredRef = useRef(onRecovered);
  onRecoveredRef.current = onRecovered;
  const remotePinRef = useRef(remotePin);
  remotePinRef.current = remotePin;
  const remotePinKey = remotePin?.key ?? null;
  const checkedRef = useRef(new Set<string>());
  useEffect(() => {
    const pin = remotePinRef.current;
    const describe = window.ade?.builtInBrowser?.describeOwnForward;
    if (!pin || !remotePinKey || typeof describe !== "function" || !tabs) return;
    // A tab is asked about once per stay on a forward address. One that left
    // (another site, then Back) is asked again: its mapping was dropped when
    // it left, so the old answer no longer stands.
    const current = new Set<string>();
    for (const tab of tabs) {
      const parsed = parseLoopbackUrl(tab.url ?? "");
      if (parsed) current.add(`${remotePinKey}|${tab.id}|${parsed.url.host}`);
    }
    for (const key of checkedRef.current) {
      if (!current.has(key)) checkedRef.current.delete(key);
    }
    const saved = readSavedTunnels();
    for (const tab of tabs) {
      const url = tab.url ?? "";
      if (tabTunnelsRef.current[tab.id]) continue;
      const parsed = parseLoopbackUrl(url);
      if (!parsed || parsed.port < EPHEMERAL_LOOPBACK_PORT_MIN) continue;
      // Saved before a restart: the tab still sits on that forward's address.
      const savedTunnel = saved[tab.id];
      if (
        savedTunnel
        && savedTunnel.machineKey === pin.targetId
        && `${parsed.url.protocol}//${parsed.url.host}` === savedTunnel.localOrigin
      ) {
        const { savedAt: _savedAt, ...tunnel } = savedTunnel;
        rememberTabTunnel(tab.id, tunnel);
        onRecoveredRef.current(tab.id);
        continue;
      }
      const checkKey = `${remotePinKey}|${tab.id}|${parsed.url.host}`;
      if (checkedRef.current.has(checkKey)) continue;
      checkedRef.current.add(checkKey);
      void describe({ url }, pin)
        .then((tunnel) => {
          if (!tunnel || tabTunnelsRef.current[tab.id] || remotePinRef.current?.key !== remotePinKey) return;
          rememberTabTunnel(tab.id, tunnel);
          onRecoveredRef.current(tab.id);
        })
        .catch(() => {
          // Preload-only and synchronous underneath; an address it cannot
          // describe keeps showing as it is.
        });
    }
  }, [rememberTabTunnel, remotePinKey, tabs]);

  return { tabTunnels, tabTunnelsRef, rememberTabTunnel, reconcileTabTunnelsWith };
}
