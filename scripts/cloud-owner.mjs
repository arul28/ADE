#!/usr/bin/env node
// The ADE Cloud account test tool and instant switches, from a terminal.
// Guide: docs/features/ade-cloud/account-test-tool.md. Routes:
// apps/account-directory/src/cloud/ownerAccounts.ts.
//
// Needs CLOUD_OWNER_TOKEN in the environment. Agents run it through ADE's
// secrets so the token is never printed:
//   ade secrets exec --env CLOUD_OWNER_TOKEN -- node scripts/cloud-owner.mjs show you@example.com
//
// Every change takes effect on the account's next read. No deploy.

const USAGE = `Usage: node scripts/cloud-owner.mjs <command> [args]

Accounts (an email, or a Clerk user id that starts with user_):
  show <account>                         the real plan, the test, what is in force, the change log
  act-as <account> <free|plus|pro|max>   the account acts as that plan (limits, hours, cards); Stripe untouched
  limits <account> [--computers N] [--credits N | --hours N]
                                         its own computer limit and monthly credits this period
                                         (the iPhone draws from them; none: clear it; no option: clear both).
                                         --credits: as the account's app shows them (under Pricing v3,
                                         Plus is 1,000). --hours: old units, one Medium-hour each
                                         (10 credits under Pricing v3: --hours 50 is 500 credits)
  phone <account> <on|off>               on the ADE Cloud iPhone's beta list, or off it; not a test
                                         (a tester picks their own provider in an ADE beta app)
  tester <account> <on|off>              on the sponsored testers list (ads switch "testers")
  mac <account> <on|off>                 on the DAEX Cloud Mac's testers list (switch mac_computers "testers");
                                         off stops their Macs and keeps the drives
  mac-testers                            the Mac's testers and the emails still waiting for an account
  mac-template [stable|beta] [--drive <name>] [--min-version <x.y.z>]
                                         a channel's Mac template drive and DAEX release ("" clears); no channel: both
  ad-format <account> <below_reply|above_prompt|inline|switch>
                                         where this account's sponsored cards show (switch: gravity_format's)
  free-models-meter <account> <slowed|paused|reset>
                                         puts its ADE Free Models no-cards meter at that line, to see the
                                         notices; its next card request in those chats resets it
  reset <account>                        back to the real plan: every test field cleared
  ads-reset <account> [free-models]      its ads choice as a new account's: no answer, the notice not delivered,
                                         no first proof, no open ads windows; free-models: its Free Models answer too

  Options for act-as and limits: --days N (how long the test lasts, default 7, at most 90),
  --note "why" (kept in the change log).

Switches:
  settings                               every switch, its deploy ceiling and what is in force
  set <key> <value> [--note "why"]       gravity_ads off|testers|all, gravity_live off|on,
                                         gravity_inference off|testers|all (ADE Free Models),
                                         free_models_fallback off|on|only (their paid fallback; only: it first),
                                         free_models_fallback_daily_usd 20|5|10|40|80 (all accounts a UTC day),
                                         free_models_fallback_account_daily_usd 5|1|2|10|20 (one account a UTC day),
                                         pricing_v3 off|testers|all (the ad price, credit scale 10),
                                         ad_discount_pct 0-50 in steps of 5 (start 20),
                                         ad_window_minutes 5|10|15|30|45|60|90|120|240|480|720|1440 (start 60),
                                         mac_computers off|testers|all, mac_idle_stop_minutes 5|3|10|15,
                                         gravity_format below_reply|above_prompt|inline|split,
                                         gravity_format_split 70-20-10|80-15-5|60-25-15|50-30-20|34-33-33
                                         (under the reply - inline - above the prompt box),
                                         gravity_timed_cards off|testers|all, gravity_routed_cards off|testers|all,
                                         gravity_timed_minutes 15|5|10|20|30|45|60, gravity_card_gap_minutes 5|2|3|10|15|30,
                                         gravity_active_minutes 5|2|3|10|15|30, gravity_card_daily 60|20|30|40|90|120,
                                         gravity_routed_daily 96|24|48|72|120|144|192
  ab [--days N]                          the sponsored formats' A/B scoreboard (default 14 days)
  ad-price [--days N]                    Pricing v3: ad income against what the ad price took off, by product (default 30 days)

Lifecycle emails (apps/account-directory/src/lifecycleEmail/; every campaign starts off):
  lifecycle-status                       every campaign, on or off, and its send log by outcome
  lifecycle-set <campaign> <on|off>      turns a campaign on or off (winback, no_computer_day3,
                                         weekly_digest, first_success_next_step, winback_whats_new)
  winback <recipients.csv> [--confirm]   the win-back email for the CSV's user_id column, 50 accounts a request.
                                         A dry run unless --confirm: answers what each account would get
                                         and sends nothing. --confirm needs: lifecycle-set winback on

Environment: CLOUD_OWNER_TOKEN (required), ADE_ACCOUNT_ORIGIN (default https://account.ade-app.dev).`;

