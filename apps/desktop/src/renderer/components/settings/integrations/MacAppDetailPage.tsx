/**
 * Clean detail page for any of the 7 "This Mac" native apps:
 * Messages, Contacts, Notes, Reminders, Calendar, Mail, and Location.
 *
 * Replaces the old inline expanded Messages box on Integrations home so every
 * Mac app sits neatly as a clean card inside the "This Mac" tab and opens its
 * own detail page with uniform Read / Write / Delete controls.
 */

import { useState } from "react";
import {
  AddressBook,
  CalendarBlank,
  ChatCircleText,
  CheckSquare,
  EnvelopeSimple,
  MapPin,
  NotePencil,
} from "@phosphor-icons/react";
import {
  MAC_APPS_META,
  type MacAppId,
  type MacAppWriteMode,
} from "../../../../shared/types/macAppsIntegration";
import { Button } from "../../ui/Button";
import { Banner } from "../../ui/notice";
import { ModernRow, ModernRows, ModernSection, SettingsToggle } from "../primitives";
import type { MacAppsState } from "./useMacApps";

export function MacAppGlyph({ id, size = 18 }: { id: MacAppId; size?: number }) {
  switch (id) {
    case "messages": return <ChatCircleText size={size} weight="fill" />;
    case "contacts": return <AddressBook size={size} weight="fill" />;
    case "notes": return <NotePencil size={size} weight="fill" />;
    case "reminders": return <CheckSquare size={size} weight="fill" />;
    case "calendar": return <CalendarBlank size={size} weight="fill" />;
    case "mail": return <EnvelopeSimple size={size} weight="fill" />;
    case "location": return <MapPin size={size} weight="fill" />;
  }
}

function WriteModeControl({
  value,
  disabled,
  onChange,
}: {
  value: MacAppWriteMode;
  disabled?: boolean;
  onChange: (next: MacAppWriteMode) => void;
}) {
  return (
    <div className="kit-seg" data-case="sentence" role="group">
      {([
        ["ask", "Ask first"],
        ["auto", "Run automatically"],
        ["off", "Off"],
      ] as const).map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          disabled={disabled}
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function MacAppDetailPage({
  id,
  state,
}: {
  id: MacAppId;
  state: MacAppsState;
}) {
  const meta = MAC_APPS_META[id];
  const status = state.statuses.find((s) => s.id === id);
  const [busy, setBusy] = useState(false);

  const apply = async (patch: Parameters<MacAppsState["update"]>[1]) => {
    setBusy(true);
    await state.update(id, patch);
    setBusy(false);
  };

  return (
    <div className="ade-ig-page">
      <div className="ade-app-detail-hero kit-card">
        <div className="ade-app-detail-head">
          <span className="ade-app-logo-box" style={{ background: meta.accent }}>
            <MacAppGlyph id={id} size={22} />
          </span>
          <div className="ade-app-detail-title">
            <h2>{meta.name}</h2>
            <p>{meta.permissionHint}</p>
          </div>
          <div className="ade-app-detail-cta">
            <Button
              size="sm"
              variant={status?.connected ? "outline" : "primary"}
              disabled={busy || !status?.supported}
              onClick={() => void apply({ connected: !status?.connected })}
            >
              {status?.connected ? "Disconnect" : "Connect"}
            </Button>
          </div>
        </div>
      </div>

      {status?.connected && status.access === "needs_full_disk_access" ? (
        <Banner
          layout="inline"
          model={{
            id: `mac-app-fda-${id}`,
            tone: "warning",
            title: `DAEX needs Full Disk Access to read ${meta.name}.`,
            actions: [
              { label: "Open Full Disk Access", onClick: () => void window.ade.app.openSystemSettingsPane("macos-full-disk-access") },
              { label: "Check again", variant: "secondary", onClick: () => void state.reload() },
            ],
          }}
        />
      ) : null}

      {status?.connected && status.access === "no_database" ? (
        <Banner
          layout="inline"
          model={{
            id: `mac-app-nodb-${id}`,
            tone: "warning",
            title: `${meta.name} isn't set up on this Mac yet.`,
          }}
        />
      ) : null}

      {state.error ? (
        <Banner
          layout="inline"
          model={{
            id: `mac-app-error-${id}`,
            tone: "error",
            title: state.error,
            actions: [{ label: "Retry", variant: "secondary", onClick: () => void state.reload() }],
          }}
        />
      ) : null}

      {status?.connected ? (
        <ModernSection
          group={`mac-app-${id}`}
          title="Permissions on this Mac"
          hint="These rules apply to both chats and bots running on this Mac."
        >
          <ModernRows>
            <ModernRow
              title={`Read ${meta.name.toLowerCase()}`}
              hint={id === "messages"
                ? "Agents can read conversations and attachments (and match names when Contacts is connected)."
                : `Agents can read and search ${meta.name}.`}
              control={(
                <SettingsToggle
                  checked={status.readEnabled}
                  disabled={busy}
                  label={`Read ${meta.name}`}
                  onChange={(readEnabled) => void apply({ readEnabled })}
                />
              )}
            />
            {meta.supportsWrite ? (
              <ModernRow
                title={id === "messages" ? "Send texts" : `Write & send`}
                hint={id === "messages"
                  ? "Ask first shows an approval card before any text goes out."
                  : `Create, update, or send items in ${meta.name}.`}
                control={(
                  <WriteModeControl
                    value={status.writeMode}
                    disabled={busy}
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
                  <WriteModeControl
                    value={status.deleteMode}
                    disabled={busy}
                    onChange={(deleteMode) => void apply({ deleteMode })}
                  />
                )}
              />
            ) : null}
            {meta.permissionPane ? (
              <ModernRow
                title="macOS privacy settings"
                hint="macOS asks once before DAEX can access this app."
                control={(
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void window.ade.app.openSystemSettingsPane(
                      meta.permissionPane === "macos-full-disk-access" ? "macos-full-disk-access" : "macos-automation",
                    )}
                  >
                    Open System Settings
                  </Button>
                )}
              />
            ) : null}
          </ModernRows>
        </ModernSection>
      ) : null}
    </div>
  );
}
