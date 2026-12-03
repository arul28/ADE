import {
  AppWindow,
  ArrowCounterClockwise,
  ArrowsLeftRight,
  At,
  Bell,
  Binoculars,
  Brain,
  CalendarCheck,
  CalendarDots,
  ChatCenteredText,
  ChatsCircle,
  ClockCounterClockwise,
  Cards,
  Cloud,
  CloudArrowUp,
  CornersOut,
  Crown,
  DesktopTower,
  DeviceMobile,
  DeviceMobileCamera,
  DownloadSimple,
  Eye,
  FileCode,
  FilmStrip,
  Flask,
  FolderSimple,
  Gift,
  GitBranch,
  GitFork,
  GitPullRequest,
  Globe,
  GridFour,
  GridNine,
  HardDrives,
  Key,
  Keyboard,
  Laptop,
  Lightning,
  LinkSimple,
  ListChecks,
  LockKey,
  MagnifyingGlass,
  Microphone,
  Moon,
  MusicNotes,
  PaintBrush,
  Palette,
  PaperPlaneTilt,
  PiggyBank,
  Play,
  Plug,
  Plugs,
  PlugsConnected,
  PresentationChart,
  Robot,
  Screencast,
  ShareNetwork,
  ShieldCheck,
  Sparkle,
  SquaresFour,
  SquareSplitHorizontal,
  StackSimple,
  SteeringWheel,
  TerminalWindow,
  Toolbox,
  UserSwitch,
  UsersThree,
  type Icon,
} from "@phosphor-icons/react";
import { FOUND_FEATURE_IDS, foundAt, type FoundFeatures } from "../../shared/foundFeatures";
import { cloudReferralOf } from "../../shared/adeCloud";
import { cloudMacOfferOf } from "../../shared/cloudMac";
import { cloudAccountNow } from "../state/cloudAccountStore";
import { isMacPlatform, supportsCaptureGesturePlatform } from "../lib/platform";
import type { TipMoment } from "./tipMoments";
import type { ConnectionsPanelTab } from "../lib/connectionsPanel";
import { openConnectionsPanel } from "../lib/connectionsPanel";
import { isWebClientMode } from "../lib/webClientMode";
import { isSettingAvailable, settingsEntryById, settingsRouteFor } from "../components/settings/settingsManifest";
import { musicActions } from "../components/music/musicStore";
import { musicTabAvailable } from "../components/music/musicTab";
import { onDraftPage } from "../components/onboarding/tour/onboardingTourSteps";
import type { GoToDestination } from "../components/onboarding/spotlight/useGoTo";
import {
  anchorSelector,
  settingsCardSelector,
  showSpotlight,
  type SpotlightSpot,
} from "../components/onboarding/spotlight/spotlight";
import adeCloudShot from "../components/onboarding/tips/assets/ade-cloud.webp";
import automationsShot from "../components/onboarding/tips/assets/automations.webp";
import awakeShot from "../components/onboarding/tips/assets/awake.webp";
import betaShot from "../components/onboarding/tips/assets/beta-track.webp";
import cloudIphoneShot from "../components/onboarding/tips/assets/cloud-iphone.webp";
import cloudMacShot from "../components/onboarding/tips/assets/cloud-mac.webp";
import commentsShot from "../components/onboarding/tips/assets/comments.webp";
import ctoShot from "../components/onboarding/tips/assets/cto.webp";
import filesShot from "../components/onboarding/tips/assets/files.webp";
import freeModelsShot from "../components/onboarding/tips/assets/free-models.webp";
import gridShot from "../components/onboarding/tips/assets/grid.webp";
import historyShot from "../components/onboarding/tips/assets/history.webp";
import importShot from "../components/onboarding/tips/assets/import.webp";
import integrationsShot from "../components/onboarding/tips/assets/integrations.webp";
import iosSimulatorShot from "../components/onboarding/tips/assets/ios-simulator.webp";
import issuesShot from "../components/onboarding/tips/assets/issues.webp";
import keyboardShot from "../components/onboarding/tips/assets/keyboard.webp";
import lanesShot from "../components/onboarding/tips/assets/lanes.webp";
import machinesShot from "../components/onboarding/tips/assets/machines.webp";
import mcpShot from "../components/onboarding/tips/assets/mcp.webp";
import musicShot from "../components/onboarding/tips/assets/music.webp";
import phoneShot from "../components/onboarding/tips/assets/phone.webp";
import privateDesktopShot from "../components/onboarding/tips/assets/private-desktop.webp";
import proofShot from "../components/onboarding/tips/assets/proof.webp";
import prsShot from "../components/onboarding/tips/assets/prs.webp";
import quickSlotsShot from "../components/onboarding/tips/assets/quick-slots.webp";
import secretsShot from "../components/onboarding/tips/assets/secrets.webp";
import shareLaneShot from "../components/onboarding/tips/assets/share-lane.webp";
import sideChatShot from "../components/onboarding/tips/assets/side-chat.webp";
import signInOnceShot from "../components/onboarding/tips/assets/sign-in-once.webp";
import subagentsShot from "../components/onboarding/tips/assets/subagents.webp";
import themesShot from "../components/onboarding/tips/assets/themes.webp";
import widgetsShot from "../components/onboarding/tips/assets/widgets.webp";
import { BRAND } from "../../shared/brand";

/**
 * ADE Tips: the things worth knowing about ADE, browsable from the help menu
 * and the home screen, never pushed. Tier 2 of onboarding (tier 1 is the
 * first-run flow, tier 3 the situational suggestions in
 * `adeTipsSuggestions.ts`, which land here when the user says "Not now").
 *
 * Each tip is one plain sentence: what it is and why you would want it. Its
 * "Try it" takes the user to the place it lives (a page of the open project,
 * a Settings card, a new chat, Home, the Connections panel) and rings the
 * control there with one line on what to do (`spotlight/`). A tip whose
 * surface lives inside a chat (rewind, comments) rings the chats list and
 * says how to get there; nothing guesses at a chat for them.
 *
 * ADE Tips lays each group out as a wall of tiles (`TipTileSize`).
 */

export type AdeTipGroupId = "free" | "agents" | "brain" | "machines" | "integrations" | "git" | "yours" | "safety";

export type AdeTipGroup = {
  id: AdeTipGroupId;
  label: string;
  /** One line under the group's name. */
  blurb: string;
  icon: Icon;
  /** The group's colour: its chip and its tips' glyphs. Read on dark and light pages. */
  hue: string;
};

