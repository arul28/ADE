import { describe, expect, it } from "vitest";
import { CLOUD_MAC_WAKE_LEAD_MS, CLOUD_WAKE_LEAD_MS, handleCloudWakeRequest, runCloudWakes, type CloudWakeEnv, type MacTimedWakeOutcome } from "../src/cloudWake";
import { ISSUER, jwksEndpoint, mintToken, OAUTH_CLIENT_ID } from "./jwks";
import { sqliteD1 } from "./sqliteD1";

/**
 * Timed wakes: a sleeping cloud machine's next timer is held here and the
 * cron wakes it before it is due. What a caller depends on: the machine is
 * woken once, ahead of its time, and never later; a newer time it sent wins;
 * the cron only ever requests a cloud machine address; and a Mac, which has
 * no address, is started through the provider early enough for its boot.
 * Runs the migrations' real SQL on SQLite.
 */

const NOW = Date.UTC(2026, 10, 5, 12, 0, 0);
const URL_ = "https://directory.test/cloud/wake";
const WAKE = "https://wake-abc123.agent37.app";
const MAC = `mac${"0123456789abcdef".repeat(2)}`;
const GIVE_UP_AFTER_MS = 30 * 60_000;

function env(): CloudWakeEnv {
  return { CLERK_JWKS_URL: jwksEndpoint(), CLERK_ISSUER: ISSUER, CLERK_OAUTH_CLIENT_ID: OAUTH_CLIENT_ID, DB: sqliteD1().DB } as CloudWakeEnv;
}

async function seedComputer(target: CloudWakeEnv, instanceId: string, kind: "linux" | "mac", status = "stopped", userId = "user_1"): Promise<void> {
  await target.DB.prepare(`
    insert into cloud_computers (instance_id, user_id, type, cpu, memory_gb, disk_gb, multiplier_milli, status, status_changed_at, created_at, provider, os)
    values (?, ?, ?, 2, 4, 4, 1000, ?, ?, ?, ?, ?)
  `).bind(instanceId, userId, kind === "mac" ? "mac" : "default", status, NOW, NOW, kind === "mac" ? "nomac" : null, kind === "mac" ? "mac" : null).run();
}

const wakeRows = (target: CloudWakeEnv) => target.DB.prepare("select instance_id, wake_url, wake_at from cloud_wakes order by instance_id").all().then((rows) => rows.results);
const timedWakeLog = (target: CloudWakeEnv) => target.DB.prepare("select instance_id, reason from cloud_power_log where action = 'timed_wake' order by created_at").all().then((rows) => rows.results);
const noFetch = (async () => { throw new Error("a Mac has no address to request"); }) as unknown as typeof fetch;

