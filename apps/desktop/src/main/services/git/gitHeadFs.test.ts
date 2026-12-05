import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readHeadShaViaFs, readHeadSymbolicRefViaFs } from "./gitHeadFs";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_256 = "c".repeat(64);

let root: string;

function write(rel: string, content: string): void {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "git-head-fs-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("readHeadShaViaFs", () => {
  it.each([
    ["a loose branch ref", { "repo/.git/HEAD": "ref: refs/heads/main\n", "repo/.git/refs/heads/main": `${SHA_A}\n` }, SHA_A],
    ["a detached SHA-1 HEAD", { "repo/.git/HEAD": `${SHA_A}\n` }, SHA_A],
    ["a detached SHA-256 HEAD", { "repo/.git/HEAD": `${SHA_256}\n` }, SHA_256],
    ["a CRLF HEAD and ref", { "repo/.git/HEAD": "ref: refs/heads/main\r\n", "repo/.git/refs/heads/main": `${SHA_A}\r\n` }, SHA_A],
    [
      "a packed ref with comments, peeled lines and CRLF",
      {
        "repo/.git/HEAD": "ref: refs/heads/feature/x\n",
        "repo/.git/packed-refs": `# pack-refs with: peeled fully-peeled sorted \r\n${SHA_B} refs/heads/feature/xy\r\n${SHA_A} refs/heads/feature/x\r\n^${SHA_B}\r\n`,
      },
      SHA_A,
    ],
    [
      "a loose ref over a stale packed entry",
      {
        "repo/.git/HEAD": "ref: refs/heads/main\n",
        "repo/.git/refs/heads/main": `${SHA_B}\n`,
        "repo/.git/packed-refs": `${SHA_A} refs/heads/main\n`,
      },
      SHA_B,
    ],
    [
      "a symbolic ref chain",
      {
        "repo/.git/HEAD": "ref: refs/heads/alias\n",
        "repo/.git/refs/heads/alias": "ref: refs/heads/main\n",
        "repo/.git/refs/heads/main": `${SHA_A}\n`,
      },
      SHA_A,
    ],
  ])("reads %s", async (_name, files, sha) => {
    for (const [rel, content] of Object.entries(files)) write(rel, content);
    await expect(readHeadShaViaFs(path.join(root, "repo"))).resolves.toEqual({ status: "ok", sha });
  });

  it.each([
    ["relative", (common: string) => path.relative(path.join(root, "wt"), path.join(common, "worktrees", "wt"))],
    ["absolute", (common: string) => path.join(common, "worktrees", "wt")],
  ])("reads a linked worktree with a %s gitdir and commondir", async (_name, pointer) => {
    const common = path.join(root, "main", ".git");
    write("main/.git/HEAD", "ref: refs/heads/main\n");
    write("main/.git/refs/heads/main", `${SHA_A}\n`);
    write("main/.git/refs/heads/lane", `${SHA_B}\n`);
    write("main/.git/packed-refs", `${SHA_A} refs/heads/lane\n`);
    write("main/.git/worktrees/wt/HEAD", "ref: refs/heads/lane\n");
    write("main/.git/worktrees/wt/commondir", "../..\r\n");
    write("wt/.git", `gitdir: ${pointer(common)}\r\n`);
    await expect(readHeadShaViaFs(path.join(root, "wt"))).resolves.toEqual({ status: "ok", sha: SHA_B });
  });

  it("honors commondir in a .git folder", async () => {
    write("shared/refs/heads/main", `${SHA_A}\n`);
    write("repo/.git/HEAD", "ref: refs/heads/main\n");
    write("repo/.git/commondir", "../../shared\n");
    await expect(readHeadShaViaFs(path.join(root, "repo"))).resolves.toEqual({ status: "ok", sha: SHA_A });
  });

  it("asks git for a symlinked loose ref", async () => {
    write("repo/.git/HEAD", "ref: refs/heads/main\n");
    write("repo/.git/refs/heads/other", `${SHA_A}\n`);
    fs.symlinkSync("other", path.join(root, "repo/.git/refs/heads/main"));
    const result = await readHeadShaViaFs(path.join(root, "repo"));
    expect(result.status).toBe("fallback");
  });

  it.skipIf(process.platform === "win32").each(["HEAD", "refs/heads/main", "packed-refs"])(
    "asks git, without blocking, when %s is a FIFO",
    async (name) => {
      write("repo/.git/HEAD", "ref: refs/heads/main\n");
      fs.rmSync(path.join(root, "repo/.git", name), { force: true });
      fs.mkdirSync(path.dirname(path.join(root, "repo/.git", name)), { recursive: true });
      execFileSync("mkfifo", [path.join(root, "repo/.git", name)]);
      const result = await readHeadShaViaFs(path.join(root, "repo"));
      expect(result.status).toBe("fallback");
    },
  );

  it("answers unborn when the branch has no loose or packed ref", async () => {
    write("repo/.git/HEAD", "ref: refs/heads/main\n");
    write("repo/.git/packed-refs", `${SHA_A} refs/heads/other\n`);
    await expect(readHeadShaViaFs(path.join(root, "repo"))).resolves.toEqual({ status: "unborn" });
  });

  it("answers missing, not fallback, when the worktree folder is gone", async () => {
    await expect(readHeadShaViaFs(path.join(root, "gone"))).resolves.toEqual({ status: "missing" });
  });

  it.each([
    ["a symbolic ref cycle", { "repo/.git/HEAD": "ref: refs/heads/a\n", "repo/.git/refs/heads/a": "ref: refs/heads/b\n", "repo/.git/refs/heads/b": "ref: refs/heads/a\n" }],
    ["a reftable folder", { "repo/.git/HEAD": "ref: refs/heads/main\n", "repo/.git/reftable/tables.list": "" }],
    ["the reftable HEAD stub", { "repo/.git/HEAD": "ref: refs/heads/.invalid\n" }],
    ["a traversal ref in HEAD", { "repo/.git/HEAD": "ref: ../../etc/passwd\n" }],
    ["a traversal ref under refs/", { "repo/.git/HEAD": "ref: refs/../../../etc/passwd\n" }],
    ["an absolute ref", { "repo/.git/HEAD": "ref: /etc/passwd\n" }],
    ["a garbled HEAD", { "repo/.git/HEAD": "nonsense\n" }],
    ["an existing folder with no .git", { "repo/file.txt": "" }],
  ])("asks git for %s", async (_name, files) => {
    for (const [rel, content] of Object.entries(files)) write(rel, content);
    const result = await readHeadShaViaFs(path.join(root, "repo"));
    expect(result.status).toBe("fallback");
  });

  it("matches git rev-parse HEAD on a real repository and linked worktree", async () => {
    // An empty global config and no system config: a user's init.defaultRefFormat=reftable must not change the repo.
    const globalConfig = path.join(root, "gitconfig");
    fs.writeFileSync(globalConfig, "");
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: globalConfig, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
      }).trim();
    const repo = path.join(root, "real");
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "commit", "-q", "--allow-empty", "-m", "one");
    git(repo, "worktree", "add", "-q", "-b", "lane", path.join(root, "real-wt"));
    // Pack first, so main reads from packed-refs and lane from a newer loose ref.
    git(repo, "pack-refs", "--all");
    git(path.join(root, "real-wt"), "commit", "-q", "--allow-empty", "-m", "two");
    for (const dir of [repo, path.join(root, "real-wt")]) {
      await expect(readHeadShaViaFs(dir)).resolves.toEqual({ status: "ok", sha: git(dir, "rev-parse", "HEAD") });
      await expect(readHeadSymbolicRefViaFs(dir)).resolves.toEqual({
        status: "ok",
        ref: git(dir, "rev-parse", "--symbolic-full-name", "HEAD"),
      });
    }
    // Detached HEAD answers `detached` without falling back to git.
    git(path.join(root, "real-wt"), "checkout", "-q", "--detach", "HEAD");
    await expect(readHeadSymbolicRefViaFs(path.join(root, "real-wt"))).resolves.toEqual({ status: "detached" });

    // Chained symbolic ref (`HEAD -> refs/heads/alias -> refs/heads/main`) resolves to the target branch.
    write("real/.git/refs/heads/alias", "ref: refs/heads/main\n");
    write("real/.git/HEAD", "ref: refs/heads/alias\n");
    await expect(readHeadSymbolicRefViaFs(repo)).resolves.toEqual({
      status: "ok",
      ref: git(repo, "rev-parse", "--symbolic-full-name", "HEAD"),
    });
  });
});
