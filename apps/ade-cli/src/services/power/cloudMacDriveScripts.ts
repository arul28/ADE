/**
 * A DAEX Cloud Mac's drive keeps the scripts its template was built with
 * (`~/drive/.daex`: boot, supervisor, update, screen, and bin/timeout), and a
 * template is built rarely. The runtime archive carries the scripts of its own
 * release (`<ADE_RUNTIME_ROOT>/cloud-mac`, package-native-deps.mjs), so a brain
 * that starts on a cloud Mac brings the drive's scripts to its build's: the
 * next session boots with them. Then it runs the screen grant once, so a drive
 * whose old supervisor knew no grant gets its screen in this session too.
 *
 * Each script is parsed (bash, or perl for bin/timeout) before any is
 * replaced, and each replace is a rename, so a running supervisor (bash reads a script as it goes) keeps the
 * file it opened. A drive whose scripts a newer DAEX wrote is left alone.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { compareUpdateVersions } from "../../../../desktop/src/shared/updateVersions";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";

const execFileAsync = promisify(execFile);
const VERSION_STAMP = ".scripts-version";
const NEW_SUFFIX = ".daex-new";

async function listEntries(root: string, relative = ""): Promise<string[]> {
  const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries) {
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) found.push(...await listEntries(root, name));
    else if (entry.isFile() || entry.isSymbolicLink()) found.push(name);
  }
  return found;
}

/** Writes `<dest>.daex-new` when the drive's copy differs; null when it is the same. */
async function stageEntry(source: string, destination: string): Promise<string | null> {
  const staged = `${destination}${NEW_SUFFIX}`;
  const stat = await fs.lstat(source);
  if (stat.isSymbolicLink()) {
    const target = await fs.readlink(source);
    if (await fs.readlink(destination).catch(() => null) === target) return null;
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.rm(staged, { force: true });
    await fs.symlink(target, staged);
    return staged;
  }
  const content = await fs.readFile(source);
  const current = await fs.readFile(destination).catch(() => null);
  if (current?.equals(content)) return null;
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(staged, content, { mode: 0o755 });
  await fs.chmod(staged, 0o755);
  // Each script is parsed by its own interpreter first: bash for the scripts, perl for bin/timeout.
  const check = destination.endsWith(".sh")
    ? ["/bin/bash", "-n"]
    : content.subarray(0, 32).toString("utf8").startsWith("#!/usr/bin/perl") ? ["/usr/bin/perl", "-c"] : null;
  if (check) {
    await execFileAsync(check[0], [check[1], staged], { timeout: 10_000 }).catch(async (error: unknown) => {
      await fs.rm(staged, { force: true });
      throw error;
    });
  }
  return staged;
}

export async function refreshCloudMacDriveScripts(input: {
  runtimeRoot: string;
  version: string;
  adeHome: string;
  logger: Logger;
  driveRoot?: string;
}): Promise<void> {
  const source = path.join(input.runtimeRoot, "cloud-mac");
  const driveRoot = input.driveRoot ?? path.join(os.homedir(), "drive", ".daex");
  // Only a drive laid out by a template, and only a runtime that carries the scripts.
  try {
    await fs.access(path.join(source, "supervise.sh"));
    await fs.access(path.join(driveRoot, "env.sh"));
  } catch {
    return;
  }
  const stamp = (await fs.readFile(path.join(driveRoot, VERSION_STAMP), "utf8").catch(() => "")).trim();
  if (stamp && compareUpdateVersions(stamp, input.version) > 0) return;

  const staged: Array<{ from: string; to: string }> = [];
  try {
    for (const relative of await listEntries(source)) {
      const destination = path.join(driveRoot, relative);
      const from = await stageEntry(path.join(source, relative), destination);
      if (from) staged.push({ from, to: destination });
    }
  } catch (error) {
    await Promise.all(staged.map(({ from }) => fs.rm(from, { force: true })));
    input.logger.warn("cloud_mac.drive_scripts_refresh_failed", { error: error instanceof Error ? error.message : String(error) });
    return;
  }
  // A rename that fails leaves the rest unrenamed and no stamp: the next start tries again.
  let renamed = 0;
  try {
    for (const { from, to } of staged) {
      await fs.rename(from, to);
      renamed += 1;
    }
  } catch (error) {
    await Promise.all(staged.slice(renamed).map(({ from }) => fs.rm(from, { force: true })));
    input.logger.warn("cloud_mac.drive_scripts_refresh_failed", {
      error: error instanceof Error ? error.message : String(error),
      renamed: staged.slice(0, renamed).map(({ to }) => path.relative(driveRoot, to)),
    });
    return;
  }
  if (stamp !== input.version) await fs.writeFile(path.join(driveRoot, VERSION_STAMP), `${input.version}\n`);
  if (staged.length > 0) {
    input.logger.info("cloud_mac.drive_scripts_refreshed", { version: input.version, files: staged.map(({ to }) => path.relative(driveRoot, to)) });
  }

  // The grant marks what it saw, so this is a no-op when the supervisor already granted this session.
  try {
    await fs.access(path.join(driveRoot, "screen.sh"));
    await execFileAsync(
      "/bin/bash",
      ["-c", '. "$1/env.sh" && . "$1/screen.sh" && daex_grant_screen "$2"', "daex", driveRoot, path.join(input.adeHome, "logs", "brain-entrypoint.log")],
      { timeout: 30_000 },
    );
  } catch (error) {
    input.logger.warn("cloud_mac.screen_grant_failed", { error: error instanceof Error ? error.message : String(error) });
  }
}
