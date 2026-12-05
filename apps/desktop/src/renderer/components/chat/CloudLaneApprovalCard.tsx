/**
 * Compact DAEX Cloud approval card (`CLOUD_LANE_APPROVAL_METADATA_KEY`) for
 * Linux lanes, Mac lanes, and the DAEX Cloud iPhone.
 *
 * Minimal closed state:
 * - One-line subject + concise specs/rate line.
 * - Single action row: split primary button (`Start it | ▾`) + `Not now` +
 *   quiet `What agents may do` link straight to Settings › DAEX Cloud ›
 *   `#cloud-agent-limits`.
 * - The three always-allow choices live inside the anchored popover menu on
 *   the Start split button so the card stays short and calm.
 *
 * Always user-only (`ADE_CLOUD_APPROVAL_METADATA_KEY` in `isUserOnlyConsentCard`):
 * no agent or parent chat can answer it or save an always-allow rule.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  CaretDown,
  ChatCircle,
  Check,
  Cloud,
  Desktop,
  DeviceMobile,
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
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { Z_LAYERS } from "../ui/zLayers";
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

function OsIcon({ os, size = 15 }: { os: CloudLaneApprovalCardMetadata["os"]; size?: number }) {
  if (os === "mac") return <Desktop size={size} weight="duotone" />;
  if (os === "iphone") return <DeviceMobile size={size} weight="duotone" />;
  return <Cloud size={size} weight="duotone" />;
}

function menuHeadingFor(os: CloudLaneApprovalCardMetadata["os"]): string {
  if (os === "mac") return `Always allow ${BRAND.CLOUD_NAME} Macs`;
  if (os === "iphone") return `Always allow ${BRAND.CLOUD_NAME} iPhone`;
  return "Always allow Linux lanes";
}

function subjectFor(os: CloudLaneApprovalCardMetadata["os"]): string {
  if (os === "mac") return `${BRAND.CLOUD_NAME} Mac lane`;
  if (os === "iphone") return `${BRAND.CLOUD_NAME} iPhone`;
  return `${BRAND.CLOUD_NAME} lane`;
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
  const [menuOpen, setMenuOpen] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuItemsRef = useRef<HTMLDivElement | null>(null);
  const hasAlwaysOptions = card.alwaysAllowOptions.length > 0;
  const isMenuVisible = menuOpen && hasAlwaysOptions && !responding;

  useEffect(() => {
    if (!isMenuVisible) return;
    const firstItem = menuItemsRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    firstItem?.focus();
  }, [isMenuVisible]);

  const closeMenu = (restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) {
      moreTriggerRef.current?.focus();
    }
  };

  const choose = (value: CloudLaneApprovalOptionValue) => {
    if (responding) return;
    setMenuOpen(false);
    onAnswer({ [CLOUD_LANE_APPROVAL_QUESTION_ID]: value });
  };

  const openLimitsSettings = () => {
    setMenuOpen(false);
    navigateToAppTarget({ kind: "settings", entryId: "integrations.ade-cloud-agent-limits" });
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = Array.from(
      menuItemsRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
    );
    if (items.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Home") {
      items[0]?.focus();
    } else if (event.key === "End") {
      items[items.length - 1]?.focus();
    } else if (event.key === "ArrowDown") {
      items[(currentIndex + 1 + items.length) % items.length]?.focus();
    } else {
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (isMenuVisible) {
        event.stopPropagation();
        closeMenu(true);
      } else if (!responding) {
        onDecline();
      }
      return;
    }
    if (event.key === "ArrowDown" && !isMenuVisible && hasAlwaysOptions && !responding) {
      event.preventDefault();
      setMenuOpen(true);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !isMenuVisible && !responding) {
      const target = event.target as HTMLElement | null;
      if (target && target.closest("button")) return;
      event.preventDefault();
      choose("yes");
    }
  };

  return (
    <div
      className="ade-cla-card"
      data-os={card.os}
      data-testid="cloud-lane-approval-card"
      role="region"
      aria-label={card.question}
      onKeyDown={handleKeyDown}
    >
      <div className="ade-cla-head">
        <span className="ade-cla-asker">
          {scoutName ? (
            <CtoAvatar look={scoutLook} size={15} state="idle" />
          ) : (
            <ProviderLogo family={askerFamily} size={13} />
          )}
          <span className="ade-cla-asker-name">{asker} asks</span>
        </span>
        <div className="ade-cla-head-actions">
          <button
            type="button"
            className="ade-cla-icon-btn"
            onClick={openLimitsSettings}
            title={`What agents may do in Settings › ${BRAND.CLOUD_NAME}`}
            aria-label={`Open What agents may do in Settings › ${BRAND.CLOUD_NAME}`}
            data-testid="cloud-lane-approval-settings-icon"
          >
            <GearSix size={13} weight="regular" />
          </button>
          <button
            type="button"
            className="ade-cla-icon-btn"
            disabled={responding}
            onClick={onDecline}
            title="Not now"
            aria-label="Not now"
            data-testid="cloud-lane-approval-close"
          >
            <X size={13} weight="regular" />
          </button>
        </div>
      </div>

      <div className="ade-cla-body">
        <div className="ade-cla-title-row">
          <span className="ade-cla-os-mark" data-os={card.os} aria-hidden>
            <OsIcon os={card.os} size={15} />
          </span>
          <div className="ade-cla-title-copy">
            <div className="ade-cla-question">{card.question}</div>
            {card.specsLine ? <div className="ade-cla-specs">{card.specsLine}</div> : null}
            {card.detailLine ? <div className="ade-cla-detail">{card.detailLine}</div> : null}
          </div>
        </div>

        {card.limitNotice ? (
          <div className="ade-cla-limit-notice" role="status" data-testid="cloud-lane-approval-limit-notice">
            <WarningCircle size={13} weight="fill" aria-hidden />
            <span>{card.limitNotice}</span>
          </div>
        ) : null}

        <div className="ade-cla-actions">
          <div className="ade-cla-actions-left">
            <div className="ade-cla-split" ref={splitRef} data-open={isMenuVisible ? "true" : "false"}>
              <button
                type="button"
                className="ade-cla-btn-primary"
                data-os={card.os}
                data-split={hasAlwaysOptions ? "true" : "false"}
                disabled={responding}
                onClick={() => choose("yes")}
                data-testid="cloud-lane-approval-confirm"
              >
                {responding ? (
                  <SpinnerGap size={13} className="ade-cla-spin" />
                ) : (
                  <Check size={13} weight="bold" />
                )}
                <span>{card.confirmLabel}</span>
              </button>

              {hasAlwaysOptions ? (
                <button
                  ref={moreTriggerRef}
                  type="button"
                  className="ade-cla-btn-split-trigger"
                  data-os={card.os}
                  disabled={responding}
                  aria-haspopup="menu"
                  aria-expanded={isMenuVisible}
                  aria-label="Always allow options"
                  title="Always allow options"
                  data-testid="cloud-lane-approval-more"
                  onClick={() => setMenuOpen((prev) => !prev)}
                >
                  <CaretDown size={11} weight="bold" className="ade-cla-caret" />
                </button>
              ) : null}

              <AnchoredMenu
                open={isMenuVisible}
                anchorRef={splitRef}
                onClose={() => closeMenu(Boolean(menuItemsRef.current?.closest('[role="menu"]')?.contains(document.activeElement)))}
                placement="top-start"
                offset={6}
                zIndex={Z_LAYERS.composerMenu}
                className="ade-cla-menu"
                role="menu"
                aria-label={menuHeadingFor(card.os)}
                data-testid="cloud-lane-approval-always-menu"
                remeasureKey={card.alwaysAllowOptions.length}
                onKeyDown={handleMenuKeyDown}
              >
                <div className="ade-cla-menu-heading">{menuHeadingFor(card.os)}</div>
                <div className="ade-cla-menu-items" ref={menuItemsRef}>
                  {card.alwaysAllowOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      role="menuitem"
                      className="ade-cla-menu-item"
                      disabled={responding}
                      data-testid={`cloud-lane-approval-${option.value}`}
                      onClick={() => choose(option.value)}
                    >
                      <span className="ade-cla-menu-icon" aria-hidden>
                        <AlwaysOptionIcon
                          value={option.value}
                          isScout={Boolean(scoutName) || option.hint === "On all machines"}
                        />
                      </span>
                      <span className="ade-cla-menu-text">
                        <span className="ade-cla-menu-label">{option.label}</span>
                        {option.hint ? <span className="ade-cla-menu-hint">{option.hint}</span> : null}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="ade-cla-menu-foot">
                  {card.alwaysAllowNote ? (
                    <div className="ade-cla-menu-note">{card.alwaysAllowNote}</div>
                  ) : null}
                  <button
                    type="button"
                    className="ade-cla-settings-link"
                    data-testid="cloud-lane-approval-menu-settings-link"
                    onClick={openLimitsSettings}
                  >
                    What agents may do
                  </button>
                </div>
              </AnchoredMenu>
            </div>

            <button
              type="button"
              className="ade-cla-btn-secondary"
              disabled={responding}
              onClick={onDecline}
              data-testid="cloud-lane-approval-decline"
            >
              Not now
            </button>
          </div>

          <button
            type="button"
            className="ade-cla-settings-link"
            data-testid="cloud-lane-approval-settings-link"
            onClick={openLimitsSettings}
          >
            What agents may do
          </button>
        </div>
      </div>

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
  const logo = (
    <span className="ade-cla-receipt-icon" data-os={card.os} aria-hidden>
      <OsIcon os={card.os} size={13} />
    </span>
  );
  const subject = subjectFor(card.os);
  const isWake = /^wake\b/i.test(card.confirmLabel);

  if (resolution === null) {
    return (
      <CardReceipt
        testId="cloud-lane-approval-receipt-open"
        logo={logo}
        state="open"
        before={isWake ? "Wake " : "Start "}
        name={subject}
      />
    );
  }
  const raw = ownQuestionValue(answers, CLOUD_LANE_APPROVAL_QUESTION_ID);
  const picked = Array.isArray(raw) ? raw[0] : raw;
  const accepted = resolution === "accepted";
  const verbPast = isWake ? "woke" : "started";
  let after: string;
  if (!accepted) {
    after = resolution === "declined" ? "not now" : "closed";
  } else if (isCloudLaneApprovalAlwaysValue(picked)) {
    const matched = card.alwaysAllowOptions.find((option) => option.value === picked);
    const scope = matched ? matched.label.replace(/^Always allow\s+/i, "") : "always allowed";
    after = `${verbPast} and always allowed (${scope})`;
  } else {
    after = `${verbPast} once`;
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
