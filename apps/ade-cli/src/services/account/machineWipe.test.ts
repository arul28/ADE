import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeKeychainServiceName } from "../../../../desktop/src/main/services/ai/providerCredentialSources";
import {
  DAEX_SHARED_KEYCHAIN_SERVICES,
  finishMachineWipe,
  machineWipeReceiptMessage,
  otherDaexHomesOnThisComputer,
  runMachineWipe,
  watchMachineWipeReceipt,
} from "./machineWipe";

/**
 * "Sign out and wipe" on the wiped computer. The contract is the line between
 * DAEX's data and the person's: only what DAEX writes goes, once; the
 * person's files, git data, lanes and anything reached through a link never
 * do, and what is left is reported, never retried.
 *
 * Every test runs on a temp folder with a stubbed command runner and a fake
 * user home: nothing here reaches this computer's keychain or home.
 */

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    execFileSync("chmod", ["-R", "u+rwx", root]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function write(file: string, text = "x"): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const left = (dir: string) => fs.readdirSync(dir).sort();
const read = (file: string) => fs.readFileSync(file, "utf8");

/** git with the developer's own config (hooks, excludes) kept out. */
function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" } });
}

function commit(cwd: string, files: string[]): void {
  git(cwd, ["init", "-q"]);
  git(cwd, ["add", "-f", ...files]);
  git(cwd, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "daex-wipe-"));
  roots.push(root);
  const userHome = path.join(root, "user");
  const home = path.join(userHome, ".daex");
  for (const file of ["secrets/credentials.json.enc", "ade.db", "personal-chats/workspaces/w1/notes.md", "provider-logins/state.json", "runtime/brain.jsonl", "runtime/brain-run/1.json", "tools/@openai/codex/bin", "worktrees/lane-a/src.ts", "projects.json"]) {
    write(path.join(home, file));
  }
  const project = path.join(userHome, "src", "repo");
  write(path.join(project, "src/index.ts"), "export {};");
  for (const file of ["ade.db", "ade.db-wal", "transcripts/chat/1.jsonl", "transcripts/README.md", "cto/memory.md", "secrets/api-keys.v1.bin", "cache/x", "local.yaml", "skills/review.md", "templates/pr.md", "worktrees/lane-b/src/feature.ts", "remote-work/abc123/unpushed.ts", "ade.yaml", "unknown-tool/data"]) {
    write(path.join(project, ".ade", file));
  }
  commit(project, ["src/index.ts", ".ade/skills/review.md", ".ade/ade.yaml", ".ade/transcripts/README.md"]);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { root, userHome, home, project, publicKey, privateKey };
}

const quiet = { info: () => {}, warn: () => {} };
const WIPE = { baseUrl: "https://directory.test", machineKey: "laptop", nonce: "n0nce", requestedAt: 1 };

/** The deps every test uses: a stubbed runner (answering "no item left") and a fake user home. */
function wipeDeps(args: {
  home: string;
  userHome: string;
  projects: string[];
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
  platform?: NodeJS.Platform;
  otherDaexHomes?: string[];
  securityStatus?: number;
  receiptAccepted?: () => boolean;
}) {
  const commands: string[][] = [];
  const receipts: Array<{ nonce: string; signature: string; gaps: string[] }> = [];
  return {
    commands,
    receipts,
    deps: {
      adeHome: args.home,
      platform: args.platform ?? "darwin",
      userHome: args.userHome,
      otherDaexHomes: () => args.otherDaexHomes ?? [],
      projectRoots: () => args.projects,
      signReceipt: (message: string) => sign(null, Buffer.from(message), args.privateKey).toString("base64"),
      signOut: () => {},
      sendReceipt: async (receipt: { nonce: string; signature: string }, gaps: string[]) => {
        receipts.push({ nonce: receipt.nonce, signature: receipt.signature, gaps });
        return args.receiptAccepted?.() ?? true;
      },
      run: (command: string, commandArgs: string[]) => {
        commands.push([command, ...commandArgs]);
        return { status: args.securityStatus ?? 44 };
      },
      logger: quiet,
    },
  };
}

