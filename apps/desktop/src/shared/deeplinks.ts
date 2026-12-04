import { LANE_SHARE_GRANT_ID_PATTERN } from "./laneShareDirectory";
import { isBotId } from "./types/bots";
// ---------------------------------------------------------------------------
// ADE deeplinks — URL builder + parser shared across main / renderer / CLI.
// ---------------------------------------------------------------------------
//
// Two surface forms, identical semantics:
//   ade://lane/<uuid>
//   ade://session/<id>[?lane=<uuid>&event=<seq>&offset=<bytes>]
//   ade://file/<repo-relative-path>[?line=<n>&lane=<uuid>]
//   ade://commit/<sha>[?lane=<uuid>]
//   ade://artifact/<id>
//   ade://bot/<scout id>          (DAEX Scouts; opens /bots/<id>)
//   ade://repo/<owner>/<repo>/branch/<branch>[?pr=<n>]
//   ade://pr/<owner>/<repo>/<number>[?tab=overview|files|checks]
//   ade://linear-issue/<ADE-123>[?branch=<branch>]
//   ade://settings/<entry-id>[?machine=<machine-id>]
//   ade://open/<place>
//   ade://invite/<CODE>
//   (`daex://…` parses exactly like `ade://…`; see ADE_DEEPLINK_SCHEMES)
//
//   https://ade-app.dev/open?type=<lane|session|file|commit|artifact|branch|pr|linear-issue|settings>&...
//   (param names: lane→id; session→id[+lane,event,offset]; file→path[+line,lane];
//    commit→sha[+lane]; artifact→id; branch→repo&branch[+pr]; pr→repo&number[+tab];
//    linear-issue→issue[+branch]; settings→id[+machine])
//
// `settings` names one card in Settings by its manifest id
// (`shared/settingsManifest.ts`); a chat draws it as a chip whose label is the
// manifest's, never the link text. `open` names a page from the short list in
// `shared/openPlaces.ts`. It has no https form, and the OS protocol handler
// refuses it: an `open` link runs only when a person clicks it in a chat.
//
// PR links may name the detail sub-tab to land on (`?tab=`). The value is
// parsed leniently: an unknown tab is dropped, never failing the whole link,
// so a link minted by a newer ADE still opens on an older one.
//
// The HTTPS form lives on apps/web; it attempts the ade:// upgrade in the
// browser and falls back to an install/marketing card if no handler is
// registered. Both forms parse to the same AppNavigationTarget shape.
//
// Machine-local targets (lane / session / commit / artifact) additionally
// carry a portable envelope (?repo=<owner>/<repo>&branch=..&pr=..&linear=..)
// so a receiver that cannot resolve the primary id can fall back to the
// branch, PR, or Linear issue — see DeeplinkEnvelope.

import { isUuid } from "./uuid";
import type { AppNavigationTarget } from "./types/core";
import { cloudInviteLink, parseCloudInviteCode } from "../../../account-directory/src/cloud/inviteCode";
import { BRAND } from "./brand";
import {
  ADE_DEEPLINK_SCHEME,
  hasAdeDeeplinkScheme,
  isAdeDeeplinkScheme,
} from "./deeplinkSchemes";

// The scheme helpers live in `./deeplinkSchemes` (light enough for the
// preload bundle); existing importers keep this path.
export {
  ADE_DEEPLINK_SCHEME,
  ADE_DEEPLINK_SCHEME_SOURCE,
  ADE_DEEPLINK_SCHEMES,
  ADE_DEEPLINK_URL_PREFIX_SOURCE,
  hasAdeDeeplinkScheme,
  isAdeDeeplinkScheme,
  withNewLinkScheme,
} from "./deeplinkSchemes";

/** The host `https://…/open` links are minted on: the old domain, which serves the hand-off page. */
export const ADE_DEEPLINK_HTTPS_HOST = BRAND.LEGACY_DOMAIN;
/**
 * Hosts whose `/open` links still parse: the old domain, and the web client's
 * own host, which `ade link --web` once minted. Every link minted now uses
 * {@link ADE_DEEPLINK_HTTPS_HOST}; its page hands off to the web client.
 */
export const ADE_DEEPLINK_LEGACY_HTTPS_HOSTS = ["ade.app", "app.ade-app.dev"] as const;
export const ADE_DEEPLINK_HTTPS_PATH = "/open";
export const ADE_DEEPLINK_HTTPS_BASE_URL = `https://${ADE_DEEPLINK_HTTPS_HOST}${ADE_DEEPLINK_HTTPS_PATH}`;

export type DeeplinkEnvelope = {
  repoOwner?: string;
  repoName?: string;
  branch?: string;
  prNumber?: number;
  linearIssue?: string;
};

/**
 * Exact account ownership for destinations that are only meaningful on the
 * machine and project that published them: chats, lanes and PR work. Every
 * link minted for sharing should carry it, so whoever opens it (desktop, the
 * web client, the phone) goes to that machine and project instead of guessing.
 */
export type DeeplinkOwnership = {
  accountMachineKey: string;
  projectId: string;
  /**
   * The owning project's absolute root, as carried by links minted before ADE
   * stopped stamping it (it leaked the publisher's username and directory
   * layout into every pasted link). Still parsed, never minted: it is what
   * rescues a legacy link whose `projectId` is the publisher's private uuid.
   */
  projectRoot?: string;
  /**
   * The account project of the owning folder (`ap_<32 hex>`), when the owner
   * knows it (`get_link_ownership`). A minted link adds it next to the pair,
   * as the phone does.
   */
  accountProjectId?: string;
};

/** The account project id pattern of the account directory (`ap_` and 32 hex). */
export const ACCOUNT_PROJECT_ID_PATTERN = /^ap_[0-9a-f]{32}$/;

export function isAccountProjectId(value: unknown): value is string {
  return typeof value === "string" && ACCOUNT_PROJECT_ID_PATTERN.test(value);
}

/** Link kinds that name the computer and project they belong to. */
export type OwnedDeeplinkTarget = Extract<DeeplinkTarget, { kind: "lane" | "session" | "pr" | "automation-run" }>;

export function deeplinkTargetTakesOwnership(target: DeeplinkTarget): target is OwnedDeeplinkTarget {
  return target.kind === "lane" || target.kind === "session" || target.kind === "pr" || target.kind === "automation-run";
}

/** The ownership a target carries, or null for a link any project can open. */
export function ownershipOfTarget(target: DeeplinkTarget | null | undefined): DeeplinkOwnership | null {
  if (!target || !deeplinkTargetTakesOwnership(target)) return null;
  const accountMachineKey = target.ownership?.accountMachineKey?.trim() ?? "";
  const projectId = target.ownership?.projectId?.trim() ?? "";
  if (!accountMachineKey || !projectId) return null;
  const projectRoot = target.ownership?.projectRoot?.trim() ?? "";
  return { accountMachineKey, projectId, ...(projectRoot ? { projectRoot } : {}) };
}

