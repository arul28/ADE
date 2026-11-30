import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ADE_DIR_NAMES } from "../../../../desktop/src/shared/adeDirNames";
import { ADE_LAYOUT_DEFINITIONS } from "../../../../desktop/src/shared/adeLayout";
import {
  MACHINE_WIPE_MARKER_FILE,
  type MachineWipeMarker,
} from "../../../../desktop/src/shared/machineWipe";
import { writeTextAtomic } from "../../../../desktop/src/main/services/shared/utils";
import {
  readAppliedState,
  removeApplied,
  type AppliedEntry,
} from "../../../../desktop/src/main/services/providerLogins/providerLoginApply";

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
 * 5. Send the receipt, only once nothing is left. The marker file, written
 *    before anything is deleted, lets the next brain start finish the rest and
 *    send it then.
 *
 * Provider CLIs' own sign-ins outside DAEX (`~/.claude`, `~/.codex`, …) are
 * the person's, and stay.
 */

/** Machine-home entries a wipe keeps: installed program files, not data. */
const KEPT_HOME_ENTRIES = [
  MACHINE_WIPE_MARKER_FILE,
  "tools",
  "bin",
  "sock",
  // Lane worktrees a project put under the machine home are the person's code.
  "worktrees",
];
/** Kept inside `<home>/runtime`: the running brain's own lock. */
const KEPT_RUNTIME_ENTRIES = ["brain-run"];
/**
 * A project's DAEX folder entries that are the person's work, kept whether or
 * not git tracks them. Anything else git tracks is kept too, file by file.
 */
const KEPT_PROJECT_ENTRIES = [
  "worktrees",
  ".gitignore",
  "ade.yaml",
  "templates",
  "skills",
  "workflows",
  "project-icons",
];
/**
 * When git cannot say what a project tracks, only these go: the entries DAEX
 * keeps out of git by design (`ADE_LAYOUT_DEFINITIONS`, kind `ignored`), plus
 * the database's side files and chat attachments.
 */
const KNOWN_LOCAL_PROJECT_ENTRIES = [
  ...ADE_LAYOUT_DEFINITIONS
    .filter((entry) => entry.kind === "ignored" && entry.relativePath !== "worktrees" && !entry.relativePath.includes("/"))
    .map((entry) => entry.relativePath),
  "attachments",
];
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

/** What one sweep could not finish. Any of it holds the receipt back. */
type SweepOutcome = {
  /** Paths a held file kept (Windows); retried by path. */
  leftovers: string[];
  /** A folder could not be listed: the whole sweep runs again next start. */
  unreadable: boolean;
};

/** A name as the file system compares it: Windows ignores case. */
function nameKey(name: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? name.toLowerCase() : name;
}

function keySet(names: readonly string[], platform: NodeJS.Platform): Set<string> {
  return new Set(names.map((name) => nameKey(name, platform)));
}

function removeEntry(target: string, platform: NodeJS.Platform, out: SweepOutcome): void {
  try {
    fs.rmSync(target, {
      recursive: true,
      force: true,
      // Windows lets go of a file only when its last handle closes.
      ...(platform === "win32" ? { maxRetries: 20, retryDelay: 250 } : { maxRetries: 2, retryDelay: 100 }),
    });
  } catch {
    out.leftovers.push(target);
  }
}

/** A folder's entries; [] when it does not exist, null when it exists and cannot be read. */
function listDir(dir: string): string[] | null {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
}

