/**
 * DAEX Cloud lane-start approval card (`CLOUD_LANE_APPROVAL_METADATA_KEY`).
 *
 * Calm two-tier hierarchy:
 * 1. Primary one-time action ("Start it" / "Start the Mac") + "Not now",
 *    front and center as the default choice.
 * 2. Secondary always-allow choices (this agent, any agent in this project on
 *    all machines, or all agents in DAEX) tucked cleanly beneath a divider,
 *    with a plain scope note and a direct link to Settings › DAEX Cloud.
 *
 * Always user-only (`ADE_CLOUD_APPROVAL_METADATA_KEY` in `isUserOnlyConsentCard`):
 * no agent or parent chat can answer it or save an always-allow rule.
 */

import { type KeyboardEvent } from "react";
import {
  ChatCircle,
  Check,
  Cloud,
  Desktop,
  GearSix,
  GitBranch,
  Globe,
  Robot,
  SpinnerGap,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import type { PendingInputRequest } from "../../../shared/types";
import {
  CLOUD_LANE_APPROVAL_QUESTION_ID,
  isCloudLaneApprovalAlwaysValue,
  type CloudLaneApprovalAlwaysOptionValue,
  type CloudLaneApprovalCardMetadata,
  type CloudLaneApprovalOptionValue,
} from "../../../shared/cloudLaneApprovalCard";
import { BRAND } from "../../../shared/brand";
import { ownQuestionValue } from "../../../shared/pendingInputAnswers";
import { cardAskerFamily, providerDisplayName } from "../../../shared/pendingInputLabels";
import { isImeComposing } from "../../lib/imeComposition";
import { navigateToAppTarget } from "../../lib/openExternal";
import { ProviderLogo } from "../shared/ProviderLogos";
import { CtoAvatar } from "../cto/avatar/CtoAvatar";
import { useCtoLook } from "../cto/ctoLook";
import { useChatPaneScope } from "./agentChatApi";
import { CardError, CardReceipt } from "./composerCardParts";
import "./cloudLaneApprovalCard.css";

function AlwaysOptionIcon({
  value,
  isScout,
}: {
  value: CloudLaneApprovalAlwaysOptionValue;
  isScout: boolean;
}) {
  if (value === "always_agent") {
    return isScout ? <Robot size={13} weight="regular" /> : <ChatCircle size={13} weight="regular" />;
  }
  if (value === "always_project") {
    return <GitBranch size={13} weight="regular" />;
  }
  return <Globe size={13} weight="regular" />;
}

export function CloudLaneApprovalComposer({
  request,
  card,
  responding,
  error,
  onAnswer,
  onDecline,
  chatProvider,
}: {
  request: PendingInputRequest;
  card: CloudLaneApprovalCardMetadata;
  responding: boolean;
  error: string | null;
  onAnswer: (answers: Record<string, string>) => void;
  onDecline: () => void;
  chatProvider?: string | null;
}) {
  const scoutLook = useCtoLook();
  const scoutName = useChatPaneScope()?.scoutName;
  const askerFamily = cardAskerFamily(request.source, chatProvider);
  const asker = scoutName || providerDisplayName(askerFamily);
  const isMac = card.os === "mac";

  const choose = (value: CloudLaneApprovalOptionValue) => {
    if (responding) return;
    onAnswer({ [CLOUD_LANE_APPROVAL_QUESTION_ID]: value });
  };

  const openLimitsSettings = () => {
    navigateToAppTarget({ kind: "settings", entryId: "integrations.ade-cloud-agent-limits" });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event) || responding) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDecline();
    }
  };

  const alwaysHeading = isMac
    ? `Or always allow starting ${BRAND.CLOUD_NAME} Macs`
    : "Or always allow starting Linux lanes";

  return (
    <div
      role="group"
      aria-label={`${asker} asks: ${card.question}`}
      data-testid="cloud-lane-approval-composer"
      data-os={card.os}
      className="ade-cla"
      onKeyDown={onKeyDown}
      tabIndex={-1}
    >
      <div className="ade-cla-head">
        <span className="ade-cla-asker">
          <span className="ade-cla-asker-mark" aria-hidden>
            {scoutName
              ? <CtoAvatar look={scoutLook} state="idle" size={18} />
              : <ProviderLogo family={askerFamily} size={11} />}
          </span>
          <span className="ade-cla-asker-label">{asker} asks</span>
        </span>
        <span className="ade-cla-head-tools">
          <button
            type="button"
            className="ade-cla-icon-btn"
            title={`Open Settings › ${BRAND.CLOUD_NAME}`}
            aria-label={`Open ${BRAND.CLOUD_NAME} limits in Settings`}
            data-testid="cloud-lane-approval-settings-icon"
            onClick={openLimitsSettings}
          >
            <GearSix size={13} weight="regular" />
          </button>
          <button
            type="button"
            className="ade-cla-icon-btn"
            disabled={responding}
            title="Not now (Esc)"
            aria-label="Not now"
            data-testid="cloud-lane-approval-close"
            onClick={onDecline}
          >
            <X size={13} weight="bold" />
          </button>
        </span>
      </div>

      <div className="ade-cla-main">
        <div className="ade-cla-title-row">
          <span className="ade-cla-badge-icon" data-os={card.os} aria-hidden>
            {isMac ? <Desktop size={15} weight="duotone" /> : <Cloud size={15} weight="duotone" />}
          </span>
          <div className="ade-cla-title-text">
            <h3 className="ade-cla-question" data-testid="cloud-lane-approval-question">
              {card.question}
            </h3>
            <p className="ade-cla-specs" data-testid="cloud-lane-approval-specs">
              {card.specsLine}
              {isMac ? (
                <span className="ade-cla-mac-pill" data-testid="cloud-lane-approval-mac-pill">
                  Uses more credits
                </span>
              ) : null}
            </p>
            {card.detailLine ? (
              <p className="ade-cla-detail" data-testid="cloud-lane-approval-detail">
                {card.detailLine}
              </p>
            ) : null}
          </div>
        </div>

        {card.limitNotice ? (
          <div className="ade-cla-limit-notice" role="status" data-testid="cloud-lane-approval-limit-notice">
            <WarningCircle size={14} weight="fill" aria-hidden />
            <span>{card.limitNotice}</span>
          </div>
        ) : null}

        <div className="ade-cla-actions">
          <button
            type="button"
            className="ade-cla-primary"
            data-os={card.os}
            disabled={responding}
            autoFocus
            data-testid="cloud-lane-approval-confirm"
            onClick={() => choose("yes")}
          >
            {responding
              ? <SpinnerGap size={13} weight="bold" className="motion-safe:animate-spin" />
              : <Check size={13} weight="bold" />}
            {card.confirmLabel}
          </button>
          <button
            type="button"
            className="ade-cla-ghost"
            disabled={responding}
            data-testid="cloud-lane-approval-decline"
            onClick={onDecline}
          >
            Not now
          </button>
        </div>
      </div>

      {card.alwaysAllowOptions.length > 0 ? (
        <div className="ade-cla-always" data-testid="cloud-lane-approval-always-section">
          <div className="ade-cla-always-label">{alwaysHeading}</div>
          <div className="ade-cla-always-list" role="group" aria-label={alwaysHeading}>
            {card.alwaysAllowOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className="ade-cla-always-row"
                disabled={responding}
                data-testid={`cloud-lane-approval-${option.value}`}
                onClick={() => choose(option.value)}
              >
                <span className="ade-cla-always-row-icon" aria-hidden>
                  <AlwaysOptionIcon value={option.value} isScout={Boolean(scoutName)} />
                </span>
                <span className="ade-cla-always-row-label">{option.label}</span>
                {option.hint ? (
                  <span className="ade-cla-always-row-hint">{option.hint}</span>
                ) : null}
              </button>
            ))}
          </div>
          <p className="ade-cla-foot" data-testid="cloud-lane-approval-note">
            <span>{card.alwaysAllowNote} </span>
            <button
              type="button"
              className="ade-cla-settings-link"
              data-testid="cloud-lane-approval-settings-link"
              onClick={openLimitsSettings}
            >
              Change anytime in Settings › {BRAND.CLOUD_NAME}
            </button>
          </p>
        </div>
      ) : (
        <div className="ade-cla-foot-only">
          <button
            type="button"
            className="ade-cla-settings-link"
            data-testid="cloud-lane-approval-settings-link"
            onClick={openLimitsSettings}
          >
            Manage limits in Settings › {BRAND.CLOUD_NAME}
          </button>
        </div>
      )}

      {error ? (
        <div className="ade-cla-error">
          <CardError id="cloud-lane-approval-error" message={error} />
        </div>
      ) : null}
    </div>
  );
}