export const ADE_TIP_GROUPS: readonly AdeTipGroup[] = [
  { id: "free", label: `Free with ${BRAND.NAME}`, blurb: "Models, computers and an iPhone for your agents, on us.", icon: Gift, hue: "#10b981" },
  { id: "agents", label: "Agents", blurb: "What your agents can do, and how to steer them.", icon: Robot, hue: "#8b5cf6" },
  { id: "brain", label: "Project brain", blurb: "A lead for each project, and work that runs while you're away.", icon: Brain, hue: "#f59e0b" },
  { id: "machines", label: "Machines", blurb: "Every computer you own, and your phone, from one window.", icon: Laptop, hue: "#0ea5e9" },
  { id: "integrations", label: "Integrations", blurb: "Your apps, your issues and your other AI tools.", icon: PlugsConnected, hue: "#22c55e" },
  { id: "git", label: "Git", blurb: `Lanes, files, pull requests and history, without leaving ${BRAND.NAME}.`, icon: GitBranch, hue: "#f0643c" },
  { id: "yours", label: "Make it yours", blurb: "Home, themes, music and how Work is laid out.", icon: PaintBrush, hue: "#ec4899" },
  { id: "safety", label: "Safety", blurb: "Keys kept out of chats, proof of the work, and a screen of their own.", icon: ShieldCheck, hue: "#14b8a6" },
];

export type AdeTipPlace =
  /** Home, a new chat, or a page of the open project (Settings cards included). */
  | { kind: "go"; to: GoToDestination }
  /** The top bar's Connections panel, on one of its tabs. Desktop only. */
  | { kind: "connections"; tab: ConnectionsPanelTab }
  /** The Music tab. Desktop only. */
  | { kind: "music" }
  /** Work with a chat open: the one already open, else the newest in the list. */
  | { kind: "chat" };

export type AdeTipAction = {
  place: AdeTipPlace;
  /** What to ring once there, best first; the first on screen wins. */
  spots: readonly SpotlightSpot[];
  /** Settings card the place is, for availability (`isSettingAvailable`). */
  settingId?: string;
};

/**
 * How a tip sits on its group's wall in ADE Tips, after the group's own tile
 * (2×1): a `screen` tile (2×2) carries a screenshot of the real app (`shot`,
 * which its tip card shows too); `wide` is 2×1, and can carry a `shot` at its
 * right edge; `small` is 1×1. `ADE_TIPS`
 * lists each group's tips in wall order.
 *
 * The sizes are chosen so every group packs with no holes in both of the
 * dialog's grids: four columns (cells add up to a multiple of four and the
 * order fills each row) and two (an even number of small tiles). Change a
 * size or the order, recount.
 *
 * Screenshots are the real app with mock data: the landing page's wall
 * (`apps/web/public/images/home/wall`) plus a few taken from the browser
 * preview. Vite hashes them; tiles load them lazily, only for the group on
 * screen.
 */
type TipTileSize = "screen" | "wide" | "small";

type TipShot = { src: string; alt: string };

type AdeTipEntry = {
  id: string;
  group: AdeTipGroupId;
  title: string;
  /** One sentence: what it is and why you would want it. */
  sentence: string;
  icon: Icon;
  action?: AdeTipAction;
  /** `false`: stays in ADE Tips, but is never offered unasked as a corner card (`tipOfferedAsCard`). */
  card?: false;
  /**
   * Needs a desktop, so ADE Web never offers it as a corner card. Only for
   * tips whose action `tipActionAvailable` does not already rule out on the
   * web (Connections, Music and web-hidden Settings cards are ruled out there).
   */
  desktopOnly?: true;
  /** Whether a corner card may offer it to this account on this computer now. ADE Tips lists it either way. */
  offer?: () => boolean;
} & ({ size: "screen"; shot: TipShot } | { size: Extract<TipTileSize, "wide">; shot?: TipShot } | { size: Extract<TipTileSize, "small">; shot?: undefined });

type AdeTipId = (typeof TIP_LIST)[number]["id"];

export type AdeTip = AdeTipEntry & { id: AdeTipId };

const spot = (anchor: string, label: string): SpotlightSpot => ({ selector: anchorSelector(anchor), label });
const at = (selector: string, label: string): SpotlightSpot => ({ selector, label });

/** A page of the open project, ringing `spots` there. */
const page = (to: `/${string}`, ...spots: SpotlightSpot[]): AdeTipAction => ({ place: { kind: "go", to }, spots });
/** A fresh new chat, ringing `spots` on it. */
const draft = (...spots: SpotlightSpot[]): AdeTipAction => ({ place: { kind: "go", to: "draft" }, spots });
/** A Settings card, ringed with `label`. */
function setting(entryId: string, label: string): AdeTipAction {
  const anchor = settingsEntryById(entryId)?.anchor;
  return {
    place: { kind: "go", to: settingsRouteFor(entryId) as `/${string}` },
    spots: anchor ? [at(settingsCardSelector(anchor), label)] : [],
    settingId: entryId,
  };
}
const connections = (tab: ConnectionsPanelTab, label: string): AdeTipAction => ({
  place: { kind: "connections", tab },
  spots: [spot(`connections-${tab}`, label)],
});

/** For tips that live inside a chat: the open chat's control if there is one, else a chat to open. */
const inAChat = (rowLabel: string, emptyLabel: string, ...openChatSpots: SpotlightSpot[]): AdeTipAction =>
  page("/work", ...openChatSpots, spot("session-row", rowLabel), spot("session-list", emptyLabel));

const FIRST_CHAT = "Start a chat first; it shows here.";

/** The composer of a chat that already has a conversation; a new chat's composer does not count. */
const inChatComposer = (label: string): SpotlightSpot =>
  at(`body:has([data-chat-user-message-card]) ${anchorSelector("composer")}`, label);

/**
 * For tips that live on a message: open a chat, then ring `messageSpot` in
 * it, or the chat itself with `noMessageLabel` when it has no such message.
 * `runTipAction` drops the second spot when it opened a chat and the third
 * when it did not.
 */
const inOpenChat = (messageSpot: SpotlightSpot, noMessageLabel: string): AdeTipAction => ({
  place: { kind: "chat" },
  spots: [messageSpot, at("[data-chat-message-list-root]", noMessageLabel), spot("session-list", FIRST_CHAT)],
});

