/* @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import type { AdeAccountStatus } from "../../shared/types";

/**
 * Data read through another machine's copy belongs to the account it was read
 * under: on a sign-out or another account, every cache of it is dropped.
 */

function status(userId: string | null): AdeAccountStatus {
  return { signedIn: userId != null, userId, email: null, name: null, expiresAt: null, provider: null, imageUrl: null } as AdeAccountStatus;
}

describe("caches of another machine's data", () => {
  it.each([
    { name: "the first answer at launch drops nothing", steps: [status("user-a")], drops: 0 },
    { name: "another account drops every cache once", steps: [status("user-a"), status("user-b")], drops: 1 },
    { name: "a sign-out drops every cache", steps: [status("user-a"), status(null)], drops: 1 },
    { name: "the same account again drops nothing", steps: [status("user-a"), status("user-a")], drops: 0 },
  ])("$name", async ({ steps, drops }) => {
    vi.resetModules();
    const { publishAccountStatus } = await import("../lib/account");
    // The window follows the account status from load.
    (await import("./accountScopedStorage")).accountScope();
    const { registerAccountOwnedCache } = await import("./accountOwnedCaches");
    const first = vi.fn();
    const second = vi.fn();
    registerAccountOwnedCache("first", first);
    registerAccountOwnedCache("second", second);
    for (const step of steps) publishAccountStatus(step);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([drops, drops]);
  });

  it.each([
    { name: "a read stamped before the first answer counts for that first account", before: [], after: [status("user-a")], copy: "remote:t:p", owned: true },
    { name: "and not past a later change of account", before: [], after: [status("user-a"), status("user-b")], copy: "remote:t:p", owned: false },
    { name: "a read stamped under one account is not the next one's", before: [status("user-a")], after: [status("user-b")], copy: "remote:t:p", owned: false },
    { name: "a sign-out ends it too", before: [status("user-a")], after: [status(null)], copy: "remote:t:p", owned: false },
    { name: "the same account again keeps it", before: [status("user-a")], after: [status("user-a")], copy: "remote:t:p", owned: true },
    { name: "this computer's own copy is never another account's", before: [status("user-a")], after: [status("user-b")], copy: "local:/repo", owned: true },
  ])("$name", async ({ before, after, copy, owned }) => {
    vi.resetModules();
    const { publishAccountStatus } = await import("../lib/account");
    const { accountReadStamp, accountScope } = await import("./accountScopedStorage");
    const { isReadStillOwned } = await import("./accountOwnedCaches");
    // The window follows the account status from load.
    accountScope();
    for (const step of before) publishAccountStatus(step);
    const stamp = accountReadStamp();
    for (const step of after) publishAccountStatus(step);
    expect(isReadStillOwned(copy, stamp)).toBe(owned);
  });
});
