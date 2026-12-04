/**
 * What DAEX names a new lane's branch: a pattern saved with the project's
 * new-lane defaults (`daex/{slug}` unless the user changed it), rendered on the
 * lane's machine. One module so the brain, the New lane dialog, Settings and
 * the CLI agree on every name. Leaf module: no services.
 *
 * - `{slug}`  the lane name, lower-cased, words joined by `-`. Required, once.
 * - `{user}`  git `user.name` on the lane's machine, slugged ("Arul Sharma" → `arul-sharma`).
 * - `{name}`  a custom variable (`[a-z][a-z0-9_-]*`), filled from the project's
 *             `branchVars` config: typed, fixed, from the lane's issue, or by
 *             an agent. `feature/{version}_{issue}_{slug}` → `feature/v1.6.0_eng-12_fix-login`.
 *
 * A pattern with only `{user}` and `{slug}` at the end is a "simple" pattern:
 * the text before `{slug}` is its prefix, and older brains read it the same.
 * Auto-create lanes start on `<prefix><8 hex>` and are renamed once named.
 */

import type {
  LaneBranchFallbackConfig,
  LaneBranchIssueContext,
  LaneBranchIssueField,
  LaneBranchVarConfig,
  LaneBranchVarSource,
} from "./types/lanes";

export const DEFAULT_LANE_BRANCH_PATTERN = "daex/{slug}";
/**
 * The default before the rename to DAEX, still a choice in Settings. Older
 * brains and hosts that send no pattern name branches this way.
 */
export const LEGACY_LANE_BRANCH_PATTERN = "ade/{slug}";
/** The default pattern's prefix. */
export const DEFAULT_LANE_BRANCH_PREFIX = "daex/";
/** The prefixes DAEX has made lane branches with by default, newest first. */
export const ADE_LANE_BRANCH_PREFIXES = [DEFAULT_LANE_BRANCH_PREFIX, "ade/"] as const;
const LANE_BRANCH_SLUG_TOKEN = "{slug}";
const LANE_BRANCH_USER_TOKEN = "{user}";
/** Longest rendered branch name. Windows keeps each ref as a file under `.git/refs`. */
export const LANE_BRANCH_NAME_MAX_CHARS = 100;
/** Longest saved pattern. Older brains accept only simple patterns under 60. */
export const LANE_BRANCH_PATTERN_MAX_CHARS = 120;
/** Most custom variables one pattern may use. */
export const LANE_BRANCH_MAX_CUSTOM_VARS = 8;
/** Longest value one custom variable adds to a branch name. */
export const LANE_BRANCH_VAR_VALUE_MAX_CHARS = 40;
const SLUG_MAX_CHARS = 60;

// Device names Windows refuses as a file name, with or without an extension.
const WINDOWS_RESERVED_SEGMENT_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

/** Lower-case words joined by `-`: `Fix login bug` → `fix-login-bug`. Empty when nothing is left. */
export function laneBranchSlug(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_CHARS)
    .replace(/-+$/g, "");
}

/**
 * A string made into a branch name git and every OS accept, or "" when nothing
 * usable is left. Strips what `git check-ref-format` refuses, plus what
 * Windows cannot store as a file (`< > " |`, device names such as `con`,
 * trailing dots and spaces), and caps the length.
 */
