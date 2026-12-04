import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetResolvedAdeDirs, resolveProjectAdeDir } from "../../../shared/adeDirNames";
import { migrateAdeDir } from "./adeDirMigration";

// The `.ade` → `.daex` move is a data-loss path: these cases pin that nothing
// is lost or half-moved whatever the disk does.

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "daex-dir-migration-"));
  forgetResolvedAdeDirs();
});

afterEach(() => {
  vi.restoreAllMocks();
  forgetResolvedAdeDirs();
  fs.rmSync(root, { recursive: true, force: true });
});

function write(relativePath: string, content: string): void {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function read(relativePath: string): string {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function isLink(relativePath: string): boolean {
  return fs.lstatSync(path.join(root, relativePath)).isSymbolicLink();
}

/** A project with state in `.ade` and git's records of two lanes under `.ade/worktrees`: one absolute, one relative. */
function seedProjectWithLanes(): void {
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
  write(".ade/ade.db", "database");
  write(".ade/secrets/key", "secret");
  write(".ade/worktrees/lane-a/.git", `gitdir: ${path.join(root, ".git", "worktrees", "lane-a")}\n`);
  write(".ade/worktrees/lane-b/.git", "gitdir: ../../../.git/worktrees/lane-b\n");
  write(".git/worktrees/lane-a/gitdir", `${path.join(root, ".ade", "worktrees", "lane-a", ".git").replace(/\\/g, "/")}\n`);
  write(".git/worktrees/lane-b/gitdir", "../../../.ade/worktrees/lane-b/.git\n");
  write(".git/worktrees/outside/gitdir", `${path.join(os.tmpdir(), "elsewhere", ".git").replace(/\\/g, "/")}\n`);
}

const project = () => ({ parentDir: root, kind: "project" as const, isBusy: () => false });

describe("migrateAdeDir", () => {
  it("does nothing for a project with no data folder yet", async () => {
    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "fresh" });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("moves .ade to .daex, links .ade back, re-points git's lane records, and a second run changes nothing", async () => {
    seedProjectWithLanes();

    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "moved", linked: true, worktreesRepointed: 2 });

    expect(fs.lstatSync(path.join(root, ".daex")).isDirectory()).toBe(true);
    expect(isLink(".ade")).toBe(true);
    expect(read(".daex/ade.db")).toBe("database");
    expect(read(".ade/secrets/key")).toBe("secret");
    expect(read(".git/worktrees/lane-a/gitdir").trim()).toBe(path.join(root, ".daex", "worktrees", "lane-a", ".git").replace(/\\/g, "/"));
    expect(read(".git/worktrees/lane-b/gitdir").trim()).toBe("../../../.daex/worktrees/lane-b/.git");
    expect(read(".git/worktrees/outside/gitdir").trim()).toBe(path.join(os.tmpdir(), "elsewhere", ".git").replace(/\\/g, "/"));
    expect(resolveProjectAdeDir(root)).toBe(path.join(root, ".daex"));

    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "current", linked: true });
    expect(read(".daex/ade.db")).toBe("database");
    expect(read(".git/worktrees/lane-b/gitdir").trim()).toBe("../../../.daex/worktrees/lane-b/.git");
  });

  it("re-points git's lane records at the next start when a crash came between the rename and the link", async () => {
    seedProjectWithLanes();
    // What a process killed right after `rename(.ade, .daex)` leaves: no link, records still naming `.ade`.
    fs.renameSync(path.join(root, ".ade"), path.join(root, ".daex"));

    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "current", linked: true });

    expect(isLink(".ade")).toBe(true);
    expect(read(".git/worktrees/lane-a/gitdir").trim()).toBe(path.join(root, ".daex", "worktrees", "lane-a", ".git").replace(/\\/g, "/"));
    expect(read(".git/worktrees/lane-b/gitdir").trim()).toBe("../../../.daex/worktrees/lane-b/.git");
    expect(read(".git/worktrees/outside/gitdir").trim()).toBe(path.join(os.tmpdir(), "elsewhere", ".git").replace(/\\/g, "/"));
  });

  it("leaves both folders alone when both hold data, and the resolver keeps the one with the state", async () => {
    write(".ade/ade.db", "old");
    write(".daex/skills/x/SKILL.md", "from a teammate's commit");

    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "both-exist", using: ".ade" });
    expect(read(".ade/ade.db")).toBe("old");
    expect(read(".daex/skills/x/SKILL.md")).toBe("from a teammate's commit");
    expect(resolveProjectAdeDir(root)).toBe(path.join(root, ".ade"));

    write(".daex/ade.db", "new");
    forgetResolvedAdeDirs();
    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "both-exist", using: ".daex" });
    expect(read(".ade/ade.db")).toBe("old");
    expect(read(".daex/ade.db")).toBe("new");
  });

  it("moves past an empty .daex beside the real data", async () => {
    write(".ade/ade.db", "database");
    fs.mkdirSync(path.join(root, ".daex"));

    await expect(migrateAdeDir(project())).resolves.toMatchObject({ action: "moved", linked: true });
    expect(read(".daex/ade.db")).toBe("database");
  });

  it("keeps .ade exactly as it was when the rename fails", async () => {
    write(".ade/ade.db", "database");
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    });

    await expect(migrateAdeDir(project())).resolves.toMatchObject({ action: "kept-legacy", reason: "rename-failed" });
    expect(fs.existsSync(path.join(root, ".daex"))).toBe(false);
    expect(read(".ade/ade.db")).toBe("database");
  });

  it("puts the folder back when the link cannot be made", async () => {
    write(".ade/ade.db", "database");
    vi.spyOn(fs, "symlinkSync").mockImplementation(() => {
      throw Object.assign(new Error("EPERM: links not supported"), { code: "EPERM" });
    });

    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "kept-legacy", reason: "link-failed" });
    expect(fs.existsSync(path.join(root, ".daex"))).toBe(false);
    expect(isLink(".ade")).toBe(false);
    expect(read(".ade/ade.db")).toBe("database");
  });

  it("waits while another process has the folder open, and when the check itself fails", async () => {
    write(".ade/ade.db", "database");

    await expect(migrateAdeDir({ ...project(), isBusy: () => true })).resolves.toEqual({ action: "kept-legacy", reason: "busy" });
    await expect(migrateAdeDir({ ...project(), isBusy: () => { throw new Error("cannot tell"); } }))
      .resolves.toEqual({ action: "kept-legacy", reason: "busy" });
    expect(read(".ade/ade.db")).toBe("database");
    expect(fs.existsSync(path.join(root, ".daex"))).toBe(false);
  });

  it("defers the move when git cannot read the repository", async () => {
    write(".git/HEAD", "not a ref\n");
    write(".ade/ade.db", "database");

    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "kept-legacy", reason: "busy" });
    expect(isLink(".ade")).toBe(false);
    expect(fs.existsSync(path.join(root, ".daex"))).toBe(false);
  });

  it("keeps .ade in a repository that tracks files in it", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "-q");
    write(".ade/.gitignore", "*\n!.gitignore\n");
    write(".ade/ade.db", "database");
    git("add", ".ade/.gitignore");

    await expect(migrateAdeDir(project())).resolves.toEqual({ action: "kept-legacy", reason: "tracked-files" });
    expect(isLink(".ade")).toBe(false);
    expect(fs.existsSync(path.join(root, ".daex"))).toBe(false);
    expect(resolveProjectAdeDir(root)).toBe(path.join(root, ".ade"));
  });

  it("leaves an .ade the person linked somewhere else alone", async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "daex-dir-elsewhere-"));
    try {
      fs.writeFileSync(path.join(elsewhere, "ade.db"), "database");
      fs.symlinkSync(elsewhere, path.join(root, ".ade"), process.platform === "win32" ? "junction" : "dir");

      await expect(migrateAdeDir(project())).resolves.toEqual({ action: "kept-legacy", reason: "legacy-is-link" });
      expect(fs.readFileSync(path.join(elsewhere, "ade.db"), "utf8")).toBe("database");
      expect(fs.existsSync(path.join(root, ".daex"))).toBe(false);
    } finally {
      fs.rmSync(path.join(root, ".ade"), { force: true, recursive: false });
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  // Critical path: desktop and brain can start together; if the peer already
  // moved .ade -> .daex and created the link before our rename, recognize the
  // completed move and refresh cached paths. On Windows, a transient handle
  // (e.g. update progress window) briefly fails rename with EBUSY.
  it("recovers when a concurrent process finishes the move and symlink before rename, and retries transient Windows locks", async () => {
    // 1. Concurrent mover completes rename + symlink inside isBusy(), so our renameSync hits EISDIR/EPERM.
    write(".ade/ade.db", "database");
    expect(resolveProjectAdeDir(root)).toBe(path.join(root, ".ade"));
    const warn = vi.fn();
    let simulatedPeer = false;

    const raceOutcome = await migrateAdeDir({
      ...project(),
      logger: { warn },
      isBusy: () => {
        if (!simulatedPeer) {
          simulatedPeer = true;
          fs.renameSync(path.join(root, ".ade"), path.join(root, ".daex"));
          fs.symlinkSync(
            process.platform === "win32" ? path.join(root, ".daex") : ".daex",
            path.join(root, ".ade"),
            process.platform === "win32" ? "junction" : "dir",
          );
        }
        return false;
      },
    });

    expect(raceOutcome).toEqual({ action: "current", linked: true });
    expect(warn).not.toHaveBeenCalledWith("daex_dir.move_failed", expect.anything());
    expect(resolveProjectAdeDir(root)).toBe(path.join(root, ".daex"));
    expect(read(".daex/ade.db")).toBe("database");

    // 2. Windows transient EBUSY lock clears on retry and completes the move cleanly.
    const winRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daex-dir-win-retry-"));
    const realPlatform = process.platform;
    const realRename = fs.renameSync;
    const realSymlink = fs.symlinkSync;
    try {
      fs.mkdirSync(path.join(winRoot, ".ade"), { recursive: true });
      fs.writeFileSync(path.join(winRoot, ".ade", "ade.db"), "win-db");
      Object.defineProperty(process, "platform", { value: "win32" });
      let attempts = 0;
      vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        attempts += 1;
        if (attempts === 1) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
        realRename(from, to);
      });
      if (realPlatform !== "win32") {
        vi.spyOn(fs, "symlinkSync").mockImplementation((target, linkPath) => {
          realSymlink(path.basename(String(target)), linkPath, "dir");
        });
      }

      const winOutcome = await migrateAdeDir({ parentDir: winRoot, kind: "project", isBusy: () => false });
      expect(winOutcome).toEqual({ action: "moved", linked: true, worktreesRepointed: 0 });
      expect(attempts).toBe(2);
      expect(fs.readFileSync(path.join(winRoot, ".daex", "ade.db"), "utf8")).toBe("win-db");
      expect(fs.lstatSync(path.join(winRoot, ".ade")).isSymbolicLink()).toBe(true);
    } finally {
      Object.defineProperty(process, "platform", { value: realPlatform });
      fs.rmSync(winRoot, { recursive: true, force: true });
    }
  });
});