async function send(target: CloudWakeEnv, method: "PUT" | "DELETE", body: unknown, sub = "user_1"): Promise<Response> {
  return handleCloudWakeRequest(new Request(URL_, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${await mintToken({ sub })}` },
    body: JSON.stringify(body),
  }), target, NOW);
}

describe("cloud timed wakes", () => {
  it("wakes a machine once, ahead of its timer, with the latest time it sent", async () => {
    const target = env();
    const requested: string[] = [];
    const fetchImpl = (async (url: string) => {
      requested.push(String(url));
      return new Response(null, { status: 502 });
    }) as unknown as typeof fetch;

    expect((await send(target, "PUT", { instanceId: "abcde12345", url: WAKE, at: NOW + 60 * 60_000 })).status).toBe(200);
    // The machine moved its timer earlier before sleeping again: that one counts.
    expect((await send(target, "PUT", { instanceId: "abcde12345", url: WAKE, at: NOW + 30 * 60_000 })).status).toBe(200);

    expect(await runCloudWakes(target, { now: NOW + 30 * 60_000 - CLOUD_WAKE_LEAD_MS - 60_000, fetchImpl })).toEqual({ woken: 0, failed: 0 });
    expect(await runCloudWakes(target, { now: NOW + 30 * 60_000 - CLOUD_WAKE_LEAD_MS, fetchImpl })).toEqual({ woken: 1, failed: 0 });
    // Woken once: the old hour-out time was replaced, not kept beside it.
    expect(await runCloudWakes(target, { now: NOW + 2 * 60 * 60_000, fetchImpl })).toEqual({ woken: 0, failed: 0 });
    expect(requested).toEqual([WAKE]);
  });

  it("forgets a cleared timer, and keeps one account's machine apart from another's", async () => {
    const target = env();
    const requested: string[] = [];
    const fetchImpl = (async (url: string) => {
      requested.push(String(url));
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    await send(target, "PUT", { instanceId: "abcde12345", url: WAKE, at: NOW + 10 * 60_000 });
    await send(target, "PUT", { instanceId: "abcde12345", url: "https://wake-other.agent37.app", at: NOW + 10 * 60_000 }, "user_2");
    // Another account clearing the same machine id leaves this account's row alone.
    await send(target, "DELETE", { instanceId: "abcde12345" }, "user_2");
    expect(await runCloudWakes(target, { now: NOW + 10 * 60_000, fetchImpl })).toEqual({ woken: 1, failed: 0 });
    expect(requested).toEqual([WAKE]);
  });

  it.each([
    ["an address that isn't an ADE Cloud machine", { instanceId: "abcde12345", url: "https://evil.example.com", at: NOW + 60_000 }],
    ["an ADE Cloud address with a path", { instanceId: "abcde12345", url: `${WAKE}/admin`, at: NOW + 60_000 }],
    ["plain http", { instanceId: "abcde12345", url: "http://wake-abc123.agent37.app", at: NOW + 60_000 }],
    ["a malformed machine id", { instanceId: "../x", url: WAKE, at: NOW + 60_000 }],
    ["a time months away", { instanceId: "abcde12345", url: WAKE, at: NOW + 90 * 24 * 60 * 60_000 }],
    ["a Linux computer with no address", { instanceId: "abcde12345", at: NOW + 60_000 }],
    ["a Linux computer with an empty address", { instanceId: "abcde12345", url: "", at: NOW + 60_000 }],
    ["an address that isn't text", { instanceId: "abcde12345", url: 5, at: NOW + 60_000 }],
    ["a Mac with an address", { instanceId: MAC, url: WAKE, at: NOW + 60_000 }],
    ["no address for a Mac of another account", { instanceId: `mac${"f".repeat(32)}`, at: NOW + 60_000 }],
  ])("refuses %s", async (_label, body) => {
    const target = env();
    await seedComputer(target, "abcde12345", "linux");
    await seedComputer(target, MAC, "mac");
    await seedComputer(target, `mac${"f".repeat(32)}`, "mac", "stopped", "user_2");
    expect((await send(target, "PUT", body)).status).toBe(400);
    const requested: string[] = [];
    await runCloudWakes(target, {
      now: NOW + 365 * 24 * 60 * 60_000,
      fetchImpl: (async (url: string) => { requested.push(String(url)); return new Response(null); }) as unknown as typeof fetch,
    });
    expect(requested).toEqual([]);
  });

  it("an account at the awake cap (a reservation being made counts) waits without holding back another account's wake", async () => {
    const target = env();
    const run = (sql: string, ...params: unknown[]) => target.DB.prepare(sql).bind(...params).run();
    const computerSql = "insert into cloud_computers (instance_id, user_id, type, cpu, memory_gb, disk_gb, multiplier_milli, status, status_changed_at, created_at) values (?, 'user_1', 'default', 2, 4, 4, 1000, ?, ?, ?)";
    // 24 awake and one being made: user_1 is at the cap of 25.
    for (let index = 0; index < 25; index += 1) await run(computerSql, `awake${String(index).padStart(5, "0")}`, index === 0 ? "provisioning" : "running", NOW, NOW);
    // More of its sleeping computers due than one tick reads, all due before user_2's.
    for (let index = 0; index < 100; index += 1) {
      await run("insert into cloud_wakes (user_id, instance_id, wake_url, wake_at, updated_at) values ('user_1', ?, ?, ?, ?)", `sleep${String(index).padStart(5, "0")}`, `https://sleep-${index}.agent37.app`, NOW - 10 * 60_000, NOW);
    }
    await run("insert into cloud_wakes (user_id, instance_id, wake_url, wake_at, updated_at) values ('user_2', 'abcde12345', ?, ?, ?)", WAKE, NOW, NOW);
    // A Mac of the account at the cap waits as well: its start is never asked for.
    await run("insert into cloud_wakes (user_id, instance_id, wake_url, wake_at, updated_at) values ('user_1', ?, '', ?, ?)", MAC, NOW - 10 * 60_000, NOW);
    const requested: string[] = [];
    const fetchImpl = (async (url: string) => {
      requested.push(String(url));
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const macStarts: string[] = [];

    expect(await runCloudWakes(target, { now: NOW, fetchImpl, wakeMac: async (row) => { macStarts.push(row.instance_id); return "woken"; } })).toEqual({ woken: 1, failed: 0 });
    expect(requested).toEqual([WAKE]);
    expect(macStarts).toEqual([]);
  });

  it("refuses a caller without an account bearer", async () => {
    const response = await handleCloudWakeRequest(new Request(URL_, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instanceId: "abcde12345", url: WAKE, at: NOW + 60_000 }),
    }), env(), NOW);
    expect(response.status).toBe(401);
  });

  it("starts a Mac, which sends no address, through the provider four minutes ahead, once", async () => {
    const target = env();
    await seedComputer(target, MAC, "mac");
    const at = NOW + 30 * 60_000;
    const put = await send(target, "PUT", { instanceId: MAC, at });
    expect(put.status).toBe(200);
    // The machine reads when it will be woken: a Mac's boot needs the longer lead.
    expect(await put.json()).toEqual({ ok: true, wakeAt: at - CLOUD_MAC_WAKE_LEAD_MS });
    expect(CLOUD_MAC_WAKE_LEAD_MS).toBeGreaterThan(CLOUD_WAKE_LEAD_MS);
    const starts: Array<[string, string, number]> = [];
    const wakeMac = async (row: { user_id: string; instance_id: string }, now: number): Promise<MacTimedWakeOutcome> => {
      starts.push([row.user_id, row.instance_id, now]);
      return "woken";
    };

    // Inside a Linux computer's lead but not yet in a Mac's: nothing.
    expect(await runCloudWakes(target, { now: at - CLOUD_MAC_WAKE_LEAD_MS - 60_000, fetchImpl: noFetch, wakeMac })).toEqual({ woken: 0, failed: 0 });
    expect(await runCloudWakes(target, { now: at - CLOUD_MAC_WAKE_LEAD_MS, fetchImpl: noFetch, wakeMac })).toEqual({ woken: 1, failed: 0 });
    expect(starts).toEqual([["user_1", MAC, at - CLOUD_MAC_WAKE_LEAD_MS]]);
    // Woken once: the row went, and the power log says why.
    expect(await runCloudWakes(target, { now: at, fetchImpl: noFetch, wakeMac })).toEqual({ woken: 0, failed: 0 });
    expect(starts).toHaveLength(1);
    expect(await wakeRows(target)).toEqual([]);
    expect(await timedWakeLog(target)).toEqual([{ instance_id: MAC, reason: "woke" }]);
  });

  it("a Linux computer still waits for its own two-minute lead beside a Mac", async () => {
    const target = env();
    await seedComputer(target, "abcde12345", "linux", "sleeping");
    const at = NOW + 30 * 60_000;
    expect(await (await send(target, "PUT", { instanceId: "abcde12345", url: WAKE, at })).json()).toEqual({ ok: true, wakeAt: at - CLOUD_WAKE_LEAD_MS });
    const requested: string[] = [];
    const fetchImpl = (async (url: string) => { requested.push(String(url)); return new Response(null, { status: 200 }); }) as unknown as typeof fetch;
    const wakeMac = async () => { throw new Error("not a Mac"); };
    expect(await runCloudWakes(target, { now: at - CLOUD_MAC_WAKE_LEAD_MS, fetchImpl, wakeMac })).toEqual({ woken: 0, failed: 0 });
    expect(await runCloudWakes(target, { now: at - CLOUD_WAKE_LEAD_MS, fetchImpl, wakeMac })).toEqual({ woken: 1, failed: 0 });
    expect(requested).toEqual([WAKE]);
  });

  // What the Mac's start answered decides whether a later tick tries again.
  it.each<[string, MacTimedWakeOutcome | "throws", { woken: number; failed: number }, string | null]>([
    ["already running: nothing to do, settled", "awake", { woken: 0, failed: 0 }, "awake"],
    ["no credits: a later tick can't do better, dropped", "refused:out_of_hours", { woken: 0, failed: 1 }, "gave_up_refused"],
    ["the Mac switch hides it: dropped", "refused:computer_unavailable", { woken: 0, failed: 1 }, "gave_up_refused"],
    ["the computer is gone: dropped", "gone", { woken: 0, failed: 1 }, "gave_up_unreachable"],
    ["NoMac failed: tried again", "failed", { woken: 0, failed: 1 }, null],
    ["the start threw: tried again", "throws", { woken: 0, failed: 1 }, null],
    ["the account is at the awake cap: tried again", "refused:too_many_awake", { woken: 0, failed: 1 }, null],
  ])("a Mac's timed wake that answers %s", async (_label, answer, firstTick, settled) => {
    const target = env();
    await seedComputer(target, MAC, "mac");
    const at = NOW + 10 * 60_000;
    expect((await send(target, "PUT", { instanceId: MAC, url: null, at })).status).toBe(200);
    let starts = 0;
    const wakeMac = async () => {
      starts += 1;
      if (answer === "throws") throw new Error("NoMac answered 500");
      return answer;
    };
    expect(await runCloudWakes(target, { now: at, fetchImpl: noFetch, wakeMac })).toEqual(firstTick);
    if (settled) {
      expect(await wakeRows(target)).toEqual([]);
      expect(await timedWakeLog(target)).toEqual([{ instance_id: MAC, reason: settled }]);
      return;
    }
    // Kept and tried each minute, then given up on once its time is long past.
    expect(await wakeRows(target)).toEqual([{ instance_id: MAC, wake_url: "", wake_at: at }]);
    await runCloudWakes(target, { now: at + 60_000, fetchImpl: noFetch, wakeMac });
    expect(starts).toBe(2);
    await runCloudWakes(target, { now: at + GIVE_UP_AFTER_MS + 60_000, fetchImpl: noFetch, wakeMac });
    expect(await wakeRows(target)).toEqual([]);
    expect(await timedWakeLog(target)).toEqual([{ instance_id: MAC, reason: answer === "refused:too_many_awake" ? "gave_up_capped" : "gave_up_unreachable" }]);
  });

  it("a Mac's timed wake with no start to call waits, then is given up on", async () => {
    const target = env();
    await seedComputer(target, MAC, "mac");
    const at = NOW + 10 * 60_000;
    await send(target, "PUT", { instanceId: MAC, at });
    expect(await runCloudWakes(target, { now: at, fetchImpl: noFetch })).toEqual({ woken: 0, failed: 1 });
    expect(await wakeRows(target)).toHaveLength(1);
    // Cleared by the machine: gone, never started.
    expect((await send(target, "DELETE", { instanceId: MAC })).status).toBe(200);
    expect(await wakeRows(target)).toEqual([]);
  });
});
