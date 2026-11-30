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
  execFileSync("git", ["init", "-q"], { cwd: project });
  // A project that commits a file DAEX would otherwise treat as its own.
  // A committed file inside a DAEX-local folder keeps only itself.
  execFileSync("git", ["add", "src/index.ts", ".ade/skills/review.md", ".ade/ade.yaml", ".ade/transcripts/README.md"], { cwd: project });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: project });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { root, home, project, publicKey, privateKey };
}

const quiet = { info: () => {}, warn: () => {} };

describe("runMachineWipe", () => {
  it("removes DAEX's data, keeps the person's, and sends a receipt only this computer could sign", async () => {
    const { home, project, publicKey, privateKey } = fixture();
    const sent: Array<{ machineKey: string; nonce: string; signature: string }> = [];
    let signedOut = 0;
    const marker = await runMachineWipe({
      adeHome: home,
      platform: "linux",
      projectRoots: () => [project],
      signReceipt: (message) => sign(null, Buffer.from(message), privateKey).toString("base64"),
      signOut: () => { signedOut += 1; },
      sendReceipt: async (receipt) => { sent.push(receipt); return true; },
      logger: quiet,
    }, { baseUrl: "https://directory.test", machineKey: "laptop", nonce: "n0nce", requestedAt: 1 });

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

    expect(sent).toHaveLength(1);
    const receipt = sent[0]!;
    expect(verify(null, Buffer.from(machineWipeReceiptMessage("laptop", "n0nce")), publicKey, Buffer.from(receipt.signature, "base64"))).toBe(true);
    expect(marker.receipt).toBeNull();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("holds the receipt while a file is left, and sends it once a later start removes it", async () => {
    const { home, project, privateKey } = fixture();
    // A folder whose contents cannot be removed stands in for a file Windows holds open.
    const held = path.join(project, ".ade/cache");
    fs.chmodSync(held, 0o500);
    const sent: string[] = [];
    const deps = {
      adeHome: home,
      platform: process.platform,
      projectRoots: () => [project],
      signReceipt: (message: string) => sign(null, Buffer.from(message), privateKey).toString("base64"),
      signOut: () => {},
      sendReceipt: async (receipt: { nonce: string }) => { sent.push(receipt.nonce); return true; },
      logger: quiet,
    };
    const marker = await runMachineWipe(deps, { baseUrl: "https://directory.test", machineKey: "laptop", nonce: "n0nce", requestedAt: 1 });
    expect(marker.leftovers).toEqual([held]);
    expect(sent).toEqual([]);

    fs.chmodSync(held, 0o700);
    await finishMachineWipe(deps);
    expect(fs.existsSync(held)).toBe(false);
    expect(sent).toEqual(["n0nce"]);
  });

  it("keeps an unsent receipt and the second sweep for the next start", async () => {
    const { home, project, privateKey } = fixture();
    await runMachineWipe({
      adeHome: home,
      platform: "linux",
      projectRoots: () => [project],
      signReceipt: (message) => sign(null, Buffer.from(message), privateKey).toString("base64"),
      signOut: () => {},
      sendReceipt: async () => false,
      logger: quiet,
    }, { baseUrl: "https://directory.test", machineKey: "laptop", nonce: "n0nce", requestedAt: 1 });
    // A chat of the stopping brain wrote one more line after the sweep.
    write(path.join(project, ".ade/transcripts/chat/late.jsonl"));
    write(path.join(home, "ade.db"));

    const sent: string[] = [];
    await finishMachineWipe({ adeHome: home, platform: "linux", logger: quiet, sendReceipt: async (receipt) => { sent.push(receipt.nonce); return true; } });
    expect(sent).toEqual(["n0nce"]);
    expect(fs.readdirSync(path.join(project, ".ade/transcripts"))).toEqual(["README.md"]);
    expect(fs.existsSync(path.join(home, "ade.db"))).toBe(false);
    const marker = JSON.parse(fs.readFileSync(path.join(home, "machine-wiped.json"), "utf8"));
    expect(marker).toMatchObject({ receipt: null, resweepProjectRoots: null });

    // Once finished, a later start touches nothing.
    write(path.join(home, "ade.db"));
    await finishMachineWipe({ adeHome: home, platform: "linux", logger: quiet, sendReceipt: async () => true });
    expect(fs.existsSync(path.join(home, "ade.db"))).toBe(true);
  });
});
