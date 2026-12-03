import { stripAttachmentTokens } from "./attachmentLabels";
import { DEFAULT_LANE_BRANCH_PREFIX } from "./laneBranchName";

export const GENERIC_LANE_FALLBACK_NAME = "parallel-task";
export const GENERIC_LANE_FALLBACK_TITLE = "New Development Lane";
/** An auto-create placeholder in either default prefix: `daex/<8 hex>`, or `ade/<8 hex>` from before the rename. */
export const AUTO_LANE_TEMP_BRANCH_RE = /^(?:ade|daex)\/[0-9a-f]{8}$/u;

export const LANE_FALLBACK_STOPWORDS = new Set([
  "a",
  "also",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "being",
  "but",
  "can",
  "chat",
  "context",
  "could",
  "did",
  "discuss",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "hello",
  "help",
  "hey",
  "hi",
  "how",
  "i",
  "if",
  "im",
  "in",
  "into",
  "is",
  "it",
  "just",
  "let",
  "make",
  "me",
  "my",
  "of",
  "on",
  "please",
  "pls",
  "prompt",
  "so",
  "the",
  "then",
  "this",
  "though",
  "thought",
  "to",
  "use",
  "we",
  "with",
  "wrong",
  "you",
]);

// Top-level domains we strip when turning a URL or bare domain into name tokens,
// so "github.com" contributes "github" rather than "github com".
const NAMING_TLDS = new Set([
  "com", "org", "io", "net", "dev", "app", "co", "ai", "gov", "edu", "sh", "xyz", "me",
]);

