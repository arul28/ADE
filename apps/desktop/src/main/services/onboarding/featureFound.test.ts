import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { createFeatureFoundRecorder } from "./featureFound";

const NOW = Date.parse("2026-11-30T12:00:00Z");

/** The account settings store as the brain holds it: one map per account, `set` refused while signed out. */
function accountStore() {
  const rows = new Map<string, unknown>();
  let refuse = false;
  return {
    rows,
    refuseWrites(value: boolean) { refuse = value; },
    store: {
      get: (scope: string, key: string) => (scope === ACCOUNT_SCOPE_ALL ? rows.get(key) : undefined),
      set: vi.fn((scope: string, key: string, value: unknown) => {
        if (refuse || scope !== ACCOUNT_SCOPE_ALL) return false;
        rows.set(key, value);
        return true;
      }),
      list: () => [...rows].map(([key, value]) => ({ key, value })),
    },
  };
}

describe("createFeatureFoundRecorder", () => {
  it("files each find once, under this machine's own key, and only for the signed-in account", () => {
    const account = accountStore();
    let userId: string | null = null;
    const onFound = vi.fn();
    const record = createFeatureFoundRecorder({
      store: account.store,
      getDeviceId: () => "dev1",
      getAccountUserId: () => userId,
      onFound,
      now: () => NOW,
    });

    // Signed out: nothing is written, nothing is announced.
    record("lanes");
    expect(account.store.set).not.toHaveBeenCalled();

    userId = "user-a";
    // Another machine of the account already found PRs: no key for this machine.
    account.rows.set("features.found.m-dev2", { v: 1, found: { prs: NOW - 5_000 } });
    record("prs");
    expect(account.store.set).not.toHaveBeenCalled();

    // A refused write is not settled: the next use files it.
    account.refuseWrites(true);
    record("lanes");
    expect(onFound).not.toHaveBeenCalled();
    account.refuseWrites(false);
    record("lanes");
    record("lanes");
    expect(account.store.set).toHaveBeenCalledTimes(2);
    expect(onFound).toHaveBeenCalledTimes(1);
    expect(account.rows.get("features.found.m-dev1")).toEqual({ v: 1, found: { lanes: NOW } });
    // The other machine's key is never written.
    expect(account.rows.get("features.found.m-dev2")).toEqual({ v: 1, found: { prs: NOW - 5_000 } });

    // A different account starts fresh: what user-a found is not settled for user-b.
    userId = "user-b";
    account.rows.clear();
    record("lanes");
    expect(account.rows.get("features.found.m-dev1")).toEqual({ v: 1, found: { lanes: NOW } });
    expect(onFound).toHaveBeenCalledTimes(2);
  });
});