const TIP_LIST = [
  // Free with DAEX
  {
    id: "ade-cloud", group: "free", icon: CloudArrowUp, title: BRAND.CLOUD_NAME,
    size: "screen", shot: { src: adeCloudShot, alt: `A new chat set to run on ${BRAND.CLOUD_NAME}, with the sizes its computer can be` },
    sentence: "Your account comes with its own cloud computers. Agents work there while yours sleeps.",
    action: {
      ...draft(
        spot("run-on", `Pick ${BRAND.CLOUD_NAME} here. The chat's lane gets its own cloud computer.`),
        spot("lane-picker", `Pick ${BRAND.CLOUD_NAME} in Run on, beside the lane. The chat's lane gets its own cloud computer.`),
      ),
      // Hidden only while signed out.
      settingId: "integrations.ade-cloud",
    },
  },
  {
    id: "free-models", group: "free", icon: Sparkle, title: `${BRAND.NAME} Free Models`,
    size: "screen", shot: { src: freeModelsShot, alt: "The Free page of the model picker" },
    sentence: "Chat with capable models without an AI account or a key. Ads pay for them, in the US and Canada.",
    offer: () => cloudAccountNow()?.freeModels?.available === true,
    action: draft(spot("composer-controls", "Open the model picker. The free models are on its Free page.")),
  },
  {
    id: "cloud-iphone", group: "free", icon: DeviceMobileCamera, title: "An iPhone in the cloud", size: "wide",
    shot: { src: cloudIphoneShot, alt: "An app running on a cloud iPhone" },
    sentence: "Run your iPhone app on a simulator from any computer. No Mac needed.",
    offer: () => !isMacPlatform() && cloudAccountNow()?.phone?.access === "on",
    action: inAChat(
      "Open a chat, then Tools: Apple Development runs your app on a cloud iPhone.",
      "Start a chat; Apple Development in its Tools runs your app on a cloud iPhone.",
      spot("tools-pane", "Open Apple Development here to run your app on a cloud iPhone."),
      spot("tools-toggle", "Open Tools, then Apple Development, to run your app on a cloud iPhone."),
    ),
  },
  {
    id: "cloud-mac", group: "free", icon: Laptop, title: "A Mac in the cloud", size: "wide",
    shot: { src: cloudMacShot, alt: "The choice of a Mac for a new chat, with its price in credits" },
    sentence: `Build Apple apps with Xcode on a ${BRAND.CLOUD_NAME} Mac, paid for by your monthly credits.`,
    offer: () => !isMacPlatform() && cloudMacOfferOf(cloudAccountNow()) !== null,
    action: {
      ...draft(
        spot("run-on", `Pick ${BRAND.CLOUD_NAME} here, then Mac.`),
        spot("lane-picker", `Pick ${BRAND.CLOUD_NAME} in Run on, then Mac.`),
      ),
      settingId: "integrations.ade-cloud",
    },
  },
  {
    id: "invite", group: "free", icon: Gift, title: "Invite a friend", size: "wide",
    sentence: `You both get extra ${BRAND.CLOUD_NAME} credits when their first chat runs there.`,
    offer: () => cloudReferralOf(cloudAccountNow()) !== null,
    action: {
      ...setting("ade-cloud.invite", "Copy your link and send it to a friend."),
      spots: [at("#cloud-invite", "Copy your link and send it to a friend.")],
    },
  },

  // Agents
  {
    id: "import-chats", group: "agents", icon: DownloadSimple, title: "Import your chats",
    size: "screen", shot: { src: importShot, alt: "The import window: past Claude Code, Codex, Cursor and other chats on this computer" },
    sentence: `Bring in past chats from Claude Code, Codex, Cursor and more, and keep going in ${BRAND.NAME}.`,
    action: draft(
      spot("import-pill", "Import past chats from Claude Code, Codex, Cursor and more."),
      spot("import-button", "Import past chats from Claude Code, Codex, Cursor and more."),
    ),
  },
  {
    id: "at-menu", group: "agents", icon: At, title: "Subagents on any model",
    size: "screen", shot: { src: subagentsShot, alt: "A message asking GPT-6 Luna, Claude Haiku and Grok for one job each, and the three subagents it started" },
    sentence: "Type @ to pick any model, from any provider, at the effort you want. It runs as a subagent and reports back.",
    action: draft(spot("composer", "Type @ and a model's name to give part of the task to a subagent on it. Pick as many as you like.")),
  },
  {
    id: "chat-tools", group: "agents", icon: Toolbox, title: "Chat tools", size: "wide",
    sentence: `Agents can use the ${BRAND.NAME} browser, drive your app and run ${BRAND.NAME} itself, so they can check their own work.`,
    action: inAChat(
      "Open a chat, then its Tools: the browser and app controls agents use too.",
      "Start a chat; its Tools pane holds the browser and app controls agents use.",
      spot("tools-pane", "This chat's tools. Agents use the same browser and app controls."),
      spot("tools-toggle", "Open Tools: the browser and app controls agents use too."),
    ),
  },
  {
    id: "cli-chats", group: "agents", icon: TerminalWindow, title: "CLI chats", size: "wide",
    sentence: "Run an agent's own CLI and it works like a chat: a row with its status, and an input box where @ mentions work.",
    action: draft(spot("draft-mode-switch", "Pick CLI to run an agent in its own terminal interface.")),
  },
  {
    id: "comments", group: "agents", icon: ChatCenteredText, title: "Comments on replies",
    size: "screen", shot: { src: commentsShot, alt: "A comment typed on a screenshot an agent posted: make the yellow button green" },
    sentence: "Comment on any part of a reply, an image or a video, then send your comments to the chat.",
    action: inOpenChat(
      at("[data-thread-comment-key]", "Select a few words in this reply, then pick Comment."),
      "This chat has no reply yet. In a chat with one, select a few words of the reply and pick Comment.",
    ),
  },
  {
    id: "handoff", group: "agents", icon: ArrowsLeftRight, title: "Hand off a chat", size: "small",
    sentence: "Move a chat to another model or machine and keep everything it knows.",
    action: inAChat("Right-click a chat and pick Hand off.", FIRST_CHAT),
  },
  {
    id: "rewind", group: "agents", icon: ClockCounterClockwise, title: "Rewind files", size: "small",
    sentence: "Undo an agent's file edits back to any message in the chat.",
    action: inOpenChat(
      at("[data-chat-user-message-card]", "Hover your message: after a turn that changed files, the ↶ button in its corner puts them back."),
      "Hover one of your messages: after a turn that changed files, ↶ in its corner puts them back.",
    ),
  },
  {
    id: "scenes", group: "agents", icon: PresentationChart, title: "Scenes", size: "small",
    sentence: "Agents can answer with live charts, views and small forms right in the chat.",
    action: draft(spot("composer", "Ask for a chart, a table or a small form; the agent can answer with a live scene.")),
  },
  {
    id: "voice", group: "agents", icon: Microphone, title: "Voice", size: "small",
    sentence: "Dictate a prompt, or talk with an agent out loud.",
    action: setting("chat.voice-conversations", "Turn voice on here, then talk from any chat's composer."),
  },
  {
    id: "side-chats", group: "agents", icon: ChatsCircle, title: "Side chats",
    size: "screen", shot: { src: sideChatShot, alt: "A question in a side chat, and the note it sent to the main chat" },
    sentence: "Type /side to ask a quick question in a read-only side chat that already knows the conversation.",
    action: inOpenChat(
      inChatComposer("Type /side and your question. The side chat knows this conversation and changes nothing."),
      "Once this chat has a conversation, type /side and your question here.",
    ),
  },
  {
    id: "steer", group: "agents", icon: SteeringWheel, title: "Steer a running turn", size: "small",
    sentence: "Type while an agent works to steer it, or change its effort mid-turn.",
    action: inOpenChat(
      inChatComposer("While the agent works, type here to steer it. The effort chip changes its effort mid-turn."),
      "Once this chat's agent is working, type here to steer it.",
    ),
  },
  {
    id: "terminal-watch", group: "agents", icon: Binoculars, title: "Terminal watch", size: "small",
    sentence: "An agent can watch a terminal and wake up when it prints something new.",
    action: draft(spot("composer", "Ask the agent to watch a terminal, like your dev server. It wakes up when something new prints.")),
  },
  {
    id: "run-code-block", group: "agents", icon: Play, title: "Run a code block", size: "small",
    sentence: "Run a shell block from a reply in a new terminal, then send what it printed back to the agent.",
    action: inOpenChat(
      at("[data-chat-message-list-root] pre", "Hover a shell code block and press Run. When it ends, send its output back from under the block."),
      "When a reply has a shell code block, hover it and press Run.",
    ),
  },
  {
    id: "backup-models", group: "agents", icon: LinkSimple, title: "Backup models", size: "wide",
    sentence: "Give a chat a list of backup models. When one hits its usage limit, the chat carries on with the next.",
    action: inAChat("Right-click a chat and pick Fallback chain.", FIRST_CHAT),
  },
  {
    id: "parallel-models", group: "agents", icon: SquareSplitHorizontal, title: "One prompt, several models", size: "wide",
    sentence: "Send the same prompt to several models at once, each in its own lane, and keep the best answer.",
    action: draft(spot("composer-more", "Open this menu and pick Parallel models.")),
  },
  {
    id: "another-account", group: "agents", icon: UserSwitch, title: "Continue on another account", size: "small",
    sentence: "When a Claude or Codex account hits its limit, the same chat can continue on another.",
    action: setting("agents.providers", "Open a provider and add a second account. A chat that hits its limit can continue on it."),
  },
  {
    // Keeps its first id, so a "done" stored before Android joined it still holds.
    id: "ios-simulator", group: "agents", icon: DeviceMobileCamera, title: "Phone simulators", size: "wide",
    shot: { src: iosSimulatorShot, alt: "iPhone Duo in the simulator, half open" },
    sentence: `Run your app on an Android emulator or an iPhone simulator inside ${BRAND.NAME}.`,
    desktopOnly: true,
    action: inAChat(
      "Open a chat, then Tools: Apple Development and Android Development run your app.",
      "Start a chat; its Tools pane has Apple Development and Android Development.",
      spot("tools-pane", "Open Apple Development or Android Development here to run your app."),
      spot("tools-toggle", "Open Tools, then Apple Development or Android Development, to run your app."),
    ),
  },
  {
    id: "custom-provider", group: "agents", icon: ArrowsLeftRight, title: "Any harness on your plan", size: "wide",
    sentence: "Run the agent you like on a plan or key you already pay for, with the sign-ins you already have.",
    action: setting("agents.harnesses", "Pick a harness and a model you already pay for. It shows up in every model picker."),
  },
  {
    id: "startup-context", group: "agents", icon: Brain, title: "Understand startup context", size: "wide",
    sentence: "See what goes into your agent's context when a new chat starts, and where to change it.",
    card: false,
    action: setting("agents.providers", "Open a provider's settings on this computer to see its initial context and where each item is configured."),
  },

  // Project brain
  {
    id: "cto", group: "brain", icon: Crown, title: "CTO",
    size: "screen", shot: { src: ctoShot, alt: "The CTO" },
    sentence: `One CTO for each project. It remembers what you tell it, runs work on a schedule, and lives on any of your computers, or on ${BRAND.CLOUD_NAME} with a paid plan.`,
    action: page(
      "/cto",
      spot("composer", "Tell your CTO something to remember, or give it something to do every morning."),
      spot("cto-home", "Pick where your CTO lives first, then tell it something to remember."),
    ),
  },
  {
    id: "automations", group: "brain", icon: Lightning, title: "Automations",
    size: "screen", shot: { src: automationsShot, alt: "An automation template: run an agent every weekday morning" },
    sentence: "Run an agent on a schedule or when a PR, issue or webhook fires. Start with a template.",
    action: page("/automations", at('[data-tour="automations.createTrigger"]', "Create one: a schedule, a PR, an issue or a webhook starts an agent.")),
  },
  {
    id: "scheduled-sends", group: "brain", icon: CalendarCheck, title: "Scheduled sends", size: "wide",
    sentence: `Write a message now and let ${BRAND.NAME} send it later, from the composer's send menu.`,
    action: draft(
      spot("composer-send-menu", "Write your message, then pick Scheduled send from this menu."),
      spot("composer", "Write your message, then open the send menu beside Send."),
    ),
  },

  // Machines
  {
    id: "connect-machine", group: "machines", icon: DesktopTower, title: "Connect another computer",
    size: "screen", shot: { src: machinesShot, alt: `The Connections panel: three connected computers, one not reachable right now, and ${BRAND.CLOUD_NAME}` },
    sentence: "One project tab shows every computer's work. Connect a computer to drive its lanes and chats from here.",
    action: connections("machines", "Your computers. Connect one to drive its lanes and chats from here."),
  },
  {
    id: "sign-in-once", group: "machines", icon: Key, title: "Sign in once",
    size: "screen", shot: { src: signInOnceShot, alt: `Providers on ${BRAND.CLOUD_NAME}: Codex, Cursor, Droid, Copilot and Pi, each signed in from MacBook or Mac Studio` },
    // Only what `providerLoginCarry.ts` carries: Claude's own login and Muse's never travel.
    sentence: `Sign in to an agent once, and your other computers and ${BRAND.CLOUD_NAME} have it too. Claude and Muse are the exceptions.`,
    action: setting("agents.providers", `Sign in to a provider here. Open ${BRAND.CLOUD_NAME} below the list to see where each sign-in came from.`),
  },
  {
    id: "keep-awake", group: "machines", icon: Moon, title: "Keep awake",
    size: "screen", shot: { src: awakeShot, alt: "The keep awake choices: while I'm away, or even with the lid closed" },
    sentence: "Keep this computer awake so agents keep working while you are away.",
    action: setting("general.keep-awake", "Keep this computer awake while agents work."),
  },
  {
    id: "phone", group: "machines", icon: DeviceMobile, title: `${BRAND.NAME} on your phone`, size: "wide",
    shot: { src: phoneShot, alt: `A pull request open in the ${BRAND.NAME} iPhone app` },
    sentence: `Start, follow and answer chats from your iPhone. With ${BRAND.CLOUD_NAME}, your computer can be off.`,
    action: connections("mobile", "Pair the iPhone app here."),
  },
  {
    id: "simulator-on-phone", group: "machines", icon: Screencast, title: "Simulator on your phone", size: "wide",
    sentence: "Stream the simulator to your iPhone and tap it like a real phone.",
    action: connections("mobile", "Pair your iPhone here. Then it can stream the simulator and drive it by touch."),
  },
  {
    id: "web-app", group: "machines", icon: Globe, title: "The web app", size: "wide",
    sentence: "Control every machine and agent from a browser, the same way as here.",
    action: connections("web", `Open ${BRAND.NAME} in your browser from here, and sign in with your ${BRAND.NAME} account.`),
  },
  {
    id: "other-machine-commands", group: "machines", icon: ShareNetwork, title: "Work on another machine", size: "wide",
    sentence: "From one chat, an agent can run commands and simulators on your other computers.",
    action: draft(spot("composer", "Ask the agent to run a command or a simulator on one of your other computers.")),
  },
  {
    id: "beta-track", group: "machines", icon: Flask, title: "Beta track", size: "wide",
    shot: { src: betaShot, alt: "The Beta update track: new builds every few hours" },
    sentence: "Get new features first. Beta gets a new build every few hours.",
    card: false,
    action: setting("general.update-track", "Switch to Beta to get new features first."),
  },
  {
    id: "headless", group: "machines", icon: HardDrives, title: "Headless brain", size: "wide",
    sentence: `Run ${BRAND.NAME} on a server with no screen; once it signs in it joins your other machines.`,
    card: false,
    action: connections("machines", `A server running ${BRAND.NAME} headless shows up here once it signs in.`),
  },
  {
    id: "notifications", group: "machines", icon: Bell, title: "Notifications", size: "wide",
    sentence: "Choose what reaches you, for each project, computer and phone.",
    action: setting("notifications.events", "Pick what reaches you, here and on your phone."),
  },

  // Integrations
  {
    id: "issues", group: "integrations", icon: ListChecks, title: "Linear, GitHub and Jira issues",
    size: "screen", shot: { src: issuesShot, alt: "Linear and GitHub in Settings, Integrations" },
    sentence: "Connect your tracker and start a chat straight from an issue.",
    action: setting("integrations.linear", "Connect Linear here. GitHub and Jira are under All integrations."),
  },
  {
    id: "connect-apps", group: "integrations", icon: SquaresFour, title: "Connect your apps",
    size: "screen", shot: { src: integrationsShot, alt: "Settings, Integrations: GitHub and Gmail connected, and a Connect button beside Google Drive" },
    sentence: "Connect Gmail, Slack, Notion and dozens more once, and every agent can use them.",
    action: setting("integrations.apps", "Pick an app and connect it. Every agent can use it."),
  },
  {
    id: "mcp-once", group: "integrations", icon: Plugs, title: "One MCP setup for every agent",
    size: "screen", shot: { src: mcpShot, alt: "Settings, MCP servers found on this computer, ready to import" },
    sentence: `Add an MCP server once, or import one you already have. Every ${BRAND.NAME} agent gets it, on every computer.`,
    action: setting("mcp.servers", "Add a server, or import one this computer has. Every agent gets it."),
  },
  {
    id: "connect-cards", group: "integrations", icon: Cards, title: "Connect from the chat", size: "wide",
    sentence: "When an agent needs GitHub, Linear or an MCP server, it asks with a card in the chat you fill in once.",
    action: draft(spot("composer", "Ask the agent to set up GitHub, Linear or an MCP server; it asks with a card here.")),
  },
  {
    id: "cloud-agents", group: "integrations", icon: Cloud, title: "Cursor and Devin cloud agents", size: "wide",
    sentence: "Once Cursor or Devin is connected, their cloud agents show in the top bar for this project.",
    action: setting("agents.providers", "Connect Cursor or Devin here."),
  },
  {
    id: "ade-mcp", group: "integrations", icon: Plug, title: `${BRAND.NAME} MCP`, size: "wide",
    sentence: `Let ChatGPT, Claude and other AI apps start and follow your chats, and see their screenshots.`,
    action: setting("ade-mcp.server", `Let other AI apps use ${BRAND.NAME} on your computers.`),
  },

  // Git
  {
    id: "lanes", group: "git", icon: GitFork, title: "Lanes",
    size: "screen", shot: { src: lanesShot, alt: "A lane: its branch, 3 commits ahead of main, its pull request and the chat that made it" },
    sentence: "Each piece of work gets its own worktree and branch, so agents never step on each other.",
    action: page("/lanes", at('[data-tour="lanes.newLane"]', "New lane: a worktree on its own branch, for one piece of work.")),
  },
  {
    id: "prs", group: "git", icon: GitPullRequest, title: "Pull requests",
    size: "screen", shot: { src: prsShot, alt: "A pull request that is up to date, with its checks passing, ready to merge" },
    sentence: "Checks, reviews and merges for this project, without opening GitHub.",
    action: page("/prs", at('[data-tour="prs.list"]', "Every PR in this project, with its checks and reviews.")),
  },
  {
    id: "history", group: "git", icon: GitBranch, title: "History graph",
    size: "screen", shot: { src: historyShot, alt: "The history graph, with a commit on each row" },
    sentence: "Every branch and commit in this project, drawn as one graph.",
    action: page(
      "/history",
      spot("history-graph", "Every branch and commit in this project, as one graph."),
      at('[data-tour="history.entries"]', "Everything that happened in this project, newest first."),
      spot("history-lane-picker", "Pick a lane to draw its branches and commits."),
    ),
  },
  {
    id: "files", group: "git", icon: FileCode, title: "Files",
    size: "screen", shot: { src: filesShot, alt: "A Word document open in the file editor" },
    sentence: "Edit every lane's files with a diff for each change; Word, Excel, PowerPoint and diagrams open the way they look.",
    action: page("/files", at('[data-tour="files.fileTree"]', "This lane's files. Open one to edit it and see its diff.")),
  },
  {
    id: "share-lane", group: "git", icon: UsersThree, title: "Share a lane",
    size: "screen", shot: { src: shareLaneShot, alt: "Two people writing to the same agent" },
    sentence: "Invite someone to one lane. They work in its real chats on your computer, and their messages are marked as theirs.",
    action: {
      ...page(
        "/lanes",
        at('[data-tour="lanes.laneTab"]', "Right-click this lane and pick Share lane."),
        at('[data-tour="lanes.newLane"]', "Make a lane first, then right-click it and pick Share lane. The main checkout can't be shared."),
      ),
      // Sharing is desktop only: the web has no channel for the owner's share actions (Settings › Sharing hides there).
      settingId: "sharing.by-me",
    },
  },
  {
    id: "pr-watch", group: "git", icon: Eye, title: "PR watch", size: "wide",
    sentence: "A chat can watch its PR and wake up on new reviews and failed checks.",
    action: inAChat("Open a chat that made a PR: Watch sits beside the PR in its header.", FIRST_CHAT),
  },
  {
    id: "stacked-prs", group: "git", icon: StackSimple, title: "Stacked PRs", size: "wide",
    sentence: "Build PRs on top of each other, and merge them in order.",
    action: page(
      "/prs",
      at('[data-tour="prs.createBtn"]', "Create a PR and pick another lane's branch as its base to stack it."),
      at('[data-tour="prs.list"]', "Stacked PRs show here, each on the branch below it."),
    ),
  },
  {
    id: "deep-links", group: "git", icon: LinkSimple, title: "Deep links", size: "wide",
    sentence: `Share a link to a chat, file or PR; it opens right there in ${BRAND.NAME}, on the machine it lives on.`,
    action: inAChat("Right-click a chat to copy its deep link.", FIRST_CHAT),
  },

  // Make it yours
  {
    id: "home-widgets", group: "yours", icon: SquaresFour, title: "Home screen widgets",
    size: "screen", shot: { src: widgetsShot, alt: "The contributions widget on the home page" },
    sentence: "Pick the widgets on your home screen, their sizes and their order.",
    action: { place: { kind: "go", to: "home" }, spots: [spot("home-customize", "Customize: add, move and resize widgets.")] },
  },
  {
    id: "themes", group: "yours", icon: Palette, title: "Themes and backgrounds",
    size: "screen", shot: { src: themesShot, alt: "Appearance settings: the theme gallery" },
    sentence: `Choose a theme, your own colours and fonts, and a picture behind ${BRAND.NAME}, or shuffle pictures sized for your screen.`,
    action: setting("appearance.theme", "Pick a theme. Your own colours, fonts and backgrounds are further down."),
  },
  {
    id: "grid-view", group: "yours", icon: GridFour, title: "Grid view",
    size: "screen", shot: { src: gridShot, alt: "Four chats at once in the grid view" },
    sentence: "Watch several chats work side by side in Work.",
    action: page("/work", spot("work-focus", "Turn on Focus, then its grid button shows every unsettled chat that isn't working, side by side.")),
  },
  {
    id: "music", group: "yours", icon: MusicNotes, title: "Music", size: "wide",
    shot: { src: musicShot, alt: "Two albums in the Music tab" },
    sentence: `Play, pause and skip what you are listening to without leaving ${BRAND.NAME}.`,
    card: false,
    action: {
      place: { kind: "music" },
      spots: [
        spot("music-player", "Play, pause and skip here, or from the top bar."),
        spot("music-connect", "Connect your music app, then play it from here or the top bar."),
        spot("music-setup", "Set up your music app here first."),
        spot("music-page", "Connect your music app, then play it from here or the top bar."),
      ],
    },
  },
  {
    id: "keyboard", group: "yours", icon: Keyboard, title: "Your own shortcuts", size: "wide",
    shot: { src: keyboardShot, alt: "Two keyboard shortcuts: Ctrl K, and Ctrl Shift B" },
    sentence: "Rebind any shortcut in Settings, Keyboard. They are saved for this computer, in every project.",
    card: false,
    desktopOnly: true,
    action: setting("keyboard.shortcuts", "Click a shortcut, then press the keys you want."),
  },
  {
    id: "quick-slots", group: "yours", icon: GridNine, title: "Quick slots", size: "wide",
    shot: { src: quickSlotsShot, alt: "Quick slots: hold Ctrl and Shift, then tap a digit" },
    sentence: "Put nine actions or models on one key plus a digit.",
    card: false,
    desktopOnly: true,
    action: setting("keyboard.quick-slots", "Fill a slot with an action or a model, then press the leader key and its digit."),
  },
  {
    id: "search", group: "yours", icon: MagnifyingGlass, title: "Search everything", size: "wide",
    sentence: "Find any chat, pull request, file or setting from one box.",
    action: page("/work", spot("search", "Search everything from here.")),
  },
  {
    id: "quick-prompt", group: "yours", icon: PaperPlaneTilt, title: "Quick prompt", size: "wide",
    sentence: "Press a key in any app and start a chat right there.",
    desktopOnly: true,
    action: setting("keyboard.quick-prompt", "Turn it on here and pick its keys."),
  },
  {
    id: "capture-gesture", group: "yours", icon: CornersOut, title: "Show your CTO the screen", size: "wide",
    sentence: "Press two keys in any app to send what is on your screen to your CTO.",
    desktopOnly: true,
    offer: supportsCaptureGesturePlatform,
    action: setting("general.capture-gesture", "Turn it on here and see which keys to press."),
  },
  {
    id: "your-month", group: "yours", icon: CalendarDots, title: "Your month", size: "wide",
    sentence: "See your active days, pull requests and tokens for the month, and share them as a picture.",
    action: { ...setting("stats.usage", ""), spots: [at(".usage-month", "Your month. Once you've worked a few days, share it as a picture.")] },
  },
  {
    id: "move-project", group: "yours", icon: FolderSimple, title: "Rename or move a project", size: "wide",
    sentence: "Rename a project, or move its folder, without breaking its chats and lanes.",
    card: false,
    action: { place: { kind: "go", to: "home" }, spots: [spot("project-row", "Right-click a project to rename or move it.")] },
  },

  // Safety
  {
    id: "proof", group: "safety", icon: FilmStrip, title: "Proof",
    size: "screen", shot: { src: proofShot, alt: "An agent's reply with the screenshot it filed as proof" },
    sentence: "Agents file screenshots and videos of what they did, next to the chat.",
    action: inAChat(
      "Open a chat: what its agent files as proof is in the progress drawer in its header.",
      FIRST_CHAT,
      spot("chat-actions", "This chat's progress: screenshots and videos its agent filed as proof."),
    ),
  },
  {
    id: "secrets", group: "safety", icon: LockKey, title: "Passwords & Secrets",
    size: "screen", shot: { src: secretsShot, alt: "A saved GitHub login with its live 2FA code" },
    sentence: "Logins, 2FA codes, passkeys and API keys, encrypted on your account. Agents use them without seeing them.",
    action: setting("passwords.logins", "Add a login or a key here. Agents use them without seeing them."),
  },
  {
    id: "private-desktop", group: "safety", icon: AppWindow, title: "A private desktop for agents", size: "wide",
    shot: { src: privateDesktopShot, alt: "A screenshot of an agent's private Windows desktop, posted in the chat" },
    sentence: "Agents drive apps on their own Mac, Windows or Linux screen, so yours stays free.",
    desktopOnly: true,
    action: inAChat(
      "Open a chat, then its Tools: agents get a desktop of their own there.",
      "Start a chat; its Tools pane gives agents a desktop of their own.",
      spot("tools-pane", "Agents get a desktop of their own here, so your screen stays free."),
      spot("tools-toggle", "Open Tools: agents get a desktop of their own there."),
    ),
  },
  {
    id: "recently-deleted", group: "safety", icon: ArrowCounterClockwise, title: "Recently deleted chats", size: "wide",
    sentence: "Reopen a chat you deleted, with its whole history.",
    action: setting("storage.recentlyDeleted", "Open a deleted chat to read it, or press Reopen to bring it back."),
  },
  {
    id: "spend-cap", group: "safety", icon: PiggyBank, title: "Spend cap", size: "wide",
    sentence: "Set how much chats on API keys may spend in a day or a week, on every computer.",
    action: setting("agents.budget", "Set a daily or weekly limit here."),
  },
] as const satisfies readonly AdeTipEntry[];