/** The ownership an answer named (`get_link_ownership`, the IPC), or null unless it named both halves. */
export function parseDeeplinkOwnership(value: unknown): DeeplinkOwnership | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const accountMachineKey = typeof record.accountMachineKey === "string" ? record.accountMachineKey.trim() : "";
  const projectId = typeof record.projectId === "string" ? record.projectId.trim() : "";
  if (!accountMachineKey || !projectId) return null;
  const accountProjectId = typeof record.accountProjectId === "string" ? record.accountProjectId.trim() : "";
  return { accountMachineKey, projectId, ...(isAccountProjectId(accountProjectId) ? { accountProjectId } : {}) };
}

/**
 * The account project a link names: its own `accountProjectId`, else the one
 * its ownership carries. Old links have neither and keep their old route.
 */
export function accountProjectIdOfTarget(target: DeeplinkTarget | null | undefined): string | null {
  if (!target || !deeplinkTargetTakesOwnership(target)) return null;
  const id = target.accountProjectId ?? target.ownership?.accountProjectId ?? null;
  return isAccountProjectId(id) ? id : null;
}

export type DeeplinkLaneTarget = {
  kind: "lane";
  laneId: string;
  envelope?: DeeplinkEnvelope;
  ownership?: DeeplinkOwnership;
  /** The account project (`accountProjectId=ap_…`). It may come without the pair. */
  accountProjectId?: string;
};
export type DeeplinkSessionTarget = {
  kind: "session";
  sessionId: string;
  laneId?: string;
  event?: number;
  offset?: number;
  envelope?: DeeplinkEnvelope;
  ownership?: DeeplinkOwnership;
  /** The account project (`accountProjectId=ap_…`). It may come without the pair. */
  accountProjectId?: string;
};
/**
 * One automation run (`ade://automation-run/<ruleId>/<runId>`): the desktop
 * opens the rule's History on that run. `session` names the chat the run
 * started, so the phone, which has no run list, can open that instead.
 */
export type DeeplinkAutomationRunTarget = {
  kind: "automation-run";
  ruleId: string;
  runId: string;
  sessionId?: string;
  ownership?: DeeplinkOwnership;
  /** The account project (`accountProjectId=ap_…`). It may come without the pair. */
  accountProjectId?: string;
};
export type DeeplinkFileTarget = {
  kind: "file";
  path: string;
  line?: number;
  laneId?: string;
};
export type DeeplinkCommitTarget = {
  kind: "commit";
  sha: string;
  laneId?: string;
  envelope?: DeeplinkEnvelope;
};
export type DeeplinkArtifactTarget = {
  kind: "artifact";
  artifactId: string;
  envelope?: DeeplinkEnvelope;
};
export type DeeplinkBranchTarget = {
  kind: "branch";
  repoOwner: string;
  repoName: string;
  branch: string;
  prNumber?: number;
};
/**
 * PR detail sub-tab a deeplink can land on. Structurally identical to the PRs
 * page's `PrDetailRouteTab` (`components/prs/prsRouteState.ts`) — kept here so
 * `shared/` stays free of renderer imports; the two are assignable both ways.
 */
export type DeeplinkPrDetailTab = "overview" | "files" | "checks";

const PR_DETAIL_TABS: ReadonlySet<string> = new Set<DeeplinkPrDetailTab>(["overview", "files", "checks"]);

/** Lenient: an unrecognized tab is dropped rather than failing the deeplink. */
export function parsePrDetailTabParam(raw: string | null | undefined): DeeplinkPrDetailTab | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  // `activity` is a PRs-page-only tab that predates the deeplink grammar; it
  // collapses to overview so an old copied URL still lands somewhere sane.
  if (normalized === "activity") return "overview";
  return PR_DETAIL_TABS.has(normalized) ? (normalized as DeeplinkPrDetailTab) : undefined;
}

export type DeeplinkPrTarget = {
  kind: "pr";
  repoOwner?: string;
  repoName?: string;
  prNumber: number;
  /** Detail sub-tab to open on. Omitted → the PRs page picks its own default. */
  detailTab?: DeeplinkPrDetailTab;
  ownership?: DeeplinkOwnership;
  /** The account project (`accountProjectId=ap_…`). It may come without the pair. */
  accountProjectId?: string;
};
/**
 * Linear hand-off form: Linear's "Open in coding tool" passes us the issue
 * identifier and (optionally) the Linear-generated branch name. The receiving
 * ADE install resolves the actual lane/repo locally via lane.linearIssue
 * lookup; the repo is not in the URL because Linear doesn't surface it.
 */
export type DeeplinkLinearIssueTarget = {
  kind: "linear-issue";
  issueIdentifier: string;
  branch?: string;
};

/** One card in Settings, by manifest id. `machineId` picks the Computer page's machine. */
export type DeeplinkSettingsTarget = {
  kind: "settings";
  entryId: string;
  machineId?: string;
};

/** A page from the `open` list (`shared/openPlaces.ts`). Chat clicks only. */
export type DeeplinkOpenPlaceTarget = {
  kind: "open";
  place: string;
};

/**
 * An ADE Cloud invite (`ade://invite/<CODE>`), opened by the website's invite
 * page: Settings › Account with the code filled in its box. Its https form is
 * the invite page itself (`https://ade-app.dev/invite/<CODE>`).
 */
export type DeeplinkInviteTarget = {
  kind: "invite";
  code: string;
};

/** Where an invite opens: the Account card, which holds the code box. */
export const INVITE_SETTINGS_ENTRY_ID = "account.profile";

/**
 * A lane another account shares with you (lane sharing). An address only:
 * the grant id names the share, and the account directory decides whether
 * this account may see it. `https://ade-app.dev/open?type=lane-share&id=<id>`
 * is the invite link (`laneShareInviteLink`).
 */
export type DeeplinkLaneShareTarget = {
  kind: "lane-share";
  grantId: string;
};


/**
 * One DAEX scout (`daex://bot/<id>`; `bot` in code). An address only: the
 * scout belongs to the account, so the link names no machine or project, and
 * the renderer opens the Scouts page's route for it (`BOT_ROUTE_PREFIX`).
 */
export type DeeplinkBotTarget = {
  kind: "bot";
  botId: string;
};

/** The renderer route a scout opens at (the Scouts tab's page for one scout). */
export const BOT_ROUTE_PREFIX = "/bots/";

export function botRoutePath(botId: string): string {
  return `${BOT_ROUTE_PREFIX}${encodeURIComponent(botId)}`;
}

