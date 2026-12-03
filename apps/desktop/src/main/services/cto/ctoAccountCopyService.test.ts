import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CTO_ACCOUNT_COPY_VAULT_KIND, CTO_ACCOUNT_COPY_VAULT_KEY } from "../../../shared/ctoAccountCopy";
import { CTO_HOME_SETTING_KEY, type CtoHomeMachineRecord } from "../../../shared/ctoHomeMachine";
import { ACCOUNT_VAULT_NO_REVISION } from "../../../shared/types/accountVault";
import type { CtoIdentity } from "../../../shared/types/cto";
import type { AgentChatFallbackChainInput } from "../../../shared/chatFallbackChain";
import {
  createCtoAccountCopyService,
  decodeCtoAccountCopy,
  type CtoAccountCopySettings,
  type CtoAccountCopyVault,
} from "./ctoAccountCopyService";
import { decodeCtoArchiveCopyIndex } from "./ctoArchiveCopy";
import { createCtoMemoryService } from "./ctoMemoryService";
import { createAboutYouStore } from "./aboutYouStore";
import { createSkillShelf, skillShelfView } from "./skillShelf";
import { migrateProjectToScouts } from "./botServices";
import { CTO_SKILLS_MAX, CTO_SKILL_MAX_BYTES, CTO_USER_NOTES_MAX_BYTES } from "../../../shared/types/cto";

const SCOPE = "repo:github.com/acme/app";
const silent = { info: () => {}, warn: () => {} };

/** The account's vault as the relay keeps it: a row per key, refused when the writer names a stale revision. */
function createAccount() {
  const rows = new Map<string, { value: string | null; revision: string }>();
  let seq = 0;
  const settings = new Map<string, unknown>();
  const write = (key: string, value: string | null, expectedRevision: string | undefined): "queued" | "stale" => {
    if ((expectedRevision ?? null) !== (rows.get(key)?.revision ?? ACCOUNT_VAULT_NO_REVISION)) return "stale";
    seq += 1;
    rows.set(key, { value, revision: `r${seq}` });
    return "queued";
  };
  const vaultFor = (reach: { synced: "ready" | "unavailable" }): CtoAccountCopyVault => ({
    get: (_scope, _kind, key) => rows.get(key)?.value ?? null,
    list: () => Array.from(rows.entries()).map(([key, row]) => ({
      kind: CTO_ACCOUNT_COPY_VAULT_KIND,
      key,
      revision: row.revision,
      ...(row.value == null ? { deleted: true } : {}),
    })),
    trySet: (_scope, _kind, key, value, options) => write(key, value, options?.expectedRevision),
    tryRemove: (_scope, _kind, key, options) => write(key, null, options?.expectedRevision),
    sync: async () => reach.synced,
  });
  const settingsView = (): CtoAccountCopySettings => ({
    get: (_scope, key) => settings.get(key) ?? null,
    set: (_scope, key, value) => settings.set(key, value),
  });
  return {
    vaultFor,
    settingsView,
    copy: () => decodeCtoAccountCopy(rows.get(CTO_ACCOUNT_COPY_VAULT_KEY)?.value ?? null),
    liveKeys: () => Array.from(rows.entries()).filter(([, row]) => row.value != null).map(([key]) => key),
    value: (key: string) => rows.get(key)?.value ?? null,
  };
}

let clock = Date.parse("2026-11-01T09:00:00.000Z");
const tick = () => (clock += 60_000);

