import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runGit } from "../git/git";
import { getTurnFileDiffFromGit } from "./turnFileDiff";

describe("turn file diff is one implementation", () => {
  const repos: string[] = [];

  const git = async (cwd: string, args: string[]): Promise<void> => {
    const result = await runGit(args, { cwd, timeoutMs: 20_000 });
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
    }
  };

  const makeRepo = async (): Promise<{ cwd: string; head: string }> => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ade-turn-diff-shared-"));
    repos.push(cwd);
    await git(cwd, ["init", "--initial-branch=main"]);
    await git(cwd, ["config", "user.email", "test@example.com"]);
    await git(cwd, ["config", "user.name", "ADE Test"]);
    await git(cwd, ["config", "commit.gpgsign", "false"]);
    fs.writeFileSync(path.join(cwd, "app.ts"), "before\n", "utf8");
    await git(cwd, ["add", "."]);
    await git(cwd, ["commit", "-m", "base"]);
    const head = (await runGit(["rev-parse", "HEAD"], { cwd, timeoutMs: 20_000 })).stdout.trim();
    return { cwd, head };
  };

  afterAll(() => {
    for (const cwd of repos.splice(0)) fs.rmSync(cwd, { recursive: true, force: true });
  });

  it("reads the modified side from the working tree when the turn never committed", async () => {
    const { cwd, head } = await makeRepo();
    fs.writeFileSync(path.join(cwd, "app.ts"), "uncommitted edit\n", "utf8");

    const diff = await getTurnFileDiffFromGit(cwd, {
      sessionId: "s1",
      beforeSha: head,
      afterSha: head,
      filePath: "app.ts",
    });

    expect(diff.original).toMatchObject({ exists: true, text: "before\n" });
    expect(diff.modified).toMatchObject({ exists: true, text: "uncommitted edit\n" });
  });

  // A checkout that writes CRLF has CRLF on disk where the commit has LF; the
  // commit side takes the checkout's endings, so only the edited line differs.
  it.each([
    ["autocrlf=true", "true", null, "before\r\n"],
    ["autocrlf=input", "input", null, "before\r\n"],
    ["autocrlf=false", "false", null, "before\n"],
    ["text=auto with autocrlf=false", "false", "* text=auto\n", "before\r\n"],
    ["eol=crlf with autocrlf=false", "false", "*.ts eol=crlf\n", "before\r\n"],
    ["-text with autocrlf=true", "true", "app.ts -text\n", "before\n"],
  ] as const)("a CRLF file on disk against its commit: %s", async (_label, autocrlf, attributes, originalText) => {
    const { cwd, head } = await makeRepo();
    await git(cwd, ["config", "core.autocrlf", autocrlf]);
    if (attributes) fs.writeFileSync(path.join(cwd, ".gitattributes"), attributes, "utf8");
    fs.writeFileSync(path.join(cwd, "app.ts"), "before\r\nafter\r\n", "utf8");

    const diff = await getTurnFileDiffFromGit(cwd, { sessionId: "s1", beforeSha: head, afterSha: head, filePath: "app.ts" });

    expect(diff.original.text).toBe(originalText);
    expect(diff.modified.text).toBe("before\r\nafter\r\n");
  });
});
