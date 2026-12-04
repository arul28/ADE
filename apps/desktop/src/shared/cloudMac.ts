/**
 * The DAEX Cloud Mac as every surface shows it: the catalog's offer (sent only
 * while the server's `mac_computers` switch reaches the account), a Mac
 * computer's state beside its status, and the actions the instance refuses.
 * The server decides each of these; this file only words them. With no
 * `catalog.mac`, nothing about a Mac shows anywhere.
 */

import {
  CLOUD_MAC_DRIVE_GB_BYTES,
  CLOUD_MAC_STATE_SENTENCES,
  type CloudAccountState,
  type CloudComputerAction,
  type CloudComputerOs,
  type CloudMacOffer,
  type CloudMacState,
  type CloudMacViewLink,
} from "../../../account-directory/src/cloud/contract";
import { BRAND } from "./brand";
import { cloudRateText, type CloudAdsView, type CloudRatePair } from "./cloudAdPriceWords";
import type { CloudUnitWords } from "./cloudUnitWords";

export type { CloudComputerAction, CloudComputerOs, CloudMacOffer, CloudMacState };

/** The synced account setting: Linux or Mac for a new lane a person starts. */
export const CLOUD_DEFAULT_OS_SETTING_KEY = "cloudDefaultOs";
/** The synced account setting: the line that says what a Mac's stop keeps was shown beside its first stop. */
export const CLOUD_MAC_STOP_SEEN_SETTING_KEY = "cloudMacStopSeen";
/** The synced account setting: Settings' "How a DAEX Cloud Mac works" box was read. */
export const CLOUD_MAC_EXPLAINER_READ_SETTING_KEY = "cloudMacExplainerRead";

/** How long a Mac takes to start, in the server's words ("in a minute or two"); never the catalog's seconds. */
export { CLOUD_MAC_START_WORDS } from "../../../account-directory/src/cloud/contract";

export const CLOUD_MAC_NAME = `${BRAND.CLOUD_NAME} Mac`;

/** The account's Mac offer, or null: no Mac shows while the catalog leaves it out. */
export function cloudMacOfferOf(account: Pick<CloudAccountState, "catalog"> | null | undefined): CloudMacOffer | null {
  const offer = (account?.catalog as { mac?: CloudMacOffer } | undefined)?.mac;
  return offer && Number.isFinite(offer.creditMilliPerMinute) && offer.creditMilliPerMinute > 0 ? offer : null;
}

/** What a launch should send: `mac` only while the catalog offers one (an older server would make Linux). */
export function cloudLaunchOs(os: CloudComputerOs | null | undefined, offer: CloudMacOffer | null): CloudComputerOs {
  return os === "mac" && offer ? "mac" : "linux";
}

/** A DAEX Cloud Mac's id: `mac` and 32 hex (NoMac's; the account server's `macProvider.ts`). */
const CLOUD_MAC_INSTANCE_ID = /^mac[0-9a-f]{32}$/;

/** Whether a cloud computer's id is a DAEX Cloud Mac's: known with no read. */
export function isCloudMacInstanceId(id: string): boolean {
  return CLOUD_MAC_INSTANCE_ID.test(id);
}

export function isCloudMacMachine(machine: { os?: CloudComputerOs | null } | null | undefined): boolean {
  return machine?.os === "mac";
}

/**
 * Whether the server lets this computer take `action` (`CloudInstance.unsupported`).
 * The client never decides it: a computer that lists nothing allows everything.
 */
export function cloudMachineAllows(machine: { unsupported?: readonly CloudComputerAction[] | null } | null | undefined, action: CloudComputerAction): boolean {
  return !machine?.unsupported?.includes(action);
}

/** "6 CPU · 8 GB · 20 GB drive". */
export function cloudMacShapeText(offer: Pick<CloudMacOffer, "cpu" | "memoryGb" | "driveGb">): string {
  return `${offer.cpu} CPU · ${offer.memoryGb} GB · ${offer.driveGb} GB drive`;
}

/** The Mac's two prices a minute: full, and with ads under Pricing v3 (`adCreditMilliPerMinute`; missing: one price). */
export function cloudMacRatePair(offer: Pick<CloudMacOffer, "creditMilliPerMinute" | "adCreditMilliPerMinute">): CloudRatePair {
  return { fullMilli: offer.creditMilliPerMinute, adMilli: offer.adCreditMilliPerMinute ?? null };
}

/**
 * The Mac's price in the account's words, as every price on the page reads:
 * "4 credits a minute with ads · 5 with no ads" with ads on, "5 credits a
 * minute · 4 with ads" with them off, "5 credits a minute" with one price.
 */