const origin = (process.env.ADE_ACCOUNT_ORIGIN || "https://account.ade-app.dev").replace(/\/+$/, "");
// The owner token goes only over HTTPS, or plain HTTP to this machine (a local Worker).
{
  let url;
  try {
    url = new URL(origin);
  } catch {
    console.error(`ADE_ACCOUNT_ORIGIN is not a URL: ${origin}`);
    process.exit(1);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    console.error("ADE_ACCOUNT_ORIGIN must be https://, or http:// to localhost, so the owner token is never sent in the clear.");
    process.exit(1);
  }
}
const token = process.env.CLOUD_OWNER_TOKEN?.trim();

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** The options each command takes; any other is refused before a request goes. */
const COMMAND_OPTIONS = {
  "act-as": ["days", "note"],
  limits: ["computers", "credits", "hours", "days", "note"],
  set: ["note"],
  ab: ["days"],
  "ad-price": ["days"],
  "mac-template": ["drive", "min-version"],
  winback: ["confirm"],
};
/** Options that take no value. */
const FLAG_OPTIONS = new Set(["confirm"]);

function readOptions(command, args) {
  const allowed = COMMAND_OPTIONS[command] ?? [];
  const options = {};
  const rest = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      rest.push(arg);
      continue;
    }
    if (!allowed.includes(arg.slice(2))) fail(`${command ?? "This command"} takes no ${arg}.\n\n${USAGE}`);
    if (FLAG_OPTIONS.has(arg.slice(2))) {
      options[arg.slice(2)] = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) fail(`${arg} needs a value.\n\n${USAGE}`);
    options[arg.slice(2)] = value;
    index += 1;
  }
  return { options, rest };
}

function whole(name, value) {
  if (value === undefined) return undefined;
  if (value === "none" || value === "null") return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) fail(`--${name} is a whole number, or none.`);
  return number;
}

const accountRef = (value) => {
  if (!value) fail(`Name an account.\n\n${USAGE}`);
  return value.includes("@") ? { email: value } : { userId: value };
};

