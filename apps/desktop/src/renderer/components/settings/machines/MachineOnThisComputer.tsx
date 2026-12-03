/**
 * Settings › Machines › a computer › "On this computer": what that computer
 * has, by kind, with counts (stage 1 of the "where" design: read-only).
 *
 *  - AI sign-ins: the computer's own `provider_logins.status` and Claude
 *    accounts, through its pin (`useComputerSignIns`, that computer only).
 *    Offline, it shows what the account kept from it, named as such.
 *  - Logins and passkeys, Secrets: that computer's own Passwords list
 *    (`passwords.list`, through its machine route; This computer without a
 *    pin). Summaries only, never a value. Offline or an older DAEX there: not
 *    known, and it says so.
 *  - MCP servers: the account's list and that computer's own off list, both
 *    account settings this computer already holds (no call to that computer).
 *
 * Everything reads once when the page opens; Refresh asks again. No timer.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowClockwise, Key, Password, Plug, UserCircle } from "@phosphor-icons/react";
import type { PasswordItemSummary, PasswordsStatus } from "../../../../shared/types/passwords";
import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey } from "../../../../shared/accountSettingsScope";
import { MCP_OFF_SETTING_KEY, MCP_SERVERS_SETTING_KEY, MCP_TRANSPORT_LABEL, normalizeMcpOffList, normalizeMcpRegistry, type McpRegistryServer } from "../../../../shared/mcpRegistry";
import { WEB_PASSWORDS_SENTENCE } from "../../../../shared/adeCloud/accountCalls";
import { BRAND } from "../../../../shared/brand";
import type { ProjectMachine } from "../../../state/projectMachines";
import { withMachineTimeout } from "../../../state/projectMachines";
import { isWebClientMode } from "../../../lib/webClientMode";
import { accountReadStamp } from "../../../state/accountScopedStorage";
import { isReadStillOwned, useAccountOwnedReadEpoch } from "../../../state/accountOwnedCaches";
import { ProviderLogo } from "../../shared/ProviderLogos";
import { humanizeProvider } from "../../usage/usageProviderNames";
import { machineRouteNeedsUpdate, routedPageFor, type SettingsMachinePage } from "../SettingsMachinesNav";
import { useComputerSignIns } from "../providers/computers/useComputerSignIns";
import { computerRow, WHERE_PROVIDERS } from "../providers/computers/computerSignInsModel";
import { useSettingsMachines } from "./settingsMachinesContext";
import "../providers/computers/computerSignIns.css";

/** How many rows a kind shows before "and N more". */
const ROWS_SHOWN = 6;

type PasswordsRead =
  | { state: "loading" }
  | { state: "ok"; status: PasswordsStatus | null; items: PasswordItemSummary[] }
  | { state: "unknown"; why: string };

type McpRead =
  | { state: "loading" }
  | { state: "ok"; on: McpRegistryServer[]; offHere: number; offList: boolean }
  | { state: "unknown"; why: string };

/** That computer's Passwords summaries, through its machine route; This computer's without a pin. */
function usePasswordsOn(scope: SettingsMachinePage, tick: number): PasswordsRead {
  const web = isWebClientMode();
  const page = useMemo(() => (scope.isThisMachine ? null : routedPageFor(scope, "passwords")), [scope]);
  const pin = page?.pin ?? null;
  const pinKey = pin?.key ?? null;
  const needsUpdate = !scope.isThisMachine && machineRouteNeedsUpdate(scope, "passwords");
  const epoch = useAccountOwnedReadEpoch(pinKey);
  const [read, setRead] = useState<{ key: string; read: PasswordsRead } | null>(null);
  const why = web
    ? WEB_PASSWORDS_SENTENCE
    : !scope.isThisMachine && !scope.online
      ? "Not known while it is offline"
      : needsUpdate
        ? `Update ${BRAND.NAME} on ${scope.machineName} to see this`
        : !scope.isThisMachine && !pin
          ? "Can't be reached from here"
          : null;
  const readKey = `${pinKey ?? "this"}|${tick}|${epoch}`;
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
        if (!cancelled && isReadStillOwned(pinKey, stamp)) setRead({ key: readKey, read: { state: "ok", status, items } });
      },
      (error: unknown) => {
        console.warn(`[machines] reading Passwords on ${name} failed`, error);
        if (!cancelled) setRead({ key: readKey, read: { state: "unknown", why: "Didn't answer" } });
      },
    );
    return () => {
      cancelled = true;
    };
    // The pin's key, never the object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey, why]);
  if (why) return { state: "unknown", why };
  if (typeof window.ade?.passwords?.list !== "function") return { state: "unknown", why: `This ${BRAND.NAME} can't read Passwords` };
  return read?.key === readKey ? read.read : read?.read.state === "ok" ? read.read : { state: "loading" };
}

