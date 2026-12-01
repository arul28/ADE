import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { finishMachineWipe, machineWipeReceiptMessage, runMachineWipe } from "./machineWipe";

/**
 * "Sign out and wipe" on the wiped computer. The contract is the line between
 * DAEX's data and the person's: everything DAEX keeps goes, and a project's
 * own files, git data, committed DAEX files and lane worktrees never do. The
 * receipt is signed with the identity key before that key is deleted.
 */

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function write(file: string, text = "x"): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "daex-wipe-"));
  roots.push(root);
  const home = path.join(root, ".daex");
  for (const file of ["secrets/credentials.json.enc", "secrets/sync-paired-devices.json", "ade.db", "personal-chats/state/a.json", "provider-logins/state.json", "runtime/brain.jsonl", "runtime/brain-run/1.json", "tools/@openai/codex/bin", "worktrees/lane-a/src.ts", "projects.json"]) {
    write(path.join(home, file));
  }
  const project = path.join(root, "repo");
  write(path.join(project, "src/index.ts"), "export {};");
  for (const file of ["ade.db", "transcripts/chat/1.jsonl", "transcripts/README.md", "cto/memory.md", "secrets/api-keys.v1.bin", "cache/x", "local.yaml", "skills/review.md", "templates/pr.md", "worktrees/lane-b/src/feature.ts", "ade.yaml"]) {
    write(path.join(project, ".ade", file));
  }
  // The developer's own git config (hooks, excludes) stays out of the fixture.
  const git = (gitArgs: string[]) => execFileSync("git", gitArgs, {
    cwd: project,
    env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" },
  });
  git(["init", "-q"]);
  // A project that commits a file DAEX would otherwise treat as its own.
  // A committed file inside a DAEX-local folder keeps only itself.
  git(["add", "-f", "src/index.ts", ".ade/skills/review.md", ".ade/ade.yaml", ".ade/transcripts/README.md"]);
  git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { root, home, project, publicKey, privateKey };
}

const quiet = { info: () => {}, warn: () => {} };

/**
 * Every test goes through here. The command runner is always a stub: on a
 * real Mac the wipe's `security delete-generic-password` would reach this
 * computer's own keychain. A stubbed macOS answers "no item left" (44).
 */
function wipeDeps(args: {
  home: string;
  project: string;
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
  sendReceipt?: (receipt: { machineKey: string; nonce: string; signature: string }) => Promise<boolean>;
  signOut?: () => void;
}) {
  const commands: string[][] = [];
  return {
    commands,
    deps: {
      adeHome: args.home,
      platform: "darwin" as const,
      projectRoots: () => [args.project],
      signReceipt: (message: string) => sign(null, Buffer.from(message), args.privateKey).toString("base64"),
      signOut: args.signOut ?? (() => {}),
      sendReceipt: args.sendReceipt ?? (async () => true),
      run: (command: string, commandArgs: string[]) => {
        commands.push([command, ...commandArgs]);
        return { status: 44 };
      },
      logger: quiet,
    },
  };
}

const WIPE = { baseUrl: "https://directory.test", machineKey: "laptop", nonce: "n0nce", requestedAt: 1 };

