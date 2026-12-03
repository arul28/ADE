import type { MarketplaceCatalog, MarketplaceItemPreview } from "../../../ade-cli/src/services/marketplace/marketplaceCatalog";
import type { MarketplaceDestination, MarketplaceInstallation } from "../../../ade-cli/src/services/marketplace/marketplaceInstall";
import type { MarketplaceSource } from "../../../ade-cli/src/services/marketplace/marketplaceGit";

export type { MarketplaceDestination, MarketplaceInstallation };

export const OFFICIAL_MARKETPLACE = "https://github.com/yoink-labs/daex-marketplace";
export const OFFICIAL_MARKETPLACE_REF = "refs/tags/v0.2.0";

export type MarketplaceInputSource = { url: string; ref?: string; folder?: string; privateGithub?: boolean };
export type MarketplaceBrowse = {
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
  | { action: "list" }
  | { action: "browse"; source: MarketplaceInputSource }
  | { action: "review"; source: MarketplaceInputSource; itemId: string; scope: MarketplaceDestination }
  | { action: "apply"; source: MarketplaceInputSource; itemId: string; scope: MarketplaceDestination; reviewId: string }
  | { action: "file"; source: MarketplaceInputSource; itemId: string; revision: string; path: string }
  | { action: "content"; key: string; scope: MarketplaceDestination }
  | { action: "enable" | "disable" | "rollback" | "uninstall"; key: string; scope: MarketplaceDestination; libraryVersion?: string };

export type MarketplaceResult =
  | { action: "list"; pins: MarketplaceInstallation[]; hasProject: boolean; skills: Array<{ name: string; source: "project" | "user" | "bundled" | "marketplace"; versionDirectory?: string }> }
  | { action: "browse"; catalog: MarketplaceBrowse }
  | { action: "review"; review: MarketplaceReview }
  | { action: "file" | "content"; content: string }
  | { action: "changed"; pin: MarketplaceInstallation | null };

export type MarketplaceBridge = (request: MarketplaceRequest) => Promise<MarketplaceResult>;
