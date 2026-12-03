/**
 * Filling a branch pattern's custom variables (`{version}` in
 * `feature/{version}_{slug}`) with AI: the prompts, the JSON schemas, the
 * parse of a model's answer, and the opening instruction for a lane agent
 * that must look a value up with its own tools. No service calls here; the
 * chat service runs the model (`agentChatService.resolveBranchVars`,
 * `generateAutoLaneIdentity`).
 *
 * The deterministic part (typed values, fixed values, issue fields, defaults)
 * lives in `shared/laneBranchName.ts` (`resolveDeterministicBranchVars`), so
 * the New lane dialog's preview and the brain give the same answer.
 */
import { parseStructuredOutput } from "../ai/utils";
import {
  acceptBranchVarValue,
  branchVarIssueContext,
  extractCustomBranchVars,
  laneBranchSlug,
  normalizeLaneBranchFallback,
  normalizeLaneBranchPattern,
  resolveDeterministicBranchVars,
  type DeterministicBranchVars,
} from "../../../shared/laneBranchName";
import type { LaneBranchFallbackConfig, LaneBranchVarConfig } from "../../../shared/types";

export { resolveDeterministicBranchVars, type DeterministicBranchVars };

const PROMPT_HINT_MAX_CHARS = 2_000;

/** Every variable an AI should fill: `agent` ones with no typed value. */
export function branchVarsForAi(deterministic: DeterministicBranchVars): string[] {
  return deterministic.agentVars;
}

/** True when any of `names` needs tools or MCP servers to find (`needsTools`). */
export function branchVarsNeedTools(names: readonly string[], vars: Record<string, LaneBranchVarConfig> | null | undefined): boolean {
  return names.some((name) => vars?.[name]?.needsTools === true);
}

/** The `values` object schema: one string per variable, held to its allowed values ("" = unknown). */
export function branchVarValuesJsonSchema(
  names: readonly string[],
  vars: Record<string, LaneBranchVarConfig> | null | undefined,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const name of names) {
    const allowed = vars?.[name]?.allowedValues ?? [];
    properties[name] = allowed.length ? { type: "string", enum: [...allowed, ""] } : { type: "string" };
  }
  return { type: "object", additionalProperties: false, properties, required: [...names] };
}

/** The schema of a variables-only answer: `{ values, notes }`. */
export function branchVarsJsonSchema(
  names: readonly string[],
  vars: Record<string, LaneBranchVarConfig> | null | undefined,
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      values: branchVarValuesJsonSchema(names, vars),
      notes: { type: "string" },
    },
    required: ["values", "notes"],
  };
}

/** The lane-identity schema with a `branchVars` object added, for the one naming call. */
export function autoLaneIdentityWithBranchVarsJsonSchema(
  base: { properties: Record<string, unknown>; required: readonly string[] },
  names: readonly string[],
  vars: Record<string, LaneBranchVarConfig> | null | undefined,
): Record<string, unknown> {
  return {
    ...base,
    properties: { ...base.properties, branchVars: branchVarValuesJsonSchema(names, vars) },
    required: [...base.required, "branchVars"],
  };
}

export const BRANCH_VARS_SYSTEM_PROMPT = `Fill the variables of a git branch name pattern for new work.
Return strict JSON only: {"values":{"<name>":"<value>"},"notes":"..."}.
- Give each variable a short value, the way it appears in a branch name (for example v1.6.0, eng-123, sarah-jenkins).
- Follow each variable's instruction. When it lists allowed values, answer with one of them exactly.
- When you can't find a value, answer "" for it. Never invent a version, ticket, or person.
- notes: one short sentence on where the values came from, or "".`;

function describeVar(name: string, config: LaneBranchVarConfig | undefined): string {
  const parts = [`- {${name}}`];
  if (config?.agentInstruction) parts.push(`: ${config.agentInstruction}`);
  if (config?.allowedValues?.length) parts.push(` Allowed values: ${config.allowedValues.join(", ")}.`);
  if (config?.defaultValue) parts.push(` If unsure, use "${config.defaultValue}".`);
  return parts.join("");
}

function describeIssue(issue: unknown): string | null {
  const context = branchVarIssueContext(issue);
  if (!context) return null;
  const lines = [
    context.identifier ? `id ${context.identifier}` : null,
    context.title ? `title "${context.title}"` : null,
    context.assignee ? `assignee ${context.assignee}` : null,
    context.team ? `team ${context.team}` : null,
    context.cycle ? `cycle ${context.cycle}` : null,
    context.milestone ? `milestone ${context.milestone}` : null,
    context.labels?.length ? `labels ${context.labels.join(", ")}` : null,
  ].filter(Boolean);
  return lines.length ? `Issue: ${lines.join("; ")}.` : null;
}

function describeKnown(values: Record<string, string>): string | null {
  const entries = Object.entries(values);
  return entries.length ? `Already known: ${entries.map(([name, value]) => `{${name}} = ${value}`).join(", ")}.` : null;
}

