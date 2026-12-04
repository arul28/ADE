import { describe, expect, it } from "vitest";
import type { AppGrantReader } from "../../../shared/github/githubAppGrant";
import { createGithubSessionEnv } from "./githubSessionEnv";

const APP = "ghu_app_token";
const GH_COPY = "gho_account_copy";
const PAT = "ghp_saved_pat";

function service(input: {
  appToken: string | null;
  installed: boolean;
  canPush?: boolean;
  ghCopy: string | null;
  pat?: string | null;
  ownGhLogin?: boolean;
}) {
  const permissions = input.installed
    ? { contents: input.canPush === false ? "read" : "write" }
    : {};
  const readGrant = (async () => ({ installed: input.installed, permissions })) as unknown as AppGrantReader;
  return createGithubSessionEnv({
    // A service that does not answer shells leaves the process-wide answer alone.
    answersShells: false,
    readAccountAppToken: async () => input.appToken,
    peekAccountAppToken: () => input.appToken,
    peekAccountGhToken: () => input.ghCopy,
    peekAccountPatToken: () => input.pat ?? null,
    readGrant,
    readRepoOwner: async () => "yoink-labs",
    hasOwnGhLogin: () => input.ownGhLogin ?? false,
  });
}

describe("createGithubSessionEnv", () => {
  // The shim is not configured in this process, so a session gets the token itself.
  it.each([
    { name: "App installed on the owner", appToken: APP, installed: true, ghCopy: GH_COPY, expected: APP },
    { name: "owner without the App, account gh copy", appToken: APP, installed: false, ghCopy: GH_COPY, expected: GH_COPY },
    { name: "no App sign-in, account gh copy", appToken: null, installed: false, ghCopy: GH_COPY, expected: GH_COPY },
    { name: "owner without the App, no copy", appToken: APP, installed: false, ghCopy: null, expected: null },
  ])("gives gh the right token: $name", async ({ appToken, installed, ghCopy, expected }) => {
    const env = service({ appToken, installed, ghCopy });
    expect(await env.tokenForOwner("yoink-labs")).toBe(expected);
    const session = await env.forSession({});
    expect(session?.GH_TOKEN ?? null).toBe(expected);
  });

  it("gates git transport on contents:write and falls back to account gh copy or PAT", async () => {
    const readOnlyApp = service({ appToken: APP, installed: true, canPush: false, ghCopy: GH_COPY, pat: PAT });
    expect(await readOnlyApp.tokenForOwner("yoink-labs")).toBe(APP);
    expect(await readOnlyApp.tokenForOwner("yoink-labs", { use: "git" })).toBe(GH_COPY);

    const orgWithoutAppPatOnly = service({ appToken: APP, installed: false, ghCopy: null, pat: PAT });
    expect(await orgWithoutAppPatOnly.tokenForOwner("yoink-labs", { use: "git" })).toBe(PAT);

    const writableApp = service({ appToken: APP, installed: true, canPush: true, ghCopy: GH_COPY, pat: PAT });
    expect(await writableApp.tokenForOwner("yoink-labs", { use: "git" })).toBe(APP);

    const readOnlyAppNoFallback = service({ appToken: APP, installed: true, canPush: false, ghCopy: null, pat: null });
    expect(await readOnlyAppNoFallback.tokenForOwner("yoink-labs", { use: "git" })).toBe(APP);
  });

  it.each([
    { name: "gh has its own login", env: {}, ownGhLogin: true },
    { name: "the session has its own token", env: { GITHUB_TOKEN: "ghp_own" }, ownGhLogin: false },
  ])("adds nothing when $name", async ({ env, ownGhLogin }) => {
    const sessionEnv = service({ appToken: APP, installed: false, ghCopy: GH_COPY, ownGhLogin });
    expect(await sessionEnv.forSession(env)).toBeNull();
  });
});