/** Every tip, group by group, each group in its wall order. */
export const ADE_TIPS: readonly AdeTip[] = TIP_LIST;

export function tipsInGroup(group: AdeTipGroupId): AdeTip[] {
  return ADE_TIPS.filter((tip) => tip.group === group);
}

/**
 * Found features (`shared/foundFeatures.ts`): the tips DAEX can tell you have
 * used. Every found id must be a tip; this line fails to compile when one
 * is not.
 */
const FOUND_TIP_IDS: readonly AdeTipId[] = FOUND_FEATURE_IDS;
const FOUND_TIP_SET: ReadonlySet<string> = new Set(FOUND_TIP_IDS);

/** Whether DAEX can tell this tip was used (it shows a check once it was). */
export function tipCanBeFound(tipId: string): boolean {
  return FOUND_TIP_SET.has(tipId);
}

/** Of the tips that can be found (in one group, or all), how many are and how many could be. */
export function foundProgress(found: FoundFeatures, group?: AdeTipGroupId): { found: number; total: number } {
  let total = 0;
  let count = 0;
  for (const tip of ADE_TIPS) {
    if ((group && tip.group !== group) || !tipCanBeFound(tip.id)) continue;
    total += 1;
    if (foundAt(found, tip.id) !== undefined) count += 1;
  }
  return { found: count, total };
}

