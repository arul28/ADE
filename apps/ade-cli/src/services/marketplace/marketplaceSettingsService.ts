import path from "node:path";
import type { MarketplaceInputSource, MarketplaceRequest, MarketplaceResult } from "../../../../desktop/src/shared/marketplace";
import { isPathInside } from "../../../../desktop/src/main/services/shared/pathCompare";
import { listAgentSkills } from "../skills/agentSkillCatalogService";
import { marketplaceItemSupported, marketplacePath } from "./marketplaceCatalog";
import { readMarketplaceSnapshot } from "./marketplaceGit";
import {
  applyMarketplaceInstall,
  changeMarketplaceInstall,
  issueMarketplaceReview,
  marketplaceInstallations,
  marketplaceInstallRoot,
  marketplaceInstallScope,
  readInstalledMarketplaceItem,
  reviewMarketplaceInstall,
} from "./marketplaceInstall";

function requiredText(value: unknown, limit: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit) throw new Error("Invalid marketplace selection.");
  return value.trim();
}

function sourceInput(value: MarketplaceInputSource): MarketplaceInputSource {
  if (!value || typeof value !== "object") throw new Error("Choose a marketplace source.");
  return {
    url: requiredText(value.url, 2048),
    ref: value.ref ? requiredText(value.ref, 240) : undefined,
    folder: value.folder ? marketplacePath(value.folder) : undefined,
    privateGithub: value.privateGithub === true,
  };
}

export async function runMarketplaceSettingsRequest(request: MarketplaceRequest, projectRoot: string | null, trash?: (path: string) => Promise<void>): Promise<MarketplaceResult> {
  if (!request || typeof request !== "object") throw new Error("Choose a marketplace action.");
  if (request.action === "skillDetails" || request.action === "skillFolders" || request.action === "reviewSkillFolder" || request.action === "changeSkillFolder") {
    const { listSkillFolders, changeSkillFolder, skillFolderDetails } = await import("../skills/skillFolderLibrary");
    if (request.action === "skillDetails") return { action: "skillDetails", details: await skillFolderDetails(projectRoot, request.context, request.id) };
    if (request.action === "skillFolders") return { action: "skillFolders", library: await listSkillFolders(projectRoot) };
    if (request.action === "reviewSkillFolder") return { action: "reviewSkillFolder", review: await changeSkillFolder(projectRoot, request) };
    const digest = requiredText(request.digest, 64);
    await changeSkillFolder(projectRoot, request, digest, trash);
    return { action: "changedSkillFolder" };
  }
  const root = marketplaceInstallRoot();
  if (request.action === "list") {
    let hasProject = false;
    if (projectRoot) {
      try { hasProject = !!marketplaceInstallScope("project", projectRoot); } catch { /* The settings page can open without a Git checkout. */ }
    }
    const pins = marketplaceInstallations(root, projectRoot);
    const versions = path.join(root, "versions");
    const skills = hasProject && projectRoot ? listAgentSkills({ cwd: projectRoot, includeUser: true }).map((skill) => {
      if (!isPathInside(skill.path, versions)) return { name: skill.name, source: skill.source };
      return { name: skill.name, source: "marketplace" as const, versionDirectory: path.relative(versions, skill.path).split(path.sep)[0] };
    }) : [];
    return { action: "list", pins, hasProject, skills };
  }
  if (request.action === "browse") {
    const { source, commit, catalog, docs } = await readMarketplaceSnapshot(sourceInput(request.source), undefined, undefined, true);
    return { action: "browse", catalog: { source, commit, docs, catalog: { ...catalog, items: catalog.items.map((entry) => ({ ...entry, supported: marketplaceItemSupported(entry.type) })) } } };
  }
  if (request.action === "file") {
    const revision = requiredText(request.revision, 64);
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision)) throw new Error("Review the file at a Git commit.");
    const snapshot = await readMarketplaceSnapshot({ ...sourceInput(request.source), ref: revision }, requiredText(request.itemId, 64));
    if (snapshot.commit !== revision) throw new Error("This is a different Git revision.");
    const content = snapshot.item?.contents.get(marketplacePath(request.path));
    if (!content) throw new Error("This file is outside the marketplace item.");
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(content);
    if (decoded.includes("\0")) throw new Error("This file is binary and cannot be previewed as text.");
    return { action: "file", content: decoded };
  }

  if (request.scope !== "library" && request.scope !== "project" && request.scope !== "all") {
    throw new Error("Choose a valid installation destination.");
  }
  const scope = marketplaceInstallScope(request.scope, projectRoot);
  if (request.action === "review" || request.action === "apply") {
    const snapshot = await readMarketplaceSnapshot(sourceInput(request.source), requiredText(request.itemId, 64));
    if (!snapshot.item) throw new Error("Choose an item to install.");
    const { source, commit, item } = snapshot;
    const review = reviewMarketplaceInstall({ root, source, commit, item: item.preview, scope });
    if (request.action === "apply") {
      const pin = await applyMarketplaceInstall(root, review, item.contents, requiredText(request.reviewId, 64));
      return { action: "changed", pin };
    }
    const collision = item.preview.item.type === "skill" && projectRoot
      ? listAgentSkills({ cwd: projectRoot, includeUser: true }).find((skill) => skill.name.toLowerCase() === item.preview.name)?.source ?? null
      : null;
    return { action: "review", review: { source, commit, item: item.preview, installed: review.installed, collision, reviewId: source.privateGithub ? null : issueMarketplaceReview(root, review) } };
  }
  if (request.action === "content") {
    const { content } = readInstalledMarketplaceItem(root, projectRoot, requiredText(request.key, 64), scope);
    return { action: "content", content: content.toString("utf8") };
  }
  if (request.action === "enable" || request.action === "disable" || request.action === "rollback" || request.action === "uninstall") {
    return { action: "changed", pin: changeMarketplaceInstall(root, requiredText(request.key, 64), scope, request.action,
      request.libraryVersion == null ? undefined : requiredText(request.libraryVersion, 96)) };
  }
  throw new Error("Choose a marketplace action.");
}
