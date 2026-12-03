/** lanes_list, git_status, diff_changes and diff_patch. */
import { h, listButton, isObj, num, plural, rows, str } from "./dom";
import { drill, emptyFrame, frame, listBody, scoped, state } from "./frame";
import { canCallTools } from "./host";
import type { BranchDiffChanges, DiffChanges, FileChange, FilePatch, GitStatusResult, LaneRow, Scope } from "./types";

export function viewLanes(r: unknown, scope: Scope): HTMLElement {
  const lanes = rows<LaneRow>(r);
  if (!lanes.length) return emptyFrame(scope, "Lanes", "No lanes");
  const items = lanes.map((l) => {
    const s = isObj(l.status) ? l.status : {};
    const changed = num(s.changedFileCount);
    const ahead = num(s.ahead);
    const behind = num(s.behind);
    const inner = [h("span", { cls: "dot", "data-s": s.dirty ? "warn" : l.archivedAt ? "" : "ok", title: s.dirty ? "Uncommitted changes" : "Clean" }),
      h("span", { cls: "grow", style: "display:flex;flex-direction:column;min-width:0" },
        h("span", { cls: "trunc", style: "font-weight:500" }, str(l.name) || l.id || "Lane"),
        h("span", { cls: "trunc mono small dim" }, str(l.branchRef) ?? "")),
      l.laneType === "primary" ? h("span", { cls: "tag", "data-t": "accent" }, "primary") : null,
      l.archivedAt ? h("span", { cls: "tag" }, "archived") : null,
      s.rebaseInProgress ? h("span", { cls: "tag", "data-t": "warn" }, "rebasing") : null,
      changed ? h("span", { cls: "small t2 num" }, plural(changed, "file")) : null,
      ahead || behind ? h("span", { cls: "small dim num", title: "Ahead / behind " + (l.baseRef || "base") },
        (ahead ? "↑" + ahead : "") + (behind ? " ↓" + behind : "")) : null];
    if (l.id && canCallTools()) {
      return listButton({ cls: "row", onclick: () => drill("diff_changes", scoped(scope, { lane: l.id }), "changes") }, inner);
    }
    return h("div", { cls: "row", role: "listitem" }, inner);
  });
  return frame(scope, "Lanes", lanes.length, listBody(items, 12, "No lanes."));
}
function splitPath(p: string): [string, string] {
  const i = p.lastIndexOf("/");
  return i < 0 ? ["", p] : [p.slice(0, i + 1), p.slice(i + 1)];
}
const KIND_TONE: Record<string, string> = { added: "ok", untracked: "ok", deleted: "crit", renamed: "accent", modified: "warn" };
/** One changed file; it opens its patch when it has one (`mode` null: a whole-branch list, which has no per-file patch mode). */
function fileRow(f: FileChange, mode: "unstaged" | "staged" | null, scope: Scope): HTMLElement {
  const path = str(f.path) ?? "";
  const [dir, base] = splitPath(path);
  const kind = String(f.kind ?? "").toLowerCase();
  const a = num(f.additions);
  const d = num(f.deletions);
  const lane = str(state.args.lane);
  const inner = [h("span", { cls: "dot", "data-s": KIND_TONE[kind] ?? "", title: kind || "changed" }),
    h("span", { cls: "grow trunc" }, h("span", { cls: "dim" }, dir), base),
    kind && kind !== "modified" ? h("span", { cls: "tag", "data-t": KIND_TONE[kind] ?? "" }, kind) : null,
    a !== null ? h("span", { cls: "num small add" }, "+" + a) : null, d !== null ? h("span", { cls: "num small del" }, "−" + d) : null];
  if (lane && path && mode && canCallTools() && kind !== "untracked") {
    return listButton({ cls: "row", onclick: () => drill("diff_patch", scoped(scope, { lane, path, mode }), "diff") }, inner);
  }
  return h("div", { cls: "row", role: "listitem" }, inner);
}
/** `DiffChanges` (staged / unstaged), or with `branch`, `BranchDiffChanges` (files since the base). */
export function viewDiffChanges(r: unknown, scope: Scope): HTMLElement {
  const res = (isObj(r) ? r : {}) as Partial<DiffChanges & BranchDiffChanges>;
  const groups: Array<[string, FileChange[], "unstaged" | "staged" | null]> = Array.isArray(res.files)
    ? [["Since " + (str(res.baseRef) ?? "base"), rows<FileChange>(res.files), null]]
    : [["Unstaged", rows<FileChange>(res.unstaged), "unstaged"], ["Staged", rows<FileChange>(res.staged), "staged"]];
  let total = 0;
  const body = h("div", { cls: "body flush" });
  for (const [label, files, mode] of groups) {
    if (!files.length) continue;
    total += files.length;
    body.appendChild(h("div", { cls: "sec" }, h("span", { cls: "eyebrow" }, label), h("span", { cls: "count" }, String(files.length))));
    const list = listBody(files.map((f) => fileRow(f, mode, scope)), 15, "");
    list.className = "";
    body.appendChild(list);
  }
  if (!total) return emptyFrame(scope, "Changes", "Clean working tree");
  return frame(scope, "Changes", total, body);
}
export function viewGitStatus(r: unknown, scope: Scope): HTMLElement {
  const st = (isObj(r) ? r : {}) as Partial<GitStatusResult>;
  const laneObj = isObj(st.lane) ? st.lane : null;
  const laneStatus = laneObj && isObj(laneObj.status) ? laneObj.status : null;
  const upstream = isObj(st.status) ? st.status : null;
  const diff = isObj(st.diff) ? st.diff : null;
  const gcs = isObj(st.gitConflictState) ? st.gitConflictState : null;

  const laneId = str(laneObj?.id) ?? str(st.laneId) ?? str(state.args.lane);
  const title = str(laneObj?.branchRef) ?? str(laneStatus?.headBranchRef) ?? str(upstream?.upstreamRef) ?? str(laneObj?.name) ?? "Git status";
  const ahead = num(laneStatus?.ahead) ?? num(upstream?.ahead) ?? 0;
  const behind = num(laneStatus?.behind) ?? num(upstream?.behind) ?? 0;
  const staged = num(laneStatus?.staged) ?? num(diff?.stagedCount) ?? 0;
  const unstaged = num(laneStatus?.unstaged) ?? num(diff?.unstagedCount) ?? 0;
  const untracked = num(laneStatus?.untracked) ?? 0;
  const changed = num(laneStatus?.changedFileCount) ?? (staged + unstaged + untracked);
  const conflicts = Array.isArray(gcs?.conflictedFiles)
    ? gcs.conflictedFiles.map((c) => str(c)).filter((c): c is string => !!c)
    : [];
  const rebasing = laneStatus?.rebaseInProgress === true || (str(st.rebaseStatus) !== null && str(st.rebaseStatus) !== "idle") || gcs?.inProgress === true;
  const hasFull = !!(laneObj || diff || gcs);
  const dirty = laneStatus?.dirty === true || diff?.hasChanges === true || changed > 0 || conflicts.length > 0;
  const upState = str(upstream?.upstreamState);

  const badgeTone = conflicts.length ? "crit"
    : rebasing || upstream?.diverged === true || upState === "diverged" ? "warn"
    : dirty ? "warn"
    : upState === "none" ? ""
    : "ok";
  const badgeText = conflicts.length ? plural(conflicts.length, "conflict")
    : rebasing ? (str(gcs?.kind) || "rebasing")
    : hasFull ? (dirty ? plural(changed, "change") : "clean")
    : upState === "none" ? "no upstream"
    : upState ? upState.replace(/_/g, " ")
    : "synced";

  const headExtra = h("span", { style: "display:inline-flex;align-items:center;gap:6px" },
    h("span", { cls: "tag", "data-t": badgeTone }, badgeText),
    ahead || behind ? h("span", { cls: "small dim num", title: laneStatus?.comparedTo ? "Compared to " + laneStatus.comparedTo : undefined },
      (ahead ? "↑" + ahead : "") + (ahead && behind ? " " : "") + (behind ? "↓" + behind : "")) : null);

  const canDrillDiff = !!(laneId && canCallTools());
  const details: Array<Node | null> = [];
  if (laneObj?.name && str(laneObj.name) !== title) details.push(h("span", { cls: "lane" }, str(laneObj.name)!));
  if (hasFull) {
    const parts: string[] = [];
    if (staged) parts.push(`${staged} staged`);
    if (unstaged) parts.push(`${unstaged} unstaged`);
    if (untracked) parts.push(`${untracked} untracked`);
    if (parts.length) details.push(h("span", { cls: "small t2 mono" }, parts.join(" · ")));
    if (laneStatus?.comparedTo) details.push(h("span", { cls: "small dim" }, "vs " + laneStatus.comparedTo));
  } else if (upstream) {
    if (upstream.upstreamRef) details.push(h("span", { cls: "small mono dim" }, upstream.upstreamRef));
    if (upstream.recommendedAction) details.push(h("span", { cls: "small dim" }, "next: " + upstream.recommendedAction));
  }

  const diffBtn = canDrillDiff && (dirty || !hasFull)
    ? h("button", { cls: "btn sm ghost", type: "button", onclick: () => drill("diff_changes", scoped(scope, { lane: laneId }), "changes") }, "View changes")
    : null;

  if (!conflicts.length && !details.length) {
    return frame(scope, title, null, null, { compact: true, headExtra: h("span", { cls: "empty-inline" }, headExtra, diffBtn) });
  }

  const body = h("div", null);
  if (details.length || diffBtn) {
    body.appendChild(h("div", { cls: "foot", style: "border-top:0" },
      details.filter((n): n is Node => n !== null),
      diffBtn ? h("span", { cls: "foot-spacer" }) : null,
      diffBtn));
  }
  if (conflicts.length) {
    const list = h("div", { cls: "body flush", style: "border-top:1px solid var(--rule)" });
    list.appendChild(h("div", { cls: "sec" }, h("span", { cls: "eyebrow" }, "Conflicts"), h("span", { cls: "count" }, String(conflicts.length))));
    for (const c of conflicts.slice(0, 12)) list.appendChild(h("div", { cls: "row" }, h("span", { cls: "dot", "data-s": "crit" }), h("span", { cls: "grow trunc mono small" }, c)));
    body.appendChild(list);
  }
  return frame(scope, title, null, body, { headExtra });
}
export function viewDiffPatch(r: unknown, scope: Scope): HTMLElement {
  const res = (isObj(r) ? r : {}) as Partial<FilePatch>;
  const patch = typeof res.patch === "string" ? res.patch : "";
  const path = str(res.path) ?? str(state.args.path) ?? "Diff";
  const box = h("div", { cls: "diff", role: "region", "aria-label": "Diff of " + path, tabindex: "0" });
  if (res.isBinary === true) box.appendChild(h("div", { cls: "f", style: "padding:10px 14px" }, "Binary file; no text diff."));
  else if (!patch) box.appendChild(h("div", { cls: "f", style: "padding:10px 14px" }, "No changes in this file."));
  else {
    const lines = patch.replace(/\n$/, "").split("\n");
    const cap = Math.min(lines.length, 1500);
    for (let i = 0; i < cap; i++) {
      const l = lines[i]!;
      let c = "";
      if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(l)) c = "f";
      else if (l.charAt(0) === "@") c = "h";
      else if (l.charAt(0) === "+") c = "p";
      else if (l.charAt(0) === "-") c = "m";
      box.appendChild(h("div", { cls: c }, l || " "));
    }
    if (lines.length > cap || res.isTruncated === true) box.appendChild(h("div", { cls: "f" }, lines.length > cap ? (lines.length - cap) + " more lines not shown" : "The rest of this patch is not shown"));
  }
  const a = num(res.additions);
  const d = num(res.deletions);
  return frame(scope, splitPath(path)[1] || path, null, box, {
    headExtra: h("span", { style: "display:inline-flex;gap:6px;margin-left:4px" },
      a !== null ? h("span", { cls: "num small add" }, "+" + a) : null, d !== null ? h("span", { cls: "num small del" }, "−" + d) : null),
  });
}
