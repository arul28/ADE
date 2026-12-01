import fs from "node:fs";
import path from "node:path";
import { resetProviderRuntimeHealth } from "./providerRuntimeHealth";

/**
 * Providers inside Pi whose saved sign-in their own server refused on this
 * machine (an OAuth refresh answered `invalid_grant`). Pi keeps calling such a
 * provider signed in, because its credential is still in auth.json, so the
 * status reads this list instead of trusting the file. Noted by the Pi worker
 * pool when a request fails that way; nothing polls for it.
 *
 * A note lasts until auth.json changes: a sign-in (DAEX's or the Pi CLI's)
 * rewrites the file. Memory only, so a restart forgets it until the next
 * refusal notes it again.
 */
type RefusalNote = { stamp: string; providers: Map<string, string> };

const notesByAuthPath = new Map<string, RefusalNote>();
const NONE: ReadonlyMap<string, string> = new Map();

function noteKey(authPath: string): string {
  const resolved = path.resolve(authPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function authFileStamp(authPath: string): string {
  try {
    const stat = fs.statSync(authPath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

export function notePiSignInRefused(authPath: string, refusal: { providerId: string; providerName: string }): void {
  const key = noteKey(authPath);
  const stamp = authFileStamp(authPath);
  const current = notesByAuthPath.get(key);
  const providers = current?.stamp === stamp ? current.providers : new Map<string, string>();
  const isNew = !providers.has(refusal.providerId);
  providers.set(refusal.providerId, refusal.providerName);
  notesByAuthPath.set(key, { stamp, providers });
  // A turn that worked earlier left Pi's health at "ready", which the status
  // reads over the disk; dropping it also moves the status cache on.
  if (isNew) resetProviderRuntimeHealth("pi");
}

/** Provider id to display name, for the refusals that still stand for this auth.json. */
export function piSignInRefusedProviders(authPath: string): ReadonlyMap<string, string> {
  if (notesByAuthPath.size === 0) return NONE;
  const key = noteKey(authPath);
  const note = notesByAuthPath.get(key);
  if (!note) return NONE;
  if (authFileStamp(authPath) !== note.stamp) {
    notesByAuthPath.delete(key);
    return NONE;
  }
  return note.providers;
}
