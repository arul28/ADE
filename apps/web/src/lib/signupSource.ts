/**
 * The marketing site's first touch, carried to the web app as one coarse slug
 * (`?daex_src=google`), so a sign-up there can say where the person first came
 * from. Only the slug crosses: never the referrer's address, a campaign name or
 * any id. The web app keeps it and hands it to Clerk at sign-up; the account
 * server keeps it only when it is on its own list (`SIGNUP_SOURCES` in
 * apps/account-directory/src/signupAnalytics.ts, which this list must match).
 */
import { FIRST_TOUCH_STORAGE_KEY } from "./marketingAnalytics";

export const SIGNUP_SOURCE_PARAM = "daex_src";

/**
 * The home page's "Get a free cloud computer for your agents" button: the web
 * app, whose signed-out page is the sign-up. `daex_entry` names the button for
 * the sign-up (`signup_entry: site_cloud_cta` on `ade_signed_up`).
 */
export const CLOUD_SIGNUP_ENTRY = "site_cloud_cta";

export type SignupSource =
  | "google"
  | "bing"
  | "chatgpt"
  | "perplexity"
  | "claude"
  | "producthunt"
  | "github"
  | "x"
  | "reddit"
  | "hn"
  | "youtube"
  | "linkedin"
  | "direct"
  | "other";

/** Host suffix (or utm_source value) → slug. First match wins. */
const SOURCE_RULES: ReadonlyArray<[RegExp, SignupSource]> = [
  [/(^|\.)google\.[a-z.]+$|^google$/, "google"],
  [/(^|\.)bing\.com$|^bing$/, "bing"],
  [/(^|\.)(chatgpt\.com|openai\.com)$|^chatgpt(\.com)?$/, "chatgpt"],
  [/(^|\.)perplexity\.ai$|^perplexity$/, "perplexity"],
  [/(^|\.)claude\.ai$|^claude$/, "claude"],
  [/(^|\.)producthunt\.com$|^producthunt$|^product_hunt$/, "producthunt"],
  [/(^|\.)github\.com$|^github$/, "github"],
  [/(^|\.)(x\.com|twitter\.com|t\.co)$|^(x|twitter)$/, "x"],
  [/(^|\.)reddit\.com$|^reddit$/, "reddit"],
  [/(^|\.)news\.ycombinator\.com$|^(hn|hackernews|ycombinator)$/, "hn"],
  [/(^|\.)(youtube\.com|youtu\.be)$|^youtube$/, "youtube"],
  [/(^|\.)(linkedin\.com|lnkd\.in)$|^linkedin$/, "linkedin"],
];

/**
 * The slug for a stored first touch (`firstTouchProperties`): its
 * `first_utm_source` when it names a known source, else its first referring
 * domain. `$direct` is `direct`; anything else is `other`.
 */
export function signupSourceSlug(firstTouch: Record<string, string> | null | undefined): SignupSource | null {
  if (!firstTouch) return null;
  const candidates = [firstTouch.first_utm_source, firstTouch.first_referring_domain]
    .map((value) => value?.trim().toLowerCase().replace(/^www\./, "") ?? "")
    .filter(Boolean);
  for (const candidate of candidates) {
    for (const [pattern, slug] of SOURCE_RULES) if (pattern.test(candidate)) return slug;
  }
  if (firstTouch.first_referring_domain === "$direct" && !firstTouch.first_utm_source) return "direct";
  return candidates.length > 0 ? "other" : null;
}

/** `href` with the slug added when it opens the web app; any other link, or no slug, comes back as it was. */
export function withSignupSource(href: string, slug: SignupSource | null, webClientOrigin: string): string {
  if (!slug) return href;
  try {
    const url = new URL(href);
    if (url.origin !== new URL(webClientOrigin).origin) return href;
    url.searchParams.set(SIGNUP_SOURCE_PARAM, slug);
    return url.toString();
  } catch {
    return href;
  }
}

/**
 * At a click on a link to the web app, adds this browser's first-touch slug
 * to it. Nothing when analytics is off for this visitor (the first touch is
 * then not kept either).
 */
export function decorateWebClientLink(target: Element, webClientOrigin: string, analyticsEnabled: boolean): void {
  if (!analyticsEnabled) return;
  const anchor = target.closest("a[href]");
  if (!(anchor instanceof HTMLAnchorElement)) return;
  let firstTouch: Record<string, string> | null = null;
  try {
    const stored = window.localStorage.getItem(FIRST_TOUCH_STORAGE_KEY);
    firstTouch = stored ? (JSON.parse(stored) as Record<string, string>) : null;
  } catch {
    firstTouch = null;
  }
  const next = withSignupSource(anchor.href, signupSourceSlug(firstTouch), webClientOrigin);
  if (next !== anchor.href) anchor.href = next;
}
