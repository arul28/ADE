import { describe, expect, it } from "vitest";
import type { PasswordItemSummary, PasswordsProject } from "../../../../shared/types/passwords";
import { secretCopiesToDelete } from "./passwordsFormat";

const OLD = "repo:github.com/acme/project";
const NEW = "repo:github.com/acme/renamed";
const UNPROVEN = "repo:github.com/acme/earlier";

function secret(id: string, title: string, projectScope: string | null, updatedAt: string, deviceOnly = false): PasswordItemSummary {
  return { id, kind: "secret", title, sites: [], username: null, hasPassword: false, hasTotp: false, projectScope, deviceOnly, updatedAt };
}

// The project's group holds only the addresses this computer proved (`aliases`).
const projects: PasswordsProject[] = [{ scope: NEW, name: "renamed", rootPath: "/code/renamed", aliases: [OLD] }];

/**
 * Settings › Passwords & Secrets deletes what this returns: a delete there
 * removes data, so which rows go is the contract.
 */
describe("what a Settings delete of a project secret removes", () => {
  const items = [
    secret("new", "TOKEN", NEW, "2026-11-22T00:00:00.000Z"),
    secret("old", "TOKEN", OLD, "2026-11-20T00:00:00.000Z"),
    secret("old-here", "TOKEN", OLD, "2026-11-21T00:00:00.000Z", true),
    secret("unproven", "TOKEN", UNPROVEN, "2026-11-19T00:00:00.000Z"),
    secret("every-project", "TOKEN", null, "2026-11-18T00:00:00.000Z"),
    secret("other-name", "OTHER", OLD, "2026-11-18T00:00:00.000Z"),
  ];

  it.each([
    { label: "the newer copy takes the older one under a proved address with it, oldest first", id: "new", removed: ["old", "new"] },
    { label: "the older copy takes the newer one with it", id: "old", removed: ["old", "new"] },
    { label: "a this-computer copy goes alone (the account's copy is another place)", id: "old-here", removed: ["old-here"] },
    { label: "an address this computer did not prove goes alone", id: "unproven", removed: ["unproven"] },
    { label: "a secret for every project goes alone", id: "every-project", removed: ["every-project"] },
  ])("$label", ({ id, removed }) => {
    const item = items.find((entry) => entry.id === id)!;
    expect(secretCopiesToDelete(item, items, projects).map((entry) => entry.id)).toEqual(removed);
  });
});