export function sanitizeBranchName(input: string | null | undefined): string {
  const flat = String(input ?? "")
    .trim()
    .replace(/^refs\/heads\//, "")
    .replace(/^origin\//, "")
    .replace(/@\{/g, "-")
    // eslint-disable-next-line no-control-regex
    .replace(/[\\~^:?*[\]\s<>"|\u0000-\u001f\u007f]+/g, "-")
    .replace(/\.\.+/g, "-");
  const segments = flat
    .split("/")
    .map((segment) => {
      let next = segment.replace(/^[.-]+/, "").replace(/[.\s]+$/, "").replace(/\.lock$/i, "").replace(/-{2,}/g, "-");
      next = next.replace(/[.\s]+$/, "");
      // `con` → `con_`, `nul.txt` → `nul_.txt`: Windows reads the name before the first dot.
      if (WINDOWS_RESERVED_SEGMENT_RE.test(next)) next = next.replace(/^([^.]+)/, "$1_");
      return next;
    })
    .filter(Boolean);
  // `origin/HEAD` is every clone's own pointer; a branch under that name breaks fetches and new clones.
  if (/^head$/i.test(segments[0] ?? "")) segments[0] += "_";
  let name = segments.join("/");
  if (name === "@") return "";
  if (name.length > LANE_BRANCH_NAME_MAX_CHARS) {
    name = name.slice(0, LANE_BRANCH_NAME_MAX_CHARS);
  }
  return name.replace(/[./\s-]+$/g, "").replace(/\.lock$/i, "");
}

/** Why a branch name typed by the user cannot be used as-is, or null when it can. */
export function branchNameProblem(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return "Enter a branch name.";
  const clean = sanitizeBranchName(trimmed);
  if (!clean) return `"${trimmed}" can't be used as a branch name.`;
  if (clean !== trimmed) return `Branch names can't contain that. Try "${clean}".`;
  return null;
}

/** A saved pattern, or the default for anything missing or unusable (older saved settings have none). */
export function normalizeLaneBranchPattern(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_LANE_BRANCH_PATTERN;
  const trimmed = value.trim();
  return laneBranchPatternProblem(trimmed) ? DEFAULT_LANE_BRANCH_PATTERN : trimmed;
}

// ---------------------------------------------------------------------------
// Pattern parsing
// ---------------------------------------------------------------------------

const BRANCH_VAR_NAME_RE = /^[a-z][a-z0-9_-]*$/u;
const RESERVED_BRANCH_VARS = new Set(["slug", "user"]);
const BRANCH_SEPARATOR_RUN_START_RE = /^[-_./]+/u;
const BRANCH_SEPARATOR_RUN_END_RE = /[-_./]+$/u;

// Fixed text of a pattern: what git accepts in a branch and a shell never
// reads as syntax, so the `daex lanes rename-branch` line an agent runs and a
// rendered branch can never carry `$`, a backtick, `;`, quotes or spaces.
const BRANCH_PATTERN_TEXT_RE = /^[A-Za-z0-9._/@+#_-]*$/u;

/** One piece of a branch pattern: fixed text, `{slug}`, `{user}`, or a custom `{name}`. */
export type LaneBranchPatternPart =
  | { kind: "text"; text: string }
  | { kind: "slug" }
  | { kind: "user" }
  | { kind: "var"; name: string };

/** True for a name a custom variable may have: `[a-z][a-z0-9_-]*`, never `slug` or `user`. */
export function isLaneBranchVarName(name: string): boolean {
  return BRANCH_VAR_NAME_RE.test(name) && !RESERVED_BRANCH_VARS.has(name);
}

/** Longest value one sent `branchVars` entry may carry before it is sanitized. */
export const LANE_BRANCH_VAR_INPUT_MAX_CHARS = 200;

/**
 * Typed `branchVars` values from any caller (IPC, sync, the CLI, an MCP tool):
 * text under valid custom-variable names only, trimmed and capped. Null when
 * nothing usable is left.
 */
export function normalizeLaneBranchVarValues(
  value: unknown,
  maxLen: number = LANE_BRANCH_VAR_INPUT_MAX_CHARS,
): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isLaneBranchVarName(name) || typeof raw !== "string" || !raw.trim()) continue;
    out[name] = raw.trim().slice(0, maxLen);
  }
  return Object.keys(out).length ? out : null;
}

/** The pattern split into text and `{tokens}`, or null when a brace or a token name is malformed. */
export function laneBranchPatternTokens(pattern: string): LaneBranchPatternPart[] | null {
  return parseLaneBranchPattern(pattern);
}

function parseLaneBranchPattern(pattern: string): LaneBranchPatternPart[] | null {
  const parts: LaneBranchPatternPart[] = [];
  let rest = pattern;
  while (rest.length) {
    const open = rest.indexOf("{");
    const close = rest.indexOf("}");
    if (open < 0) {
      if (close >= 0) return null;
      parts.push({ kind: "text", text: rest });
      break;
    }
    if (close >= 0 && close < open) return null;
    if (open > 0) parts.push({ kind: "text", text: rest.slice(0, open) });
    if (close < 0) return null;
    const name = rest.slice(open + 1, close);
    if (!BRANCH_VAR_NAME_RE.test(name)) return null;
    parts.push(name === "slug" ? { kind: "slug" } : name === "user" ? { kind: "user" } : { kind: "var", name });
    rest = rest.slice(close + 1);
  }
  return parts;
}

/**
 * The custom variables a pattern uses, in order, once each (never `slug` or
 * `user`): `feature/{version}_{issue}_{slug}` → `["version", "issue"]`.
 */
export function extractCustomBranchVars(pattern: string | null | undefined): string[] {
  const names: string[] = [];
  for (const match of String(pattern ?? "").matchAll(/\{([^{}]*)\}/gu)) {
    const name = match[1] ?? "";
    if (!BRANCH_VAR_NAME_RE.test(name) || RESERVED_BRANCH_VARS.has(name) || names.includes(name)) continue;
    names.push(name);
  }
  return names;
}

/**
 * A pattern older brains and clients understand: only `{user}` before a
 * final `{slug}`. Its prefix (the text before `{slug}`) names every branch.
 */
export function isSimpleLaneBranchPattern(pattern: string): boolean {
  const parts = parseLaneBranchPattern(pattern.trim());
  if (!parts) return false;
  return parts.at(-1)?.kind === "slug"
    && parts.filter((part) => part.kind === "slug").length === 1
    && !parts.some((part) => part.kind === "var");
}

/** The pattern's text before its first custom variable or `{slug}`, with `{user}` filled in. */
function leadingPatternText(parts: LaneBranchPatternPart[], userSlug: string): string {
  let text = "";
  for (const part of parts) {
    if (part.kind === "text") text += part.text;
    else if (part.kind === "user") text += userSlug;
    else break;
  }
  return text.replace(/^\/+/, "");
}

/**
 * The pattern's prefix with `{user}` filled in: `daex/`, `arul-sharma/`, or "".
 * For a pattern with custom variables or text after `{slug}`, only the fixed
 * folder in front (`feature/` of `feature/{version}_{slug}`), or "".
 */
export function renderLaneBranchPrefix(pattern: string, user: string | null | undefined): string {
  const normalized = normalizeLaneBranchPattern(pattern);
  const userSlug = laneBranchSlug(user) || "user";
  if (isSimpleLaneBranchPattern(normalized)) {
    const prefix = normalized.slice(0, normalized.length - LANE_BRANCH_SLUG_TOKEN.length);
    return prefix.split(LANE_BRANCH_USER_TOKEN).join(userSlug).replace(/^\/+/, "");
  }
  const lead = leadingPatternText(parseLaneBranchPattern(normalized) ?? [], userSlug);
  return lead.includes("/") ? lead.slice(0, lead.lastIndexOf("/") + 1) : "";
}

/**
 * The prefix an auto-create lane's placeholder branch starts with: the simple
 * pattern's prefix, else the fixed folder in front of the first variable, else
 * `daex/` (which counts as a placeholder with no marker at all).
 */
export function temporaryLaneBranchPrefix(pattern: string, user: string | null | undefined): string {
  const normalized = normalizeLaneBranchPattern(pattern);
  const prefix = renderLaneBranchPrefix(normalized, user);
  if (isSimpleLaneBranchPattern(normalized)) return prefix;
  const sample = `${prefix}x`;
  return prefix && sanitizeBranchName(sample) === sample ? prefix : DEFAULT_LANE_BRANCH_PREFIX;
}

/**
 * Why a pattern cannot be saved, or null when it can. The machine that saves
 * it also checks the prefix against its existing branches.
 */
export function laneBranchPatternProblem(pattern: string): string | null {
  const trimmed = pattern.trim();
  if (!trimmed) return "Enter a pattern with {slug}, the lane name.";
  if (trimmed.length > LANE_BRANCH_PATTERN_MAX_CHARS) return `Keep the pattern under ${LANE_BRANCH_PATTERN_MAX_CHARS} characters.`;
  const parts = parseLaneBranchPattern(trimmed);
  if (!parts) return "Write each variable as {name}: lower-case letters, digits, - and _, starting with a letter.";
  const badText = parts.find((part) => part.kind === "text" && !BRANCH_PATTERN_TEXT_RE.test(part.text));
  if (badText?.kind === "text") {
    const bad = [...new Set([...badText.text].filter((char) => !BRANCH_PATTERN_TEXT_RE.test(char)))]
      .map((char) => (/\s/u.test(char) ? "a space" : `"${char}"`))
      .join(", ");
    return `The pattern has unsupported characters (${bad}). Outside {variables}, use only letters, digits and . _ - / @ + #.`;
  }
  const slugs = parts.filter((part) => part.kind === "slug").length;
  if (slugs === 0) return "Put {slug}, the lane name, in the pattern.";
  if (slugs > 1) return "Use {slug} only once in the pattern.";
  const custom = extractCustomBranchVars(trimmed);
  if (custom.length > LANE_BRANCH_MAX_CUSTOM_VARS) return `Use at most ${LANE_BRANCH_MAX_CUSTOM_VARS} variables in the pattern.`;
  // The fixed text must survive the sanitizer unchanged, or every branch would differ from the preview.
  const sample = parts
    .map((part) => (part.kind === "text" ? part.text : part.kind === "slug" ? "x" : part.kind === "user" ? "user" : "v"))
    .join("");
  if (sanitizeBranchName(sample) !== sample) return "The pattern has characters a branch name can't contain.";
  return null;
}

// ---------------------------------------------------------------------------
// Custom variable values
// ---------------------------------------------------------------------------

export const LANE_BRANCH_VAR_SOURCES: readonly LaneBranchVarSource[] = ["manual", "fixed", "issue", "agent"];
export const LANE_BRANCH_ISSUE_FIELDS: readonly LaneBranchIssueField[] = [
  "identifier", "title-slug", "assignee", "team", "cycle", "milestone", "label",
];
const BRANCH_VAR_TEXT_MAX_CHARS = 80;
const BRANCH_VAR_INSTRUCTION_MAX_CHARS = 500;
const BRANCH_VAR_ALLOWED_MAX = 50;

/**
 * One custom variable's value as it goes into a branch name: lower case,
 * `[a-z0-9._-]` only, so `v1.6.0` and `release_2` keep their dots and
 * underscores and `Sarah Jenkins` becomes `sarah-jenkins`. Never `..`, a
 * leading or trailing dot or hyphen, `.lock`, or a Windows device name.
 */
export function sanitizeBranchVarValue(value: string | null | undefined): string {
  const trimEnds = (text: string) => text.replace(/^[.-]+/u, "").replace(/[.-]+$/u, "");
  let next = String(value ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/gu, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/\.{2,}/gu, "-")
    .replace(/-{2,}/gu, "-");
  next = trimEnds(next);
  next = trimEnds(next.replace(/\.lock$/u, ""));
  next = trimEnds(next.slice(0, LANE_BRANCH_VAR_VALUE_MAX_CHARS));
  if (WINDOWS_RESERVED_SEGMENT_RE.test(next)) next = next.replace(/^([^.]+)/u, "$1_");
  return next;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Saved or sent variable configs made safe to use: invalid names and sources
 * dropped, text trimmed and capped. Never throws (see {@link laneBranchVarsProblem}).
 */
export function normalizeLaneBranchVarConfigs(value: unknown): Record<string, LaneBranchVarConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, LaneBranchVarConfig> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!BRANCH_VAR_NAME_RE.test(name) || RESERVED_BRANCH_VARS.has(name)) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const source = record.source;
    if (typeof source !== "string" || !(LANE_BRANCH_VAR_SOURCES as readonly string[]).includes(source)) continue;
    const config: LaneBranchVarConfig = { source: source as LaneBranchVarSource };
    const defaultValue = cleanText(record.defaultValue, BRANCH_VAR_TEXT_MAX_CHARS);
    if (defaultValue) config.defaultValue = defaultValue;
    if (Array.isArray(record.allowedValues)) {
      const allowed = [...new Set(record.allowedValues
        .map((entry) => cleanText(entry, BRANCH_VAR_TEXT_MAX_CHARS))
        .filter(Boolean))].slice(0, BRANCH_VAR_ALLOWED_MAX);
      if (allowed.length) config.allowedValues = allowed;
    }
    if (typeof record.issueField === "string" && (LANE_BRANCH_ISSUE_FIELDS as readonly string[]).includes(record.issueField)) {
      config.issueField = record.issueField as LaneBranchIssueField;
    }
    const instruction = cleanText(record.agentInstruction, BRANCH_VAR_INSTRUCTION_MAX_CHARS);
    if (instruction) config.agentInstruction = instruction;
    if (record.needsTools === true) config.needsTools = true;
    if (record.required === true) config.required = true;
    out[name] = config;
  }
  return out;
}

/** Why a variable config cannot be saved, in a sentence, or null when it can. */
export function laneBranchVarsProblem(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) return "Branch variables must be an object of {name: config}.";
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > LANE_BRANCH_MAX_CUSTOM_VARS * 2) return `Configure at most ${LANE_BRANCH_MAX_CUSTOM_VARS * 2} branch variables.`;
  for (const [name, raw] of entries) {
    if (!BRANCH_VAR_NAME_RE.test(name)) return `"${name}" can't be a variable name. Use lower-case letters, digits, - and _, starting with a letter.`;
    if (RESERVED_BRANCH_VARS.has(name)) return `{${name}} is built in and can't be configured.`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return `Variable "${name}" needs a config object.`;
    const record = raw as Record<string, unknown>;
    if (typeof record.source !== "string" || !(LANE_BRANCH_VAR_SOURCES as readonly string[]).includes(record.source)) {
      return `Variable "${name}" needs a source: ${LANE_BRANCH_VAR_SOURCES.join(", ")}.`;
    }
    const config = normalizeLaneBranchVarConfigs({ [name]: raw })[name]!;
    if (record.issueField !== undefined && !config.issueField) {
      return `Variable "${name}" has an unknown issue field. Use one of: ${LANE_BRANCH_ISSUE_FIELDS.join(", ")}.`;
    }
    if (config.source === "issue" && !config.issueField) return `Variable "${name}" reads the issue, so it needs an issueField.`;
    if (config.source === "fixed" && !sanitizeBranchVarValue(config.defaultValue)) return `Variable "${name}" is fixed, so it needs a defaultValue.`;
    if (config.defaultValue && !sanitizeBranchVarValue(config.defaultValue)) return `The default of "${name}" has nothing a branch name can use.`;
    const allowed = config.allowedValues ?? [];
    if (allowed.some((entry) => !sanitizeBranchVarValue(entry))) return `An allowed value of "${name}" has nothing a branch name can use.`;
    if (config.defaultValue && !allowedBranchVarValue(config, sanitizeBranchVarValue(config.defaultValue))) {
      return `The default of "${name}" is not one of its allowed values.`;
    }
  }
  return null;
}

