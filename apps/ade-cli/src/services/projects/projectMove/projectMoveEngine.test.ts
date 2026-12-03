import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectMoveRecord } from "../../../../../desktop/src/shared/types/projectMove";
import { nonAsarFs } from "../../../../../desktop/src/main/services/shared/nonAsarFs";
import { openKvDb } from "../../../../../desktop/src/main/services/state/kvDb";
import { loadNodeSqlite } from "../../../../../desktop/src/main/services/projects/readOnlySqlite";
import { ProjectRegistry } from "../projectRegistry";
import { followRenamedProject, repairRenamedProject } from "../renamedFolder";
import { carryCodexTrust } from "./moveAgentHistory";
import { rewritePathsInDatabase } from "./moveDatabase";
import { relativeToRoot } from "./moveGitLinks";
import { previousProjectRoots } from "./movePreviousRoots";
import { currentBootMinute, isMoveProcessAlive, listMoveRecords, markMoveActive, movedMarkerPath, readMovedMarker, writeMovedMarker, writeMoveRecord } from "./moveJournal";
import { changesInParkedOriginal, deleteParkedOriginal, recoverInterruptedMoves, runProjectMove } from "./projectMoveEngine";
import { copyLocation, preflightProjectMove, type ProjectActivity } from "./projectMovePreflight";

const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as never;
const hooks = { closeProject: async () => {}, onProgress: () => {} };

let tmp: string;

beforeEach(() => {
  // realpath: on macOS the temp dir is reached through /var → /private/var.
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ade-project-move-")));
  fs.mkdirSync(path.join(tmp, "home"));
  const home = path.join(tmp, "home");
  vi.stubEnv("ADE_HOME", path.join(tmp, "ade-home"));
  vi.stubEnv("HOME", home);
  // A test thread's HOME doesn't reach `os.homedir()`, which the move reads
  // for the agents' own files: never the developer's.
  vi.spyOn(os, "homedir").mockReturnValue(home);
  // Never the developer's own agent config, even when these are set.
  vi.stubEnv("CODEX_HOME", path.join(home, ".codex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(home, ".claude"));
  vi.stubEnv("COPILOT_HOME", path.join(home, ".copilot"));
  vi.stubEnv("FACTORY_HOME_OVERRIDE", home);
  vi.stubEnv("QWEN_HOME", path.join(home, ".qwen"));
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home, ".pi", "agent"));
  vi.stubEnv("ADE_OPENCODE_XDG_ROOT", "");
  vi.stubEnv("XDG_DATA_HOME", path.join(home, ".local", "share"));
  vi.stubEnv("XDG_CONFIG_HOME", path.join(home, ".config"));
});

function writeCodexConfig(content: string): string {
  const file = path.join(tmp, "home", ".codex", "config.toml");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trimEnd();
}

function queryDb<T>(dbPath: string, sql: string): T[] {
  const { DatabaseSync } = loadNodeSqlite();
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}

/**
 * A project with a dirty lane inside it, a lane outside it, a gitignored
 * `node_modules`, a `node_modules` folder git tracks, and ADE data naming all
 * of them, registered in ADE's project list.
 */
async function makeProject(root: string): Promise<{ insideLane: string; outsideLane: string }> {
  fs.mkdirSync(root, { recursive: true });
  git(root, ["init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(root, "a.txt"), "hi\n");
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n!vendor/node_modules/\n.ade/\n");
  fs.mkdirSync(path.join(root, "vendor", "node_modules", "patched"), { recursive: true });
  fs.writeFileSync(path.join(root, "vendor", "node_modules", "patched", "index.js"), "patched\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "init"]);
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "installed\n");

  const insideLane = path.join(root, ".ade", "worktrees", "alpha");
  git(root, ["worktree", "add", "-q", "-b", "alpha", insideLane]);
  fs.appendFileSync(path.join(insideLane, "a.txt"), "dirty\n");
  fs.writeFileSync(path.join(insideLane, "untracked.txt"), "new\n");
  const outsideLane = path.join(path.dirname(root), `${path.basename(root)}-outside`);
  git(root, ["worktree", "add", "-q", "-b", "outside", outsideLane]);

  const db = await openKvDb(path.join(root, ".ade", "ade.db"), logger);
  const now = "2026-10-01T00:00:00.000Z";
  db.run(
    "insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at) values (?, ?, ?, ?, ?, ?)",
    ["project-1", root, path.basename(root), "main", now, now],
  );
  const lanes: Array<[id: string, type: string, worktreePath: string, branch: string]> = [
    ["lane-primary", "primary", root, "main"],
    ["lane-alpha", "worktree", insideLane, "alpha"],
    ["lane-outside", "worktree", outsideLane, "outside"],
  ];
  for (const [id, type, worktreePath, branch] of lanes) {
    db.run(
      `insert into lanes(id, project_id, name, lane_type, base_ref, branch_ref, worktree_path, is_edit_protected, status, created_at)
       values (?, 'project-1', ?, ?, 'main', ?, ?, 0, 'active', ?)`,
      [id, id, type, branch, worktreePath, now],
    );
  }
  db.run("insert into kv(key, value) values (?, ?)", [`dock_layout:${root}`, "\"layout\""]);
  db.run("insert into kv(key, value) values (?, ?)", [`tiling_tree:${root}:files`, "\"tree\""]);
  // The lane beside the project shares its name as a prefix; its layout is not the project's.
  db.run("insert into kv(key, value) values (?, ?)", [`dock_layout:${outsideLane}`, "\"outside\""]);
  // A proof item recorded inside a lane: where it came from and the root it was resolved against.
  db.run("insert into computer_use_artifacts(id, project_id, uri, metadata_json) values (?, 'project-1', ?, ?)", [
    "artifact-1",
    ".ade/artifacts/shot.png",
    JSON.stringify({
      sourcePath: path.join(insideLane, "shot.png"),
      callerRoot: root,
      demo: { steps: [{ text: `Open ${root}/a.txt` }] },
    }),
  ]);
  db.flushNow();
  db.close();

  new ProjectRegistry().add(root, { catalogVisibility: "recent", registrationSource: "test" });
  return { insideLane, outsideLane };
}

function commonDir(checkout: string): string {
  return fs.realpathSync(path.resolve(checkout, git(checkout, ["rev-parse", "--git-common-dir"])));
}

/** Whether the temp drive treats `a` and `A` as one name (macOS's default APFS does). */
function tmpIgnoresCase(): boolean {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), "ade-case-probe-"));
  try {
    fs.mkdirSync(path.join(probe, "a"));
    return fs.existsSync(path.join(probe, "A"));
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
}