/**
 * Which tips answer a moment (`tipMoments.ts`), best first. Tips that cannot
 * run or be offered here are skipped, so a list can name the tip for a Mac and
 * the one for every other computer.
 */
const MOMENT_TIPS: Record<TipMoment, readonly AdeTipId[]> = {
  "apple-app": ["cloud-iphone", "cloud-mac", "ios-simulator"],
  "android-app": ["ios-simulator"],
  later: ["scheduled-sends", "automations"],
  undo: ["rewind"],
  "other-model": ["at-menu", "parallel-models", "handoff"],
  chart: ["scenes"],
  "dev-server": ["terminal-watch"],
  "show-me": ["proof", "chat-tools"],
  "outside-app": ["connect-apps"],
  issue: ["issues"],
  "pull-request": ["pr-watch", "prs", "stacked-prs"],
  "new-branch": ["lanes"],
  "past-changes": ["history"],
  "other-computer": ["connect-machine", "other-machine-commands", "sign-in-once"],
  "sign-in": ["secrets"],
  mcp: ["mcp-once", "connect-cards", "ade-mcp"],
  document: ["files"],
  teammate: ["share-lane", "deep-links"],
  remember: ["cto"],
  "side-question": ["side-chats"],
  overnight: ["ade-cloud", "keep-awake", "phone"],
  "from-phone": ["phone", "web-app", "simulator-on-phone"],
  "earlier-chat": ["search", "import-chats"],
  "shell-command": ["run-code-block"],
  "own-model": ["custom-provider"],
  "windows-app": ["private-desktop"],
  "api-cost": ["spend-cap"],
  "point-at": ["comments"],
  "long-message": ["voice"],
  "usage-limit": ["backup-models", "free-models", "another-account"],
  "finished-while-away": ["notifications", "phone"],
  "came-back": ["quick-prompt", "capture-gesture"],
  "deleted-chat": ["recently-deleted"],
  "credits-low": ["invite"],
  "month-turn": ["your-month"],
};

