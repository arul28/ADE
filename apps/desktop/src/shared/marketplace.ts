import type { MarketplaceCatalog, MarketplaceItemPreview, MarketplacePathPreview } from "../../../ade-cli/src/services/marketplace/marketplaceCatalog";
import type { MarketplaceDestination, MarketplaceInstallation } from "../../../ade-cli/src/services/marketplace/marketplaceInstall";
import type { MarketplaceSource } from "../../../ade-cli/src/services/marketplace/marketplaceGit";

export type { MarketplaceDestination, MarketplaceInstallation, MarketplacePathPreview };

export const OFFICIAL_MARKETPLACE = "https://github.com/yoink-labs/daex-marketplace";
export const OFFICIAL_MARKETPLACE_REF = "refs/tags/v0.2.0";

export type MarketplaceInputSource = { url: string; ref?: string; folder?: string; privateGithub?: boolean };
export type MarketplaceDocument = { path: string; text: string; truncated: boolean };
export type MarketplaceBrowse = {
  docs?: { readme: MarketplaceDocument | null; manifest: MarketplaceDocument | null };
  source: MarketplaceSource;
  commit: string;
  catalog: Omit<MarketplaceCatalog, "items"> & { items: Array<MarketplaceCatalog["items"][number] & { supported: boolean }> };
};
export type MarketplaceReview = {
  source: MarketplaceSource;
  commit: string;
  item: MarketplaceItemPreview;
  installed: MarketplaceInstallation | null;
  reviewId: string | null;
  collision: string | null;
};

export type MarketplaceRequest =
  | { action: "skillFolders" }
  | { action: "skillDetails"; context: string; id: string }
  | ({ action: "reviewSkillFolder" } & SkillFolderChange)
  | ({ action: "changeSkillFolder"; digest: string } & SkillFolderChange)
  | { action: "list" }
  | { action: "browse"; source: MarketplaceInputSource }
  | { action: "review"; source: MarketplaceInputSource; itemId: string; scope: MarketplaceDestination }
  | { action: "apply"; source: MarketplaceInputSource; itemId: string; scope: MarketplaceDestination; reviewId: string }
  | { action: "file"; source: MarketplaceInputSource; itemId: string; revision: string; path: string }
  | { action: "content"; key: string; scope: MarketplaceDestination }
  | { action: "enable" | "disable" | "rollback" | "uninstall"; key: string; scope: MarketplaceDestination; libraryVersion?: string };

export type MarketplaceResult =
  | { action: "skillFolders"; library: SkillFolderLibrary }
  | { action: "skillDetails"; details: SkillFolderDetails }
  | { action: "reviewSkillFolder"; review: SkillFolderReview }
  | { action: "changedSkillFolder" }
  | { action: "list"; pins: MarketplaceInstallation[]; hasProject: boolean; skills: Array<{ name: string; source: "project" | "user" | "bundled" | "marketplace"; versionDirectory?: string }> }
  | { action: "browse"; catalog: MarketplaceBrowse }
  | { action: "review"; review: MarketplaceReview }
  | { action: "file" | "content"; content: string }
  | { action: "changed"; pin: MarketplaceInstallation | null };

export type MarketplaceBridge = (request: MarketplaceRequest) => Promise<MarketplaceResult>;

export type SkillFolderDetails = { name: string; description: string; instructions: string; files: string[]; bytes: number };
export type SkillFolderScope = "global" | "project";
export type SkillFolderEntry = { id: string; name: string; scope: SkillFolderScope | "library"; location: string; origin?: string };
export type SkillFolderLibrary = { context: string; entries: SkillFolderEntry[]; global: string; project: string | null };
export type SkillFolderOperation = "copy" | "move" | "delete";
export type SkillFolderChange = { id: string; context: string; operation: SkillFolderOperation; destination?: SkillFolderScope };
export type SkillFolderReview = { digest: string; files: string[]; bytes: number; from: string; to: string | null };
