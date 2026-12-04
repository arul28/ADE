// ---------------------------------------------------------------------------
// The one model behind ADE Web's pre-project surfaces.
//
// The welcome page and the top bar's connections popover both need the same
// answer to "what machines does this account have, what is each one's real
// reachability, and what projects do we know about on it" — including for
// machines this browser tab has never connected to. That answer merges three
// sources:
//
//   - the account directory (every machine signed in to the account),
//   - this browser's saved pairings (`WebClientEnvironmentRecord`),
//   - the live session pool plus the persisted per-machine catalogs.
//
// Status comes from `accountMachineConnectionState`, not from whether this tab
// happens to hold a socket: a machine with a verified relay route is
// "Available", never "Offline".
// ---------------------------------------------------------------------------

import {
  accountMachineConnectionState,
  accountMachineDisplayName,
  accountMachineRowLabel,
} from "../../../shared/accountDirectory";
import type { AdeAccountForgottenMachine, AdeAccountMachine, AdeAccountRemovedMachine } from "../../../shared/types/account";
import { resolveMachinePresence } from "../../../shared/types/power";
import type { RecentProjectSummary } from "../../../shared/types";
import type { SyncMobileProjectSummary } from "../../../shared/types/sync";
import type {
  AdeSyncClientStatus,
  WebClientEnvironmentRecord,
  WebClientMachineCatalogRecord,
} from "../sync";
import { machineCatalogKey } from "./machineIdentity";
import type {
  WebMachineSessionSnapshot,
  WebMachineWorkspaceSnapshot,
} from "./WebMachineSessionManager";
import { BRAND } from "../../../shared/brand";

export type WebMachineStatus = "live" | "connecting" | "parked" | "available" | "offline";

export type WebMachineEntry = {
  /** `machineCatalogKey` identity — stable across pairings and reloads. */
  key: string;
  name: string;
  accountMachine: AdeAccountMachine | null;
  environment: WebClientEnvironmentRecord | null;
  session: WebMachineSessionSnapshot | null;
  status: WebMachineStatus;
  statusLabel: string;
  /** Tooltip copy for the status dot. */
  reachability: string;
  /** What the connection is doing right now, when it is doing something. */
  connectStage: string | null;
  projects: SyncMobileProjectSummary[];
  /** True when `projects` came from the persisted cache, not a live catalog. */
  stale: boolean;
  lastSeenAt: string | number | null;
  /**
   * This browser still has a pairing or catalog, but the account directory
   * does not list the machine. Surfaces must not present it as a fourth
   * account computer.
   */
  rememberedOnly: boolean;
};

/** Account rows share the environment identity when the machine has a device id. */
function accountMachineCatalogKey(machine: AdeAccountMachine): string {
  return machine.deviceId
    ? machineCatalogKey({ hostDeviceId: machine.deviceId })
    : `account:${machine.machineKey}`;
}

/**
 * Every catalog key one row's machine could have been saved under.
 *
 * A row is merged from up to three sources that each key the machine
 * differently — the account row by device id (or machine key), the environment
 * by device id (or env id), the catalog by whichever key was current when it was
 * written. Forgetting a machine by `entry.key` alone therefore left catalogs
 * behind under the other identities, and their projects kept appearing in
 * recents after the machine was removed.
 */
export function webMachineCatalogKeys(machine: WebMachineEntry): string[] {
  const keys = [machine.key];
  if (machine.environment) {
    keys.push(machineCatalogKey(machine.environment));
    keys.push(machineCatalogKey({ envId: machine.environment.envId }));
  }
  if (machine.accountMachine) keys.push(accountMachineCatalogKey(machine.accountMachine));
  return [...new Set(keys.filter(Boolean))];
}

/**
 * Status dot palette for every surface that lists web machines — the
 * connections chip and the welcome page's remote rows.
 *
 * `connecting` is the explicit amber the welcome page also uses as its remote
 * accent; the two had drifted to separate literals of the same colour.
 */
export const WEB_MACHINE_DOT_COLOR: Readonly<Record<WebMachineStatus, string>> = {
  live: "#34D399",
  connecting: "#F59E0B",
  parked: "#7DD3FC",
  available: "rgba(148,163,184,0.85)",
  offline: "rgba(148,163,184,0.45)",
};

const STATUS_ORDER: Record<WebMachineStatus, number> = {
  live: 0,
  connecting: 1,
  parked: 2,
  available: 3,
  offline: 4,
};

