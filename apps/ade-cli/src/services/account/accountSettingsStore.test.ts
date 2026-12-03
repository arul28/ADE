import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAccountSettingsStore,
  type AccountSettingsRelay,
} from "./accountSettingsStore";
import { PushRelayRequestError, type AccountSettingRecord } from "../push/pushRelayClient";
import { recordAccountChangeMarks } from "./accountChangeMarks";

/**
 * The cache is what makes a settings page usable on a train, so the properties
 * that matter are all about what happens when the network is absent, slow, or
 * answering with something older than the user's own last edit.
 */

const USER = "user_ada";

function record(
  scope: string,
  key: string,
  value: unknown,
  updatedAt: string,
): AccountSettingRecord {
  return { scope, key, value, updatedAt, changedAt: null, writerDeviceId: "other-machine" };
}

describe("account settings store", () => {
  let adeDir: string;
  let accountUserId: string | null;
  type MockRelay = {
    putAccountSettings: ReturnType<typeof vi.fn>;
    getAccountSettings: ReturnType<typeof vi.fn>;
    deleteAccountSetting: ReturnType<typeof vi.fn>;
  };
  let relay: MockRelay;

  beforeEach(() => {
    adeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-settings-"));
    accountUserId = USER;
    relay = {
      putAccountSettings: vi.fn(async () => ({ updatedAt: "2026-09-16T00:00:00.000Z" })),
      getAccountSettings: vi.fn(async () => ({ settings: [], cursor: null, truncated: false })),
      deleteAccountSetting: vi.fn(async () => true),
    };
  });

  afterEach(() => {
    fs.rmSync(adeDir, { recursive: true, force: true });
  });

  const makeStore = (override?: Partial<Parameters<typeof createAccountSettingsStore>[0]>) =>
    createAccountSettingsStore({
      adeDir,
      relay: relay as unknown as AccountSettingsRelay,
      getAccountUserId: () => accountUserId,
      getDeviceId: () => "this-machine",
      ...override,
    });

  it("drops a new scout the account's cap refused, with its row here, and parks any other refusal", async () => {
    const store = makeStore();
    const scout = "bots.bot.bot_aaaaaaaaaaaaaaaaaaaaaaaaaa";
    store.set("all", scout, { v: 1, name: "Ops" });
    store.set("all", "editor.font", "mono");
    store.set("all", "appearance.theme", "dark");
    relay.putAccountSettings.mockResolvedValueOnce({
      updatedAt: "2026-09-16T00:00:00.000Z",
      results: [
        { status: "rejected", reason: "scouts_limit" },
        { status: "rejected", reason: "value too large" },
        { status: "written" },
      ],
    });
    await store.sync();
    // The account never stored the scout: this machine stops showing it and never sends it again.
    expect(store.get("all", scout)).toBeUndefined();
    expect(store.get("all", "editor.font")).toBe("mono");
    expect(store.health()).toMatchObject({ parked: 1, pendingChanges: 0 });
    await store.sync();
    const resent = relay.putAccountSettings.mock.calls.slice(1).flatMap((call) => (call[0] as Array<{ key: string }>).map((entry) => entry.key));
    expect(resent).not.toContain(scout);
  });

  it("answers a read from the cache without touching the network", () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");

    expect(store.get("all", "appearance.theme")).toBe("dark");
    expect(relay.getAccountSettings).not.toHaveBeenCalled();
    expect(relay.putAccountSettings).not.toHaveBeenCalled();
  });

  it("survives a restart by reloading the cache from disk", () => {
    makeStore().set("all", "appearance.theme", "dark");

    const reopened = makeStore();
    expect(reopened.get("all", "appearance.theme")).toBe("dark");
  });

  it("does not persist an empty cache over settings when the owner signs out", () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    const cachePath = store.cachePathForTests();

    accountUserId = null;
    expect(store.get("all", "appearance.theme")).toBeUndefined();

    const onDisk = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
      accountUserId: string;
      settings: Record<string, { value: unknown }>;
    };
    expect(onDisk.accountUserId).toBe(USER);
    expect(onDisk.settings["all\0appearance.theme"]?.value).toBe("dark");

    accountUserId = USER;
    expect(makeStore().get("all", "appearance.theme")).toBe("dark");
  });

  it("ignores corrupt persisted rows and pending entries with one warning", () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    fs.writeFileSync(path.join(adeDir, "account-settings.json"), JSON.stringify({
      version: 1,
      seqCounter: 1,
      accountUserId: USER,
      cursor: null,
      settings: {
        "all\u0000appearance.theme": {
          value: "dark",
          updatedAt: "2026-09-16T00:00:00.000Z",
          changedAt: null,
          writerDeviceId: null,
        },
        corrupt: { updatedAt: 42 },
      },
      pending: [{ scope: "all", deleted: false }],
    }));

    const store = makeStore({ logger });
    expect(store.get("all", "appearance.theme")).toBe("dark");
    expect(store.list()).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      "account.settings_cache_entry_dropped",
      expect.objectContaining({ rowsField: "settings" }),
    );
  });

  // The whole point of a local-first store: a setting changed on a train is
  // still changed, and still queued, when the train arrives.
  it("keeps the queue when there is no account token to upload with", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    relay.putAccountSettings.mockResolvedValueOnce(null);

    await store.sync();

    expect(store.get("all", "appearance.theme")).toBe("dark");
    // Still queued, so the next sync retries it.
    relay.putAccountSettings.mockClear();
    relay.putAccountSettings.mockResolvedValue({ updatedAt: "2026-09-16T00:00:00.000Z" });
    await store.sync();
    expect(relay.putAccountSettings).toHaveBeenCalledTimes(1);
  });

  it("keeps the queue when the upload throws", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    relay.putAccountSettings.mockRejectedValueOnce(new Error("ECONNRESET"));

    await store.sync();

    relay.putAccountSettings.mockClear();
    await store.sync();
    expect(relay.putAccountSettings).toHaveBeenCalledTimes(1);
  });

  // A pull that ran first would hand back the server's older value for a key
  // this machine just changed, and the user would watch their own edit revert.
  it("uploads before pulling, so a local edit is never reverted by the server", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    const order: string[] = [];
    relay.putAccountSettings.mockImplementation(async () => {
      order.push("put");
      return { updatedAt: "2026-09-16T00:00:00.000Z" };
    });
    relay.getAccountSettings.mockImplementation(async () => {
      order.push("get");
      return {
        settings: [record("all", "appearance.theme", "light", "2026-09-15T00:00:00.000Z")],
        cursor: "2026-09-15T00:00:00.000Z",
        truncated: false,
      };
    });

    await store.sync();

    expect(order).toEqual(["put", "get"]);
    // The pull carried an older value, but this machine's edit had already been
    // uploaded, so the server's answer is stale rather than authoritative.
    expect(store.get("all", "appearance.theme")).toBe("dark");
  });

  it("applies another machine's settings on pull", async () => {
    const store = makeStore();
    relay.getAccountSettings.mockResolvedValueOnce({
      settings: [record("all", "chat.font-size", 16, "2026-09-16T00:00:00.000Z")],
      cursor: "2026-09-16T00:00:00.000Z",
      truncated: false,
    });

    await store.sync();

    expect(store.get("all", "chat.font-size")).toBe(16);
  });

  it("drops a locally cached setting when a pull carries a tombstone", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    relay.putAccountSettings.mockResolvedValue({ updatedAt: "2026-09-16T00:00:00.000Z" });
    await store.sync();

    relay.getAccountSettings.mockResolvedValueOnce({
      settings: [{
        ...record("all", "appearance.theme", null, "2026-09-16T00:01:00.000Z"),
        deleted: true,
      }],
      cursor: "2026-09-16T00:01:00.000Z",
      truncated: false,
    });

    await store.sync();

    expect(store.get("all", "appearance.theme")).toBeUndefined();
  });

  // A key queued while an upload is in flight is newer than what the server now
  // holds, so clearing the whole queue on success (or adopting the row that
  // replaced the earlier write) would lose it.
  it.each([
    ["lands", { updatedAt: "2026-09-16T00:00:00.000Z" }],
    ["is refused as stale", {
      updatedAt: null,
      results: [{ status: "stale", current: record("all", "appearance.theme", "from-another-machine", "2026-09-16T00:00:00.000Z") }],
    }],
  ])("does not clear a write that was queued while the earlier one %s", async (_label, answer) => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    relay.putAccountSettings.mockImplementation(async () => {
      store.set("all", "appearance.theme", "system");
      return answer;
    });

    await store.sync();
    expect(store.get("all", "appearance.theme")).toBe("system");

    relay.putAccountSettings.mockClear();
    relay.putAccountSettings.mockResolvedValue({ updatedAt: "2026-09-16T00:01:00.000Z" });
    await store.sync();
    expect(relay.putAccountSettings).toHaveBeenCalledTimes(1);
    expect(store.get("all", "appearance.theme")).toBe("system");
  });

  it("sends only the newest intent per key", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    store.set("all", "appearance.theme", "light");

    await store.sync();

    expect(relay.putAccountSettings).toHaveBeenCalledTimes(1);
    const sent = relay.putAccountSettings.mock.calls[0]![0] as Array<{ key: string; value: unknown }>;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ key: "appearance.theme", value: "light" });
  });

  it("queues a removal and clears it locally at once", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    await store.sync();

    store.remove("all", "appearance.theme");
    expect(store.get("all", "appearance.theme")).toBeUndefined();

    await store.sync();
    expect(relay.deleteAccountSetting).toHaveBeenCalledWith("all", "appearance.theme", { writtenAt: expect.any(String), deviceId: "this-machine" });
  });

  it("keeps pulling truncated pages until the relay says the view is complete", async () => {
    const store = makeStore();
    let pulls = 0;
    relay.getAccountSettings.mockImplementation(async () => {
      pulls += 1;
      if (pulls === 1) {
        return {
          settings: [record("all", "appearance.theme", "dark", "2026-09-16T00:00:00.000Z")],
          cursor: "2026-09-16T00:00:00.000Z",
          truncated: true,
        };
      }
      return {
        settings: [record("all", "editor.font", "mono", "2026-09-16T00:01:00.000Z")],
        cursor: "2026-09-16T00:01:00.000Z",
        truncated: false,
      };
    });

    await expect(store.sync()).resolves.toBe("ready");
    expect(pulls).toBe(2);
    expect(store.get("all", "appearance.theme")).toBe("dark");
    expect(store.get("all", "editor.font")).toBe("mono");
  });

  it("does not report ready when a truncated pull cannot advance the cursor", async () => {
    const store = makeStore();
    relay.getAccountSettings.mockResolvedValue({
      settings: [record("all", "appearance.theme", "dark", "2026-09-16T00:00:00.000Z")],
      cursor: null,
      truncated: true,
    });

    await expect(store.sync()).resolves.toBe("unavailable");
    expect(relay.getAccountSettings).toHaveBeenCalledTimes(1);
  });

  it("drops uploaded writes even when a later delete cannot be sent", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    store.remove("all", "editor.minimap");
    relay.deleteAccountSetting.mockResolvedValueOnce(null);

    await store.sync();

    relay.putAccountSettings.mockClear();
    relay.deleteAccountSetting.mockResolvedValue(true);
    await store.sync();

    expect(relay.putAccountSettings).not.toHaveBeenCalled();
    expect(relay.deleteAccountSetting).toHaveBeenCalledWith("all", "editor.minimap", { writtenAt: expect.any(String), deviceId: "this-machine" });
  });

  // One user's theme appearing after another signs in is a leak, not a
  // convenience.
  it("discards the cache when the signed-in account changes", () => {
    makeStore().set("all", "appearance.theme", "dark");

    accountUserId = "user_grace";
    const afterSwitch = makeStore();
    expect(afterSwitch.get("all", "appearance.theme")).toBeUndefined();
  });

  it("ignores a cache file written for a different account", () => {
    makeStore().set("all", "appearance.theme", "dark");
    accountUserId = "user_grace";

    expect(makeStore().list()).toHaveLength(0);
  });

  it("accepts the new owner's first write after discarding a persisted foreign cache", () => {
    // The discard bumps the epoch to invalidate work captured before it. That
    // bump must not reject the very write that triggered the read: the first
    // API-key or secret write after an account switch has no retry path.
    makeStore().set("all", "appearance.theme", "dark");
    accountUserId = "user_grace";
    const reopened = makeStore();

    expect(reopened.set("all", "appearance.theme", "light")).toBe(true);
    expect(reopened.get("all", "appearance.theme")).toBe("light");
    expect(reopened.list().map((row) => row.value)).toEqual(["light"]);
  });

  it("does nothing at all when signed out", async () => {
    accountUserId = null;
    const store = makeStore();

    await store.sync();

    expect(relay.putAccountSettings).not.toHaveBeenCalled();
    expect(relay.getAccountSettings).not.toHaveBeenCalled();
  });

  it("drops signed-out mutations and logs each dropped operation once", () => {
    accountUserId = null;
    const logger = { info: vi.fn(), warn: vi.fn() };
    const store = makeStore({ logger });

    expect(store.set("all", "appearance.theme", "must-not-persist")).toBe(false);
    expect(store.remove("all", "appearance.theme")).toBe(false);

    expect(fs.existsSync(store.cachePathForTests())).toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenNthCalledWith(1, "account.settings_mutation_dropped", { reason: "signed_out" });
    expect(logger.warn).toHaveBeenNthCalledWith(2, "account.settings_mutation_dropped", { reason: "signed_out" });
  });

  it("rolls back an in-memory write when the cache file cannot be persisted", () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const store = makeStore({ logger });
    expect(store.set("all", "appearance.theme", "dark")).toBe(true);

    const cachePath = store.cachePathForTests();
    fs.rmSync(cachePath, { force: true });
    fs.mkdirSync(cachePath);

    expect(store.set("all", "appearance.theme", "light")).toBe(false);
    expect(store.get("all", "appearance.theme")).toBe("dark");
    expect(logger.warn).toHaveBeenCalledWith(
      "account.settings_cache_write_failed",
      expect.objectContaining({ error: expect.any(String) }),
    );
  });

  it("A1: rejects set and remove when the expected owner differs", () => {
    const store = makeStore();

    expect(store.set("all", "appearance.theme", "must-not-persist", {
      expectedAccountUserId: "user_grace",
    })).toBe(false);
    expect(store.remove("all", "appearance.theme", {
      expectedAccountUserId: "user_grace",
    })).toBe(false);

    expect(store.get("all", "appearance.theme")).toBeUndefined();
    expect(fs.existsSync(store.cachePathForTests())).toBe(false);
  });

  it("drops a mutation when the owner changes during its entry checks", () => {
    let reads = 0;
    const logger = { info: vi.fn(), warn: vi.fn() };
    const store = createAccountSettingsStore({
      adeDir,
      relay: relay as unknown as AccountSettingsRelay,
      getAccountUserId: () => {
        reads += 1;
        if (reads === 2) accountUserId = "user_grace";
        return accountUserId;
      },
      logger,
    });

    expect(store.set("all", "appearance.theme", "must-not-persist")).toBe(false);

    expect(fs.existsSync(store.cachePathForTests())).toBe(false);
    expect(store.get("all", "appearance.theme")).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("account.settings_mutation_dropped", { reason: "owner_changed" });
  });

  it("drops a mutation when the account changes while it is being queued", () => {
    let reads = 0;
    const logger = { info: vi.fn(), warn: vi.fn() };
    const store = makeStore({
      getAccountUserId: () => {
        reads += 1;
        if (reads === 4) accountUserId = "user_grace";
        return accountUserId;
      },
      logger,
    });

    store.set("all", "appearance.theme", "must-not-persist");

    expect(fs.existsSync(store.cachePathForTests())).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith("account.settings_mutation_dropped", { reason: "owner_changed" });
  });

  // The caller is a 30-second timer plus whatever a user action triggers, so
  // two overlapping syncs racing the cursor is a real scenario.
  it("runs one sync at a time", async () => {
    const store = makeStore();
    let resolveGet: (value: unknown) => void = () => {};
    relay.getAccountSettings.mockImplementation(() => new Promise((resolve) => {
      resolveGet = resolve;
    }));

    const first = store.sync();
    const second = store.sync();
    resolveGet({ settings: [], cursor: null, truncated: false });
    await Promise.all([first, second]);

    expect(relay.getAccountSettings).toHaveBeenCalledTimes(1);
  });

  it("advances the cursor so an idle account stops re-reading the same rows", async () => {
    const store = makeStore();
    relay.getAccountSettings.mockResolvedValueOnce({
      settings: [record("all", "chat.font-size", 16, "2026-09-16T00:00:00.000Z")],
      cursor: "2026-09-16T00:00:00.000Z",
      truncated: false,
    });
    await store.sync();

    await store.sync();
    expect(relay.getAccountSettings).toHaveBeenLastCalledWith({ since: "2026-09-16T00:00:00.000Z" });
  });

  describe("periodic sync driven by the relay's change marks", () => {
    const TICK = 30_000;
    let markUser = 0;
    let user = "";
    beforeEach(() => {
      vi.useFakeTimers();
      // Marks are process-wide per account; a fresh account per test keeps
      // one test's marks out of the next.
      markUser += 1;
      user = `user_marks_${markUser}`;
      accountUserId = user;
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("notifies every settings listener after persisting newly pulled rows", async () => {
      const store = makeStore();
      relay.getAccountSettings.mockResolvedValueOnce({
        settings: [record("all", "chat.font-size", 16, "2026-10-07T10:00:00.000Z")],
        cursor: "2026-10-07T10:00:00.000Z",
        truncated: false,
      });
      const onRemoteRowsApplied = vi.fn();
      const stop = store.startPeriodicSync(TICK, onRemoteRowsApplied);

      recordAccountChangeMarks(user, { settings: "2026-10-07T10:00:00.000Z", vault: null });
      await vi.advanceTimersByTimeAsync(0);

      expect(store.get("all", "chat.font-size")).toBe(16);
      expect(onRemoteRowsApplied).toHaveBeenCalledTimes(1);
      stop();
    });

    it("pulls when the mark moves, skips the network while it holds, and polls again once marks go stale", async () => {
      const store = makeStore();
      const stop = store.startPeriodicSync(TICK);

      // No marks yet: the timer polls exactly as before.
      await vi.advanceTimersByTimeAsync(TICK);
      expect(relay.getAccountSettings).toHaveBeenCalledTimes(1);

      // A mark that moved pulls at once, without waiting for the tick.
      recordAccountChangeMarks(user, { settings: "2026-10-07T10:00:00.000Z", vault: null });
      await vi.advanceTimersByTimeAsync(0);
      expect(relay.getAccountSettings).toHaveBeenCalledTimes(2);

      // The same mark on every heartbeat: ticks stay off the network.
      for (let beat = 0; beat < 3; beat += 1) {
        recordAccountChangeMarks(user, { settings: "2026-10-07T10:00:00.000Z", vault: "v-moved" });
        await vi.advanceTimersByTimeAsync(TICK);
      }
      expect(relay.getAccountSettings).toHaveBeenCalledTimes(2);

      // The mark moves again (another machine wrote a setting): pull now.
      recordAccountChangeMarks(user, { settings: "2026-10-07T10:05:00.000Z", vault: "v-moved" });
      await vi.advanceTimersByTimeAsync(0);
      expect(relay.getAccountSettings).toHaveBeenCalledTimes(3);

      // The heartbeat stops carrying marks: after the freshness window the
      // timer is back to polling every tick.
      await vi.advanceTimersByTimeAsync(4 * TICK);
      const pullsOnceStale = relay.getAccountSettings.mock.calls.length;
      await vi.advanceTimersByTimeAsync(2 * TICK);
      expect(relay.getAccountSettings).toHaveBeenCalledTimes(pullsOnceStale + 2);
      stop();
    });

    it("pulls on the next tick after the account switches away and back, even with an unchanged mark", async () => {
      const store = makeStore();
      const stop = store.startPeriodicSync(TICK);
      const mark = { settings: "2026-10-07T13:00:00.000Z", vault: null };
      recordAccountChangeMarks(user, mark);
      await vi.advanceTimersByTimeAsync(0);
      recordAccountChangeMarks(user, mark);
      await vi.advanceTimersByTimeAsync(TICK);
      const pullsWhileHeld = relay.getAccountSettings.mock.calls.length;
      expect(pullsWhileHeld).toBe(1);

      // Reading as another account empties the cache; reading as this one
      // again starts from an empty cache that has never been pulled.
      accountUserId = "user_someone_else";
      store.get("all", "appearance.theme");
      accountUserId = user;
      store.get("all", "appearance.theme");
      recordAccountChangeMarks(user, mark);
      await vi.advanceTimersByTimeAsync(TICK);

      expect(relay.getAccountSettings).toHaveBeenCalledTimes(pullsWhileHeld + 1);
      expect(relay.getAccountSettings).toHaveBeenLastCalledWith({ since: null });
      stop();
    });

    it.each([
      // Plain failure: 30 s, then 60 s, then 120 s between attempts.
      { label: "a failing relay", error: () => new Error("relay unavailable"), pulledAtTicks: [0, 1, 3] },
      // 429 (budget or rate limit): never sooner than 60 s.
      {
        label: "a rate-limited relay",
        error: () => new PushRelayRequestError("getAccountSettings", 429, "relay daily budget reached"),
        pulledAtTicks: [0, 2, 4],
      },
    ])("backs off $label instead of retrying every tick or heartbeat", async ({ error, pulledAtTicks }) => {
      relay.getAccountSettings.mockImplementation(async () => { throw error(); });
      const store = makeStore();
      const stop = store.startPeriodicSync(TICK);
      const mark = { settings: "2026-10-07T14:00:00.000Z", vault: null };
      const pulledAt: number[] = [];
      let seen = 0;
      recordAccountChangeMarks(user, mark);
      await vi.advanceTimersByTimeAsync(0);
      for (let tick = 0; tick <= 5; tick += 1) {
        if (tick > 0) {
          // The heartbeat keeps arriving with the same mark; it adds nothing.
          recordAccountChangeMarks(user, mark);
          await vi.advanceTimersByTimeAsync(TICK);
        }
        const calls = relay.getAccountSettings.mock.calls.length;
        if (calls > seen) pulledAt.push(tick);
        expect(calls - seen).toBeLessThanOrEqual(1);
        seen = calls;
      }
      expect(pulledAt).toEqual(pulledAtTicks);
      stop();
    });

    it("still uploads queued edits and runs a safety pull while marks hold", async () => {
      const store = makeStore();
      const stop = store.startPeriodicSync(TICK);
      recordAccountChangeMarks(user, { settings: "2026-10-07T11:00:00.000Z", vault: null });
      await vi.advanceTimersByTimeAsync(0);
      const pullsAfterFirstMark = relay.getAccountSettings.mock.calls.length;

      // A local edit is queued: the next tick uploads it even though no mark moved.
      store.set("all", "appearance.theme", "dark");
      recordAccountChangeMarks(user, { settings: "2026-10-07T11:00:00.000Z", vault: null });
      await vi.advanceTimersByTimeAsync(TICK);
      expect(relay.putAccountSettings).toHaveBeenCalledTimes(1);

      // Marks stay fresh and unchanged for five minutes: one safety pull still happens.
      const pullsBefore = relay.getAccountSettings.mock.calls.length;
      for (let beat = 0; beat < 10; beat += 1) {
        recordAccountChangeMarks(user, { settings: "2026-10-07T11:00:00.000Z", vault: null });
        await vi.advanceTimersByTimeAsync(TICK);
      }
      const safetyPulls = relay.getAccountSettings.mock.calls.length - pullsBefore;
      expect(pullsAfterFirstMark).toBeGreaterThan(0);
      expect(safetyPulls).toBeGreaterThanOrEqual(1);
      expect(safetyPulls).toBeLessThanOrEqual(2);
      stop();
    });
  });

  // Windows has no POSIX mode bits: `stat.mode` always reads 0666 there.
  it.skipIf(process.platform === "win32")("writes the cache with owner-only permissions", () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");

    const mode = fs.statSync(store.cachePathForTests()).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("treats an unreadable cache as cold rather than failing", () => {
    const store = makeStore();
    fs.writeFileSync(store.cachePathForTests(), "{ not json");

    const reopened = makeStore();
    expect(reopened.list()).toHaveLength(0);
    expect(() => reopened.set("all", "appearance.theme", "dark")).not.toThrow();
  });
  it("reads a key deleted on another machine as absent here too", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    relay.getAccountSettings.mockResolvedValueOnce({
      settings: [
        {
          ...record("all", "appearance.theme", undefined, "2026-09-17T00:00:00.000Z"),
          deleted: true,
          writerDeviceId: null,
        },
      ],
      cursor: null,
      truncated: false,
    });

    await store.sync();

    // Account-wide means a delete reaches every machine. The tombstone is kept
    // so this machine can tell it from a key it never had.
    expect(store.get("all", "appearance.theme")).toBeUndefined();
    expect(store.list("all")).toEqual([]);
  });
  it("keeps a setting deleted here deleted when a stale page arrives", async () => {
    const store = makeStore();
    store.set("all", "appearance.theme", "dark");
    await store.sync();
    store.remove("all", "appearance.theme");

    // The delete uploads, then a page from a cursor taken before it arrives.
    // With the row gone there is nothing for the stale copy to lose against,
    // and the setting comes back on the machine that deleted it.
    relay.getAccountSettings.mockResolvedValueOnce({
      settings: [record("all", "appearance.theme", "dark", "2026-09-15T00:00:00.000Z")],
      cursor: null,
      truncated: false,
    });
    await store.sync();

    expect(store.get("all", "appearance.theme")).toBeUndefined();
    expect(store.list("all")).toEqual([]);
  });
});