export function cloudMacRateText(
  offer: Pick<CloudMacOffer, "creditMilliPerMinute" | "adCreditMilliPerMinute">,
  words: CloudUnitWords,
  view: CloudAdsView | null = null,
): string {
  return cloudRateText(cloudMacRatePair(offer), view, words, "minute");
}

/**
 * A Mac's price now as the server lists it (`pricing.computers[]`), per minute:
 * the server carries every computer's rate an hour, a Mac's as its minute
 * rate times 60, so this divides it back for "4 credits a minute with ads".
 */
export function cloudMacPricePerMinute<T extends { rateMilli: number; otherRateMilli: number }>(price: T): T {
  return { ...price, rateMilli: price.rateMilli / 60, otherRateMilli: price.otherRateMilli / 60 };
}

/** What a Mac's stop keeps and loses, in short sentences from the offer's numbers (the computer menu's "What stays when it stops"). */
export function cloudMacStopText(offer: Pick<CloudMacOffer, "stopAfterIdleMinutes" | "driveGb">): string {
  const minutes = offer.stopAfterIdleMinutes === 1 ? "1 minute" : `${offer.stopAfterIdleMinutes} minutes`;
  return `The Mac stops ${minutes} after work stops. It keeps its ${offer.driveGb} GB drive: the lane, its chats, project files and build caches. Simulator devices, programs installed outside the drive and running servers do not stay.`;
}

/** Minutes as "1 h 40 min", "45 min", "20 h", "0 min", rounded down. */
function minutesText(minutes: number): string {
  const whole = Math.max(0, Math.floor(minutes));
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours === 0) return `${whole} min`;
  // From 10 hours on, whole hours read faster: "83 h", not "83 h 20 min".
  return rest && hours < 10 ? `${hours.toLocaleString("en-US")} h ${rest} min` : `${hours.toLocaleString("en-US")} h`;
}

/** The rate a Mac uses now: the ad price while ads are on and it is lower, else the full price. */
function macRateNowMilli(offer: Pick<CloudMacOffer, "creditMilliPerMinute" | "adCreditMilliPerMinute">, view: CloudAdsView | null): number {
  const ad = offer.adCreditMilliPerMinute;
  return view?.on && view.available && ad != null && ad > 0 && ad < offer.creditMilliPerMinute ? ad : offer.creditMilliPerMinute;
}

/**
 * How long `leftMilli` lasts on a Mac at the price paid now (the ad price
 * while ads are on), rounded down: "1 h 40 min", "45 min", "20 h", "0 min".
 * Pass every credit the person can spend (`cloudHoursLeftMilli`).
 */
export function cloudMacTimeAt(
  offer: Pick<CloudMacOffer, "creditMilliPerMinute" | "adCreditMilliPerMinute">,
  leftMilli: number,
  view: CloudAdsView | null = null,
): string {
  return minutesText(Math.max(0, leftMilli) / macRateNowMilli(offer, view));
}

/**
 * A plan's (or the balance's) credits as time on a Mac, both ways in the
 * website's form: "up to 2 h 5 min of Mac with ads · 1 h 40 min with no ads"
 * while ads are on, "1 h 40 min of Mac" otherwise. Null for no credits.
 */
export function cloudMacPlanLine(
  offer: Pick<CloudMacOffer, "creditMilliPerMinute" | "adCreditMilliPerMinute">,
  includedMilli: number,
  view: CloudAdsView | null = null,
): string | null {
  if (!(includedMilli > 0)) return null;
  const full = minutesText(includedMilli / offer.creditMilliPerMinute);
  const now = macRateNowMilli(offer, view);
  if (now === offer.creditMilliPerMinute) return `${full} of Mac`;
  return `up to ${minutesText(includedMilli / now)} of Mac with ads · ${full} with no ads`;
}

/**
 * The short Mac part of a plan card's one time line, after its Medium part:
 * "up to 2 h 5 min of Mac" while ads are on (the time with ads, as "up to"
 * says on the Medium part), "1 h 40 min of Mac" otherwise. The card's title
 * keeps the full line (`cloudMacPlanLine`). Null for no credits.
 */
export function cloudMacPlanShort(
  offer: Pick<CloudMacOffer, "creditMilliPerMinute" | "adCreditMilliPerMinute">,
  includedMilli: number,
  view: CloudAdsView | null = null,
): string | null {
  if (!(includedMilli > 0)) return null;
  const now = macRateNowMilli(offer, view);
  return `${now === offer.creditMilliPerMinute ? "" : "up to "}${minutesText(includedMilli / now)} of Mac`;
}

/**
 * Where a Mac is, from the server's `mac` state (its `status` says only
 * starting, running and stopped). A start that ended with no Mac and a lost
 * drive are their own phases: each offers a different way on.
 */
