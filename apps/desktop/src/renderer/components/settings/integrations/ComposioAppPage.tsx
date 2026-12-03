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
import { ArrowsClockwise, PencilSimple, Plus } from "@phosphor-icons/react";
import {
  composioCuratedApp,
  humanizeComposioToolSlug,
  type ComposioActionPolicy,
  type ComposioConnectionRecord,
  type ComposioConnectionStatus,
  type ComposioReadPolicy,
} from "../../../../shared/composioConnections";
import { BRAND } from "../../../../shared/brand";
import { Button } from "../../ui/Button";
import { Banner } from "../../ui/notice";
import { ModernRow, ModernRows } from "../primitives";
import { ComposioAppIcon } from "./appIcons";
import { WhereScopePicker } from "./WhereScopePicker";
import type { ComposioConnectionsState } from "./useComposioConnections";

const CONNECTION_STATUS_VIEW: Record<ComposioConnectionStatus, { tone: "ok" | "checking" | "warn"; text: string }> = {
  active: { tone: "ok", text: "Connected" },
  initializing: { tone: "checking", text: "Waiting for sign-in…" },
  expired: { tone: "warn", text: "Sign-in expired" },
  error: { tone: "warn", text: "Needs attention" },
  revoked: { tone: "warn", text: "Disconnected" },
};

