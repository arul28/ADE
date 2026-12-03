/**
 * Settings › Machines › a computer › "On this computer": what that computer
 * has, as four tiles with counts. A tile opens its list under them; all are
 * closed at first, and one is open at a time. An AI tool opens its page on
 * that computer.
 *
 *  - AI sign-ins: the computer's own `provider_logins.status` and its Claude
 *    and Codex accounts, through its pin (`useComputerSignIns`, that computer only).
 *    Offline, it shows what the account kept from it, named as such.
 *  - Logins and passkeys, Secrets: that computer's own Passwords list
 *    (`passwords.list`, through its machine route; This computer without a
 *    pin). Summaries only, never a value. Offline or an older DAEX there: not
 *    known, and it says so.
 *  - Connected apps: active Composio accounts and vendor/custom connectors whose
 *    Where scope includes this computer (both read from account data with no
 *    call to that computer), plus on a Mac its connected Mac native apps via
 *    its `mac_apps` machine route.
 *
 * Everything reads once when the page opens; Refresh asks again. No timer.
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { ArrowClockwise, CaretRight, Key, Password, Plug, SquaresFour, UserCircle } from "@phosphor-icons/react";
import type { AiSettingsStatus } from "../../../../shared/types";
import { getAiStatusCached, peekAiStatusCached } from "../../../lib/aiDiscoveryCache";
import type { PasswordItemSummary, PasswordsStatus } from "../../../../shared/types/passwords";
import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey } from "../../../../shared/accountSettingsScope";
import { MCP_OFF_SETTING_KEY, MCP_SERVERS_SETTING_KEY, MCP_TRANSPORT_LABEL, normalizeMcpOffList, normalizeMcpRegistry } from "../../../../shared/mcpRegistry";
import { matchMcpCatalogue } from "../../../../shared/mcpCatalogue";
import { composioCuratedApp } from "../../../../shared/composioConnections";
import { DEFAULT_WHERE_SCOPE, normalizeProjectsScope, normalizeWhereScope, whereAllowsMachine } from "../../../../shared/whereScope";
import { MAC_APPS_META, type MacAppId } from "../../../../shared/types/macAppsIntegration";
import { WEB_PASSWORDS_SENTENCE } from "../../../../shared/adeCloud/accountCalls";
import { BRAND } from "../../../../shared/brand";
import type { ProjectMachine } from "../../../state/projectMachines";
import { withMachineTimeout } from "../../../state/projectMachines";
import { isWebClientMode } from "../../../lib/webClientMode";
import { accountReadStamp, isAccountReadCurrent } from "../../../state/accountScopedStorage";
import { useAccountOwnedDropEpoch } from "../../../state/accountOwnedCaches";
import { ProviderLogo } from "../../shared/ProviderLogos";
import { humanizeProvider } from "../../usage/usageProviderNames";
import { machineRouteNeedsUpdate, routedPageFor, type SettingsMachinePage } from "../SettingsMachinesNav";
import { useComputerSignIns } from "../providers/computers/useComputerSignIns";
import { computerRow, noAnswerGap } from "../providers/computers/computerSignInsModel";
import { SIGN_IN_PROVIDERS } from "../providers/descriptors";
import { providerSignedIn } from "../providers/providerConnected";
import { ComposioAppIcon, MacAppIcon } from "../integrations/appIcons";
import { useSettingsMachines } from "./settingsMachinesContext";
import "../providers/computers/computerSignIns.css";

/** How many rows a kind shows before "and N more". */
const ROWS_SHOWN = 6;

type PasswordsRead =
  | { state: "loading" }
  | { state: "ok"; status: PasswordsStatus | null; items: PasswordItemSummary[] }
  | { state: "unknown"; why: string };

type ConnectedAppItem = {
  key: string;
  title: string;
  value: string | null;
  side: string | null;
  icon: ReactNode;
  openAnchor: string;
};

type ConnectedAppsRead =
  | { state: "loading" }
  | { state: "ok"; items: ConnectedAppItem[]; excludedCount: number; macNote: string | null }
  | { state: "unknown"; why: string };

