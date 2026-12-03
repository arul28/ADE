import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountProjectSync, readAccountProjectState, type AccountProjectHeartbeat } from "./accountProjectSync";
import type { ProjectRecord, ProjectRegistry } from "./projectRegistry";
import { publicAccountProjectFields, publicProjectRecord } from "./publicProjectRecord";

/** A JWT whose payload names `sub`. The sync reads the subject without checking the signature. */
function tokenFor(sub: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ sub })}.signature`;
}

let adeDir = "";

beforeEach(() => {
  adeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-account-sync-"));
});

afterEach(() => {
  fs.rmSync(adeDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("account project sync", () => {
  it("publishes nothing for an account that signed out or switched while the folder checks ran", async () => {
    let signedInAs: string | null = "account-a";
    const record = {
      projectId: "project-1",
      rootPath: "/home/dev/app",
      gitOriginUrl: "https://github.com/octo/app.git",
      catalogVisibility: "recent",
      registrationSource: "user",
      lastOpenedAt: 1,
      githubRepoId: null,
    } as unknown as ProjectRecord;
    const registry = {
      path: path.join(adeDir, "projects.json"),
      list: () => [record],
      setAccountLinks: () => 0,
      resolveMovedProjectId: () => null,
    } as unknown as Pick<ProjectRegistry, "list" | "setAccountLinks" | "resolveMovedProjectId" | "path">;
    const methods: string[] = [];
    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) => {
      methods.push(init?.method ?? "GET");
      return new Response(JSON.stringify({ projects: [], cursor: 0, reset: true, copies: [] }), { status: 200 });
    });
    const sync = createAccountProjectSync({
      adeDir,
      registry,
      getAccountUserId: () => signedInAs,
      lookupRepo: vi.fn(async () => ({ kind: "not_found" as const })),
      // The person switches account while the folder check is in flight.
      readFolderStates: vi.fn(async (records: readonly unknown[]) => {
        signedInAs = "account-b";
        return records.map(() => "present" as const);
      }),
      isDevTestMachine: () => false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => 1_000_000,
    });
    const heartbeat: AccountProjectHeartbeat = {
      baseUrl: "https://directory.test",
      accessToken: tokenFor("account-a"),
      machineKey: "machine-1",
      accountOwnerId: null,
      accountProjectsCursor: 0,
    };

    sync.afterHeartbeat(heartbeat);
    await sync.idle();

    expect(methods).not.toContain("PUT");
    expect(readAccountProjectState(adeDir).published).toBeNull();
  });

  it("links a copy to the account project only while its origin still names the address it was published for", async () => {
    const record = {
      projectId: "project-1",
      rootPath: "/home/dev/app",
      gitOriginUrl: "https://github.com/octo/app.git",
      catalogVisibility: "recent",
      registrationSource: "user",
      lastOpenedAt: 1,
      githubRepoId: null,
    } as unknown as ProjectRecord;
    const written: Array<Array<{ projectId: string; accountProjectId?: string | null; gitOriginUrl?: string | null }>> = [];
    const registry = {
      path: path.join(adeDir, "projects.json"),
      list: () => [record],
      setAccountLinks: (links: Array<{ projectId: string; accountProjectId?: string | null; gitOriginUrl?: string | null }>) => {
        written.push(links);
        return links.length;
      },
      resolveMovedProjectId: () => null,
    } as unknown as Pick<ProjectRegistry, "list" | "setAccountLinks" | "resolveMovedProjectId" | "path">;
    let moveDuringPublish = false;
    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        // The checkout's origin moves to another repository while the publish is in flight.
        if (moveDuringPublish) (record as { gitOriginUrl: string }).gitOriginUrl = "https://github.com/octo/other.git";
        return new Response(JSON.stringify({ cursor: 0, copies: [{ checkoutId: "project-1", status: "linked", projectId: `ap_${"c".repeat(32)}` }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ projects: [], cursor: 0, reset: true, copies: [] }), { status: 200 });
    });
    let now = 1_000_000;
    const sync = createAccountProjectSync({
      adeDir,
      registry,
      getAccountUserId: () => "account-a",
      lookupRepo: vi.fn(async () => ({ kind: "not_found" as const })),
      readFolderStates: vi.fn(async (list: readonly unknown[]) => list.map(() => "present" as const)),
      isDevTestMachine: () => false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
    });
    const heartbeat: AccountProjectHeartbeat = {
      baseUrl: "https://directory.test",
      accessToken: tokenFor("account-a"),
      machineKey: "machine-1",
      accountOwnerId: null,
      accountProjectsCursor: 0,
    };

    sync.afterHeartbeat(heartbeat);
    await sync.idle();
    expect(written.at(-1)?.[0]).toMatchObject({ accountProjectId: `ap_${"c".repeat(32)}`, gitOriginUrl: "https://github.com/octo/app.git" });

    // A new folder state forces a publish; the origin moves while it runs.
    moveDuringPublish = true;
    (record as { lastOpenedAt: number }).lastOpenedAt = 2;
    (record as { rootPath: string }).rootPath = "/home/dev/app-moved";
    now += 60 * 60_000;
    sync.afterHeartbeat(heartbeat);
    await sync.idle();
    expect(written.at(-1)?.[0]).toMatchObject({ accountProjectId: null, gitOriginUrl: "https://github.com/octo/other.git" });
  });

  it("counts a project opened on purpose as a copy in a hidden folder, but the first fill adds only real folders", async () => {
    const records = ([
      // [folder, source, name]
      // A newer hidden copy of `app`: the server adds a project only for an
      // `auto` copy and reads the copies in order, so this one goes after it.
      ["/home/dev/.config/app", "desktop", "app"],
      ["/home/dev/work/app", "desktop", "app"],
      ["/home/dev/.dotfiles", "desktop", "dotfiles"],
      ["C:\\Users\\dev\\.config\\nvim", "cli-explicit", "nvim"],
      ["/home/dev/scratch/tool", "mobile", "tool"],
      // Not copies: found and never opened, a tool's folder, the OS temp folder.
      ["/home/dev/.cache/found", "runtime-auto", "found"],
      ["/home/dev/work/app/node_modules/dep", "desktop", "dep"],
      ["C:\\Users\\dev\\src\\app\\.claude\\worktrees\\lane", "desktop", "lane"],
      ["/home/dev/work/app/.ade/worktrees/lane", "cli-explicit", "adelane"],
      [path.join(os.tmpdir(), "probe"), "desktop", "probe"],
    ] as const).map(([rootPath, registrationSource, name], index) => ({
      projectId: `project-${index}`,
      rootPath,
      gitOriginUrl: `https://github.com/octo/${name}.git`,
      catalogVisibility: "recent",
      registrationSource,
      lastOpenedAt: 1_000_000 - index,
    }) as unknown as ProjectRecord);
    const registry = {
      path: path.join(adeDir, "projects.json"),
      list: () => records,
      setAccountLinks: () => 0,
      resolveMovedProjectId: () => null,
    } as unknown as Pick<ProjectRegistry, "list" | "setAccountLinks" | "resolveMovedProjectId" | "path">;
    const published: Array<{ rootPath: string; add: string }> = [];
    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) => {
      if (init?.method === "PUT") published.push(...JSON.parse(String(init.body)).copies);
      return new Response(JSON.stringify({ projects: [], cursor: 0, reset: true, copies: [] }), { status: 200 });
    });
    const sync = createAccountProjectSync({
      adeDir,
      registry,
      getAccountUserId: () => "account-a",
      lookupRepo: vi.fn(async () => ({ kind: "not_found" as const })),
      readFolderStates: vi.fn(async (list: readonly unknown[]) => list.map(() => "present" as const)),
      isDevTestMachine: () => false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => 1_000_000,
    });

    sync.afterHeartbeat({ baseUrl: "https://directory.test", accessToken: tokenFor("account-a"), machineKey: "machine-1", accountOwnerId: null, accountProjectsCursor: 0 });
    await sync.idle();

    expect(published.map((copy) => [copy.rootPath, copy.add])).toEqual([
      ["/home/dev/work/app", "auto"],
      ["/home/dev/.config/app", "none"],
      ["/home/dev/.dotfiles", "none"],
      ["C:\\Users\\dev\\.config\\nvim", "none"],
      ["/home/dev/scratch/tool", "none"],
    ]);
  });

  // What a phone or another computer receives for a linked folder: the link
  // only for the account it was made for, and never the account id.
  it.each<[string, string | null, boolean]>([
    ["the owner is signed in", "account-a", true],
    ["another account is signed in", "account-b", false],
    ["no account is signed in", null, false],
  ])("sends a folder's account project link only when %s", (_label, signedIn, sendsLink) => {
    const linkId = "ap_0123456789abcdef0123456789abcdef";
    const record = { projectId: "project-1", accountProjectId: linkId, accountProjectUserId: "account-a", githubRepoId: 42 };
    const answer = publicProjectRecord(record, () => signedIn);
    const fields = publicAccountProjectFields(record, signedIn);

    expect(answer.projectId).toBe("project-1");
    expect(answer.accountProjectId).toBe(sendsLink ? linkId : undefined);
    expect(fields).toEqual(sendsLink ? { accountProjectId: linkId, githubRepoId: 42 } : { githubRepoId: 42 });
    expect(JSON.stringify([answer, fields])).not.toContain("account-a");
  });

  // "Use for new lanes": the folder the person picks is the one the account
  // gets as main, on the next publish and the ones after it.
  it("publishes the folder picked for new lanes as the main copy and keeps it", async () => {
    const folder = (projectId: string, lastOpenedAt: number) => ({
      projectId,
      rootPath: `/home/dev/${projectId}`,
      gitOriginUrl: "https://github.com/octo/app.git",
      catalogVisibility: "recent",
      registrationSource: "user",
      lastOpenedAt,
      githubRepoId: null,
    }) as unknown as ProjectRecord;
    // project-1 was opened last, so it is the main copy until a pick.
    const records = [folder("project-1", 2), folder("project-2", 1)];
    const registry = {
      path: path.join(adeDir, "projects.json"),
      list: () => records,
      setAccountLinks: () => 0,
      resolveMovedProjectId: () => null,
    } as unknown as Pick<ProjectRegistry, "list" | "setAccountLinks" | "resolveMovedProjectId" | "path">;
    const published: Array<Record<string, boolean>> = [];
    let directoryDown = false;
    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) => {
      if (directoryDown) return new Response("{}", { status: 503 });
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { copies: Array<{ checkoutId: string; isMain: boolean }> };
        published.push(Object.fromEntries(body.copies.map((copy) => [copy.checkoutId, copy.isMain])));
      }
      return new Response(JSON.stringify({ projects: [], cursor: 0, reset: true, copies: [] }), { status: 200 });
    });
    let now = 1_000_000;
    const sync = createAccountProjectSync({
      adeDir,
      registry,
      getAccountUserId: () => "account-a",
      lookupRepo: vi.fn(async () => ({ kind: "not_found" as const })),
      readFolderStates: vi.fn(async (list: readonly unknown[]) => list.map(() => "present" as const)),
      isDevTestMachine: () => false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
    });
    const heartbeat: AccountProjectHeartbeat = {
      baseUrl: "https://directory.test",
      accessToken: tokenFor("account-a"),
      machineKey: "machine-1",
      accountOwnerId: null,
      accountProjectsCursor: 0,
    };
    const beat = async () => {
      now += 60 * 60_000;
      sync.afterHeartbeat(heartbeat);
      await sync.idle();
    };

    await beat();
    expect(published.at(-1)).toEqual({ "project-1": true, "project-2": false });
    expect(sync.publishPending()).toBe(false);

    await expect(sync.setMainCheckout("project-3")).resolves.toMatchObject({ ok: false, code: "not_a_copy" });
    await expect(sync.setMainCheckout("project-2")).resolves.toEqual({ ok: true, checkoutId: "project-2", changed: true });
    // The upload fails: the pick is saved here, and the phone is told the
    // account does not have it yet (`published: false`).
    directoryDown = true;
    await beat();
    expect(published.at(-1)).toEqual({ "project-1": true, "project-2": false });
    expect(sync.publishPending()).toBe(true);
    expect(readAccountProjectState(adeDir).mainCheckouts).toEqual(["project-2"]);
    directoryDown = false;
    await beat();
    expect(published.at(-1)).toEqual({ "project-1": false, "project-2": true });
    expect(sync.publishPending()).toBe(false);

    // Opening the other folder later does not take the pick back.
    records[0] = folder("project-1", 3);
    await beat();
    expect(published.at(-1) ?? {}).not.toMatchObject({ "project-1": true });
    expect(readAccountProjectState(adeDir).mainCheckouts).toEqual(["project-2"]);
  });

  // Project secrets join a renamed repository's old address only on a recent
  // found answer at it (`ACCOUNT_PROJECT_FRESH_PROOF_MS`): GitHub can give
  // that name to a new repository at any time.
  it("looks up the other addresses of a copy's project, and only a found answer counts as recent proof", async () => {
    const OLD = "repo:github.com/acme/project";
    const NEW = "repo:github.com/acme/renamed";
    const record = {
      projectId: "project-1",
      rootPath: "/home/dev/renamed",
      gitOriginUrl: "https://github.com/acme/renamed.git",
      catalogVisibility: "recent",
      registrationSource: "user",
      lastOpenedAt: 1,
      githubRepoId: null,
    } as unknown as ProjectRecord;
    const registry = {
      path: path.join(adeDir, "projects.json"),
      list: () => [record],
      setAccountLinks: () => 0,
      resolveMovedProjectId: () => null,
    } as unknown as Pick<ProjectRegistry, "list" | "setAccountLinks" | "resolveMovedProjectId" | "path">;
    const renamed = {
      id: "ap_00000000000000000000000000000001", host: "github.com", repoId: 42, repoKey: NEW, owner: "acme", name: "renamed",
      defaultBranch: "main", addedAt: 0, removedAt: null, mergedInto: null, aliases: [OLD, NEW], copies: [],
    };
    const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "PUT"
      ? { copies: [], cursor: 1 }
      : { projects: [renamed], cursor: 1, reset: true }), { status: 200 }));
    let oldAddress: "found" | "unavailable" = "found";
    const asked: string[] = [];
    const lookupRepo = vi.fn(async (repo: { name: string }) => {
      asked.push(repo.name);
      if (repo.name === "project" && oldAddress === "unavailable") return { kind: "unavailable" as const, reason: "offline" };
      return { kind: "found" as const, repoId: 42, owner: "acme", name: "renamed", defaultBranch: "main" };
    });
    let now = 1_000_000;
    const sync = createAccountProjectSync({
      adeDir,
      registry,
      getAccountUserId: () => "account-a",
      lookupRepo,
      readFolderStates: vi.fn(async (list: readonly unknown[]) => list.map(() => "present" as const)),
      isDevTestMachine: () => false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
    });
    const heartbeat: AccountProjectHeartbeat = {
      baseUrl: "https://directory.test",
      accessToken: tokenFor("account-a"),
      machineKey: "machine-1",
      accountOwnerId: null,
      accountProjectsCursor: 1,
    };
    const beat = async (advanceMs: number) => {
      now += advanceMs;
      sync.afterHeartbeat(heartbeat);
      await sync.idle();
    };

    await beat(0);
    await beat(31 * 60_000);
    const proved = readAccountProjectState(adeDir).repoLookups[OLD];
    expect(asked.filter((name) => name === "project")).toHaveLength(1);
    expect(proved).toMatchObject({ repoId: 42, foundAt: now, checkedAt: now });

    // A day later GitHub can't answer: the old address is asked again, and the
    // failed answer does not count as a recent one.
    oldAddress = "unavailable";
    await beat(25 * 60 * 60_000);
    expect(asked.filter((name) => name === "project")).toHaveLength(2);
    expect(readAccountProjectState(adeDir).repoLookups[OLD]).toMatchObject({ repoId: 42, foundAt: proved!.foundAt, checkedAt: now });
  });
});
