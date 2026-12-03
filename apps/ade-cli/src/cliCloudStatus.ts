/**
 * `ade cloud status --text`: whether a new lane can start, the plan, credits,
 * computers, agents, each lane and the sizes (Pricing v2: unlimited Small
 * computers, computers per plan, credits as time on each size, no plan disk).
 *
 * Split from `cli.ts`, which keeps the formatter switch. The import cycle rule
 * of `cliMacDesktopFormat.ts` applies to `./cli`:
 *
 *   NEITHER FILE MAY USE THE OTHER'S IMPORTS AS A VALUE AT MODULE SCOPE.
 */
import { formatCloudHoursRate } from "../../desktop/src/shared/adeCloud";
import { CLOUD_CREDIT_WORDS, cloudUnitWords, type CloudUnitWords } from "../../desktop/src/shared/cloudUnitWords";
import { isRecord } from "./cli";
import { BRAND } from "../../desktop/src/shared/brand";

/**
 * A shown balance or used amount, rounded down as the desktop writes it
 * (`formatCloudHours`): to the tenth (299.8 left reads 299.8, never 300), or
 * Pricing v3's whole credits (`whole`).
 */
function shownAmount(value: number, whole: boolean): number {
  const safe = Math.max(0, value);
  return whole ? Math.floor(safe + 1e-9) : Math.floor(safe * 10 + 1e-9) / 10;
}

/** `shownAmount` as text ("12.5", "1,250"), "—" when unknown. */
function cloudHoursText(value: unknown, whole = false): string {
  return typeof value === "number" && Number.isFinite(value)
    ? shownAmount(value, whole).toLocaleString("en-US", { maximumFractionDigits: 1 })
    : "—";
}

/** Shown credits from `cloud.status` units (Medium-hours) at `scale`, the number `--text` prints. */
function cloudStatusCredits(units: unknown, scale: number): number | null {
  return typeof units === "number" && Number.isFinite(units) ? shownAmount(units * scale, scale !== 1) : null;
}

/** A rate in shown credits: exact, never rounded down (as `words.count` writes rates). */
function cloudStatusRate(units: unknown, scale: number): number | null {
  if (typeof units !== "number" || !Number.isFinite(units)) return null;
  return Math.round(units * scale * 1000) / 1000;
}

/**
 * `daex cloud status --json`: the same payload, with the credit numbers
 * `--text` prints added to `credits`. The raw `hours`, `credits.iphonePerMinute`,
 * `mac.ratePerMinute` and `sizes[].hoursRate` are Medium-hour units (one is
 * `scale` credits under Pricing v3), and an agent reading them as credits was
 * off by ten. Every existing field is left as it is.
 */
export function withCloudStatusCredits(value: unknown): unknown {
  if (isRecord(value) && isRecord(value.result)) {
    const result = withCloudStatusCredits(value.result);
    return result === value.result ? value : { ...value, result };
  }
  if (!isRecord(value) || (!isRecord(value.hours) && !isRecord(value.credits))) return value;
  const scale = (statusPricing(value)?.creditScale as number | undefined) ?? 1;
  const hours = isRecord(value.hours) ? value.hours : {};
  const existing = isRecord(value.credits) ? value.credits : {};
  const included = cloudStatusCredits(hours.included, scale);
  const left = cloudStatusCredits(hours.left, scale);
  // From what was used (the account's `usedMilli`), never included less left: the server holds `left` at 0, so
  // usage past the plan's credits (extra or earned credits) would stop counting at `included`.
  const used = cloudStatusCredits(hours.used, scale);
  const mac = isRecord(value.mac) ? value.mac : null;
  const sizes = Array.isArray(value.sizes)
    ? value.sizes.filter(isRecord).map((size) => ({ id: String(size.id ?? ""), ratePerHour: cloudStatusRate(size.hoursRate, scale) }))
    : [];
  const iphone = cloudStatusRate(existing.iphonePerMinute, scale);
  const macRate = mac ? cloudStatusRate(mac.ratePerMinute, scale) : null;
  return {
    ...value,
    credits: {
      ...existing,
      unit: "credits",
      scale,
      ...(included != null ? { included } : {}),
      ...(used != null ? { used } : {}),
      ...(left != null ? { left } : {}),
      ...(iphone != null ? { iphoneRatePerMinute: iphone } : {}),
      ...(macRate != null ? { macRatePerMinute: macRate } : {}),
      ...(sizes.length ? { sizes } : {}),
      note: `included, used, left and every *Rate* field here are credits. hours.*, credits.iphonePerMinute, mac.ratePerMinute and sizes[].hoursRate are Medium-hour units: multiply by scale (${scale}) for credits.`,
    },
  };
}

