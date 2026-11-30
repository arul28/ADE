/**
 * One Sentry warning per real relay outage.
 *
 * The control socket redials quietly through ordinary drops, so a machine that
 * stays unreachable from the phone and other computers says nothing anywhere.
 * This reports an outage once it has lasted five minutes without a break, and
 * only while the machine wants relay: signed in, relay on, awake, not quitting,
 * and with a network. Asleep, offline, relay off or quitting time does not
 * count; the clock starts again after it. One event per outage (the next waits
 * for a reconnect), and at most one an hour per run.
 *
 * `check` rides an existing heartbeat (the tunnel client's account-status
 * tick); this file adds no timer of its own.
 */
import { scrubString } from "../../../../desktop/src/shared/sentry/scrub";
import { isExpectedOutcomeText } from "../../../../desktop/src/shared/sentry/expectedFailure";

export const RELAY_OUTAGE_REPORT_AFTER_MS = 5 * 60_000;
export const RELAY_OUTAGE_REPORT_MIN_INTERVAL_MS = 60 * 60_000;
/**
 * The heartbeat runs every few seconds. A longer gap between two checks means
 * the process was frozen (a sleep the power monitor has not reported yet), and
 * the time across it is not outage time.
 */
const FROZEN_GAP_MS = 30_000;
/** Failures that mean this machine has no route out, not that relay is down. */
const NO_ROUTE_FAILURE = /\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH)\b/;

export type RelayOutageReport = {
  outageMs: number;
  /** The last control close code, or null when the dial itself failed. */
  closeCode: number | null;
  /** A coarse failure kind (`ECONNREFUSED`, `http_503`, `closed`), never the message. */
  failureKind: string;
  /** The relay's host name only. */
  relayHost: string | null;
};

export type RelayOutageReporter = {
  /** A failure while the control link is down and this machine wants it up. */
  noteDown(facts: { closeCode: number | null; failure: string | null; relayUrl: string | null }): void;
  /** The control link opened: the outage is over and the next one may report. */
  noteUp(): void;
  /** Asleep, just woke, relay off, signed out, quitting: this time does not count. */
  pause(): void;
  /** The heartbeat: reports once the outage has lasted long enough. */
  check(): void;
};

function failureKindOf(closeCode: number | null, failure: string | null): string {
  const http = failure?.match(/\bUnexpected server response: (\d{3})\b/);
  if (http) return `http_${http[1]}`;
  const code = failure?.match(/\b(E[A-Z]{3,}|UND_ERR_[A-Z_]+)\b/);
  if (code) return code[1];
  if (closeCode != null) return "closed";
  return "other";
}

function hostOf(relayUrl: string | null): string | null {
  if (!relayUrl) return null;
  try {
    return scrubString(new URL(relayUrl).host, { maxLength: 120 }) || null;
  } catch {
    return null;
  }
}

export function createRelayOutageReporter(deps: {
  report(report: RelayOutageReport): void;
  /** False when the OS lists no network interface but loopback. */
  isNetworkUp(): boolean;
  now?: () => number;
}): RelayOutageReporter {
  const now = deps.now ?? Date.now;
  let downSinceMs: number | null = null;
  let reportedThisOutage = false;
  let lastReportAtMs: number | null = null;
  let lastCheckAtMs: number | null = null;
  let facts: { closeCode: number | null; failure: string | null; relayUrl: string | null } = {
    closeCode: null,
    failure: null,
    relayUrl: null,
  };

  return {
    noteDown(next) {
      facts = next;
      // A dial that found no route is this machine offline: that time does not count.
      if (NO_ROUTE_FAILURE.test(next.failure ?? "")) {
        downSinceMs = null;
        return;
      }
      downSinceMs ??= now();
    },
    noteUp() {
      downSinceMs = null;
      reportedThisOutage = false;
    },
    pause() {
      downSinceMs = null;
    },
    check() {
      const at = now();
      const previousCheckAtMs = lastCheckAtMs;
      lastCheckAtMs = at;
      if (downSinceMs == null || reportedThisOutage) return;
      if (previousCheckAtMs != null && at - previousCheckAtMs > FROZEN_GAP_MS) {
        downSinceMs = at;
        return;
      }
      if (at - downSinceMs < RELAY_OUTAGE_REPORT_AFTER_MS) return;
      if (!deps.isNetworkUp()) {
        downSinceMs = at;
        return;
      }
      if (facts.failure && isExpectedOutcomeText(facts.failure)) return;
      if (lastReportAtMs != null && at - lastReportAtMs < RELAY_OUTAGE_REPORT_MIN_INTERVAL_MS) return;
      reportedThisOutage = true;
      lastReportAtMs = at;
      deps.report({
        outageMs: at - downSinceMs,
        closeCode: facts.closeCode,
        failureKind: failureKindOf(facts.closeCode, facts.failure),
        relayHost: hostOf(facts.relayUrl),
      });
    },
  };
}