/** A saved fallback made safe to use: `omit` unless a valid `fallback-pattern` was saved. */
export function normalizeLaneBranchFallback(value: unknown): LaneBranchFallbackConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { mode: "omit" };
  const record = value as Record<string, unknown>;
  if (record.mode !== "fallback-pattern") return { mode: "omit" };
  const pattern = typeof record.fallbackPattern === "string" ? record.fallbackPattern.trim() : "";
  return {
    mode: "fallback-pattern",
    fallbackPattern: pattern && !laneBranchPatternProblem(pattern) ? pattern : DEFAULT_LANE_BRANCH_PATTERN,
  };
}

/** Why a fallback config cannot be saved, or null when it can. */
export function laneBranchFallbackProblem(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) return "The branch fallback must be an object.";
  const record = value as Record<string, unknown>;
  if (record.mode !== "omit" && record.mode !== "fallback-pattern") return "The branch fallback mode is omit or fallback-pattern.";
  if (record.fallbackPattern !== undefined && typeof record.fallbackPattern !== "string") return "The fallback pattern must be text.";
  if (record.mode === "fallback-pattern" && typeof record.fallbackPattern === "string" && record.fallbackPattern.trim()) {
    const problem = laneBranchPatternProblem(record.fallbackPattern);
    if (problem) return `Fallback pattern: ${problem}`;
  }
  return null;
}

