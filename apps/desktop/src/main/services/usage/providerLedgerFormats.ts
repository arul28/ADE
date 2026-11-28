/**
 * Constants about providers' own on-disk usage records, shared by the live
 * chat path (ACP telemetry) and the history scanners (usage ledger worker). A
 * leaf module with no imports. The per-row readers live beside each dialect's
 * ledger (`acpHost/acpDialects/*UsageLedger.ts`, `grokTelemetry.ts`); they
 * import only leaf helpers, so the worker can load them.
 */

/** Copilot CLI's usage table in `session-store.db`, one row per model request. */
export const COPILOT_USAGE_TABLE = "assistant_usage_events";

/**
 * Grok reports cost in xAI's `cost_in_usd_ticks`: 10^10 ticks to the US
 * dollar (docs.x.ai cost tracking). Checked on Grok 1.0.92: a grok-4.6 turn
 * of 18333 uncached + 640 cached + 192 output tokens cost 381_380_000 ticks,
 * exactly xAI's published $2.00 / $0.50 / $6.00 per million at this scale.
 */
export const GROK_COST_TICKS_PER_USD = 10_000_000_000;
