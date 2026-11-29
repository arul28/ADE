import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AccountProjectView } from "../../../../desktop/src/shared/accountProject";
import { PROJECT_RECORD_NAME_KEY, PROJECT_RECORD_NO_NAME, projectRecordNameValue } from "../../../../desktop/src/shared/projectRecord";
import { createDesktopProjectNames } from "../../../../desktop/src/main/services/projects/desktopProjectNames";
import { repositoryKeys } from "../../../../desktop/src/shared/repositoryAliases";
import { createMachineProjectRecords, type ProjectRecordAccountStore } from "./projectRecords";

const OLD = "repo:github.com/acme/project";
const NEW = "repo:github.com/acme/renamed";
/** An old name the account list still holds, which a new repository took on GitHub. */
const TAKEN = "repo:github.com/acme/legacy";
const NOW = 1_000_000;

const renamed: AccountProjectView = {
  id: "ap_1", host: "github.com", repoId: 42, owner: "acme", name: "renamed", repoKey: NEW, aliases: [OLD, NEW, TAKEN],
  defaultBranch: null, addedAt: 0, removedAt: null, mergedInto: null, copies: [],
};

/** This computer's GitHub answers: OLD and NEW are repository 42; TAKEN is now another repository. */
const lookups = new Map([
  [OLD, { repoId: 42, foundAt: NOW - 1_000 }],
  [NEW, { repoId: 42, foundAt: NOW - 1_000 }],
  [TAKEN, { repoId: 99, foundAt: NOW - 1_000 }],
]);

function accountStore(rows: Record<string, unknown>): ProjectRecordAccountStore & { rows: Map<string, unknown> } {
  const map = new Map(Object.entries(rows).map(([scope, value]) => [`${scope}\u0000${PROJECT_RECORD_NAME_KEY}`, value]));
  return {
    rows: map,
    get: (scope, key) => map.get(`${scope}\u0000${key}`),
    set: (scope, key, value) => {
      map.set(`${scope}\u0000${key}`, value);
      return true;
    },
    list: () => [...map].map(([id, value]) => {
      const [scope, key] = id.split("\u0000") as [string, string];
      return { scope, key, value };
    }),
  };
}

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-project-records-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * The display name of a renamed repository is one name on every computer:
 * read from each address this computer proved and saved under the current
 * one. An address only the account list names is never read or written.
 */
describe("project record names across a repository's addresses", () => {
  const records = (store: ProjectRecordAccountStore) => createMachineProjectRecords({
    accountStore: () => store,
    isSignedIn: () => true,
    logger: { warn: () => {} },
    repositoryKeys: (own) => repositoryKeys(own, [renamed], { lookups, now: NOW, freshProofMs: 60_000 }),
  });
  const oldCopy = () => ({ rootPath: root, gitOriginUrl: "https://github.com/acme/project.git" });

  it("shows a name another computer saved under the new address, and saves under it", () => {
    const store = accountStore({ [NEW]: projectRecordNameValue("Acme app"), [TAKEN]: projectRecordNameValue("Someone else's") });
    const names = records(store);

    expect(names.name(oldCopy())).toBe("Acme app");
    expect(names.writeName(oldCopy(), projectRecordNameValue("Acme")!)).toBe(true);
    expect(store.get(NEW, PROJECT_RECORD_NAME_KEY)).toEqual(projectRecordNameValue("Acme"));
    expect(store.get(OLD, PROJECT_RECORD_NAME_KEY)).toBeUndefined();
  });

  it("never reads or writes the address the list alone names", () => {
    const store = accountStore({ [TAKEN]: projectRecordNameValue("Someone else's") });
    const names = records(store);

    expect(names.name(oldCopy())).toBeNull();
    names.writeName(oldCopy(), projectRecordNameValue("Acme")!);
    names.clearName(oldCopy());
    expect(store.get(TAKEN, PROJECT_RECORD_NAME_KEY)).toEqual(projectRecordNameValue("Someone else's"));
  });

  it("clears the name for every computer, even while an old address still holds one", () => {
    const store = accountStore({ [NEW]: projectRecordNameValue("Acme app"), [OLD]: projectRecordNameValue("Before the rename") });
    const names = records(store);

    expect(names.clearName(oldCopy())).toBe(true);
    // A clear is final: the folder's name, not a name this machine keeps for it.
    expect(names.name(oldCopy())).toBe(path.basename(root));
    expect(names.name({ rootPath: root, gitOriginUrl: "https://github.com/acme/renamed.git" })).toBe(path.basename(root));
    // A computer that proved only the old address reads that one: it holds "no name" too.
    expect(store.get(OLD, PROJECT_RECORD_NAME_KEY)).toEqual(PROJECT_RECORD_NO_NAME);
  });
});

/**
 * The desktop's names (`project.readDisplayNames` / `project.setDisplayName`):
 * a name this computer kept while the account couldn't take it, and clearing
 * or forgetting a name under every address this computer proved.
 */
