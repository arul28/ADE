/**
 * Reads of the machine-local provider account registry.
 *
 * Three surfaces need three different slices of the same registry — the
 * Accounts panel wants one provider's instances and settings, the provider list
 * wants a count per provider, and the model picker wants only "is smart balance
 * on" — so each gets its own narrow hook instead of one fat one every caller
 * over-fetches from. All of them tolerate a missing bridge: the browser preview
 * and the older hosts have no `providerInstances` at all, and a settings page
 * that throws there is worse than a page with one panel missing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  countProviderLogins,
  DEFAULT_PROVIDER_INSTANCE_SETTINGS,
  PROVIDER_INSTANCE_PROVIDERS,
  type ProviderInstance,
  type ProviderInstanceProvider,
  type ProviderInstanceSettings,
} from "../../../../../shared/types/providerInstances";
import { providerActionMessage } from "../providerErrorMessage";
import type { OpenProjectBinding } from "../../../../../shared/types";
import { useSettingsReadPin } from "../../ProjectCopyScope";

type ProviderInstancesBridge = NonNullable<Window["ade"]["providerInstances"]>;

/**
 * The provider-accounts bridge, bound to one machine.
 *
 * Every method takes the pin as its trailing argument, so binding it here means
 * no call site can forget it: a Settings page for another machine reads and
 * writes that machine's accounts, never the tab's. A null pin is the tab's own
 * binding, and returns the bridge unchanged.
 */
export function pinnedProviderInstances(pin: OpenProjectBinding | null): ProviderInstancesBridge | null {
  const api = typeof window === "undefined" ? null : (window.ade?.providerInstances ?? null);
  if (!api || !pin) return api;
  return {
    list: (args) => api.list(args, pin),
    create: (args) => api.create(args, pin),
    remove: (args) => api.remove(args, pin),
    setDefault: (args) => api.setDefault(args, pin),
    setAccent: (args) => api.setAccent(args, pin),
    dismissReplaced: (args) => api.dismissReplaced(args, pin),
    signOut: (args) => api.signOut(args, pin),
    loginStart: (args) => api.loginStart(args, pin),
    loginStatus: (args) => api.loginStatus(args, pin),
    loginSubmitCode: (args) => api.loginSubmitCode(args, pin),
    loginCancel: (args) => api.loginCancel(args, pin),
    getSettings: (args) => api.getSettings(args, pin),
    setSettings: (args) => api.setSettings(args, pin),
    loginCommand: (args) => api.loginCommand(args, pin),
    refresh: (args) => api.refresh(args, pin),
  };
}

export type ProviderInstancesState = {
  instances: ProviderInstance[];
  settings: ProviderInstanceSettings;
  /** True while the first read is in flight. Later reloads keep the rows up. */
  loading: boolean;
  /** Host is too old, or this window has no bridge. The panel stays hidden. */
  bridgeMissing: boolean;
  error: string | null;
  reload: () => Promise<void>;
  /** Optimistic settings write; reverts to the host's answer either way. */
  saveSettings: (patch: Partial<ProviderInstanceSettings>) => Promise<void>;
};

export function useProviderInstances(provider: ProviderInstanceProvider): ProviderInstancesState {
  const pin = useSettingsReadPin();
  const [instances, setInstances] = useState<ProviderInstance[]>([]);
  const [settings, setSettings] = useState<ProviderInstanceSettings>(DEFAULT_PROVIDER_INSTANCE_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const api = pinnedProviderInstances(pin);
    if (!api) {
      setBridgeMissing(true);
      setLoading(false);
      return;
    }
    try {
      const [list, loaded] = await Promise.all([
        api.list({ provider }),
        api.getSettings({ provider }),
      ]);
      if (!aliveRef.current) return;
      setInstances(list);
      setSettings(loaded);
      setError(null);
    } catch (err) {
      if (!aliveRef.current) return;
      setError(providerActionMessage(err, "Could not read this provider's accounts."));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [pin, provider]);

  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload]);

  const saveSettings = useCallback(
    async (patch: Partial<ProviderInstanceSettings>) => {
      const api = pinnedProviderInstances(pin);
      if (!api) return;
      const previous = settings;
      setSettings({ ...previous, ...patch });
      try {
        const next = await api.setSettings({ provider, settings: patch });
        if (aliveRef.current) {
          setSettings(next);
          setError(null);
        }
      } catch (err) {
        if (!aliveRef.current) return;
        setSettings(previous);
        setError(providerActionMessage(err, "That switch could not be saved."));
      }
    },
    [pin, provider, settings],
  );

  return { instances, settings, loading, bridgeMissing, error, reload, saveSettings };
}

