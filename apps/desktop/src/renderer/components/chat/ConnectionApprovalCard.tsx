/**
 * Shared user-only composer cards for:
 * 1. App action approvals (`CONNECTION_APPROVAL_METADATA_KEY`) — used by both
 *    Composio apps and the 7 "This Mac" native apps across normal chats, CLI
 *    sessions, and bots (all 13 providers).
 * 2. In-chat app connect requests (`COMPOSIO_CONNECT_METADATA_KEY`) — raised
 *    by `daex apps connect <slug>`.
 *
 * Both cards are user-only (`isUserOnlyConsentCard`): no agent or parent chat
 * can answer them.
 */

import { useEffect, useState } from "react";
import {
  ArrowSquareOut,
  CaretDown,
  CaretUp,
  Check,
  Clock,
  Prohibit,
  ShieldWarning,
  SpinnerGap,
  Trash,
} from "@phosphor-icons/react";
import type { PendingInputRequest } from "../../../shared/types";
import {
  CONNECTION_APPROVAL_QUESTION_ID,
  composioCuratedApp,
  composioLogoUrl,
  type ComposioApprovalActionItem,
  type ComposioConnectCardMetadata,
  type ConnectionApprovalCardMetadata,
} from "../../../shared/composioConnections";
import { MAC_APPS_META, type MacAppId } from "../../../shared/types/macAppsIntegration";
import { ownQuestionValue } from "../../../shared/pendingInputAnswers";
import { cardAskerFamily, providerDisplayName } from "../../../shared/pendingInputLabels";
import { navigateToAppTarget, openExternalUrl } from "../../lib/openExternal";
import { integrationThemeVars } from "../settings/integrations/integrationBrand";
import { MacAppGlyph } from "../settings/integrations/MacAppDetailPage";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import { chatSettingsMachineId } from "./chatDeeplinks";
import { CardBannerButtons, CardError, CardHeading, CardReceipt, cardEscapeHandler } from "./composerCardParts";

const BATCH_COLLAPSE_PREVIEW = 3;

function resolveAppVisual(slug: string, source: "composio" | "mac_app"): {
  name: string;
  accent: string;
  glyph: string;
  macId: MacAppId | null;
} {
  if (source === "mac_app" && slug in MAC_APPS_META) {
    const id = slug as MacAppId;
    const meta = MAC_APPS_META[id];
    return { name: meta.name, accent: meta.accent, glyph: meta.name.slice(0, 2).toUpperCase(), macId: id };
  }
  const curated = composioCuratedApp(slug);
  if (curated) {
    return { name: curated.name, accent: curated.accent, glyph: curated.glyph, macId: null };
  }
  const label = slug.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { name: label || "Connected app", accent: "#6366F1", glyph: (label || "AP").slice(0, 2).toUpperCase(), macId: null };
}

function AppCardLogo({
  slug,
  source,
  size = 28,
}: {
  slug: string;
  source: "composio" | "mac_app";
  size?: number;
}) {
  const visual = resolveAppVisual(slug, source);
  return (
    <span
      className="ade-cap-logo"
      style={{ background: visual.accent, width: size, height: size }}
      aria-hidden
    >
      {visual.macId ? (
        <MacAppGlyph id={visual.macId} size={Math.round(size * 0.56)} />
      ) : (
        <>
          <img
            src={composioLogoUrl(slug)}
            alt=""
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
          />
          <span>{visual.glyph}</span>
        </>
      )}
    </span>
  );
}

function formatCountdown(expiresAt: number, now: number): string {
  const remainingSec = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  if (remainingSec <= 0) return "Expired";
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  if (mins >= 1) return `Expires in ${mins}m ${secs.toString().padStart(2, "0")}s`;
  return `Expires in ${secs}s`;
}

function triggerLabel(trigger: ConnectionApprovalCardMetadata["trigger"]): string | null {
  if (trigger === "routine") return "Routine";
  if (trigger === "webhook") return "Webhook";
  if (trigger === "bot") return "Bot";
  return null;
}

