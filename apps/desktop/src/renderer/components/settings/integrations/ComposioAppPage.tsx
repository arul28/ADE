/**
 * Detail page for a Composio-powered app (Gmail, Slack, Instagram, LinkedIn, …).
 *
 * Supports:
 * - Multiple connected accounts per app (e.g. Work + Personal) with editable labels
 * - Per-account Where machine-scoping picker (including DAEX Cloud as one machine)
 * - 3-tier Read / Write & send / Delete controls (Read: auto|off; Write/Delete: ask|auto|off)
 * - Saved "Always allow this action" overrides with one-click removal
 * - Disconnect (revokes upstream token at Composio)
 * - Quiet trust line noting Composio handles the OAuth sign-in
 */

import { useEffect, useRef, useState } from "react";
import { ArrowsClockwise, Plus, Trash, X } from "@phosphor-icons/react";
import {
  composioCuratedApp,
  composioLogoUrl,
  humanizeComposioToolSlug,
  type ComposioActionPolicy,
  type ComposioConnectionRecord,
  type ComposioReadPolicy,
} from "../../../../shared/composioConnections";
import { Button } from "../../ui/Button";
import { Banner } from "../../ui/notice";
import { ModernRow, ModernRows, ModernSection } from "../primitives";
import { WhereScopePicker } from "./WhereScopePicker";
import type { ComposioConnectionsState } from "./useComposioConnections";

