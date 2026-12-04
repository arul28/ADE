import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  startAccountSettingsSync,
  type AccountSettingsApi,
  type AccountSettingsSyncOptions,
  type AccountSyncedSetting,
  type AccountSyncedStore,
} from "./accountSettingsSync";
import { changeSharing } from "../../shared/settingSharing";
import type { AccountSettingRow } from "../../shared/types/accountSettings";

// ---------------------------------------------------------------------------
// A stand-in for the app store: the two registered settings below read plain
// fields and write them through setters, exactly as the real registry does.
// ---------------------------------------------------------------------------

type FakeState = {
  theme: string;
  chatFontSizePx: number;
  setTheme: (value: string) => void;
  setChatFontSizePx: (value: number) => void;
};

function createStore(initial: Partial<Pick<FakeState, "theme" | "chatFontSizePx">>) {
  const listeners = new Set<() => void>();
  const state: FakeState = {
    theme: initial.theme ?? "dark",
    chatFontSizePx: initial.chatFontSizePx ?? 14,
    setTheme: (value: string) => {
      state.theme = value;
      for (const listener of listeners) listener();
    },
    setChatFontSizePx: (value: number) => {
      state.chatFontSizePx = value;
      for (const listener of listeners) listener();
    },
  };
  const store: AccountSyncedStore<FakeState> = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { store, state };
}

const SETTINGS: readonly AccountSyncedSetting<FakeState>[] = [
  {
    key: "theme",
    scope: "account",
    read: (state) => state.theme,
    apply: (state, value) => state.setTheme(value as string),
  },
  {
    key: "chatFontSizePx",
    scope: "account",
    read: (state) => state.chatFontSizePx,
    apply: (state, value) => state.setChatFontSizePx(value as number),
  },
];

const REPO_SETTINGS: readonly AccountSyncedSetting<FakeState>[] = [
  {
    key: "theme",
    scope: "account-repo",
    read: (state) => state.theme,
    apply: (state, value) => state.setTheme(value as string),
  },
];

const MACHINE_SETTINGS: readonly AccountSyncedSetting<FakeState>[] = [
  {
    key: "theme",
    scope: "machine",
    read: (state) => state.theme,
    apply: (state, value) => state.setTheme(value as string),
  },
];

const DEVICE_SETTINGS: readonly AccountSyncedSetting<FakeState>[] = [
  {
    key: "theme",
    scope: "account",
    perDevice: true,
    read: (state) => state.theme,
    apply: (state, value) => state.setTheme(value as string),
  },
];

function row(key: string, value: unknown, updatedAt: string, scope = "all"): AccountSettingRow {
  return { scope, key, value, updatedAt, changedAt: updatedAt, writerDeviceId: "other" };
}

function createApi(rows: AccountSettingRow[] = []) {
  const eventListeners = new Set<() => void>();
  const api: AccountSettingsApi & {
    list: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    sync: ReturnType<typeof vi.fn>;
  } = {
    list: vi.fn(async (args?: { scope?: string | null }) => ({
      ok: true as const,
      value: rows.filter((r) => !args?.scope || r.scope === args.scope),
    })),
    set: vi.fn(async () => ({ ok: true as const, value: null })),
    sync: vi.fn(async () => ({ ok: true as const, value: null })),
    onChanged: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
  };
  Object.assign(api, { emitChanged: () => eventListeners.forEach((listener) => listener()) });
  return api;
}

function createStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

/** Lets the module's floating hydrate promise settle. */
const settle = async () => {
  for (let tick = 0; tick < 12; tick += 1) await Promise.resolve();
};

let timers: Array<() => void>;

type FakeSyncOverrides = Omit<AccountSettingsSyncOptions<FakeState>, "settings"> & {
  settings?: readonly AccountSyncedSetting<FakeState>[];
};

function baseOptions(overrides: FakeSyncOverrides) {
  const { settings = SETTINGS, ...rest } = overrides;
  return {
    settings,
    storage: createStorage(),
    setInterval: (fn: () => void) => {
      timers.push(fn);
      return timers.length - 1;
    },
    clearInterval: () => {},
    ...rest,
  } satisfies AccountSettingsSyncOptions<FakeState>;
}

beforeEach(() => {
  timers = [];
});

