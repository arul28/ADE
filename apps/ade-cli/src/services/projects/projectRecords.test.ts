import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AccountProjectView } from "../../../../desktop/src/shared/accountProject";
import { PROJECT_RECORD_NAME_KEY, projectRecordNameValue } from "../../../../desktop/src/shared/projectRecord";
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
    expect(names.name(oldCopy())).toBeNull();
    expect(names.name({ rootPath: root, gitOriginUrl: "https://github.com/acme/renamed.git" })).toBeNull();
  });
});