function ActionTierControl({
  value,
  disabled,
  onChange,
}: {
  value: ComposioActionPolicy;
  disabled?: boolean;
  onChange: (next: ComposioActionPolicy) => void;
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

function ReadTierControl({
  value,
  disabled,
  onChange,
}: {
  value: ComposioReadPolicy;
  disabled?: boolean;
  onChange: (next: ComposioReadPolicy) => void;
}) {
  return (
    <div className="kit-seg" data-case="sentence" role="group">
      {([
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

function AccountCard({
  connection,
  appName,
  state,
}: {
  connection: ComposioConnectionRecord;
  appName: string;
  state: ComposioConnectionsState;
}) {
  const [label, setLabel] = useState(connection.label || connection.accountHint || "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setLabel(connection.label || connection.accountHint || "");
  }, [connection.label, connection.accountHint]);

  const commitLabel = async () => {
    const trimmed = label.trim();
    if (trimmed === (connection.label || "")) return;
    setBusy(true);
    await state.update(connection.id, { label: trimmed });
    setBusy(false);
  };

  const statusTone = connection.status === "active"
    ? "ok"
    : connection.status === "initializing"
      ? "checking"
      : "warn";
  const statusText = connection.status === "active"
    ? "Connected"
    : connection.status === "initializing"
      ? "Waiting for sign-in…"
      : connection.status === "expired"
        ? "Sign-in expired"
        : "Needs attention";

  return (
    <div className="ade-app-account-card kit-panel">
      <div className="ade-app-account-head">
        <div className="ade-app-account-id">
          <i className="ade-ig-dot" data-tone={statusTone} />
          <input
            type="text"
            className="ade-app-label-input"
            value={label}
            placeholder={`${appName} account label (e.g. Work, Personal)`}
            aria-label="Account label"
            disabled={busy}
            onChange={(e) => setLabel(e.target.value)}
            onBlur={() => void commitLabel()}
            onKeyDown={(e) => { if (e.key === "Enter") void commitLabel(); }}
          />
          <span className="ade-app-account-status">{statusText}</span>
        </div>
        <div className="ade-app-account-actions">
          <WhereScopePicker
            value={connection.where}
            machines={state.machines}
            disabled={busy}
            onChange={(where) => {
              setBusy(true);
              void state.update(connection.id, { where }).finally(() => setBusy(false));
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void state.disconnect(connection.id).finally(() => setBusy(false));
            }}
          >
            <Trash size={12} /> Disconnect
          </Button>
        </div>
      </div>

      <ModernRows>
        <ModernRow
          title="Read"
          hint="Search, list, and read items in this account."
          control={(
            <ReadTierControl
              value={connection.permissions.read}
              disabled={busy}
              onChange={(read) => {
                setBusy(true);
                void state.update(connection.id, { permissions: { read } }).finally(() => setBusy(false));
              }}
            />
          )}
        />
        <ModernRow
          title="Write & send"
          hint="Send messages, create drafts, post updates, or edit items."
          control={(
            <ActionTierControl
              value={connection.permissions.write}
              disabled={busy}
              onChange={(write) => {
                setBusy(true);
                void state.update(connection.id, { permissions: { write } }).finally(() => setBusy(false));
              }}
            />
          )}
        />
        <ModernRow
          title="Delete"
          hint="Remove emails, files, events, or records."
          control={(
            <ActionTierControl
              value={connection.permissions.delete}
              disabled={busy}
              onChange={(del) => {
                setBusy(true);
                void state.update(connection.id, { permissions: { delete: del } }).finally(() => setBusy(false));
              }}
            />
          )}
        />
      </ModernRows>

      {connection.allowedActions.length > 0 ? (
        <div className="ade-app-allowed">
          <span className="ade-app-allowed-label">Always allowed actions</span>
          <div className="ade-app-allowed-chips">
            {connection.allowedActions.map((slug) => (
              <span key={slug} className="ade-app-allowed-chip">
                {humanizeComposioToolSlug(slug, connection.toolkitSlug)}
                <button
                  type="button"
                  aria-label={`Remove ${slug}`}
                  disabled={busy}
                  onClick={() => {
                    const next = connection.allowedActions.filter((a) => a !== slug);
                    setBusy(true);
                    void state.update(connection.id, { allowedActions: next }).finally(() => setBusy(false));
                  }}
                >
                  <X size={10} weight="bold" />
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ComposioAppPage({
  slug,
  state,
}: {
  slug: string;
  state: ComposioConnectionsState;
}) {
  const curated = composioCuratedApp(slug);
  const remote = state.remoteCatalog.find((c) => c.slug === slug);
  const appName = curated?.name ?? remote?.name ?? slug;
  const description = curated?.description ?? remote?.description ?? "Connect this app to your DAEX account.";
  const accounts = state.connections.filter((c) => c.toolkitSlug === slug);
  const [connecting, setConnecting] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const pollRef = useRef<number | null>(null);

  const hasInitializing = accounts.some((a) => a.status === "initializing");

  // Poll gently only while a browser sign-in is in flight.
  useEffect(() => {
    if (!hasInitializing) {
      if (pollRef.current != null) window.clearInterval(pollRef.current);
      pollRef.current = null;
      return;
    }
    pollRef.current = window.setInterval(() => {
      void state.reload(true);
    }, 3_000);
    return () => {
      if (pollRef.current != null) window.clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [hasInitializing, state]);

  const handleConnect = async () => {
    setConnecting(true);
    await state.connect({
      toolkitSlug: slug,
      appName,
      label: newLabel.trim() || undefined,
    });
    setNewLabel("");
    setConnecting(false);
  };

  return (
    <div className="ade-ig-page">
      <div className="ade-app-detail-hero kit-card">
        <div className="ade-app-detail-head">
          <span
            className="ade-app-logo-box"
            style={{ background: curated?.accent ?? "var(--color-accent)" }}
          >
            <img
              src={composioLogoUrl(slug)}
              alt=""
              onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
            />
            <span>{curated?.glyph ?? appName.slice(0, 2).toUpperCase()}</span>
          </span>
          <div className="ade-app-detail-title">
            <h2>{appName}</h2>
            <p>{description}</p>
            {curated?.note ? <p className="ade-app-detail-note">{curated.note}</p> : null}
          </div>
          <div className="ade-app-detail-cta">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void state.reload(true)}
            >
              <ArrowsClockwise size={13} /> Refresh
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={connecting || !state.configured}
              onClick={() => void handleConnect()}
            >
              <Plus size={13} weight="bold" />
              {accounts.length > 0 ? "Add another account" : `Connect ${appName}`}
            </Button>
          </div>
        </div>
      </div>

      {!state.configured ? (
        <Banner
          layout="inline"
          model={{
            id: "composio-not-configured",
            tone: "warning",
            title: "App connections are not enabled on this account server yet.",
          }}
        />
      ) : null}

      {state.error ? (
        <Banner
          layout="inline"
          model={{
            id: "composio-error",
            tone: "error",
            title: state.error,
            actions: [{ label: "Retry", variant: "secondary", onClick: () => void state.reload(true) }],
          }}
        />
      ) : null}

      <ModernSection
        group={`app-${slug}`}
        title={accounts.length > 0 ? `Connected accounts (${accounts.length})` : "Connect an account"}
        hint={accounts.length > 0
          ? "Each account has its own label, Where setting, and Read / Write / Delete rules."
          : `Sign in to ${appName} in your browser. Your connection syncs across your devices and DAEX Cloud.`}
      >
        {accounts.length > 0 ? (
          <div className="ade-app-accounts-stack">
            {accounts.map((conn) => (
              <AccountCard key={conn.id} connection={conn} appName={appName} state={state} />
            ))}
          </div>
        ) : (
          <div className="ade-app-empty-connect">
            <input
              type="text"
              className="kit-input"
              placeholder="Optional label (e.g. Work, Personal)"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
            />
            <Button
              size="sm"
              variant="primary"
              disabled={connecting || !state.configured}
              onClick={() => void handleConnect()}
            >
              {connecting ? "Opening sign-in…" : `Connect ${appName}`}
            </Button>
          </div>
        )}
      </ModernSection>

      <p className="ade-app-trust-line">
        Connected through Composio. Disconnecting removes your account here and requests token revocation from {appName}.
      </p>
    </div>
  );
}