describe("a project folder renamed by hand", () => {
  it.each([
    { name: "opened under its old name", openAs: "old" },
    { name: "opened under its new name", openAs: "new" },
    { name: "an older DAEX opened it as a new project", openAs: "new", openedByOlderDaex: true },
    { name: "it was renamed twice before it opened", openAs: "old", twice: true },
    { name: "the app stopped in the middle of the repair", openAs: "new", cutOff: true },
  ])("keeps its lanes, chats, links and registration when $name", async ({ openAs, openedByOlderDaex, twice, cutOff }) => {
    const oldRoot = path.join(tmp, "Proj");
    const newRoot = path.join(tmp, "Renamed");
    const { outsideLane } = await makeProject(oldRoot);
    const oldId = new ProjectRegistry().findByRootPath(oldRoot)!.projectId;
    new ProjectRegistry().setDisplayName(oldId, "My project");
    if (twice) {
      fs.renameSync(oldRoot, path.join(tmp, "Between"));
      await followRenamedProject(oldRoot);
      fs.renameSync(path.join(tmp, "Between"), newRoot);
    } else {
      fs.renameSync(oldRoot, newRoot);
    }

    const db = await openKvDb(path.join(newRoot, ".ade", "ade.db"), logger);
    const now = "2026-10-02T00:00:00.000Z";
    db.run("insert into terminal_sessions(id, lane_id, title, status, started_at, transcript_path) values ('chat-old', 'lane-primary', 'Old chat', 'completed', ?, ?)", [now, path.join(oldRoot, ".ade", "t.jsonl")]);
    if (openedByOlderDaex) {
      new ProjectRegistry().add(newRoot, { catalogVisibility: "recent", registrationSource: "test" });
      db.run("insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at) values ('project-2', ?, 'Renamed', 'main', ?, ?)", [newRoot, now, now]);
      db.run(
        `insert into lanes(id, project_id, name, lane_type, base_ref, branch_ref, worktree_path, is_edit_protected, status, created_at)
         values ('lane-primary-2', 'project-2', 'Primary', 'primary', 'main', 'main', ?, 0, 'active', ?)`,
        [newRoot, now],
      );
    }

    const registered = fs.readFileSync(path.join(tmp, "ade-home", "projects.json"));
    await followRenamedProject(openAs === "old" ? oldRoot : newRoot);
    if (cutOff) fs.writeFileSync(path.join(tmp, "ade-home", "projects.json"), registered);
    const repair = (afterCommit?: () => void) => repairRenamedProject({
      db: {
        all: (sql, params) => db.all(sql, params),
        run: (sql, params) => {
          const changed = db.runChanged(sql, params);
          if (sql === "commit") afterCommit?.();
          return changed;
        },
      },
      projectRoot: newRoot,
    });
    if (cutOff) await expect(repair(() => { throw new Error("stopped"); })).rejects.toThrow();
    await repair();

    const projectId = openedByOlderDaex ? "project-2" : "project-1";
    expect(db.get("select root_path as root from projects where id = ?", [projectId])).toEqual({ root: newRoot });
    expect(db.all("select worktree_path as folder from lanes where project_id = ? and status = 'active' order by worktree_path", [projectId]))
      .toEqual([{ folder: outsideLane }, { folder: newRoot }, { folder: path.join(newRoot, ".ade", "worktrees", "alpha") }].sort((a, b) => a.folder.localeCompare(b.folder)));
    expect(db.get("select l.project_id as project, t.transcript_path as file from terminal_sessions t join lanes l on l.id = t.lane_id where t.id = 'chat-old'"))
      .toEqual({ project: projectId, file: path.join(newRoot, ".ade", "t.jsonl") });
    db.close();
    for (const lane of [path.join(newRoot, ".ade", "worktrees", "alpha"), outsideLane]) {
      expect(commonDir(lane)).toBe(fs.realpathSync(path.join(newRoot, ".git")));
    }
    const registry = new ProjectRegistry();
    expect(registry.list().map((record) => record.rootPath)).toEqual([newRoot]);
    expect(registry.getFollowingMoves(oldId)).toMatchObject({ rootPath: newRoot, displayName: "My project" });
  });

  it("gives no folder trust to another project in the place of one that waits for its repair", async () => {
    const [first, second] = [path.join(tmp, "Proj"), path.join(tmp, "Renamed")];
    const codexConfig = writeCodexConfig(`[projects."${first}"]\ntrust_level = "trusted"\n`);
    await makeProject(first);
    fs.renameSync(first, second);
    await followRenamedProject(second);
    fs.renameSync(second, path.join(tmp, "Again"));

    fs.mkdirSync(path.join(second, ".ade"), { recursive: true });
    const db = await openKvDb(path.join(second, ".ade", "ade.db"), logger);
    await repairRenamedProject({ db: { all: (sql, params) => db.all(sql, params), run: (sql, params) => db.runChanged(sql, params) }, projectRoot: second });
    db.close();
    expect(fs.readFileSync(codexConfig, "utf8")).not.toContain(second);
  });

  it("is not a rename while the old folder is still there", async () => {
    const root = path.join(tmp, "Proj");
    await makeProject(root);
    fs.cpSync(root, path.join(tmp, "Copy"), { recursive: true });
    expect(await followRenamedProject(path.join(tmp, "Copy"))).toBeNull();
    expect(new ProjectRegistry().list().map((record) => record.rootPath)).toEqual([root]);
  });
});