export type CloudMacPhase = "queued" | "starting" | "running" | "stopping" | "stopped" | "start_failed" | "drive_lost";

export function cloudMacPhaseOf(mac: CloudMacState | null | undefined, status?: string | null): CloudMacPhase {
  if (mac) {
    if (mac.failure === "drive_lost") return "drive_lost";
    if (mac.startFailed && mac.state !== "running" && mac.state !== "starting" && mac.state !== "queued") return "start_failed";
    return mac.state;
  }
  // An answer with no `mac` (between reads): the status alone.
  if (status === "running") return "running";
  if (status === "starting" || status === "provisioning" || status === "waking") return "starting";
  return "stopped";
}

/** A Mac between two resting phases (queued, starting, saving its drive): its list reads again until it rests. */
export function cloudMacPhaseSettling(phase: CloudMacPhase | null | undefined): boolean {
  return phase === "queued" || phase === "starting" || phase === "stopping";
}

/**
 * What a Mac that isn't on costs now, the same words in the Settings row and
 * the menus: it is charged only while on. Null while it is on (its price shows).
 */
export function cloudMacIdlePriceText(phase: CloudMacPhase | null | undefined): string | null {
  if (!phase || phase === "running") return null;
  if (phase === "queued") return "Nothing while it waits";
  if (phase === "starting") return "Nothing until it's on";
  return "Nothing while stopped";
}

/** The state word for a computer the server can't wake or send to now (`CloudMachine.unavailable`). */
export const CLOUD_COMPUTER_UNAVAILABLE_LABEL = "Not available";

/** The short word for each phase: the state column, the header's mark, the phone's row. */
export const CLOUD_MAC_PHASE_LABEL: Readonly<Record<CloudMacPhase, string>> = {
  queued: "Waiting for a Mac",
  starting: "Starting",
  running: "On",
  stopping: "Stopping",
  stopped: "Stopped",
  start_failed: "Couldn't start",
  drive_lost: "Drive lost",
};

/** The phase's tone, for its dot. */
export function cloudMacPhaseTone(phase: CloudMacPhase): "on" | "busy" | "off" | "bad" {
  if (phase === "running") return "on";
  if (phase === "queued" || phase === "starting") return "busy";
  if (phase === "start_failed" || phase === "drive_lost") return "bad";
  return "off";
}

/** The server's sentence for the state (or why the start failed); the contract's words while it sent none. */
export function cloudMacSentence(mac: CloudMacState | null | undefined): string | null {
  if (!mac) return null;
  const message = mac.message?.trim();
  if (message) return message;
  return mac.startFailed ? null : CLOUD_MAC_STATE_SENTENCES[mac.state] ?? null;
}

/** "7.4 of 20 GB": the drive as the last stop saved it, or its size before the first save. */
export function cloudMacDriveText(mac: Pick<CloudMacState, "drive"> | null | undefined): string | null {
  const drive = mac?.drive;
  if (!drive) return null;
  if (drive.usedGb == null) return `${drive.sizeGb} GB drive`;
  const used = drive.usedGb >= 10 ? Math.round(drive.usedGb) : Math.round(drive.usedGb * 10) / 10;
  return `${used} of ${drive.sizeGb} GB`;
}

/**
 * What happens as a running Mac's drive fills, shown with its live line from
 * 80% used. True today: the agent's rules ask it to keep the drive small, and
 * the storage guard stops new turns and CLI sessions at 5% free
 * (`diskPressureThresholdsForSize`, 1 GB of the 20 GB drive).
 */
export const CLOUD_MAC_DRIVE_FILLING_NEXT = "When only 15% of it is free, DAEX removes download caches by itself, and at 10% also the Xcode build data when Xcode is not running. New agent work pauses when only 5% of it is free.";

/**
 * A running Mac's drive as this run's brain reported it ("17 of 20 GB used"),
 * and whether it is filling (80% used or more, as the menu's warn tone); null
 * while it isn't running or the server sent none from this run.
 */
export function cloudMacLiveDriveText(mac: Pick<CloudMacState, "state" | "drive"> | null | undefined): { text: string; filling: boolean } | null {
  const live = mac?.state === "running" ? mac.drive?.live : null;
  if (!live || !(live.totalBytes > 0)) return null;
  const gb = (bytes: number) => {
    const value = bytes / CLOUD_MAC_DRIVE_GB_BYTES;
    return value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  };
  return { text: `${gb(Math.min(live.usedBytes, live.totalBytes))} of ${gb(live.totalBytes)} GB used`, filling: live.usedBytes / live.totalBytes >= 0.8 };
}

