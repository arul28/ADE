import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectMarketplaceItem } from "./marketplaceCatalog";
import { normalizeMarketplaceSource } from "./marketplaceGit";
import {
  applyMarketplaceInstall, changeMarketplaceInstall, issueMarketplaceReview, marketplaceInstallScope, readInstalledMarketplaceItem, reviewMarketplaceInstall,
} from "./marketplaceInstall";

const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function revisions() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "marketplace-install-"));
  scratch.push(root);
  const source = normalizeMarketplaceSource({ url: "https://github.com/yoink-labs/daex-marketplace" });
  async function revision(content: string, scope = "all") {
    const bytes = Buffer.from(content);
    const { preview, contents } = await inspectMarketplaceItem({ id: "example", type: "prompt", path: "example.md" }, [
      { path: "example.md", oid: "1", mode: "100644", size: bytes.length },
    ], async () => bytes);
    const review = reviewMarketplaceInstall({ root, source, commit: preview.digest.slice(0, 40), item: preview, scope });
    return { review, contents };
  }
  return { root, revision };
}

describe("marketplace install approval and activation", () => {
  it("scopes a checkout whose Git directory is separate independently of its parent repo", async () => {
    const { root } = await revisions();
    execFileSync("git", ["init", "--quiet", root]);
    const checkout = path.join(root, "child");
    execFileSync("git", ["init", "--quiet", "--separate-git-dir", path.join(root, "child.git"), checkout]);
    const nested = path.join(checkout, "nested");
    await fs.mkdir(nested);
    expect(marketplaceInstallScope("project", checkout)).not.toBe(marketplaceInstallScope("project", root));
    expect(marketplaceInstallScope("project", nested)).toBe(marketplaceInstallScope("project", checkout));
  });

  it("consumes a review once and rejects it for a different destination or revision", async () => {
    const { root, revision } = await revisions();
    const version = await revision("First version");
    const approval = issueMarketplaceReview(root, version.review);
    const other = await revision("Second version");
    const personal = await revision("First version", "library");
    await expect(applyMarketplaceInstall(root, other.review, other.contents, approval)).rejects.toThrow(/review/i);
    await expect(applyMarketplaceInstall(root, personal.review, personal.contents, approval)).rejects.toThrow(/review/i);
    const pin = await applyMarketplaceInstall(root, version.review, version.contents, approval);
    changeMarketplaceInstall(root, pin.key, "all", "uninstall");
    await expect(applyMarketplaceInstall(root, version.review, version.contents, approval)).rejects.toThrow(/review/i);
  });

  it("enables the reviewed library revision instead of an inherited or previously disabled pin", async () => {
    const { root, revision } = await revisions();
    const inherited = await revision("Version A");
    const newer = await revision("Version B", "library");
    const all = await applyMarketplaceInstall(root, inherited.review, inherited.contents, issueMarketplaceReview(root, inherited.review));
    const library = await applyMarketplaceInstall(root, newer.review, newer.contents, issueMarketplaceReview(root, newer.review));
    const scope = "repo:github.com/example/project";
    changeMarketplaceInstall(root, all.key, scope, "disable");
    expect(() => changeMarketplaceInstall(root, library.key, scope, "enable", "stale")).toThrow(/revision changed/i);
    const enabled = changeMarketplaceInstall(root, library.key, scope, "enable", library.current.directory);
    expect(enabled).toMatchObject({ enabled: true, current: { commit: library.current.commit }, previous: { commit: all.current.commit } });
  });

  it("keeps the previous version when staging fails and rejects competing approvals", async () => {
    const { root, revision } = await revisions();
    const first = await revision("First version", "library");
    const firstPin = await applyMarketplaceInstall(root, first.review, first.contents, issueMarketplaceReview(root, first.review));
    const next = await revision("Second version", "library");
    const approval = issueMarketplaceReview(root, next.review);
    const competing = issueMarketplaceReview(root, next.review);
    const versionsPath = path.join(root, "versions");
    await fs.rename(versionsPath, `${versionsPath}.saved`);
    await fs.writeFile(versionsPath, "blocked");
    await expect(applyMarketplaceInstall(root, next.review, next.contents, approval)).rejects.toThrow();
    await fs.unlink(versionsPath);
    await fs.rename(`${versionsPath}.saved`, versionsPath);
    expect(readInstalledMarketplaceItem(root, root, firstPin.key).content.toString()).toBe("First version");
    const abandoned = path.join(versionsPath, "item-aaaaaa");
    const active = path.join(versionsPath, `item-${process.pid}-zzzzzz`);
    await fs.mkdir(abandoned);
    await fs.mkdir(active);
    const older = new Date(Date.now() - 30 * 60_000);
    await fs.utimes(abandoned, older, older);
    await applyMarketplaceInstall(root, next.review, next.contents, approval);
    await expect(fs.stat(abandoned)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(active)).resolves.toBeDefined();
    await expect(applyMarketplaceInstall(root, next.review, next.contents, competing)).rejects.toThrow(/revision changed/i);
    changeMarketplaceInstall(root, firstPin.key, "library", "disable");
    const sameRevision = await revision("Second version", "library");
    const reinstalled = await applyMarketplaceInstall(root, sameRevision.review, sameRevision.contents, issueMarketplaceReview(root, sameRevision.review));
    expect(reinstalled.enabled).toBe(false);
    expect(reinstalled.previous?.commit).toBe(firstPin.current.commit);
    changeMarketplaceInstall(root, firstPin.key, "library", "rollback");
    changeMarketplaceInstall(root, firstPin.key, "library", "enable");
    expect(readInstalledMarketplaceItem(root, root, firstPin.key).content.toString()).toBe("First version");
  });
});
