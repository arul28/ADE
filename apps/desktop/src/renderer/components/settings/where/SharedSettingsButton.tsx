/**
 * Which computers share this computer's copy of some settings: its look, its
 * shortcuts. Ticking one copies this computer's values there, and from then on
 * a change on either reaches both (`accountSettingsSync.ts`).
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey } from "../../../../shared/accountSettingsScope";
import { BRAND } from "../../../../shared/brand";
import { changeSharing, computersSharingWith, sharedSettingGroup, sharedSettingRowKey, type SharedSettingGroup } from "../../../../shared/settingSharing";
import { fetchAccountStatus, subscribeAccountStatus } from "../../../lib/account";
import { ACCOUNT_SYNCED_SETTINGS, SCREEN_SETTINGS } from "../../../lib/accountSettingsSync";
import { plainErrorText } from "../../../lib/plainError";
import { isWebClientMode } from "../../../lib/webClientMode";
import { rootAppStoreApi } from "../../../state/appStore";
import { showToast } from "../../app/toast/toastStore";
import { useWhereComputers, WhereButton, type WhereComputer } from "./WhereButton";

type Sharing = { userId: string; row: unknown };

/** Who shares the group, for the account signed in now. Null until known. */
function useSharing(group: SharedSettingGroup): [Sharing | null, (next: Sharing) => void] {
  const [sharing, setSharing] = useState<Sharing | null>(null);
  useEffect(() => {
    let latest = 0;
    let disposed = false;
    const read = async () => {
      const pass = ++latest;
      const status = await fetchAccountStatus();
      const userId = status.signedIn ? status.userId?.trim() || null : null;
      const row = userId ? await window.ade.accountSettings?.get({ scope: ACCOUNT_SCOPE_ALL, key: sharedSettingRowKey(group) }) : null;
      if (disposed || pass !== latest) return;
      setSharing(userId && row?.ok ? { userId, row: row.value } : null);
    };
    const refresh = () => void read().catch(() => { if (!disposed) setSharing(null); });
    refresh();
    const stopAccount = subscribeAccountStatus(refresh);
    const stopRows = window.ade?.accountSettings?.onChanged?.(refresh);
    return () => {
      disposed = true;
      stopAccount();
      stopRows?.();
    };
  }, [group]);
  return [sharing, setSharing];
}

/** Macs share with Macs, and Windows with Linux: their keys differ. */
const sameKind = (a: WhereComputer, b: WhereComputer): boolean =>
  a.platform !== "unknown" && b.platform !== "unknown" && (a.platform === "mac") === (b.platform === "mac");

type SharedSettingsButtonProps = {
  group: SharedSettingGroup;
  /** What is shared, as its heading says it. */
  setting: string;
  /** `same`: only computers with this one's kind of keyboard. `mac`: only Macs. */
  only?: "same" | "mac";
  /** What the button sits in. Left out with it when there is nothing to choose. */
  children?: (button: ReactNode) => ReactNode;
};

function SharedSettingsMenu({ group, setting, only, children }: SharedSettingsButtonProps) {
  const { computers: all, thisComputerId } = useWhereComputers();
  const [sharing, setSharing] = useSharing(group);
  const [busy, setBusy] = useState(false);

  const here = all.find((computer) => computer.id === thisComputerId);
  const computers = useMemo(() => {
    if (!here || (only === "mac" && here.platform !== "mac")) return [];
    return all.filter((computer) => !computer.cloud && (computer.id === here.id || !only || sameKind(computer, here)));
  }, [all, here, only]);
  const shared = computersSharingWith(sharing?.row, here?.id ?? null);
  const on = computers.filter(({ id }) => id === here?.id || shared.includes(id)).map(({ id }) => id);
  // Ticking one of these moves it here; the ones it leaves keep their own.
  const notes = Object.fromEntries(computers.flatMap(({ id }) => {
    const names = computersSharingWith(sharing?.row, id).flatMap((other) => all.find((computer) => computer.id === other)?.name ?? []);
    return names.length && !on.includes(id) ? [[id, `Shares with ${names.join(", ")}`]] : [];
  }));

  const toggle = useCallback(async (id: string, ticked: boolean) => {
    if (!here || !sharing) return;
    const save = async (key: string, value: unknown) => {
      const result = await window.ade.accountSettings?.set({ scope: ACCOUNT_SCOPE_ALL, key, value, expectedAccountUserId: sharing.userId });
      if (!result?.ok) throw new Error(result?.message);
    };
    setBusy(true);
    try {
      if (ticked) {
        const state = rootAppStoreApi.getState();
        for (const entry of [...ACCOUNT_SYNCED_SETTINGS, ...SCREEN_SETTINGS]) {
          if (sharedSettingGroup(entry.key) !== group) continue;
          const key = accountDeviceSettingKey(id, entry.key);
          const value = entry.read(state);
          if (key && entry.canShare?.(value) !== false) await save(key, value);
        }
      }
      // Read again: another computer may have changed its own set meanwhile.
      const key = sharedSettingRowKey(group);
      const latest = await window.ade.accountSettings?.get({ scope: ACCOUNT_SCOPE_ALL, key });
      if (!latest?.ok) throw new Error(latest?.message);
      const row = changeSharing(latest.value, here.id, id, ticked);
      await save(key, row);
      setSharing({ userId: sharing.userId, row });
    } catch (error) {
      showToast({
        tone: "error",
        title: `Could not change where ${setting.toLowerCase()} applies`,
        message: plainErrorText(error, `${BRAND.NAME} couldn't reach your account. Try again.`),
      });
    } finally {
      setBusy(false);
    }
  }, [group, here, setSharing, setting, sharing]);

  if (!here || !sharing || computers.length < 2) return null;
  const button = (
    <WhereButton
      setting={setting}
      computers={computers}
      on={on}
      locked={[here.id]}
      notes={notes}
      disabled={busy}
      onToggle={(id, ticked) => void toggle(id, ticked)}
    />
  );
  return <>{children ? children(button) : button}</>;
}

export function SharedSettingsButton(props: SharedSettingsButtonProps) {
  // A browser has no computer of its own to share from.
  return isWebClientMode() ? null : <SharedSettingsMenu {...props} />;
}
