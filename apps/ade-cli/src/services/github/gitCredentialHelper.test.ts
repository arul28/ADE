import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADE_GIT_CREDENTIAL_HELPER_KEY,
  adeGitCredentialHelperValue,
  ensureCloudGitCredentialHelper,
  formatGitCredentialMissingMessage,
  githubOwnerFromCredentialPath,
  parseAdeGitCredentialHelperLauncher,
  repairCloudLocalCredentialHelper,
  runGitCredentialHelper,
} from "./gitCredentialHelper";

async function invokeHelper(
  operation: string,
  requestText: string,
  deps: {
    readToken: (ctx: { owner: string | null }) => Promise<string | null>;
    describeFailure?: (ctx: { owner: string | null; error: unknown }) => Promise<string | null> | string | null;
  },
) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = "";
  let err = "";
  stdout.on("data", (chunk) => { out += String(chunk); });
  stderr.on("data", (chunk) => { err += String(chunk); });
  stdin.end(requestText);
  const exitCode = await runGitCredentialHelper(operation, { ...deps, stdin, stdout, stderr });
  return { exitCode, stdout: out, stderr: err };
}

describe("runGitCredentialHelper", () => {
  it("skips readToken and prints nothing for non-github.com or non-https requests", async () => {
    const readToken = vi.fn(async () => "ghp_should_not_run");
    const gitlab = await invokeHelper("get", "protocol=https\nhost=gitlab.com\n\n", { readToken });
    expect(gitlab).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const http = await invokeHelper("get", "protocol=http\nhost=github.com\n\n", { readToken });
    expect(http).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(readToken).not.toHaveBeenCalled();
  });

  it("extracts owner from git credential path and answers https://github.com", async () => {
    const readToken = vi.fn(async () => "ghu_account_app_token");
    const res = await invokeHelper("get", "protocol=https\nhost=github.com\npath=acme-org/web.git\n\n", { readToken });
    expect(readToken).toHaveBeenCalledWith({ owner: "acme-org" });
    expect(res).toEqual({
      exitCode: 0,
      stdout: "username=x-access-token\npassword=ghu_account_app_token\n",
      stderr: "",
    });
  });

  it("prints actionable stderr message from describeFailure when no credential can push", async () => {
    const res = await invokeHelper("get", "protocol=https\nhost=github.com\npath=acme-org/web.git\n\n", {
      readToken: async () => { throw new Error("GitHub auth missing"); },
      describeFailure: ({ owner }) => formatGitCredentialMissingMessage({ kind: "app_not_installed", owner: owner ?? "acme-org" }),
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe("");
    expect(res.stderr).toContain("isn't installed on acme-org");
    expect(res.stderr).toContain("gh auth login");
  });

  it("validates githubOwnerFromCredentialPath and parseAdeGitCredentialHelperLauncher", () => {
    expect(githubOwnerFromCredentialPath("/acme-org/repo.git")).toBe("acme-org");
    expect(githubOwnerFromCredentialPath("bad owner/repo")).toBeNull();
    expect(parseAdeGitCredentialHelperLauncher("!'/opt/ade/bin/ade' git credential")).toBe("/opt/ade/bin/ade");
    expect(parseAdeGitCredentialHelperLauncher("!'/home/node/.ade/bin/daex' git credential")).toBe("/home/node/.ade/bin/daex");
    expect(parseAdeGitCredentialHelperLauncher("!gh auth git-credential")).toBeNull();
  });
});

describe("ensureCloudGitCredentialHelper & repairCloudLocalCredentialHelper", () => {
  let dir: string;
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
  const gitGlobal = (args: string[]): string => {
    try {
      return execFileSync("git", ["config", "--global", ...args], { encoding: "utf8" });
    } catch {
      return "";
    }
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-git-cred-helper-"));
    process.env.GIT_CONFIG_GLOBAL = path.join(dir, "gitconfig");
    process.env.GIT_CONFIG_NOSYSTEM = "1";
  });

  afterEach(() => {
    if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved.global;
    if (saved.nosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = saved.nosystem;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes global helper, updates its own launcher path, and never overwrites a user helper", async () => {
    const adeHome = path.join(dir, "ade");
    const first = await ensureCloudGitCredentialHelper({ adeHome, launcher: "/opt/ade/bin/ade" });
    expect(first).toEqual({ state: "written", launcher: "/opt/ade/bin/ade" });
    expect(gitGlobal(["--get-all", ADE_GIT_CREDENTIAL_HELPER_KEY]).trimEnd().split(/\r?\n/)).toEqual([
      "",
      adeGitCredentialHelperValue("/opt/ade/bin/ade"),
    ]);

    const again = await ensureCloudGitCredentialHelper({ adeHome, launcher: "/opt/ade/bin/ade" });
    expect(again).toEqual({ state: "current", launcher: "/opt/ade/bin/ade" });

    const updated = await ensureCloudGitCredentialHelper({ adeHome, launcher: "/home/node/.ade/bin/ade" });
    expect(updated).toEqual({ state: "written", launcher: "/home/node/.ade/bin/ade" });
    expect(gitGlobal(["--get-all", ADE_GIT_CREDENTIAL_HELPER_KEY]).trimEnd().split(/\r?\n/)).toEqual([
      "",
      adeGitCredentialHelperValue("/home/node/.ade/bin/ade"),
    ]);

    // A person configures their own helper: DAEX must keep it.
    execFileSync("git", ["config", "--global", "--replace-all", ADE_GIT_CREDENTIAL_HELPER_KEY, "!gh auth git-credential"]);
    const kept = await ensureCloudGitCredentialHelper({ adeHome, launcher: "/opt/ade/bin/ade" });
    expect(kept).toEqual({ state: "kept" });
    expect(gitGlobal(["--get-all", ADE_GIT_CREDENTIAL_HELPER_KEY]).trim()).toBe("!gh auth git-credential");
  });

  it("repairs a stale local DAEX credential helper path (e.g. after a cloud computer move) while leaving live or user helpers alone", async () => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["config", "--local", "--add", ADE_GIT_CREDENTIAL_HELPER_KEY, ""], { cwd: repo });
    execFileSync("git", ["config", "--local", "--add", ADE_GIT_CREDENTIAL_HELPER_KEY, adeGitCredentialHelperValue("/home/node/.ade/bin/ade")], { cwd: repo });

    const repaired = await repairCloudLocalCredentialHelper(repo, {
      launcher: "/opt/ade/bin/ade",
      isExecutable: (file) => file === "/opt/ade/bin/ade",
    });
    expect(repaired).toBe("repaired");
    const entries = execFileSync("git", ["config", "--local", "--get-all", ADE_GIT_CREDENTIAL_HELPER_KEY], { cwd: repo, encoding: "utf8" })
      .trimEnd()
      .split(/\r?\n/);
    expect(entries).toEqual(["", adeGitCredentialHelperValue("/opt/ade/bin/ade")]);

    // Already live: unchanged.
    const unchanged = await repairCloudLocalCredentialHelper(repo, {
      launcher: "/opt/ade/bin/ade",
      isExecutable: (file) => file === "/opt/ade/bin/ade",
    });
    expect(unchanged).toBe("unchanged");
  });
});
