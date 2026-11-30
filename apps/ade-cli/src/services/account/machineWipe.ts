import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ADE_DIR_NAMES } from "../../../../desktop/src/shared/adeDirNames";
import {
  MACHINE_WIPE_MARKER_FILE,
  type MachineWipeMarker,
} from "../../../../desktop/src/shared/machineWipe";
import { writeTextAtomic } from "../../../../desktop/src/main/services/shared/utils";
import { readAppliedState, removeApplied } from "../../../../desktop/src/main/services/providerLogins/providerLoginApply";

/**
 * Runs "Sign out and wipe" on THIS computer, after the account server told
 * it, on its own register call, that another computer of the account asked
 * for it (`apps/account-directory/src/machineWipes.ts`).
 *
 * The server already revoked this computer before it heard anything, so
 * nothing here is the security boundary; this is the part that removes what
 * the computer still holds. In order:
 *
 * 1. Sign the receipt with the machine identity key, before that key goes.
 * 2. Sign out of the DAEX account (drops the token, and every pairing the
 *    account owns, in memory and on disk).
 * 3. Delete DAEX's own data: the machine home (`~/.daex`) except the installed
 *    tools, and in every project only DAEX's local files (chats, sessions, CTO
 *    memory, secrets, caches). Never a project's own files, its git data, its
 *    committed DAEX files, or its lane worktrees.
 * 4. Delete the keychain items DAEX holds (macOS). Windows keeps its DPAPI key
 *    file in the secrets folder, which step 3 removes.
 * 5. Send the receipt. A receipt that could not be sent waits in the marker
 *    file, and the next brain start sends it.
 *
 * Provider CLIs' own sign-ins outside DAEX (`~/.claude`, `~/.codex`, …) are
 * the person's, and stay.
 */

/** Machine-home entries a wipe keeps: installed program files, not data. */
const KEPT_HOME_ENTRIES = new Set([
  MACHINE_WIPE_MARKER_FILE,
  "tools",
  "bin",
  "sock",
  // Lane worktrees a project put under the machine home are the person's code.
  "worktrees",
]);
/** Kept inside `<home>/runtime`: the running brain's own lock. */
const KEPT_RUNTIME_ENTRIES = new Set(["brain-run"]);
/**
 * A project's DAEX folder entries that are the person's work, kept whether or
 * not git tracks them. Anything else git tracks is kept too.
 */
const KEPT_PROJECT_ENTRIES = new Set([
  "worktrees",
  ".gitignore",
  "ade.yaml",
  "templates",
  "skills",
  "workflows",
  "project-icons",
]);
/**
 * Keychain items DAEX itself writes (the same list `daex reset` clears, minus
 * Electron's Safe Storage key: that key is shared by every DAEX channel on
 * the computer, and the files it sealed are deleted here anyway).
 */
export const DAEX_KEYCHAIN_SERVICES = [
  "com.ade.desktop.api-keys.v1",
  "com.ade.runtime.credentials.file-store-key.v1",
  "com.ade.runtime.credentials.v1",
] as const;

export type MachineWipeDeps = {
  /** This install's DAEX home (`~/.daex`, `~/.daex-alpha`). */
  adeHome: string;
  platform: NodeJS.Platform;
  /** Every project root this computer knows, read before the home is deleted. */
  projectRoots: () => string[];
  /** Base64 Ed25519 signature over `message` with this computer's identity key. */
  signReceipt: (message: string) => string | null;
  /** Sign out of the DAEX account here. */
  signOut: () => void;
  /** POST the receipt; true when the server took it. */
  sendReceipt: (receipt: NonNullable<MachineWipeMarker["receipt"]>) => Promise<boolean>;
  /** Runs a program; tests and Windows parity go through here. */
  run?: (command: string, args: string[]) => { status: number | null };
  logger: { info(event: string, meta?: Record<string, unknown>): void; warn(event: string, meta?: Record<string, unknown>): void };
  now?: () => number;
};

/** The bytes the computer signs. Kept in step with `machineWipeReceiptMessage` in the account directory. */
export function machineWipeReceiptMessage(machineKey: string, nonce: string): string {
  return `daex-machine-wipe-receipt-v1\n${machineKey}\n${nonce}`;
}

function defaultRun(command: string, args: string[]): { status: number | null } {
  const result = spawnSync(command, args, { stdio: "ignore", timeout: 10_000, windowsHide: true });
  return { status: result.error ? null : result.status };
}

