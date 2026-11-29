import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetResolvedAdeDirs } from "../../../../desktop/src/shared/adeDirNames";
import { loadNodeSqlite } from "../../../../desktop/src/main/services/projects/readOnlySqlite";
import { repointMovedDataFolders } from "./dataFolderRepoint";

// After `.ade` moved to `.daex`, stored lane paths and each agent's per-folder
// history must follow, or every lane breaks when the `.ade` link goes.

let scratch: string;
let projectRoot: string;
let home: string;

beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "daex-repoint-")));
  projectRoot = path.join(scratch, "project");
  home = path.join(scratch, "home");
  fs.mkdirSync(path.join(projectRoot, ".daex", "worktrees", "lane-a"), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("ADE_HOME", path.join(home, ".daex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
  vi.stubEnv("CODEX_HOME", "");
  forgetResolvedAdeDirs();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  forgetResolvedAdeDirs();
  fs.rmSync(scratch, { recursive: true, force: true });
});

function database() {
  const { DatabaseSync } = loadNodeSqlite();
  const db = new DatabaseSync(":memory:");
  db.exec("create table lanes (id text primary key, worktree_path text, attached_root_path text)");
  db.exec("create table computer_use_artifacts (id text primary key, uri text not null, metadata_json text)");
  return {
    db,
    runner: {
      all: (sql: string, params: Array<string | number> = []) => db.prepare(sql).all(...params) as Array<Record<string, unknown>>,
      run: (sql: string, params: Array<string | number> = []) => Number(db.prepare(sql).run(...params).changes),
    },
  };
}

const slug = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/gu, "-");

describe("repointMovedDataFolders", () => {
  it("points lane rows, proof URIs and the lane's Claude history at .daex, once", () => {
    const oldLane = path.join(projectRoot, ".ade", "worktrees", "lane-a");
    const newLane = path.join(projectRoot, ".daex", "worktrees", "lane-a");
    const { db, runner } = database();
    db.prepare("insert into lanes values (?, ?, null)").run("primary", projectRoot);
    db.prepare("insert into lanes values (?, ?, null)").run("lane-a", oldLane);
    db.prepare("insert into lanes values (?, ?, null)").run("lane-fwd", oldLane.replace(/\\/g, "/"));
    db.prepare("insert into computer_use_artifacts values (?, ?, ?)").run(
      "proof",
      ".ade/artifacts/computer-use/shot.png",
      JSON.stringify({ absolutePath: path.join(projectRoot, ".ade", "artifacts", "computer-use", "shot.png"), title: "kept .ade text" }),
    );
    const claudeProjects = path.join(home, ".claude", "projects");
    fs.mkdirSync(path.join(claudeProjects, slug(oldLane)), { recursive: true });
    fs.writeFileSync(path.join(claudeProjects, slug(oldLane), "session-1.jsonl"), `${JSON.stringify({ cwd: oldLane })}\n`);
    const localYaml = path.join(projectRoot, ".daex", "local.yaml");
    fs.writeFileSync(localYaml, "version: 1\nproject:\n  iconPath: .ade/project-icons/brand-0123456789ab.png\n# .ade/project-icons/ in a comment stays\n");

    const result = repointMovedDataFolders({ db: runner, projectRoot, homeDir: home });

    expect(result).toMatchObject({ historyMoved: 1, problems: [] });
    const lanes = Object.fromEntries((runner.all("select id, worktree_path as p from lanes")).map((row) => [row.id, row.p]));
    expect(lanes).toEqual({ primary: projectRoot, "lane-a": newLane, "lane-fwd": newLane.replace(/\\/g, "/") });
    const artifact = runner.all("select uri, metadata_json as meta from computer_use_artifacts")[0]!;
    expect(artifact.uri).toBe(".daex/artifacts/computer-use/shot.png");
    expect(JSON.parse(String(artifact.meta))).toEqual({
      absolutePath: path.join(projectRoot, ".daex", "artifacts", "computer-use", "shot.png"),
      title: "kept .ade text",
    });
    expect(fs.existsSync(path.join(claudeProjects, slug(oldLane)))).toBe(false);
    expect(fs.readdirSync(path.join(claudeProjects, slug(newLane)))).toEqual(["session-1.jsonl"]);
    expect(fs.readFileSync(localYaml, "utf8")).toBe("version: 1\nproject:\n  iconPath: .daex/project-icons/brand-0123456789ab.png\n# .ade/project-icons/ in a comment stays\n");

    // Done once: a row written under the old name later is not rescanned.
    db.prepare("insert into lanes values (?, ?, null)").run("late", oldLane);
    expect(repointMovedDataFolders({ db: runner, projectRoot, homeDir: home })).toBeNull();
    expect(runner.all("select worktree_path as p from lanes where id = 'late'")[0]!.p).toBe(oldLane);
  });

  it("does nothing while the project's data folder has not moved", () => {
    fs.rmSync(path.join(projectRoot, ".daex"), { recursive: true });
    fs.mkdirSync(path.join(projectRoot, ".ade"), { recursive: true });
    const { db, runner } = database();
    const lane = path.join(projectRoot, ".ade", "worktrees", "lane-a");
    db.prepare("insert into lanes values (?, ?, null)").run("lane-a", lane);

    expect(repointMovedDataFolders({ db: runner, projectRoot, homeDir: home })).toBeNull();
    expect(runner.all("select worktree_path as p from lanes")[0]!.p).toBe(lane);
  });
});
