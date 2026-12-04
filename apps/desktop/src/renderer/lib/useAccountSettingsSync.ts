/**
 * Mounts the account-settings sync into the running app.
 *
 * Split from `accountSettingsSync.ts` on purpose: the sync engine itself
 * depends on nothing but the scope helpers, so its tests drive the whole
 * hydrate/write-through path against a hand-built store. This file is the only
 * place that knows about React, the root app store, and the account status bus.
 */

import { useEffect } from "react";

import { rootAppStoreApi } from "../state/appStore";
import { fetchAccountStatus, subscribeAccountStatus } from "./account";
import { subscribeAppZoom } from "./appZoom";
import { registerAccountSettingsSync } from "./accountSettingsFlush";
import { compactStoredHarnessPresetLogos } from "./harnessLogoCompaction";
import { isWebClientMode } from "./webClientMode";
import {
  ACCOUNT_SYNCED_SETTINGS,
  SCREEN_SETTINGS,
  startAccountSettingsSync,
  type AccountSyncedState,
  type AccountSyncedStore,
} from "./accountSettingsSync";
import { onCaptureGestureEnabledChanged } from "../components/capture/captureGestureLocalSettings";
import { subscribeIssueTopBarPreferences } from "../components/issues/issueTopBarPreferences";
import { subscribeAppearanceSchedule } from "../theme/appearanceSchedule";

/** The root store, plus the screen settings that are kept beside it. */
const screenStore: AccountSyncedStore<AccountSyncedState> = {
  getState: rootAppStoreApi.getState,
  subscribe: (listener) => {
    const stops = [
      rootAppStoreApi.subscribe(listener),
      subscribeAppearanceSchedule(listener),
      subscribeIssueTopBarPreferences(listener),
      onCaptureGestureEnabledChanged(listener),
      subscribeAppZoom(listener),
    ];
    return () => stops.forEach((stop) => stop());
  },
};

// ---------------------------------------------------------------------------
// App wiring
// ---------------------------------------------------------------------------

/**
 * Mounts the sync for the running app, bound to the ROOT store.
 *
 * The root store is where the persisted preferences live — a project-scoped
 * store is a per-window view over the same values — so hydrating anywhere else
 * would apply the account's theme to one window and leave the next stale.
 *
 * Mounted once, from `App` (and in the quick prompt pop-up). Every dependency degrades quietly: no preload
 * bridge (the hosted web client), no account, or no brain each mean this
 * machine keeps its local copy and syncs the next time it can.
 *
 * `getProjectRemote` returns null because no account-repo preference lives in
 * the app store yet. The registry supports them; the resolver gains a real
 * remote on the day one appears.
 *
 * `active` false stops it: the quick prompt pop-up runs it only while it is
 * on screen, and reads the saved preferences again before each start. It
 * passes `readsBrainCopy`, so a show reads the brain's copy of the account's
 * values instead of forcing a relay pull; the project window merges.
 */
export function useAccountSettingsSync(active = true, options: { readsBrainCopy?: boolean } = {}): void {
  const readsBrainCopy = options.readsBrainCopy === true;
  useEffect(() => {
    if (!active) return undefined;
    let disposed = false;
    let signedIn = false;
    let accountUserId: string | null = null;
    let notifySignedIn: (() => void) | null = null;
    // The status bus and the first read both land here. Only a CHANGE is
    // worth a pull: the bus republishes the same status on every cached read.
    // The first read may answer from the cache without publishing (a restart
    // within its lifetime: the pop-up shown again), so its answer counts too.
    let heardFromBus = false;
    const applyStatus = (status: { signedIn: boolean; userId?: string | null }) => {
      if (disposed) return;
      const nextUserId = status.signedIn ? status.userId?.trim() || null : null;
      if (status.signedIn === signedIn && nextUserId === accountUserId) return;
      signedIn = status.signedIn;
      accountUserId = nextUserId;
      notifySignedIn?.();
    };
    // Per-device settings (Apple devices) file under this computer's sync
    // device id. It arrives asynchronously; when it does, re-run the pull so
    // those rows hydrate without waiting for the next tick.
    let localDeviceId: string | null = null;
    let notifyDeviceId: (() => void) | null = null;
    const sync = window.ade?.sync;
    void (sync?.getLocalStatus ? sync.getLocalStatus() : sync?.getStatus?.())
      ?.then((status) => {
        if (disposed) return;
        localDeviceId = status?.localDevice?.deviceId?.trim() || null;
        if (localDeviceId) notifyDeviceId?.();
      })
      .catch(() => undefined);
    const stop = startAccountSettingsSync({
      store: isWebClientMode() ? rootAppStoreApi : screenStore,
      readsBrainCopy,
      settings: isWebClientMode() ? ACCOUNT_SYNCED_SETTINGS : [...ACCOUNT_SYNCED_SETTINGS, ...SCREEN_SETTINGS],
      getApi: () => window.ade?.accountSettings ?? null,
      isSignedIn: () => signedIn,
      getAccountUserId: () => accountUserId,
      subscribeSignedIn: (listener) => {
        notifySignedIn = listener;
        const unsubscribe = subscribeAccountStatus((status) => {
          heardFromBus = true;
          applyStatus(status);
        });
        return () => {
          notifySignedIn = null;
          unsubscribe();
        };
      },
      getProjectRemote: () => null,
      getLocalDeviceId: () => localDeviceId,
      subscribeLocalDeviceId: (listener) => {
        notifyDeviceId = listener;
        return () => {
          notifyDeviceId = null;
        };
      },
    });
    // Seeds `signedIn` through the same handler a later sign-in arrives on. An
    // answer that lands after the status bus already spoke is older than what
    // the bus said (a sign-in or out during this read), so it is dropped.
    void fetchAccountStatus()
      .then((status) => {
        if (!heardFromBus) applyStatus(status);
      })
      .catch(() => undefined);
    // Published so a save or a launch can await the brain's own answer instead
    // of racing the 30-second tick; see `accountSettingsFlush`.
    registerAccountSettingsSync(stop);
    // A preset logo too large to sync keeps the whole preset list off the
    // account, so any that arrive (an old save, an import, a pull from an
    // older ADE) are shrunk as soon as they appear.
    let lastPresets = rootAppStoreApi.getState().harnessPresets;
    void compactStoredHarnessPresetLogos(rootAppStoreApi).catch(() => undefined);
    const stopLogoCompaction = rootAppStoreApi.subscribe(() => {
      const presets = rootAppStoreApi.getState().harnessPresets;
      if (presets === lastPresets) return;
      lastPresets = presets;
      void compactStoredHarnessPresetLogos(rootAppStoreApi).catch(() => undefined);
    });
    return () => {
      disposed = true;
      stopLogoCompaction();
      registerAccountSettingsSync(null);
      stop();
    };
  }, [active, readsBrainCopy]);
}