function allowedBranchVarValue(config: LaneBranchVarConfig | undefined, value: string): boolean {
  const allowed = config?.allowedValues ?? [];
  return allowed.length === 0 || allowed.some((entry) => sanitizeBranchVarValue(entry) === value);
}

/**
 * The value a variable gets from the person or an AI: sanitized, and empty
 * when it is not one of the variable's allowed values.
 */
export function acceptBranchVarValue(config: LaneBranchVarConfig | undefined, raw: string | null | undefined): string {
  const value = sanitizeBranchVarValue(raw);
  return value && allowedBranchVarValue(config, value) ? value : "";
}

function asText(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function namedText(value: unknown): string | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    return asText(record.name) ?? asText(record.title) ?? asText(record.number) ?? asText(record.key);
  }
  return asText(value);
}

/**
 * The fields a branch variable can read from any issue: a `LaneLinearIssue`,
 * a GitHub or Jira issue, or a {@link LaneBranchIssueContext}. Null when the
 * value is not an issue.
 */
export function branchVarIssueContext(issue: unknown): LaneBranchIssueContext | null {
  if (!issue || typeof issue !== "object" || Array.isArray(issue)) return null;
  const r = issue as Record<string, unknown>;
  const labels = Array.isArray(r.labels)
    ? r.labels.map((entry) => namedText(entry)).filter((entry): entry is string => Boolean(entry))
    : [];
  return {
    identifier: asText(r.identifier) ?? asText(r.key) ?? asText(r.number),
    title: asText(r.title) ?? asText(r.summary),
    // GitHub lists `assignees` (logins); the first one stands for the issue.
    assignee: namedText(r.assignee) ?? asText(r.assigneeName) ?? asText(r.assigneeLogin)
      ?? (Array.isArray(r.assignees) ? namedText(r.assignees[0]) : null),
    team: namedText(r.team) ?? asText(r.teamKey) ?? asText(r.teamName),
    cycle: namedText(r.cycle) ?? asText(r.cycleName),
    milestone: namedText(r.milestone) ?? namedText(r.projectMilestone) ?? asText(r.milestoneName),
    labels,
  };
}

