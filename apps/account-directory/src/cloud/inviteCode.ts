/**
 * Cloud referral invite code format and parser.
 *
 * Kept in its own tiny module (and re-exported from `./contract`) so shared
 * deeplink parsing on the signed-out web page does not pull the full cloud
 * API contract into the startup bundle.
 */

/** Invite codes: this many characters of `CLOUD_INVITE_ALPHABET` (no 0/O/1/I/L). */
export const CLOUD_INVITE_CODE_LENGTH = 8;
export const CLOUD_INVITE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/** The invite page on the website; the link is this plus the code. */
export const CLOUD_INVITE_URL_BASE = "https://ade-app.dev/invite/";
/** What the website's "Open in ADE" button opens: the app fills the code in Settings › Account. */
export const CLOUD_INVITE_DEEPLINK_BASE = "daex://invite/";

export const cloudInviteLink = (code: string): string => `${CLOUD_INVITE_URL_BASE}${code}`;

/**
 * The code in what a person pasted: the invite link, the `ade://` link, or the
 * bare code, any case, with spaces or dashes. Null when it can't be one.
 */
export function parseCloudInviteCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let text = input.trim();
  if (!text || text.length > 300) return null;
  const linked = text.match(/invite\/([^/?#\s]+)/i);
  if (linked) text = linked[1]!;
  const code = text.replace(/[\s-]+/g, "").toUpperCase();
  if (code.length !== CLOUD_INVITE_CODE_LENGTH) return null;
  for (const char of code) if (!CLOUD_INVITE_ALPHABET.includes(char)) return null;
  return code;
}
