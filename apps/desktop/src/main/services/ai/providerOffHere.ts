/**
 * Providers the person turned off on this computer only (Settings › Providers,
 * the computer's check). For a provider whose login DAEX does not own:
 * Copilot uses the GitHub CLI's login, which git uses too, so turning Copilot
 * off here stops DAEX from using it and never touches that login.
 *
 * One small file in the machine's DAEX home, never the project config:
 * `ai.disabledProviders` follows the account, so it turns a provider off on
 * every computer.
 */

import fs from "node:fs";
import path from "node:path";

import { resolveMachineAdeDir } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { isRecord } from "../shared/utils";
import { writeFileAtomic } from "../state/durableFile";

const filePath = (adeDir?: string): string => path.join(adeDir ?? resolveMachineAdeDir(process.env), "providers-off-here.json");

/** Read on each model list, so only when the file changed. */
let memo: { file: string; mark: string; off: ReadonlySet<string> } | null = null;

function readOff(adeDir?: string): ReadonlySet<string> {
  const file = filePath(adeDir);
  let mark = "-";
  try {
    const stat = fs.statSync(file);
    mark = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  } catch {
    // No file: nothing is off here.
  }
  if (memo?.file === file && memo.mark === mark) return memo.off;
  let off: ReadonlySet<string> = new Set();
  if (mark !== "-") {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      if (isRecord(parsed) && Array.isArray(parsed.off)) off = new Set(parsed.off.filter((id): id is string => typeof id === "string"));
    } catch {
      // Unreadable: a provider the person did not turn off must keep working.
    }
  }
  memo = { file, mark, off };
  return off;
}

export function isProviderOffHere(provider: string | null | undefined, adeDir?: string): boolean {
  return Boolean(provider) && readOff(adeDir).has(provider!.trim().toLowerCase());
}

export function setProviderOffHere(provider: string, off: boolean, adeDir?: string): void {
  const next = new Set(readOff(adeDir));
  if (off) next.add(provider);
  else next.delete(provider);
  const file = filePath(adeDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify({ off: [...next].sort() })}\n`, { mode: 0o600 });
  memo = null;
}
