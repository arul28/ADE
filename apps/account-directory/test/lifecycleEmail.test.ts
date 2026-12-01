import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleOwnerLifecycleRequest, isHeldOut } from "../src/lifecycleEmail/engine";
import { handleUnsubscribeRequest } from "../src/welcomeEmail";
import { sqliteD1 } from "./sqliteD1";

/**
 * The lifecycle email engine's guards, through the owner's route on the real
 * migrations: who may never get an email (opted out, deleted, internal,
 * already sent, over the frequency cap, held out), and that a dry run or a
 * campaign that is off sends nothing. Only the network is faked.
 */

const NOW = Date.UTC(2026, 11, 2, 15, 0, 0);
const DAY = 24 * 60 * 60_000;
const OWNER_TOKEN = "owner-token-for-test";

function environment(DB: D1Database) {
  return {
    DB,
    POSTHOG_PROJECT_TOKEN: "phc_public_project_token",
    RESEND_API_KEY: "re_test",
    CLERK_SECRET_KEY: "sk_test",
    CLOUD_CHAT_MASTER_KEY: "master-key-for-test-0123456789abcdef",
    BILLING_RETURN_ORIGIN: "https://account.ade-app.dev",
    CLOUD_OWNER_TOKEN: OWNER_TOKEN,
  };
}

const ownerCall = (env: ReturnType<typeof environment>, body: unknown, token = OWNER_TOKEN) =>
  handleOwnerLifecycleRequest(new Request("https://account.ade-app.dev/cloud/owner/lifecycle", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  }), env);

/** Fixture accounts, picked once: the first ids the campaign holds out and sends to. */
async function pickIds(prefix: string, heldOut: boolean, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; ids.length < count; index += 1) {
    const id = `user_${prefix}${index}`;
    if (await isHeldOut("winback", id) === heldOut) ids.push(id);
  }
  return ids;
}