/** The tips that answer these moments, the newest moment's first. */
export function tipsForMoments(moments: readonly TipMoment[]): AdeTip[] {
  const byId = new Map<string, AdeTip>(ADE_TIPS.map((tip) => [tip.id, tip]));
  return moments.flatMap((moment) => MOMENT_TIPS[moment]).flatMap((id) => byId.get(id) ?? []);
}

/**
 * What each found feature leads to: having paired a phone, the simulator on
 * it is the natural next thing. A tip card offers these first.
 */
const TIP_LEADS_TO: Partial<Record<AdeTipId, readonly AdeTipId[]>> = {
  phone: ["simulator-on-phone", "notifications"],
  "connect-machine": ["other-machine-commands", "sign-in-once"],
  "ade-cloud": ["cloud-iphone", "invite", "web-app"],
  "ios-simulator": ["simulator-on-phone", "proof"],
  lanes: ["stacked-prs", "share-lane"],
  prs: ["pr-watch", "stacked-prs"],
  "scheduled-sends": ["automations", "cto"],
  automations: ["cto", "scheduled-sends"],
  "at-menu": ["handoff", "side-chats"],
  handoff: ["another-account", "side-chats"],
  "import-chats": ["handoff", "at-menu"],
  "ade-mcp": ["mcp-once", "connect-cards"],
  "home-widgets": ["themes", "music"],
  "private-desktop": ["proof"],
};