export function ActionTierControl({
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

function Account({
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
  // A name that saves does not disable Disconnect: a blur that saves the name
  // must not swallow the click that caused it. Setting saves still run one at
  // a time through saveQueueRef so a rename and a permission change never
  // overwrite each other on the server or apply out of order.
  const [savingLabel, setSavingLabel] = useState(false);
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const disconnectingRef = useRef(false);

  useEffect(() => {
    setLabel(connection.label || connection.accountHint || "");
  }, [connection.label, connection.accountHint]);

  const enqueueUpdate = (patch: Parameters<ComposioConnectionsState["update"]>[1]) => {
    const next = saveQueueRef.current.then(() => {
      if (disconnectingRef.current) return null;
      return state.update(connection.id, patch);
    });
    saveQueueRef.current = next.catch(() => null);
    return next;
  };

  const commitLabel = async () => {
    const trimmed = label.trim();
    if (trimmed === (connection.label || "")) return;
    setSavingLabel(true);
    try {
      await enqueueUpdate({ label: trimmed });
    } finally {
      setSavingLabel(false);
    }
  };

  const { tone: statusTone, text: statusText } = CONNECTION_STATUS_VIEW[connection.status];
  // The saved name, not the field, so the hint does not flicker while typing.
  const hint = connection.accountHint && connection.accountHint !== connection.label ? connection.accountHint : null;

  const save = (patch: Parameters<ComposioConnectionsState["update"]>[1]) => {
    setBusy(true);
    void enqueueUpdate(patch).finally(() => setBusy(false));
  };

  return (
    <section className="ade-app-account">
      <header className="ade-app-account-head">
        <label className="ade-app-account-name">
          <input
            type="text"
            value={label}
            placeholder={appName}
            aria-label="Account name"
            disabled={busy || savingLabel}
            onChange={(e) => setLabel(e.target.value)}
            onBlur={() => void commitLabel()}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          />
          <PencilSimple size={12} aria-hidden />
        </label>
        <span className="ade-app-account-status">
          <i className="ade-ig-dot" data-tone={statusTone} aria-hidden />
          {statusText}
          {hint ? <span className="ade-app-account-hint">{hint}</span> : null}
        </span>
        <Button
          size="sm"
          variant="ghost"
          casing="sentence"
          disabled={busy}
          onClick={() => {
            disconnectingRef.current = true;
            setBusy(true);
            void state.disconnect(connection.id)
              .then((ok) => {
                if (!ok) disconnectingRef.current = false;
              })
              .finally(() => setBusy(false));
          }}
        >
          Disconnect
        </Button>
      </header>

      <ModernRows>
        <ModernRow
          title="Where"
          hint="The computers that can use this account."
          control={(
            <WhereScopePicker
              value={connection.where}
              machines={state.machines}
              disabled={busy}
              onChange={(where) => save({ where })}
            />
          )}
        />
        <ModernRow
          title="Read"
          hint="Search, list, and read items in this account."
          control={<ReadTierControl value={connection.permissions.read} disabled={busy} onChange={(read) => save({ permissions: { read } })} />}
        />
        <ModernRow
          title="Write & send"
          hint="Send messages, create drafts, or edit items."
          control={<ActionTierControl value={connection.permissions.write} disabled={busy} onChange={(write) => save({ permissions: { write } })} />}
        />
        <ModernRow
          title="Delete"
          hint="Remove items from this account."
          control={<ActionTierControl value={connection.permissions.delete} disabled={busy} onChange={(del) => save({ permissions: { delete: del } })} />}
        />
        {connection.allowedActions.map((slug) => {
          const action = humanizeComposioToolSlug(slug, connection.toolkitSlug);
          return (
            <ModernRow
              key={slug}
              title={action}
              hint="Always allowed. Agents do this without asking."
              control={(
                <Button
                  size="sm"
                  variant="ghost"
                  casing="sentence"
                  aria-label={`Stop always allowing ${action}`}
                  disabled={busy}
                  onClick={() => save({ allowedActions: connection.allowedActions.filter((a) => a !== slug) })}
                >
                  Remove
                </Button>
              )}
            />
          );
        })}
      </ModernRows>
    </section>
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
  const description = curated?.description ?? remote?.description ?? `Connect ${appName} to your ${BRAND.NAME} account.`;
  const accounts = state.connections.filter((c) => c.toolkitSlug === slug);
  const [connecting, setConnecting] = useState(false);
  const { reload } = state;

  const hasInitializing = accounts.some((a) => a.status === "initializing");

  // Poll gently only while a browser sign-in is in flight.
  useEffect(() => {
    if (!hasInitializing) return undefined;
    const timer = window.setInterval(() => {
      void reload(true);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [hasInitializing, reload]);

  const handleConnect = async () => {
    setConnecting(true);
    await state.connect({
      toolkitSlug: slug,
      appName,
    });
    setConnecting(false);
  };

  return (
    <div className="ade-ig-page ade-app-page">
      <header className="ade-app-hero">
        <ComposioAppIcon slug={slug} name={appName} size={56} />
        <div className="ade-app-hero-text">
          <h2>{appName}</h2>
          <p>{description}</p>
          {curated?.note ? <p>{curated.note}</p> : null}
        </div>
        <div className="ade-app-hero-actions">
          {accounts.length > 0 ? (
            <Button size="md" variant="ghost" casing="sentence" aria-label="Refresh" onClick={() => void state.reload(true)}>
              <ArrowsClockwise size={14} />
            </Button>
          ) : null}
          <Button
            size="md"
            variant={accounts.length > 0 ? "outline" : "primary"}
            casing="sentence"
            disabled={connecting || !state.configured}
            onClick={() => void handleConnect()}
          >
            {accounts.length > 0 ? <Plus size={13} weight="bold" /> : null}
            {connecting ? "Opening sign-in…" : accounts.length > 0 ? "Add another account" : `Connect ${appName}`}
          </Button>
        </div>
      </header>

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

      {accounts.length > 0 ? (
        accounts.map((conn) => <Account key={conn.id} connection={conn} appName={appName} state={state} />)
      ) : (
        <ModernRows>
          <ModernRow title="Read" hint="Agents search and read items in your account." control={<span className="ade-app-default">Run automatically</span>} />
          <ModernRow title="Write & send" hint="You approve each message, draft, or edit." control={<span className="ade-app-default">Ask first</span>} />
          <ModernRow title="Delete" hint="You approve each one." control={<span className="ade-app-default">Ask first</span>} />
        </ModernRows>
      )}

      <p className="ade-app-trust-line">
        Sign-in runs through Composio. Disconnect removes the account here and asks {appName} to revoke access.
      </p>
    </div>
  );
}
