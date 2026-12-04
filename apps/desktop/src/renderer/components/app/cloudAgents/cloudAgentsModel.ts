import { createElement, type ComponentType } from "react";
import type {
  AiSettingsStatus,
  CloudAgent,
  CloudAgentProvider,
  CloudAgentStatus,
  CursorCloudFleetEvent,
} from "../../../../shared/types";
import { DevinMark } from "../../shared/DevinMark";
import { BRAND } from "../../../../shared/brand";

/**
 * What the cloud-agents panel shows, decided in one place: filters, sections,
 * the per-provider brand. So the panel and the top-bar button are layout only.
 */

export type CloudAgentFilter = "all" | "active" | "needs_you" | "done";
export type CloudAgentScope = "project" | "everywhere";

type MarkComponent = ComponentType<{ size: number; className?: string }>;

const CURSOR_SVG_PATH =
  "M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z";

// Inline SVG mark (identical to `@lobehub/icons-static-svg/icons/cursor.svg`) so
// TopBar does not pull the `@lobehub/icons` runtime into desktop `app-boot`.
const CursorMark: MarkComponent = ({ size, className }) =>
  createElement(
    "svg",
    {
      fill: "currentColor",
      fillRule: "evenodd",
      height: size,
      width: size,
      viewBox: "0 0 24 24",
      className,
      style: { flex: "none", lineHeight: 1 },
      "aria-hidden": true,
    },
    createElement("path", { d: CURSOR_SVG_PATH }),
  );
const CursorAvatarMark: MarkComponent = ({ size, className }) =>
  createElement(
    "span",
    {
      className,
      style: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: "50%",
        backgroundColor: "#000",
        color: "#fff",
        flex: "none",
      },
      "aria-hidden": true,
    },
    createElement(CursorMark, { size: Math.round(size * 0.65) }),
  );

export type CloudProviderBrand = {
  provider: CloudAgentProvider;
  name: string;
  /** Short noun for one agent: "session" on Devin, "agent" on Cursor. */
  noun: string;
  /** Brand accent, used sparingly: the header tile and the launch button. */
  accent: string;
  webHome: string;
  webHomeLabel: string;
  /** The provider's mark, and the share of a brand tile it fills. */
  Mark: MarkComponent;
  tileMarkScale: number;
  /** The mark in the top bar and in the overflow menu row. */
  barMark: { Icon: MarkComponent; size: number; className?: string };
  menuMark: { Icon: MarkComponent; size: number };
  /** Top-bar button tooltip. */
  quickViewTitle: string;
  /** The not-connected panel: its title, the command that fixes it, the settings link. */
  connectTitle: string;
  loginCommand: string | null;
  settingsLabel: string;
  /** Whether the provider is connected, read from the AI status. */
  isConnected: (status: AiSettingsStatus) => boolean;
  /**
   * Subscribe to "an agent finished" pushes, for the top-bar unread badge.
   * Absent when the provider has no such push. Returns the unsubscribe.
   */
  subscribeFinished?: (onFinished: () => void) => (() => void) | null;
};

export const CLOUD_PROVIDER_BRANDS: Record<CloudAgentProvider, CloudProviderBrand> = {
  devin: {
    provider: "devin",
    name: "Devin Cloud",
    noun: "session",
    accent: "#3B82F6",
    webHome: "https://app.devin.ai",
    webHomeLabel: "app.devin.ai",
    Mark: DevinMark,
    tileMarkScale: 0.66,
    // The glyph sits inside a 24px viewBox with padding, so it needs a couple
    // more px than Cursor's mark to read the same size in the bar.
    barMark: { Icon: DevinMark, size: 20, className: "text-fg/80" },
    menuMark: { Icon: DevinMark, size: 13 },
    quickViewTitle: "Devin Cloud sessions",
    connectTitle: "Connect the Devin CLI",
    loginCommand: "devin auth login",
    settingsLabel: "Devin",
    // The panel rides the Devin CLI's own login (`devin acp --cloud`), so a
    // signed-in CLI is all it needs.
    isConnected: (status) => status.providerConnections?.devin?.authAvailable === true,
  },
  cursor: {
    provider: "cursor",
    name: "Cursor Cloud",
    noun: "agent",
    accent: "#A78BFA",
    webHome: "https://cursor.com/agents",
    webHomeLabel: "cursor.com/agents",
    Mark: CursorMark,
    tileMarkScale: 0.5,
    // The bare mark, not the avatar: the avatar draws its own rounded tile
    // and inset, which made the glyph read smaller than Linear's mark in the
    // same 20px control.
    barMark: { Icon: CursorMark, size: 15 },
    menuMark: { Icon: CursorAvatarMark, size: 12 },
    quickViewTitle: "Cursor Cloud agents",
    connectTitle: "Connect Cursor",
    loginCommand: null,
    settingsLabel: "Cursor",
    isConnected: (status) => status.providerConnections?.cursor?.authAvailable === true,
    // Relay-driven: the same event that wakes the fleet rows.
    subscribeFinished: (onFinished) => {
      if (typeof window.ade?.ai?.onCursorCloudFleetEvent !== "function") return null;
      return window.ade.ai.onCursorCloudFleetEvent((event: CursorCloudFleetEvent) => {
        if (!event?.agentId) return;
        if (String(event.status ?? "").toLowerCase() === "finished") onFinished();
      });
    },
  },
};