/**
 * The issue a lane's branch variables read: its Linear issue, else its first
 * linked GitHub issue, else its first linked Jira issue. Null when it has none.
 */
export function laneBranchIssue(lane: {
  linearIssue?: unknown;
  githubIssueLinks?: ReadonlyArray<{ issue?: unknown }> | null;
  jiraIssueLinks?: ReadonlyArray<{ issue?: unknown }> | null;
} | null | undefined): unknown {
  if (!lane) return null;
  return lane.linearIssue ?? lane.githubIssueLinks?.[0]?.issue ?? lane.jiraIssueLinks?.[0]?.issue ?? null;
}

/** One issue field as a variable value; "" when the issue doesn't have it. */
export function branchVarValueFromIssue(issue: unknown, field: LaneBranchIssueField | undefined): string {
  const context = branchVarIssueContext(issue);
  if (!context || !field) return "";
  switch (field) {
    case "identifier":
      return sanitizeBranchVarValue(context.identifier);
    case "title-slug":
      return laneBranchSlug(context.title).slice(0, LANE_BRANCH_VAR_VALUE_MAX_CHARS).replace(/-+$/u, "");
    case "assignee":
      return sanitizeBranchVarValue(context.assignee);
    case "team":
      return sanitizeBranchVarValue(context.team);
    case "cycle":
      return sanitizeBranchVarValue(context.cycle);
    case "milestone":
      return sanitizeBranchVarValue(context.milestone);
    case "label":
      return sanitizeBranchVarValue(context.labels?.[0]);
    default:
      return "";
  }
}