// Filler phrases that add no signal to a name. Politeness lead-ins plus the
// "take a look at …" family that produced names like "take-look-at-https-github".
const NAMING_FILLER_RE =
  /\b(?:ok so|okay so|correct me if i'?m wrong|correct me if im wrong|correct if i'?m wrong|correct if im wrong|if i'?m wrong|if im wrong|please|pls|kindly|can you|could you|would you|will you|help me|i need(?: you)? to|i want(?: you)? to|i'?d like(?: you)? to|let'?s|lets|we need to|take a look at|have a look at|take a look|look at|look into|check out|go over|show me|give me|tell me about|use context skill|use the context skill)\b/giu;

// A bare domain like "github.com" (no scheme) — keep the significant label, drop the
// TLD. Built from NAMING_TLDS so the two never drift.
const NAMING_BARE_DOMAIN_RE = new RegExp(
  `\\b([a-z0-9][a-z0-9-]*)\\.(?:${[...NAMING_TLDS].join("|")})\\b`,
  "giu",
);

// A full URL with a scheme. Replaced by tokensFromUrl so the host/path contribute words.
const NAMING_URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/giu;

function tokensFromUrl(url: string): string {
  const withoutScheme = url.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "");
  const segments = withoutScheme.split(/[/?#&=]+/u).filter(Boolean);
  if (!segments.length) return "";
  const [host, ...rest] = segments;
  const hostLabels = host
    .split(".")
    .filter((label) => label.length > 0 && label.toLowerCase() !== "www" && !NAMING_TLDS.has(label.toLowerCase()));
  // Drop overly long opaque path segments (hashes, query blobs) that make poor name words.
  const pathLabels = rest.filter((segment) => segment.length > 0 && segment.length <= 24);
  return [...hostLabels, ...pathLabels].join(" ");
}

/**
 * Strip the noise that makes deterministic names ugly — fenced/inline code, URLs
 * (kept as host/path tokens), bare domains, and filler phrases — while preserving the
 * original casing so this can feed both a lowercase lane slug and a readable session title.
 */
export function cleanPromptForNaming(prompt: string): string {
  return stripAttachmentTokens(String(prompt ?? ""))
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(NAMING_URL_RE, (match) => ` ${tokensFromUrl(match)} `)
    .replace(NAMING_BARE_DOMAIN_RE, " $1 ")
    .replace(NAMING_FILLER_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeGenericSuffix(raw: string | null | undefined): string | null {
  const normalized = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24)
    .replace(/^-|-$/g, "");
  return normalized.length ? normalized : null;
}

export function genericLaneFallbackName(genericSuffix?: string | null): string {
  const suffix = normalizeGenericSuffix(genericSuffix);
  return suffix ? `${GENERIC_LANE_FALLBACK_NAME}-${suffix}` : GENERIC_LANE_FALLBACK_NAME;
}

const NAME_WORD_LIMIT = 5;
const isMeaningfulNameWord = (token: string): boolean => token.length > 1 && !LANE_FALLBACK_STOPWORDS.has(token);

/**
 * Up to five meaningful words, taken whole clause by whole clause: once the
 * name has two words, a clause that would not fit is left out rather than cut,
 * so "Live test of ADE Cloud, keep it short" names "live-test-ade-cloud", not
 * "…-cloud-keep". A first clause longer than the limit is still cut.
 */
function meaningfulNameWords(collapsed: string): string[] {
  const clauses = collapsed.toLowerCase().split(/[,;:!?()]+|\.(?=\s|$)|\s[-\u2013\u2014]+\s/u);
  const words: string[] = [];
  for (const clause of clauses) {
    const clauseWords = (clause.match(/[a-z0-9]+/g) ?? []).filter(isMeaningfulNameWord);
    if (!clauseWords.length) continue;
    if (words.length >= 2 && words.length + clauseWords.length > NAME_WORD_LIMIT) break;
    words.push(...clauseWords.slice(0, NAME_WORD_LIMIT - words.length));
    if (words.length >= NAME_WORD_LIMIT) break;
  }
  return words;
}

export function deriveDeterministicLaneNameFromPrompt(
  prompt: string,
  options: { genericSuffix?: string | null } = {},
): string {
  const collapsed = cleanPromptForNaming(prompt);
  if (!collapsed.length) return genericLaneFallbackName(options.genericSuffix);
  const tokens = collapsed.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const meaningfulWords = meaningfulNameWords(collapsed);
  const fallbackWords = tokens
    .filter((token) => token.length > 1)
    .slice(0, 4);
  const words = meaningfulWords.length ? meaningfulWords : fallbackWords;
  const slug = words
    .join("-")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug.length ? slug.slice(0, 48) : genericLaneFallbackName(options.genericSuffix);
}

const PRESERVED_TITLE_WORDS = new Map([
  ["ade", "ADE"],
  ["github", "GitHub"],
  ["ios", "iOS"],
  ["macos", "macOS"],
  ["codex", "Codex"],
  ["openai", "OpenAI"],
  ["oauth", "OAuth"],
]);

export function deriveDeterministicLaneTitleFromPrompt(prompt: string): string {
  const fragment = deriveDeterministicLaneNameFromPrompt(prompt);
  if (!fragment || fragment === GENERIC_LANE_FALLBACK_NAME || fragment.startsWith(`${GENERIC_LANE_FALLBACK_NAME}-`)) {
    return GENERIC_LANE_FALLBACK_TITLE;
  }
  return fragment
    .split("-")
    .filter(Boolean)
    .map((word) => PRESERVED_TITLE_WORDS.get(word) ?? `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");
}

export function deriveDeterministicAutoLaneIdentity(prompt: string): {
  laneTitle: string;
  branchFragment: string;
} {
  return {
    laneTitle: deriveDeterministicLaneTitleFromPrompt(prompt),
    branchFragment: deriveDeterministicLaneNameFromPrompt(prompt),
  };
}

export function branchFragmentFromLaneTitle(title: string): string {
  const slug = (String(title ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .join("-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/^-|-$/g, "");
  return slug.length ? slug : GENERIC_LANE_FALLBACK_NAME;
}

export function resolveCoherentAutoLaneIdentity(
  parsed: { laneTitle: string | null; branchFragment: string | null } | null | undefined,
  fallback: { laneTitle: string; branchFragment: string },
): { laneTitle: string; branchFragment: string } {
  const laneTitle = parsed?.laneTitle?.trim() || null;
  const branchFragment = parsed?.branchFragment?.trim().toLowerCase() || null;
  if (!laneTitle) return fallback;
  const titleSlug = branchFragmentFromLaneTitle(laneTitle);
  if (branchFragment && branchFragment === titleSlug) {
    return { laneTitle, branchFragment };
  }
  return { laneTitle, branchFragment: titleSlug };
}

export function resolveAppliedAutoLaneBranchFragment(args: {
  adoptedAiTitle: boolean;
  aiBranchFragment: string;
  identityTitle: string;
  occupied: (branchRef: string) => boolean;
  /** The branch pattern's rendered prefix; the default pattern's when absent. */
  prefix?: string;
}): string {
  const fromTitle = branchFragmentFromLaneTitle(args.identityTitle);
  const aiFragment = String(args.aiBranchFragment ?? "").trim().toLowerCase();
  const branchFragment = args.adoptedAiTitle && aiFragment ? aiFragment : fromTitle;
  if (args.occupied(`${args.prefix ?? DEFAULT_LANE_BRANCH_PREFIX}${branchFragment}`) && fromTitle !== branchFragment) {
    return fromTitle;
  }
  return branchFragment;
}

/** ADE's built-in placeholder shape, `daex/<8 hex>` or `ade/<8 hex>`; the brain also accepts the current pattern's. */
export function isAutoLaneTemporaryBranch(branchRef: string): boolean {
  return AUTO_LANE_TEMP_BRANCH_RE.test(branchRef);
}

/**
 * A legacy `ade/<8 hex>` placeholder, sent beside `autoNamedBranch` by a
 * client that may be talking to an older brain: that brain ignores the flag
 * and still treats this name as a placeholder to rename. A current brain
 * swaps it for one in the project's branch pattern. Stays `ade/`: that is the
 * exact name older brains and clients look for.
 */
export function legacyAutoLaneTemporaryBranch(): string {
  return `ade/${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

export function genericSuffixFromLaneFallbackName(fallbackName: string | null | undefined): string | null {
  const normalized = normalizeGenericSuffix(fallbackName);
  if (!normalized) return null;
  if (normalized.startsWith(`${GENERIC_LANE_FALLBACK_NAME}-`)) {
    return normalized.slice(GENERIC_LANE_FALLBACK_NAME.length + 1) || null;
  }
  const chatMatch = normalized.match(/^chat-(\d{8}-\d{6}(?:-[a-z0-9]+)?)/u);
  return chatMatch?.[1] ?? null;
}
