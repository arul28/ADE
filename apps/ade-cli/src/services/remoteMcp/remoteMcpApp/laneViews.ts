/** `lanes_list`, `git_status`, `diff_changes` and `diff_patch`. */
import { laneDisplayName } from "../../../../../desktop/src/shared/laneDisplayName";
import { h, listButton, isObj, num, plural, rows, str } from "./dom";
import { compactFrame, drill, emptyFrame, frame, listBody, scoped, state } from "./frame";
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
    const name = laneDisplayName({ name: str(l.name) ?? "", laneType: l.laneType }) || l.id || "Lane";
    const inner = [h("span", { cls: "dot", "data-s": s.dirty ? "warn" : l.archivedAt ? "" : "ok", title: s.dirty ? "Uncommitted changes" : "Clean" }),
      h("span", { cls: "grow col-stack" },
        h("span", { cls: "trunc", style: "font-weight:500" }, name),
        h("span", { cls: "trunc mono small dim" }, str(l.branchRef) ?? "")),
      l.laneType === "primary" && name !== "Main checkout" ? h("span", { cls: "tag", "data-t": "accent" }, "main checkout") : null,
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
  return frame(scope, "Lanes", lanes.length, listBody(items, 12, ""));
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

function gitBadge(opts: {
  conflicts: number;
  rebasing: boolean;
  conflictKind: string | null;
  diverged: boolean;
  hasFull: boolean;
  dirty: boolean;
  changed: number;
  upState: string | null;
}): [string, string] {
  if (opts.conflicts) return ["crit", plural(opts.conflicts, "conflict")];
  if (opts.rebasing) return ["warn", opts.conflictKind || "rebasing"];
  if (opts.diverged) return ["warn", "diverged"];
  if (opts.hasFull) return opts.dirty ? ["warn", plural(opts.changed, "change")] : ["ok", "clean"];
  if (opts.upState === "missing") return ["warn", "upstream missing"];
  if (opts.upState === "none") return ["", "no upstream"];
  if (opts.upState) return ["ok", opts.upState.replace(/_/g, " ")];
  return ["ok", "synced"];
}

export function viewGitStatus(r: unknown, scope: Scope): HTMLElement {
  const st = (isObj(r) ? r : {}) as Partial<GitStatusResult>;
  const laneObj = isObj(st.lane) ? st.lane : null;
  const laneStatus = laneObj && isObj(laneObj.status) ? laneObj.status : null;
  const upstream = isObj(st.status) ? st.status : null;
  const diff = isObj(st.diff) ? st.diff : null;
  const gcs = isObj(st.gitConflictState) ? st.gitConflictState : null;

  const laneId = str(laneObj?.id) ?? str(st.laneId) ?? str(state.args.lane);
  const laneLabel = laneObj ? laneDisplayName({ name: str(laneObj.name) ?? "", laneType: laneObj.laneType }) : null;
  const upRef = str(upstream?.upstreamRef);
  const title = str(laneObj?.branchRef) ?? str(laneStatus?.headBranchRef) ?? upRef ?? laneLabel ?? "Git status";
  const ahead = num(laneStatus?.ahead) ?? num(upstream?.ahead) ?? 0;
  const behind = num(laneStatus?.behind) ?? num(upstream?.behind) ?? 0;
  const staged = num(laneStatus?.staged) ?? num(diff?.stagedCount) ?? 0;
  const unstaged = num(laneStatus?.unstaged) ?? num(diff?.unstagedCount) ?? 0;
  const untracked = num(laneStatus?.untracked) ?? 0;
  const changed = num(laneStatus?.changedFileCount) ?? (staged + unstaged + untracked);
  const conflicts = Array.isArray(gcs?.conflictedFiles)
    ? gcs.conflictedFiles.map((c) => str(c)).filter((c): c is string => !!c)
    : [];
  const rebaseStatus = str(st.rebaseStatus);
  const rebasing = laneStatus?.rebaseInProgress === true || (rebaseStatus !== null && rebaseStatus !== "idle") || gcs?.inProgress === true;
  const hasFull = !!(laneObj || diff || gcs);
  const dirty = laneStatus?.dirty === true || diff?.hasChanges === true || changed > 0 || conflicts.length > 0;
  const upState = str(upstream?.upstreamState);
  const comparedTo = str(laneStatus?.comparedTo);
  const recAction = str(upstream?.recommendedAction);

  const [badgeTone, badgeText] = gitBadge({
    conflicts: conflicts.length,
    rebasing,
    conflictKind: str(gcs?.kind),
    diverged: upstream?.diverged === true || upState === "diverged",
    hasFull,
    dirty,
    changed,
    upState,
  });

  const headExtra = h("span", { cls: "head-extra" },
    h("span", { cls: "tag", "data-t": badgeTone }, badgeText),
    ahead || behind ? h("span", { cls: "small dim num", title: comparedTo ? "Compared to " + comparedTo : undefined },
      (ahead ? "↑" + ahead : "") + (ahead && behind ? " " : "") + (behind ? "↓" + behind : "")) : null);

  const canDrillDiff = !!(laneId && canCallTools());
  const details: Array<Node | null> = [];
  if (laneLabel && laneLabel !== title) details.push(h("span", { cls: "lane" }, laneLabel));
  if (hasFull) {
    const parts: string[] = [];
    if (staged) parts.push(`${staged} staged`);
    if (unstaged) parts.push(`${unstaged} unstaged`);
    if (untracked) parts.push(`${untracked} untracked`);
    if (parts.length) details.push(h("span", { cls: "small t2 mono" }, parts.join(" · ")));
    if (comparedTo) details.push(h("span", { cls: "small dim" }, "vs " + comparedTo));
  } else if (upstream) {
    if (upRef && upRef !== title) details.push(h("span", { cls: "small mono dim" }, upRef));
    if (recAction) details.push(h("span", { cls: "small dim" }, "next: " + recAction));
  }

  const diffBtn = canDrillDiff && (dirty || !hasFull)
    ? h("button", { cls: "btn sm ghost", type: "button", onclick: () => drill("diff_changes", scoped(scope, { lane: laneId }), "changes") }, "View changes")
    : null;

  if (!conflicts.length && !details.length) {
    return compactFrame(scope, title, headExtra, diffBtn);
  }

  const body = h("div", null);
  if (details.length || diffBtn) {
    body.appendChild(h("div", { cls: "foot no-rule" },
      details.filter((n): n is Node => n !== null),
      diffBtn ? h("span", { cls: "foot-spacer" }) : null,
      diffBtn));
  }
  if (conflicts.length) {
    const list = h("div", { cls: "body flush conflicts" });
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
    headExtra: h("span", { cls: "head-extra" },
      a !== null ? h("span", { cls: "num small add" }, "+" + a) : null, d !== null ? h("span", { cls: "num small del" }, "−" + d) : null),
  });
}