describe("lifecycle email guards", () => {
  let resendTo: string[];
  let events: Array<{ event: string; variant: string }>;
  let clerk: Record<string, { status?: number; internal?: boolean }>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    resendTo = [];
    events = [];
    clerk = {};
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      if (String(url).startsWith("https://api.clerk.com/v1/users/")) {
        const account = decodeURIComponent(String(url).split("/").pop()!);
        if (clerk[account]?.status) return new Response("{}", { status: clerk[account]!.status });
        return Response.json({
          primary_email_address_id: "e1",
          email_addresses: [{ id: "e1", email_address: `${account}@example.com` }],
          private_metadata: clerk[account]?.internal ? { ade_internal: true } : {},
        });
      }
      if (String(url) === "https://api.resend.com/emails") {
        resendTo.push(String(JSON.parse(String(init.body)).to[0]).split("@")[0]!);
        return new Response("{}", { status: 200 });
      }
      if (String(url).includes("/i/v0/e/")) {
        const body = JSON.parse(String(init.body));
        events.push({ event: body.event, variant: body.properties.variant });
      }
      return Response.json({});
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("a dry run and an off campaign send nothing; confirm sends once, and only to accounts every guard passes", async () => {
    const data = sqliteD1();
    const env = environment(data.DB);
    const [ok, optedOut, categoryOut, gone, erased, team, welcomed, busy, welcoming] = await pickIds("a", false, 9);
    const [held] = await pickIds("h", true, 1);
    const all = [ok, optedOut, categoryOut, gone, erased, team, welcomed, busy, welcoming, held] as string[];
    data.exec("insert into email_opt_outs (user_id, opted_out_at) values (?, ?)", optedOut, NOW - DAY);
    data.exec("insert into email_category_opt_outs (user_id, category, opted_out_at) values (?, 'winback', ?)", categoryOut, NOW - DAY);
    data.exec("insert into account_erasures (user_id, deleted_at) values (?, ?)", erased, NOW - 60_000);
    clerk[gone!] = { status: 404 };
    clerk[team!] = { internal: true };
    // The day-2 welcome email a day ago: inside the 3-day cap.
    data.exec("insert into welcome_emails (user_id, signed_up_at, due_at, finished_at, outcome) values (?, ?, ?, ?, 'sent')", welcomed, NOW - 3 * DAY, NOW - 2 * DAY, NOW - DAY);
    // The welcome email being sent right now (claimed, not finished): counts too.
    data.exec("insert into welcome_emails (user_id, signed_up_at, due_at, claimed_at, attempts) values (?, ?, ?, ?, 1)", welcoming, NOW - DAY, NOW, NOW - 60_000);
    // Two other lifecycle emails this week, neither in the last 3 days: the 7-day cap of 2.
    data.exec("insert into lifecycle_email_log (user_id, campaign_id, occurrence, outcome, claimed_at, sent_at) values (?, 'weekly_digest', '2026-W47', 'sent', ?, ?)", busy, NOW - 6 * DAY, NOW - 6 * DAY);
    data.exec("insert into lifecycle_email_log (user_id, campaign_id, occurrence, outcome, claimed_at, sent_at) values (?, 'no_computer_day3', '', 'sent', ?, ?)", busy, NOW - 4 * DAY, NOW - 4 * DAY);
    const logBefore = data.rows("select * from lifecycle_email_log order by user_id, campaign_id");

    expect((await ownerCall(env, { action: "send", campaign: "winback", userIds: all }, "wrong")).status).toBe(401);

    // A dry run: what would happen, and nothing happens.
    const dry = await (await ownerCall(env, { action: "send", campaign: "winback", userIds: all })).json() as { dryRun: boolean; recipients: Array<{ userId: string; result: string; reason?: string }> };
    expect(dry.dryRun).toBe(true);
    const outcome = (list: typeof dry.recipients) => Object.fromEntries(list.map((entry) => [entry.userId, entry.reason ? `${entry.result}:${entry.reason}` : entry.result]));
    expect(outcome(dry.recipients)).toEqual({
      [ok!]: "would_send",
      [optedOut!]: "skipped:opted_out",
      [categoryOut!]: "skipped:category_opted_out",
      [gone!]: "skipped:deleted",
      [erased!]: "skipped:deleted",
      [team!]: "skipped:internal",
      [welcomed!]: "skipped:frequency_cap",
      [busy!]: "skipped:frequency_cap",
      [welcoming!]: "skipped:frequency_cap",
      [held!]: "would_hold_out",
    });
    expect(resendTo).toEqual([]);
    expect(events).toEqual([]);
    expect(data.rows("select * from lifecycle_email_log order by user_id, campaign_id")).toEqual(logBefore);

    // confirm with the campaign off: refused, nothing sent.
    expect((await ownerCall(env, { action: "send", campaign: "winback", userIds: all, confirm: true })).status).toBe(409);
    expect(resendTo).toEqual([]);

    expect((await ownerCall(env, { action: "set", campaign: "winback", enabled: true })).status).toBe(200);
    const sent = await (await ownerCall(env, { action: "send", campaign: "winback", userIds: all, confirm: true })).json() as typeof dry;
    expect(outcome(sent.recipients)).toMatchObject({ [ok!]: "sent", [held!]: "held_out", [welcomed!]: "skipped:frequency_cap", [busy!]: "skipped:frequency_cap" });
    expect(resendTo).toEqual([ok]);
    expect(events.sort((a, b) => a.variant.localeCompare(b.variant))).toEqual([
      { event: "ade_lifecycle_email_sent", variant: "held_out" },
      { event: "ade_lifecycle_email_sent", variant: "sent" },
    ]);
    // A deleted account gets no row written back.
    expect(data.rows("select user_id from lifecycle_email_log where user_id in (?, ?)", gone, erased)).toEqual([]);

    // The same list again: nobody gets it twice, the held-out account included.
    const again = await (await ownerCall(env, { action: "send", campaign: "winback", userIds: all, confirm: true })).json() as typeof dry;
    expect(outcome(again.recipients)).toMatchObject({ [ok!]: "skipped:already_sent", [held!]: "skipped:already_held_out" });
    expect(resendTo).toEqual([ok]);
  });

  it("the unsubscribe page stops one category or all tips, and the next send honours it", async () => {
    const data = sqliteD1();
    const env = environment(data.DB);
    const [first, second, third] = await pickIds("u", false, 3);
    await ownerCall(env, { action: "set", campaign: "winback", enabled: true });
    // Earlier campaigns wrote rows for these accounts (an unsubscribe needs one).
    for (const id of [first, second]) {
      data.exec("insert into lifecycle_email_log (user_id, campaign_id, occurrence, outcome, claimed_at, sent_at) values (?, 'weekly_digest', '2026-W40', 'sent', ?, ?)", id, NOW - 60 * DAY, NOW - 60 * DAY);
    }
    // The link of the email `third` gets carries its category.
    await ownerCall(env, { action: "send", campaign: "winback", userIds: [third], confirm: true });
    expect(resendTo).toEqual([third]);
    const { unsubscribeUrl } = await import("../src/welcomeEmail");
    const link = async (id: string) => unsubscribeUrl(env, "https://account.ade-app.dev", id, "winback");

    // "Stop come-back reminders" for `first`; a one-click POST (no scope) for `second` stops all tips.
    const categoryLink = new URL(await link(first!));
    categoryLink.searchParams.set("scope", "category");
    expect((await handleUnsubscribeRequest(new Request(categoryLink, { method: "POST" }), env)).status).toBe(200);
    expect((await handleUnsubscribeRequest(new Request(await link(second!), { method: "POST" }), env)).status).toBe(200);
    expect(data.rows("select user_id, category from email_category_opt_outs")).toEqual([{ user_id: first, category: "winback" }]);
    expect(data.rows("select user_id from email_opt_outs")).toEqual([{ user_id: second }]);

    const answer = await (await ownerCall(env, { action: "send", campaign: "winback", userIds: [first, second], confirm: true })).json() as { recipients: Array<{ result: string; reason?: string }> };
    expect(answer.recipients.map((entry) => entry.reason)).toEqual(["category_opted_out", "opted_out"]);
    expect(resendTo).toEqual([third]);
  });
});