// DARWIN-GATE: the preflight reads the drives with macOS `diskutil` and `du`.
describe.skipIf(process.platform !== "darwin")("preflightProjectMove for a rename in place", () => {
  const quiet = { runningChats: [], openTerminals: [] };
  const destinationCheck = async (name: string, activity: ProjectActivity = quiet) => {
    const preflight = await preflightProjectMove({ sourceRoot: path.join(tmp, "Proj"), destinationRoot: path.join(tmp, name), activity });
    return { destination: preflight.checks.find((check) => check.id === "destination")!, preflight };
  };

  beforeEach(() => {
    fs.mkdirSync(path.join(tmp, "Proj"));
    fs.writeFileSync(path.join(tmp, "Proj", "a.txt"), "hi\n");
    fs.mkdirSync(path.join(tmp, "Taken"));
  });

  it.each([
    ["a sibling that already exists", "Taken", "There is already a folder at"],
    ["the name it already has", "Proj", "That is already the folder's name."],
    ["a name with a colon", "a:b", "can't contain :"],
    ["the engine's own copy suffix", "Site.ade-moving", "can't end with .ade-moving"],
  ])("refuses %s", async (_label, name, problem) => {
    const { destination, preflight } = await destinationCheck(name);
    expect(destination.status).toBe("blocked");
    expect(destination.detail).toContain(problem);
    expect(preflight.canMove).toBe(false);
  });

  it("accepts a free name, and waits while an agent is working", async () => {
    const free = await destinationCheck("Site");
    expect(free.destination).toMatchObject({ status: "ok", title: "New name: Site" });

    const busy = await destinationCheck("Site", { runningChats: ["Fix the build"], openTerminals: [] });
    expect(busy.preflight.checks.find((check) => check.id === "quiet")).toMatchObject({ status: "blocked", items: ["Fix the build"] });
    expect(busy.preflight.canMove).toBe(false);
  });
});