describe("runMachineWipe", () => {
  it("removes DAEX's data, keeps the person's, and the next start sends a receipt only this computer could sign", async () => {
    const { home, project, publicKey, privateKey } = fixture();
    const sent: Array<{ machineKey: string; nonce: string; signature: string }> = [];
    let signedOut = 0;
    const { deps, commands } = wipeDeps({
      home,
      project,
      privateKey,
      signOut: () => { signedOut += 1; },
      // The first upload fails (offline), the next one goes through.
      sendReceipt: async (receipt) => { sent.push(receipt); return sent.length > 1; },
    });
    await runMachineWipe(deps, WIPE);

    expect(signedOut).toBe(1);
    const left = (dir: string) => fs.readdirSync(dir).sort();
    expect(left(home)).toEqual(["machine-wiped.json", "runtime", "tools", "worktrees"]);
    expect(left(path.join(home, "runtime"))).toEqual(["brain-run"]);
    expect(fs.existsSync(path.join(home, "worktrees/lane-a/src.ts"))).toBe(true);
    // The project: its own files and git data, committed DAEX files, shared assets and lanes stay.
    expect(left(path.join(project, ".ade"))).toEqual(["ade.yaml", "skills", "templates", "transcripts", "worktrees"]);
    expect(left(path.join(project, ".ade/transcripts"))).toEqual(["README.md"]);
    expect(fs.readFileSync(path.join(project, "src/index.ts"), "utf8")).toBe("export {};");
    expect(fs.existsSync(path.join(project, ".git/HEAD"))).toBe(true);
    expect(fs.existsSync(path.join(project, ".ade/worktrees/lane-b/src/feature.ts"))).toBe(true);
    // Only DAEX's own keychain services, through the runner it was given.
    expect(commands.map((command) => command.at(-1))).toEqual([
      "com.ade.desktop.api-keys.v1",
      "com.ade.runtime.credentials.file-store-key.v1",
      "com.ade.runtime.credentials.v1",
    ]);

    // This brain's chats can still write while it stops: no receipt until
    // the next start has swept once more.
    expect(sent).toEqual([]);
    write(path.join(project, ".ade/transcripts/chat/late.jsonl"));
    write(path.join(home, "ade.db"));
    await finishMachineWipe(deps);
    expect(left(path.join(project, ".ade/transcripts"))).toEqual(["README.md"]);
    expect(fs.existsSync(path.join(home, "ade.db"))).toBe(false);
    expect(sent).toHaveLength(1);
    expect(verify(null, Buffer.from(machineWipeReceiptMessage("laptop", "n0nce")), publicKey, Buffer.from(sent[0]!.signature, "base64"))).toBe(true);

    // Cleanup is done; only the upload is retried. DAEX in use since (a new
    // sign-in, new chats) is never swept again.
    write(path.join(home, "ade.db"));
    await finishMachineWipe(deps);
    expect(fs.existsSync(path.join(home, "ade.db"))).toBe(true);
    expect(sent).toHaveLength(2);
    await finishMachineWipe(deps);
    expect(sent).toHaveLength(2);
  });

  it("keeps the desktop's cleared flag when the brain saves progress", async () => {
    const { home, project, privateKey } = fixture();
    const markerPath = path.join(home, "machine-wiped.json");
    // The desktop sees the first marker and records its own cleanup while the brain is still wiping.
    const { deps } = wipeDeps({
      home,
      project,
      privateKey,
      signOut: () => {
        fs.writeFileSync(markerPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(markerPath, "utf8")), desktopCleared: true }));
      },
    });
    await runMachineWipe(deps, WIPE);
    expect(JSON.parse(fs.readFileSync(markerPath, "utf8"))).toMatchObject({ desktopCleared: true });

    // A later wipe (signed in again, wiped again) starts its own desktop cleanup.
    const { deps: next } = wipeDeps({ home, project, privateKey });
    await runMachineWipe(next, { ...WIPE, nonce: "n0nce-2" });
    expect(JSON.parse(fs.readFileSync(markerPath, "utf8"))).toMatchObject({ nonce: "n0nce-2", desktopCleared: false });
  });

  it("keeps an unreadable project list, and sweeps those projects once a later start can read it", async () => {
    const { home, project, privateKey } = fixture();
    const sent: string[] = [];
    let readable = false;
    const { deps } = wipeDeps({ home, project, privateKey, sendReceipt: async (receipt) => { sent.push(receipt.nonce); return true; } });
    const flaky = {
      ...deps,
      projectRoots: () => {
        if (!readable) throw new Error("projects.json: unsupported version");
        return [project];
      },
    };
    await runMachineWipe(flaky, WIPE);
    expect(fs.existsSync(path.join(home, "projects.json"))).toBe(true);
    // A full sweep is still owed: DAEX must not start over it.
    expect(await finishMachineWipe(flaky)).toBe("blocked");
    expect(fs.existsSync(path.join(project, ".ade/ade.db"))).toBe(true);
    expect(sent).toEqual([]);

    readable = true;
    expect(await finishMachineWipe(flaky)).toBe("finished");
    expect(fs.existsSync(path.join(project, ".ade/ade.db"))).toBe(false);
    expect(fs.existsSync(path.join(home, "projects.json"))).toBe(false);
    expect(sent).toEqual(["n0nce"]);
  });

  it("on a home the desktop app uses, holds the receipt until the app cleared its window data", async () => {
    const { home, project, privateKey } = fixture();
    write(path.join(home, "runtime/desktop-app.json"), "{}");
    const sent: string[] = [];
    const { deps } = wipeDeps({ home, project, privateKey, sendReceipt: async (receipt) => { sent.push(receipt.nonce); return true; } });
    await runMachineWipe(deps, WIPE);
    expect(await finishMachineWipe(deps)).toBe("pending");
    expect(sent).toEqual([]);

    const markerPath = path.join(home, "machine-wiped.json");
    fs.writeFileSync(markerPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(markerPath, "utf8")), desktopCleared: true }));
    expect(await finishMachineWipe(deps)).toBe("finished");
    expect(sent).toEqual(["n0nce"]);
  });

  it.skipIf(process.platform === "win32")("sweeps a project's DAEX folder kept on another disk through its link", async () => {
    const { root, home, privateKey } = fixture();
    // The supported layout: the project's only DAEX folder is a link.
    const project = path.join(root, "linked-project");
    write(path.join(project, "src/app.ts"), "keep");
    const elsewhere = path.join(root, "external-disk/.daex");
    write(path.join(elsewhere, "transcripts/chat/2.jsonl"));
    write(path.join(elsewhere, "cto/MEMORY.md"));
    write(path.join(elsewhere, "worktrees/lane-c/src.ts"));
    fs.symlinkSync(elsewhere, path.join(project, ".daex"), "dir");
    const { deps } = wipeDeps({ home, project, privateKey });
    await runMachineWipe(deps, WIPE);
    expect(fs.readdirSync(elsewhere)).toEqual(["worktrees"]);
    expect(fs.existsSync(path.join(elsewhere, "worktrees/lane-c/src.ts"))).toBe(true);
  });

  it("when git cannot answer, holds CTO memory for a later start that can ask git, and keeps the receipt until then", async () => {
    const { root, home, privateKey } = fixture();
    const project = path.join(root, "no-git-yet");
    write(path.join(project, ".ade/cto/MEMORY.md"));
    write(path.join(project, ".ade/cache/x"));
    const sent: string[] = [];
    const { deps } = wipeDeps({ home, project, privateKey, sendReceipt: async (receipt) => { sent.push(receipt.nonce); return true; } });
    await runMachineWipe(deps, WIPE);
    expect(await finishMachineWipe(deps)).toBe("pending");
    expect(fs.readdirSync(path.join(project, ".ade"))).toEqual(["cto"]);
    expect(sent).toEqual([]);

    execFileSync("git", ["init", "-q"], { cwd: project, env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" } });
    expect(await finishMachineWipe(deps)).toBe("finished");
    expect(fs.readdirSync(path.join(project, ".ade"))).toEqual([]);
    expect(sent).toEqual(["n0nce"]);
  });

  it.skipIf(process.platform === "win32")("never enters a .daex link DAEX ignores (beside a real .ade, leading into another repository)", async () => {
    const { root, home, project, privateKey } = fixture();
    const other = path.join(root, "other-repo");
    write(path.join(other, "src/main.ts"), "keep");
    write(path.join(other, "cache/data.bin"), "keep");
    execFileSync("git", ["init", "-q"], { cwd: other, env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" } });
    fs.symlinkSync(other, path.join(project, ".daex"), "dir");
    const { deps } = wipeDeps({ home, project, privateKey });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    expect(fs.readFileSync(path.join(other, "src/main.ts"), "utf8")).toBe("keep");
    expect(fs.readFileSync(path.join(other, "cache/data.bin"), "utf8")).toBe("keep");
    expect(fs.existsSync(path.join(other, ".git"))).toBe(true);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("holds the receipt while something is left, and sends it once a later start removes it", async () => {
    const { home, project, privateKey } = fixture();
    // A folder whose contents cannot be removed stands in for a file Windows holds open.
    const held = path.join(project, ".ade/cache");
    fs.chmodSync(held, 0o500);
    const sent: string[] = [];
    const { deps } = wipeDeps({ home, project, privateKey, sendReceipt: async (receipt) => { sent.push(receipt.nonce); return true; } });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    expect(fs.existsSync(path.join(held, "x"))).toBe(true);
    expect(sent).toEqual([]);

    // The person signs in here again and works; the wipe is still unfinished.
    // A later start retries only what was left, never their new chats.
    write(path.join(project, ".ade/transcripts/chat/new.jsonl"));
    write(path.join(home, "ade.db"));
    await finishMachineWipe(deps);
    expect(fs.existsSync(path.join(project, ".ade/transcripts/chat/new.jsonl"))).toBe(true);
    expect(fs.existsSync(path.join(home, "ade.db"))).toBe(true);
    expect(sent).toEqual([]);

    fs.chmodSync(held, 0o700);
    await finishMachineWipe(deps);
    expect(fs.existsSync(held)).toBe(false);
    expect(fs.existsSync(path.join(project, ".ade/transcripts/chat/new.jsonl"))).toBe(true);
    expect(sent).toEqual(["n0nce"]);
  });
});