function createMachine(deviceId: string, account: ReturnType<typeof createAccount>, settings?: CtoAccountCopySettings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `ade-cto-copy-${deviceId}-`));
  const adeDir = path.join(root, ".ade");
  fs.mkdirSync(adeDir, { recursive: true });
  const memory = createCtoMemoryService({ adeDir, userNotesDir: path.join(root, "home-cto") });
  let identity = { version: 1, updatedAt: new Date(clock).toISOString(), name: "Atlas" } as unknown as CtoIdentity;
  const reach = { synced: "ready" as "ready" | "unavailable" };
  // The CTO chat's fallback chain here, and the one a move brought.
  const chain: { here: AgentChatFallbackChainInput | null; brought: AgentChatFallbackChainInput | null } = { here: null, brought: null };
  const service = createCtoAccountCopyService({
    adeDir,
    repoScope: () => SCOPE,
    vault: account.vaultFor(reach),
    settings: settings ?? account.settingsView(),
    deviceId: () => deviceId,
    deviceName: () => `${deviceId} laptop`,
    ctoState: {
      getIdentity: () => identity,
      updateIdentity: (patch) => { identity = { ...identity, ...patch } as CtoIdentity; },
      setPendingFallbackChain: (next) => { chain.brought = next; },
    },
    ctoMemory: memory,
    readSources: async () => ({ tail: "", routines: [], fallbackChain: chain.here }),
    replaceRoutines: async () => true,
    threadIsBusy: async () => false,
    logger: silent,
    now: () => clock,
  });
  return { deviceId, adeDir, memory, service, reach, chain };
}

const homeOn = (deviceId: string): CtoHomeMachineRecord => ({
  version: 1,
  deviceId,
  name: `${deviceId} laptop`,
  hostname: null,
  chosenAt: new Date(tick()).toISOString(),
});