/** Tips that follow from what was found, the most recent find's first. */
export function tipsLeadingFrom(found: FoundFeatures): AdeTip[] {
  const byId = new Map<string, AdeTip>(ADE_TIPS.map((tip) => [tip.id, tip]));
  const finds = (Object.entries(found) as Array<[string, number]>).sort((a, b) => b[1] - a[1]);
  const out: AdeTip[] = [];
  const seen = new Set<string>();
  for (const [id] of finds) {
    for (const next of TIP_LEADS_TO[id as AdeTipId] ?? []) {
      if (seen.has(next) || foundAt(found, next) !== undefined) continue;
      seen.add(next);
      const tip = byId.get(next);
      if (tip) out.push(tip);
    }
  }
  return out;
}

export function adeTipGroup(id: AdeTipGroupId): AdeTipGroup {
  return ADE_TIP_GROUPS.find((group) => group.id === id) ?? ADE_TIP_GROUPS[0]!;
}

/**
 * Whether a tip's "Try it" can run in this window. Pages of a project work
 * with none open too: they go Home and point at the projects first. The
 * Connections panel and Music live only in the desktop app.
 */
export function tipActionAvailable(action: AdeTipAction | undefined): boolean {
  if (!action) return false;
  if (action.place.kind === "connections") return !isWebClientMode();
  if (action.place.kind === "music") return !isWebClientMode() && musicTabAvailable();
  if (action.settingId) {
    const entry = settingsEntryById(action.settingId);
    return entry != null && isSettingAvailable(entry);
  }
  return true;
}

