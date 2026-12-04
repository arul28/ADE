/**
 * Shared contract for the DAEX Cloud lane-start approval card
 * (`providerMetadata.adeCloudLaneApproval`).
 *
 * The card always also sets `ADE_CLOUD_APPROVAL_METADATA_KEY: true` so every
 * build (old and new) treats it as a user-only consent card
 * (`isUserOnlyConsentCard`), and populates standard `questions[0].options` so
 * older apps that don't know this metadata still render "Start it" /
 * "Start the Mac" and Decline cleanly.
 */
import type { CloudAgentAlwaysAllowOs } from "./adeCloud";
import type { PendingInputRequest } from "./types/chat";

export const CLOUD_LANE_APPROVAL_METADATA_KEY = "adeCloudLaneApproval" as const;
export const CLOUD_LANE_APPROVAL_QUESTION_ID = "decision" as const;

export type CloudLaneApprovalAlwaysOptionValue = "always_agent" | "always_project" | "always_all";
export type CloudLaneApprovalOptionValue = "yes" | CloudLaneApprovalAlwaysOptionValue;

export type CloudLaneApprovalAlwaysOption = {
  value: CloudLaneApprovalAlwaysOptionValue;
  label: string;
  hint?: string | null;
};

export type CloudLaneApprovalCardMetadata = {
  v: 1;
  os: CloudAgentAlwaysAllowOs;
  question: string;
  /** Concise computer specs and credit rate. */
  specsLine: string;
  /** Optional extra detail (auto-size note for default Small, or Mac drive keep note). */
  detailLine?: string | null;
  /** Primary one-time confirm button label ("Start it" / "Start the Mac"). */
  confirmLabel: string;
  /** When shown because a limit blocked an already-allowed start, explains why. */
  limitNotice?: string | null;
  /** Secondary always-allow options (empty when already covered and blocked by a limit). */
  alwaysAllowOptions: CloudLaneApprovalAlwaysOption[];
  /** Plain-language explanation of what always-allow covers (explicit about Mac credits). */
  alwaysAllowNote: string;
};

const ALWAYS_VALUES: ReadonlySet<string> = new Set<CloudLaneApprovalAlwaysOptionValue>([
  "always_agent",
  "always_project",
  "always_all",
]);

export function isCloudLaneApprovalAlwaysValue(value: unknown): value is CloudLaneApprovalAlwaysOptionValue {
  return typeof value === "string" && ALWAYS_VALUES.has(value);
}

/** Parses `providerMetadata.adeCloudLaneApproval`, or returns null when absent/invalid. */
export function readCloudLaneApprovalCard(
  request: Pick<PendingInputRequest, "providerMetadata"> | null | undefined,
): CloudLaneApprovalCardMetadata | null {
  const raw = request?.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (entry.v !== 1) return null;
  const os = entry.os === "mac" ? "mac" : entry.os === "linux" ? "linux" : entry.os === "iphone" ? "iphone" : null;
  const question = typeof entry.question === "string" ? entry.question.trim() : "";
  const specsLine = typeof entry.specsLine === "string" ? entry.specsLine.trim() : "";
  const confirmLabel = typeof entry.confirmLabel === "string" ? entry.confirmLabel.trim() : "";
  const alwaysAllowNote = typeof entry.alwaysAllowNote === "string" ? entry.alwaysAllowNote.trim() : "";
  if (!os || !question || !confirmLabel) return null;

  const rawOptions = Array.isArray(entry.alwaysAllowOptions) ? entry.alwaysAllowOptions : [];
  const alwaysAllowOptions: CloudLaneApprovalAlwaysOption[] = [];
  for (const item of rawOptions) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const option = item as Record<string, unknown>;
    if (!isCloudLaneApprovalAlwaysValue(option.value)) continue;
    const label = typeof option.label === "string" ? option.label.trim() : "";
    if (!label) continue;
    const hint = typeof option.hint === "string" && option.hint.trim() ? option.hint.trim() : null;
    alwaysAllowOptions.push({ value: option.value, label, ...(hint ? { hint } : {}) });
  }

  const detailLine = typeof entry.detailLine === "string" && entry.detailLine.trim() ? entry.detailLine.trim() : null;
  const limitNotice = typeof entry.limitNotice === "string" && entry.limitNotice.trim() ? entry.limitNotice.trim() : null;

  return {
    v: 1,
    os,
    question,
    specsLine,
    ...(detailLine ? { detailLine } : {}),
    confirmLabel,
    ...(limitNotice ? { limitNotice } : {}),
    alwaysAllowOptions,
    alwaysAllowNote,
  };
}