export type DeterministicBranchVars = {
  /** Every custom variable with a value, sanitized. */
  values: Record<string, string>;
  /** `agent` variables nobody typed: an AI should fill them (a default may stand in meanwhile). */
  agentVars: string[];
  /** Custom variables with no value at all. */
  missingVars: string[];
  /** `required` variables with no value. */
  requiredMissing: string[];
};

/**
 * Every custom variable value that needs no AI, the same in the New lane
 * dialog's preview and on the brain. A typed value wins (when allowed); then
 * `fixed` and `manual` use their default, `issue` reads the issue field (else
 * the default), and `agent` uses its default until an AI fills it.
 */
export function resolveDeterministicBranchVars(args: {
  pattern: string;
  vars?: Record<string, LaneBranchVarConfig> | null;
  issue?: unknown;
  explicitValues?: Record<string, string | null | undefined> | null;
}): DeterministicBranchVars {
  const names = extractCustomBranchVars(normalizeLaneBranchPattern(args.pattern));
  const vars = args.vars ?? {};
  const values: Record<string, string> = {};
  const agentVars: string[] = [];
  for (const name of names) {
    const config = vars[name];
    const explicit = acceptBranchVarValue(config, args.explicitValues?.[name]);
    if (explicit) {
      values[name] = explicit;
      continue;
    }
    const fallback = acceptBranchVarValue(config, config?.defaultValue);
    let value = fallback;
    if (config?.source === "issue") value = acceptBranchVarValue(config, branchVarValueFromIssue(args.issue, config.issueField)) || fallback;
    if (config?.source === "agent") agentVars.push(name);
    if (value) values[name] = value;
  }
  const missingVars = names.filter((name) => !values[name]);
  return {
    values,
    agentVars,
    missingVars,
    requiredMissing: missingVars.filter((name) => vars[name]?.required === true),
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderPatternParts(
  parts: LaneBranchPatternPart[],
  slug: string,
  userSlug: string,
  values: Record<string, string>,
): string {
  let out = "";
  // An empty variable just went by: the separators on either side of it
  // collapse into one, or go away at the start or end of the name.
  let collapse = false;
  for (const part of parts) {
    let text = part.kind === "text" ? part.text : part.kind === "slug" ? slug : part.kind === "user" ? userSlug : values[part.name] ?? "";
    if (part.kind === "var" && !text) {
      collapse = true;
      continue;
    }
    if (collapse && part.kind === "text") {
      const lead = BRANCH_SEPARATOR_RUN_START_RE.exec(text)?.[0] ?? "";
      const trail = BRANCH_SEPARATOR_RUN_END_RE.exec(out)?.[0] ?? "";
      if (lead && !out) {
        text = text.slice(lead.length);
      } else if (lead && trail) {
        // `/` is a folder and outranks `_` or `-`: `{a}_{b}/{slug}` with no `b` keeps the folder.
        const keep = trail.includes("/") || lead.includes("/") ? "/" : trail;
        out = `${out.slice(0, out.length - trail.length)}${keep}`;
        text = text.slice(lead.length);
      }
    }
    collapse = false;
    out += text;
  }
  if (collapse) out = out.replace(BRANCH_SEPARATOR_RUN_END_RE, "");
  return out;
}

export type RenderedBranchPattern = {
  /** The branch name, sanitized for git and every OS. */
  branch: string;
  /** Custom variables that had no value. */
  missingVars: string[];
  /** True when a missing variable made the branch use the fallback pattern. */
  usedFallback: boolean;
};

/**
 * A new lane's branch from a pattern. `slug` is the lane name (or an AI
 * branch fragment); `values` the custom variables' values, filled with their
 * config's defaults where empty. A missing value is omitted with one
 * separator next to it, or switches to the fallback pattern.
 */
export function renderBranchPattern(args: {
  pattern: string;
  slug: string;
  user?: string | null;
  values?: Record<string, string | null | undefined> | null;
  vars?: Record<string, LaneBranchVarConfig> | null;
  fallback?: LaneBranchFallbackConfig | null;
}): RenderedBranchPattern {
  const pattern = normalizeLaneBranchPattern(args.pattern);
  const slug = laneBranchSlug(args.slug) || "lane";
  const userSlug = laneBranchSlug(args.user) || "user";
  const names = extractCustomBranchVars(pattern);
  const values: Record<string, string> = {};
  for (const name of names) {
    const config = args.vars?.[name];
    const value = acceptBranchVarValue(config, args.values?.[name]) || acceptBranchVarValue(config, config?.defaultValue);
    if (value) values[name] = value;
  }
  const missingVars = names.filter((name) => !values[name]);
  const fallback = normalizeLaneBranchFallback(args.fallback);
  const render = (source: string): string =>
    sanitizeBranchName(renderPatternParts(parseLaneBranchPattern(source) ?? [], slug, userSlug, values))
    || renderLaneBranchName(DEFAULT_LANE_BRANCH_PREFIX, slug);
  if (missingVars.length && fallback.mode === "fallback-pattern") {
    return { branch: render(fallback.fallbackPattern), missingVars, usedFallback: true };
  }
  return { branch: render(pattern), missingVars, usedFallback: false };
}

/** The parts of the project's new-lane defaults a branch is rendered from. */
export type LaneBranchNamingDefaults = {
  branchPattern: string;
  branchVars?: Record<string, LaneBranchVarConfig> | null;
  branchFallback?: LaneBranchFallbackConfig | null;
};

/**
 * A new lane's branch in the project's saved pattern: `slug` from the lane
 * name or an AI fragment, custom variables from `explicitValues` (typed or AI),
 * then the saved config (fixed, issue fields, defaults), then the fallback rule.
 */
export function renderConfiguredLaneBranch(args: {
  defaults: LaneBranchNamingDefaults;
  slug: string;
  user?: string | null;
  issue?: unknown;
  explicitValues?: Record<string, string | null | undefined> | null;
}): RenderedBranchPattern {
  const { defaults } = args;
  const resolved = resolveDeterministicBranchVars({
    pattern: defaults.branchPattern,
    vars: defaults.branchVars,
    issue: args.issue,
    explicitValues: args.explicitValues,
  });
  return renderBranchPattern({
    pattern: defaults.branchPattern,
    slug: args.slug,
    user: args.user,
    values: resolved.values,
    vars: defaults.branchVars,
    fallback: defaults.branchFallback,
  });
}

/** A new lane's branch from the pattern's rendered prefix and the lane name. */
export function renderLaneBranchName(prefix: string, laneName: string): string {
  return sanitizeBranchName(`${prefix}${laneBranchSlug(laneName) || "lane"}`) || "lane";
}

/** `branch` without a default lane prefix (`daex/` or `ade/`), for display and name guesses. */
export function stripDefaultLaneBranchPrefix(branch: string): string {
  const prefix = ADE_LANE_BRANCH_PREFIXES.find((candidate) => branch.startsWith(candidate));
  return prefix ? branch.slice(prefix.length) : branch;
}

/** The placeholder branch an auto-create lane starts on: `<prefix><8 hex>`. */
export function temporaryLaneBranchName(prefix: string, hex: string): string {
  return `${prefix}${hex.toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 8)}`;
}

/**
 * Shaped like a placeholder in any pattern: it ends in its 8 hex characters.
 * Alone this is not proof (see the brain's marker), and it doesn't look at the
 * prefix: the pattern, or git's user name in it, may have changed since the
 * placeholder was made.
 */
export function looksLikeTemporaryLaneBranch(branch: string): boolean {
  return /(?:^|[^0-9a-f])[0-9a-f]{8}$/u.test(branch);
}

/**
 * The existing branch a new name clashes with, or null. Compared without case,
 * because Windows and macOS file systems fold it, and as paths: `arul/x`
 * cannot be made while a branch `arul` exists, nor `arul` while `arul/x`
 * does (git's "cannot lock ref").
 *
 * `existing` holds plain names (no `refs/heads/` or `origin/`).
 */
export function branchNameClash(candidate: string, existing: Iterable<string>): string | null {
  const key = candidate.toLowerCase();
  for (const name of existing) {
    const other = name.toLowerCase();
    if (other === key || key.startsWith(`${other}/`) || other.startsWith(`${key}/`)) return name;
  }
  return null;
}

/** The sentence for a new name that clashes with `clash` (see {@link branchNameClash}). */
export function branchNameClashMessage(branchName: string, clash: string): string {
  if (clash === branchName) {
    return `Branch "${branchName}" already exists locally or on the remote. Choose a different branch name.`;
  }
  if (clash.toLowerCase() === branchName.toLowerCase()) {
    return `Branch "${clash}" already exists. Names that differ only in case clash on Windows and macOS. Choose a different branch name.`;
  }
  return `Branch "${branchName}" can't sit next to the existing branch "${clash}": git can't make one a folder of the other. Choose a different branch name.`;
}