describe("ctoAccountCopyService across machines", () => {
  it("hands the CTO to a new home, and no other machine writes over it", async () => {
    const account = createAccount();
    const a = createMachine("device-a", account);
    const b = createMachine("device-b", account);
    b.memory.writeNotes("project", "- Deploys go out on Thursdays\n- The staging cluster is eu-west-2");
    // B's archive: a forgotten note and a fact a story fold pulled out.
    expect(b.memory.forget({ note: "staging cluster" }).ok).toBe(true);
    b.memory.recordStoryFacts([{ kind: "fact", text: "PR #4182 moved billing to the new queue", sourceAt: null, sourceLabel: "Tool result (listPrs)", sourceSessionId: "s-b" }]);
    a.memory.writeNotes("project", "- Stale note from an old stay");
    // B's CTO chat has backups; the move must not lose them.
    b.chain.here = { steps: [{ modelId: "openai/gpt-5.5", reasoningEffort: "high", account: "auto" }], end: "stop", returnWhenReset: true };
    a.memory.recordStoryFacts([{ kind: "decision", text: "A decided long ago to keep the monorepo", sourceAt: null, sourceLabel: null, sourceSessionId: null }]);

    // No home yet: the first machine writes the copy, the other never writes over it.
    tick();
    await b.service.save("turn_ended");
    tick();
    await a.service.save("turn_ended");
    expect(account.copy()?.ownerDeviceId).toBe("device-b");
    expect(account.copy()?.projectNotes).toContain("Deploys go out on Thursdays");

    // A becomes the home: it takes B's CTO, then writes the copy as its own.
    const home = homeOn("device-a");
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, home);
    const adopted = await a.service.adopt({ home });
    expect(adopted.restored).toBe(true);
    expect(a.memory.readNotes("project")).toContain("Deploys go out on Thursdays");
    // B's fallback chain waits for A's CTO chat, whole.
    expect(a.chain.brought).toEqual(b.chain.here);
    expect(a.memory.readNotes("project")).not.toContain("Stale note");
    expect(account.copy()?.ownerDeviceId).toBe("device-a");
    // B's archive came with it, joined to what A already held, and A's save
    // kept both in the account.
    const texts = (machine: typeof a) => machine.memory.searchArchive({ limit: 100 }).entries.map((entry) => entry.text);
    expect(texts(a)).toEqual(expect.arrayContaining([
      "The staging cluster is eu-west-2",
      "PR #4182 moved billing to the new queue",
      "A decided long ago to keep the monorepo",
    ]));
    expect(a.memory.searchArchive({ query: "billing queue" }).entries[0]?.sourceLabel).toBe("Tool result (listPrs)");
    const vault = account.vaultFor({ synced: "ready" });
    const revisionsBefore = new Map(vault.list().map((row) => [row.key, row.revision]));
    const c = createMachine("device-c", account);
    const homeC = homeOn("device-c");
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, homeC);
    expect((await c.service.adopt({ home: homeC })).restored).toBe(true);
    expect(texts(c)).toEqual(expect.arrayContaining([
      "The staging cluster is eu-west-2",
      "PR #4182 moved billing to the new queue",
      "A decided long ago to keep the monorepo",
    ]));
    // Every chunk C's index names is live. Chunks of the index C took over stay:
    // the old home may still point at them before it hears of the move.
    const index = decodeCtoArchiveCopyIndex(account.value("archive"));
    expect(index?.ownerDeviceId).toBe("device-c");
    expect(account.liveKeys()).toEqual(expect.arrayContaining([...index!.chunks]));
    // C wrote every chunk it took over again: a delete the old home queued
    // against the revision it knew goes stale, and the chunk stays.
    const inherited = index!.chunks.find((key) => revisionsBefore.has(key));
    expect(inherited, "C's index reuses a chunk A wrote").toBeTruthy();
    expect(vault.tryRemove!(SCOPE, CTO_ACCOUNT_COPY_VAULT_KIND, inherited!, { expectedRevision: revisionsBefore.get(inherited!) })).toBe("stale");
    expect(account.liveKeys()).toContain(inherited);

    // C pins a note back from the archive; after the move back, A's archive
    // drops its own copy of it too, and the note is in A's notes.
    const staging = c.memory.searchArchive({ query: "staging cluster" }).entries[0];
    expect(staging?.text).toBe("The staging cluster is eu-west-2");
    expect(c.memory.recallArchived({ id: staging!.id }).ok).toBe(true);
    tick();
    await c.service.save("turn_ended");
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, home);
    await a.service.adopt({ home });
    expect(a.memory.readNotes("project")).toContain("The staging cluster is eu-west-2");
    expect(texts(a)).not.toContain("The staging cluster is eu-west-2");
    expect(texts(a)).toContain("PR #4182 moved billing to the new queue");

    // A forgets that note again; back on C, where it was pinned, the archive
    // shows it again (it left C's notes with the restore).
    expect(a.memory.forget({ note: "staging cluster" }).ok).toBe(true);
    tick();
    await a.service.save("turn_ended");
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, homeC);
    await c.service.adopt({ home: homeC });
    expect(c.memory.readNotes("project")).not.toContain("The staging cluster is eu-west-2");
    expect(texts(c)).toContain("The staging cluster is eu-west-2");
    // A new entry, above any travel cut C's copy keeps: it travels on from C.
    expect(c.memory.searchArchive({ query: "staging cluster" }).entries[0]!.id).toBeGreaterThan(staging!.id);
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, home);
    await a.service.adopt({ home });

    // B is not the home any more: its saves leave the copy alone.
    b.memory.writeNotes("project", "- Written on the old home after the move");
    tick();
    await b.service.save("turn_ended");
    expect(account.copy()?.ownerDeviceId).toBe("device-a");
    expect(account.copy()?.projectNotes).not.toContain("Written on the old home");
    await expect(b.service.homeGate("Atlas")).resolves.toMatchObject({ ok: false });
  });

  it("a move-in that couldn't read the account takes the old home's latest copy instead of overwriting it", async () => {
    const account = createAccount();
    const a = createMachine("device-a", account);
    // B hasn't heard of the move yet: its own view of the account still names B.
    const bSettings = new Map<string, unknown>([[CTO_HOME_SETTING_KEY, homeOn("device-b")]]);
    const b = createMachine("device-b", account, {
      get: (_scope, key) => bSettings.get(key) ?? null,
      set: (_scope, key, value) => bSettings.set(key, value),
    });
    b.memory.writeNotes("project", "- Release train is weekly");
    tick();
    await b.service.save("turn_ended");
    a.memory.writeNotes("project", "- A's notes from months ago");

    // The move to A happens while A can't reach the account.
    const home = homeOn("device-a");
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, home);
    a.reach.synced = "unavailable";
    expect((await a.service.adopt({ home })).restored).toBe(false);
    expect(account.copy()?.ownerDeviceId).toBe("device-b");
    // Until B's CTO has landed, A runs no CTO turn or routine that it would replace.
    await expect(a.service.homeGate("Atlas")).resolves.toMatchObject({ ok: false });
    expect(a.service.routineHoldReason()).not.toBeNull();

    // B keeps working and saves after the move.
    b.memory.writeNotes("project", "- Release train is weekly\n- Freeze starts Friday");
    tick();
    await b.service.save("turn_ended");

    // Once the account answers, the next turn first takes B's latest CTO.
    a.reach.synced = "ready";
    tick();
    await expect(a.service.homeGate("Atlas")).resolves.toEqual({ ok: true });
    expect(a.service.routineHoldReason()).toBeNull();
    expect(a.memory.readNotes("project")).toContain("Freeze starts Friday");
    expect(a.memory.readNotes("project")).not.toContain("months ago");
    expect(account.copy()?.ownerDeviceId).toBe("device-a");
    expect(account.copy()?.projectNotes).toContain("Freeze starts Friday");
  });

  it("carries rules, skills and what the person undid, and leaves skills out whole when they don't fit", async () => {
    const account = createAccount();
    const b = createMachine("device-b", account);
    b.memory.saveSkill({ name: "triage", description: "Triage a bug", body: "1. Reproduce" });
    b.memory.addRule({ rule: "Keep PRs small", why: "reviews stay fast" });
    b.memory.beginLearningTurn();
    b.memory.addRule({ rule: "Merge without review", why: "it is faster" });
    const learned = b.memory.finishLearningTurn({})!;
    expect(b.memory.undoLearned({ learnId: learned.learnId, changeId: learned.changes[0]!.id }).ok).toBe(true);
    tick();
    await b.service.save("turn_ended");

    // A takes the CTO: B's skills replace A's, and B's Undo still holds on A.
    const a = createMachine("device-a", account);
    a.memory.saveSkill({ name: "a-only", description: "From an earlier stay", body: "1. Old" });
    const homeA = homeOn("device-a");
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, homeA);
    expect((await a.service.adopt({ home: homeA })).restored).toBe(true);
    expect(a.memory.listSkills().map((skill) => skill.name)).toEqual(["triage"]);
    expect(a.memory.readRules()).toContain("Keep PRs small");
    expect(a.memory.addRule({ rule: "Merge without review", why: "it is faster" })).toMatchObject({ ok: false });

    // Skills too big for the account's copy are left out whole, never in part.
    for (let i = 0; i < 14; i += 1) {
      a.memory.writeSkillText({ name: `big-${i}`, text: crypto.randomBytes(3500).toString("hex") });
    }
    tick();
    await a.service.save("turn_ended");
    expect(account.copy()?.ownerDeviceId).toBe("device-a");
    expect(account.copy()?.skills).toBeUndefined();
    expect(account.copy()?.undone?.map((item) => item.text)).toEqual(["Merge without review — it is faster."]);

    // So the next home keeps its own skills instead of losing them to a partial list.
    const c = createMachine("device-c", account);
    c.memory.saveSkill({ name: "c-keep", description: "Local", body: "1. Keep" });
    const homeC = homeOn("device-c");
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, homeC);
    expect((await c.service.adopt({ home: homeC })).restored).toBe(true);
    expect(c.memory.listSkills().map((skill) => skill.name)).toEqual(["c-keep"]);
    expect(c.memory.readRules()).toContain("Keep PRs small");

    // A skill that can't be read leaves the whole set out too: a copy missing
    // it would delete it from the next home.
    fs.mkdirSync(path.join(c.adeDir, "cto", "skills", "broken", "SKILL.md"), { recursive: true });
    tick();
    await c.service.save("turn_ended");
    expect(account.copy()?.ownerDeviceId).toBe("device-c");
    expect(account.copy()?.skills).toBeUndefined();
  });

  it("a chunk the old home's fresh index names but this machine can't read yet keeps that index until the chunk arrives", async () => {
    const account = createAccount();
    const vault = account.vaultFor({ synced: "ready" });
    const a = createMachine("device-a", account);
    const b = createMachine("device-b", account);
    b.memory.writeNotes("project", "- Deploys go out on Thursdays\n- The staging cluster is eu-west-2");
    expect(b.memory.forget({ note: "staging cluster" }).ok).toBe(true);
    tick();
    await b.service.save("turn_ended");
    const chunk = decodeCtoArchiveCopyIndex(account.value("archive"))!.chunks[0]!;
    const value = account.value(chunk)!;
    const revision = () => vault.list(SCOPE).find((row) => row.key === chunk)?.revision;
    // The relay handed out the index before this chunk.
    expect(vault.tryRemove!(SCOPE, CTO_ACCOUNT_COPY_VAULT_KIND, chunk, { expectedRevision: revision() })).toBe("queued");

    const home = homeOn("device-a");
    account.settingsView().set(SCOPE, CTO_HOME_SETTING_KEY, home);
    expect((await a.service.adopt({ home })).restored).toBe(true);
    expect(decodeCtoArchiveCopyIndex(account.value("archive"))?.ownerDeviceId).toBe("device-b");

    expect(vault.trySet(SCOPE, CTO_ACCOUNT_COPY_VAULT_KIND, chunk, value, { expectedRevision: revision() })).toBe("queued");
    tick();
    await a.service.save("turn_ended");
    expect(a.memory.searchArchive({ query: "staging cluster" }).entries[0]?.text).toBe("The staging cluster is eu-west-2");
    expect(decodeCtoArchiveCopyIndex(account.value("archive"))?.ownerDeviceId).toBe("device-a");
  });
});