describe("desktop project names", () => {
  const copy = { rootPath: "/projects/acme", gitOriginUrl: "https://github.com/acme/project.git" };
  const setup = (rows: Record<string, unknown>, options: { signedIn?: boolean } = {}) => {
    const store = accountStore(rows);
    const local = new Map<string, string>();
    const names = createDesktopProjectNames({
      accountSettings: {
        get: async (scope, key) => ({ ok: true, value: store.get(scope, key) }),
        set: async (scope, key, value) => {
          store.set(scope, key, value);
          return { ok: true, value: null };
        },
        remove: async (scope, key) => {
          store.rows.delete(`${scope}\u0000${key}`);
          return { ok: true, value: null };
        },
      },
      readOriginUrl: () => copy.gitOriginUrl,
      accountUserId: () => (options.signedIn === false ? null : "user_1"),
      repositoryKeys: (own) => repositoryKeys(own, [renamed], { lookups, now: NOW, freshProofMs: 60_000 }),
      localNames: {
        getMany: (rootPaths) => new Map(rootPaths.map((rootPath) => [rootPath, local.get(rootPath) ?? null])),
        set: (rootPath, name) => {
          if (name) local.set(rootPath, name);
          else local.delete(rootPath);
          return true;
        },
      },
      logger: { warn: () => {} },
    });
    return { store, local, names };
  };

  it("keeps a name here while signed out, then hands it to the account", async () => {
    const { names } = setup({}, { signedIn: false });

    await expect(names.set({ name: "Acme here", rootPath: copy.rootPath })).resolves.toMatchObject({ saved: "this-computer", name: "Acme here" });
    // A repository's copy answers for its folder too: the window shows this while the account has no name.
    await expect(names.read({ scopes: [OLD], roots: [copy.rootPath] })).resolves.toEqual({ byScope: {}, byRoot: { [copy.rootPath]: "Acme here" } });

    const signedIn = setup({});
    // A hand-edited entry can't reorder or hide text in a tab or a title.
    signedIn.local.set(copy.rootPath, "Acme‮ here\u0085");
    await expect(signedIn.names.read({ scopes: [], roots: [copy.rootPath] })).resolves.toEqual({ byScope: {}, byRoot: { [copy.rootPath]: "Acme here" } });
    await expect(signedIn.names.set({ name: "Acme", rootPath: copy.rootPath })).resolves.toMatchObject({ saved: "account", name: "Acme" });
    // The account holds it now; this computer's old name can't come back.
    await expect(signedIn.names.read({ scopes: [OLD], roots: [copy.rootPath] })).resolves.toEqual({ byScope: { [OLD]: "Acme" }, byRoot: {} });
    expect(signedIn.local.has(copy.rootPath)).toBe(false);
  });

  it("clears under every proved address, and forgets them all, never the one the list alone names", async () => {
    const theirs = projectRecordNameValue("Someone else's");
    const { store, local, names } = setup({ [NEW]: projectRecordNameValue("Acme app"), [OLD]: projectRecordNameValue("Before the rename"), [TAKEN]: theirs });

    await expect(names.set({ name: "", rootPath: copy.rootPath })).resolves.toMatchObject({ saved: "account", name: null });
    expect(store.get(NEW, PROJECT_RECORD_NAME_KEY)).toEqual(PROJECT_RECORD_NO_NAME);
    expect(store.get(OLD, PROJECT_RECORD_NAME_KEY)).toEqual(PROJECT_RECORD_NO_NAME);
    // A clear is final, even on a computer that keeps a name of its own for the folder.
    local.set(copy.rootPath, "Kept here");
    await expect(names.read({ scopes: [OLD], roots: [copy.rootPath] }))
      .resolves.toEqual({ byScope: {}, byRoot: { [copy.rootPath]: "Kept here" }, clearedScopes: [OLD] });

    await names.set({ name: "Acme app", rootPath: copy.rootPath });
    // "Remove from all my machines": only the record scope is known there. A
    // copy left on another computer that names the new address keeps its row.
    await expect(names.set({ name: "", scope: OLD, forget: true, keepScopes: [NEW] })).resolves.toMatchObject({ saved: "account", name: null });
    expect(store.get(NEW, PROJECT_RECORD_NAME_KEY)).toEqual(projectRecordNameValue("Acme app"));
    await expect(names.set({ name: "", scope: OLD, forget: true })).resolves.toMatchObject({ saved: "account", name: null });
    expect(store.get(NEW, PROJECT_RECORD_NAME_KEY)).toBeUndefined();
    expect(store.get(OLD, PROJECT_RECORD_NAME_KEY)).toBeUndefined();
    expect(store.get(TAKEN, PROJECT_RECORD_NAME_KEY)).toEqual(theirs);
  });
});