export function CloudLaneApprovalReceipt({
  card,
  resolution,
  answers,
}: {
  card: CloudLaneApprovalCardMetadata;
  resolution: "accepted" | "declined" | "cancelled" | null;
  answers?: Record<string, string | string[]> | undefined;
}) {
  const isMac = card.os === "mac";
  const logo = (
    <span className="ade-cla-receipt-icon" data-os={card.os} aria-hidden>
      {isMac ? <Desktop size={13} weight="duotone" /> : <Cloud size={13} weight="duotone" />}
    </span>
  );
  const subject = isMac ? `${BRAND.CLOUD_NAME} Mac lane` : `${BRAND.CLOUD_NAME} lane`;

  if (resolution === null) {
    return (
      <CardReceipt
        testId="cloud-lane-approval-receipt-open"
        logo={logo}
        state="open"
        before="Start "
        name={subject}
      />
    );
  }
  const raw = ownQuestionValue(answers, CLOUD_LANE_APPROVAL_QUESTION_ID);
  const picked = Array.isArray(raw) ? raw[0] : raw;
  const accepted = resolution === "accepted";
  let after: string;
  if (!accepted) {
    after = resolution === "declined" ? "not now" : "closed";
  } else if (isCloudLaneApprovalAlwaysValue(picked)) {
    const matched = card.alwaysAllowOptions.find((option) => option.value === picked);
    const scope = matched ? matched.label.replace(/^Always allow\s+/i, "") : "always allowed";
    after = `started and always allowed (${scope})`;
  } else {
    after = "started once";
  }
  return (
    <CardReceipt
      testId="cloud-lane-approval-receipt"
      logo={logo}
      state={accepted ? "done" : "not-done"}
      name={subject}
      after={after}
    />
  );
}