/**
 * The DAEX Cloud Mac viewer's origin: the only remote origin DAEX frames
 * (`FRAME_SRC_REMOTE_ORIGINS` in `rendererCsp.ts`) and the only one a view link may name.
 */
export const NOMAC_VIEW_ORIGIN = "https://nomac.app";

const NOMAC_VIEW_PATH = "/mac/view/";

/**
 * True for a NoMac Mac viewer link: by parsed origin (never a prefix, so
 * `https://nomac.app.evil.example` fails), no user or password, and a
 * `/mac/view/<token>` path.
 */
export function isNoMacViewUrl(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return url.origin === NOMAC_VIEW_ORIGIN
    && !url.username
    && !url.password
    && url.pathname.startsWith(NOMAC_VIEW_PATH)
    && url.pathname.length > NOMAC_VIEW_PATH.length;
}

/**
 * What NoMac's viewer page says about itself, posted to the window that frames
 * it by the reporter the desktop app puts in the page (`cloudMacViewPage.ts`).
 */
export type CloudMacViewReport =
  | { kind: "state"; live: boolean; controlTaken: boolean }
  | { kind: "snapshot"; dataUrl: string; width: number; height: number }
  | { kind: "pip"; on: boolean }
  /** Escape in the page while it has the keyboard: the person gives the Mac back. */
  | { kind: "escape" };

/** A message's report, checked: the page is another site's. */
export function cloudMacViewReportOf(data: unknown): CloudMacViewReport | null {
  const report = (data as { daexMacView?: unknown } | null)?.daexMacView as Record<string, unknown> | null | undefined;
  if (!report || typeof report !== "object") return null;
  if (report.kind === "state") return { kind: "state", live: report.live === true, controlTaken: report.controlTaken === true };
  if (report.kind === "pip") return { kind: "pip", on: report.on === true };
  if (report.kind === "escape") return { kind: "escape" };
  const { dataUrl, width, height } = report;
  if (report.kind !== "snapshot" || typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/jpeg;base64,")) return null;
  if (typeof width !== "number" || typeof height !== "number" || !(width > 0) || !(height > 0)) return null;
  return { kind: "snapshot", dataUrl, width, height };
}

/** A server's `POST /cloud/instances/:id/mac-view` answer, checked; null for anything else (another origin included). */
export function cloudMacViewLinkOf(value: unknown): CloudMacViewLink | null {
  if (!value || typeof value !== "object") return null;
  const link = value as Record<string, unknown>;
  if (!isNoMacViewUrl(link.url) || typeof link.expiresAt !== "number" || !Number.isFinite(link.expiresAt)) return null;
  if (link.provider !== "nomac" || typeof link.control !== "boolean") return null;
  return { url: link.url as string, expiresAt: link.expiresAt, control: link.control, provider: "nomac" };
}

/** A Mac's drive above this many GB can make its starts slower (each start brings the saved drive back). */
export const CLOUD_MAC_DRIVE_FAST_WAKE_GB = 10;

/**
 * The quiet hint beside a Mac's drive line once it holds more than
 * `CLOUD_MAC_DRIVE_FAST_WAKE_GB` (the live number while it runs, else the last
 * save's); null below it or with no number. Not a warning: the filling line
 * (`cloudMacLiveDriveText`, `CLOUD_MAC_DRIVE_FILLING_NEXT`) stays the one that warns.
 */
export function cloudMacDriveSlowWakeHint(mac: Pick<CloudMacState, "state" | "drive"> | null | undefined): string | null {
  const live = mac?.state === "running" ? mac.drive?.live : null;
  const usedGb = live && live.totalBytes > 0 ? live.usedBytes / CLOUD_MAC_DRIVE_GB_BYTES : mac?.drive?.usedGb ?? null;
  if (usedGb == null || !(usedGb > CLOUD_MAC_DRIVE_FAST_WAKE_GB)) return null;
  return `Over ${CLOUD_MAC_DRIVE_FAST_WAKE_GB} GB on the drive can make the Mac slower to start.`;
}

/**
 * Why `provider` can't start here on a Mac, or null: the catalog lists only
 * the exceptions, each with the server's sentence.
 */
export function cloudMacProviderRefusal(
  offer: CloudMacOffer | null,
  provider: string | null | undefined,
  surface: "chat" | "cli",
  label?: string | null,
): string | null {
  if (!offer || !provider) return null;
  const entry = offer.providers?.find((candidate) => candidate.provider === provider);
  if (!entry || entry[surface]) return null;
  const name = label?.trim() || provider;
  return entry.sentence?.trim()
    || `${name} ${surface === "cli" ? "CLI sessions don't" : "doesn't"} run on a ${CLOUD_MAC_NAME} yet. Pick Linux, or another ${surface === "cli" ? "CLI" : "model"}.`;
}

