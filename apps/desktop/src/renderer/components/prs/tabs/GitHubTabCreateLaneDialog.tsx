import { GitBranch, Warning } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import type {
  CreateLaneFromPrBranchArgs,
  CreateLaneFromPrBranchPreflight,
  CreateLaneFromPrBranchPreflightResult,
  CreateLaneFromPrBranchResult,
  GitHubPrListItem,
  GitHubPrSnapshot,
  LaneSummary,
  OpenProjectBinding,
} from "../../../../shared/types";
import {
  COLORS,
  LABEL_STYLE,
  MONO_FONT,
  SANS_FONT,
} from "../../lanes/laneDesignTokens";
import { Dialog } from "../../ui/dialog";
import { branchNameFromRef } from "./githubPrBranch";
import { prRouteCoordinatesEqual, prRouteCoordinatesKey } from "../prsRouteState";
import { isImeComposing } from "../../../lib/imeComposition";
import { BRAND } from "../../../../shared/brand";
import { useProjectPageShown } from "../../app/projectPageShown";

type CreateLaneFromPrBranchApi = {
  preflightCreateLaneFromPrBranch: (
    args: CreateLaneFromPrBranchArgs,
    pin?: OpenProjectBinding | null,
  ) => Promise<CreateLaneFromPrBranchPreflightResult>;
  createLaneFromPrBranch: (
    args: CreateLaneFromPrBranchArgs,
    pin?: OpenProjectBinding | null,
  ) => Promise<CreateLaneFromPrBranchResult>;
};

export function formatActionError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim() || "Action failed.";
}

export function createLaneFromPrBranchApi(): CreateLaneFromPrBranchApi {
  return window.ade.prs as typeof window.ade.prs & CreateLaneFromPrBranchApi;
}

export function createLaneFromPrBranchArgs(
  item: GitHubPrListItem,
  laneName?: string | null,
): CreateLaneFromPrBranchArgs {
  const trimmedName = laneName?.trim();
  return {
    repoOwner: item.repoOwner,
    repoName: item.repoName,
    githubPrNumber: item.githubPrNumber,
    ...(trimmedName ? { laneName: trimmedName } : {}),
  };
}

export function createLaneFromPrBranchRequestKey(item: GitHubPrListItem): string {
  return prRouteCoordinatesKey({
    prNumber: Number(item.githubPrNumber),
    repoOwner: item.repoOwner,
    repoName: item.repoName,
  });
}

function preflightText(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const message = preflightText(record.message) ?? preflightText(record.reason) ?? preflightText(record.summary);
    if (message) return message;
    try {
      return JSON.stringify(value);
    } catch {
      return "Conflict details unavailable.";
    }
  }
  return String(value);
}

function preflightPrNumber(preflight: CreateLaneFromPrBranchPreflight | null, item: GitHubPrListItem): number {
  return Number(preflight?.githubPrNumber ?? item.githubPrNumber);
}

function preflightTitle(preflight: CreateLaneFromPrBranchPreflight | null, item: GitHubPrListItem): string {
  return preflightText(preflight?.title) ?? item.title;
}

function preflightRemoteBranch(preflight: CreateLaneFromPrBranchPreflight | null, item: GitHubPrListItem): string {
  return preflightText(preflight?.remoteBranch) ?? preflightText(preflight?.headBranch) ?? item.headBranch ?? "---";
}

function preflightImportRef(preflight: CreateLaneFromPrBranchPreflight | null): string | null {
  return preflightText(preflight?.importBranchRef);
}

function preflightTargetLaneName(preflight: CreateLaneFromPrBranchPreflight | null, item: GitHubPrListItem): string {
  const remoteBranch = preflightRemoteBranch(preflight, item);
  const fallback = branchNameFromRef(remoteBranch);
  return preflightText(preflight?.targetLaneName) ?? (fallback || "New lane");
}

function preflightBaseBranch(preflight: CreateLaneFromPrBranchPreflight | null, item: GitHubPrListItem): string {
  return preflightText(preflight?.baseBranch) ?? item.baseBranch ?? "---";
}

function preflightBlockingConflict(preflight: CreateLaneFromPrBranchPreflight | null): string | null {
  return preflightText(preflight?.blockingConflict);
}

export function createLaneMappedPrId(result: CreateLaneFromPrBranchResult): string | null {
  return preflightText(result.pr?.id);
}