function removeEntry(target: string, platform: NodeJS.Platform, leftovers: string[]): void {
  try {
    fs.rmSync(target, {
      recursive: true,
      force: true,
      // Windows lets go of a file only when its last handle closes.
      ...(platform === "win32" ? { maxRetries: 20, retryDelay: 250 } : { maxRetries: 2, retryDelay: 100 }),
    });
  } catch {
    leftovers.push(target);
  }
}

function listDir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** The top-level entries of a project's DAEX folder that git tracks, or null when git cannot say. */
function gitTrackedEntries(root: string, adeDirName: string): Set<string> | null {
  const result = spawnSync("git", ["-C", root, "ls-files", "-z", "--", adeDirName], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  const entries = new Set<string>();
  for (const file of result.stdout.split("\0")) {
    const parts = file.split("/");
    if (parts.length >= 2 && parts[0] === adeDirName && parts[1]) entries.add(parts[1]);
  }
  return entries;
}

/** Deletes DAEX's local files in one project. Returns what it removed (names). */
function wipeProject(root: string, deps: Pick<MachineWipeDeps, "platform">, leftovers: string[]): number {
  let removed = 0;
  for (const name of ADE_DIR_NAMES) {
    const adeDir = path.join(root, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(adeDir);
    } catch {
      continue;
    }
    // A link (the renamed folder points at the other name) is followed by the other pass.
    if (!stat.isDirectory()) continue;
    const tracked = gitTrackedEntries(root, name);
    for (const entry of listDir(adeDir)) {
      if (KEPT_PROJECT_ENTRIES.has(entry) || tracked?.has(entry)) continue;
      removeEntry(path.join(adeDir, entry), deps.platform, leftovers);
      removed += 1;
    }
  }
  return removed;
}

async function removeCarriedSignIns(adeHome: string): Promise<{ removed: number; kept: number }> {
  const state = readAppliedState(adeHome);
  let removed = 0;
  let kept = 0;
  for (const entry of Object.values(state?.applied ?? {})) {
    try {
      kept += (await removeApplied(entry)).kept;
      removed += 1;
    } catch {
      kept += 1;
    }
  }
  return { removed, kept };
}

/** Deletes DAEX's data in the home and in each project; returns how many project entries went. */
function sweepDaexData(deps: Pick<MachineWipeDeps, "adeHome" | "platform">, roots: readonly string[], leftovers: string[]): number {
  let projectEntries = 0;
  for (const root of roots) projectEntries += wipeProject(root, deps, leftovers);
  for (const entry of listDir(deps.adeHome)) {
    if (KEPT_HOME_ENTRIES.has(entry)) continue;
    if (entry === "runtime") {
      for (const inner of listDir(path.join(deps.adeHome, entry))) {
        if (!KEPT_RUNTIME_ENTRIES.has(inner)) removeEntry(path.join(deps.adeHome, entry, inner), deps.platform, leftovers);
      }
      continue;
    }
    removeEntry(path.join(deps.adeHome, entry), deps.platform, leftovers);
  }
  return projectEntries;
}

function readMarker(adeHome: string): MachineWipeMarker | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(adeHome, MACHINE_WIPE_MARKER_FILE), "utf8")) as MachineWipeMarker;
    return parsed && parsed.version === 1 ? parsed : null;
  } catch {
    return null;
  }
}