export function isActiveStatus(status: CloudAgentStatus): boolean {
  return status === "starting" || status === "working" || status === "needs_you";
}

export function isDoneStatus(status: CloudAgentStatus): boolean {
  return status === "finished" || status === "failed" || status === "idle";
}

export function matchesFilter(agent: CloudAgent, filter: CloudAgentFilter): boolean {
  if (agent.status === "archived") return false;
  switch (filter) {
    case "all":
      return true;
    case "active":
      return agent.status === "starting" || agent.status === "working";
    case "needs_you":
      return agent.status === "needs_you";
    case "done":
      return isDoneStatus(agent.status);
  }
}

export function matchesSearch(agent: CloudAgent, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [agent.title, agent.excerpt, agent.branch, agent.link?.laneName, agent.pullRequest?.title, ...agent.repos]
    .some((value) => typeof value === "string" && value.toLowerCase().includes(q));
}

export type CloudAgentSection = {
  id: "needs_you" | "working" | "in_ade" | "recent";
  label: string;
  agents: CloudAgent[];
};

function updatedMs(agent: CloudAgent): number {
  const ms = Date.parse(agent.updatedAt ?? agent.createdAt ?? "");
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Sections, loudest first: what needs the human, what is running, what already
 * lives in ADE, everything else. Newest first inside each.
 */
export function sectionAgents(agents: CloudAgent[]): CloudAgentSection[] {
  const sorted = [...agents].sort((a, b) => updatedMs(b) - updatedMs(a));
  const needs = sorted.filter((agent) => agent.status === "needs_you");
  const working = sorted.filter((agent) => agent.status === "working" || agent.status === "starting");
  const rest = sorted.filter((agent) => !isActiveStatus(agent.status));
  const inAde = rest.filter((agent) => agent.link !== null);
  const recent = rest.filter((agent) => agent.link === null);
  return ([
    { id: "needs_you", label: "Needs you", agents: needs },
    { id: "working", label: "Working", agents: working },
    { id: "in_ade", label: `In ${BRAND.NAME}`, agents: inAde },
    { id: "recent", label: "Recent", agents: recent },
  ] as CloudAgentSection[]).filter((section) => section.agents.length > 0);
}

export function filterCounts(agents: CloudAgent[]): Record<CloudAgentFilter, number> {
  return {
    all: agents.filter((agent) => agent.status !== "archived").length,
    active: agents.filter((agent) => matchesFilter(agent, "active")).length,
    needs_you: agents.filter((agent) => matchesFilter(agent, "needs_you")).length,
    done: agents.filter((agent) => matchesFilter(agent, "done")).length,
  };
}

/** "3 working · 1 needs you" — the header's one-line state of the fleet. */
export function fleetSummary(agents: CloudAgent[], noun: string): string {
  const counts = filterCounts(agents);
  const parts: string[] = [];
  if (counts.active) parts.push(`${counts.active} working`);
  if (counts.needs_you) parts.push(`${counts.needs_you} need${counts.needs_you === 1 ? "s" : ""} you`);
  parts.push(`${counts.all} ${noun}${counts.all === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

export function relativeAge(iso: string | null | undefined, now = Date.now()): string | null {
  const ms = Date.parse(iso ?? "");
  if (!Number.isFinite(ms)) return null;
  const delta = Math.max(0, now - ms);
  if (delta < 45_000) return "now";
  const minutes = Math.round(delta / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d`;
  return `${Math.round(days / 30)}mo`;
}

export const STATUS_TONE: Record<CloudAgentStatus, { dot: string; text: string; label: string }> = {
  starting: { dot: "bg-sky-300", text: "text-sky-200/85", label: "Starting" },
  working: { dot: "bg-sky-400", text: "text-sky-200", label: "Working" },
  needs_you: { dot: "bg-amber-400", text: "text-amber-200", label: "Needs you" },
  idle: { dot: "bg-violet-300/80", text: "text-violet-200/80", label: "Your turn" },
  finished: { dot: "bg-emerald-400/80", text: "text-emerald-200/75", label: "Done" },
  failed: { dot: "bg-red-400", text: "text-red-300", label: "Failed" },
  archived: { dot: "bg-white/25", text: "text-muted-fg/55", label: "Archived" },
};

/**
 * A model as a short label. With a known list (Devin's versions) an unknown id
 * is an internal codename and shows nothing; without one (Cursor) the id is
 * already readable.
 */
export function modelLabel(model: string | null | undefined, options: Array<{ value: string; label: string }>): string | null {
  if (!model) return null;
  if (!options.length) return model;
  return options.find((option) => option.value === model)?.label ?? null;
}
