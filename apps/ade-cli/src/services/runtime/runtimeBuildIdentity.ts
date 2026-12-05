import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

type CachedFileHash = {
  stamp: string;
  hash: string;
};

const MAX_CACHED_FILE_HASHES = 32;
const fileHashCache = new Map<string, CachedFileHash>();

function fileStamp(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function rememberFileHash(resolvedPath: string, entry: CachedFileHash): void {
  fileHashCache.delete(resolvedPath);
  fileHashCache.set(resolvedPath, entry);
  while (fileHashCache.size > MAX_CACHED_FILE_HASHES) {
    const oldest = fileHashCache.keys().next().value;
    if (oldest === undefined) break;
    fileHashCache.delete(oldest);
  }
}

/**
 * Streaming SHA-256 of a runtime binary/bundle, memoized by its bigint stat
 * stamp (`dev:ino:size:mtimeNs:ctimeNs`).
 *
 * Avoids both the 18 MB single-Buffer allocation of `readFileSync(cli.cjs)`
 * and duplicate full-file hashes during startup (both `serviceManager/common`
 * and `cli.ts` ask for the same `cli.cjs` digest before `daex serve` listens).
 */
export function computeRuntimeBuildHash(filePath: string): string | null {
  const resolved = path.resolve(filePath);
  let fd: number | null = null;
  try {
    const stat = fs.statSync(resolved, { bigint: true });
    if (!stat.isFile()) return null;
    const stamp = fileStamp(stat);
    const cached = fileHashCache.get(resolved);
    if (cached && cached.stamp === stamp) return cached.hash;

    fd = fs.openSync(resolved, "r");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    }
    const digest = hash.digest("hex");
    rememberFileHash(resolved, { stamp, hash: digest });
    return digest;
  } catch {
    fileHashCache.delete(resolved);
    return null;
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

export async function computeRuntimeBuildHashAsync(
  filePath: string,
): Promise<string | null> {
  const resolved = path.resolve(filePath);
  let handle: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(resolved, { bigint: true });
    if (!stat.isFile()) return null;
    const stamp = fileStamp(stat);
    const cached = fileHashCache.get(resolved);
    if (cached && cached.stamp === stamp) return cached.hash;

    handle = await fs.promises.open(resolved, "r");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    }
    const digest = hash.digest("hex");
    rememberFileHash(resolved, { stamp, hash: digest });
    return digest;
  } catch {
    fileHashCache.delete(resolved);
    return null;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

/**
 * A cheap build identity: the version, and the bundle's size and time so two
 * builds of one version still differ. A stat, not a hash of the bundle;
 * the restart-loop report compares it at every brain start.
 */
export function computeRuntimeBuildStamp(filePath: string, version: string): string {
  try {
    const stat = fs.statSync(filePath);
    return `${version}+${stat.size}-${Math.round(stat.mtimeMs)}`;
  } catch {
    return version;
  }
}