// DARWIN-GATE: the copy is made with macOS `ditto`/`mkbom` (the feature is macOS
// only), and no macOS runner executes the ade-cli vitest suites.
describe.skipIf(process.platform !== "darwin")("runProjectMove", () => {
  it("moves the project with its lanes, tracked dependencies and data, and keeps the original parked", async () => {
    const source = path.join(tmp, "Proj#;");
    const { outsideLane } = await makeProject(source);
    const destination = path.join(tmp, "drive", "Proj");
    const codexConfig = writeCodexConfig(`model = "gpt-5"\n\n[projects."${source}"]\ntrust_level = "trusted"\n`);
    // ADE's Claude history: a lane ADE has since closed, whose folder holds no
    // session that records where it ran, beside another project whose name
    // starts with this one's.
    const claudeProjects = path.join(tmp, "ade-home", "provider-homes", "claude", "work", "projects");
    const slug = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/gu, "-");
    const closedLaneHistory = path.join(claudeProjects, `${slug(source)}--ade-worktrees-gone-1234`);
    const otherProjectHistory = path.join(claudeProjects, `${slug(`${source}-site`)}--ade-worktrees-gone-1234`);
    for (const folder of [closedLaneHistory, otherProjectHistory]) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "session.jsonl.corrupt.bak"), "{}\n");
    }
    // ADE's OpenCode undo snapshots for the lane: a git dir named by the
    // lane path's hash that borrows the project's objects.
    const sha1 = (value: string) => createHash("sha1").update(value).digest("hex");
    const snapshots = path.join(tmp, "ade-home", "opencode-runtime", "xdg-v1", "data", "opencode", "snapshot", "repo-id");
    const oldInsideLane = path.join(source, ".ade", "worktrees", "alpha");
    const snapshotRepo = path.join(snapshots, sha1(oldInsideLane));
    fs.mkdirSync(snapshots, { recursive: true });
    git(snapshots, ["init", "-q", "--separate-git-dir", snapshotRepo, path.join(tmp, "snapshot-scratch")]);
    git(snapshots, ["--git-dir", snapshotRepo, "config", "core.worktree", oldInsideLane]);
    fs.writeFileSync(path.join(snapshotRepo, "objects", "info", "alternates"), `${path.join(source, ".git", "objects")}\n`);
    // A stale layout already saved under the new path must give way to the moved one.
    const record = await (async () => {
      const db = await openKvDb(path.join(source, ".ade", "ade.db"), logger);
      db.run("insert into kv(key, value) values (?, ?)", [`dock_layout:${destination}`, "\"stale\""]);
      db.flushNow();
      db.close();
      return runProjectMove({ sourceRoot: source, destinationRoot: destination, moveAgentHistory: false, hooks });
    })();

    expect(record.state, record.error).toBe("done");
    expect(record.problems).toEqual([]);

    // Dependencies git tracks travel. On the same drive installed ones come
    // along too (as clones), so nothing needs reinstalling.
    expect(fs.readFileSync(path.join(destination, "vendor", "node_modules", "patched", "index.js"), "utf8")).toBe("patched\n");
    expect(fs.readFileSync(path.join(destination, "node_modules", "pkg", "index.js"), "utf8")).toBe("installed\n");
    expect(record.copiedDependencies).toBe(true);

    // The lane inside keeps its uncommitted work and belongs to the moved repo.
    const movedLane = path.join(destination, ".ade", "worktrees", "alpha");
    expect(git(movedLane, ["status", "--porcelain"]).split("\n").sort()).toEqual([" M a.txt", "?? untracked.txt"]);
    expect(commonDir(movedLane)).toBe(path.join(destination, ".git"));
    // The lane outside stays where it is and follows the repo.
    expect(commonDir(outsideLane)).toBe(path.join(destination, ".git"));

    const dbPath = path.join(destination, ".ade", "ade.db");
    const lanes = queryDb<{ id: string; worktree_path: string }>(dbPath, "select id, worktree_path from lanes order by id");
    expect(lanes).toEqual([
      { id: "lane-alpha", worktree_path: movedLane },
      { id: "lane-outside", worktree_path: outsideLane },
      { id: "lane-primary", worktree_path: destination },
    ]);
    const kv = queryDb<{ key: string; value: string }>(dbPath, "select key, value from kv where key like 'dock_layout:%' or key like 'tiling_tree:%' order by key");
    expect(kv).toEqual([
      { key: `dock_layout:${outsideLane}`, value: "\"outside\"" },
      { key: `dock_layout:${destination}`, value: "\"layout\"" },
      { key: `tiling_tree:${destination}:files`, value: "\"tree\"" },
    ]);
    const [artifact] = queryDb<{ metadata_json: string }>(dbPath, "select metadata_json from computer_use_artifacts");
    expect(JSON.parse(artifact!.metadata_json)).toEqual({
      sourcePath: path.join(movedLane, "shot.png"),
      callerRoot: destination,
      // Captions are history, not paths.
      demo: { steps: [{ text: `Open ${source}/a.txt` }] },
    });

    expect(fs.existsSync(closedLaneHistory)).toBe(false);
    expect(fs.existsSync(path.join(claudeProjects, `${slug(destination)}--ade-worktrees-gone-1234`, "session.jsonl.corrupt.bak"))).toBe(true);
    expect(fs.existsSync(otherProjectHistory)).toBe(true);

    const movedSnapshot = path.join(snapshots, sha1(movedLane));
    expect(fs.existsSync(snapshotRepo)).toBe(false);
    expect(git(snapshots, ["--git-dir", movedSnapshot, "config", "core.worktree"])).toBe(movedLane);
    expect(fs.readFileSync(path.join(movedSnapshot, "objects", "info", "alternates"), "utf8")).toBe(`${path.join(destination, ".git", "objects")}\n`);
    // The snapshot repo reads the moved project's objects.
    expect(git(snapshots, ["--git-dir", movedSnapshot, "cat-file", "-t", git(destination, ["rev-parse", "HEAD"])])).toBe("commit");

    expect(record.originalParkedAt).toBeTruthy();
    expect(fs.existsSync(source)).toBe(false);
    expect(readMovedMarker(record.originalParkedAt!)).toMatchObject({ movedTo: destination, moveId: record.moveId });
    const registry = new ProjectRegistry();
    expect(registry.findByRootPath(destination)).not.toBeNull();
    expect(registry.findByRootPath(source)).toBeNull();

    // Codex trusts the new folder as it did the old one; the old entry stays while the old copy does.
    expect(fs.readFileSync(codexConfig, "utf8")).toBe(
      `model = "gpt-5"\n\n[projects."${source}"]\ntrust_level = "trusted"\n\n[projects."${destination}"]\ntrust_level = "trusted"\n`,
    );
    expect(record.followUps).toContain("Codex trusts the new location, as it did the old one.");
  });

  it("moves an already-moved project again, whose lanes now use relative links", async () => {
    const source = path.join(tmp, "Proj");
    const { outsideLane } = await makeProject(source);
    const first = path.join(tmp, "drive", "Proj");
    const second = path.join(tmp, "other", "Proj");
    expect((await runProjectMove({ sourceRoot: source, destinationRoot: first, moveAgentHistory: false, hooks })).state).toBe("done");

    const record = await runProjectMove({ sourceRoot: first, destinationRoot: second, moveAgentHistory: false, hooks });

    expect(record.state, record.error).toBe("done");
    const movedLane = path.join(second, ".ade", "worktrees", "alpha");
    expect(commonDir(movedLane)).toBe(path.join(second, ".git"));
    expect(commonDir(outsideLane)).toBe(path.join(second, ".git"));
    const lanes = queryDb<{ worktree_path: string }>(path.join(second, ".ade", "ade.db"), "select worktree_path from lanes order by id");
    expect(lanes.map((lane) => lane.worktree_path)).toEqual([movedLane, outsideLane, second]);
  });

  it("renames the folder in place and back: lanes, data and the project list follow, and only a name the person chose stays", async () => {
    const source = path.join(tmp, "Proj");
    const { outsideLane } = await makeProject(source);
    const renamed = path.join(tmp, "Site");
    const registry = new ProjectRegistry();
    const firstId = registry.findByRootPath(source)!.projectId;

    const record = await runProjectMove({ sourceRoot: source, destinationRoot: renamed, moveAgentHistory: false, hooks });

    expect(record.state, record.error).toBe("done");
    const movedLane = path.join(renamed, ".ade", "worktrees", "alpha");
    expect(git(movedLane, ["status", "--porcelain"]).split("\n").sort()).toEqual([" M a.txt", "?? untracked.txt"]);
    expect(commonDir(movedLane)).toBe(path.join(renamed, ".git"));
    expect(commonDir(outsideLane)).toBe(path.join(renamed, ".git"));
    expect(git(renamed, ["worktree", "list", "--porcelain"]).split("\n").filter((line) => line.startsWith("worktree ")).sort())
      .toEqual([`worktree ${outsideLane}`, `worktree ${renamed}`, `worktree ${movedLane}`].sort());
    const lanes = queryDb<{ worktree_path: string }>(path.join(renamed, ".ade", "ade.db"), "select worktree_path from lanes order by id");
    expect(lanes.map((lane) => lane.worktree_path)).toEqual([movedLane, outsideLane, renamed]);
    // The original waits beside the new name, labelled with it.
    expect(record.originalParkedAt).toBe(`${source} (renamed to Site)`);
    expect(fs.existsSync(source)).toBe(false);
    // A name that was only the folder's follows the folder; links to the old id still find it.
    const afterRename = registry.findByRootPath(renamed)!;
    expect(afterRename.displayName).toBe("Site");
    expect(registry.resolveMovedProjectId(firstId)).toBe(afterRename.projectId);

    registry.setDisplayName(afterRename.projectId, "My app");
    const back = await runProjectMove({ sourceRoot: renamed, destinationRoot: source, moveAgentHistory: false, hooks });

    expect(back.state, back.error).toBe("done");
    expect(commonDir(path.join(source, ".ade", "worktrees", "alpha"))).toBe(path.join(source, ".git"));
    // The name the person chose stays, and both earlier ids lead to the project's id now.
    const afterBack = registry.findByRootPath(source)!;
    expect(afterBack.displayName).toBe("My app");
    expect(registry.resolveMovedProjectId(firstId) ?? firstId).toBe(afterBack.projectId);
    expect(registry.resolveMovedProjectId(afterRename.projectId)).toBe(afterBack.projectId);
  });

  it.runIf(tmpIgnoresCase())("renames a folder to another case of its own name on a drive that ignores case", async () => {
    const source = path.join(tmp, "proj");
    await makeProject(source);
    const destination = path.join(tmp, "Proj");
    // Claude Code's chats for the folder, in a folder named after its path.
    const claudeProjects = path.join(tmp, "home", ".claude", "projects");
    const slug = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/gu, "-");
    fs.mkdirSync(path.join(claudeProjects, slug(source)), { recursive: true });
    fs.writeFileSync(path.join(claudeProjects, slug(source), "chat.jsonl"), `${JSON.stringify({ cwd: source })}\n`);

    const preflight = await preflightProjectMove({ sourceRoot: source, destinationRoot: destination, activity: { runningChats: [], openTerminals: [] } });
    expect(preflight.checks.find((check) => check.id === "destination")).toMatchObject({ status: "ok", title: "New name: Proj" });

    const record = await runProjectMove({ sourceRoot: source, destinationRoot: destination, moveAgentHistory: true, hooks });

    expect(record.state, record.error).toBe("done");
    expect(fs.readdirSync(tmp)).toContain("Proj");
    expect(fs.readdirSync(tmp)).not.toContain("proj");
    // The chats' folder takes the new case: one folder, not a clash with itself.
    expect(record.problems).toEqual([]);
    expect(fs.readdirSync(claudeProjects)).toEqual([slug(destination)]);
    expect(fs.existsSync(path.join(claudeProjects, slug(destination), "chat.jsonl"))).toBe(true);
    expect(commonDir(path.join(destination, ".ade", "worktrees", "alpha"))).toBe(path.join(destination, ".git"));
    expect(new ProjectRegistry().findByRootPath(destination)?.rootPath).toBe(destination);
  });

  it("never removes a folder at the copy's place that ADE didn't create", async () => {
    const source = path.join(tmp, "Proj");
    await makeProject(source);
    const destination = path.join(tmp, "drive", "Proj");
    const theirs = copyLocation(destination);
    fs.mkdirSync(theirs, { recursive: true });
    fs.writeFileSync(path.join(theirs, "keep.txt"), "mine\n");
    // An earlier move into the same place that failed before it copied anything.
    writeMoveRecord(moveRecord({ moveId: "move_earlier", sourceRoot: source, destinationRoot: destination, state: "failed", copyCreated: false }));

    const record = await runProjectMove({ sourceRoot: source, destinationRoot: destination, moveAgentHistory: false, hooks });

    expect(record.state).toBe("failed");
    expect(fs.readFileSync(path.join(theirs, "keep.txt"), "utf8")).toBe("mine\n");
    expect(fs.existsSync(path.join(source, ".ade", "ade.db"))).toBe(true);
  });

  it("replaces a partial copy its own earlier failed move left behind", async () => {
    const source = path.join(tmp, "Proj");
    await makeProject(source);
    const destination = path.join(tmp, "drive", "Proj");
    fs.mkdirSync(copyLocation(destination), { recursive: true });
    fs.writeFileSync(path.join(copyLocation(destination), "partial.txt"), "half\n");
    writeMoveRecord(moveRecord({ moveId: "move_earlier", sourceRoot: source, destinationRoot: destination, state: "failed", copyCreated: true }));

    const record = await runProjectMove({ sourceRoot: source, destinationRoot: destination, moveAgentHistory: false, hooks });

    expect(record.state, record.error).toBe("done");
    expect(fs.existsSync(path.join(destination, "partial.txt"))).toBe(false);
  });
});

