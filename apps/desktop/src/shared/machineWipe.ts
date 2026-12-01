import { BRAND } from "./brand";

/**
 * "Sign out and wipe": shared between the brain that runs the wipe
 * (`apps/ade-cli/src/services/account/machineWipe.ts`), the desktop app that
 * clears its own window data after one, and the confirm dialog on the
 * computer that asks for it.
 */

/** Left in the DAEX home after a wipe; the only file the wipe writes. */
export const MACHINE_WIPE_MARKER_FILE = "machine-wiped.json";

export type MachineWipeMarker = {
  version: 1;
  /** Which wipe this is (the server's nonce): progress of one wipe never carries into the next. */
  nonce: string;
  wipedAt: number;
  requestedAt: number | null;
  /** Home paths a held file kept (Windows); the next brain start removes them. Projects are swept again instead. */
  leftovers: string[];
  /** Project paths a sweep could not remove; retried one by one against the keep rules and git. */
  projectLeftovers: Array<{ root: string; target: string }>;
  /** The first start after the wipe swept everything once; later starts retry only what was left. */
  finalSweepDone: boolean;
  /** The receipt still to send, or null once the account took it. */
  receipt: { baseUrl: string; machineKey: string; nonce: string; signature: string } | null;
  /** The desktop app cleared its window data (storage, caches, the in-app browser's sign-ins). */
  desktopCleared: boolean;
  /** This home had a desktop app (`runtime/desktop-app.json`): the receipt waits for `desktopCleared`. */
  desktopRequired: boolean;
  /** Projects the next brain start sweeps again (all of them once, then those left unfinished); null when none. */
  resweepProjectRoots: string[] | null;
  /**
   * Copied sign-ins whose removal failed (a busy store), retried at each start
   * (`AppliedEntry` from `providerLoginApply.ts`: paths and short hashes, no secrets).
   */
  pendingCarriedSignIns: unknown[];
  /** The record of copied sign-ins is there and could not be read; it is kept until it can be. */
  carriedSignInsUnreadable: boolean;
  /** The project list is there and could not be read; it is kept until it can be. */
  projectListUnreadable: boolean;
  /** macOS: DAEX's keychain items are not confirmed gone yet. */
  keychainPending: boolean;
  /** A folder could not be listed, or the wipe has not run to its end yet. */
  sweepIncomplete: boolean;
};

/** What the confirm dialog says is wiped, and what is left. One list for every client. */
export const MACHINE_WIPE_REMOVES = [
  `Its place on your account, now: it can no longer rejoin, reach your other computers or publish Activity, even if it never comes back online`,
  `Its ${BRAND.NAME} sign-in`,
  `API keys ${BRAND.NAME} saved, provider sign-ins ${BRAND.NAME} copied in from your account, pairing secrets, and ${BRAND.NAME}'s keychain items`,
  `${BRAND.NAME} chats and transcripts, sessions, CTO memory, personal chat folders, logs and caches`,
  `The in-app browser's sign-ins and ${BRAND.NAME}'s window data`,
] as const;

export const MACHINE_WIPE_KEEPS = [
  "Your repositories, source files, git history and lane worktrees",
  `Files your projects commit under .daex or .ade (templates, skills, workflows)`,
  `Provider sign-ins made on that computer outside ${BRAND.NAME} (~/.claude, ~/.codex and the like)`,
  `The ${BRAND.NAME} app itself`,
] as const;

/** The confirm dialog's body, as plain lines (the sheet keeps line breaks). */
export function machineWipeConfirmBody(name: string): string {
  return [
    `${name} is taken off your account now. The next time it is online, ${BRAND.NAME} signs it out and erases:`,
    ...MACHINE_WIPE_REMOVES.slice(1).map((line) => `• ${line}`),
    "",
    "Left in place:",
    ...MACHINE_WIPE_KEEPS.map((line) => `• ${line}`),
    "",
    "If it is offline, the wipe waits for it. Its status shows in this list.",
  ].join("\n");
}

function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 2) return "just now";
  if (minutes < 120) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** One line for a signed-out computer in the machine list. */
export function machineWipeStatusLine(wipe: { state: "pending" | "delivered" | "wiped"; requestedAt: number; deliveredAt: number | null; confirmedAt: number | null }, now = Date.now()): string {
  if (wipe.state === "wiped" && wipe.confirmedAt != null) return `Signed out and wiped ${ago(wipe.confirmedAt, now)}`;
  if (wipe.state === "delivered" && wipe.deliveredAt != null) return `Signed out · wiping since ${ago(wipe.deliveredAt, now)}, waiting for its receipt`;
  return `Signed out ${ago(wipe.requestedAt, now)} · wipe waits until it is online`;
}