export type DeeplinkTarget =
  | DeeplinkSettingsTarget
  | DeeplinkBotTarget
  | DeeplinkLaneShareTarget
  | DeeplinkOpenPlaceTarget
  | DeeplinkInviteTarget
  | DeeplinkLaneTarget
  | DeeplinkSessionTarget
  | DeeplinkAutomationRunTarget
  | DeeplinkFileTarget
  | DeeplinkCommitTarget
  | DeeplinkArtifactTarget
  | DeeplinkBranchTarget
  | DeeplinkPrTarget
  | DeeplinkLinearIssueTarget;

// GitHub: owner 1-39 chars [A-Za-z0-9-]; repo can include _.-, no path separators.
const GH_OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const GH_REPO_RE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/;
// Linear identifiers: team key (letters + optional digits, 1-10 chars) + dash + issue number.
// Example: ADE-123, LIN-512, FOO2-99.
const LINEAR_ID_RE = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,9}$/;
// Branch refs are permissive but ADE rejects traversal + control chars.
const BRANCH_BAD_RE = /(^|\/)\.\.($|\/)|[\x00-\x1f\x7f]/;
const OPAQUE_ID_BAD_RE = /[\x00-\x1f\x7f]/;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
// Manifest ids (`agents.provider.claude`) and place names (`prs`). Checked for
// shape only: whether the id is a real setting is the reader's call, so a link
// from a newer ADE still parses on an older one and simply draws no chip.
const SETTINGS_ENTRY_ID_RE = /^[a-z0-9][a-z0-9.-]{0,95}$/;
const OPEN_PLACE_RE = /^[a-z][a-z0-9-]{0,39}$/;

function isValidGhOwner(value: string): boolean {
  return GH_OWNER_RE.test(value);
}

function isValidGhRepo(value: string): boolean {
  return GH_REPO_RE.test(value) && value !== "." && value !== "..";
}

function isValidLinearIdentifier(value: string): boolean {
  return LINEAR_ID_RE.test(value);
}

function isValidBranch(value: string): boolean {
  if (!value || value.length > 255) return false;
  if (value.startsWith("/") || value.endsWith("/") || value.endsWith(".lock")) return false;
  if (BRANCH_BAD_RE.test(value)) return false;
  return true;
}

function isValidOpaqueId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (OPAQUE_ID_BAD_RE.test(trimmed)) return false;
  return true;
}

/**
 * Repo-relative file path rule shared by the parser AND by trusted-input
 * boundaries that bypass URL parsing (the `app/navigate` RPC, renderer
 * dispatch). Rejects traversal, absolute paths, drive letters, backslashes,
 * and control characters.
 */
