import fs from "node:fs";
import { rootSpellings } from "./moveGitLinks";
import { listMoveRecords } from "./moveJournal";

/** Whether `candidate` is the project's own folder now: one of its spellings, or the same folder on disk (another case of its name). */
function isCurrentFolder(candidate: string, spellings: readonly string[], current: fs.Stats | null): boolean {
  if (spellings.includes(candidate)) return true;
  if (!current) return false;
  try {
    const stat = fs.statSync(candidate);
    return stat.dev === current.dev && stat.ino === current.ino;
  } catch {
    return false;
  }
}

/**
 * Folders this project was moved out of, newest first, following a chain of
 * moves. The project's own folder is never one of them: after A → B → A (or a
 * case-only rename) the paths under A are current, not stale.
 */
export function previousProjectRoots(projectRoot: string): string[] {
  const records = listMoveRecords()
    .filter((record) => record.state === "done" && record.finishedAt != null)
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
  const ownSpellings = rootSpellings(projectRoot);
  let ownStat: fs.Stats | null = null;
  try {
    ownStat = fs.statSync(projectRoot);
  } catch {
    // a project that isn't on disk now: its spellings alone decide
  }
  const roots: string[] = [];
  const seen = new Set<string>();
  let frontier: Array<{ spellings: string[]; before: number | null }> = [
    { spellings: ownSpellings, before: null },
  ];
  for (let hops = 0; hops < 10 && frontier.length; hops += 1) {
    const next: typeof frontier = [];
    for (const entry of frontier) {
      const record = records.find((candidate) => entry.spellings.includes(candidate.destinationRoot)
        && (entry.before === null || (candidate.finishedAt ?? Infinity) < entry.before));
      if (!record || seen.has(record.moveId)) continue;
      seen.add(record.moveId);
      // A move out of the project's own folder is still followed, to the
      // folders before it, but the folder itself is not listed.
      if (!isCurrentFolder(record.sourceRoot, ownSpellings, ownStat) && !roots.includes(record.sourceRoot)) {
        roots.push(record.sourceRoot);
      }
      next.push({ spellings: rootSpellings(record.sourceRoot), before: record.finishedAt });
    }
    frontier = next;
  }
  return roots;
}

