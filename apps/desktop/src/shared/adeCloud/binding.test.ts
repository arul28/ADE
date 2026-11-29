import { describe, expect, it } from "vitest";
import { adeCloudBinding, oneAdeCloudTabPerRepository, openAdeCloudTabFor } from "./binding";

const ORIGIN = "https://github.com/octocat/hello-world.git";
const tab = (accountProjectId: string, gitOriginUrl: string | null = ORIGIN) =>
  adeCloudBinding({ accountProjectId, displayName: "Hello-World", gitOriginUrl });

const addressTab = tab("repo:github.com/octocat/hello-world", null);
const projectTab = tab("ap_old");
// A second live account project with the same origin: the repository was
// deleted and created again under its name, so the address moved to it.
const otherProjectTab = tab("ap_new");
const unrelated = tab("ap_other", "https://github.com/octocat/spoon-knife.git");

describe("one DAEX Cloud tab per repository", () => {
  it.each([
    ["an address tab and its account project's tab restore as one, the account project's", [addressTab, projectTab, unrelated], null, [projectTab, unrelated]],
    ["the tab in front stays even when it is the address tab", [addressTab, projectTab], addressTab.key, [addressTab]],
    ["two account projects with one origin both stay, and so does the address tab", [projectTab, addressTab, otherProjectTab], projectTab.key, [projectTab, addressTab, otherProjectTab]],
  ])("restore: %s", (_name, tabs, frontKey, kept) => {
    expect(oneAdeCloudTabPerRepository(tabs, frontKey).map((entry) => entry.key)).toEqual(kept.map((entry) => entry.key));
  });

  it.each([
    ["an account project opens in the open address tab of its repository", [addressTab], "ap_old", addressTab.projectId],
    ["an address opens in the open account project tab", [projectTab], addressTab.projectId, "ap_old"],
    ["an account project never opens in another account project's tab of the same origin", [projectTab], "ap_new", "ap_new"],
    ["an address does not pick between two account projects of its origin", [projectTab, otherProjectTab], addressTab.projectId, addressTab.projectId],
  ])("open: %s", (_name, tabs, requested, opened) => {
    const project = { accountProjectId: requested, displayName: "Hello-World", gitOriginUrl: requested.startsWith("ap_") ? ORIGIN : null };
    expect(openAdeCloudTabFor(tabs, project).accountProjectId).toBe(opened);
  });
});