export function isValidRepoRelativePath(value: string): boolean {
  if (!value || value.length > 1024) return false;
  if (value.startsWith("/") || value.endsWith("/")) return false;
  if (value.includes("\\") || /^[A-Za-z]:/.test(value)) return false;
  if (OPAQUE_ID_BAD_RE.test(value)) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Commit sha rule shared with non-URL boundaries (7-40 hex chars). */
export function isValidCommitSha(value: string): boolean {
  return COMMIT_SHA_RE.test(value);
}

function parseNonNegativeIntParam(raw: string | null): number | undefined | null {
  if (raw == null) return undefined;
  if (!/^\d{1,15}$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function appendEnvelopeParams(params: URLSearchParams, envelope: DeeplinkEnvelope | undefined): void {
  if (!envelope) return;
  if (envelope.repoOwner && envelope.repoName) params.set("repo", `${envelope.repoOwner}/${envelope.repoName}`);
  if (envelope.branch) params.set("branch", envelope.branch);
  if (envelope.prNumber != null) params.set("pr", String(envelope.prNumber));
  if (envelope.linearIssue) params.set("linear", envelope.linearIssue);
}

function appendOwnershipParams(
  params: URLSearchParams,
  ownership: DeeplinkOwnership | undefined,
  accountProjectId?: string,
): void {
  // The old pair stays and the account id is added (the phone mints the same).
  const id = accountProjectId ?? ownership?.accountProjectId;
  if (ownership) {
    params.set("accountMachineKey", ownership.accountMachineKey);
    params.set("projectId", ownership.projectId);
  }
  if (isAccountProjectId(id)) params.set("accountProjectId", id);
  if (!ownership) return;
  // `projectRoot` is intentionally not re-emitted: it is a parse-only
  // compatibility field, and minting it would put a local absolute path back
  // into every shareable link.
}

/** Longest project root a deeplink may carry out of the URL. */
const MAX_DEEPLINK_PROJECT_ROOT_LENGTH = 4_096;

/**
 * The link's ownership pair and its `accountProjectId`. A link may carry the
 * account id alone. A value that is not an account project id breaks the
 * link, as on the phone.
 */
function readOwnershipParams(
  searchParams: URLSearchParams,
  rawUrl: string,
):
  | { ok: true; ownership?: DeeplinkOwnership; accountProjectId?: string }
  | { ok: false; error: ParseError; rawUrl: string } {
  const rawAccountProjectId = searchParams.get("accountProjectId");
  const accountProjectId = rawAccountProjectId?.trim() ?? "";
  if (rawAccountProjectId != null && !isAccountProjectId(accountProjectId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid account project id" }, rawUrl };
  }
  const pair = readOwnershipPair(searchParams, rawUrl);
  if (!pair.ok || !accountProjectId) return pair;
  return { ...pair, accountProjectId };
}

function readOwnershipPair(
  searchParams: URLSearchParams,
  rawUrl: string,
):
  | { ok: true; ownership?: DeeplinkOwnership }
  | { ok: false; error: ParseError; rawUrl: string } {
  const accountMachineKey = searchParams.get("accountMachineKey")?.trim() ?? "";
  const projectId = searchParams.get("projectId")?.trim() ?? "";
  if (!accountMachineKey && !projectId) return { ok: true };
  if (!accountMachineKey || !projectId) {
    return {
      ok: false,
      error: {
        kind: "malformed",
        reason: "accountMachineKey and projectId must be provided together",
      },
      rawUrl,
    };
  }
  if (
    accountMachineKey.length > 128
    || projectId.length > 512
    || !isValidOpaqueId(accountMachineKey)
    || !isValidOpaqueId(projectId)
  ) {
    return {
      ok: false,
      error: { kind: "malformed", reason: "invalid destination ownership" },
      rawUrl,
    };
  }
  // Legacy-only, and never required: a link that omits it (every link minted
  // today) still resolves through the canonical project id, so an
  // over-long value is dropped rather than failing the whole link.
  const projectRoot = searchParams.get("projectRoot")?.trim() ?? "";
  const carriesProjectRoot =
    projectRoot.length > 0 && projectRoot.length <= MAX_DEEPLINK_PROJECT_ROOT_LENGTH;
  return {
    ok: true,
    ownership: {
      accountMachineKey,
      projectId,
      ...(carriesProjectRoot ? { projectRoot } : {}),
    },
  };
}

function readEnvelopeParams(searchParams: URLSearchParams): DeeplinkEnvelope | undefined {
  const envelope: DeeplinkEnvelope = {};
  const repo = searchParams.get("repo");
  if (repo) {
    const slash = repo.indexOf("/");
    if (slash > 0 && slash < repo.length - 1) {
      const owner = repo.slice(0, slash);
      const name = repo.slice(slash + 1);
      if (isValidGhOwner(owner) && isValidGhRepo(name)) {
        envelope.repoOwner = owner;
        envelope.repoName = name;
      }
    }
  }
  const branch = searchParams.get("branch");
  if (branch && isValidBranch(branch)) envelope.branch = branch;
  const pr = parseNonNegativeIntParam(searchParams.get("pr"));
  if (typeof pr === "number" && pr >= 1) envelope.prNumber = pr;
  const linear = searchParams.get("linear");
  if (linear && isValidLinearIdentifier(linear)) envelope.linearIssue = linear;
  return Object.keys(envelope).length > 0 ? envelope : undefined;
}

export function isAdeDeeplinkHttpsHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === ADE_DEEPLINK_HTTPS_HOST
    || ADE_DEEPLINK_LEGACY_HTTPS_HOSTS.some((legacyHost) => legacyHost === normalized);
}

function encodeBranchSegment(branch: string): string {
  return branch
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function decodeBranchPath(path: string): string {
  return path
    .split("/")
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join("/");
}

export type BuildOptions = {
  form?: "ade" | "https";
};

export function buildDeeplink(target: DeeplinkTarget, options: BuildOptions = {}): string {
  // `open` has no https form: it must never run from outside a chat.
  if (target.kind === "open") return buildAdeUrl(target);
  // An invite's https form is the website's invite page.
  if (target.kind === "invite") return (options.form ?? "https") === "ade" ? buildAdeUrl(target) : cloudInviteLink(target.code);
  return (options.form ?? "https") === "ade" ? buildAdeUrl(target) : buildHttpsUrl(target);
}

export function buildAdePrUrl(pr: {
  repoOwner: string;
  repoName: string;
  githubPrNumber: number;
  detailTab?: DeeplinkPrDetailTab;
}): string {
  return buildDeeplink({
    kind: "pr",
    repoOwner: pr.repoOwner,
    repoName: pr.repoName,
    prNumber: pr.githubPrNumber,
    ...(pr.detailTab ? { detailTab: pr.detailTab } : {}),
  });
}

function buildAdeUrl(target: DeeplinkTarget): string {
  switch (target.kind) {
    case "lane": {
      const params = new URLSearchParams();
      appendEnvelopeParams(params, target.envelope);
      appendOwnershipParams(params, target.ownership, target.accountProjectId);
      const qs = params.toString();
      const base = `${ADE_DEEPLINK_SCHEME}://lane/${encodeURIComponent(target.laneId)}`;
      return qs ? `${base}?${qs}` : base;
    }
    case "session": {
      const params = new URLSearchParams();
      if (target.laneId) params.set("lane", target.laneId);
      if (target.event != null) params.set("event", String(target.event));
      if (target.offset != null) params.set("offset", String(target.offset));
      appendEnvelopeParams(params, target.envelope);
      appendOwnershipParams(params, target.ownership, target.accountProjectId);
      const qs = params.toString();
      const base = `${ADE_DEEPLINK_SCHEME}://session/${encodeURIComponent(target.sessionId)}`;
      return qs ? `${base}?${qs}` : base;
    }
    case "file": {
      const params = new URLSearchParams();
      if (target.line != null) params.set("line", String(target.line));
      if (target.laneId) params.set("lane", target.laneId);
      const qs = params.toString();
      const base = `${ADE_DEEPLINK_SCHEME}://file/${encodeBranchSegment(target.path)}`;
      return qs ? `${base}?${qs}` : base;
    }
    case "automation-run": {
      const params = new URLSearchParams();
      if (target.sessionId) params.set("session", target.sessionId);
      appendOwnershipParams(params, target.ownership, target.accountProjectId);
      const qs = params.toString();
      const base = `${ADE_DEEPLINK_SCHEME}://automation-run/${encodeURIComponent(target.ruleId)}/${encodeURIComponent(target.runId)}`;
      return qs ? `${base}?${qs}` : base;
    }
    case "commit": {
      const params = new URLSearchParams();
      if (target.laneId) params.set("lane", target.laneId);
      appendEnvelopeParams(params, target.envelope);
      const qs = params.toString();
      const base = `${ADE_DEEPLINK_SCHEME}://commit/${encodeURIComponent(target.sha)}`;
      return qs ? `${base}?${qs}` : base;
    }
    case "artifact": {
      const params = new URLSearchParams();
      appendEnvelopeParams(params, target.envelope);
      const qs = params.toString();
      const base = `${ADE_DEEPLINK_SCHEME}://artifact/${encodeURIComponent(target.artifactId)}`;
      return qs ? `${base}?${qs}` : base;
    }
    case "branch": {
      const base = `${ADE_DEEPLINK_SCHEME}://repo/${encodeURIComponent(target.repoOwner)}/${encodeURIComponent(target.repoName)}/branch/${encodeBranchSegment(target.branch)}`;
      return target.prNumber ? `${base}?pr=${target.prNumber}` : base;
    }
    case "pr": {
      const params = new URLSearchParams();
      if (target.detailTab) params.set("tab", target.detailTab);
      appendOwnershipParams(params, target.ownership, target.accountProjectId);
      const base = target.repoOwner && target.repoName
        ? `${ADE_DEEPLINK_SCHEME}://pr/${encodeURIComponent(target.repoOwner)}/${encodeURIComponent(target.repoName)}/${target.prNumber}`
        : `${ADE_DEEPLINK_SCHEME}://pr/${target.prNumber}`;
      const qs = params.toString();
      return qs ? `${base}?${qs}` : base;
    }
    case "linear-issue": {
      const base = `${ADE_DEEPLINK_SCHEME}://linear-issue/${encodeURIComponent(target.issueIdentifier)}`;
      return target.branch ? `${base}?branch=${encodeURIComponent(target.branch)}` : base;
    }
    case "settings": {
      const base = `${ADE_DEEPLINK_SCHEME}://settings/${encodeURIComponent(target.entryId)}`;
      return target.machineId ? `${base}?machine=${encodeURIComponent(target.machineId)}` : base;
    }
    case "lane-share":
      return `${ADE_DEEPLINK_SCHEME}://lane-share/${encodeURIComponent(target.grantId)}`;
    case "bot":
      return `${ADE_DEEPLINK_SCHEME}://bot/${encodeURIComponent(target.botId)}`;
    case "open":
      return `${ADE_DEEPLINK_SCHEME}://open/${encodeURIComponent(target.place)}`;
    case "invite":
      return `${ADE_DEEPLINK_SCHEME}://invite/${encodeURIComponent(target.code)}`;
  }
}

function buildHttpsUrl(target: Exclude<DeeplinkTarget, DeeplinkOpenPlaceTarget | DeeplinkInviteTarget>): string {
  const params = new URLSearchParams();
  switch (target.kind) {
    case "lane":
      params.set("type", "lane");
      params.set("id", target.laneId);
      appendEnvelopeParams(params, target.envelope);
      appendOwnershipParams(params, target.ownership, target.accountProjectId);
      break;
    case "session":
      params.set("type", "session");
      params.set("id", target.sessionId);
      if (target.laneId) params.set("lane", target.laneId);
      if (target.event != null) params.set("event", String(target.event));
      if (target.offset != null) params.set("offset", String(target.offset));
      appendEnvelopeParams(params, target.envelope);
      appendOwnershipParams(params, target.ownership, target.accountProjectId);
      break;
    case "automation-run":
      params.set("type", "automation-run");
      params.set("rule", target.ruleId);
      params.set("id", target.runId);
      if (target.sessionId) params.set("session", target.sessionId);
      appendOwnershipParams(params, target.ownership, target.accountProjectId);
      break;
    case "file":
      params.set("type", "file");
      params.set("path", target.path);
      if (target.line != null) params.set("line", String(target.line));
      if (target.laneId) params.set("lane", target.laneId);
      break;
    case "commit":
      params.set("type", "commit");
      params.set("sha", target.sha);
      if (target.laneId) params.set("lane", target.laneId);
      appendEnvelopeParams(params, target.envelope);
      break;
    case "artifact":
      params.set("type", "artifact");
      params.set("id", target.artifactId);
      appendEnvelopeParams(params, target.envelope);
      break;
    case "branch":
      params.set("type", "branch");
      params.set("repo", `${target.repoOwner}/${target.repoName}`);
      params.set("branch", target.branch);
      if (target.prNumber) params.set("pr", String(target.prNumber));
      break;
    case "pr":
      params.set("type", "pr");
      if (target.repoOwner && target.repoName) {
        params.set("repo", `${target.repoOwner}/${target.repoName}`);
      }
      params.set("number", String(target.prNumber));
      if (target.detailTab) params.set("tab", target.detailTab);
      appendOwnershipParams(params, target.ownership, target.accountProjectId);
      break;
    case "linear-issue":
      params.set("type", "linear-issue");
      params.set("issue", target.issueIdentifier);
      if (target.branch) params.set("branch", target.branch);
      break;
    case "settings":
      params.set("type", "settings");
      params.set("id", target.entryId);
      if (target.machineId) params.set("machine", target.machineId);
      break;
    case "lane-share":
      params.set("type", "lane-share");
      params.set("id", target.grantId);
      break;
    case "bot":
      params.set("type", "bot");
      params.set("id", target.botId);
      break;
  }
  return `${ADE_DEEPLINK_HTTPS_BASE_URL}?${params.toString()}`;
}

export type ParseError =
  | { kind: "empty" }
  | { kind: "unsupported_scheme"; scheme: string }
  | { kind: "unsupported_host"; host: string }
  | { kind: "unknown_type"; type: string }
  | { kind: "malformed"; reason: string };

export type ParseResult =
  | { ok: true; target: DeeplinkTarget; rawUrl: string }
  | { ok: false; error: ParseError; rawUrl: string };

export function parseDeeplink(rawUrl: string): ParseResult {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { ok: false, error: { kind: "empty" }, rawUrl: rawUrl ?? "" };
  }
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: { kind: "malformed", reason: "not a URL" }, rawUrl };
  }
  if (isAdeDeeplinkScheme(url.protocol)) return parseAdeUrl(url, rawUrl);
  if (url.protocol === "https:") {
    if (!isAdeDeeplinkHttpsHost(url.hostname)) {
      return { ok: false, error: { kind: "unsupported_host", host: url.hostname }, rawUrl };
    }
    if (url.pathname !== ADE_DEEPLINK_HTTPS_PATH) {
      return { ok: false, error: { kind: "malformed", reason: "expected /open path" }, rawUrl };
    }
    return parseHttpsParams(url, rawUrl);
  }
  return {
    ok: false,
    error: { kind: "unsupported_scheme", scheme: url.protocol.replace(/:$/, "") },
    rawUrl,
  };
}

function parseAdeUrl(url: URL, rawUrl: string): ParseResult {
  const host = url.host.toLowerCase();
  const pathSegments = url.pathname.split("/").filter(Boolean);

  if (host === "lane") {
    const laneId = pathSegments[0] ? safeDecode(pathSegments[0]) : "";
    if (!laneId || !isUuid(laneId)) {
      return { ok: false, error: { kind: "malformed", reason: "invalid lane id" }, rawUrl };
    }
    return buildLaneTarget(laneId, url.searchParams, rawUrl);
  }

  if (host === "session") {
    const sessionId = pathSegments[0] ? safeDecode(pathSegments[0]) : "";
    if (!isValidOpaqueId(sessionId)) {
      return { ok: false, error: { kind: "malformed", reason: "invalid session id" }, rawUrl };
    }
    return buildSessionTarget(sessionId, url.searchParams, rawUrl);
  }

  if (host === "automation-run") {
    if (pathSegments.length !== 2) {
      return { ok: false, error: { kind: "malformed", reason: "expected automation-run/<rule>/<run>" }, rawUrl };
    }
    return buildAutomationRunTarget(safeDecode(pathSegments[0]), safeDecode(pathSegments[1]), url.searchParams, rawUrl);
  }

  if (host === "file") return buildFileTarget(decodeBranchPath(pathSegments.join("/")), url.searchParams, rawUrl);

  if (host === "commit") {
    const sha = pathSegments[0] ? safeDecode(pathSegments[0]) : "";
    return buildCommitTarget(sha, url.searchParams, rawUrl);
  }

  if (host === "artifact") {
    const artifactId = pathSegments[0] ? safeDecode(pathSegments[0]) : "";
    return buildArtifactTarget(artifactId, url.searchParams, rawUrl);
  }

  if (host === "repo") {
    if (pathSegments.length < 4 || pathSegments[2] !== "branch") {
      return { ok: false, error: { kind: "malformed", reason: "expected repo/<owner>/<repo>/branch/<branch>" }, rawUrl };
    }
    return buildBranchTarget(
      safeDecode(pathSegments[0]),
      safeDecode(pathSegments[1]),
      decodeBranchPath(pathSegments.slice(3).join("/")),
      url.searchParams.get("pr"),
      rawUrl,
    );
  }

  if (host === "pr") {
    if (pathSegments.length === 1) {
      return buildPrTarget(
        "",
        "",
        pathSegments[0],
        url.searchParams.get("tab"),
        rawUrl,
      );
    }
    if (pathSegments.length !== 3) {
      return { ok: false, error: { kind: "malformed", reason: "expected pr/<owner>/<repo>/<number>" }, rawUrl };
    }
    return buildPrTarget(
      safeDecode(pathSegments[0]),
      safeDecode(pathSegments[1]),
      pathSegments[2],
      url.searchParams.get("tab"),
      rawUrl,
    );
  }

  if (host === "linear-issue") {
    if (pathSegments.length < 1) {
      return { ok: false, error: { kind: "malformed", reason: "expected linear-issue/<id>" }, rawUrl };
    }
    const issueIdentifier = safeDecode(pathSegments[0]);
    if (!isValidLinearIdentifier(issueIdentifier)) {
      return { ok: false, error: { kind: "malformed", reason: "invalid linear identifier" }, rawUrl };
    }
    const branchParam = url.searchParams.get("branch") ?? undefined;
    if (branchParam != null && !isValidBranch(branchParam)) {
      return { ok: false, error: { kind: "malformed", reason: "invalid branch" }, rawUrl };
    }
    return {
      ok: true,
      target: { kind: "linear-issue", issueIdentifier, ...(branchParam ? { branch: branchParam } : {}) },
      rawUrl,
    };
  }

  if (host === "settings") {
    if (pathSegments.length !== 1) {
      return { ok: false, error: { kind: "malformed", reason: "expected settings/<id>" }, rawUrl };
    }
    return buildSettingsTarget(safeDecode(pathSegments[0]), url.searchParams, rawUrl);
  }

  if (host === "invite") {
    const code = pathSegments.length === 1 ? parseCloudInviteCode(safeDecode(pathSegments[0])) : null;
    if (!code) return { ok: false, error: { kind: "malformed", reason: "invalid invite code" }, rawUrl };
    return { ok: true, target: { kind: "invite", code }, rawUrl };
  }

  if (host === "lane-share") {
    return buildLaneShareTarget(pathSegments.length === 1 ? safeDecode(pathSegments[0]) : "", rawUrl);
  }

  if (host === "bot") {
    return buildBotTarget(pathSegments.length === 1 ? safeDecode(pathSegments[0]) : "", rawUrl);
  }

  if (host === "open") {
    const place = pathSegments[0] ? safeDecode(pathSegments[0]).toLowerCase() : "";
    if (pathSegments.length !== 1 || !OPEN_PLACE_RE.test(place)) {
      return { ok: false, error: { kind: "malformed", reason: "invalid place" }, rawUrl };
    }
    return { ok: true, target: { kind: "open", place }, rawUrl };
  }

  return { ok: false, error: { kind: "unknown_type", type: host }, rawUrl };
}

function buildBotTarget(botIdRaw: string, rawUrl: string): ParseResult {
  const botId = botIdRaw.trim();
  if (!isBotId(botId)) return { ok: false, error: { kind: "malformed", reason: "invalid scout id" }, rawUrl };
  return { ok: true, target: { kind: "bot", botId }, rawUrl };
}

function buildLaneShareTarget(grantIdRaw: string, rawUrl: string): ParseResult {
  const grantId = grantIdRaw.trim();
  if (!LANE_SHARE_GRANT_ID_PATTERN.test(grantId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid lane share id" }, rawUrl };
  }
  return { ok: true, target: { kind: "lane-share", grantId }, rawUrl };
}

function buildSettingsTarget(entryIdRaw: string, searchParams: URLSearchParams, rawUrl: string): ParseResult {
  const entryId = entryIdRaw.trim().toLowerCase();
  if (!SETTINGS_ENTRY_ID_RE.test(entryId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid setting id" }, rawUrl };
  }
  const machineId = searchParams.get("machine")?.trim() ?? "";
  if (machineId && !isValidOpaqueId(machineId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid machine id" }, rawUrl };
  }
  return { ok: true, target: { kind: "settings", entryId, ...(machineId ? { machineId } : {}) }, rawUrl };
}

function parseHttpsParams(url: URL, rawUrl: string): ParseResult {
  const type = (url.searchParams.get("type") ?? "").toLowerCase();
  if (type === "lane") {
    const laneId = url.searchParams.get("id") ?? "";
    if (!isUuid(laneId)) return { ok: false, error: { kind: "malformed", reason: "invalid lane id" }, rawUrl };
    return buildLaneTarget(laneId, url.searchParams, rawUrl);
  }
  if (type === "session") {
    const sessionId = url.searchParams.get("id") ?? "";
    if (!isValidOpaqueId(sessionId)) {
      return { ok: false, error: { kind: "malformed", reason: "invalid session id" }, rawUrl };
    }
    return buildSessionTarget(sessionId, url.searchParams, rawUrl);
  }
  if (type === "automation-run") {
    return buildAutomationRunTarget(url.searchParams.get("rule") ?? "", url.searchParams.get("id") ?? "", url.searchParams, rawUrl);
  }
  if (type === "file") return buildFileTarget(url.searchParams.get("path") ?? "", url.searchParams, rawUrl);
  if (type === "commit") return buildCommitTarget(url.searchParams.get("sha") ?? "", url.searchParams, rawUrl);
  if (type === "artifact") return buildArtifactTarget(url.searchParams.get("id") ?? "", url.searchParams, rawUrl);
  if (type === "branch" || type === "pr") {
    const repoCombined = url.searchParams.get("repo") ?? "";
    const slash = repoCombined.indexOf("/");
    if (
      type === "branch"
      && (slash <= 0 || slash === repoCombined.length - 1)
    ) {
      return { ok: false, error: { kind: "malformed", reason: "expected repo=owner/name" }, rawUrl };
    }
    const owner = slash > 0 ? repoCombined.slice(0, slash) : "";
    const repo = slash > 0 ? repoCombined.slice(slash + 1) : "";
    if (type === "branch") {
      return buildBranchTarget(owner, repo, url.searchParams.get("branch") ?? "", url.searchParams.get("pr"), rawUrl);
    }
    return buildPrTarget(
      owner,
      repo,
      url.searchParams.get("number") ?? "",
      url.searchParams.get("tab"),
      rawUrl,
    );
  }
  if (type === "linear-issue") {
    const issueIdentifier = url.searchParams.get("issue") ?? "";
    if (!isValidLinearIdentifier(issueIdentifier)) {
      return { ok: false, error: { kind: "malformed", reason: "invalid linear identifier" }, rawUrl };
    }
    const branchParam = url.searchParams.get("branch") ?? undefined;
    if (branchParam != null && !isValidBranch(branchParam)) {
      return { ok: false, error: { kind: "malformed", reason: "invalid branch" }, rawUrl };
    }
    return {
      ok: true,
      target: { kind: "linear-issue", issueIdentifier, ...(branchParam ? { branch: branchParam } : {}) },
      rawUrl,
    };
  }
  if (type === "settings") return buildSettingsTarget(url.searchParams.get("id") ?? "", url.searchParams, rawUrl);
  if (type === "lane-share") return buildLaneShareTarget(url.searchParams.get("id") ?? "", rawUrl);
  if (type === "bot") return buildBotTarget(url.searchParams.get("id") ?? "", rawUrl);
  return { ok: false, error: { kind: "unknown_type", type }, rawUrl };
}

/** Shared branch-target assembly for the ade:// and https:// parse paths. */
function buildBranchTarget(
  owner: string,
  repo: string,
  branch: string,
  prRaw: string | null,
  rawUrl: string,
): ParseResult {
  if (!isValidGhOwner(owner)) return { ok: false, error: { kind: "malformed", reason: "invalid owner" }, rawUrl };
  if (!isValidGhRepo(repo)) return { ok: false, error: { kind: "malformed", reason: "invalid repo" }, rawUrl };
  if (!isValidBranch(branch)) return { ok: false, error: { kind: "malformed", reason: "invalid branch" }, rawUrl };
  const prNumber = prRaw ? Number(prRaw) : undefined;
  if (prRaw != null && (!Number.isInteger(prNumber) || prNumber == null || prNumber < 1)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid pr number" }, rawUrl };
  }
  return { ok: true, target: { kind: "branch", repoOwner: owner, repoName: repo, branch, prNumber }, rawUrl };
}

/** Shared pr-target assembly for the ade:// and https:// parse paths. */
function buildPrTarget(
  owner: string,
  repo: string,
  numberRaw: string,
  detailTabRaw: string | null,
  rawUrl: string,
): ParseResult {
  const hasRepoIdentity = Boolean(owner || repo);
  if (hasRepoIdentity && !isValidGhOwner(owner)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid owner" }, rawUrl };
  }
  if (hasRepoIdentity && !isValidGhRepo(repo)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid repo" }, rawUrl };
  }
  const number = Number(numberRaw);
  if (!Number.isInteger(number) || number < 1) {
    return { ok: false, error: { kind: "malformed", reason: "invalid pr number" }, rawUrl };
  }
  const detailTab = parsePrDetailTabParam(detailTabRaw);
  const ownershipResult = readOwnershipParams(new URL(rawUrl).searchParams, rawUrl);
  if (!ownershipResult.ok) return ownershipResult;
  if (!hasRepoIdentity && !ownershipResult.ownership && !ownershipResult.accountProjectId) {
    return {
      ok: false,
      error: {
        kind: "malformed",
        reason: "repo identity or exact destination ownership is required",
      },
      rawUrl,
    };
  }
  return {
    ok: true,
    target: {
      kind: "pr",
      ...(hasRepoIdentity ? { repoOwner: owner, repoName: repo } : {}),
      prNumber: number,
      ...(detailTab ? { detailTab } : {}),
      ...(ownershipResult.ownership ? { ownership: ownershipResult.ownership } : {}),
      ...(ownershipResult.accountProjectId ? { accountProjectId: ownershipResult.accountProjectId } : {}),
    },
    rawUrl,
  };
}

function buildLaneTarget(laneId: string, searchParams: URLSearchParams, rawUrl: string): ParseResult {
  const envelope = readEnvelopeParams(searchParams);
  const ownershipResult = readOwnershipParams(searchParams, rawUrl);
  if (!ownershipResult.ok) return ownershipResult;
  return {
    ok: true,
    target: {
      kind: "lane",
      laneId,
      ...(envelope ? { envelope } : {}),
      ...(ownershipResult.ownership ? { ownership: ownershipResult.ownership } : {}),
      ...(ownershipResult.accountProjectId ? { accountProjectId: ownershipResult.accountProjectId } : {}),
    },
    rawUrl,
  };
}

function buildAutomationRunTarget(ruleId: string, runId: string, searchParams: URLSearchParams, rawUrl: string): ParseResult {
  if (!ruleId.trim() || !isValidOpaqueId(ruleId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid automation id" }, rawUrl };
  }
  if (!runId.trim() || !isValidOpaqueId(runId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid run id" }, rawUrl };
  }
  // An empty `session=` is a run that started no chat: the link still opens.
  const sessionId = searchParams.get("session")?.trim() ?? "";
  if (sessionId && !isValidOpaqueId(sessionId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid session id" }, rawUrl };
  }
  const ownershipResult = readOwnershipParams(searchParams, rawUrl);
  if (!ownershipResult.ok) return ownershipResult;
  return {
    ok: true,
    target: {
      kind: "automation-run",
      ruleId: ruleId.trim(),
      runId: runId.trim(),
      ...(sessionId ? { sessionId } : {}),
      ...(ownershipResult.ownership ? { ownership: ownershipResult.ownership } : {}),
      ...(ownershipResult.accountProjectId ? { accountProjectId: ownershipResult.accountProjectId } : {}),
    },
    rawUrl,
  };
}

function buildSessionTarget(sessionId: string, searchParams: URLSearchParams, rawUrl: string): ParseResult {
  const laneId = searchParams.get("lane") ?? undefined;
  if (laneId != null && !isUuid(laneId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid lane id" }, rawUrl };
  }
  const event = parseNonNegativeIntParam(searchParams.get("event"));
  if (event === null) return { ok: false, error: { kind: "malformed", reason: "invalid event anchor" }, rawUrl };
  const offset = parseNonNegativeIntParam(searchParams.get("offset"));
  if (offset === null) return { ok: false, error: { kind: "malformed", reason: "invalid offset anchor" }, rawUrl };
  const envelope = readEnvelopeParams(searchParams);
  const ownershipResult = readOwnershipParams(searchParams, rawUrl);
  if (!ownershipResult.ok) return ownershipResult;
  return {
    ok: true,
    target: {
      kind: "session",
      sessionId,
      ...(laneId ? { laneId } : {}),
      ...(event != null ? { event } : {}),
      ...(offset != null ? { offset } : {}),
      ...(envelope ? { envelope } : {}),
      ...(ownershipResult.ownership ? { ownership: ownershipResult.ownership } : {}),
      ...(ownershipResult.accountProjectId ? { accountProjectId: ownershipResult.accountProjectId } : {}),
    },
    rawUrl,
  };
}

function buildFileTarget(path: string, searchParams: URLSearchParams, rawUrl: string): ParseResult {
  if (!isValidRepoRelativePath(path)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid file path" }, rawUrl };
  }
  const laneId = searchParams.get("lane") ?? undefined;
  if (laneId != null && !isUuid(laneId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid lane id" }, rawUrl };
  }
  const line = parseNonNegativeIntParam(searchParams.get("line"));
  if (line === null || line === 0) {
    return { ok: false, error: { kind: "malformed", reason: "invalid line number" }, rawUrl };
  }
  return {
    ok: true,
    target: { kind: "file", path, ...(line != null ? { line } : {}), ...(laneId ? { laneId } : {}) },
    rawUrl,
  };
}

function buildCommitTarget(sha: string, searchParams: URLSearchParams, rawUrl: string): ParseResult {
  if (!COMMIT_SHA_RE.test(sha)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid commit sha" }, rawUrl };
  }
  const laneId = searchParams.get("lane") ?? undefined;
  if (laneId != null && !isUuid(laneId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid lane id" }, rawUrl };
  }
  const envelope = readEnvelopeParams(searchParams);
  return {
    ok: true,
    target: {
      kind: "commit",
      sha: sha.toLowerCase(),
      ...(laneId ? { laneId } : {}),
      ...(envelope ? { envelope } : {}),
    },
    rawUrl,
  };
}

function buildArtifactTarget(artifactId: string, searchParams: URLSearchParams, rawUrl: string): ParseResult {
  if (!isValidOpaqueId(artifactId)) {
    return { ok: false, error: { kind: "malformed", reason: "invalid artifact id" }, rawUrl };
  }
  const envelope = readEnvelopeParams(searchParams);
  return {
    ok: true,
    target: { kind: "artifact", artifactId, ...(envelope ? { envelope } : {}) },
    rawUrl,
  };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function looksLikeAdeDeeplink(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) return false;
  if (hasAdeDeeplinkScheme(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:"
      && isAdeDeeplinkHttpsHost(parsed.hostname)
      && parsed.pathname === ADE_DEEPLINK_HTTPS_PATH;
  } catch {
    return false;
  }
}

export function describeTarget(target: DeeplinkTarget): string {
  switch (target.kind) {
    case "lane":
      return "lane link";
    case "session":
      return "work session";
    case "automation-run":
      return "automation run";
    case "file":
      return target.line ? `${target.path}:${target.line}` : target.path;
    case "commit":
      return `commit ${target.sha}`;
    case "artifact":
      return `artifact ${target.artifactId}`;
    case "branch":
      return `${target.repoOwner}/${target.repoName}@${target.branch}`;
    case "pr":
      return target.repoOwner && target.repoName
        ? `${target.repoOwner}/${target.repoName}#${target.prNumber}`
        : `PR #${target.prNumber}`;
    case "linear-issue":
      return target.branch ? `${target.issueIdentifier} (${target.branch})` : target.issueIdentifier;
    case "settings":
      return `${BRAND.NAME} setting`;
    case "lane-share":
      return "shared lane";
    case "bot":
      return BRAND.BOT_NOUN;
    case "open":
      return `${BRAND.NAME} ${target.place}`;
    case "invite":
      return `${BRAND.CLOUD_NAME} invite`;
  }
}

/**
 * Map a parsed `DeeplinkTarget` to the renderer's `AppNavigationTarget`. Pure and
 * shared so both the main-process protocol handler and in-app renderer callers
 * (e.g. evidence artifact deeplinks) dispatch through the exact same navigation
 * shape — notably `session` → `work` and the `?? null` normalizations the
 * renderer's dispatcher expects.
 */
export function deeplinkToNavigationTarget(target: DeeplinkTarget): AppNavigationTarget {
  switch (target.kind) {
    case "lane":
      return {
        kind: "lane",
        laneId: target.laneId,
        envelope: target.envelope ?? null,
        ...(target.ownership ? { ownership: target.ownership } : {}),
        ...(target.accountProjectId ? { accountProjectId: target.accountProjectId } : {}),
      };
    case "session":
      return {
        kind: "work",
        sessionId: target.sessionId,
        laneId: target.laneId ?? null,
        envelope: target.envelope ?? null,
        event: target.event ?? null,
        offset: target.offset ?? null,
        ...(target.ownership ? { ownership: target.ownership } : {}),
        ...(target.accountProjectId ? { accountProjectId: target.accountProjectId } : {}),
      };
    case "automation-run":
      return {
        kind: "automation-run",
        ruleId: target.ruleId,
        runId: target.runId,
        ...(target.ownership ? { ownership: target.ownership } : {}),
        ...(target.accountProjectId ? { accountProjectId: target.accountProjectId } : {}),
      };
    case "file":
      return {
        kind: "file",
        path: target.path,
        line: target.line ?? null,
        laneId: target.laneId ?? null,
      };
    case "commit":
      return {
        kind: "commit",
        sha: target.sha,
        laneId: target.laneId ?? null,
        envelope: target.envelope ?? null,
      };
    case "artifact":
      return {
        kind: "artifact",
        artifactId: target.artifactId,
        envelope: target.envelope ?? null,
      };
    case "pr":
      return {
        kind: "pr",
        prNumber: target.prNumber,
        ...(target.repoOwner ? { repoOwner: target.repoOwner } : {}),
        ...(target.repoName ? { repoName: target.repoName } : {}),
        ...(target.detailTab ? { detailTab: target.detailTab } : {}),
        ...(target.ownership ? { ownership: target.ownership } : {}),
        ...(target.accountProjectId ? { accountProjectId: target.accountProjectId } : {}),
      };
    case "branch":
      return {
        kind: "branch",
        repoOwner: target.repoOwner,
        repoName: target.repoName,
        branch: target.branch,
        prNumber: target.prNumber ?? null,
      };
    case "linear-issue":
      return {
        kind: "linear-issue",
        issueIdentifier: target.issueIdentifier,
        branch: target.branch ?? null,
      };
    case "settings":
      return { kind: "settings", entryId: target.entryId, machineId: target.machineId ?? null };
    case "lane-share":
      return { kind: "lane-share", grantId: target.grantId };
    case "bot":
      // The Scouts tab's page for one scout (W5's route). Account-level: no
      // project or machine to open first.
      return { kind: "route", route: botRoutePath(target.botId) };
    case "open":
      return { kind: "open-place", place: target.place };
    case "invite":
      return { kind: "settings", entryId: INVITE_SETTINGS_ENTRY_ID, inviteCode: target.code };
  }
}