/**
 * A computer's image and how it keeps current, for `ade cloud status --text`:
 * "ade@12 beta, up to date", "ade@12 beta, ade@13 next" (it updates itself when idle),
 * "ade@12 beta, updating to ade@13", "ade@12 beta, update failed: why".
 */
function cloudUpdateText(value: unknown): string {
  if (!isRecord(value)) return "";
  const image = typeof value.image === "string" ? value.image : "image unknown";
  const target = typeof value.target === "string" ? value.target : null;
  const head = `${image} ${value.channel === "beta" ? "beta" : "stable"}`;
  if (value.state === "updating") return `${head}, updating${target && target !== image ? ` to ${target}` : ""}`;
  if (value.state === "failed") return `${head}, update failed${typeof value.error === "string" ? `: ${value.error.replace(/\.$/, "")}` : ""}`;
  return target && target !== image ? `${head}, ${target} next` : `${head}, up to date`;
}

/** "uses no credits" (Small), "uses 2.5 credits an hour": a rate in words, never a multiplier; "—" when unknown. */
function cloudRateText(value: unknown, words: CloudUnitWords = CLOUD_CREDIT_WORDS): string {
  return typeof value === "number" && Number.isFinite(value) ? formatCloudHoursRate(value, words) : "—";
}

/** Pricing v3's part of `cloud.status` (`CloudStatusPricing`), or null from an older brain or account. */
function statusPricing(status: Record<string, unknown>): Record<string, unknown> | null {
  const pricing = isRecord(status.pricing) ? status.pricing : null;
  return pricing && typeof pricing.creditScale === "number" && pricing.creditScale > 0 ? pricing : null;
}

/** The words of `cloud.status`, at the iPhone's rate it sends (`credits.iphonePerMinute`) and Pricing v3's scale. */
function statusWords(status: Record<string, unknown>): CloudUnitWords {
  const credits = isRecord(status.credits) ? status.credits : null;
  const perMinute = credits && typeof credits.iphonePerMinute === "number" ? credits.iphonePerMinute : null;
  const scale = statusPricing(status)?.creditScale as number | undefined;
  if (perMinute == null && scale == null) return cloudUnitWords(null);
  return cloudUnitWords({
    credits: { phoneMilliPerMinute: (perMinute ?? CLOUD_CREDIT_WORDS.phoneMilliPerMinute / 1000) * 1000 },
    ...(scale != null ? { pricing: { creditScale: scale } } : {}),
  });
}

