import React from "react";
import { WarningCircle } from "@phosphor-icons/react";

/**
 * A read that failed, said as one line with Retry, in the empty line's place
 * (`CtoEmptyLine`'s look). A failed read never shows as "Nothing …": that is
 * only for a read that answered with nothing.
 */
export function BotReadFailed({
  what,
  message,
  onRetry,
  testId,
}: {
  /** "its activity", "your scouts": the line says "Couldn't load <what>". */
  what: string;
  /** The error, as the tooltip. */
  message?: string | null;
  onRetry: () => void;
  testId?: string;
}) {
  return (
    <p className="ade-cto-empty" data-tone="crit" role="status" title={message ?? undefined} data-testid={testId}>
      <span className="ade-cto-empty-icon" aria-hidden><WarningCircle size={14} /></span>
      <span className="ade-cto-empty-text">{`Couldn't load ${what}`}</span>
      <button type="button" className="ade-cto-link shrink-0" onClick={onRetry}>Retry</button>
    </p>
  );
}