export function createLaneMappedLaneId(result: CreateLaneFromPrBranchResult): string | null {
  return preflightText(result.pr?.laneId) ?? preflightText(result.lane?.id);
}

export function createLaneMappedLaneName(result: CreateLaneFromPrBranchResult): string | null {
  return preflightText(result.lane?.name);
}

export function upsertLaneSummary(lanes: LaneSummary[], lane: LaneSummary): LaneSummary[] {
  const index = lanes.findIndex((entry) => entry.id === lane.id);
  if (index === -1) return [lane, ...lanes];
  const next = lanes.slice();
  next[index] = lane;
  return next;
}

/**
 * `lanes` should be every machine's lanes: a lane for this branch on any
 * machine means the PR already has a home, and a second checkout would fork it.
 */
export function canCreateLaneFromPrBranch(item: GitHubPrListItem, lanes: readonly LaneSummary[]): boolean {
  if (item.linkedPrId || item.scope !== "repo") return false;
  if (item.state !== "open" && item.state !== "draft") return false;
  const headBranch = branchNameFromRef(item.headBranch);
  if (!headBranch) return false;
  return !lanes.some((lane) => !lane.archivedAt && branchNameFromRef(lane.branchRef) === headBranch);
}

function sameGitHubPr(left: GitHubPrListItem, right: GitHubPrListItem): boolean {
  return prRouteCoordinatesEqual(
    {
      prNumber: Number(left.githubPrNumber),
      repoOwner: left.repoOwner,
      repoName: left.repoName,
    },
    {
      prNumber: Number(right.githubPrNumber),
      repoOwner: right.repoOwner,
      repoName: right.repoName,
    },
  );
}

export function patchSnapshotWithMappedPr(
  snapshot: GitHubPrSnapshot,
  item: GitHubPrListItem,
  args: {
    mappedPrId: string;
    laneId: string | null;
    laneName: string | null;
  },
): GitHubPrSnapshot {
  const patchItems = (items: GitHubPrListItem[]) => items.map((candidate) => {
    if (candidate.id !== item.id && !sameGitHubPr(candidate, item)) return candidate;
    return {
      ...candidate,
      linkedPrId: args.mappedPrId,
      linkedLaneId: args.laneId ?? candidate.linkedLaneId,
      linkedLaneName: args.laneName ?? candidate.linkedLaneName,
      adeKind: candidate.adeKind ?? "single",
    };
  });
  return {
    ...snapshot,
    repoPullRequests: patchItems(snapshot.repoPullRequests),
    externalPullRequests: patchItems(snapshot.externalPullRequests),
  };
}