function isRealDirectory(target: string): boolean {
  try {
    return fs.lstatSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The files git tracks under a project's DAEX folder (paths below it, `/`
 * separated, compared as the file system does), and every folder above them.
 * Null when git cannot say.
 */
function gitTracked(root: string, adeDirName: string, platform: NodeJS.Platform): { files: Set<string>; dirs: Set<string> } | null {
  const result = spawnSync("git", ["-C", root, "ls-files", "-z", "--", adeDirName], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  const files = new Set<string>();
  const dirs = new Set<string>();
  const prefix = nameKey(`${adeDirName}/`, platform);
  for (const file of result.stdout.split("\0")) {
    const key = nameKey(file, platform);
    if (!key.startsWith(prefix)) continue;
    const below = key.slice(prefix.length);
    if (!below) continue;
    files.add(below);
    const parts = below.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) dirs.add(parts.slice(0, depth).join("/"));
  }
  return { files, dirs };
}

/**
 * Removes what git does not track below `dir`, keeping each tracked file and
 * the folders above it: a committed `.ade/transcripts/README.md` keeps that
 * file, never the private chats beside it.
 */
function sweepUntracked(
  dir: string,
  below: string,
  tracked: { files: Set<string>; dirs: Set<string> },
  platform: NodeJS.Platform,
  out: SweepOutcome,
): void {
  const entries = listDir(dir);
  if (entries === null) {
    out.unreadable = true;
    return;
  }
  for (const entry of entries) {
    const key = nameKey(below ? `${below}/${entry}` : entry, platform);
    if (tracked.files.has(key)) continue;
    const target = path.join(dir, entry);
    if (tracked.dirs.has(key) && isRealDirectory(target)) {
      sweepUntracked(target, key, tracked, platform, out);
      continue;
    }
    removeEntry(target, platform, out);
  }
}

/** Deletes DAEX's local files in one project. Never its own files, git data, committed DAEX files or lanes. */
function wipeProject(root: string, platform: NodeJS.Platform, out: SweepOutcome): void {
  const kept = keySet(KEPT_PROJECT_ENTRIES, platform);
  const knownLocal = keySet(KNOWN_LOCAL_PROJECT_ENTRIES, platform);
  for (const name of ADE_DIR_NAMES) {
    const adeDir = path.join(root, name);
    // A link (the renamed folder points at the other name) is followed by the other pass.
    if (!isRealDirectory(adeDir)) continue;
    const entries = listDir(adeDir);
    if (entries === null) {
      out.unreadable = true;
      continue;
    }
    const tracked = gitTracked(root, name, platform);
    for (const entry of entries) {
      const key = nameKey(entry, platform);
      if (kept.has(key)) continue;
      const target = path.join(adeDir, entry);
      if (!tracked) {
        // Git could not answer (timeout, dubious ownership): take only what
        // DAEX keeps out of git by design, never a file a project may commit.
        if (knownLocal.has(key) || key.startsWith("ade.db")) removeEntry(target, platform, out);
        continue;
      }
      if (tracked.files.has(key)) continue;
      if (tracked.dirs.has(key) && isRealDirectory(target)) {
        sweepUntracked(target, key, tracked, platform, out);
        continue;
      }
      removeEntry(target, platform, out);
    }
  }
}

/** Deletes DAEX's data in the home and in each project. */
function sweepDaexData(deps: Pick<MachineWipeDeps, "adeHome" | "platform">, roots: readonly string[]): SweepOutcome {
  const out: SweepOutcome = { leftovers: [], unreadable: false };
  for (const root of roots) wipeProject(root, deps.platform, out);
  const keptHome = keySet(KEPT_HOME_ENTRIES, deps.platform);
  const keptRuntime = keySet(KEPT_RUNTIME_ENTRIES, deps.platform);
  const entries = listDir(deps.adeHome);
  if (entries === null) out.unreadable = true;
  for (const entry of entries ?? []) {
    const key = nameKey(entry, deps.platform);
    if (keptHome.has(key)) continue;
    if (key === "runtime") {
      const runtimeDir = path.join(deps.adeHome, entry);
      const inner = listDir(runtimeDir);
      if (inner === null) out.unreadable = true;
      for (const name of inner ?? []) {
        if (!keptRuntime.has(nameKey(name, deps.platform))) removeEntry(path.join(runtimeDir, name), deps.platform, out);
      }
      continue;
    }
    removeEntry(path.join(deps.adeHome, entry), deps.platform, out);
  }
  return out;
}

/**
 * Sign-ins DAEX carried here from the account (Codex, Pi, Kimi, Qwen,
 * OpenCode, Antigravity, Copilot): take each away while it is still the file
 * DAEX wrote, as a DAEX sign-out does. A login the person made or changed
 * since stays. Returns the entries whose removal failed (a busy OpenCode
 * store), to retry.
 */
async function removeCarriedSignIns(entries: readonly AppliedEntry[]): Promise<AppliedEntry[]> {
  const failed: AppliedEntry[] = [];
  for (const entry of entries) {
    try {
      await removeApplied(entry);
    } catch {
      failed.push(entry);
    }
  }
  return failed;
}

function readMarker(adeHome: string): MachineWipeMarker | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(adeHome, MACHINE_WIPE_MARKER_FILE), "utf8")) as MachineWipeMarker;
    if (!parsed || parsed.version !== 1) return null;
    return {
      ...parsed,
      leftovers: Array.isArray(parsed.leftovers) ? parsed.leftovers : [],
      pendingCarriedSignIns: Array.isArray(parsed.pendingCarriedSignIns) ? parsed.pendingCarriedSignIns : [],
    };
  } catch {
    return null;
  }
}