/**
 * Status words shared with the desktop's Connections pane
 * (`connectionStateLabel`): "Connected", "Connecting", "Not connected". The
 * internal state is still called `live` — that is the session's lifecycle — but
 * the user-facing word for it is the one the desktop already uses, because a
 * machine being connected is the single thing this list exists to report.
 */
function webMachineStatusLabel(status: WebMachineStatus): string {
  switch (status) {
    case "live":
      return "Connected";
    case "connecting":
      return "Connecting";
    case "parked":
      return "Parked";
    case "available":
      return "Available";
    case "offline":
      return "Offline";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/**
 * The name a roster row shows: the directory's "name · install" label when the
 * account knows the machine, else the name this browser saved for it.
 */
export function webMachineRowLabel(machine: WebMachineEntry): string {
  return (machine.accountMachine && accountMachineRowLabel(machine.accountMachine)) || machine.name;
}

/**
 * One-glance status for a roster row. Remembered-only leftovers lead with that
 * fact so they cannot be mistaken for a computer still on the account.
 */
export function webMachineRowStatusLine(machine: WebMachineEntry): string {
  const detail = machine.connectStage
    ?? (machine.status === "offline"
      ? (() => {
          const seen = webMachineLastSeenPhrase(machine.lastSeenAt);
          return seen ? `Offline · last seen ${seen}` : "Offline";
        })()
      : (() => {
          const projects = machine.projects.length;
          const projectsLabel = projects > 0
            ? `${projects} project${projects === 1 ? "" : "s"}`
            : null;
          return projectsLabel
            ? `${machine.statusLabel} · ${projectsLabel}`
            : machine.statusLabel;
        })());
  return machine.rememberedOnly
    ? `Remembered in this browser · ${detail}`
    : detail;
}

/**
 * Shared header copy for the connections chip and Your computers, so the two
 * surfaces cannot disagree about how many machines are on the account vs only
 * leftover in this browser.
 */
export function webMachineRosterSummary(machines: readonly WebMachineEntry[]): string {
  if (machines.length === 0) return "No computers on this account yet";
  const onAccount = machines.filter((machine) => machine.accountMachine).length;
  const remembered = machines.length - onAccount;
  const live = machines.filter((machine) => machine.status === "live").length;
  const parts: string[] = [];
  parts.push(onAccount > 0 ? `${onAccount} on this account` : "None on this account");
  if (remembered > 0) {
    parts.push(`${remembered} remembered in this browser`);
  }
  if (live > 0) {
    parts.push(`${live} connected in this tab`);
  }
  return parts.join(" · ");
}

/** Live or reconnecting rows hold a browser sync client toward the four-slot cap. */
export function webMachineHeldSessionCount(machines: readonly WebMachineEntry[]): number {
  return machines.filter((machine) => (
    machine.status === "live" || machine.status === "connecting"
  )).length;
}

/**
 * The real connection lifecycle, surfaced verbatim instead of one anonymous
 * spinner: the transport dials, then authenticates, then the host replays its
 * project catalog, and each of those can be the slow one.
 */
function webConnectStage(status: AdeSyncClientStatus | null): string | null {
  if (!status) return null;
  switch (status.state) {
    case "connecting":
      return status.endpoint ? "Authenticating…" : "Dialing relay…";
    case "reconnecting":
      return "Reconnecting…";
    case "restoring":
      return "Loading projects…";
    case "connected":
      return status.readiness === "ready" ? null : "Loading projects…";
    default:
      return null;
  }
}

export function webMachineLastSeenPhrase(value: string | number | null): string | null {
  if (value == null) return null;
  const parsed = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  const seconds = Math.max(0, Math.round((Date.now() - parsed) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function reachabilityCopy(status: WebMachineStatus, lastSeenAt: string | number | null): string {
  switch (status) {
    case "live":
      return `Connected — ${BRAND.NAME} Web is talking to this machine now`;
    case "connecting":
      return "Connecting to this machine…";
    case "parked":
      return "Parked — reconnects when you open a project";
    case "available":
      return "Available — connects when you open a project";
    case "offline": {
      const seen = webMachineLastSeenPhrase(lastSeenAt);
      return seen
        ? `Offline — last seen ${seen}`
        : `Offline — sign in to ${BRAND.NAME} on this machine to bring it back`;
    }
  }
}

function gitOriginUrl(project: SyncMobileProjectSummary): string | null {
  return project.repoOwner && project.repoName
    ? `https://github.com/${project.repoOwner}/${project.repoName}`
    : null;
}

/** Extracts the relay machine key from a saved `machineKeyUrl` (`…/connect/<key>`), or null. */
export function relayMachineKeyFromUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  try {
    const parts = new URL(trimmed).pathname.split("/").filter(Boolean);
    const connectIndex = parts.lastIndexOf("connect");
    if (connectIndex >= 0 && parts[connectIndex + 1]) {
      return decodeURIComponent(parts[connectIndex + 1]!).trim() || null;
    }
  } catch {
    // Not a URL.
  }
  return null;
}

/**
 * One row per physical machine, with the live session (when this tab holds
 * one) and the newest project catalog we can show for it.
 */
export function mergeWebMachines(args: {
  accountMachines: readonly AdeAccountMachine[];
  snapshot: WebMachineWorkspaceSnapshot;
  /** Required: without it every account machine reads as offline. */
  relayBaseUrls: readonly string[];
  /** Machines the account forgot: a pairing this browser saved for one is left out of the list. */
  forgottenMachines?: readonly AdeAccountForgottenMachine[];
  /** Machines removed from the account: any pairing or catalog saved for one is left out of the list. */
  removedMachines?: readonly AdeAccountRemovedMachine[];
}): WebMachineEntry[] {
  const { accountMachines, snapshot, relayBaseUrls } = args;
  const hiddenMachineKeys = new Set<string>();
  const hiddenCatalogKeys = new Set<string>();
  for (const machine of [...(args.forgottenMachines ?? []), ...(args.removedMachines ?? [])]) {
    const normalizedKey = machine.machineKey.trim().toLowerCase();
    if (normalizedKey) {
      hiddenMachineKeys.add(normalizedKey);
      hiddenCatalogKeys.add(`account:${machine.machineKey}`);
      hiddenCatalogKeys.add(`account:${normalizedKey}`);
    }
    if (machine.deviceId?.trim()) {
      hiddenCatalogKeys.add(machineCatalogKey({ hostDeviceId: machine.deviceId.trim() }));
    }
  }
  const catalogsByKey = new Map(
    snapshot.catalogs.map((catalog) => [catalog.machineKey, catalog]),
  );
  const sessionByTargetId = new Map(
    snapshot.sessions.map((session) => [session.targetId, session]),
  );
  const entries = new Map<string, {
    name: string;
    accountMachine: AdeAccountMachine | null;
    environment: WebClientEnvironmentRecord | null;
    session: WebMachineSessionSnapshot | null;
    catalog: WebClientMachineCatalogRecord | null;
  }>();

  const ensure = (key: string) => {
    const existing = entries.get(key);
    if (existing) return existing;
    const created = {
      name: "Unnamed machine",
      accountMachine: null,
      environment: null,
      session: null,
      catalog: catalogsByKey.get(key) ?? null,
    };
    entries.set(key, created);
    return created;
  };

  for (const catalog of snapshot.catalogs) {
    const entry = ensure(catalog.machineKey);
    entry.name = catalog.machineName || entry.name;
  }
  for (const environment of snapshot.environments) {
    const entry = ensure(machineCatalogKey(environment));
    entry.environment = environment;
    entry.name = environment.machineName || entry.name;
    entry.session = sessionByTargetId.get(environment.envId) ?? entry.session;
  }
  // A machine whose environment has no host device id AND whose account row has
  // no device id lands in two rows. There is no key both sides share in that
  // case — `machineKeyUrl` is a relay URL, not an identity — and merging on
  // display name would silently fuse two different machines, which is worse than
  // showing one twice.
  for (const machine of accountMachines) {
    const entry = ensure(accountMachineCatalogKey(machine));
    entry.accountMachine = machine;
    entry.name = accountMachineDisplayName(machine) ?? entry.name;
  }

  return [...entries.entries()]
    // Remove / Forget takes a machine off every device: a pairing only this
    // browser kept for it stays out of the list (an account row means it was
    // re-added or shown again).
    .filter(([key, entry]) => {
      if (entry.accountMachine != null) return true;
      if (hiddenCatalogKeys.has(key) || hiddenCatalogKeys.has(key.toLowerCase())) return false;
      const envRelayKey = relayMachineKeyFromUrl(entry.environment?.machineKeyUrl)?.toLowerCase() ?? null;
      if (envRelayKey && hiddenMachineKeys.has(envRelayKey)) return false;
      return true;
    })
    .map(([key, entry]): WebMachineEntry => {
      const status = machineStatus(entry, relayBaseUrls);
      const liveProjects = status === "live" ? entry.session?.projects ?? [] : [];
      const live = liveProjects.length > 0;
      const lastSeenAt = entry.accountMachine?.lastSeenAt
        ?? entry.environment?.lastConnectedAt
        ?? null;
      const rememberedOnly = entry.accountMachine == null;
      return {
        key,
        name: entry.name,
        accountMachine: entry.accountMachine,
        environment: entry.environment,
        session: entry.session,
        status,
        statusLabel: status === "available" && entry.accountMachine
          ? accountPresenceLabel(entry.accountMachine)
          : webMachineStatusLabel(status),
        reachability: rememberedOnly
          ? `This browser still remembers ${entry.name}, but it is not on your ${BRAND.NAME} account`
          : reachabilityCopy(status, lastSeenAt),
        connectStage: webConnectStage(entry.session?.status ?? null),
        projects: live ? liveProjects : (entry.catalog?.projects ?? []),
        stale: !live && (entry.catalog?.projects.length ?? 0) > 0,
        lastSeenAt,
        rememberedOnly,
      };
    })
    .sort((left, right) => (
      STATUS_ORDER[left.status] - STATUS_ORDER[right.status]
      || left.name.localeCompare(right.name)
    ));
}

/**
 * A dialable machine's label from what the account last heard from it: a
 * relay route alone made every machine read "Available", asleep and long-gone
 * ones too.
 */
function accountPresenceLabel(machine: AdeAccountMachine): string {
  const presence = resolveMachinePresence({
    connected: false,
    online: machine.online,
    sleepState: machine.sleepState,
    sleepStateAt: machine.sleepStateAt,
    lastSeenAt: machine.lastSeenAt,
  });
  if (presence === "online") return "Online";
  if (presence === "asleep") return "Asleep";
  const seen = webMachineLastSeenPhrase(machine.lastSeenAt);
  return seen ? `Last seen ${seen}` : "Not seen recently";
}

/** What a merged row's dot and label report, in precedence order. */
function machineStatus(
  entry: {
    accountMachine: AdeAccountMachine | null;
    environment: WebClientEnvironmentRecord | null;
    session: WebMachineSessionSnapshot | null;
  },
  relayBaseUrls: readonly string[],
): WebMachineStatus {
  // A session this tab holds is the most direct evidence there is.
  switch (entry.session?.state) {
    case "live":
      return "live";
    case "reconnecting":
      return "connecting";
    case "parked":
      return "parked";
  }
  // Otherwise the account directory knows whether the machine is reachable.
  if (entry.accountMachine) {
    return accountMachineConnectionState(entry.accountMachine, relayBaseUrls) === "available"
      ? "available"
      : "offline";
  }
  // A saved pairing is always dialable; with neither, nothing can be reached.
  return entry.environment ? "available" : "offline";
}

/**
 * Every known project across every known machine, in the shared recents shape
 * so the desktop welcome page can render them unchanged.
 *
 * The machine's identity key stands in for `remote.targetId`: a machine this
 * browser has never dialled has no target id yet, and the welcome page resolves
 * the key back to a machine when the row is opened.
 */
export function webRecentProjects(machines: readonly WebMachineEntry[]): RecentProjectSummary[] {
  const rows: RecentProjectSummary[] = [];
  for (const machine of machines) {
    for (const project of machine.projects) {
      const origin = gitOriginUrl(project);
      rows.push({
        rootPath: project.rootPath ?? `remote:${project.id}`,
        displayName: project.displayName,
        exists: project.isAvailable,
        lastOpenedAt: project.lastOpenedAt ?? "",
        laneCount: project.laneCount,
        kind: "remote",
        gitOriginUrl: origin,
        remote: {
          targetId: machine.key,
          projectId: project.id,
          runtimeName: machine.name,
          hostname: machine.environment?.hostIdentity?.name ?? machine.name,
          gitOriginUrl: origin,
          iconDataUrl: project.iconDataUrl ?? null,
        },
      });
    }
  }
  return rows;
}