/**
 * How many accounts each multi-account provider has, for the list page.
 *
 * One read, every provider, because the list page renders all of them at once
 * and a per-row read would be ten round trips for two answers.
 * `enabled`: false where no row shows it.
 */
export function useProviderAccountCounts(enabled = true): Partial<Record<ProviderInstanceProvider, number>> {
  const pin = useSettingsReadPin();
  const [counts, setCounts] = useState<Partial<Record<ProviderInstanceProvider, number>>>({});

  useEffect(() => {
    const api = enabled ? pinnedProviderInstances(pin) : null;
    if (!api) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await api.list();
        if (cancelled) return;
        const next: Partial<Record<ProviderInstanceProvider, number>> = {};
        // Distinct logins, as the Accounts panel counts them: a copy of
        // another account's login is not another account.
        for (const provider of PROVIDER_INSTANCE_PROVIDERS) {
          const logins = countProviderLogins(list.filter((instance) => instance.provider === provider));
          if (logins > 0) next[provider] = logins;
        }
        setCounts(next);
      } catch {
        // A count is decoration on a row that already works. Say nothing.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, pin]);

  return counts;
}

/**
 * The provider's default account on the Settings page's machine, for the
 * provider card's sign-in button. Reads the list only, never the settings.
 * `bridgeMissing` is true when the host has no account bridge.
 */
export function useDefaultProviderInstance(provider: ProviderInstanceProvider): {
  instance: ProviderInstance | null;
  bridgeMissing: boolean;
  reload: () => Promise<void>;
} {
  const pin = useSettingsReadPin();
  const [instance, setInstance] = useState<ProviderInstance | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const api = pinnedProviderInstances(pin);
    if (!api) {
      setBridgeMissing(true);
      return;
    }
    // Another machine's default account must not stand in while this one reads,
    // or after a failed read: the card would offer to sign in a stranger.
    if (aliveRef.current) setInstance(null);
    try {
      const list = await api.list({ provider });
      if (aliveRef.current) setInstance(list.find((entry) => entry.isDefault) ?? null);
    } catch {
      // The card falls back to the login command.
    }
  }, [pin, provider]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { instance, bridgeMissing, reload };
}

/**
 * The providers currently balancing new chats across accounts.
 *
 * Read once per mount and never polled: the picker is a transient surface, and
 * the setting only changes from Settings, which is not open at the same time.
 */
export function useSmartBalanceProviders(): ReadonlySet<ProviderInstanceProvider> {
  const [enabled, setEnabled] = useState<ProviderInstanceProvider[]>([]);

  useEffect(() => {
    // Outside Settings (the chat picker) there is no machine scope, so this is
    // the tab's own binding.
    const api = pinnedProviderInstances(null);
    if (!api) return;
    let cancelled = false;
    void (async () => {
      try {
        const results = await Promise.all(
          PROVIDER_INSTANCE_PROVIDERS.map(async (provider) => {
            const settings = await api.getSettings({ provider });
            return settings.smartBalance ? provider : null;
          }),
        );
        if (cancelled) return;
        setEnabled(results.filter((value): value is ProviderInstanceProvider => value != null));
      } catch {
        // No note is the honest default when the registry cannot be read.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return useMemo(() => new Set(enabled), [enabled]);
}