function moveRecord(overrides: Partial<ProjectMoveRecord> & Pick<ProjectMoveRecord, "moveId" | "sourceRoot" | "destinationRoot">): ProjectMoveRecord {
  return {
    projectName: path.basename(overrides.sourceRoot),
    originalParkedAt: null,
    originalBytes: 0,
    destinationVolumeUuid: null,
    destinationVolumeName: null,
    destinationInternal: false,
    startedAt: Date.now(),
    finishedAt: null,
    state: "running",
    cleanup: { choice: "pending" },
    followUps: [],
    problems: [],
    // A pid that cannot be running: the process that ran the move is gone.
    pid: 0,
    bootMinute: currentBootMinute(),
    resume: { sourceSpellings: [overrides.sourceRoot], knownPaths: [overrides.sourceRoot], moveAgentHistory: false, outsideLanes: [] },
    ...overrides,
  };
}

function cleanupRecord(parked: string, destination: string): ProjectMoveRecord {
  return moveRecord({
    moveId: "move_cleanup",
    sourceRoot: path.join(tmp, "old-project"),
    destinationRoot: destination,
    originalParkedAt: parked,
    state: "done",
    cleanup: { choice: "pending" },
    switched: true,
    copyCreated: true,
  });
}

// DARWIN-GATE: project move is macOS-only; its Settings entry and engine are disabled elsewhere.
describe.skipIf(process.platform !== "darwin")("deleteParkedOriginal", () => {
  it.each([
    { kind: "parked project root", legacyDataFolder: false },
    { kind: "parked data folder", legacyDataFolder: false },
    // A project whose `.ade` files are committed keeps the old name for its data folder.
    { kind: "parked legacy .ade data folder", legacyDataFolder: true },
  ])("refuses a symlinked $kind without touching its target", async ({ kind, legacyDataFolder }) => {
    const destination = path.join(tmp, "drive", "new-project");
    const parked = path.join(tmp, "drive", "old-project");
    const outside = path.join(tmp, "outside-original");
    fs.mkdirSync(destination, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    if (legacyDataFolder) fs.mkdirSync(path.join(outside, ".ade"));
    writeMovedMarker(outside, { movedTo: destination, moveId: "move_cleanup" });
    // The data folder the marker went into: `.daex`, or `.ade` where that one is already there.
    const dataFolder = path.basename(path.dirname(movedMarkerPath(outside)));
    expect(dataFolder).toBe(legacyDataFolder ? ".ade" : ".daex");

    const rootLinked = kind === "parked project root";
    const protectedPath = rootLinked ? path.join(outside, "keep.txt") : path.join(outside, dataFolder, "keep.txt");
    fs.writeFileSync(protectedPath, "preserve this data\n");
    fs.mkdirSync(path.dirname(parked), { recursive: true });
    if (rootLinked) {
      fs.symlinkSync(outside, parked, "dir");
    } else {
      fs.mkdirSync(parked);
      fs.symlinkSync(path.join(outside, dataFolder), path.join(parked, dataFolder), "dir");
    }

    await expect(deleteParkedOriginal(cleanupRecord(parked, destination))).rejects.toThrow(/isn't a directory it can safely remove/u);
    expect(fs.readFileSync(protectedPath, "utf8")).toBe("preserve this data\n");
    expect(readMovedMarker(parked)).toMatchObject({ movedTo: destination, moveId: "move_cleanup" });
    expect(fs.lstatSync(rootLinked ? parked : path.join(parked, dataFolder)).isSymbolicLink()).toBe(true);
  });

  it("deletes files changed in the old copy after the switch only while the confirmation covers them", async () => {
    const destination = path.join(tmp, "drive", "new-project");
    const parked = path.join(tmp, "drive", "old-project (moved to drive)");
    fs.mkdirSync(destination, { recursive: true });
    fs.mkdirSync(path.join(parked, "src"), { recursive: true });
    fs.writeFileSync(path.join(parked, "src", "before.ts"), "copied\n");
    writeMovedMarker(parked, { movedTo: destination, moveId: "move_cleanup" });
    const switchedAt = fs.statSync(path.join(parked, "src", "before.ts")).ctimeMs;
    // The move finished later (its post-switch work, or a recovery at the next start).
    const record = { ...cleanupRecord(parked, destination), switchedAt, finishedAt: Date.now() + 60_000 };
    // An editor that still had the old folder open saved two files after the switch,
    // one by a tool that keeps the old modified time.
    fs.writeFileSync(path.join(parked, "src", "edited.ts"), "not in the moved project\n");
    const old = new Date(switchedAt - 60_000);
    fs.utimesSync(path.join(parked, "src", "edited.ts"), old, old);
    fs.writeFileSync(path.join(parked, ".DS_Store"), "finder\n");
    fs.mkdirSync(path.join(parked, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(parked, "node_modules", "pkg", "index.js"), "reinstalled\n");
    fs.writeFileSync(path.join(parked, "notes.md"), "also not\n");

    await expect(deleteParkedOriginal(record)).rejects.toThrow(/2 files in the old copy changed after the move.*The newest is notes\.md/u);
    const seen = await changesInParkedOriginal(record);
    expect(seen).toMatchObject({ count: 2, complete: true, newest: { path: "notes.md" } });
    const confirmed = { count: 2, newestAt: seen.newest!.modifiedAt, incomplete: false };
    await expect(deleteParkedOriginal(record, { confirmedChanges: { ...confirmed, count: 1 } })).rejects.toThrow(/2 files/u);
    // Written again after the person looked: newer than anything they agreed to lose.
    fs.writeFileSync(path.join(parked, "notes.md"), "edited once more\n");
    await expect(deleteParkedOriginal(record, { confirmedChanges: confirmed })).rejects.toThrow(/2 files/u);
    expect(fs.readFileSync(path.join(parked, "notes.md"), "utf8")).toBe("edited once more\n");

    const now = await changesInParkedOriginal(record);
    await expect(deleteParkedOriginal(record, { confirmedChanges: { count: now.count, newestAt: now.newest!.modifiedAt, incomplete: false } })).resolves.toBeUndefined();
    expect(fs.existsSync(parked)).toBe(false);
    expect(fs.existsSync(destination)).toBe(true);
  });

  it("deletes an old copy too big to look at in full only once that is confirmed", async () => {
    const destination = path.join(tmp, "drive", "new-project");
    const parked = path.join(tmp, "drive", "old-project (moved to drive)");
    fs.mkdirSync(destination, { recursive: true });
    fs.mkdirSync(parked, { recursive: true });
    git(parked, ["init", "-q", "-b", "main"]);
    writeMovedMarker(parked, { movedTo: destination, moveId: "move_cleanup" });
    const switchedAt = fs.statSync(path.join(parked, ".git", "HEAD")).ctimeMs;
    // More tracked files than the look's budget (git's list only: the files needn't exist).
    const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
    const entries = Array.from({ length: 200_001 }, (_, index) => `100644 ${emptyBlob} 0\tsrc/${index % 500}/f${index}.ts`).join("\n");
    execFileSync("git", ["update-index", "--add", "--index-info"], { cwd: parked, input: `${entries}\n` });
    fs.writeFileSync(path.join(parked, "edited-after.ts"), "past the budget\n");
    const record = { ...cleanupRecord(parked, destination), switchedAt, finishedAt: switchedAt };

    await expect(changesInParkedOriginal(record)).resolves.toMatchObject({ count: 0, complete: false });
    await expect(deleteParkedOriginal(record)).rejects.toThrow(/couldn't look at every file in the old copy/u);
    expect(fs.existsSync(path.join(parked, "edited-after.ts"))).toBe(true);

    await expect(deleteParkedOriginal(record, { confirmedChanges: { count: 0, newestAt: null, incomplete: true } })).resolves.toBeUndefined();
    expect(fs.existsSync(parked)).toBe(false);
  }, 60_000);

  it("treats a missing folder as deleted only while its parent still exists", async () => {
    const destination = path.join(tmp, "drive", "new-project");
    const presentParent = path.join(tmp, "drive", "old-project-parent");
    fs.mkdirSync(destination, { recursive: true });
    fs.mkdirSync(presentParent, { recursive: true });
    const gonePath = path.join(presentParent, "parked-original");
    const goneRecord = cleanupRecord(gonePath, destination);

    await expect(deleteParkedOriginal(goneRecord)).resolves.toBeUndefined();
    expect(fs.existsSync(presentParent)).toBe(true);
    expect(fs.existsSync(destination)).toBe(true);
    expect(goneRecord.originalParkedAt).toBe(gonePath);

    const missingParent = path.join(tmp, "unplugged-drive", "old-project-parent");
    const parkedOnMissingDrive = path.join(missingParent, "parked-original");
    const disconnectedRecord = cleanupRecord(parkedOnMissingDrive, destination);
    await expect(deleteParkedOriginal(disconnectedRecord)).rejects.toThrow(/drive.*isn't connected/u);
    expect(fs.existsSync(missingParent)).toBe(false);
    expect(fs.existsSync(destination)).toBe(true);
    expect(disconnectedRecord.originalParkedAt).toBe(parkedOnMissingDrive);
  });

  it("propagates an inaccessible parked path instead of treating it as deleted", async () => {
    const destination = path.join(tmp, "drive", "new-project");
    const parked = path.join(tmp, "drive", "parked-original");
    const protectedFile = path.join(parked, "keep.txt");
    fs.mkdirSync(destination, { recursive: true });
    fs.mkdirSync(parked, { recursive: true });
    fs.writeFileSync(protectedFile, "preserve this data\n");
    writeMovedMarker(parked, { movedTo: destination, moveId: "move_cleanup" });
    const record = cleanupRecord(parked, destination);
    const realExists = fs.existsSync.bind(fs);
    const realLstat = nonAsarFs.promises.lstat.bind(nonAsarFs.promises);
    const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const lstatSpy = vi.spyOn(nonAsarFs.promises, "lstat").mockImplementation(async (target) => {
      if (path.resolve(String(target)) === parked) throw denied;
      return realLstat(target);
    });
    const existsSpy = vi.spyOn(fs, "existsSync").mockImplementation((target) => {
      if (path.resolve(String(target)) === parked) return false;
      return realExists(target);
    });
    try {
      await expect(deleteParkedOriginal(record)).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      lstatSpy.mockRestore();
      existsSpy.mockRestore();
    }

    expect(fs.readFileSync(protectedFile, "utf8")).toBe("preserve this data\n");
    expect(readMovedMarker(parked)).toMatchObject({ movedTo: destination, moveId: "move_cleanup" });
    expect(fs.existsSync(parked)).toBe(true);
  });

  it("restores the move marker after a partial final removal so deletion can be retried", async () => {
    const destination = path.join(tmp, "drive", "new-project");
    const parked = path.join(tmp, "drive", "parked-original");
    const marker = path.join(parked, ".ade", "moved-to.json");
    const adeDir = path.dirname(marker);
    fs.mkdirSync(destination, { recursive: true });
    fs.mkdirSync(adeDir, { recursive: true });
    writeMovedMarker(parked, { movedTo: destination, moveId: "move_cleanup" });
    const record = cleanupRecord(parked, destination);
    const realRm = nonAsarFs.promises.rm.bind(nonAsarFs.promises);
    let failAfterRemovingMarker = true;
    const rmSpy = vi.spyOn(nonAsarFs.promises, "rm").mockImplementation(async (target, options) => {
      if (path.resolve(String(target)) === parked && failAfterRemovingMarker) {
        failAfterRemovingMarker = false;
        await realRm(marker, { force: true });
        await realRm(adeDir, { recursive: true, force: false });
        throw Object.assign(new Error("simulated parent removal failure"), { code: "EBUSY" });
      }
      return realRm(target, options);
    });
    try {
      await expect(deleteParkedOriginal(record)).rejects.toMatchObject({ code: "EBUSY" });
      expect(readMovedMarker(parked)).toMatchObject({ movedTo: destination, moveId: "move_cleanup" });
      expect(fs.existsSync(marker)).toBe(true);

      await expect(deleteParkedOriginal(record)).resolves.toBeUndefined();
      expect(fs.existsSync(parked)).toBe(false);
      expect(fs.existsSync(destination)).toBe(true);
    } finally {
      rmSpy.mockRestore();
    }
  });
});

describe("carryCodexTrust", () => {
  const before = (entries: string) => `model = "gpt-5"\n${entries}`;
  it.each([
    { name: "does nothing when Codex has no config", config: null, oldRoot: "/old", newRoot: "/new", added: null },
    {
      name: "keeps an entry the new path already has",
      config: before(`\n[projects."/old"]\ntrust_level = "trusted"\n\n[projects."/new"]\ntrust_level = "untrusted"\n`),
      oldRoot: "/old",
      newRoot: "/new",
      added: null,
    },
    {
      name: "keeps an entry the new path has under a literal key with a comment",
      config: before(`\n[projects."/old"]\ntrust_level = "trusted"\n\n[ projects.'/new' ] # mine\ntrust_level = "untrusted"\n`),
      oldRoot: "/old",
      newRoot: "/new",
      added: null,
    },
    {
      name: "reads an old entry written as a literal key",
      config: before(`\n[projects.'/old']\ntrust_level = 'trusted'\n`),
      oldRoot: "/old",
      newRoot: "/new",
      added: `\n[projects."/new"]\ntrust_level = "trusted"\n`,
    },
    {
      name: "adds nothing when the old path was never trusted",
      config: before(`\n[projects."/elsewhere"]\ntrust_level = "trusted"\n`),
      oldRoot: "/old",
      newRoot: "/new",
      added: null,
    },
    {
      name: "carries the old level and escapes the new path as a TOML string",
      config: before(`\n[projects."/old \\"q\\""]\ntrust_level = "untrusted" # set by hand\n`),
      oldRoot: '/old "q"',
      newRoot: "/new\\dir\nline",
      added: `\n[projects."/new\\\\dir\\nline"]\ntrust_level = "untrusted"\n`,
    },
  ])("$name", ({ config, oldRoot, newRoot, added }) => {
    const file = config === null ? path.join(tmp, "home", ".codex", "config.toml") : writeCodexConfig(config);
    const wrote = carryCodexTrust({ oldSpellings: [oldRoot], newRoot });
    expect(wrote).toBe(added !== null);
    if (config === null) expect(fs.existsSync(file)).toBe(false);
    else expect(fs.readFileSync(file, "utf8")).toBe(added === null ? config : `${config}${added}`);
    // A second move-finish (a restart) never adds it twice.
    expect(carryCodexTrust({ oldSpellings: [oldRoot], newRoot })).toBe(false);
  });
});

describe("recoverInterruptedMoves", () => {
  it("finishes a move whose copy was already in place, and waits while its drive is missing", async () => {
    const source = path.join(tmp, "Proj");
    const parked = path.join(tmp, "Proj (moved to Dev)");
    const destination = path.join(tmp, "drive", "Proj");
    fs.mkdirSync(parked, { recursive: true });
    writeMoveRecord(moveRecord({ moveId: "move_switched", sourceRoot: source, destinationRoot: destination, originalParkedAt: parked, switched: true, copyCreated: true }));

    // Drive unplugged: nothing is undone and the move stays open.
    expect((await recoverInterruptedMoves()).settled).toEqual([]);
    expect(fs.existsSync(parked)).toBe(true);
    expect(fs.existsSync(source)).toBe(false);

    fs.mkdirSync(destination, { recursive: true });
    const { settled, tidyUp } = await recoverInterruptedMoves();
    await tidyUp;
    expect(settled.map((record) => record.state)).toEqual(["done"]);
    // Never rolled back: the original stays parked and is marked as the old copy.
    expect(fs.existsSync(source)).toBe(false);
    expect(readMovedMarker(parked)).toMatchObject({ movedTo: destination, moveId: "move_switched" });
  });

  it.each([
    ["a move to another drive", path.join("drive", "Proj"), "Proj (moved to Dev)"],
    ["a rename in place", "Site", "Proj (renamed to Site)"],
  ])("puts the original back and removes the partial copy of %s that hadn't switched", async (_label, to, parkedName) => {
    const source = path.join(tmp, "Proj");
    const parked = path.join(tmp, parkedName);
    const destination = path.join(tmp, to);
    fs.mkdirSync(parked, { recursive: true });
    fs.writeFileSync(path.join(parked, "a.txt"), "original\n");
    fs.mkdirSync(copyLocation(destination), { recursive: true });
    writeMoveRecord(moveRecord({ moveId: "move_mid", sourceRoot: source, destinationRoot: destination, parkingAt: parked, copyCreated: true }));

    const { settled, tidyUp } = await recoverInterruptedMoves();
    await tidyUp;

    expect(settled.map((record) => record.state)).toEqual(["failed"]);
    expect(fs.readFileSync(path.join(source, "a.txt"), "utf8")).toBe("original\n");
    expect(fs.existsSync(parked)).toBe(false);
    expect(fs.existsSync(copyLocation(destination))).toBe(false);
    expect(fs.existsSync(destination)).toBe(false);
  });

  it("leaves a folder at the copy's place alone when the move never created it", async () => {
    const source = path.join(tmp, "Proj");
    const destination = path.join(tmp, "drive", "Proj");
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(copyLocation(destination), { recursive: true });
    writeMoveRecord(moveRecord({ moveId: "move_early", sourceRoot: source, destinationRoot: destination, copyCreated: false }));

    const { tidyUp } = await recoverInterruptedMoves();
    await tidyUp;

    expect(fs.existsSync(copyLocation(destination))).toBe(true);
    expect(listMoveRecords().map((record) => record.state)).toEqual(["failed"]);
  });

  it("leaves a move alone while the process running it is alive", async () => {
    const source = path.join(tmp, "Proj");
    fs.mkdirSync(source, { recursive: true });
    writeMoveRecord(moveRecord({ moveId: "move_live", sourceRoot: source, destinationRoot: path.join(tmp, "drive", "Proj"), pid: process.ppid }));

    expect((await recoverInterruptedMoves()).settled).toEqual([]);
    expect(listMoveRecords().map((record) => record.state)).toEqual(["running"]);
  });
});

describe("isMoveProcessAlive", () => {
  const exited = spawnSync(process.execPath, ["-e", "0"]).pid!;
  const boot = currentBootMinute();

  it.each([
    ["this process, running that move", { moveId: "move_here", pid: process.pid, bootMinute: boot }, true],
    ["this process, not running that move (a reused pid)", { moveId: "move_other", pid: process.pid, bootMinute: boot }, false],
    ["another live process", { moveId: "move_a", pid: process.ppid, bootMinute: boot }, true],
    ["a live pid recorded before a reboot", { moveId: "move_b", pid: process.ppid, bootMinute: boot - 600 }, false],
    ["a process that exited", { moveId: "move_c", pid: exited, bootMinute: boot }, false],
    ["no pid", { moveId: "move_d", pid: 0, bootMinute: boot }, false],
  ])("%s", (_label, record, alive) => {
    markMoveActive("move_here", true);
    try {
      expect(isMoveProcessAlive(record)).toBe(alive);
    } finally {
      markMoveActive("move_here", false);
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("counts a process owned by another user as alive", () => {
    // launchd / init: signalling it is refused (EPERM), which means it exists.
    expect(isMoveProcessAlive({ moveId: "move_e", pid: 1, bootMinute: boot })).toBe(true);
  });
});

describe("relativeToRoot", () => {
  // Project move is macOS only (projectMovePreflight), and these are POSIX paths.
  it.skipIf(process.platform === "win32")("matches the root's own spelling only at a folder boundary, and other casings when the disk ignores case", () => {
    const root = path.join(tmp, "Proj");
    fs.mkdirSync(root);
    const diskIgnoresCase = fs.existsSync(path.join(tmp, "PROJ"));

    expect(relativeToRoot(`${root}/lanes/a`, [root])).toBe("lanes/a");
    expect(relativeToRoot(root, [root])).toBe("");
    expect(relativeToRoot(`${root}-other/a`, [root])).toBeNull();
    expect(relativeToRoot(path.join(tmp, "proj", "lanes", "a"), [root])).toBe(diskIgnoresCase ? "lanes/a" : null);
  });
});

describe("previousProjectRoots", () => {
  it("follows the move chain back in time, never into another project that later moved into a folder", () => {
    const [x, b, y, z] = ["x", "b", "y", "z"].map((name) => path.join(tmp, name));
    const done = (moveId: string, sourceRoot: string, destinationRoot: string, finishedAt: number) =>
      writeMoveRecord(moveRecord({ moveId, sourceRoot, destinationRoot, state: "done", finishedAt }));
    // Project A: x → b, then b → y. Later an unrelated project C: z → b.
    done("a1", x!, b!, 1_000);
    done("a2", b!, y!, 2_000);
    done("c1", z!, b!, 3_000);

    expect(previousProjectRoots(y!)).toEqual([b, x]);
    expect(previousProjectRoots(b!)).toEqual([z]);
    expect(previousProjectRoots(x!)).toEqual([]);
  });

  it("never lists the project's own folder after it moved away and back", () => {
    const [c, a, b] = ["c", "a", "b"].map((name) => path.join(tmp, name));
    fs.mkdirSync(a!);
    const done = (moveId: string, sourceRoot: string, destinationRoot: string, finishedAt: number) =>
      writeMoveRecord(moveRecord({ moveId, sourceRoot, destinationRoot, state: "done", finishedAt }));
    // c → a, a → b, b → a: the paths under a are current again, b and c are old.
    done("m1", c!, a!, 1_000);
    done("m2", a!, b!, 2_000);
    done("m3", b!, a!, 3_000);

    expect(previousProjectRoots(a!)).toEqual([b, c]);
  });
});

describe("rewritePathsInDatabase", () => {
  // A layout key saved under both roots: a move rewrites the copy it just
  // made, where the old root's row is current; a repair on a project already
  // used at the new root keeps that row.
  it.each([
    { keepExisting: false, kept: "moved" },
    { keepExisting: true, kept: "current" },
  ])("keepExisting=$keepExisting keeps the $kept layout and drops the old key", ({ keepExisting, kept }) => {
    const { DatabaseSync } = loadNodeSqlite();
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("create table kv (key text primary key, value text)");
      const insert = db.prepare("insert into kv(key, value) values (?, ?)");
      insert.run("dock_layout:/old/proj", "\"moved\"");
      insert.run("dock_layout:/new/proj", "\"current\"");
      insert.run("tiling_tree:/old/proj:files", "\"tree\"");
      const runner = {
        all: (sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as never[])) as Array<Record<string, unknown>>,
        run: (sql: string, params: unknown[] = []) => Number(db.prepare(sql).run(...(params as never[])).changes),
      };

      expect(rewritePathsInDatabase(runner, ["/old/proj"], "/new/proj", { keepExisting })).toBeGreaterThan(0);
      expect(db.prepare("select key, value from kv order by key").all()).toEqual([
        { key: "dock_layout:/new/proj", value: `"${kept}"` },
        { key: "tiling_tree:/new/proj:files", value: "\"tree\"" },
      ]);
    } finally {
      db.close();
    }
  });
});
