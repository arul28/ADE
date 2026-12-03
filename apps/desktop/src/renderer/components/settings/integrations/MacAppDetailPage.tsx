/**
 * Multi-Mac detail page for any of the 7 Mac native apps:
 * Messages, Contacts, Notes, Reminders, Calendar, Mail, and Location.
 *
 * Shows one section per Mac on the account (This Mac first, then online Macs,
 * then offline Macs), making it unmistakably clear which Mac each connection
 * belongs to — even when viewing from Windows, Linux, or another Mac.
 */

import { useState } from "react";
import { ArrowsClockwise } from "@phosphor-icons/react";
import {
  MAC_APPS_META,
  macAppNeedsAttention,
  type MacAppId,
  type MacAppSettings,
  type MacAppStatus,
} from "../../../../shared/types/macAppsIntegration";
import { BRAND } from "../../../../shared/brand";
import { isWebClientMode } from "../../../lib/webClientMode";
import { Button } from "../../ui/Button";
import { confirmDialog } from "../../ui/dialog";
import { Banner } from "../../ui/notice";
import { ModernRow, ModernRows } from "../primitives";
import { MachineAvatar, machineFormFactor } from "../../remoteTargets/MachineIdentity";
import { ActionTierControl, ReadTierControl } from "./TierControls";
import type { IntegrationStatusTone } from "./integrationAppShared";
import { MacAppIcon } from "./appIcons";
import type { AllMacAppsState, MacHostEntry } from "./useAllMacApps";

function describeMacHostStatus(
  host: MacHostEntry,
  status: MacAppStatus | undefined,
): { tone: IntegrationStatusTone; text: string } {
  if (host.phase === "loading") return { tone: "checking", text: "Checking…" };
  if (host.phase === "offline") return { tone: "neutral", text: "Offline" };
  if (host.phase === "needs_update") return { tone: "warn", text: "Update needed" };
  if (host.phase === "unsupported") return { tone: "neutral", text: `Manage in ${BRAND.NAME} desktop` };
  if (host.phase === "error") return { tone: "warn", text: "Couldn't check" };
  if (!status?.connected) return { tone: "neutral", text: "Not connected" };
  if (macAppNeedsAttention(status)) {
    return {
      tone: "warn",
      text: status.access === "needs_full_disk_access" ? "Needs Full Disk Access" : "Needs attention",
    };
  }
  return { tone: "ok", text: "Connected" };
}