describe("runMachineWipe and the first start after it", () => {
  it("removes only DAEX's entries, keeps the person's, and sends a signed receipt", async () => {
    const { userHome, home, project, publicKey, privateKey } = fixture();
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(deps, WIPE);
    expect(receipts).toEqual([]);
    // Written while the wiping brain stops: the first start sweeps it too.
    write(path.join(project, ".ade/transcripts/chat/late.jsonl"));
    expect(await finishMachineWipe(deps)).toBe("finished");

    expect(left(home)).toEqual(["machine-wiped.json", "runtime", "tools", "worktrees"]);
    expect(left(path.join(home, "runtime"))).toEqual(["brain-run"]);
    // Kept: committed files, lanes, remote work copies, shared assets and anything not DAEX's.
    expect(left(path.join(project, ".ade"))).toEqual(["ade.yaml", "remote-work", "skills", "templates", "transcripts", "unknown-tool", "worktrees"]);
    expect(left(path.join(project, ".ade/transcripts"))).toEqual(["README.md"]);
    expect(read(path.join(project, ".ade/remote-work/abc123/unpushed.ts"))).toBe("x");
    expect(read(path.join(project, "src/index.ts"))).toBe("export {};");
    expect(fs.existsSync(path.join(project, ".git/HEAD"))).toBe(true);

    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.gaps).toEqual([]);
    expect(verify(null, Buffer.from(machineWipeReceiptMessage("laptop", "n0nce")), publicKey, Buffer.from(receipts[0]!.signature, "base64"))).toBe(true);
  });

  // Audit 1: a linked DAEX folder is never entered, wherever it leads.
  it.skipIf(process.platform === "win32").each([
    ["`.daex -> ..` in a folder of repositories", (parent: string) => {
      write(path.join(parent, "agents/README.md"), "a sibling repository");
      write(path.join(parent, "cache/main.go"), "another sibling repository");
      return { target: "..", kept: [path.join(parent, "agents/README.md"), path.join(parent, "cache/main.go")] };
    }],
    ["`.daex -> ../other-repo`", (parent: string) => {
      write(path.join(parent, "other-repo/secrets/prod.env"), "its own gitignored secret");
      write(path.join(parent, "other-repo/cache/build.bin"), "its own gitignored cache");
      return { target: "../other-repo", kept: [path.join(parent, "other-repo/secrets/prod.env"), path.join(parent, "other-repo/cache/build.bin")] };
    }],
    ["`.daex -> .` (the project itself)", (_parent: string, project: string) => {
      write(path.join(project, "secrets/dev.env"), "the project's own gitignored secret");
      write(path.join(project, "cache/x"), "the project's own cache");
      return { target: ".", kept: [path.join(project, "secrets/dev.env"), path.join(project, "cache/x")] };
    }],
  ] as Array<[string, (parent: string, project: string) => { target: string; kept: string[] }]>)("never enters a linked DAEX folder: %s", async (_label, layout) => {
    const { userHome, home, privateKey } = fixture();
    const parent = path.join(userHome, "code");
    const project = path.join(parent, "linked");
    write(path.join(project, "main.ts"), "keep");
    const { target, kept } = layout(parent, project);
    fs.symlinkSync(target, path.join(project, ".daex"), "dir");
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    for (const file of kept) expect(fs.existsSync(file), file).toBe(true);
    expect(fs.lstatSync(path.join(project, ".daex")).isSymbolicLink()).toBe(true);
    expect(receipts[0]!.gaps).toContain("linked_data_folder");
  });

  // Audit 2: nothing is deleted after the first sweep; what is left is reported.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("never deletes again on a later start, even what was held before", async () => {
    const { userHome, home, project, privateKey } = fixture();
    const held = path.join(home, "secrets");
    fs.chmodSync(held, 0o500);
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(deps, WIPE);
    expect(await finishMachineWipe(deps)).toBe("finished");
    expect(receipts[0]!.gaps).toContain("held_files");

    // The person signs back in later and saves an API key where the held file was.
    fs.chmodSync(held, 0o700);
    write(path.join(held, "new-api-keys.bin"), "theirs");
    write(path.join(project, ".ade/transcripts/chat/new.jsonl"), "theirs");
    await finishMachineWipe(deps);
    await finishMachineWipe(deps);
    expect(read(path.join(held, "new-api-keys.bin"))).toBe("theirs");
    expect(read(path.join(project, ".ade/transcripts/chat/new.jsonl"))).toBe("theirs");
    expect(receipts).toHaveLength(1);
  });

  it("clears the keychain once; a failure is reported, never retried on a later start", async () => {
    const { userHome, home, project, privateKey } = fixture();
    const { deps, commands, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey, securityStatus: 1 });
    await runMachineWipe(deps, WIPE);
    const afterWipe = commands.length;
    expect(afterWipe).toBeGreaterThan(0);
    await finishMachineWipe(deps);
    await finishMachineWipe(deps);
    expect(commands).toHaveLength(afterWipe);
    expect(receipts[0]!.gaps).toContain("keychain");
  });

  // Audit 3 is the remote-work assertion in the first test.

  // Audit 4: a DAEX folder that is its own repository, and an entry holding one.
  it("keeps a DAEX folder's own repository and anything holding a .git", async () => {
    const { userHome, home, privateKey } = fixture();
    const project = path.join(userHome, "submodule-project");
    write(path.join(project, ".ade/cache/committed-in-ade.txt"), "tracked by .ade's own repository");
    write(path.join(project, ".ade/transcripts/chat/1.jsonl"));
    write(path.join(project, ".ade/agents/vendored/.git/HEAD"), "ref: refs/heads/main");
    write(path.join(project, ".ade/agents/vendored/lib.ts"), "keep");
    commit(path.join(project, ".ade"), ["cache/committed-in-ade.txt"]);
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    expect(fs.existsSync(path.join(project, ".ade/.git/HEAD"))).toBe(true);
    expect(read(path.join(project, ".ade/cache/committed-in-ade.txt"))).toBe("tracked by .ade's own repository");
    expect(read(path.join(project, ".ade/agents/vendored/lib.ts"))).toBe("keep");
    expect(fs.existsSync(path.join(project, ".ade/transcripts"))).toBe(false);
    expect(receipts[0]!.gaps).toContain("nested_git");
  });

  // Audit 5: keychain items other DAEX installs share; DAEX's own Claude items.
  it("leaves shared keychain items when another DAEX home exists, and always removes this home's Claude account items", async () => {
    const { userHome, home, project, privateKey } = fixture();
    write(path.join(home, "provider-homes/claude-work/.claude.json"), "{}");
    const { deps, commands, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey, otherDaexHomes: [path.join(userHome, ".daex-alpha")] });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    const services = commands.map((command) => command.at(-1));
    for (const shared of DAEX_SHARED_KEYCHAIN_SERVICES) expect(services).not.toContain(shared);
    expect(services).toContain(claudeKeychainServiceName(path.join(home, "provider-homes/claude-work")));
    expect(services).toContain(claudeKeychainServiceName(path.join(userHome, ".ade/provider-homes/claude-work")));
    expect(receipts[0]!.gaps).toContain("keychain_shared");
  });

  it("removes shared keychain items when this is the only DAEX home", async () => {
    const { userHome, home, project, privateKey } = fixture();
    const { deps, commands } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(deps, WIPE);
    expect(commands.map((command) => command.at(-1))).toEqual([...DAEX_SHARED_KEYCHAIN_SERVICES]);
  });

  // Audit 6: macOS compares names without case.
  it("on macOS keeps a committed file whose folder's case differs on disk", async () => {
    const { userHome, home, privateKey } = fixture();
    const project = path.join(userHome, "mixed-case");
    write(path.join(project, ".ade/cto/identity.yaml"), "committed");
    commit(project, [".ade/cto/identity.yaml"]);
    fs.renameSync(path.join(project, ".ade/cto"), path.join(project, ".ade/CTO-tmp"));
    fs.renameSync(path.join(project, ".ade/CTO-tmp"), path.join(project, ".ade/CTO"));
    write(path.join(project, ".ade/CTO/MEMORY.md"), "local memory");
    const { deps } = wipeDeps({ home, userHome, projects: [project], privateKey, platform: "darwin" });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    expect(read(path.join(project, ".ade/CTO/identity.yaml"))).toBe("committed");
    expect(fs.existsSync(path.join(project, ".ade/CTO/MEMORY.md"))).toBe(false);
  });

  // Audit 7: a home or project at the user's home is never swept.
  it("refuses a DAEX home that is the user's home, and a project at the user's home", async () => {
    const { userHome, privateKey } = fixture();
    write(path.join(userHome, "secrets/keep.txt"), "the person's");
    write(path.join(userHome, "projects.json"), "{}");
    write(path.join(userHome, "Documents/thesis.md"), "the person's");
    write(path.join(userHome, ".ade/cache/x"), "a DAEX folder at the home");
    const { deps, receipts, commands } = wipeDeps({ home: userHome, userHome, projects: [userHome], privateKey });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    // Audit E: a home the wipe does not trust never clears the shared keychain items.
    expect(commands).toEqual([]);
    expect(read(path.join(userHome, "secrets/keep.txt"))).toBe("the person's");
    expect(read(path.join(userHome, "Documents/thesis.md"))).toBe("the person's");
    expect(fs.existsSync(path.join(userHome, ".ade/cache/x"))).toBe(true);
    expect(receipts[0]!.gaps).toEqual(expect.arrayContaining(["home_not_recognised", "unsafe_project_root"]));
  });

  it("on a home the desktop app uses, waits for the app's one attempt and reports its failure", async () => {
    const { userHome, home, project, privateKey } = fixture();
    write(path.join(home, "runtime/desktop-app.json"), "{}");
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(deps, WIPE);
    expect(await finishMachineWipe(deps)).toBe("pending");
    expect(receipts).toEqual([]);

    const markerPath = path.join(home, "machine-wiped.json");
    // The desktop app records its attempt in its own file.
    write(path.join(home, "machine-wiped-desktop.json"), JSON.stringify({ version: 1, nonce: "n0nce", cleared: false }));
    expect(await finishMachineWipe(deps)).toBe("finished");
    expect(receipts[0]!.gaps).toContain("desktop_window_data");

    // A later wipe of this computer starts its own desktop attempt.
    write(path.join(home, "secrets/again"));
    write(path.join(home, "runtime/desktop-app.json"), "{}");
    const { deps: next } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(next, { ...WIPE, nonce: "n0nce-2" });
    expect(JSON.parse(read(markerPath))).toMatchObject({ nonce: "n0nce-2", desktopRequired: true });
    expect(await finishMachineWipe(next)).toBe("pending");
  });

  it("blocks DAEX while the project list cannot be read, then sweeps once it can", async () => {
    const { userHome, home, project, privateKey } = fixture();
    let readable = false;
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey });
    const flaky = {
      ...deps,
      projectRoots: () => {
        if (!readable) throw new Error("projects.json: unsupported version");
        return [project];
      },
    };
    await runMachineWipe(flaky, WIPE);
    expect(fs.existsSync(path.join(home, "projects.json"))).toBe(true);
    expect(await finishMachineWipe(flaky)).toBe("blocked");
    expect(fs.existsSync(path.join(project, ".ade/ade.db"))).toBe(true);

    readable = true;
    expect(await finishMachineWipe(flaky)).toBe("finished");
    expect(fs.existsSync(path.join(project, ".ade/ade.db"))).toBe(false);
    expect(fs.existsSync(path.join(home, "projects.json"))).toBe(false);
    expect(receipts).toHaveLength(1);
  });

  // Re-audit F: when git cannot answer, only what no project commits goes.
  it("when git cannot answer, keeps every DAEX folder but secrets and cache, and reports it", async () => {
    const { userHome, home, privateKey } = fixture();
    const project = path.join(userHome, "broken-git");
    for (const file of ["cto/MEMORY.md", "transcripts/chat/1.jsonl", "agents/a.json", "cache/x", "secrets/k.bin", "ade.db", "ade.db-wal", "local.yaml", "local.secret.yaml"]) {
      write(path.join(project, ".ade", file));
    }
    // A repository git cannot read (a gitdir pointer to nowhere) stands in for dubious ownership.
    write(path.join(project, ".git"), `gitdir: ${path.join(userHome, "missing-gitdir")}\n`);
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    expect(left(path.join(project, ".ade"))).toEqual(["agents", "cto", "transcripts"]);
    expect(receipts[0]!.gaps).toContain("unverified_project_files");
  });

  // Re-audit A: the same wipe delivered again never sweeps again.
  it("a redelivered wipe deletes nothing and only sends the receipt", async () => {
    const { userHome, home, project, privateKey } = fixture();
    let accepted = false;
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey, receiptAccepted: () => accepted });
    await runMachineWipe(deps, WIPE);
    expect(await finishMachineWipe(deps)).toBe("pending");
    // The person signs back in and works; the account delivers the same wipe again.
    write(path.join(home, "secrets/new-api-keys.bin"), "theirs");
    write(path.join(project, ".ade/transcripts/chat/new.jsonl"), "theirs");
    accepted = true;
    await runMachineWipe(deps, WIPE);
    expect(read(path.join(home, "secrets/new-api-keys.bin"))).toBe("theirs");
    expect(read(path.join(project, ".ade/transcripts/chat/new.jsonl"))).toBe("theirs");
    expect(receipts.map((receipt) => receipt.nonce)).toEqual(["n0nce", "n0nce"]);
    expect(await finishMachineWipe(deps)).toBe("finished");
  });

  // Re-audit B: an unexpected failure while resuming never lets DAEX start.
  it("an unexpected failure while resuming answers blocked, never throws", async () => {
    const { userHome, home, project, privateKey } = fixture();
    const { deps } = wipeDeps({ home, userHome, projects: [project], privateKey });
    await runMachineWipe(deps, WIPE);
    // The wiping brain stopped before the keychain step, and the keychain command crashes.
    const markerPath = path.join(home, "machine-wiped.json");
    fs.writeFileSync(markerPath, JSON.stringify({ ...JSON.parse(read(markerPath)), keychainDone: false }));
    const crashing = { ...deps, run: () => { throw new Error("security crashed"); } };
    await expect(finishMachineWipe(crashing)).resolves.toBe("blocked");
  });

  // Re-audit C: the other spelling of this home can be a live home of its own.
  it("never removes the other spelling's Claude items when that spelling is another DAEX home", async () => {
    const { userHome, home, project, privateKey } = fixture();
    write(path.join(home, "provider-homes/claude-work/.claude.json"), "{}");
    const legacyHome = path.join(userHome, ".ade");
    write(path.join(legacyHome, "projects.json"), "{}");
    const { deps, commands } = wipeDeps({ home, userHome, projects: [project], privateKey, otherDaexHomes: [legacyHome] });
    await runMachineWipe(deps, WIPE);
    const services = commands.map((command) => command.at(-1));
    expect(services).toContain(claudeKeychainServiceName(path.join(home, "provider-homes/claude-work")));
    expect(services).not.toContain(claudeKeychainServiceName(path.join(legacyHome, "provider-homes/claude-work")));
  });

  // Re-audit D: a home inside a repository, also when reached through a link.
  it.skipIf(process.platform === "win32").each([
    ["ADE_HOME=<repo>/.daex", (repoHome: string) => repoHome],
    ["a ~/.daex link to <repo>/.daex", (repoHome: string, userHome: string) => {
      const link = path.join(userHome, ".daex-linked");
      fs.symlinkSync(repoHome, link, "dir");
      return link;
    }],
    ["a ~/.daex link to <repo>/nested/deeper/.daex", (repoHome: string, userHome: string) => {
      const deep = path.join(path.dirname(repoHome), "nested", "deeper", ".daex");
      fs.mkdirSync(path.dirname(deep), { recursive: true });
      fs.renameSync(repoHome, deep);
      fs.symlinkSync(deep, path.join(userHome, ".daex-deep"), "dir");
      fs.symlinkSync(deep, repoHome, "dir");
      return path.join(userHome, ".daex-deep");
    }],
  ] as Array<[string, (repoHome: string, userHome: string) => string]>)("refuses a home inside a repository: %s", async (_label, homeFor) => {
    const { userHome, privateKey } = fixture();
    const repo = path.join(userHome, "work", "app");
    for (const file of ["secrets/k.bin", "projects.json", "ade.db", "transcripts/chat/1.jsonl"]) write(path.join(repo, ".daex", file));
    commit(repo, [".daex/projects.json"]);
    const home = homeFor(path.join(repo, ".daex"), userHome);
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [], privateKey });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    expect(left(path.join(repo, ".daex")).sort()).toEqual(["ade.db", "machine-wiped.json", "projects.json", "secrets", "transcripts"]);
    expect(receipts[0]!.gaps).toContain("home_not_recognised");
  });

  it("refuses a project's data folder used as a home (ade.db without projects.json)", async () => {
    const { userHome, privateKey } = fixture();
    const home = path.join(userHome, "elsewhere", ".daex");
    for (const file of ["secrets/k.bin", "ade.db", "transcripts/chat/1.jsonl"]) write(path.join(home, file));
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [], privateKey });
    await runMachineWipe(deps, WIPE);
    await finishMachineWipe(deps);
    expect(fs.existsSync(path.join(home, "transcripts/chat/1.jsonl"))).toBe(true);
    expect(receipts[0]!.gaps).toContain("home_not_recognised");
  });

  it("sends the receipt once the desktop app records its attempt, without a restart", async () => {
    const { userHome, home, project, privateKey } = fixture();
    write(path.join(home, "runtime/desktop-app.json"), "{}");
    let received!: () => void;
    const sent = new Promise<void>((resolve) => { received = resolve; });
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project], privateKey });
    const watched = { ...deps, sendReceipt: async (...args: Parameters<typeof deps.sendReceipt>) => { const ok = await deps.sendReceipt(...args); received(); return ok; } };
    await runMachineWipe(watched, WIPE);
    expect(await finishMachineWipe(watched)).toBe("pending");
    const stop = watchMachineWipeReceipt(home, () => finishMachineWipe(watched), quiet);
    try {
      // The desktop app records its one attempt the way it does: a temp file, then a rename.
      const recordPath = path.join(home, "machine-wiped-desktop.json");
      fs.writeFileSync(`${recordPath}.tmp`, JSON.stringify({ version: 1, nonce: "n0nce", cleared: true }));
      fs.renameSync(`${recordPath}.tmp`, recordPath);
      // A ceiling, not a sleep: the receipt resolves the wait as soon as it is sent.
      await Promise.race([sent, new Promise((_, reject) => setTimeout(() => reject(new Error("no receipt")), 10_000))]);
    } finally {
      stop();
    }
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.gaps).toEqual([]);
  });

  it("reports a project folder it cannot reach (an unplugged drive) instead of a clean wipe", async () => {
    const { root, userHome, home, project, privateKey } = fixture();
    const unplugged = path.join(root, "Volumes", "External", "big-repo");
    const { deps, receipts } = wipeDeps({ home, userHome, projects: [project, unplugged], privateKey });
    await runMachineWipe(deps, WIPE);
    expect(await finishMachineWipe(deps)).toBe("finished");
    expect(receipts[0]!.gaps).toContain("unreachable_project");
  });

  // Re-audit E: custom homes are found; a home outside the user's home is unsure.
  it("finds custom DAEX homes in the user's home, and is unsure about a home outside it", () => {
    const { root, userHome, home } = fixture();
    write(path.join(userHome, ".daex-dev/projects.json"), "{}");
    write(path.join(userHome, ".ade-empty/readme"), "no state");
    expect(otherDaexHomesOnThisComputer(home, userHome, [])).toEqual([fs.realpathSync(path.join(userHome, ".daex-dev"))]);
    const outside = path.join(root, "srv", ".daex");
    write(path.join(outside, "projects.json"), "{}");
    expect(otherDaexHomesOnThisComputer(outside, userHome, []).length).toBeGreaterThan(1);
  });
});
