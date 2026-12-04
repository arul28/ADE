import React, { useCallback, useEffect, useMemo, useState } from "react";
import { PlugsConnected } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import type { BotSummary } from "../../../shared/types/bots";
import {
  whereAllowsMachine,
  type ComposioApprovalDecision,
  type ComposioApprovalRecord,
  type ComposioConnectionRecord,
  composioAccountLine,
} from "../../../shared/composioConnections";
import { ipcErrorMessage } from "../../lib/format";
import { SettingsToggle } from "../settings/primitives";
import { CtoEmptyLine } from "../cto/ctoSettingsUi";
import type { BotHomeView } from "./botHome";

/**
 * The Apps tab: the connected apps a scout can use where it lives, a switch
 * per app for this scout alone, and the approvals it is waiting on. Built on
 * the account's connected-apps contract (`window.ade.composioApps`, account
 * data, no pin) with the scout's id as the subject id, so its switches and
 * approvals follow it to any home.
 */

let thisMachineKey: string | null = null;
async function readThisMachineKey(): Promise<string | null> {
  if (thisMachineKey) return thisMachineKey;
  try {
    const identity = await window.ade?.account?.getLocalMachineIdentity?.();
    thisMachineKey = identity?.machineKey?.trim() || null;
  } catch {
    thisMachineKey = null;
  }
  return thisMachineKey;
}

function appName(connection: ComposioConnectionRecord): string {
  const slug = connection.toolkitSlug.replace(/[_-]+/g, " ");
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

export function BotAppsPanel({ bot, home }: { bot: BotSummary; home: BotHomeView }) {
  const api = window.ade?.composioApps ?? null;
  const [connections, setConnections] = useState<ComposioConnectionRecord[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [disabled, setDisabled] = useState<string[]>([]);
  const [disabledToolkits, setDisabledToolkits] = useState<string[]>([]);
  const [approvals, setApprovals] = useState<ComposioApprovalRecord[]>([]);
  const [machineKey, setMachineKey] = useState<string | null>(home.machineKey);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (home.kind === "this") void readThisMachineKey().then((key) => { if (!cancelled) setMachineKey(key); });
    else setMachineKey(home.machineKey);
    return () => { cancelled = true; };
  }, [home.kind, home.machineKey]);

  const load = useCallback(async () => {
    if (!api) return;
    try {
      const [list, policy, pending] = await Promise.all([
        api.list(false),
        api.getChatPolicy(bot.id),
        api.listApprovals({ subjectId: bot.id, status: "pending" }),
      ]);
      setConfigured(list.configured);
      setConnections(list.connections);
      setDisabled(policy.policy.disabledConnections ?? []);
      setDisabledToolkits(policy.policy.disabledToolkits ?? []);
      setApprovals(pending.approvals ?? []);
      setError(null);
    } catch (err) {
      setError(ipcErrorMessage(err) || "Couldn't read the connected apps.");
      setConnections((current) => current ?? []);
    }
  }, [api, bot.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const usable = useMemo(
    () => (connections ?? []).filter((connection) =>
      connection.status === "active" && whereAllowsMachine(connection.where, machineKey, home.kind === "cloud")),
    [connections, home.kind, machineKey],
  );

  const toggle = async (connection: ComposioConnectionRecord, on: boolean) => {
    if (!api) return;
    const next = on ? disabled.filter((id) => id !== connection.id) : [...new Set([...disabled, connection.id])];
    const previous = disabled;
    setDisabled(next);
    setBusy(connection.id);
    try {
      const result = await api.setChatPolicy({ chatSessionId: bot.id, disabledConnections: next, disabledToolkits });
      setDisabled(result.policy.disabledConnections ?? next);
    } catch (err) {
      setDisabled(previous);
      setError(ipcErrorMessage(err) || "Couldn't save the switch.");
    } finally {
      setBusy(null);
    }
  };

  const resolve = async (approval: ComposioApprovalRecord, decision: ComposioApprovalDecision) => {
    if (!api) return;
    setBusy(approval.requestId);
    try {
      await api.resolveApproval(approval.requestId, decision);
      setApprovals((current) => current.filter((entry) => entry.requestId !== approval.requestId));
    } catch (err) {
      setError(ipcErrorMessage(err) || "Couldn't answer the request.");
    } finally {
      setBusy(null);
    }
  };

  const vendorNote = (
    <p className="ade-bot-apps-note">
      Apps added as their own MCP servers follow the chat's access level. They don't ask through {BRAND.NAME}.
    </p>
  );

  if (!api) {
    return <><CtoEmptyLine icon={<PlugsConnected size={14} />}>Connected apps aren't available here</CtoEmptyLine>{vendorNote}</>;
  }
  return (
    <div data-testid="bot-apps-panel">
      {approvals.length > 0 ? (
        <section className="ade-cto-section" aria-label="Waiting for your OK">
          <h3 className="ade-cto-section-title">Waiting for your OK <span className="ade-cto-section-count">{approvals.length}</span></h3>
          <ul className="ade-cto-list">
            {approvals.map((approval) => {
              // Allow covers every action of the request, so each is named.
              const actions = approval.actions.length ? approval.actions : [null];
              return (
                <li key={approval.requestId} className="ade-bot-approval">
                  <div className="ade-cto-row-body">
                    {actions.map((action, index) => (
                      <React.Fragment key={index}>
                        <span className="ade-cto-row-title">{action?.actionTitle ?? "An app action"}</span>
                        <span className="ade-cto-row-detail">{action ? `${action.accountLabel || appName({ toolkitSlug: action.toolkitSlug } as ComposioConnectionRecord)}` : ""}</span>
                      </React.Fragment>
                    ))}
                  </div>
                  <div className="ade-bot-approval-actions">
                    <button type="button" className="kit-btn" data-size="xs" disabled={busy === approval.requestId} onClick={() => void resolve(approval, "allow_once")}>Allow</button>
                    <button type="button" className="kit-btn kit-btn-ghost" data-size="xs" disabled={busy === approval.requestId} onClick={() => void resolve(approval, "deny")}>Deny</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="ade-cto-section" aria-label="Apps">
        <h3 className="ade-cto-section-title">Apps on {home.kind === "cloud" ? BRAND.CLOUD_NAME : home.label}</h3>
        {connections == null ? (
          <CtoEmptyLine icon={<PlugsConnected size={14} />}>Loading…</CtoEmptyLine>
        ) : !configured || usable.length === 0 ? (
          <CtoEmptyLine icon={<PlugsConnected size={14} />} hint="Connect apps in Settings › Integrations">No apps connected here</CtoEmptyLine>
        ) : (
          <ul className="ade-cto-list">
            {usable.map((connection) => {
              const on = !disabled.includes(connection.id) && !disabledToolkits.includes(connection.toolkitSlug);
              return (
                <li key={connection.id}>
                  <div className="ade-cto-row">
                    <span className="ade-cto-row-icon"><PlugsConnected size={13} /></span>
                    <span className="ade-cto-row-body">
                      <span className="ade-cto-row-title">{appName(connection)}</span>
                      <span className="ade-cto-row-detail">{composioAccountLine(connection)}</span>
                    </span>
                    <SettingsToggle
                      label={`${bot.name} can use ${appName(connection)}`}
                      checked={on}
                      disabled={busy !== null || disabledToolkits.includes(connection.toolkitSlug)}
                      onChange={(next) => void toggle(connection, next)}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {error ? <p className="ade-bot-apps-error" role="alert">{error}</p> : null}
      </section>
      {vendorNote}
    </div>
  );
}