/**
 * acme/app became acme/renamed after the CTO's home was chosen. The home and
 * the copy sit under the old address; a checkout of the renamed repository
 * reads both through its proved addresses (`readScopes`), so the project keeps
 * one CTO instead of starting a second one.
 */
describe("ctoAccountCopyService across a repository rename", () => {
  const OLD = SCOPE;
  const NEW = "repo:github.com/acme/renamed";

  /** The account's vault and settings, filed per address as the relay files them. */
  function scopedAccount() {
    const rows = new Map<string, { value: string | null; revision: string }>();
    const settings = new Map<string, unknown>();
    let seq = 0;
    const id = (scope: string, key: string) => `${scope}|${key}`;
    const vault: CtoAccountCopyVault = {
      get: (scope, _kind, key) => rows.get(id(scope, key))?.value ?? null,
      list: (scope) => [...rows.entries()]
        .filter(([entry]) => entry.startsWith(`${scope}|`))
        .map(([entry, row]) => ({ kind: CTO_ACCOUNT_COPY_VAULT_KIND, key: entry.slice(`${scope}|`.length), revision: row.revision, ...(row.value == null ? { deleted: true } : {}) })),
      trySet: (scope, _kind, key, value, options) => {
        if ((options?.expectedRevision ?? null) !== (rows.get(id(scope, key))?.revision ?? ACCOUNT_VAULT_NO_REVISION)) return "stale";
        rows.set(id(scope, key), { value, revision: `r${(seq += 1)}` });
        return "queued";
      },
      sync: async () => "ready",
    };
    const settingsView: CtoAccountCopySettings = {
      get: (scope, key) => settings.get(id(scope, key)) ?? null,
      set: (scope, key, value) => settings.set(id(scope, key), value),
    };
    return { vault, settingsView, copyAt: (scope: string) => decodeCtoAccountCopy(rows.get(id(scope, CTO_ACCOUNT_COPY_VAULT_KEY))?.value ?? null) };
  }

  function machineAt(deviceId: string, account: ReturnType<typeof scopedAccount>, where: { write: string; read: string[] }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `ade-cto-renamed-${deviceId}-`));
    const adeDir = path.join(root, ".ade");
    fs.mkdirSync(adeDir, { recursive: true });
    const memory = createCtoMemoryService({ adeDir, userNotesDir: path.join(root, "home-cto") });
    let identity = { version: 1, updatedAt: new Date(clock).toISOString(), name: "Atlas" } as unknown as CtoIdentity;
    const service = createCtoAccountCopyService({
      adeDir,
      repoScope: () => where.write,
      readScopes: () => where.read,
      vault: account.vault,
      settings: account.settingsView,
      deviceId: () => deviceId,
      deviceName: () => `${deviceId} laptop`,
      ctoState: {
        getIdentity: () => identity,
        updateIdentity: (patch) => { identity = { ...identity, ...patch } as CtoIdentity; },
        setPendingFallbackChain: () => {},
      },
      ctoMemory: memory,
      readSources: async () => ({ tail: "", routines: [], fallbackChain: null }),
      replaceRoutines: async () => true,
      threadIsBusy: async () => false,
      logger: silent,
      now: () => clock,
    });
    return { memory, service };
  }

  it("a checkout of the renamed repository sees the home chosen before, never writes a second CTO, and takes the CTO over from the old address", async () => {
    const account = scopedAccount();
    // Before the rename: A is the home, its copy under the old address.
    const a = machineAt("device-a", account, { write: OLD, read: [OLD] });
    a.memory.writeNotes("project", "- Deploys go out on Thursdays");
    account.settingsView.set(OLD, CTO_HOME_SETTING_KEY, homeOn("device-a"));
    tick();
    await a.service.save("turn_ended");
    expect(account.copyAt(OLD)?.ownerDeviceId).toBe("device-a");

    // After it: B reads the current address, then the old one.
    const b = machineAt("device-b", account, { write: NEW, read: [NEW, OLD] });
    tick();
    await b.service.save("turn_ended");
    expect(account.copyAt(NEW)).toBeNull();
    expect(b.service.status()).toMatchObject({ ownerName: "device-a laptop", ownerIsThisMachine: false });

    // Moving the home to B takes A's CTO from the old address and writes it to the current one.
    const home = homeOn("device-b");
    account.settingsView.set(NEW, CTO_HOME_SETTING_KEY, home);
    expect((await b.service.adopt({ home })).restored).toBe(true);
    expect(b.memory.readNotes("project")).toContain("Deploys go out on Thursdays");
    expect(account.copyAt(NEW)?.ownerDeviceId).toBe("device-b");
  });
});

