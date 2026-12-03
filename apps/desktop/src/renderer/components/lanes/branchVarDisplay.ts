import { PencilSimple, PlugsConnected, PushPin, Sparkle, Ticket } from "@phosphor-icons/react";
import type {
  LaneBranchFallbackConfig,
  LaneBranchIssueContext,
  LaneBranchIssueField,
  LaneBranchVarConfig,
  LaneBranchVarSource,
} from "../../../shared/types";
import {
  laneBranchSlug,
  laneBranchPatternTokens,
  renderBranchPattern,
  resolveDeterministicBranchVars,
  sanitizeBranchVarValue,
} from "../../../shared/laneBranchName";

/**
 * Words for a branch pattern's custom variables (`{version}`), shared by
 * Settings › Lanes › New lanes and the New lane dialog so both say the same.
 */

export const BRANCH_VAR_SOURCE_LABEL: Record<LaneBranchVarSource, string> = {
  manual: "Manual",
  fixed: "Fixed",
  issue: "Attached issue",
  agent: "Agent",
};

export const BRANCH_VAR_ISSUE_FIELD_LABEL: Record<LaneBranchIssueField, string> = {
  identifier: "Issue ID",
  "title-slug": "Title slug",
  assignee: "Assignee",
  team: "Team",
  cycle: "Cycle",
  milestone: "Milestone",
  label: "Label",
};

/** Three words under each source's card in Settings. */
export const BRANCH_VAR_SOURCE_HINT: Record<LaneBranchVarSource, string> = {
  manual: "Typed per lane",
  fixed: "Always the same",
  issue: "From the ticket",
  agent: "Filled by AI",
};

/**
 * A variable's colour and icon say where its value comes from, the same in
 * Settings and the New lane dialog. An agent variable that looks things up
 * with MCP servers and integrations has its own.
 */
export type BranchVarTone = LaneBranchVarSource | "tools";

export const BRANCH_VAR_TONE_ICON: Record<BranchVarTone, typeof Sparkle> = {
  manual: PencilSimple,
  fixed: PushPin,
  issue: Ticket,
  agent: Sparkle,
  tools: PlugsConnected,
};

/** The one-word source badge on a variable's tab. */
export const BRANCH_VAR_TONE_BADGE: Record<BranchVarTone, string> = {
  manual: "Manual",
  fixed: "Fixed",
  issue: "Issue",
  agent: "Agent",
  tools: "MCP",
};

export function branchVarTone(config: LaneBranchVarConfig | undefined): BranchVarTone {
  const source = branchVarSource(config);
  return source === "agent" && config?.needsTools ? "tools" : source;
}

/** An unconfigured variable is typed per lane, like `manual`. */
export function branchVarSource(config: LaneBranchVarConfig | undefined): LaneBranchVarSource {
  return config?.source ?? "manual";
}

/** What the New lane dialog's field says while it is empty. */
export function branchVarPlaceholder(config: LaneBranchVarConfig | undefined): string {
  switch (branchVarSource(config)) {
    case "issue":
      return config?.issueField ? `${BRANCH_VAR_ISSUE_FIELD_LABEL[config.issueField]} from the attached issue` : "From the attached issue";
    case "agent":
      return "AI fills it";
    default:
      return "Type a value";
  }
}

/** The lane name every sample branch in Settings and the dialogs is made for. */
export const SAMPLE_LANE_NAME = "Fix login bug";

const SAMPLE_ISSUE: LaneBranchIssueContext = {
  identifier: "ENG-123",
  title: SAMPLE_LANE_NAME,
  assignee: "Sam Lee",
  team: "Eng",
  cycle: "Cycle 12",
  milestone: "Beta",
  labels: ["bug"],
};

/** A believable value for a variable nobody configured, guessed from its name. */
function sampleValueForName(name: string): string {
  if (/version|release|ver$/u.test(name)) return "v1.6.0";
  if (/issue|ticket|jira|linear|id$/u.test(name)) return "eng-123";
  if (/type|kind|category/u.test(name)) return "feat";
  if (/team|squad/u.test(name)) return "eng";
  if (/env|stage/u.test(name)) return "staging";
  return name.slice(0, 12);
}

/** Believable values for every custom variable of a pattern, for the samples below. */
function sampleBranchVarValues(pattern: string, vars: Record<string, LaneBranchVarConfig>): Record<string, string> {
  const resolved = resolveDeterministicBranchVars({ pattern, vars, issue: SAMPLE_ISSUE });
  const values: Record<string, string> = { ...resolved.values };
  for (const name of resolved.missingVars) {
    values[name] = sanitizeBranchVarValue(vars[name]?.allowedValues?.[0]) || sampleValueForName(name);
  }
  return values;
}

/**
 * The branch `SAMPLE_LANE_NAME` gets under a pattern, with believable values for
 * every custom variable (its default, its first allowed value, a sample
 * issue's field, or a guess from its name). `allMissing` renders it as if no
 * variable had a value, to show the fallback.
 */
export function sampleBranchForPattern(args: {
  pattern: string;
  user: string | null;
  vars?: Record<string, LaneBranchVarConfig> | null;
  fallback?: LaneBranchFallbackConfig | null;
  allMissing?: boolean;
}): string {
  const vars = args.vars ?? {};
  const values = args.allMissing ? {} : sampleBranchVarValues(args.pattern, vars);
  return renderBranchPattern({
    pattern: args.pattern,
    slug: SAMPLE_LANE_NAME,
    user: args.user,
    values,
    // All missing: no defaults either, so the fallback shows.
    vars: args.allMissing ? null : vars,
    fallback: args.fallback,
  }).branch;
}

/** One piece of a sample branch: fixed text, the lane name, the git user, or a custom variable's value. */
export type BranchSamplePiece =
  | { kind: "text"; text: string }
  | { kind: "slug"; text: string }
  | { kind: "user"; text: string }
  | { kind: "var"; name: string; text: string; tone: BranchVarTone };

/**
 * The sample branch of `sampleBranchForPattern`, in pieces, so a preview can
 * colour each variable by its source. Call it only for a valid pattern.
 */
export function sampleBranchPieces(args: {
  pattern: string;
  user: string | null;
  vars?: Record<string, LaneBranchVarConfig> | null;
}): BranchSamplePiece[] {
  const vars = args.vars ?? {};
  const values = sampleBranchVarValues(args.pattern, vars);
  return (laneBranchPatternTokens(args.pattern) ?? []).map((part): BranchSamplePiece => {
    switch (part.kind) {
      case "slug":
        return { kind: "slug", text: laneBranchSlug(SAMPLE_LANE_NAME) };
      case "user":
        return { kind: "user", text: laneBranchSlug(args.user) || "user" };
      case "var":
        return { kind: "var", name: part.name, text: values[part.name] ?? part.name, tone: branchVarTone(vars[part.name]) };
      default:
        return { kind: "text", text: part.text };
    }
  });
}
