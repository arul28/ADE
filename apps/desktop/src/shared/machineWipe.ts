import { BRAND } from "./brand";

/**
 * "Sign out and wipe": shared between the brain that runs the wipe
 * (`apps/ade-cli/src/services/account/machineWipe.ts`), the desktop app that
 * clears its own window data after one, and the confirm dialog on the
 * computer that asks for it.
 */

/** Left in the DAEX home after a wipe; the only file the wipe writes. */
export const MACHINE_WIPE_MARKER_FILE = "machine-wiped.json";

/**
 * The desktop app's own record of its one cleanup attempt, beside the
 * brain's marker. Two writers never share one file: the brain alone writes
 * the marker, the desktop alone writes this.
 */
export const MACHINE_WIPE_DESKTOP_FILE = "machine-wiped-desktop.json";

export type MachineWipeDesktopRecord = {
  version: 1;
  /** The wipe this attempt belongs to (the marker's nonce). */
  nonce: string;
  /** That attempt cleared everything (storage, caches, the in-app browser's sign-ins). */
  cleared: boolean;
};

/** The desktop's record for this wipe, or null when it has not tried yet. */
export function readMachineWipeDesktopRecord(adeHome: string, nonce: string, readFile: (file: string) => string): MachineWipeDesktopRecord | null {
  try {
    const parsed = JSON.parse(readFile(`${adeHome.replace(/[\\/]+$/, "")}/${MACHINE_WIPE_DESKTOP_FILE}`)) as MachineWipeDesktopRecord;
    return parsed?.version === 1 && parsed.nonce === nonce ? { version: 1, nonce, cleared: parsed.cleared === true } : null;
  } catch {
    return null;
  }
}

/**
 * What a wipe could not remove, reported with the receipt so the account
 * never claims a clean wipe it did not do. Codes only, never paths.
 */
export const MACHINE_WIPE_GAPS = [
  "held_files",
  "unreadable_folder",
  "linked_data_folder",
  "nested_git",
  "unverified_project_files",
  "unsafe_project_root",
  "unreachable_project",
  "home_not_recognised",
  "carried_sign_ins",
  "keychain",
  "keychain_shared",
  "desktop_window_data",
] as const;
export type MachineWipeGap = typeof MACHINE_WIPE_GAPS[number];

/** Each gap in plain words, for the machine list. */
export const MACHINE_WIPE_GAP_LABELS: Record<MachineWipeGap, string> = {
  held_files: "files another program held open",
  unreadable_folder: "folders it could not read",
  linked_data_folder: `a project's ${BRAND.NAME} folder kept elsewhere through a link`,
  nested_git: `a git repository inside a ${BRAND.NAME} folder`,
  unverified_project_files: "CTO memory git could not confirm was uncommitted",
  unsafe_project_root: "a project at the home or disk root",
  unreachable_project: "projects on a drive or folder it could not reach",
  home_not_recognised: `a ${BRAND.NAME} home it did not recognise`,
  carried_sign_ins: "provider sign-ins copied from your account",
  keychain: "keychain items",
  keychain_shared: `keychain items another ${BRAND.NAME} install on it shares`,
  desktop_window_data: "the in-app browser's sign-ins",
};

export type MachineWipeMarker = {
  version: 2;
  /** Which wipe this is (the server's nonce): progress of one wipe never carries into the next. */
  nonce: string;
  wipedAt: number;
  requestedAt: number | null;
  /** The receipt still to send, or null once the account took it. */
  receipt: { baseUrl: string; machineKey: string; nonce: string; signature: string } | null;
  /** What the first sweep could not remove; sent with the receipt. */
  gaps: MachineWipeGap[];
  /** The home passed the checks (a DAEX home name and state, never the user's home or a root). */
  homeRecognised: boolean;
  /** The first start after the wipe swept once more. After it nothing is ever deleted. */
  finalSweepDone: boolean;
  /** Projects the first start sweeps; null once it did. */
  resweepProjectRoots: string[] | null;
  /** The project list is there and could not be read; kept until it can be. */
  projectListUnreadable: boolean;
  /** Copied sign-ins still to remove on the first start (`AppliedEntry`: paths and short hashes, no secrets). */
  pendingCarriedSignIns: unknown[];
  /** The record of copied sign-ins is there and could not be read; kept until it can be. */
  carriedSignInsUnreadable: boolean;
  /** macOS: this home's Claude account keychain items, named before the home sweep removed their folders. */
  claudeKeychainServices: string[];
  /** The keychain was cleared (once; never again). */
  keychainDone: boolean;
  /**
   * This home had a desktop app (`runtime/desktop-app.json`): the receipt
   * waits for its one attempt, recorded in `MACHINE_WIPE_DESKTOP_FILE`.
   */
  desktopRequired: boolean;
};

/** What the confirm dialog says is wiped, and what is left. One list for every client. */
export const MACHINE_WIPE_REMOVES = [
  `Its place on your account, now: it can no longer rejoin, reach your other computers or publish Activity, even if it never comes back online`,
  `Its ${BRAND.NAME} sign-in`,
  `API keys ${BRAND.NAME} saved, provider sign-ins ${BRAND.NAME} copied in from your account, pairing secrets, and ${BRAND.NAME}'s keychain items (the ones other ${BRAND.NAME} installs on it share stay if there are any)`,
  `${BRAND.NAME} chats and transcripts, sessions, CTO memory, logs and caches in each project's ${BRAND.NAME} folder`,
  `Personal chats, including their workspace folders`,
  `The in-app browser's sign-ins and ${BRAND.NAME}'s window data`,
] as const;

export const MACHINE_WIPE_KEEPS = [
  "Your repositories, source files, git history, lane worktrees and remote work copies (they can hold unpushed commits)",
  `Anything your projects commit, and anything under .daex or .ade that is not ${BRAND.NAME}'s own (templates, skills, workflows)`,
  `A project's ${BRAND.NAME} folder kept elsewhere through a link: the link is not followed, so that data stays and is reported`,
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
    "If it is offline, the wipe waits for it. Its status shows in this list, with anything it could not remove.",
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
export function machineWipeStatusLine(wipe: { state: "pending" | "delivered" | "wiped"; requestedAt: number; deliveredAt: number | null; confirmedAt: number | null; gaps?: readonly string[] | null }, now = Date.now()): string {
  if (wipe.state === "wiped" && wipe.confirmedAt != null) {
    const left = (wipe.gaps ?? []).flatMap((gap) => gap in MACHINE_WIPE_GAP_LABELS ? [MACHINE_WIPE_GAP_LABELS[gap as MachineWipeGap]] : []);
    return left.length > 0
      ? `Signed out and wiped ${ago(wipe.confirmedAt, now)} · not removed: ${left.join("; ")}`
      : `Signed out and wiped ${ago(wipe.confirmedAt, now)}`;
  }
  if (wipe.state === "delivered" && wipe.deliveredAt != null) return `Signed out · wiping since ${ago(wipe.deliveredAt, now)}, waiting for its receipt`;
  return `Signed out ${ago(wipe.requestedAt, now)} · wipe waits until it is online`;
}