/** That computer's Passwords summaries, through its machine route; This computer's without a pin. */
function usePasswordsOn(scope: SettingsMachinePage, tick: number): PasswordsRead {
  const web = isWebClientMode();
  const page = useMemo(() => (scope.isThisMachine ? null : routedPageFor(scope, "passwords")), [scope]);
  const pin = page?.pin ?? null;
  const pinKey = pin?.key ?? null;
  const needsUpdate = !scope.isThisMachine && machineRouteNeedsUpdate(scope, "passwords");
  // The list is the account's, on every computer: another account's answer is never shown.
  const epoch = useAccountOwnedDropEpoch();
  const owner = `${pinKey ?? "this"}|${epoch}`;
  const [read, setRead] = useState<{ owner: string; tick: number; read: PasswordsRead } | null>(null);
  const why = web
    ? WEB_PASSWORDS_SENTENCE
    : !scope.isThisMachine && !scope.online
      ? "Not known while offline"
      : needsUpdate
        ? `Update ${BRAND.NAME} on ${scope.machineName} to see this`
        : !scope.isThisMachine && !pin
          ? "Can't be reached from here"
          : null;
  useEffect(() => {
    if (why) return undefined;
    const api = window.ade?.passwords;
    if (typeof api?.list !== "function" || typeof api.status !== "function") return undefined;
    let cancelled = false;
    const stamp = accountReadStamp();
    const name = scope.machineName;
    void Promise.all([
      withMachineTimeout(api.status({}, pin), name).catch(() => null),
      withMachineTimeout(api.list({}, pin), name),
    ]).then(
      ([status, items]) => {
        if (!cancelled && isAccountReadCurrent(stamp)) setRead({ owner, tick, read: { state: "ok", status, items } });
      },
      (error: unknown) => {
        console.warn(`[machines] reading Passwords on ${name} failed`, error);
        if (!cancelled) setRead({ owner, tick, read: { state: "unknown", why: "Didn't answer" } });
      },
    );
    return () => {
      cancelled = true;
    };
    // The pin's key, never the object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, tick, why]);
  if (why) return { state: "unknown", why };
  if (typeof window.ade?.passwords?.list !== "function") return { state: "unknown", why: `This ${BRAND.NAME} can't read Passwords` };
  // A Refresh keeps the last answer on screen until the new one lands.
  return read?.owner === owner && (read.tick === tick || read.read.state === "ok") ? read.read : { state: "loading" };
}

/**
 * Active Composio accounts, vendor/custom connectors, and (on a Mac) Mac
 * native apps reachable on this computer. Account-scoped items never wake or
 * contact the remote computer.
 */
function useConnectedAppsOn(
  scope: SettingsMachinePage,
  machine: ProjectMachine | null,
  isMac: boolean,
  tick: number,
): ConnectedAppsRead {
  const deviceId = machine?.deviceId ?? null;
  const macRoutePage = useMemo(
    () => (isMac && !scope.isThisMachine ? routedPageFor(scope, "mac_apps") : null),
    [isMac, scope],
  );
  const macPin = scope.isThisMachine ? null : macRoutePage?.pin ?? null;
  const macPinKey = macPin?.key ?? null;
  const macNeedsUpdate = isMac && !scope.isThisMachine && machineRouteNeedsUpdate(scope, "mac_apps");
  const epoch = useAccountOwnedDropEpoch();
  const owner = `${scope.machineId}|${deviceId ?? ""}|${macPinKey ?? "local"}|${isMac ? "mac" : "nonmac"}|${epoch}`;
  const [answer, setAnswer] = useState<{ owner: string; tick: number; read: ConnectedAppsRead } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const stamp = accountReadStamp();
    const setRead = (read: ConnectedAppsRead) => {
      if (!cancelled && isAccountReadCurrent(stamp)) setAnswer({ owner, tick, read });
    };

    const run = async () => {
      // 1. Resolve this computer's account machineKey and keptSeparate flag.
      const [localId, listedMachines] = await Promise.all([
        scope.isThisMachine
          ? Promise.resolve(window.ade?.account?.getLocalMachineIdentity?.()).catch(() => null)
          : Promise.resolve(null),
        typeof window.ade?.account?.listMachines === "function"
          ? window.ade.account.listMachines().catch(() => null)
          : Promise.resolve(null),
      ]);

      let machineKey: string | null = scope.isThisMachine
        ? (localId?.machineKey?.trim() || null)
        : (scope.machineId || null);
      let keptSeparate = false;
      const accountMachines = listedMachines?.state === "ok" ? listedMachines.machines : [];
      const matchedAccountMachine = accountMachines.find((m) =>
        (machineKey && m.machineKey === machineKey)
        || (deviceId && m.machineKey === deviceId),
      );
      if (matchedAccountMachine) {
        machineKey = matchedAccountMachine.machineKey;
        keptSeparate = Boolean((matchedAccountMachine as { keptSeparate?: boolean }).keptSeparate);
      }

      // 2. Read Composio connections + MCP registry (both account-wide; zero call to remote machine).
      const settings = window.ade?.accountSettings;
      const offKey = accountDeviceSettingKey(deviceId, MCP_OFF_SETTING_KEY);
      const [composioRes, serversRow, offRow] = await Promise.all([
        typeof window.ade?.composioApps?.list === "function"
          ? window.ade.composioApps.list(false).catch(() => null)
          : Promise.resolve(null),
        typeof settings?.get === "function"
          ? settings.get({ scope: ACCOUNT_SCOPE_ALL, key: MCP_SERVERS_SETTING_KEY }).catch(() => null)
          : Promise.resolve(null),
        typeof settings?.get === "function" && offKey
          ? settings.get({ scope: ACCOUNT_SCOPE_ALL, key: offKey }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const items: ConnectedAppItem[] = [];
      let excludedCount = 0;

      if (composioRes && !("error" in composioRes)) {
        for (const conn of composioRes.connections) {
          if (conn.status !== "active") continue;
          const where = normalizeWhereScope(conn.where);
          if (!whereAllowsMachine(where, machineKey, false, keptSeparate)) {
            excludedCount += 1;
            continue;
          }
          const proj = normalizeProjectsScope(conn.projects);
          const projSide = proj.mode === "only"
            ? (proj.projects.length === 1 ? "1 project" : `${proj.projects.length} projects`)
            : proj.mode === "except" && proj.projects.length > 0
              ? "Some projects"
              : null;
          const appName = composioCuratedApp(conn.toolkitSlug)?.name ?? conn.toolkitSlug;
          const accountSub = conn.label && conn.label.toLowerCase() !== appName.toLowerCase()
            ? [conn.label, conn.accountHint].filter(Boolean).join(" · ")
            : (conn.accountHint ?? null);
          items.push({
            key: `composio:${conn.id}`,
            title: appName,
            value: accountSub,
            side: projSide,
            icon: <ComposioAppIcon slug={conn.toolkitSlug} name={appName} size={15} />,
            openAnchor: `app-${conn.toolkitSlug}`,
          });
        }
      }

      if (serversRow?.ok) {
        const servers = normalizeMcpRegistry(serversRow.value).filter((server) => server.enabled);
        const off = offRow?.ok ? new Set(normalizeMcpOffList(offRow.value)) : new Set<string>();
        for (const server of servers) {
          const where = normalizeWhereScope(server.where ?? DEFAULT_WHERE_SCOPE);
          if (off.has(server.name) || !whereAllowsMachine(where, machineKey, false, keptSeparate)) {
            excludedCount += 1;
            continue;
          }
          const entry = matchMcpCatalogue(server);
          const proj = normalizeProjectsScope(server.projects);
          const projSide = proj.mode === "only"
            ? (proj.projects.length === 1 ? "1 project" : `${proj.projects.length} projects`)
            : proj.mode === "except" && proj.projects.length > 0
              ? "Some projects"
              : null;
          items.push({
            key: `mcp:${server.name}`,
            title: entry?.name || server.label || server.name,
            value: entry
              ? (server.label && server.label.toLowerCase() !== entry.name.toLowerCase() ? server.label : null)
              : (MCP_TRANSPORT_LABEL[server.transport] ?? null),
            side: projSide,
            icon: <Plug size={14} />,
            openAnchor: entry ? `vendor-${entry.id}` : "mcp",
          });
        }
      }

      // 3. On a Mac, also read its connected Mac native apps via its pin.
      let macNote: string | null = null;
      if (isMac) {
        if (!scope.isThisMachine && !scope.online) {
          macNote = "Mac apps: not known while offline";
        } else if (macNeedsUpdate) {
          macNote = `Update ${BRAND.NAME} on ${scope.machineName} to see Mac apps`;
        } else if (typeof window.ade?.macApps?.listStatuses === "function" && (scope.isThisMachine || macPin)) {
          try {
            const statuses = await withMachineTimeout(
              window.ade.macApps.listStatuses(macPin),
              scope.machineName,
            );
            for (const s of statuses) {
              if (!s.connected) continue;
              const meta = MAC_APPS_META[s.id as MacAppId];
              if (!meta) continue;
              items.push({
                key: `mac:${s.id}`,
                title: meta.name,
                value: s.access === "needs_full_disk_access" ? "Needs Full Disk Access" : "On this Mac",
                side: null,
                icon: <MacAppIcon id={s.id as MacAppId} size={15} />,
                openAnchor: `mac-${s.id}`,
              });
            }
          } catch {
            macNote = `Couldn't check Mac apps on ${scope.machineName}`;
          }
        }
      }

      if (!composioRes && !serversRow?.ok && !isMac) {
        setRead({ state: "unknown", why: "Didn't answer" });
        return;
      }

      setRead({ state: "ok", items, excludedCount, macNote });
    };

    void run().catch(() => {
      setRead({ state: "unknown", why: "Didn't answer" });
    });

    return () => {
      cancelled = true;
    };
    // Keyed on owner (which includes pinKey) rather than object references.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, scope.online, macNeedsUpdate, tick]);

  return answer?.owner === owner && (answer.tick === tick || answer.read.state === "ok")
    ? answer.read
    : { state: "loading" };
}

/** What the AI tools say of themselves on This computer, as Settings › Providers counts it; null on another machine's page. */
function useAiStatusHere(scope: SettingsMachinePage, tick: number): AiSettingsStatus | null {
  const pin = scope.isThisMachine ? routedPageFor(scope)?.pin ?? null : null;
  const pinKey = pin?.key ?? null;
  const enabled = scope.isThisMachine && typeof window.ade?.ai?.getStatus === "function";
  const [status, setStatus] = useState<AiSettingsStatus | null>(() => (enabled ? peekAiStatusCached(null, pin) : null));
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    void getAiStatusCached({ projectRoot: null, pin, revalidate: tick > 0 }).then(
      (next) => {
        if (!cancelled) setStatus(next);
      },
      // The sign-ins read still says what it knows.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
    // The pin's key, never the object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, pinKey, tick]);
  return status;
}

type Tile = {
  id: "ai" | "logins" | "secrets" | "apps";
  label: string;
  icon: ReactNode;
  /** null: not known. */
  count: number | null;
  /** One line under the count: a few names or logos, or why nothing is known. */
  peek: ReactNode;
  /** Not known, or only what was known before it went offline. */
  dim: boolean;
  rows: ReactNode[];
  /** Instead of rows. */
  empty: string;
  more: { count: number; label: string; onOpen: () => void } | null;
};

const PEEK_LOGOS = 6;

function ItemRow({ icon, title, value, side, onOpen, openLabel }: {
  icon: ReactNode;
  title: string;
  value?: string | null;
  side?: string | null;
  /** The whole row opens its page. */
  onOpen?: () => void;
  openLabel?: string;
}) {
  const Row = onOpen ? "button" : "div";
  return (
    <Row className="ade-mx-srow" {...(onOpen ? { type: "button" as const, onClick: onOpen, "aria-label": openLabel } : {})}>
      <span className="ade-mx-srow-icon" aria-hidden>{icon}</span>
      <span className="ade-mx-srow-text">
        <span className="ade-mx-srow-title" data-ph-mask="">{title}</span>
        {value ? <span className="ade-mx-srow-value" data-ph-mask="" title={value}>{value}</span> : null}
      </span>
      <span className="ade-mx-srow-control">
        {side ? <span className="ade-mx-srow-hint">{side}</span> : null}
        {onOpen ? <CaretRight size={11} weight="bold" aria-hidden /> : null}
      </span>
    </Row>
  );
}

function namesPeek(names: readonly string[]): string {
  return names.length ? names.join(", ") : "None";
}

export function MachineOnThisComputer({
  scope,
  machine,
  isMac = false,
}: {
  scope: SettingsMachinePage;
  machine: ProjectMachine | null;
  isMac?: boolean;
}) {
  const { openMachine, openTab } = useSettingsMachines();
  const [tick, setTick] = useState(0);
  const [openId, setOpenId] = useState<Tile["id"] | null>(null);
  const listId = useId();
  const signIns = useComputerSignIns({ accounts: true, onlyMachineId: scope.machineId });
  const aiStatus = useAiStatusHere(scope, tick);
  const passwords = usePasswordsOn(scope, tick);
  const connectedApps = useConnectedAppsOn(scope, machine, isMac, tick);
  const computer = signIns.computers.find((entry) => entry.id === scope.machineId) ?? null;
  const read = signIns.reads.get(scope.machineId) ?? { state: "loading" as const };

  const ai = useMemo(() => {
    if (!computer) return [];
    const now = Date.now();
    return SIGN_IN_PROVIDERS
      .map((provider) => ({ provider, row: computerRow(provider, computer, read, signIns.account, signIns.names, now, providerSignedIn(provider, aiStatus)) }))
      // What it has: a sign-in it uses, or one the account kept from it while it can't be asked.
      .filter(({ row }) => row.held.length > 0);
  }, [aiStatus, computer, read, signIns.account, signIns.names]);
  const aiKnown = read.state === "ok" || (aiStatus != null && read.state !== "loading");
  // Why nothing is known (offline, unreachable, no answer): the same words for every provider.
  const unknown = computer && read.state !== "ok" ? noAnswerGap(computer, read, Date.now()) : null;
  const unknownWords = unknown ? [unknown.label, unknown.detail].filter(Boolean).join(", ") : "Not known";

  const logins = passwords.state === "ok" ? passwords.items.filter((item) => item.kind === "login" || item.kind === "passkey") : [];
  const secrets = passwords.state === "ok" ? passwords.items.filter((item) => item.kind === "secret") : [];
  const passwordsOff = passwords.state === "ok" && passwords.status != null && (!passwords.status.signedIn || !passwords.status.enabled);
  const passwordsWhy = passwords.state === "unknown"
    ? passwords.why
    : passwords.state === "loading"
      ? "Checking…"
      : passwordsOff
        ? "Passwords & Secrets is off"
        : null;
  const refreshing = signIns.refreshing || passwords.state === "loading" || connectedApps.state === "loading";
  const refresh = () => {
    signIns.refresh();
    setTick((value) => value + 1);
  };
  const hereWords = scope.isThisMachine ? "this computer" : scope.machineName;
  const appsWhy = connectedApps.state === "unknown"
    ? connectedApps.why
    : connectedApps.state === "loading"
      ? "Checking…"
      : null;

  const tiles: Tile[] = [
    {
      id: "ai",
      label: "AI sign-ins",
      icon: <UserCircle size={14} />,
      count: aiKnown || ai.length ? ai.length : null,
      dim: !aiKnown && read.state !== "loading",
      peek: (
        <>
          {ai.slice(0, PEEK_LOGOS).map(({ provider }) => <ProviderLogo key={provider} family={provider} size={14} />)}
          {ai.length > PEEK_LOGOS ? <span>+{ai.length - PEEK_LOGOS}</span> : null}
          {aiKnown && ai.length ? null : (
            <span className="ade-on-tile-text">
              {read.state === "loading" ? "Checking…" : aiKnown ? "None" : ai.length ? "Last known" : unknownWords}
            </span>
          )}
        </>
      ),
      rows: ai.map(({ provider, row }) => (
        <ItemRow
          key={provider}
          icon={<ProviderLogo family={provider} size={15} />}
          title={humanizeProvider(provider)}
          value={row.held.map((held) => held.name).filter(Boolean).join(", ") || null}
          side={[...new Set(row.held.map((held) => held.how))].join(" · ")}
          {...(scope.online ? {
            openLabel: `Open ${humanizeProvider(provider)} on ${hereWords}`,
            onOpen: () => openMachine(scope.machineId, "agents", { provider }),
          } : {})}
        />
      )),
      empty: read.state === "loading" ? "Checking…" : aiKnown ? "None" : unknownWords,
      more: scope.online ? { count: 0, label: "All AI tools", onOpen: () => openMachine(scope.machineId, "agents") } : null,
    },
    {
      id: "logins",
      label: "Logins and passkeys",
      icon: <Password size={14} />,
      count: passwordsWhy ? null : logins.length,
      dim: passwordsWhy != null && passwords.state !== "loading",
      peek: <span className="ade-on-tile-text" data-ph-mask="">{passwordsWhy ?? namesPeek(logins.map((item) => item.title))}</span>,
      rows: logins.slice(0, ROWS_SHOWN).map((item) => (
        <ItemRow
          key={item.id}
          icon={<Password size={14} />}
          title={item.title}
          value={[item.kind === "passkey" ? "Passkey" : item.username, item.sites.join(", ")].filter(Boolean).join(" · ")}
        />
      )),
      empty: passwordsWhy ?? "None",
      more: { count: logins.length, label: "Open Passwords & Secrets", onOpen: () => openTab("passwords", "passwords-logins") },
    },
    {
      id: "secrets",
      label: "Secrets",
      icon: <Key size={14} />,
      count: passwordsWhy ? null : secrets.length,
      dim: passwordsWhy != null && passwords.state !== "loading",
      peek: <span className="ade-on-tile-text" data-ph-mask="">{passwordsWhy ?? namesPeek(secrets.map((item) => item.title))}</span>,
      rows: secrets.slice(0, ROWS_SHOWN).map((item) => (
        <ItemRow
          key={item.id}
          icon={<Key size={14} />}
          title={item.title}
          value={item.projectScope ? "For one project" : null}
          side={item.deviceOnly ? `Only on ${hereWords}` : null}
        />
      )),
      empty: passwordsWhy ?? "None",
      more: { count: secrets.length, label: "Open Passwords & Secrets", onOpen: () => openTab("passwords", "passwords-secrets") },
    },
    {
      id: "apps",
      label: "Connected apps",
      icon: <SquaresFour size={14} />,
      count: connectedApps.state === "ok" ? connectedApps.items.length : null,
      dim: connectedApps.state === "unknown",
      peek: (
        <span className="ade-on-tile-text">
          {appsWhy ?? (connectedApps.state === "ok" ? namesPeek(connectedApps.items.map((item) => item.title)) : null)}
        </span>
      ),
      rows: connectedApps.state === "ok" ? [
        ...connectedApps.items.slice(0, ROWS_SHOWN).map((item) => (
          <ItemRow
            key={item.key}
            icon={item.icon}
            title={item.title}
            value={item.value}
            side={item.side}
            openLabel={`Open ${item.title} in Connect apps`}
            onOpen={() => openTab("integrations", item.openAnchor)}
          />
        )),
        ...(connectedApps.macNote ? [
          <ItemRow
            key="mac-note"
            icon={<SquaresFour size={14} />}
            title={connectedApps.macNote}
          />,
        ] : []),
      ] : [],
      empty: appsWhy ?? (
        connectedApps.state === "ok" && connectedApps.excludedCount > 0
          ? `None allowed here (${connectedApps.excludedCount} kept off this computer)`
          : "None"
      ),
      more: connectedApps.state === "ok"
        ? { count: connectedApps.items.length, label: "Open Integrations", onOpen: () => openTab("integrations") }
        : null,
    },
  ];
  const open = tiles.find((tile) => tile.id === openId) ?? null;

  return (
    <section className="ade-mx-group ade-on-tiles" aria-label="On this computer" data-testid="machine-on-this-computer">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h2 className="kit-eyebrow ade-mx-group-title" style={{ flex: 1 }}>On this computer</h2>
        <button
          type="button"
          className="kit-icon-btn"
          onClick={refresh}
          disabled={refreshing}
          aria-busy={refreshing || undefined}
          aria-label={refreshing ? "Checking…" : "Check again"}
          title={refreshing ? "Checking…" : "Check again"}
        >
          <ArrowClockwise size={13} className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined} />
        </button>
      </div>
      <div className="ade-on-tiles-grid">
        {tiles.map((tile) => (
          <button
            key={tile.id}
            type="button"
            className="ade-on-tile"
            data-dim={tile.dim || undefined}
            aria-expanded={openId === tile.id}
            aria-controls={openId === tile.id ? listId : undefined}
            onClick={() => setOpenId((current) => (current === tile.id ? null : tile.id))}
          >
            <span className="ade-on-tile-head">{tile.icon}<span className="ade-on-tile-text">{tile.label}</span></span>
            <span className="kit-num ade-on-tile-count" data-face="ui">{tile.count ?? "–"}</span>
            <span className="ade-on-tile-peek">{tile.peek}</span>
          </button>
        ))}
      </div>
      {open ? (
        <div id={listId} className="ade-mx-group-rows ade-on-list" role="region" aria-label={open.label}>
          {open.rows.length ? open.rows : <ItemRow icon={open.icon} title={open.empty} />}
          {open.more && (open.rows.length || open.id === "ai") ? (
            <div className="ade-mx-srow">
              <span className="ade-mx-srow-icon" aria-hidden />
              <span className="ade-mx-srow-text">
                <span className="ade-mx-srow-value">{open.more.count > ROWS_SHOWN ? `and ${open.more.count - ROWS_SHOWN} more` : null}</span>
              </span>
              <span className="ade-mx-srow-control">
                <button type="button" className="kit-btn" data-size="sm" onClick={open.more.onOpen}>{open.more.label}</button>
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