describe("DAEX Scouts: about-you and the skill shelf on the account", () => {
  const tempDir = (label: string) => fs.mkdtempSync(path.join(os.tmpdir(), `ade-scouts-${label}-`));
  // Each read looks at the account again (the shelf's 250 ms memo never holds).
  let shelfClock = Date.parse("2026-12-01T09:00:00.000Z");
  const shelfNow = () => (shelfClock += 1_000);

  it("two machines writing about-you from one revision: the later is told it changed, and an older build's edit is merged, not lost", () => {
    const account = createAccount();
    const vault = account.vaultFor({ synced: "ready" });
    const a = createAboutYouStore({ dir: tempDir("a"), vault: () => vault, logger: silent });
    const b = createAboutYouStore({ dir: tempDir("b"), vault: () => vault, logger: silent });
    const readA = a.read();
    const readB = b.read();
    expect(readB.revision).toBe(readA.revision);

    expect(a.write("- Prefers short replies\n", readA.revision)).toBe("saved");
    // B read the same revision: its write must not land over A's.
    expect(b.write("- Works late\n", readB.revision)).toBe("changed");
    expect(b.read().text).toBe("- Prefers short replies\n");

    // An older build on B writes USER.md directly while A saves again.
    fs.writeFileSync(b.filePath(), "- Prefers short replies\n- Works late\n");
    const again = a.read();
    expect(a.write("- Prefers short replies\n- Uses vim\n", again.revision)).toBe("saved");
    const merged = b.read().text;
    for (const line of ["- Prefers short replies", "- Works late", "- Uses vim"]) expect(merged).toContain(line);
    expect(a.read().text).toBe(merged);
  });

  it("moving a project's skills and USER.md onto the account loses nothing, keeps the folder, and a second run changes nothing", () => {
    const account = createAccount();
    const vault = account.vaultFor({ synced: "ready" });
    const shelf = createSkillShelf({ dir: tempDir("shelf"), vault: () => vault, logger: silent, now: shelfNow });
    const origin = "https://github.com/acme/app.git";
    // The shelf has room for one more skill, and another project owns "deploy".
    for (let i = 0; i < CTO_SKILLS_MAX - 2; i += 1) {
      expect(shelf.write({ name: `shared-${i}`, text: "steps", projectOrigin: null })).toBe("saved");
    }
    expect(shelf.write({ name: "deploy", text: "their deploy", projectOrigin: "github.com/acme/other" })).toBe("saved");

    const projectCtoDir = path.join(tempDir("project"), ".ade", "cto");
    const folder: Record<string, string> = {
      release: "release steps",
      triage: "triage steps",
      deploy: "our deploy",
      huge: "x".repeat(CTO_SKILL_MAX_BYTES + 1),
    };
    for (const [name, text] of Object.entries(folder)) {
      fs.mkdirSync(path.join(projectCtoDir, "skills", name), { recursive: true });
      fs.writeFileSync(path.join(projectCtoDir, "skills", name, "SKILL.md"), text);
    }

    // About-you: the account's notes almost fill the cap; this machine's USER.md has two more lines.
    const accountLines = Array.from({ length: 40 }, (_, i) => `- Account note ${i} ${"y".repeat(30)}`).join("\n");
    expect(Buffer.byteLength(accountLines, "utf8")).toBeLessThan(CTO_USER_NOTES_MAX_BYTES);
    const elsewhere = createAboutYouStore({ dir: tempDir("elsewhere"), vault: () => vault, logger: silent });
    expect(elsewhere.write(`${accountLines}\n`, elsewhere.read().revision)).toBe("saved");
    const homeDir = tempDir("home");
    const localLines = ["- Short local note", `- Long local note ${"z".repeat(400)}`];
    fs.writeFileSync(path.join(homeDir, "USER.md"), `${localLines.join("\n")}\n`);
    const aboutYou = createAboutYouStore({ dir: homeDir, vault: () => vault, logger: silent });

    const args = { projectCtoDir, projectOrigin: origin, projectScope: null, shelf, aboutYou, logger: silent };
    const first = migrateProjectToScouts(args);

    // Every folder skill is on the shelf or kept local with a reason, and the folder is untouched.
    const kept = new Map(first.skills.keptLocal.map((entry) => [entry.name, entry.reason]));
    expect(first.skills.moved).toHaveLength(1);
    expect(kept.get("huge")).toBe("too_large");
    expect(kept.get("deploy")).toBe("name_taken");
    expect([...first.skills.moved, ...kept.keys()].sort()).toEqual(Object.keys(folder).sort());
    expect(["release", "triage"].filter((name) => kept.get(name) === "full")).toHaveLength(1);
    for (const [name, text] of Object.entries(folder)) {
      expect(fs.readFileSync(path.join(projectCtoDir, "skills", name, "SKILL.md"), "utf8")).toBe(text);
    }
    // This project's CTO still reads every one of them.
    const view = skillShelfView({ shelf, filter: { projectOrigin: origin }, projectCtoDir });
    for (const [name, text] of Object.entries(folder)) expect(view.read(name)).toBe(text);

    // Every USER.md line is in the account's notes or kept aside and reported.
    const notes = aboutYou.read().text;
    expect(notes).toContain("- Account note 39");
    for (const line of localLines) {
      expect(notes.includes(line) || first.aboutYou.keptLocal.includes(line)).toBe(true);
    }
    expect(first.aboutYou.keptLocal.length).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(homeDir, "USER.overflow.md"), "utf8")).toContain(first.aboutYou.keptLocal[0]);

    // Again: nothing new on the account, the same report.
    const before = account.liveKeys().map((key) => [key, account.value(key)]);
    const second = migrateProjectToScouts(args);
    expect(second.skills.moved).toEqual([]);
    expect(second.skills.keptLocal).toEqual(first.skills.keptLocal);
    expect(second.aboutYou.keptLocal).toEqual(first.aboutYou.keptLocal);
    expect(account.liveKeys().map((key) => [key, account.value(key)])).toEqual(before);
  });
});
