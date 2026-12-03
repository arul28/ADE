import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import { BRAND } from "../../../shared/brand";
import { cloudMacOfferOf } from "../../../shared/cloudMac";
import { cloudAccountNow } from "../../state/cloudAccountStore";
import { musicTabAvailable } from "../music/musicTab";

/**
 * The "What's new" catalogue: one entry per feature page. Add an entry when a
 * feature lands, remove it whenever. Nothing here is tied to a release; the
 * pages in the catalogue when a version is cut ship with it.
 *
 * Who sees what (`announcementSeen.ts`):
 * - a page shows by itself for 21 days after its `added` date, then only in
 *   Help › What's new;
 * - a computer never shows the same page twice, wherever it showed first;
 * - at most 2 pages at a time, newest first: after an update (with the
 *   release notes as an "And more" page) or, at most once a week, inside a
 *   project, within the shared unasked budget (`unaskedBudget.ts`). Pages
 *   left over show on a later week.
 *
 * Pages load lazily, so an entry costs nothing until it is shown. A showing
 * that opens by itself waits for its first page's code (`load`): the page's
 * entrance is timed from when it mounts, and after an update it also waits
 * for the logo to land, so a page still loading left the window empty.
 */

export type AnnouncementPageProps = {
  /** Close the whole "What's new" modal (a button that goes somewhere calls this first). */
  close: () => void;
};

export type AnnouncementPageDef = {
  /** Stable id; never reuse one for a different page. */
  id: string;
  /** The day the page was added (YYYY-MM-DD), not the day its feature merged. */
  added: string;
  /** Names the page for assistive tech and the page dots. */
  title: string;
  /** Whether this account on this computer can use it (default: yes). Asked each time, never kept. */
  available?: () => boolean;
  Page: LazyExoticComponent<ComponentType<AnnouncementPageProps>>;
  /** Fetches the page's code ahead of showing it; `Page` then renders without waiting. */
  load: () => Promise<unknown>;
};

type PageModule = { default: ComponentType<AnnouncementPageProps> };

/** One fetch shared by `load` and `Page`, so a page loaded ahead is not fetched again. */
function lazyPage(importPage: () => Promise<PageModule>): Pick<AnnouncementPageDef, "Page" | "load"> {
  let loading: Promise<PageModule> | null = null;
  const load = () => {
    // A failed fetch ahead of time is not kept, so `Page` tries once more when it renders.
    loading ??= importPage().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    return loading;
  };
  return { Page: lazy(load), load };
}

/**
 * Retired ids, never to be reused: a stored "seen" mark for one stays in the
 * account's seen map and matches no page, so it does nothing.
 * - `daex-rename` (the rename page, removed 2026-12-02).
 * - `cto-v2`, `chats-every-machine`, `phone-pull-requests` (replaced 2026-12-03).
 */
export const ANNOUNCEMENT_PAGES: readonly AnnouncementPageDef[] = [
  {
    id: "cloud-mac",
    added: "2026-12-03",
    title: "Your own cloud Mac",
    available: () => cloudMacOfferOf(cloudAccountNow()) !== null,
    ...lazyPage(() => import("./pages/CloudMacAnnouncement")),
  },
  {
    id: "scouts",
    added: "2026-12-03",
    title: BRAND.BOTS_NAME,
    ...lazyPage(() => import("./pages/ScoutsAnnouncement")),
  },
  {
    id: "cloud-iphone",
    added: "2026-12-03",
    title: "An iPhone in the cloud",
    available: () => cloudAccountNow()?.phone?.access === "on",
    ...lazyPage(() => import("./pages/CloudIphoneAnnouncement")),
  },
  {
    id: "free-models",
    added: "2026-12-03",
    title: "Free models",
    available: () => cloudAccountNow()?.freeModels?.available === true,
    ...lazyPage(() => import("./pages/FreeModelsAnnouncement")),
  },
  {
    id: "ade-cloud",
    added: "2026-12-03",
    title: "Free Linux in the cloud",
    ...lazyPage(() => import("./pages/AdeCloudAnnouncement")),
  },
  {
    id: "backup-models",
    added: "2026-12-03",
    title: "Backup models",
    ...lazyPage(() => import("./pages/BackupModelsAnnouncement")),
  },
  {
    id: "across-computers",
    added: "2026-12-03",
    title: "One chat, every computer",
    ...lazyPage(() => import("./pages/AcrossComputersAnnouncement")),
  },
  {
    id: "subagents-any-model",
    added: "2026-12-03",
    title: "Subagents on every provider",
    ...lazyPage(() => import("./pages/SubagentsAnnouncement")),
  },
  {
    id: "integrations-page",
    added: "2026-12-03",
    title: "200+ apps for your agents",
    ...lazyPage(() => import("./pages/IntegrationsAnnouncement")),
  },
  {
    id: "custom-harnesses",
    added: "2026-12-03",
    title: "Custom harnesses",
    ...lazyPage(() => import("./pages/CustomHarnessAnnouncement")),
  },
  {
    id: "manage-provider-accounts",
    added: "2026-12-03",
    title: "All your AI accounts",
    ...lazyPage(() => import("./pages/ProviderAccountsAnnouncement")),
  },
  {
    id: "passwords",
    added: "2026-12-03",
    title: "Passwords & Secrets",
    ...lazyPage(() => import("./pages/PasswordsAnnouncement")),
  },
  {
    id: "daex-mcp",
    added: "2026-12-03",
    title: `${BRAND.NAME} MCP`,
    ...lazyPage(() => import("./pages/DaexMcpAnnouncement")),
  },
  {
    id: "phone-app",
    added: "2026-12-03",
    title: "The iPhone app",
    ...lazyPage(() => import("./pages/PhoneAppAnnouncement")),
  },
  {
    id: "windows-desktop",
    added: "2026-12-03",
    title: "Agents use their own screen",
    ...lazyPage(() => import("./pages/WindowsDesktopAnnouncement")),
  },
  {
    id: "media-comments",
    added: "2026-11-04",
    title: "Comments on screenshots and videos",
    ...lazyPage(() => import("./pages/MediaCommentsAnnouncement")),
  },
  {
    id: "ade-beta",
    added: "2026-11-04",
    title: BRAND.BETA_NAME,
    ...lazyPage(() => import("./pages/BetaAnnouncement")),
  },
  {
    id: "side-chats",
    added: "2026-10-27",
    title: "Side chats",
    ...lazyPage(() => import("./pages/SideChatsAnnouncement")),
  },
  {
    id: "issues",
    added: "2026-10-27",
    title: "Jira, Linear and GitHub issues",
    ...lazyPage(() => import("./pages/IssuesAnnouncement")),
  },
  {
    id: "music",
    added: "2026-10-27",
    title: "Apple Music and Spotify",
    available: musicTabAvailable,
    ...lazyPage(() => import("./pages/MusicAnnouncement")),
  },
  {
    id: "open-any-file",
    added: "2026-10-27",
    title: "Open any file",
    ...lazyPage(() => import("./pages/OpenAnyFileAnnouncement")),
  },
  {
    id: "wallpapers",
    added: "2026-10-27",
    title: "Wallpapers for your screen",
    ...lazyPage(() => import("./pages/WallpapersAnnouncement")),
  },
  {
    id: "iphone-duo",
    added: "2026-10-21",
    title: "iPhone Duo in the simulator",
    ...lazyPage(() => import("./pages/IphoneDuoAnnouncement")),
  },
  {
    id: "phone-simulator-stream",
    added: "2026-10-21",
    title: "The simulator on your iPhone",
    ...lazyPage(() => import("./pages/PhoneSimulatorAnnouncement")),
  },
];
