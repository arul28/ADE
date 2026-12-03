import type { PendingInputRequest } from "../../../shared/types";
import { redactCommandLine } from "../../../shared/secretRedaction";
import { approvalTextParts, hasHiddenApprovalChars } from "../../../shared/approvalText";

/**
 * The thing an approval is actually about, pulled out of the request.
 *
 * The card's prose comes from the provider and is not always specific: an ADE
 * policy that decides "ask" supplies its own reason, and that reason replaces
 * the "Run command: …" headline the runtime would otherwise have built. The
 * result was a card reading only "This command requires approval" — the one
 * question it exists to answer ("which command?") left unanswered, while the
 * command sat in `providerMetadata.input` all along.
 *
 * Providers agree on `input`/`toolInput` carrying the tool's arguments, so this
 * reads whichever is present and returns the one field worth showing verbatim.
 * Returns null when there is nothing better than the prose — never a guess.
 */
export type ApprovalRequestDetail = {
  /** Monospace body: a shell command, or the path a file tool would touch. */
  text: string;
  /** What the text IS, for the card's little caption. */
  kind: "command" | "path";
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Only plain spaces, tabs and line feeds make a string empty. `.trim()` would
 * also drop a command of only `\r` or a BOM, which the card must name.
 */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && !/^[ \t\n]*$/.test(value) ? value : null;
}

export function approvalRequestDetail(
  request: Pick<PendingInputRequest, "providerMetadata"> | null | undefined,
): ApprovalRequestDetail | null {
  const metadata = asRecord(request?.providerMetadata);
  if (!metadata) return null;
  const input = asRecord(metadata.input) ?? asRecord(metadata.toolInput);
  if (!input) return null;
  const command = nonEmptyString(input.command) ?? nonEmptyString(input.cmd);
  // Shown on the approval card: masked, like every other command on screen.
  if (command) return { text: redactCommandLine(command), kind: "command" };
  const path = nonEmptyString(input.file_path)
    ?? nonEmptyString(input.filePath)
    ?? nonEmptyString(metadata.blockedPath);
  if (path) return { text: path, kind: "path" };
  return null;
}

/**
 * The card's prose as it is shown: masked like the command under it. A policy
 * reason or a provider headline can quote the command, secret and all.
 */
export function approvalDescriptionText(description: string | null | undefined): string | null {
  return description ? redactCommandLine(description) : null;
}

/**
 * True when the shown prose already contains the detail verbatim — in which
 * case repeating it below would just be the same string twice in one card.
 *
 * A detail that holds a character a screen would not draw (`\r`, a direction
 * override, a zero-width space) is never redundant: the exact command keeps
 * its own box, where each such character is named, and a match inside prose
 * that a screen draws differently is no proof the two read alike.
 *
 * Prose too long to show in full is never proof either: the card leaves out
 * its middle, and the command could stand there.
 */
export function approvalDetailIsRedundant(
  detail: ApprovalRequestDetail | null,
  description: string | null | undefined,
): boolean {
  if (!detail) return true;
  const shown = approvalDescriptionText(description);
  if (!shown) return false;
  if (hasHiddenApprovalChars(detail.text)) return false;
  if (approvalTextParts(shown).hiddenLength > 0) return false;
  return shown.includes(detail.text);
}