function ActionRow({ action }: { action: ComposioApprovalActionItem }) {
  const isDelete = action.tier === "delete";
  return (
    <div className="ade-cap-action" data-tier={action.tier}>
      <div className="ade-cap-action-head">
        <span className="ade-cap-action-title">{action.actionTitle}</span>
        <span className="ade-cap-account-pill">{action.accountLabel}</span>
        <span className="ade-cap-tier-pill" data-tier={action.tier}>
          {isDelete ? <Trash size={10} weight="bold" /> : <ShieldWarning size={10} weight="bold" />}
          {isDelete ? "Delete" : "Write"}
        </span>
      </div>
      {action.fields.length > 0 ? (
        <dl className="ade-cap-fields">
          {action.fields.map((field) => (
            <div key={`${field.label}-${field.value}`} className="ade-cap-field">
              <dt>{field.label}</dt>
              <dd>{field.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

export function ConnectionApprovalComposer({
  request,
  card,
  responding,
  error,
  onAnswer,
  onDecline,
  chatProvider,
}: {
  request: PendingInputRequest;
  card: ConnectionApprovalCardMetadata;
  responding: boolean;
  error: string | null;
  onAnswer: (answers: Record<string, string>) => void;
  onDecline: () => void;
  chatProvider?: string | null;
}) {
  const scope = useChatRuntimeScope();
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const expiresAt = card.expiresAt;
  useEffect(() => {
    if (expiresAt == null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);

  const first = card.actions[0];
  const visual = resolveAppVisual(first?.toolkitSlug ?? "", card.source);
  const isSingle = card.actions.length === 1;
  const hasDelete = card.actions.some((action) => action.tier === "delete");
  const isExpired = expiresAt != null && now >= expiresAt;
  const hiddenCount = Math.max(0, card.actions.length - BATCH_COLLAPSE_PREVIEW);
  const visibleActions = expanded ? card.actions : card.actions.slice(0, BATCH_COLLAPSE_PREVIEW);

  const askerFamily = cardAskerFamily(request.source, chatProvider);
  const asker = card.askedBy?.trim() || providerDisplayName(askerFamily);
  const bgBadge = triggerLabel(card.trigger);
  const accent = hasDelete ? "#DC2626" : visual.accent;

  const choose = (decision: "allow_once" | "always_allow_action" | "deny") => {
    if (responding) return;
    if (decision === "deny") {
      onDecline();
      return;
    }
    onAnswer({ [CONNECTION_APPROVAL_QUESTION_ID]: decision });
  };

  const openSettings = () => {
    navigateToAppTarget({ kind: "settings", entryId: "integrations.apps", machineId: chatSettingsMachineId(scope) });
  };

  const onKeyDown = cardEscapeHandler({ responding, onDecline });

  const headingTitle = isSingle
    ? `${visual.name} · ${first?.actionTitle ?? "Action"}`
    : `${visual.name} (${card.actions.length} actions)`;

  return (
    <div
      role="group"
      aria-label={`${asker} asks to run ${headingTitle}`}
      data-testid="connection-approval-composer"
      data-tier={hasDelete ? "delete" : "write"}
      className="ade-icc ade-cap"
      style={integrationThemeVars(accent)}
      onKeyDown={onKeyDown}
      tabIndex={-1}
    >
      <div className="ade-icc-banner ade-cap-banner" style={{ background: `linear-gradient(110deg, color-mix(in srgb, ${accent} 78%, #0c0e14), color-mix(in srgb, ${accent} 34%, #11131a))` }}>
        <div className="ade-icc-banner-shade" aria-hidden />
        <span className="ade-icc-logo">
          <AppCardLogo slug={first?.toolkitSlug ?? ""} source={card.source} size={30} />
        </span>
        <CardHeading
          askerFamily={askerFamily}
          asker={asker}
          verb={hasDelete ? "asks to delete in" : "asks to act in"}
          title={headingTitle}
        />
        <span className="ade-icc-banner-tools">
          {bgBadge ? <span className="ade-icc-chip">{bgBadge}</span> : null}
          {expiresAt != null ? (
            <span className="ade-icc-chip" data-tone={isExpired ? "warn" : undefined}>
              <Clock size={10} weight="bold" style={{ marginRight: 4 }} />
              {formatCountdown(expiresAt, now)}
            </span>
          ) : null}
          <CardBannerButtons
            onOpenSettings={openSettings}
            onDecline={onDecline}
            responding={responding}
            testIdPrefix="connection-approval"
          />
        </span>
      </div>

      <div className="ade-icc-body ade-cap-body">
        <div className="ade-cap-actions-list">
          {visibleActions.map((action, index) => (
            <ActionRow key={`${action.toolSlug}-${action.connectionId ?? index}-${index}`} action={action} />
          ))}
        </div>

        {hiddenCount > 0 ? (
          <button
            type="button"
            className="ade-cap-expand"
            data-testid="connection-approval-expand"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? (
              <>
                <CaretUp size={12} weight="bold" /> Show fewer actions
              </>
            ) : (
              <>
                <CaretDown size={12} weight="bold" /> And {hiddenCount} more action{hiddenCount === 1 ? "" : "s"}
              </>
            )}
          </button>
        ) : null}

        <div className="ade-icc-row ade-cap-buttons">
          <button
            type="button"
            className={hasDelete ? "ade-cap-btn ade-cap-btn-danger" : "ade-icc-primary"}
            disabled={responding || isExpired}
            autoFocus={!hasDelete}
            data-testid="connection-approval-allow-once"
            onClick={() => choose("allow_once")}
          >
            {responding ? <SpinnerGap size={13} weight="bold" className="motion-safe:animate-spin" /> : <Check size={13} weight="bold" />}
            {isSingle ? "Allow once" : `Approve all ${card.actions.length}`}
          </button>

          {isSingle && card.source === "composio" ? (
            <button
              type="button"
              className="ade-cap-btn"
              disabled={responding || isExpired}
              data-testid="connection-approval-always"
              onClick={() => choose("always_allow_action")}
            >
              Always allow this action
            </button>
          ) : null}

          <button
            type="button"
            className="ade-cap-btn ade-cap-btn-ghost"
            disabled={responding}
            autoFocus={hasDelete}
            data-testid="connection-approval-deny"
            onClick={() => choose("deny")}
          >
            <Prohibit size={13} weight="bold" />
            {isSingle ? "Deny" : "Deny all"}
          </button>
        </div>

        {error ? <CardError id="connection-approval-error" message={error} /> : null}
      </div>
    </div>
  );
}

export function ConnectionApprovalReceipt({
  card,
  resolution,
  answers,
}: {
  card: ConnectionApprovalCardMetadata;
  resolution: "accepted" | "declined" | "cancelled" | null;
  answers?: Record<string, string | string[]> | undefined;
}) {
  const first = card.actions[0];
  const visual = resolveAppVisual(first?.toolkitSlug ?? "", card.source);
  const logo = <AppCardLogo slug={first?.toolkitSlug ?? ""} source={card.source} size={18} />;
  const label = card.actions.length === 1
    ? `${visual.name}: ${first?.actionTitle ?? "Action"}`
    : `${visual.name} (${card.actions.length} actions)`;

  if (resolution === null) {
    return <CardReceipt testId="connection-approval-receipt-open" logo={logo} state="open" name={label} />;
  }
  const raw = ownQuestionValue(answers, CONNECTION_APPROVAL_QUESTION_ID);
  const decision = Array.isArray(raw) ? raw[0] : raw;
  const accepted = resolution === "accepted" && decision !== "deny";
  const after = accepted
    ? (decision === "always_allow_action" ? "· always allowed" : "· allowed once")
    : resolution === "declined"
      ? "· denied"
      : "· expired or closed";
  return (
    <CardReceipt
      testId="connection-approval-receipt"
      logo={logo}
      state={accepted ? "done" : "not-done"}
      name={label}
      after={after}
    />
  );
}

export function ComposioConnectComposer({
  request,
  card,
  responding,
  error,
  onConnect,
  onDecline,
  chatProvider,
}: {
  request: PendingInputRequest;
  card: ComposioConnectCardMetadata;
  responding: boolean;
  error: string | null;
  onConnect: (answers: Record<string, string>) => void;
  onDecline: () => void;
  chatProvider?: string | null;
}) {
  const scope = useChatRuntimeScope();
  const [opened, setOpened] = useState(false);
  const visual = resolveAppVisual(card.toolkitSlug, "composio");
  const askerFamily = cardAskerFamily(request.source, chatProvider);
  const asker = providerDisplayName(askerFamily);

  const openSettings = () => {
    navigateToAppTarget({ kind: "settings", entryId: "integrations.apps", machineId: chatSettingsMachineId(scope) });
  };

  const openAuth = () => {
    if (!card.redirectUrl) return;
    openExternalUrl(card.redirectUrl);
    setOpened(true);
  };

  const onKeyDown = cardEscapeHandler({ responding, onDecline });

  return (
    <div
      role="group"
      aria-label={`${asker} asks to connect ${card.appName}`}
      data-testid="composio-connect-composer"
      className="ade-icc ade-cap"
      style={integrationThemeVars(visual.accent)}
      onKeyDown={onKeyDown}
      tabIndex={-1}
    >
      <div className="ade-icc-banner ade-cap-banner" style={{ background: `linear-gradient(110deg, color-mix(in srgb, ${visual.accent} 78%, #0c0e14), color-mix(in srgb, ${visual.accent} 34%, #11131a))` }}>
        <div className="ade-icc-banner-shade" aria-hidden />
        <span className="ade-icc-logo">
          <AppCardLogo slug={card.toolkitSlug} source="composio" size={30} />
        </span>
        <CardHeading askerFamily={askerFamily} asker={asker} verb="asks to connect" title={card.appName} />
        <span className="ade-icc-banner-tools">
          <CardBannerButtons
            onOpenSettings={openSettings}
            onDecline={onDecline}
            responding={responding}
            testIdPrefix="composio-connect"
          />
        </span>
      </div>

      <div className="ade-icc-body ade-cap-body">
        {card.reason ? <p className="ade-icc-reason">{card.reason}</p> : null}

        <div className="ade-icc-row ade-cap-buttons">
          {card.redirectUrl ? (
            <button
              type="button"
              className="ade-icc-primary"
              disabled={responding}
              autoFocus={!opened}
              data-testid="composio-connect-open"
              onClick={openAuth}
            >
              <ArrowSquareOut size={13} weight="bold" />
              {opened ? `Re-open ${card.appName} sign-in` : `Connect ${card.appName}`}
            </button>
          ) : null}

          <button
            type="button"
            className={opened ? "ade-icc-primary" : "ade-cap-btn"}
            disabled={responding}
            autoFocus={opened}
            data-testid="composio-connect-confirm"
            onClick={() => onConnect({ composio_connect: "connected" })}
          >
            {responding ? <SpinnerGap size={13} weight="bold" className="motion-safe:animate-spin" /> : <Check size={13} weight="bold" />}
            {responding ? "Checking…" : "I connected it"}
          </button>

          <button
            type="button"
            className="ade-cap-btn ade-cap-btn-ghost"
            disabled={responding}
            data-testid="composio-connect-cancel"
            onClick={onDecline}
          >
            Not now
          </button>
        </div>

        {error ? <CardError id="composio-connect-error" message={error} /> : null}
      </div>
    </div>
  );
}

export function ComposioConnectReceipt({
  card,
  resolution,
}: {
  card: ComposioConnectCardMetadata;
  resolution: "accepted" | "declined" | "cancelled" | null;
}) {
  const logo = <AppCardLogo slug={card.toolkitSlug} source="composio" size={18} />;
  if (resolution === null) {
    return <CardReceipt testId="composio-connect-receipt-open" logo={logo} state="open" before="Connect " name={card.appName} />;
  }
  const accepted = resolution === "accepted";
  return (
    <CardReceipt
      testId="composio-connect-receipt"
      logo={logo}
      state={accepted ? "done" : "not-done"}
      name={card.appName}
      after={accepted ? "· connected" : resolution === "declined" ? "· not now" : "· closed"}
    />
  );
}
