/**
 * The warning lines DAEX gives about the main checkout's state: uncommitted
 * files, and how far its branch is behind its upstream as last fetched (no
 * fetch is made for them). Warnings only.
 *
 * - `new-lane`: a lane that starts from the main checkout's branch (the chat
 *   launch service). The lane starts without the uncommitted files, and from
 *   the older branch.
 * - `chat`: a chat that runs in the main checkout itself
 *   (`daex chat create --lane <main checkout>`). It works among those files,
 *   on the older branch.
 */
export function mainCheckoutNoteLines(args: {
  for: "new-lane" | "chat";
  /** Uncommitted entries (untracked included); 0 says nothing. */
  uncommittedFiles: number;
  /** Commits the branch is behind its upstream, as last fetched; 0 or less says nothing. */
  behind: number;
  /** The upstream's name (`origin/main`), when known. */
  upstream: string | null;
  branch: string | null;
}): string[] {
  const notes: string[] = [];
  const files = Math.max(0, Math.floor(args.uncommittedFiles));
  if (files > 0) {
    const plural = files === 1 ? "" : "s";
    notes.push(args.for === "new-lane"
      ? `The main checkout has ${files} uncommitted file${plural}; the lane starts without them.`
      : `The main checkout has ${files} uncommitted file${plural}; this chat works among them.`);
  }
  const behind = Math.max(0, Math.floor(args.behind));
  if (behind > 0) {
    const commits = `${behind} commit${behind === 1 ? "" : "s"}`;
    const upstream = args.upstream?.trim() || "its upstream";
    const branch = args.branch?.trim() ? `its older ${args.branch.trim()}` : "an older commit";
    notes.push(args.for === "new-lane"
      ? `The main checkout is ${commits} behind ${upstream} (as last fetched); the lane starts from ${branch}.`
      : `The main checkout is ${commits} behind ${upstream} (as last fetched); this chat works on ${branch}.`);
  }
  return notes;
}