function MacHostCard({
  id,
  host,
  onReload,
  onUpdate,
}: {
  id: MacAppId;
  host: MacHostEntry;
  onReload: () => void;
  onUpdate: (machineId: string, id: MacAppId, patch: Partial<MacAppSettings>) => Promise<unknown>;
}) {
  const meta = MAC_APPS_META[id];
  const isWeb = isWebClientMode();
  const status = host.statuses.find((s) => s.id === id);
  const [busy, setBusy] = useState(false);

  const editable = !isWeb && host.phase === "ready" && Boolean(status?.supported);
  const canToggle = editable && !busy;

  const apply = async (patch: Partial<MacAppSettings>) => {
    if (!canToggle) return;
    if (patch.connected === false) {
      const ok = await confirmDialog({
        title: `Disconnect ${meta.name} on ${host.name}?`,
        message: `Agents running on ${host.name} will stop accessing ${meta.name}.`,
        confirmLabel: "Disconnect",
        destructive: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await onUpdate(host.machineId, id, patch);
    } finally {
      setBusy(false);
    }
  };

  const { tone: statusTone, text: statusText } = describeMacHostStatus(host, status);

  return (
    <section className="ade-app-account ade-mac-host-card">
      <header className="ade-app-account-head">
        <div className="ade-mac-host-title">
          <MachineAvatar
            colorKey={host.colorKey}
            name={host.name}
            platform="mac"
            formFactor={machineFormFactor({ name: host.name })}
            size={22}
          />
          <div className="ade-mac-host-meta">
            <span className="ade-mac-host-name">
              {host.name}
              {host.isThisMachine ? <span className="ade-scope-sub">This Mac</span> : null}
            </span>
            <span className="ade-mac-host-hint">
              {host.phase === "offline"
                ? "Offline · showing last known settings."
                : `Chats running on ${host.name} can use this.`}
            </span>
          </div>
        </div>
        <span className="ade-app-account-status ade-mac-host-status">
          <i className="ade-ig-dot" data-tone={statusTone} aria-hidden />
          {statusText}
        </span>
        <div className="ade-app-account-actions">
          {host.phase === "ready" && !isWeb ? (
            <Button
              size="sm"
              variant={status?.connected ? "ghost" : "primary"}
              casing="sentence"
              disabled={!canToggle}
              onClick={() => void apply({ connected: !status?.connected })}
            >
              {status?.connected ? "Disconnect" : "Connect"}
            </Button>
          ) : null}
        </div>
      </header>

      {host.phase === "needs_update" ? (
        <ModernRows>
          <ModernRow
            title={`Older ${BRAND.NAME} version`}
            hint={`Update ${BRAND.NAME} on ${host.name} to manage ${meta.name} from here.`}
          />
        </ModernRows>
      ) : null}

      {host.phase === "error" && host.error ? (
        <Banner
          layout="inline"
          model={{
            id: `mac-host-error-${host.machineId}-${id}`,
            tone: "error",
            title: host.error,
            actions: [{ label: "Retry", variant: "secondary", onClick: onReload }],
          }}
        />
      ) : null}

      {status?.connected && status.access === "needs_full_disk_access" ? (
        <Banner
          layout="inline"
          model={{
            id: `mac-app-fda-${host.machineId}-${id}`,
            tone: "warning",
            title: `${BRAND.NAME} needs Full Disk Access on ${host.name} to read ${meta.name}.`,
            actions: host.isThisMachine
              ? [
                  { label: "Open Full Disk Access", onClick: () => void window.ade.app.openSystemSettingsPane("macos-full-disk-access") },
                  { label: "Check again", variant: "secondary", onClick: onReload },
                ]
              : [
                  { label: "Check again", variant: "secondary", onClick: onReload },
                ],
          }}
        />
      ) : null}

      {status?.connected && status.access === "no_database" ? (
        <Banner
          layout="inline"
          model={{
            id: `mac-app-nodb-${host.machineId}-${id}`,
            tone: "warning",
            title: `${meta.name} isn't set up on ${host.name} yet.`,
          }}
        />
      ) : null}

      {status?.connected ? (
        <ModernRows>
          <ModernRow
            title={`Read ${meta.name.toLowerCase()}`}
            hint={id === "messages"
              ? "Agents can read conversations and attachments (and match names when Contacts is connected)."
              : `Agents can read and search ${meta.name} on ${host.name}.`}
            control={(
              <ReadTierControl
                value={status.readEnabled ? "auto" : "off"}
                disabled={!canToggle}
                onChange={(mode) => void apply({ readEnabled: mode === "auto" })}
              />
            )}
          />
          {meta.supportsWrite ? (
            <ModernRow
              title={id === "messages" ? "Send texts" : "Write & send"}
              hint={id === "messages"
                ? "Ask first shows an approval card before any text goes out."
                : `Create, update, or send items in ${meta.name}.`}
              control={(
                <ActionTierControl
                  value={status.writeMode}
                  disabled={!canToggle}
                  onChange={(writeMode) => void apply({ writeMode })}
                />
              )}
            />
          ) : null}
          {meta.supportsDelete ? (
            <ModernRow
              title="Delete"
              hint={`Remove items from ${meta.name}.`}
              control={(
                <ActionTierControl
                  value={status.deleteMode}
                  disabled={!canToggle}
                  onChange={(deleteMode) => void apply({ deleteMode })}
                />
              )}
            />
          ) : null}
          {meta.permissionPane ? (
            <ModernRow
              title="macOS privacy settings"
              hint={host.isThisMachine
                ? `macOS asks once before ${BRAND.NAME} can access ${meta.name}.`
                : `Open System Settings directly on ${host.name} to adjust macOS privacy.`}
              control={host.isThisMachine ? (
                <Button
                  size="sm"
                  variant="outline"
                  casing="sentence"
                  onClick={() => void window.ade.app.openSystemSettingsPane(meta.permissionPane!)}
                >
                  Open System Settings
                </Button>
              ) : (
                <span className="ade-app-default">Open on {host.name}</span>
              )}
            />
          ) : null}
        </ModernRows>
      ) : null}
    </section>
  );
}

export function MacAppDetailPage({
  id,
  state,
}: {
  id: MacAppId;
  state: AllMacAppsState;
}) {
  const meta = MAC_APPS_META[id];

  return (
    <div className="ade-ig-page ade-app-page">
      <header className="ade-app-hero">
        <MacAppIcon id={id} size={56} />
        <div className="ade-app-hero-text">
          <h2>{meta.name}</h2>
          <p>{meta.description}</p>
        </div>
        <div className="ade-app-hero-actions">
          <Button
            size="md"
            variant="ghost"
            casing="sentence"
            aria-label="Refresh"
            title="Refresh"
            onClick={state.reload}
          >
            <ArrowsClockwise size={14} />
          </Button>
        </div>
      </header>

      {state.hosts.length === 0 ? (
        <Banner
          layout="inline"
          model={{
            id: `mac-app-none-${id}`,
            tone: "neutral",
            title: `No Mac is paired with your ${BRAND.NAME} account yet.`,
            detail: `${meta.name} runs on macOS. Sign in to ${BRAND.NAME} on a Mac to manage it here.`,
          }}
        />
      ) : (
        state.hosts.map((host) => (
          <MacHostCard
            key={host.machineId}
            id={id}
            host={host}
            onReload={state.reload}
            onUpdate={state.update}
          />
        ))
      )}
    </div>
  );
}