describe("accountSettingsSync (renderer)", () => {

  it("hydrates a remote value the machine has never seen", async () => {
    const { store, state } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi([row("theme", "light", "2026-01-02T00:00:00.000Z")]);
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true }),
    );
    await settle();
    expect(state.theme).toBe("light");
    expect(api.set).not.toHaveBeenCalledWith(expect.objectContaining({ key: "theme" }));
    stop();
  });

  it("uploads existing local preferences the account has never stored", async () => {
    const { store } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi();
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true }),
    );
    await settle();
    expect(api.set).toHaveBeenCalledWith({
      scope: "all",
      key: "theme",
      value: "dark",
    });
    expect(api.set).toHaveBeenCalledWith({
      scope: "all",
      key: "chatFontSizePx",
      value: 14,
    });
    stop();
  });

  it("does not upload local defaults before the account cache has synced", async () => {
    const { store } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi();
    api.sync.mockResolvedValue({
      ok: false as const,
      unavailable: true as const,
      message: "offline",
    });
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true }),
    );
    await settle();
    expect(api.set).not.toHaveBeenCalled();
    stop();
  });

  it("seeds missing local preferences once a later poll syncs an empty account", async () => {
    const { store } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi();
    api.sync
      .mockResolvedValueOnce({
        ok: false as const,
        unavailable: true as const,
        message: "offline",
      })
      .mockResolvedValue({ ok: true as const, value: null });
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true }),
    );
    await settle();
    expect(api.set).not.toHaveBeenCalled();

    timers[0]?.();
    await settle();
    expect(api.set).toHaveBeenCalledWith({
      scope: "all",
      key: "theme",
      value: "dark",
    });
    stop();
  });

  it("A1: fences a write with the REAL account id, and with no id when there is none", async () => {
    // A boolean-only sign-in has no id to fence with. Sending the engine's own
    // namespace placeholder instead is a claim that is always wrong: the
    // brain compares it against the owner it really holds and refuses, and the
    // key stays dirty for as long as the placeholder is what gets sent.
    const anonymous = createStore({ theme: "dark", chatFontSizePx: 14 });
    const anonymousApi = createApi();
    const stopAnonymous = startAccountSettingsSync(
      baseOptions({ store: anonymous.store, getApi: () => anonymousApi, isSignedIn: () => true }),
    );
    await settle();
    anonymous.state.setTheme("light");
    expect(anonymousApi.set).toHaveBeenCalledWith({ scope: "all", key: "theme", value: "light" });
    stopAnonymous();

    // With a real id, the fence is sent — that is what makes the write's
    // "ownership changed" answer meaningful.
    const owned = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi();
    const stop = startAccountSettingsSync(
      baseOptions({
        store: owned.store,
        getApi: () => api,
        isSignedIn: () => true,
        getAccountUserId: () => "user_1",
      }),
    );
    await settle();
    owned.state.setTheme("light");
    expect(api.set).toHaveBeenCalledWith({
      scope: "all",
      key: "theme",
      value: "light",
      expectedAccountUserId: "user_1",
    });
    stop();
  });

  it("A1c: does not report a write confirmed after the account changed", async () => {
    // The acknowledgement belongs to the account the request was sent as. If
    // someone signs in as another account while it is in flight, that "ok" says
    // nothing about the account signed in now — so it must not be handed back
    // as a confirmation a caller can act on, and the value stays queued under
    // the account it was written for.
    const { store } = createStore({ theme: "dark" });
    const storage = createStorage();
    // Held as a list because a `let` the callback writes is narrowed to `null`
    // by the time the test calls it (control-flow analysis cannot see the
    // callback run). The LAST entry is this test's `flushKey` write: the
    // hydrator's own seeding pushes run before it and are never awaited.
    const acknowledged: Array<(value: { ok: true; value: null }) => void> = [];
    const api = createApi();
    api.set.mockImplementation(async () => await new Promise((resolve) => {
      acknowledged.push(resolve as (value: { ok: true; value: null }) => void);
    }));
    let userId = "user_1";
    const sync = startAccountSettingsSync(
      baseOptions({
        store,
        storage,
        getApi: () => api,
        isSignedIn: () => true,
        getAccountUserId: () => userId,
      }),
    );
    await settle();

    const pending = sync.flushKey("theme");
    await settle();
    // The account switches before the write is acknowledged.
    userId = "user_2";
    acknowledged.at(-1)?.({ ok: true, value: null });

    const result = await pending;
    expect(result.ok).toBe(false);
    expect(JSON.parse(storage.map.get("ade.accountSettings.dirty.v1") ?? "[]"))
      .toContain("user_1\u0000theme");
    sync();
  });

  it("A1b: flushKey pushes the current value and answers what the brain said", async () => {
    const { store } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi();
    const sync = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true, getAccountUserId: () => "user_1" }),
    );
    await settle();
    api.set.mockClear();

    // Nothing changed locally, and the write still goes: a caller awaiting
    // `flushKey` is saying "make the machine's copy mine before something else
    // reads it", and a value that is not dirty would never be pushed otherwise.
    const confirmed = await sync.flushKey("theme");
    expect(confirmed.ok).toBe(true);
    expect(api.set).toHaveBeenCalledWith({
      scope: "all",
      key: "theme",
      value: "dark",
      expectedAccountUserId: "user_1",
    });

    api.set.mockImplementation(async () => ({
      ok: false as const,
      unavailable: true as const,
      message: "no brain",
    }));
    const refused = await sync.flushKey("theme");
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.message).toContain("no brain");
    sync();
  });

  it("A2: keeps the dirty key and local stamp when the account write is rejected", async () => {
    const { store, state } = createStore({ theme: "dark" });
    const storage = createStorage();
    const api = createApi();
    api.set.mockImplementation(async (args: { value?: unknown }) => {
      if (args.value === "light") {
        return {
          ok: false as const,
          rejected: true as const,
          message: "ownership changed",
        };
      }
      return { ok: true as const, value: null };
    });
    const stop = startAccountSettingsSync(
      baseOptions({
        store,
        storage,
        getApi: () => api,
        isSignedIn: () => true,
        now: () => Date.parse("2026-09-16T12:00:00.000Z"),
      }),
    );
    await settle();

    state.setTheme("light");
    await settle();

    expect(JSON.parse(storage.map.get("ade.accountSettings.dirty.v1") ?? "[]")).toContain(
      "__signed-in__\u0000theme",
    );
    expect(JSON.parse(storage.map.get("ade.accountSettings.stamps.v1") ?? "{}"))
      .toMatchObject({ "__signed-in__": { "all theme": "2026-09-16T12:00:00.000Z" } });
    stop();
  });

  it("files a repo-scoped setting under the repository, and keeps it local with no remote", async () => {
    const withRemote = createStore({ theme: "dark" });
    const api = createApi();
    const stop = startAccountSettingsSync(
      baseOptions({
        store: withRemote.store,
        settings: REPO_SETTINGS,
        getApi: () => api,
        isSignedIn: () => true,
        getProjectRemote: () => "git@github.com:ade-dev/ade.git",
      }),
    );
    await settle();
    withRemote.state.setTheme("light");
    expect(api.set).toHaveBeenCalledWith({
      scope: "repo:github.com/ade-dev/ade",
      key: "theme",
      value: "light",
    });
    stop();

    const noRemote = createStore({ theme: "dark" });
    const localApi = createApi();
    const stopLocal = startAccountSettingsSync(
      baseOptions({
        store: noRemote.store,
        settings: REPO_SETTINGS,
        getApi: () => localApi,
        isSignedIn: () => true,
        getProjectRemote: () => null,
      }),
    );
    await settle();
    noRemote.state.setTheme("light");
    expect(localApi.set).not.toHaveBeenCalled();
    stopLocal();
  });

  it("never touches a machine-scoped key", async () => {
    const { store, state } = createStore({ theme: "dark" });
    const api = createApi([row("theme", "light", "2030-01-01T00:00:00.000Z")]);
    const stop = startAccountSettingsSync(
      baseOptions({
        store,
        settings: MACHINE_SETTINGS,
        getApi: () => api,
        isSignedIn: () => true,
      }),
    );
    await settle();
    state.setTheme("sepia");
    expect(api.list).not.toHaveBeenCalled();
    expect(api.set).not.toHaveBeenCalled();
    expect(state.theme).toBe("sepia");
    stop();
  });

  // Per-computer settings (Apple devices) live in the account store so the
  // brain on that computer can read them, but each computer has its own copy:
  // one machine's edit must never land on another, and nothing is written
  // until this computer's id is known.
  it("keeps a per-device setting to this computer, holding edits until its id is known", async () => {
    const { store, state } = createStore({ theme: "dark" });
    const api = createApi([
      row("device.other-mac.theme", "sepia", "2030-01-01T00:00:00.000Z"),
      row("theme", "light", "2030-01-01T00:00:00.000Z"),
    ]);
    let deviceId: string | null = null;
    const deviceListeners = new Set<() => void>();
    const stop = startAccountSettingsSync(
      baseOptions({
        store,
        settings: DEVICE_SETTINGS,
        getApi: () => api,
        isSignedIn: () => true,
        getLocalDeviceId: () => deviceId,
        subscribeLocalDeviceId: (listener) => {
          deviceListeners.add(listener);
          return () => deviceListeners.delete(listener);
        },
      }),
    );
    await settle();
    // Neither another computer's copy nor an account-wide row applies here.
    expect(state.theme).toBe("dark");

    state.setTheme("midnight");
    expect(api.set).not.toHaveBeenCalled();

    deviceId = "this-mac";
    for (const listener of deviceListeners) listener();
    await settle();
    expect(api.set).toHaveBeenCalledWith({ scope: "all", key: "device.this-mac.theme", value: "midnight" });
    expect(api.set).not.toHaveBeenCalledWith(expect.objectContaining({ key: "theme" }));
    expect(state.theme).toBe("midnight");
    stop();
  });

  it("applies a newer row that arrives on the poll", async () => {
    const { store, state } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const rows: AccountSettingRow[] = [];
    const api = createApi(rows);
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true }),
    );
    await settle();
    expect(state.theme).toBe("dark");

    rows.push(row("chatFontSizePx", 18, "2030-02-01T00:00:00.000Z"));
    timers[0]?.();
    await settle();
    expect(state.chatFontSizePx).toBe(18);
    // The row came out of the brain's own cache, which the brain's
    // change-mark-gated sync keeps current. The one `sync` is the startup
    // merge; the tick did not ask the relay again.
    expect(api.sync).toHaveBeenCalledTimes(1);
    stop();
  });

  it("hydrates a newly pulled brain-cache row on its event without waiting for the renderer tick", async () => {
    const { store, state } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const rows: AccountSettingRow[] = [];
    const api = createApi(rows) as ReturnType<typeof createApi> & { emitChanged: () => void };
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true }),
    );
    await settle();
    rows.push(row("chatFontSizePx", 18, "2030-02-01T00:00:00.000Z"));

    api.emitChanged();
    await settle();

    expect(state.chatFontSizePx).toBe(18);
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(timers).toHaveLength(1);
    stop();
  });

  it("costs no relay pass on the 30-second beat when nothing is queued", async () => {
    vi.useFakeTimers();
    try {
      const { store, state } = createStore({ theme: "dark", chatFontSizePx: 14 });
      const rows: AccountSettingRow[] = [];
      const api = createApi(rows);
      // No `setInterval` override: this drives the shipped timer, so the
      // cadence the numbers below pin is the one that runs in the app.
      const stop = startAccountSettingsSync({
        settings: SETTINGS,
        storage: createStorage(),
        store,
        getApi: () => api,
        isSignedIn: () => true,
      });
      await settle();
      expect(api.sync).toHaveBeenCalledTimes(1);

      // A change made on another machine, landing mid-beat.
      rows.push(row("chatFontSizePx", 18, "2030-02-01T00:00:00.000Z"));
      // Ten minutes: twenty ticks of `ACCOUNT_SETTINGS_POLL_MS`.
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await settle();

      // It still arrives here, on this machine's own beat.
      expect(state.chatFontSizePx).toBe(18);
      // Twenty ticks, one cache read each — and still the one startup `sync`.
      expect(api.list).toHaveBeenCalledTimes(21);
      expect(api.sync).toHaveBeenCalledTimes(1);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("still hands a queued local edit to the brain on the next tick", async () => {
    const { store, state } = createStore({ theme: "dark" });
    const api = createApi();
    // The account refuses the write once: the edit stays queued on this
    // machine, which is the state the tick has to keep servicing.
    api.set.mockImplementation(async (args: { value?: unknown }) => (args.value === "light"
      ? { ok: false as const, unavailable: true as const, message: "no token yet" }
      : { ok: true as const, value: null }));
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true }),
    );
    await settle();
    // Past the first-merge seed, which uploads this machine's existing
    // preferences and is not what this test is about.
    api.set.mockClear();
    state.setTheme("light");
    await settle();
    expect(api.set).toHaveBeenCalledTimes(1);

    timers[0]?.();
    await settle();
    expect(api.set).toHaveBeenCalledTimes(2);
    expect(api.set).toHaveBeenLastCalledWith({ scope: "all", key: "theme", value: "light" });
    expect(api.sync).toHaveBeenCalledTimes(2);
    stop();
  });

  it("does not revert this machine's own change with an older remote row", async () => {
    const { store, state } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const rows: AccountSettingRow[] = [];
    const api = createApi(rows);
    const stop = startAccountSettingsSync(
      baseOptions({
        store,
        getApi: () => api,
        isSignedIn: () => true,
        now: () => Date.parse("2026-03-01T00:00:00.000Z"),
      }),
    );
    await settle();
    state.setTheme("light");
    expect(api.set).toHaveBeenCalledWith({
      scope: "all",
      key: "theme",
      value: "light",
    });

    // The server's copy predates the local edit: a pull must leave it alone.
    rows.push(row("theme", "dark", "2026-01-01T00:00:00.000Z"));
    timers[0]?.();
    await settle();
    expect(state.theme).toBe("light");
    stop();
  });

  it("makes no calls at all while signed out, and still changes the value locally", async () => {
    const { store, state } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi([row("theme", "light", "2030-01-01T00:00:00.000Z")]);
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => false }),
    );
    await settle();
    state.setTheme("sepia");
    timers[0]?.();
    await settle();
    expect(api.list).not.toHaveBeenCalled();
    expect(api.set).not.toHaveBeenCalled();
    expect(api.sync).not.toHaveBeenCalled();
    expect(state.theme).toBe("sepia");
    stop();
  });

  it("hydrates when the account signs in, not before", async () => {
    const { store, state } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi([row("theme", "light", "2030-01-01T00:00:00.000Z")]);
    let signedIn = false;
    const notifiers: Array<() => void> = [];
    const stop = startAccountSettingsSync(
      baseOptions({
        store,
        getApi: () => api,
        isSignedIn: () => signedIn,
        subscribeSignedIn: (listener) => {
          notifiers.push(listener);
          return () => {};
        },
      }),
    );
    await settle();
    expect(state.theme).toBe("dark");

    signedIn = true;
    notifiers[0]?.();
    await settle();
    expect(state.theme).toBe("light");
    stop();
  });

  // The quick prompt pop-up starts the sync at every show; a relay pull per
  // show would be a second merge of what the project window already merged.
  it("reads the brain's copy at start, sign-in and device id without a relay pull or a seed, and still pushes edits", async () => {
    const { store, state } = createStore({ theme: "dark", chatFontSizePx: 14 });
    const api = createApi([row("theme", "light", "2030-01-01T00:00:00.000Z")]);
    let signedIn = false;
    const notifiers: Array<() => void> = [];
    let deviceReady: (() => void) | null = null;
    const stop = startAccountSettingsSync(
      baseOptions({
        store,
        getApi: () => api,
        isSignedIn: () => signedIn,
        getAccountUserId: () => (signedIn ? "user-1" : null),
        readsBrainCopy: true,
        subscribeSignedIn: (listener) => {
          notifiers.push(listener);
          return () => {};
        },
        subscribeLocalDeviceId: (listener) => {
          deviceReady = listener;
          return () => {};
        },
      }),
    );
    signedIn = true;
    notifiers[0]?.();
    deviceReady!();
    await settle();
    expect(state.theme).toBe("light");
    expect(api.sync).not.toHaveBeenCalled();
    expect(api.set).not.toHaveBeenCalled();

    // An edit the brain refused stays held: the next tick sends it again,
    // and still never asks the relay to merge.
    api.set.mockResolvedValueOnce({ ok: false, unavailable: true, message: "offline" });
    state.setTheme("dusk");
    await settle();
    expect(api.set).toHaveBeenCalledWith(expect.objectContaining({ scope: "all", key: "theme", value: "dusk" }));
    timers[0]?.();
    await settle();
    expect(api.set).toHaveBeenCalledTimes(2);
    expect(api.sync).not.toHaveBeenCalled();
    stop();
  });

  it("rehydrates a direct account switch and ignores the old account's in-flight response", async () => {
    const { store, state } = createStore({ theme: "local" });
    const api = createApi();
    let userId: string | null = "account-a";
    let resolveAccountA: (result: AccountSettingRow[]) => void = () => {};
    const accountA = new Promise<AccountSettingRow[]>((resolve) => {
      resolveAccountA = resolve;
    });
    let markListed = (): void => {};
    const listed = new Promise<void>((resolve) => {
      markListed = resolve;
    });
    api.list
      .mockImplementationOnce(async () => {
        markListed();
        return { ok: true as const, value: await accountA };
      })
      .mockResolvedValueOnce({ ok: true as const, value: [row("theme", "from-account-b", "2030-01-01T00:00:00.000Z")] });
    const notifiers: Array<() => void> = [];
    const stop = startAccountSettingsSync(
      baseOptions({
        store,
        getApi: () => api,
        isSignedIn: () => userId !== null,
        getAccountUserId: () => userId,
        subscribeSignedIn: (listener) => {
          notifiers.push(listener);
          return () => {};
        },
      }),
    );

    await listed;
    userId = "account-b";
    notifiers[0]?.();
    resolveAccountA([row("theme", "from-account-a", "2030-02-01T00:00:00.000Z")]);
    await settle();

    expect(state.theme).toBe("from-account-b");
    expect(api.list).toHaveBeenCalledTimes(2);
    stop();
  });

  it("keeps signed-out changes dirty and flushes them after the next sign-in", async () => {
    const { store, state } = createStore({ theme: "dark" });
    const api = createApi();
    const storage = createStorage();
    let signedIn = false;
    let userId: string | null = null;
    const notifiers: Array<() => void> = [];
    const stop = startAccountSettingsSync(
      baseOptions({
        store,
        storage,
        getApi: () => api,
        isSignedIn: () => signedIn,
        getAccountUserId: () => userId,
        subscribeSignedIn: (listener) => {
          notifiers.push(listener);
          return () => {};
        },
      }),
    );
    await settle();

    state.setTheme("light");
    expect(api.set).not.toHaveBeenCalled();
    expect(JSON.parse(storage.map.get("ade.accountSettings.dirty.v1") ?? "[]")).toContain(
      "__signed-out__\u0000theme",
    );
    expect(storage.map.has("ade.accountSettings.stamps.v1")).toBe(false);

    signedIn = true;
    userId = "account-a";
    notifiers[0]?.();
    await settle();

    expect(api.set).toHaveBeenCalledWith({
      scope: "all",
      key: "theme",
      value: "light",
      expectedAccountUserId: "account-a",
    });
    const stamps = JSON.parse(storage.map.get("ade.accountSettings.stamps.v1") ?? "{}");
    expect(stamps["account-a"]).toMatchObject({ "all theme": expect.any(String) });
    expect(JSON.parse(storage.map.get("ade.accountSettings.dirty.v1") ?? "[]")).not.toContain(
      "__signed-out__\u0000theme",
    );
    stop();
  });

  it("keeps the local value when the bridge is missing entirely", async () => {
    const { store, state } = createStore({ theme: "dark" });
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => null, isSignedIn: () => true }),
    );
    await settle();
    state.setTheme("light");
    timers[0]?.();
    await settle();
    expect(state.theme).toBe("light");
    stop();
  });

  it("stops listening and polling once stopped", async () => {
    const { store, state } = createStore({ theme: "dark" });
    const api = createApi();
    const stop = startAccountSettingsSync(
      baseOptions({ store, getApi: () => api, isSignedIn: () => true }),
    );
    await settle();
    api.set.mockClear();
    stop();
    state.setTheme("light");
    await settle();
    expect(api.set).not.toHaveBeenCalled();
  });

  describe("settings computers share", () => {
    const THEME = "appearance.theme";
    const setting: AccountSyncedSetting<FakeState> = { ...DEVICE_SETTINGS[0]!, key: THEME, canShare: (value) => value !== "custom" };
    const own = `device.this-mac.${THEME}`;
    const other = `device.other-mac.${THEME}`;

    /** One computer against an account that keeps what is written to it. */
    async function start(group: unknown) {
      const at = (second: number) => new Date(Date.parse("2030-01-01T00:00:00.000Z") + second * 1000).toISOString();
      const rows = [row(own, "dark", at(0)), row(other, "sepia", at(0)), ...(group === undefined ? [] : [row("share.look", group, at(0))])];
      const api = createApi(rows);
      let writes = 0;
      const write = (key: string, value: unknown) => {
        rows.splice(0, rows.length, ...rows.filter((entry) => entry.key !== key), row(key, value, at((writes += 1))));
      };
      api.set.mockImplementation(async (args: { key: string; value: unknown }) => {
        write(args.key, args.value);
        return { ok: true as const, value: null };
      });
      const { store, state } = createStore({ theme: "dark" });
      const stop = startAccountSettingsSync(baseOptions({
        store,
        settings: [setting],
        getApi: () => api,
        isSignedIn: () => true,
        getAccountUserId: () => "user-a",
        getLocalDeviceId: () => "this-mac",
      }));
      const idle = async () => { for (let pass = 0; pass < 4; pass += 1) await settle(); };
      await idle();
      api.set.mockClear();
      const written = () => api.set.mock.calls.map(([args]) => `${args.key}=${args.value}`);
      return { api, state, stop, idle, write, written };
    }

    it.each([
      { name: "nobody shares", group: undefined, theme: "light", writes: [`${own}=light`] },
      { name: "both share", group: [["fourth", "third"], ["other-mac", "this-mac"]], theme: "light", writes: [`${own}=light`, `${other}=light`] },
      { name: "this computer is not in the group", group: [["other-mac", "third"]], theme: "light", writes: [`${own}=light`] },
      { name: "the row is not a list", group: { "other-mac": true, "this-mac": true }, theme: "light", writes: [`${own}=light`] },
      { name: "the row has bad ids", group: ["this-mac", 7, [7, "", "a b", "other-mac", "this-mac"]], theme: "light", writes: [`${own}=light`, `${other}=light`] },
      { name: "the other computer can't use the value", group: [["other-mac", "this-mac"]], theme: "custom", writes: [`${own}=custom`] },
    ])("a person's change goes to the right computers: $name", async ({ group, theme, writes }) => {
      const { state, stop, idle, written } = await start(group);
      state.setTheme(theme);
      await idle();
      expect(written()).toEqual(writes);
      stop();
    });

    it.each([
      { name: "a new pair leaves other sets alone", row: [["a", "b"]], here: "c", id: "d", share: true, next: [["c", "d"], ["a", "b"]] },
      { name: "a computer moves and the ones it leaves keep sharing", row: [["a", "b", "x"]], here: "c", id: "a", share: true, next: [["a", "c"], ["b", "x"]] },
      { name: "a computer leaves this set only", row: [["a", "b", "c"], ["x", "y"]], here: "a", id: "b", share: false, next: [["a", "c"], ["x", "y"]] },
      { name: "the last one leaves", row: [["a", "b"], ["x", "y"]], here: "a", id: "b", share: false, next: [["x", "y"]] },
    ])("changes only the sets a tick is about: $name", ({ row: value, here, id, share, next }) => {
      expect(changeSharing(value, here, id, share)).toEqual(next);
    });

    it("never sends on a value that came from the account", async () => {
      const { api, state, stop, idle, write, written } = await start([["other-mac", "this-mac"]]);
      write(own, "light");
      (api as unknown as { emitChanged: () => void }).emitChanged();
      await idle();
      expect(state.theme).toBe("light");
      // Another window of this app applied the next one first, so here it looks like a local change.
      write(own, "midnight");
      state.setTheme("midnight");
      await idle();
      expect(written()).toEqual([]);
      stop();
    });

    it("sends a change later when it could not be sent, as the account it was made on", async () => {
      const { api, state, stop, idle, written } = await start([["other-mac", "this-mac"]]);
      api.list.mockImplementationOnce(async () => ({ ok: false as const, unavailable: true, message: "offline" }));
      state.setTheme("light");
      await idle();
      expect(written()).toEqual([]);
      timers[0]?.();
      await idle();
      expect(written()).toEqual([`${own}=light`, `${other}=light`]);
      expect(api.set.mock.calls.every(([args]) => args.expectedAccountUserId === "user-a")).toBe(true);
      stop();
    });
  });
});