/** "3:40 PM": when a computer's ad price ends, on this machine's clock. */
function clockText(iso: unknown): string | null {
  if (typeof iso !== "string") return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** A Pricing v3 price with its reason, or the ad price's end: "8 credits an hour with ads · 10 with no ads, ad price until 3:40 PM". */
function priceNowText(entry: Record<string, unknown>): string {
  const price = typeof entry.price === "string" ? entry.price : "—";
  if (typeof entry.reason === "string" && entry.reason) return `${price} · ${entry.reason}`;
  const until = entry.now === "ad" ? clockText(entry.adUntil) : null;
  return until ? `${price}, ad price until ${until}` : price;
}

/** "$5", "$1.50": cents as dollars, cents shown only when there are some. */
function dollarsText(cents: unknown): string {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return "—";
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/** The iPhone row: its rate from the credits and what it used this period. */
function cloudIphoneText(iphone: Record<string, unknown>, words: CloudUnitWords, scale = 1): string {
  const used = typeof iphone.creditsUsed === "number" ? ` · ${cloudHoursText(iphone.creditsUsed * scale, scale !== 1)} credits used this period` : "";
  return `uses ${words.count(words.phoneMilliPerMinute / 1000)} a minute from your credits${used}`;
}

/**
 * `ade cloud status --text`: whether a new lane can start (the reason first
 * when it can't), then the plan, credits, computers, agents, each lane
 * and the sizes, in aligned rows.
 */
export function formatCloudStatus(value: unknown): string {
  const raw = isRecord(value) && isRecord(value.result) ? value.result : value;
  const status = isRecord(raw) ? raw : {};
  const words = statusWords(status);
  // Pricing v3: the counts below are Medium-hour units; shown as credits at the server's scale.
  const pricing = statusPricing(status);
  const scale = typeof pricing?.creditScale === "number" ? pricing.creditScale : 1;
  const creditsText = (units: unknown) => cloudHoursText(typeof units === "number" ? units * scale : units, scale !== 1);
  const ads = pricing && isRecord(pricing.ads) ? pricing.ads : null;
  const priceList = (key: "sizes" | "computers") => (pricing && Array.isArray(pricing[key]) ? (pricing[key] as unknown[]).filter(isRecord) : []);
  const sizePrices = new Map(priceList("sizes").map((entry) => [String(entry.id), entry]));
  const computerPrices = new Map(priceList("computers").map((entry) => [String(entry.instanceId), entry]));
  const rows: Array<[string, string]> = [];
  const can = isRecord(status.canStartLane) ? status.canStartLane : {};
  const lines: string[] = [];
  if (can.ok === true) rows.push(["New lane", "can start now"]);
  else lines.push(`No new lane on ${BRAND.CLOUD_NAME} now: ${typeof can.reason === "string" ? can.reason : `${BRAND.NAME} couldn't tell why.`}`);
  const plan = isRecord(status.plan) ? status.plan : null;
  const hours = isRecord(status.hours) ? status.hours : null;
  if (plan) {
    const includes = isRecord(plan.includes) ? plan.includes : {};
    const computers = typeof includes.computers === "number" ? `${includes.computers} cloud ${includes.computers === 1 ? "computer" : "computers"}` : null;
    // A period keeps the credits it began with: when the plan's credits changed
    // since (a new plan table), say both, so this line and Credits agree.
    const periodHours = hours && typeof hours.included === "number" ? hours.included : null;
    const resetsOn = hours && typeof hours.resetsAt === "string" ? hours.resetsAt.slice(0, 10) : null;
    const planHours = typeof includes.hours === "number"
      ? periodHours != null && periodHours !== includes.hours && resetsOn
        ? `${creditsText(periodHours)} credits this period, ${creditsText(includes.hours)} from ${resetsOn}`
        : `${creditsText(includes.hours)} credits`
      : null;
    const facts = [
      computers,
      pricing ? null : "unlimited Small computers",
      planHours,
      includes.outsideAgents === false ? "no outside agents" : null,
    ].filter(Boolean).join(", ");
    const pastDue = plan.pastDue === true ? " · last payment failed, free plan rules until paid" : "";
    rows.push(["Plan", `${String(plan.label ?? plan.id ?? "—")}${facts ? ` (${facts})` : ""}${pastDue}`]);
  }
  if (hours) {
    const resets = typeof hours.resetsAt === "string" ? hours.resetsAt.slice(0, 10) : "—";
    const extra = isRecord(hours.extraHours) && hours.extraHours.enabled === true ? ` · ${words.extra.toLowerCase()} on` : "";
    const out = hours.state !== "zero" ? ""
      : pricing ? " · out: bigger computers and the iPhone stop; Small keeps working on paid plans, and on Free in chats with ads"
      : " · out: bigger computers and the iPhone stop, Small keeps working";
    rows.push([words.Noun, `${creditsText(hours.left)} of ${creditsText(hours.included)} left · resets ${resets}${extra}${out}`]);
  }
  // Pricing v3: the account's one ads switch (a person changes it in the app, never a terminal).
  if (ads?.available === true) {
    rows.push(["Ads", `${ads.on === true ? "on" : "off"} · ${String(ads.sentence ?? "")} Change it in ${String(ads.setting ?? `Settings › ${BRAND.CLOUD_NAME}`)}.`]);
  }
  const smallPrice = sizePrices.get("small");
  if (pricing && typeof smallPrice?.price === "string") rows.push(["Small", smallPrice.price]);
  else if (typeof status.smallComputers === "string") rows.push(["Small", status.smallComputers]);
  // Only an account that has the ADE Cloud iPhone gets this part.
  const iphone = isRecord(status.iphone) && status.iphone.access === "on" ? status.iphone : null;
  const iphonePrice = pricing && isRecord(pricing.iphone) ? pricing.iphone : null;
  if (iphone) rows.push(["iPhone", iphonePrice ? `costs ${priceNowText(iphonePrice)} now` : cloudIphoneText(iphone, words, scale)]);
  // Only while the server offers this account a Mac (`catalog.mac`); its rate and time left come in the account's words.
  const mac = isRecord(status.mac) ? status.mac : null;
  if (mac) {
    const left = typeof mac.timeLeft === "string" ? ` · ${mac.timeLeft} left on a Mac` : "";
    rows.push(["Mac", `${String(mac.shape ?? "")} · ${String(mac.rate ?? "")}${left} · starts ${String(mac.startsIn ?? "")} · daex chat create --machine cloud --os mac`]);
  }
  const computers = isRecord(status.computers) ? status.computers : null;
  // Cloud computers asleep or not, of the plan's limit (an older ADE sends no limit: a count only).
  if (computers) {
    const of = typeof computers.limit === "number" ? ` of ${computers.limit}` : "";
    rows.push(["Computers", `${String(computers.inUse ?? "—")}${of} cloud ${computers.inUse === 1 && !of ? "computer" : "computers"} (asleep or not) · ${String(computers.awake ?? 0)} awake`]);
  }
  rows.push(["Default size", typeof status.defaultSize === "string" ? status.defaultSize : "unknown here (the app's choice)"]);
  const agents = isRecord(status.agents) ? status.agents : null;
  if (agents) {
    const sizes = Array.isArray(agents.sizesAllowed) ? agents.sizesAllowed.join(", ") : "—";
    rows.push(["Agents", agents.unattendedSpend === true
      ? `${String(agents.newComputersLeftToday ?? 0)} of ${String(agents.newComputersPerDay ?? 0)} new computers left today · alone up to: ${sizes}`
      : `agents nobody watches may not use ${words.noun}; attended agents ask in their chat`]);
  }
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, text] of rows) lines.push(`${label.padEnd(width)}  ${text}`);
  const lanes = Array.isArray(status.lanes) ? status.lanes.filter(isRecord) : [];
  lines.push("", lanes.length ? "Lanes" : `No computers on ${BRAND.CLOUD_NAME} yet.`);
  /** A computer's name in this listing: its lane's, else its own. */
  const boxName = (box: Record<string, unknown>): string => {
    const lane = isRecord(box.lane) ? box.lane : null;
    const laneName = lane && typeof lane.name === "string" ? lane.name : "";
    return laneName || String(box.name ?? box.instanceId ?? "computer");
  };
  const laneRows = lanes.map((box) => {
    const lane = isRecord(box.lane) ? box.lane : null;
    const size = isRecord(box.size) ? String(box.size.label ?? "") : String(box.sizeLabel ?? "");
    // A computer that never signed in to ADE (its join failed or is waiting
    // for approval) runs no ADE yet: neither "running" nor "up to date" is true.
    const notJoined = "machineKey" in box && !box.machineKey;
    // A Mac: its own state word (never asleep or waking) and its rate by the minute.
    const boxMac = isRecord(box.mac) ? box.mac : null;
    const state = typeof box.unavailable === "string"
      ? "not available"
      : boxMac ? String(boxMac.label ?? box.state ?? "").toLowerCase() : String(box.state ?? "");
    const rate = boxMac
      ? typeof box.ratePerMinute === "number" ? `${words.count(box.ratePerMinute)} a minute` : "—"
      : cloudRateText(box.hoursRate, words);
    return [
      lane ? boxName(box) : `(no lane) ${boxName(box)}`,
      boxMac ? (size || String(box.sizeLabel ?? "Mac")) : size,
      computerPrices.has(String(box.instanceId)) ? priceNowText(computerPrices.get(String(box.instanceId))!) : rate,
      notJoined && !boxMac ? `${state}, not joined to ${BRAND.NAME} yet` : state,
      lane && typeof lane.projectOrigin === "string" ? lane.projectOrigin : "",
      notJoined ? "" : cloudUpdateText(box.update),
      typeof box.deletesAt === "string" ? `computer deleted ${box.deletesAt.slice(0, 10)} unless used or kept` : "",
    ];
  });
  const sizes = Array.isArray(status.sizes) ? status.sizes.filter(isRecord) : [];
  const sizeRows = sizes.map((size) => [
    String(size.id ?? ""),
    `${size.kind === "full" ? "full computer" : "standard"} · ${String(size.cpu ?? "?")} CPU · ${String(size.memoryGb ?? "?")} GB`,
    typeof sizePrices.get(String(size.id))?.price === "string"
      ? String(sizePrices.get(String(size.id))!.price)
      : size.usesHours === false || size.hoursRate === 0 ? `unlimited (never uses ${words.noun})` : cloudRateText(size.hoursRate, words),
    size.isDefault === true ? "default" : "",
  ]);
  const table = (cells: string[][]): string[] => {
    const widths = cells[0]?.map((_, column) => Math.max(...cells.map((row) => row[column]!.length))) ?? [];
    return cells.map((row) => `  ${row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd()}`);
  };
  lines.push(...table(laneRows));
  // A Mac's sentence (where it is, why a start failed) and its drive (a running one's as its brain reported it,
  // with what happens next once it fills); a computer DAEX can't wake now says why.
  for (const box of lanes) {
    if (typeof box.unavailable === "string") lines.push(`  ${boxName(box)}: ${box.unavailable}`);
    const boxMac = isRecord(box.mac) ? box.mac : null;
    const driveNow = boxMac && isRecord(boxMac.driveNow) && typeof boxMac.driveNow.text === "string" ? boxMac.driveNow : null;
    if (boxMac?.phase === "running" && driveNow) {
      lines.push(`  ${boxName(box)}: Drive ${String(driveNow.text)}.${typeof driveNow.next === "string" ? ` ${driveNow.next}` : ""}`);
    }
    if (!boxMac || boxMac.phase === "running") continue;
    const drive = typeof boxMac.drive === "string" && boxMac.phase === "stopped" ? ` Drive ${boxMac.drive}.` : "";
    if (typeof boxMac.sentence === "string" || drive) lines.push(`  ${boxName(box)}: ${typeof boxMac.sentence === "string" ? boxMac.sentence : ""}${drive}`.trimEnd());
  }
  // What a Mac's stop keeps, once under the lanes while the account has one.
  if (mac && lanes.some((box) => isRecord(box.mac)) && typeof mac.keeps === "string") lines.push(`  ${mac.keeps}`);
  // A computer whose disk is full and can't grow: the reason and the way out
  // (`cloudDiskFullMessage`), so an agent can explain why its turns stop.
  for (const box of lanes) {
    const boxDisk = isRecord(box.disk) ? box.disk : null;
    if (typeof boxDisk?.full !== "string" || !boxDisk.full.trim()) continue;
    const size = typeof boxDisk.sizeGb === "number" ? ` (${boxDisk.sizeGb} GB disk)` : "";
    lines.push(`  ${boxName(box)}${size}: ${boxDisk.full.trim()}`);
  }
  // Lanes whose computer was deleted: the lane and its chats stay; the next message makes a new computer.
  const gone = Array.isArray(status.lanesComputerDeleted) ? status.lanesComputerDeleted.filter(isRecord) : [];
  // Null: ADE couldn't read them, which is not "none" (an older ADE sends no field at all).
  if (status.lanesComputerDeleted === null) lines.push("", `Lanes whose computer was deleted: ${BRAND.NAME} couldn't read them just now. daex cloud lanes --deleted tries again.`);
  if (gone.length) {
    lines.push("", "Lanes whose computer was deleted (their next message makes a new one; daex cloud lanes)", ...table(gone.map((lane) => [
      String(lane.name ?? lane.laneId ?? "lane"),
      typeof lane.projectOrigin === "string" ? lane.projectOrigin : "",
      typeof lane.why === "string" ? lane.why : "",
    ])));
  }
  if (status.lanesComputerDeletedPartial === true) lines.push("  (Read from your newest saved chats only: a lane known only from older chats may be missing.)");
  if (sizeRows.length) lines.push("", "Sizes (daex chat create --machine cloud --size <id>)", ...table(sizeRows));
  const plans = Array.isArray(status.plans) ? status.plans.filter(isRecord) : [];
  if (plans.length) {
    const smallRule = pricing ? "Small computers are free on paid plans, and on Free with ads" : "Small computers are unlimited on every plan";
    lines.push("", `Plans (a month; ${smallRule}; past the plan's ${words.noun})`, ...table(plans.map((plan) => [
      `${String(plan.label ?? plan.id)}${plan.current === true ? " (yours)" : ""}`,
      typeof plan.priceUsdMonth === "number" ? `${dollarsText(plan.priceUsdMonth * 100)}` : "?",
      typeof plan.computers === "number" ? `${plan.computers} computers` : "",
      `${creditsText(plan.hours)} credits${typeof plan.hoursOnSizes === "string" && plan.hoursOnSizes ? ` (${plan.hoursOnSizes}${typeof plan.macTime === "string" ? ` · ${plan.macTime}` : ""})` : ""}`,
      `${words.extra.toLowerCase()}: ${typeof plan.extraHourCents === "number" ? pricing ? words.extraPrice(plan.extraHourCents) : `${plan.extraHourCents}¢ each` : "none"}`,
      plan.outsideAgents === false ? "no outside agents" : "outside agents ok",
    ])));
    // Pricing v3 has no credit sentence: each rate is on its size row.
    if (!pricing && typeof hours?.unit === "string") lines.push(`  ${hours.unit}`);
  }
  return lines.join("\n");
}