export function CreateLaneFromPrBranchDialog({
  item,
  preflight,
  loading,
  error,
  onCancel,
  onConfirm,
  machineName = null,
  onAdeCloud = false,
}: {
  item: GitHubPrListItem;
  /** The lane goes to a new ADE Cloud computer, not a checkout here. */
  onAdeCloud?: boolean;
  /** The machine the lane will be created on, when there was a choice. */
  machineName?: string | null;
  preflight: CreateLaneFromPrBranchPreflight | null;
  loading: boolean;
  error: string | null;
  onCancel: () => void;
  /** Receives the (possibly edited) lane name the user wants to create. */
  onConfirm: (laneName: string) => void;
}) {
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const pageShown = useProjectPageShown();
  const requestKey = createLaneFromPrBranchRequestKey(item);
  const [laneName, setLaneName] = useState("");
  const seededRequestRef = useRef<string | null>(null);

  // Seed the field with the server's suggested name once per PR (and after the
  // preflight lands). Editing is sticky: a later render must not clobber what
  // the user typed.
  useEffect(() => {
    if (loading) return;
    if (seededRequestRef.current === requestKey) return;
    seededRequestRef.current = requestKey;
    setLaneName(preflightTargetLaneName(preflight, item));
  }, [item, loading, preflight, requestKey]);

  // The field is disabled while the preflight runs, so Radix's open-time focus
  // attempt on `initialFocusRef` is a no-op and never re-runs. Put focus in the
  // field as soon as it becomes editable, so keyboard and screen-reader users
  // land on the one control that takes input.
  useEffect(() => {
    if (loading) return;
    nameInputRef.current?.focus();
  }, [loading]);

  const blockingConflict = preflightBlockingConflict(preflight);
  const canConfirm = Boolean(preflight?.canCreate) && !loading && laneName.trim().length > 0;
  const sourceBranch = preflightRemoteBranch(preflight, item);
  const importRef = preflightImportRef(preflight);
  const rows = [
    ...(machineName ? [["Machine", machineName] as const] : []),
    ["PR", `#${preflightPrNumber(preflight, item)} ${preflightTitle(preflight, item)}`],
    ["Source branch", sourceBranch],
    ...(importRef && importRef !== sourceBranch ? [["Import ref", importRef] as const] : []),
    ["Base branch", preflightBaseBranch(preflight, item)],
  ] as const;

  const handleSubmit = () => {
    const trimmed = laneName.trim();
    if (!canConfirm || !trimmed) return;
    onConfirm(trimmed);
  };

  return (
    <Dialog
      // A page parked behind another project keeps the dialog's state but not
      // its window-wide portal; it shows again with the page.
      open={pageShown}
      onOpenChange={(open) => { if (!open) onCancel(); }}
      title="Create lane from PR branch"
      description={onAdeCloud
        ? `Check this pull request's branch out into a new lane on its own ${BRAND.CLOUD_NAME} computer. Give the lane a name you'll recognize in the Lanes tab.`
        : "Check this pull request's branch out into a local lane. Give the lane a name you'll recognize in the Lanes tab."}
      size="md"
      // Only point the primitive's open-time autofocus at the field once it is
      // enabled. While the preflight runs the field is disabled, so a focus
      // call on it is a no-op that would leave focus behind the modal; the
      // effect above owns focus and lands it the moment the field enables.
      initialFocusRef={loading ? undefined : nameInputRef}
      testId="create-lane-from-pr-dialog"
      actions={[
        { label: "Cancel", variant: "secondary", onClick: onCancel },
        {
          label: onAdeCloud ? `Create lane on ${BRAND.CLOUD_NAME}` : "Create lane",
          variant: "solid",
          icon: <GitBranch size={14} />,
          disabled: !canConfirm,
          onClick: handleSubmit,
        },
      ]}
    >
      <div style={{ display: "grid", gap: 14 }}>
        <label style={{ display: "grid", gap: 6 }}>
          <span style={LABEL_STYLE}>Lane name</span>
          <input
            ref={nameInputRef}
            type="text"
            value={laneName}
            disabled={loading}
            aria-label="Lane name"
            placeholder="New lane"
            onChange={(event) => setLaneName(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                handleSubmit();
              }
            }}
            style={{
              height: 34,
              padding: "0 10px",
              borderRadius: 8,
              border: `1px solid ${COLORS.border}`,
              background: COLORS.recessedBg,
              color: COLORS.textPrimary,
              fontFamily: SANS_FONT,
              fontSize: 12.5,
              outline: "none",
              opacity: loading ? 0.6 : 1,
            }}
          />
        </label>
        {loading ? (
          <div style={{ fontFamily: SANS_FONT, fontSize: 13, color: COLORS.textSecondary }}>
            Checking branch ownership and PR head availability...
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {rows.map(([label, value]) => (
              <div key={label} style={{ display: "grid", gridTemplateColumns: "120px minmax(0, 1fr)", gap: 12, alignItems: "baseline" }}>
                <div style={LABEL_STYLE}>{label}</div>
                <div style={{ fontFamily: label === "PR" ? SANS_FONT : MONO_FONT, fontSize: 12, color: COLORS.textSecondary, minWidth: 0, overflowWrap: "anywhere" }}>
                  {value}
                </div>
              </div>
            ))}
          </div>
        )}
        {blockingConflict ? (
          <div style={{
            display: "flex",
            gap: 10,
            padding: "10px 12px",
            borderRadius: 9,
            background: `color-mix(in srgb, ${COLORS.danger} 8%, transparent)`,
            border: `1px solid color-mix(in srgb, ${COLORS.danger} 18%, transparent)`,
            color: COLORS.danger,
            fontFamily: SANS_FONT,
            fontSize: 12,
            lineHeight: 1.5,
          }}>
            <Warning size={15} weight="fill" style={{ marginTop: 2, flexShrink: 0 }} />
            <span>{blockingConflict}</span>
          </div>
        ) : null}
        {error ? (
          <div style={{ color: COLORS.danger, fontFamily: SANS_FONT, fontSize: 12, lineHeight: 1.5 }}>
            {error}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