/** The user prompt of a variables-only call. */
export function buildBranchVarsPrompt(args: {
  pattern: string;
  names: readonly string[];
  vars: Record<string, LaneBranchVarConfig> | null | undefined;
  promptHint: string;
  issue?: unknown;
  knownValues?: Record<string, string>;
}): string {
  return [
    `Branch pattern: ${normalizeLaneBranchPattern(args.pattern)}`,
    "Fill these variables:",
    ...args.names.map((name) => describeVar(name, args.vars?.[name])),
    describeIssue(args.issue),
    describeKnown(args.knownValues ?? {}),
    `The work:\n${args.promptHint.trim().slice(0, PROMPT_HINT_MAX_CHARS)}`,
  ].filter((line): line is string => Boolean(line)).join("\n");
}

/** What to add to the lane-identity system prompt so the same call fills the variables. */
export function buildIdentityBranchVarsAddendum(args: {
  pattern: string;
  names: readonly string[];
  vars: Record<string, LaneBranchVarConfig> | null | undefined;
  issue?: unknown;
  knownValues?: Record<string, string>;
}): string {
  return [
    "",
    `Also return "branchVars": an object with one value for each variable of the project's branch pattern ${normalizeLaneBranchPattern(args.pattern)}.`,
    "Use short branch-name values; answer with an allowed value exactly when there are some; answer \"\" when you don't know. Never invent a version, ticket, or person.",
    ...args.names.map((name) => describeVar(name, args.vars?.[name])),
    describeIssue(args.issue),
    describeKnown(args.knownValues ?? {}),
  ].filter((line): line is string => line !== null).join("\n");
}

/**
 * A model's answer as variable values: only the names asked for, each
 * sanitized and held to its allowed values; empty answers dropped. Reads
 * `{ values: {...} }`, `{ branchVars: {...} }`, or a bare map.
 */
export function parseBranchVarsOutput(
  raw: unknown,
  names: readonly string[],
  vars: Record<string, LaneBranchVarConfig> | null | undefined,
): { values: Record<string, string>; notes: string | null } {
  const value = typeof raw === "string" ? parseStructuredOutput(raw) : raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return { values: {}, notes: null };
  const record = value as Record<string, unknown>;
  const nested = record.values ?? record.branchVars;
  const map = nested && typeof nested === "object" && !Array.isArray(nested) ? nested as Record<string, unknown> : record;
  const values: Record<string, string> = {};
  for (const name of names) {
    const entry = map[name];
    const accepted = typeof entry === "string" ? acceptBranchVarValue(vars?.[name], entry) : "";
    if (accepted) values[name] = accepted;
  }
  const notes = typeof record.notes === "string" && record.notes.trim() ? record.notes.trim().slice(0, 300) : null;
  return { values, notes };
}

/**
 * The first-step instruction for a lane agent whose branch needs values only
 * its tools can find (a `needsTools` variable): the pattern, what each value
 * means, the fallback rule, and the exact command that renames the branch.
 */
export function buildBranchNamingDirective(args: {
  laneId: string;
  laneName?: string | null;
  pattern: string;
  vars: Record<string, LaneBranchVarConfig> | null | undefined;
  fallback?: LaneBranchFallbackConfig | null;
  /** The variables the agent must look up. */
  toolVars: readonly string[];
  knownValues?: Record<string, string>;
  issue?: unknown;
}): string {
  const pattern = normalizeLaneBranchPattern(args.pattern);
  const fallback = normalizeLaneBranchFallback(args.fallback);
  const slug = laneBranchSlug(args.laneName) || "<short-lane-slug>";
  const known = Object.entries(args.knownValues ?? {}).filter(([name]) => !args.toolVars.includes(name));
  const missingRule = fallback.mode === "fallback-pattern"
    ? `If you can't find a value, use the pattern ${fallback.fallbackPattern} instead.`
    : "If you can't find a value, leave that variable out together with one separator next to it (never leave a doubled or dangling separator).";
  return [
    "<daex-branch-naming>",
    `First step, before you commit or push: this lane's branch must follow the project's pattern ${pattern}.`,
    `{slug} is the lane's short name (${slug}). Use your tools and MCP servers to find:`,
    ...args.toolVars.map((name) => describeVar(name, args.vars?.[name])),
    known.length ? `Already known: ${known.map(([name, value]) => `{${name}} = ${value}`).join(", ")}.` : null,
    describeIssue(args.issue),
    "Write values in lower case with letters, digits, dots, - and _ (v1.6.0, sarah-jenkins).",
    missingRule,
    `Then run: daex lanes rename-branch ${args.laneId} "<branch>"`,
    "Do this quietly as your first step, then continue with the request below.",
    "</daex-branch-naming>",
  ].filter((line): line is string => Boolean(line)).join("\n");
}

/** The custom variables of the saved pattern that an agent with tools must fill. */
export function toolBranchVarsFor(args: {
  pattern: string;
  vars: Record<string, LaneBranchVarConfig> | null | undefined;
  explicitValues?: Record<string, string> | null;
}): string[] {
  const names = extractCustomBranchVars(normalizeLaneBranchPattern(args.pattern));
  return names.filter((name) => {
    const config = args.vars?.[name];
    return config?.source === "agent" && config.needsTools === true && !acceptBranchVarValue(config, args.explicitValues?.[name]);
  });
}