async function call(path, body) {
  if (!token) fail("CLOUD_OWNER_TOKEN is not set. Run it as: ade secrets exec --env CLOUD_OWNER_TOKEN -- node scripts/cloud-owner.mjs …");
  const response = await fetch(`${origin}/cloud/owner/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (!response.ok) fail(`${response.status}: ${typeof parsed === "object" ? parsed?.error?.message ?? text : text}`);
  return parsed;
}

const when = (ms) => (ms ? new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "never");

const count = (value) => Number(value).toLocaleString("en-US");

function printAccount({ account, warnings = [] }) {
  // Credits in the scale the account's DAEX app shows (10 under Pricing v3); an older server answers old units only.
  const scale = account.creditScale ?? 1;
  const credits = (part, key) => count(part[key === "used" ? "usedCredits" : "credits"] ?? part[key === "used" ? "usedHours" : "hours"]);
  const lines = [
    `${account.email ?? account.userId} (${account.userId})`,
    `  Credits:    ${scale > 1 ? `Pricing v3 scale (x${scale}), as a current DAEX app shows them; an app before Pricing v3 shows a tenth` : "the old scale (Pricing v3 doesn't reach this account)"}`,
    `  Real plan:  ${account.real.plan} · ${account.real.computers} computers · ${credits(account.real)} credits this period · Stripe ${account.real.stripeStatus ?? "none"}`,
    account.test
      ? `  Test:       ${[account.test.plan && `acts as ${account.test.plan}`, account.test.computers != null && `${account.test.computers} computers`, account.test.hours != null && `${credits(account.test)} credits`].filter(Boolean).join(" · ")} · ends ${when(account.test.until)}${account.test.note ? ` · "${account.test.note}"` : ""}`
      : "  Test:       none",
    `  iPhone:     ${account.phone.access}${account.phone.listed ? ` · beta list (provider: ${account.phone.listed})` : " · not on the beta list"} · ${account.phone.usedMinutes} minutes used, from credits (about ${account.phone.minutesLeft} left)`,
    `  In force:   ${account.inForce.plan} · ${account.inForce.computers} computers · ${credits(account.inForce)} credits (${credits(account.inForce, "used")} used) · Small ${account.inForce.smallUsesHours ? "uses credits" : "unlimited"}`,
    `  Sponsored:  switch ${account.sponsored.mode} · ${account.sponsored.tester ? "on the testers list" : "not a tester"} · answer ${account.sponsored.consent ?? "never asked"} · format ${account.sponsored.format ?? "the switch's"}`,
  ];
  // An older server answers no `freeModels`.
  if (account.freeModels) {
    const fm = account.freeModels;
    lines.push(`  Free models: switch ${fm.mode} · ${fm.locked ? `locked (${fm.locked})` : "unlocked"} · ${fm.throttle ?? "running"} · ${fm.callsSinceCard} calls, ${fm.inputTokensSinceCard} input tokens since the last card request`);
  }
  if (account.log.length) {
    lines.push("  Changes:");
    for (const row of account.log) lines.push(`    ${when(row.at)}  ${row.action}  ${JSON.stringify(row.detail)}`);
  }
  for (const warning of warnings) lines.push(`  WARNING:    ${warning}`);
  console.log(lines.join("\n"));
}

function printSettings({ settings, ceilings, inForce }) {
  for (const key of Object.keys(settings)) {
    const ceiling = ceilings[key] ? ` (deploy ceiling ${ceilings[key]})` : "";
    console.log(`${key.padEnd(22)} set ${String(settings[key]).padEnd(8)} in force ${inForce[key]}${ceiling}`);
  }
}

const [command, ...args] = process.argv.slice(2);
const { options, rest } = readOptions(command, args);
const test = () => ({ ...(options.days ? { days: whole("days", options.days) } : {}), ...(options.note ? { note: options.note } : {}) });

switch (command) {
  case "show":
    printAccount(await call("account", accountRef(rest[0])));
    break;
  case "act-as": {
    const plan = rest[1];
    if (!["free", "plus", "pro", "max"].includes(plan)) fail(`act-as takes free, plus, pro or max.\n\n${USAGE}`);
    printAccount(await call("account", { ...accountRef(rest[0]), plan, ...test() }));
    break;
  }
  case "limits": {
    const computers = whole("computers", options.computers);
    const hours = whole("hours", options.hours);
    const credits = whole("credits", options.credits);
    if (hours !== undefined && credits !== undefined) fail(`limits takes --credits or --hours, not both.\n\n${USAGE}`);
    const given = computers !== undefined || hours !== undefined || credits !== undefined;
    printAccount(await call("account", {
      ...accountRef(rest[0]),
      computers: given ? computers : null,
      // Credits as the app shows them, or old units; no option clears the test's credits.
      ...(credits !== undefined ? { credits } : { hours: given ? hours : null }),
      ...test(),
    }));
    break;
  }
  case "phone": {
    if (!["on", "off"].includes(rest[1])) fail(`phone takes on or off.\n\n${USAGE}`);
    printAccount(await call("account", { ...accountRef(rest[0]), phone: rest[1] }));
    break;
  }
  case "ad-format": {
    const formats = ["below_reply", "above_prompt", "inline", "switch"];
    if (!formats.includes(rest[1])) fail(`ad-format takes ${formats.join(", ")}.\n\n${USAGE}`);
    printAccount(await call("account", { ...accountRef(rest[0]), adFormat: rest[1] === "switch" ? null : rest[1] }));
    break;
  }
  case "free-models-meter": {
    if (!["slowed", "paused", "reset"].includes(rest[1])) fail(`free-models-meter takes slowed, paused or reset.\n\n${USAGE}`);
    printAccount(await call("account", { ...accountRef(rest[0]), freeModelsMeter: rest[1] }));
    break;
  }
  case "tester": {
    if (rest[1] !== "on" && rest[1] !== "off") fail(`tester takes on or off.\n\n${USAGE}`);
    printAccount(await call("account", { ...accountRef(rest[0]), tester: rest[1] === "on" }));
    break;
  }
  case "mac": {
    if (rest[1] !== "on" && rest[1] !== "off") fail(`mac takes on or off.\n\n${USAGE}`);
    console.log(JSON.stringify(await call("mac-testers", { ...accountRef(rest[0]), enabled: rest[1] === "on" }), null, 2));
    break;
  }
  case "mac-template": {
    const change = rest[0] ? { channel: rest[0], ...(options.drive !== undefined ? { drive: options.drive } : {}), ...(options["min-version"] !== undefined ? { minVersion: options["min-version"] } : {}) } : {};
    const answer = await call("mac-template", change);
    console.table(Object.entries(answer.channels).map(([channel, value]) => ({ channel, drive: value.drive ?? "-", "min version": value.minVersion ?? "-" })));
    break;
  }
  case "mac-testers": {
    const list = await call("mac-testers", {});
    console.log(`Switch mac_computers in force: ${list.mode}`);
    console.table(list.users.map((user) => ({ user: user.user_id, email: user.email ?? "-", added: new Date(user.added_at).toISOString() })));
    if (list.pending.length) console.table(list.pending.map((entry) => ({ waiting: entry.email, added: new Date(entry.added_at).toISOString() })));
    break;
  }
  case "reset":
    printAccount(await call("account", { ...accountRef(rest[0]), reset: true }));
    break;
  case "ads-reset": {
    if (rest[1] !== undefined && rest[1] !== "free-models") fail(`ads-reset takes only free-models after the account.\n\n${USAGE}`);
    printAccount(await call("account", { ...accountRef(rest[0]), adsReset: rest[1] === "free-models" ? "ads_and_free_models" : "ads" }));
    break;
  }
  case "settings":
    printSettings(await call("settings", {}));
    break;
  case "ad-price": {
    const days = options.days === undefined ? undefined : Number(options.days);
    if (days !== undefined && !Number.isInteger(days)) fail("--days is a whole number.");
    const report = await call("ad-price", days === undefined ? {} : { days });
    const money = (micros) => (micros == null ? "-" : `$${(micros / 1_000_000).toFixed(2)}`);
    console.log(`pricing_v3 ${report.mode} · ${report.discountPct}% off · window ${report.windowMinutes} min · last ${report.days} days (since ${report.since}) · ad income ${money(report.incomeMicros)}`);
    console.table(report.products.map((row) => ({
      product: row.product,
      replies: row.replies,
      messages: row.messages,
      "ad hours": row.adHours ?? "-",
      "full hours": row.fullHours ?? "-",
      "credits off": row.discountMilli / 100,
      "discount worth": money(row.discountMicros),
      "ad income (share)": money(row.incomeMicros),
    })));
    break;
  }
  case "ab": {
    const days = options.days === undefined ? undefined : Number(options.days);
    if (days !== undefined && !Number.isInteger(days)) fail("--days is a whole number.");
    const report = await call("ab", days === undefined ? {} : { days });
    const pct = (value) => (value == null ? "-" : `${(value * 100).toFixed(1)}%`);
    console.log(`Format switch: ${report.format} · split ${report.split} (under the reply - inline - above the prompt box) · last ${report.days} days (since ${report.since})`);
    console.table(report.arms.map((arm) => ({
      format: arm.name,
      weight: `${arm.weight}%`,
      accounts: arm.accounts,
      "said yes": arm.granted,
      "said no": arm.declined,
      asked: arm.requests,
      filled: arm.fills,
      "fill rate": pct(arm.fillRate),
      "2nd asked": arm.retries ?? 0,
      "2nd filled": arm.retryFills ?? 0,
      hidden: arm.hides,
      "hidden/card": pct(arm.hidesPerCard),
      views: arm.gravity?.impressions ?? "-",
      clicks: arm.gravity?.clicks ?? "-",
      CTR: pct(arm.gravity?.ctr),
      revenue: arm.gravity ? `$${arm.gravity.revenue.toFixed(2)}` : "-",
    })));
    if (!report.gravityReadable) console.log("Gravity's placement report couldn't be read: views, clicks and revenue are missing.");
    break;
  }
  case "lifecycle-status": {
    const status = await call("lifecycle", { action: "status" });
    console.log(`Sender: ${status.sender}`);
    console.table(status.campaigns.map((campaign) => ({
      campaign: campaign.id,
      category: campaign.category,
      trigger: campaign.trigger,
      on: campaign.enabled ? "on" : "off",
      log: Object.entries(campaign.rows).map(([outcome, rows]) => `${outcome} ${rows}`).join(", ") || "-",
    })));
    break;
  }
  case "lifecycle-set": {
    if (!rest[0] || !["on", "off"].includes(rest[1])) fail(`lifecycle-set takes a campaign and on or off.\n\n${USAGE}`);
    console.log(JSON.stringify(await call("lifecycle", { action: "set", campaign: rest[0], enabled: rest[1] === "on" })));
    break;
  }
  case "winback": {
    if (!rest[0]) fail(`winback takes the recipients CSV.\n\n${USAGE}`);
    const { readFileSync } = await import("node:fs");
    const [header = "", ...lines] = readFileSync(rest[0], "utf8").split(/\r?\n/).filter(Boolean);
    const column = header.split(",").indexOf("user_id");
    if (column < 0) fail("The CSV has no user_id column.");
    // Clerk ids are letters, digits and _, so the column is never quoted.
    const userIds = [...new Set(lines.map((line) => line.split(",")[column]?.trim()).filter((id) => /^user_[A-Za-z0-9]+$/.test(id ?? "")))];
    const confirm = options.confirm === true;
    console.log(`${confirm ? "SENDING" : "Dry run (nothing is sent)"}: ${userIds.length} accounts`);
    const totals = {};
    for (let index = 0; index < userIds.length; index += 50) {
      const answer = await call("lifecycle", { action: "send", campaign: "winback", userIds: userIds.slice(index, index + 50), confirm });
      if (index === 0) console.log(`Campaign ${answer.enabled ? "on" : "off"} · sender ${answer.sender}`);
      for (const recipient of answer.recipients) console.log(`  ${recipient.userId}  ${recipient.result}${recipient.reason ? ` (${recipient.reason})` : ""}`);
      for (const [key, value] of Object.entries(answer.summary)) totals[key] = (totals[key] ?? 0) + value;
    }
    console.table(Object.entries(totals).map(([outcome, accounts]) => ({ outcome, accounts })));
    break;
  }
  case "set":
    if (!rest[0] || !rest[1]) fail(`set takes a key and a value.\n\n${USAGE}`);
    printSettings(await call("settings", { key: rest[0], value: rest[1], ...(options.note ? { note: options.note } : {}) }));
    break;
  default:
    console.log(USAGE);
    process.exit(command ? 1 : 0);
}