/**
 * Whether a tip may be offered unasked, as a corner card: its "Try it" can run
 * here, it is not one kept for ADE Tips only (`card: false`), and on ADE Web
 * it does not need a desktop (`desktopOnly`).
 */
export function tipOfferedAsCard(tip: AdeTip): boolean {
  if (tip.card === false) return false;
  if (tip.desktopOnly && isWebClientMode()) return false;
  if (tip.offer && !tip.offer()) return false;
  return tipActionAvailable(tip.action);
}

/** Where a page-of-a-project tip sends someone with no project open. */
const OPEN_PROJECT_SPOTS: readonly SpotlightSpot[] = [
  spot("project-row", `Open a project first, then try it again from ${BRAND.NAME} Tips.`),
  spot("add-project", `Add a project first, then try it again from ${BRAND.NAME} Tips.`),
];

/** How long Try it waits for Work's chat list before giving up on opening a chat. */
const CHAT_LIST_WAIT_MS = 4_000;

/**
 * With a chat already open on Work, nothing; else opens the newest chat in
 * Work's list the way a click does (its row is the control that selects).
 * Resolves true once a chat is open, false when there is none to open.
 */
function openNewestChat(): Promise<boolean> {
  // A chat with messages on screen; a new-chat draft has an empty list.
  const chatOpen = () => document.querySelector("[data-chat-user-message-card], [data-thread-comment-key]") != null;
  const firstRow = () => document.querySelector<HTMLElement>(`${anchorSelector("session-row")}:not([aria-disabled="true"])`);
  return new Promise((resolve) => {
    let done = false;
    let timer = 0;
    const observer = new MutationObserver(() => check());
    const finish = (opened: boolean) => {
      if (done) return;
      done = true;
      observer.disconnect();
      window.clearTimeout(timer);
      resolve(opened);
    };
    const check = () => {
      if (done) return;
      if (chatOpen()) return finish(true);
      const row = firstRow();
      if (!row) return;
      row.click();
      finish(true);
    };
    observer.observe(document.body, { childList: true, subtree: true });
    timer = window.setTimeout(() => finish(false), CHAT_LIST_WAIT_MS);
    // Work may still be routing in: look once it has had a frame.
    window.requestAnimationFrame(check);
  });
}

/**
 * "Try it": go where the tip lives, then ring the control there. `goTo` is
 * `useGoTo()` from the calling component. Front-window navigation only; no
 * call reaches a machine.
 */
export function runTipAction(action: AdeTipAction, goTo: (destination: GoToDestination) => void, hasProject: boolean): void {
  const { place } = action;
  if (place.kind === "connections") {
    openConnectionsPanel(place.tab);
    showSpotlight({ spots: action.spots });
    return;
  }
  if (place.kind === "music") {
    musicActions.open();
    showSpotlight({ spots: action.spots });
    return;
  }
  if (place.kind === "chat") {
    if (!hasProject) {
      goTo("home");
      showSpotlight({ spots: OPEN_PROJECT_SPOTS });
      return;
    }
    goTo("/work");
    // With a chat open, only its message: "Start a chat first" would be wrong.
    void openNewestChat().then((opened) => showSpotlight({
      spots: opened ? action.spots.slice(0, 2) : [action.spots[0]!, ...action.spots.slice(2)],
      waitMs: 6_000,
    }));
    return;
  }
  if (place.to !== "home" && !hasProject) {
    goTo("home");
    showSpotlight({ spots: OPEN_PROJECT_SPOTS });
    return;
  }
  goTo(place.to);
  // A new chat takes a moment: Work may restore the last chat first.
  if (place.to === "draft") showSpotlight({ spots: action.spots, ready: onDraftPage, waitMs: 6_000 });
  else showSpotlight({ spots: action.spots });
}

/**
 * Today's tip: the same all day, so a home screen left open does not flicker
 * between tips, and a different one tomorrow.
 */
export function tipIndexForDay(dayStartMs: number, count: number): number {
  if (count <= 0) return 0;
  // The local calendar day, counted from the epoch (daylight saving moves
  // local midnight by an hour; the calendar date does not).
  const date = new Date(dayStartMs);
  const day = Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  return ((day % count) + count) % count;
}

/**
 * Every tip in this computer's own random order: a seed made once per
 * computer (this renderer's storage, never synced), so two machines rotate
 * through tips differently while each keeps a stable order. The Home widget
 * steps through it by day; tip cards offer the next one not seen yet.
 */
const TIP_ORDER_SEED_KEY = "ade.tips.orderSeed.v1";
let machineOrder: readonly AdeTip[] | null = null;

function tipOrderSeed(): number {
  try {
    const stored = Number(window.localStorage.getItem(TIP_ORDER_SEED_KEY));
    if (Number.isInteger(stored) && stored > 0) return stored;
    const seed = 1 + Math.floor(Math.random() * 0x7fff_fffe);
    window.localStorage.setItem(TIP_ORDER_SEED_KEY, String(seed));
    return seed;
  } catch {
    return 1 + Math.floor(Math.random() * 0x7fff_fffe);
  }
}

export function machineTipOrder(): readonly AdeTip[] {
  if (machineOrder) return machineOrder;
  // mulberry32: a small seeded generator, so the shuffle is the same every launch.
  let state = tipOrderSeed() >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const order = [...ADE_TIPS];
  for (let index = order.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(next() * (index + 1));
    [order[index], order[swap]] = [order[swap]!, order[index]!];
  }
  machineOrder = order;
  return order;
}