/** The account's MCP servers on for that computer: the account list less its own off list (account settings, read here). */
function useMcpOn(machine: ProjectMachine | null, tick: number): McpRead {
  const deviceId = machine?.deviceId ?? null;
  const [read, setRead] = useState<McpRead>({ state: "loading" });
  useEffect(() => {
    const settings = window.ade?.accountSettings;
    if (typeof settings?.get !== "function") {
      setRead({ state: "unknown", why: `This ${BRAND.NAME} can't read MCP servers` });
      return undefined;
    }
    let cancelled = false;
    const offKey = accountDeviceSettingKey(deviceId, MCP_OFF_SETTING_KEY);
    void Promise.all([
      settings.get({ scope: ACCOUNT_SCOPE_ALL, key: MCP_SERVERS_SETTING_KEY }),
      offKey ? settings.get({ scope: ACCOUNT_SCOPE_ALL, key: offKey }) : Promise.resolve(null),
    ]).then(
      ([serversRow, offRow]) => {
        if (cancelled) return;
        if (!serversRow.ok) {
          setRead({ state: "unknown", why: serversRow.message });
          return;
        }
        const servers = normalizeMcpRegistry(serversRow.value).filter((server) => server.enabled);
        const off = offRow?.ok ? new Set(normalizeMcpOffList(offRow.value)) : new Set<string>();
        setRead({
          state: "ok",
          on: servers.filter((server) => !off.has(server.name)),
          offHere: servers.filter((server) => off.has(server.name)).length,
          offList: Boolean(offRow?.ok),
        });
      },
      () => {
        if (!cancelled) setRead({ state: "unknown", why: `${BRAND.NAME} couldn't read your MCP servers` });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [deviceId, tick]);
  return read;
}

function countText(value: number | null): string {
  return value == null ? "—" : String(value);
}

function KindGroup({
  title,
  count,
  icon,
  children,
  more,
  empty,
}: {
  title: string;
  count: number | null;
  icon: ReactNode;
  children: ReactNode[];
  more: { count: number; label: string; onOpen: () => void } | null;
  empty: string;
}) {
  return (
    <section className="ade-mx-group">
      <h3 className="kit-eyebrow ade-mx-group-title">
        {title}
        {count != null ? <span className="kit-num" style={{ marginLeft: 8 }}>{count}</span> : null}
      </h3>
      <div className="ade-mx-group-rows">
        {children.length ? children : (
          <div className="ade-mx-srow">
            <span className="ade-mx-srow-icon" aria-hidden>{icon}</span>
            <span className="ade-mx-srow-text"><span className="ade-mx-srow-value">{empty}</span></span>
            <span className="ade-mx-srow-control" />
          </div>
        )}
        {more && more.count > 0 ? (
          <div className="ade-mx-srow">
            <span className="ade-mx-srow-icon" aria-hidden>{icon}</span>
            <span className="ade-mx-srow-text"><span className="ade-mx-srow-value">{`and ${more.count} more`}</span></span>
            <span className="ade-mx-srow-control">
              <button type="button" className="ade-mx-srow-link" onClick={more.onOpen}>{more.label}</button>
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ItemRow({ icon, title, value, side }: { icon: ReactNode; title: string; value?: string | null; side?: string | null }) {
  return (
    <div className="ade-mx-srow">
      <span className="ade-mx-srow-icon" aria-hidden>{icon}</span>
      <span className="ade-mx-srow-text">
        <span className="ade-mx-srow-title" data-ph-mask="">{title}</span>
        {value ? <span className="ade-mx-srow-value" data-ph-mask="">{value}</span> : null}
      </span>
      <span className="ade-mx-srow-control">{side ? <span className="ade-mx-srow-hint">{side}</span> : null}</span>
    </div>
  );
}

export function MachineOnThisComputer({ scope, machine }: { scope: SettingsMachinePage; machine: ProjectMachine | null }) {
  const { openTab } = useSettingsMachines();
  const [tick, setTick] = useState(0);
  const signIns = useComputerSignIns({ claude: true, onlyMachineId: scope.machineId });
  const passwords = usePasswordsOn(scope, tick);
  const mcp = useMcpOn(machine, tick);
  const computer = signIns.computers.find((entry) => entry.id === scope.machineId) ?? null;
  const read = signIns.reads.get(scope.machineId) ?? { state: "loading" as const };

  const aiRows = useMemo(() => {
    if (!computer) return [];
    const now = Date.now();
    return WHERE_PROVIDERS
      .map((provider) => ({ provider, row: computerRow(provider, computer, read, signIns.account, signIns.names, now) }))
      // What it has: a sign-in it uses, or one the account kept from it while it can't be asked.
      .filter(({ row }) => row.tone === "own" || row.tone === "from" || row.accounts.length > 0);
  }, [computer, read, signIns.account, signIns.names]);
  const aiKnown = read.state === "ok";
  // Why nothing is known (offline, unreachable, no answer): the same words for every provider.
  const unknownHow = computer && read.state !== "ok" ? computerRow("claude", computer, read, null, signIns.names, Date.now()).how : null;
  const hereWords = scope.isThisMachine ? "this computer" : scope.machineName;

  const logins = passwords.state === "ok" ? passwords.items.filter((item) => item.kind === "login" || item.kind === "passkey") : [];
  const secrets = passwords.state === "ok" ? passwords.items.filter((item) => item.kind === "secret") : [];
  const passwordsOff = passwords.state === "ok" && passwords.status != null && (!passwords.status.signedIn || !passwords.status.enabled);
  const passwordsWhy = passwords.state === "unknown"
    ? passwords.why
    : passwords.state === "loading"
      ? "Checking…"
      : passwordsOff
        ? `Passwords & Secrets is off on ${scope.isThisMachine ? "this computer" : scope.machineName}`
        : null;
  const refreshing = signIns.refreshing || passwords.state === "loading" || mcp.state === "loading";
  const refresh = () => {
    signIns.refresh();
    setTick((value) => value + 1);
  };

  const stats: Array<{ label: string; value: number | null }> = [
    // Not asked: what the account kept from it, called that, never a count of what it has now.
    { label: aiKnown || read.state === "loading" ? "AI sign-ins" : "AI sign-ins, last known", value: aiKnown || aiRows.length ? aiRows.length : null },
    { label: "Logins and passkeys", value: passwords.state === "ok" && !passwordsOff ? logins.length : null },
    { label: "Secrets", value: passwords.state === "ok" && !passwordsOff ? secrets.length : null },
    { label: "MCP servers", value: mcp.state === "ok" ? mcp.on.length : null },
  ];

  return (
    <section className="ade-mx-group ade-where-card" aria-label="On this computer" data-testid="machine-on-this-computer">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h2 className="kit-eyebrow ade-mx-group-title" style={{ flex: 1 }}>On this computer</h2>
        <button type="button" className="ade-mx-srow-link" onClick={refresh} disabled={refreshing} aria-busy={refreshing || undefined}>
          <ArrowClockwise size={11} weight="bold" aria-hidden />
          {refreshing ? "Checking…" : "Refresh"}
        </button>
      </div>
      <div className="ade-mx-group-rows">
        <div className="ade-where-stats">
          {stats.map((stat) => (
            <div key={stat.label} className="ade-where-stat">
              <span className="kit-num ade-where-stat-figure" data-face="ui">{countText(stat.value)}</span>
              <span className="ade-where-stat-label">{stat.label}</span>
            </div>
          ))}
        </div>
      </div>

      <KindGroup
        title="AI sign-ins"
        count={stats[0]!.value}
        icon={<UserCircle size={14} />}
        empty={read.state === "loading" ? "Checking…" : aiKnown ? "None" : unknownHow ?? "Not known"}
        more={null}
      >
        {aiRows.map(({ provider, row }) => (
          <div key={provider} className="ade-mx-srow">
            <span className="ade-mx-srow-icon" aria-hidden style={{ background: "transparent" }}><ProviderLogo family={provider} size={16} /></span>
            <span className="ade-mx-srow-text">
              <span className="ade-mx-srow-title">{humanizeProvider(provider)}</span>
              <span className="ade-mx-srow-value" data-ph-mask="">{[row.accounts.join(", "), row.note].filter(Boolean).join(". ") || "—"}</span>
            </span>
            <span className="ade-mx-srow-control"><span className="ade-mx-srow-hint">{row.how}</span></span>
          </div>
        ))}
      </KindGroup>

      <KindGroup
        title="Logins and passkeys"
        count={stats[1]!.value}
        icon={<Password size={14} />}
        empty={passwordsWhy ?? "None"}
        more={passwordsWhy ? null : { count: logins.length - ROWS_SHOWN, label: "Open Passwords & Secrets", onOpen: () => openTab("passwords", "passwords-logins") }}
      >
        {passwordsWhy ? [] : logins.slice(0, ROWS_SHOWN).map((item) => (
          <ItemRow
            key={item.id}
            icon={<Password size={14} />}
            title={item.title}
            value={[item.kind === "passkey" ? "Passkey" : item.username, item.sites.join(", ")].filter(Boolean).join(" · ")}
            side="From your account"
          />
        ))}
      </KindGroup>

      <KindGroup
        title="Secrets"
        count={stats[2]!.value}
        icon={<Key size={14} />}
        empty={passwordsWhy ?? "None"}
        more={passwordsWhy ? null : { count: secrets.length - ROWS_SHOWN, label: "Open Passwords & Secrets", onOpen: () => openTab("passwords", "passwords-secrets") }}
      >
        {passwordsWhy ? [] : secrets.slice(0, ROWS_SHOWN).map((item) => (
          <ItemRow
            key={item.id}
            icon={<Key size={14} />}
            title={item.title}
            value={item.projectScope ? "For one project" : "For every project"}
            side={item.deviceOnly ? `Only on ${hereWords}` : "From your account"}
          />
        ))}
      </KindGroup>

      <KindGroup
        title="MCP servers"
        count={stats[3]!.value}
        icon={<Plug size={14} />}
        empty={mcp.state === "unknown" ? mcp.why : mcp.state === "loading" ? "Checking…" : mcp.offHere > 0 ? `None on: ${mcp.offHere} turned off here` : "None"}
        more={mcp.state === "ok" ? { count: mcp.on.length - ROWS_SHOWN, label: "Open MCP servers", onOpen: () => openTab("integrations") } : null}
      >
        {mcp.state === "ok" ? mcp.on.slice(0, ROWS_SHOWN).map((server) => (
          <ItemRow
            key={server.name}
            icon={<Plug size={14} />}
            title={server.name}
            value={MCP_TRANSPORT_LABEL[server.transport] ?? null}
            side={mcp.offList ? "From your account" : "From your account (its own off list couldn't be read)"}
          />
        )) : []}
      </KindGroup>
    </section>
  );
}