function writeMarker(adeHome: string, marker: MachineWipeMarker): void {
  try {
    writeTextAtomic(path.join(adeHome, MACHINE_WIPE_MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // The wipe itself is done; only the retry note is lost.
  }
}

/**
 * Wipe this computer. Never throws: every step is best effort and the marker
 * records what is left for the next start to finish.
 */
export async function runMachineWipe(
  deps: MachineWipeDeps,
  wipe: { baseUrl: string; machineKey: string; nonce: string; requestedAt: number | null },
): Promise<MachineWipeMarker> {
  const now = deps.now ?? Date.now;
  const run = deps.run ?? defaultRun;
  deps.logger.warn("account.machine_wipe_started", { requestedAt: wipe.requestedAt });

  // 1. The receipt, while the identity key still exists.
  let signature: string | null = null;
  try {
    signature = deps.signReceipt(machineWipeReceiptMessage(wipe.machineKey, wipe.nonce));
  } catch (error) {
    // The wipe still runs; the account keeps showing it as not yet confirmed.
    deps.logger.warn("account.machine_wipe_receipt_unsigned", { error: error instanceof Error ? error.message : String(error) });
    signature = null;
  }
  // 2. Projects first: the list lives in the home we are about to delete.
  let roots: string[] = [];
  try {
    roots = [...new Set(deps.projectRoots().filter((root) => typeof root === "string" && root.trim()))];
  } catch {
    roots = [];
  }
  try {
    deps.signOut();
  } catch (error) {
    deps.logger.warn("account.machine_wipe_sign_out_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  // Sign-ins DAEX carried here from the account (Codex, Pi, Kimi, Qwen,
  // OpenCode, Antigravity, Copilot): take each away while it is still the file
  // DAEX wrote, as a DAEX sign-out does. A login the person made or changed
  // since stays. Before the home goes: the list lives in it.
  const carried = await removeCarriedSignIns(deps.adeHome);

  // 3. DAEX data.
  const leftovers: string[] = [];
  const projectEntries = sweepDaexData(deps, roots, leftovers);

  // 4. Keychain items (macOS). One item per call, bounded.
  if (deps.platform === "darwin") {
    for (const service of DAEX_KEYCHAIN_SERVICES) {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (run("security", ["delete-generic-password", "-s", service]).status !== 0) break;
      }
    }
  }

  const receipt = { baseUrl: wipe.baseUrl, machineKey: wipe.machineKey, nonce: wipe.nonce, signature: signature ?? "" };
  const marker: MachineWipeMarker = {
    version: 1,
    wipedAt: now(),
    requestedAt: wipe.requestedAt,
    leftovers,
    receipt,
    desktopCleared: false,
    // This brain's chats can still write a line or two while it shuts down;
    // the next start sweeps the same places once more before anything opens.
    resweepProjectRoots: roots,
  };
  writeMarker(deps.adeHome, marker);

  // 5. Tell the account.
  let sent = false;
  for (let attempt = 0; attempt < 3 && !sent; attempt += 1) {
    sent = await deps.sendReceipt(receipt).catch(() => false);
  }
  if (sent) {
    marker.receipt = null;
    writeMarker(deps.adeHome, marker);
  }
  deps.logger.warn("account.machine_wipe_finished", {
    carriedSignInsRemoved: carried.removed,
    carriedSignInsKept: carried.kept,
    projects: roots.length,
    projectEntries,
    leftovers: leftovers.length,
    receiptPending: marker.receipt !== null,
  });
  return marker;
}

/**
 * On a brain start after a wipe: remove what a held file kept last time (a
 * Windows handle), and send a receipt that did not go out. Cheap when there is
 * no marker (one failed read).
 */
export async function finishMachineWipe(
  deps: Pick<MachineWipeDeps, "adeHome" | "platform" | "sendReceipt" | "logger">,
): Promise<void> {
  const marker = readMarker(deps.adeHome);
  if (!marker || (marker.leftovers.length === 0 && !marker.receipt && !marker.resweepProjectRoots)) return;
  const leftovers: string[] = [];
  if (marker.resweepProjectRoots) {
    sweepDaexData(deps, marker.resweepProjectRoots, leftovers);
    marker.resweepProjectRoots = null;
  }
  for (const target of marker.leftovers) {
    // Only ever paths the wipe itself chose; still, never outside a DAEX folder.
    if (!target.split(/[\\/]/).some((part) => ADE_DIR_NAMES.includes(part) || part.startsWith(".daex") || part.startsWith(".ade"))) continue;
    removeEntry(target, deps.platform, leftovers);
  }
  marker.leftovers = leftovers;
  if (marker.receipt && await deps.sendReceipt(marker.receipt).catch(() => false)) marker.receipt = null;
  writeMarker(deps.adeHome, marker);
  deps.logger.info("account.machine_wipe_resumed", { leftovers: leftovers.length, receiptPending: marker.receipt !== null });
}

/** POST the receipt to the account directory. No bearer: this computer signed out. */
export async function postMachineWipeReceipt(
  receipt: NonNullable<MachineWipeMarker["receipt"]>,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(
      `${receipt.baseUrl.replace(/\/+$/, "")}/account/machines/${encodeURIComponent(receipt.machineKey)}/wipe-receipt`,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ nonce: receipt.nonce, signature: receipt.signature }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
    await response.body?.cancel().catch(() => {});
    // 404: the account forgot the wipe (it was confirmed, or the account is gone). Nothing to retry.
    return response.ok || response.status === 404;
  } catch {
    return false;
  }
}