function writeMarker(adeHome: string, marker: MachineWipeMarker, logger: MachineWipeDeps["logger"]): boolean {
  try {
    writeTextAtomic(path.join(adeHome, MACHINE_WIPE_MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 });
    return true;
  } catch (error) {
    logger.warn("account.machine_wipe_marker_write_failed", { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/** Nothing is left to remove, so the receipt may say "wiped". */
function wipeIsComplete(marker: MachineWipeMarker): boolean {
  return marker.leftovers.length === 0
    && marker.pendingCarriedSignIns.length === 0
    && !marker.sweepIncomplete;
}

async function sendReceiptIfComplete(
  deps: Pick<MachineWipeDeps, "adeHome" | "sendReceipt" | "logger">,
  marker: MachineWipeMarker,
  attempts: number,
): Promise<void> {
  if (!marker.receipt || !wipeIsComplete(marker)) return;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await deps.sendReceipt(marker.receipt).catch(() => false)) {
      marker.receipt = null;
      writeMarker(deps.adeHome, marker, deps.logger);
      return;
    }
  }
}

/**
 * Wipe this computer. Never throws: every step is best effort, and the marker
 * (written before anything is deleted) records what is left, so the next
 * start finishes it. The receipt goes only once nothing is left.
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
  }
  // 2. What the wipe needs that lives in the home it deletes: the project
  // list and the record of copied sign-ins.
  let roots: string[] = [];
  try {
    roots = [...new Set(deps.projectRoots().filter((root) => typeof root === "string" && root.trim()))];
  } catch (error) {
    deps.logger.warn("account.machine_wipe_projects_unreadable", { error: error instanceof Error ? error.message : String(error) });
  }
  const carried = Object.values(readAppliedState(deps.adeHome)?.applied ?? {});
  // Written before anything is deleted: a brain stopped mid-wipe finishes it
  // on its next start (`finishMachineWipe`) from this alone.
  const marker: MachineWipeMarker = {
    version: 1,
    wipedAt: now(),
    requestedAt: wipe.requestedAt,
    leftovers: [],
    receipt: { baseUrl: wipe.baseUrl, machineKey: wipe.machineKey, nonce: wipe.nonce, signature: signature ?? "" },
    desktopCleared: false,
    // This brain's chats can still write a line or two while it shuts down;
    // the next start sweeps the same places once more before anything opens.
    resweepProjectRoots: roots,
    pendingCarriedSignIns: carried,
    sweepIncomplete: true,
  };
  writeMarker(deps.adeHome, marker, deps.logger);

  try {
    deps.signOut();
  } catch (error) {
    deps.logger.warn("account.machine_wipe_sign_out_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  marker.pendingCarriedSignIns = await removeCarriedSignIns(carried);

  // 3. DAEX data.
  const swept = sweepDaexData(deps, roots);
  marker.leftovers = swept.leftovers;
  marker.sweepIncomplete = swept.unreadable;

  // 4. Keychain items (macOS). One item per call, bounded.
  if (deps.platform === "darwin") {
    for (const service of DAEX_KEYCHAIN_SERVICES) {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (run("security", ["delete-generic-password", "-s", service]).status !== 0) break;
      }
    }
  }
  writeMarker(deps.adeHome, marker, deps.logger);

  // 5. Tell the account, only when nothing is left.
  await sendReceiptIfComplete(deps, marker, 3);
  deps.logger.warn("account.machine_wipe_finished", {
    carriedSignInsPending: marker.pendingCarriedSignIns.length,
    projects: roots.length,
    leftovers: marker.leftovers.length,
    sweepIncomplete: marker.sweepIncomplete,
    receiptPending: marker.receipt !== null,
  });
  return marker;
}

/**
 * On a brain start after a wipe: finish what the last one left (a stop
 * mid-wipe, a held file, a busy store, an unreadable folder), sweep once more,
 * and send the receipt once nothing is left. One failed read when this
 * computer was never wiped.
 */
export async function finishMachineWipe(
  deps: Pick<MachineWipeDeps, "adeHome" | "platform" | "sendReceipt" | "logger">,
): Promise<void> {
  const marker = readMarker(deps.adeHome);
  if (!marker) return;
  if (!marker.receipt && !marker.resweepProjectRoots && wipeIsComplete(marker)) return;
  marker.pendingCarriedSignIns = await removeCarriedSignIns(marker.pendingCarriedSignIns as AppliedEntry[]);
  const leftovers: string[] = [];
  let unreadable = false;
  if (marker.resweepProjectRoots) {
    const swept = sweepDaexData(deps, marker.resweepProjectRoots);
    leftovers.push(...swept.leftovers);
    unreadable = swept.unreadable;
    // Keep the roots while a folder could not be read, so the next start tries again.
    if (!unreadable) marker.resweepProjectRoots = null;
  }
  const retry: SweepOutcome = { leftovers: [], unreadable: false };
  for (const target of marker.leftovers) {
    // Only ever paths the wipe itself chose; still, never outside a DAEX folder.
    if (!target.split(/[\\/]/).some((part) => part.toLowerCase().startsWith(".daex") || part.toLowerCase().startsWith(".ade"))) continue;
    removeEntry(target, deps.platform, retry);
  }
  marker.leftovers = [...new Set([...leftovers, ...retry.leftovers])];
  marker.sweepIncomplete = unreadable;
  writeMarker(deps.adeHome, marker, deps.logger);
  await sendReceiptIfComplete(deps, marker, 1);
  deps.logger.info("account.machine_wipe_resumed", {
    leftovers: marker.leftovers.length,
    carriedSignInsPending: marker.pendingCarriedSignIns.length,
    sweepIncomplete: marker.sweepIncomplete,
    receiptPending: marker.receipt !== null,
  });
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
