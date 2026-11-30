import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRelayOutageReporter, type RelayOutageReport } from "./relayOutageReport";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const TICK = 5 * SECOND;

describe("relay outage report", () => {
  let reports: RelayOutageReport[];
  let networkUp: boolean;
  let reporter: ReturnType<typeof createRelayOutageReporter>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    reports = [];
    networkUp = true;
    reporter = createRelayOutageReporter({ report: (report) => reports.push(report), isNetworkUp: () => networkUp });
    // The tunnel client's account-status heartbeat.
    setInterval(() => reporter.check(), TICK);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const down = (ms: number, failure = "Relay control closed (1006)."): void => {
    reporter.noteDown({
      closeCode: failure.startsWith("Relay control closed") ? 1006 : null,
      failure,
      relayUrl: "https://relay.example.dev/host/secret-machine-key",
    });
    vi.advanceTimersByTime(ms);
  };
  const up = (ms: number): void => {
    reporter.noteUp();
    vi.advanceTimersByTime(ms);
  };

  it("reports one outage after five minutes down, with no path in it", () => {
    down(5 * MINUTE - SECOND);
    expect(reports).toEqual([]);
    down(SECOND);
    // Still down past the hourly cap: the same outage never reports twice.
    down(90 * MINUTE);
    expect(reports).toEqual([
      { outageMs: 5 * MINUTE, closeCode: 1006, failureKind: "closed", relayHost: "relay.example.dev" },
    ]);
  });

  it("stays quiet through a link that drops and comes back every minute", () => {
    for (let i = 0; i < 30; i += 1) {
      down(MINUTE);
      up(SECOND);
    }
    expect(reports).toEqual([]);
  });

  it("reports a second outage only once the hourly cap allows it", () => {
    down(5 * MINUTE);
    expect(reports).toHaveLength(1);
    up(MINUTE);
    down(10 * MINUTE);
    expect(reports).toHaveLength(1);
    down(50 * MINUTE);
    expect(reports).toHaveLength(2);
    expect(reports[1]!.outageMs).toBeGreaterThanOrEqual(5 * MINUTE);
  });

  it.each([
    ["dials find no route", () => down(4 * MINUTE, "getaddrinfo ENOTFOUND relay.example.dev")],
    ["the machine sleeps", () => { reporter.pause(); vi.advanceTimersByTime(4 * MINUTE); }],
  ])("never counts the time while %s", (_case, interrupt) => {
    down(4 * MINUTE);
    interrupt();
    down(4 * MINUTE);
    interrupt();
    down(4 * MINUTE);
    expect(reports).toEqual([]);
  });

  it("waits while the OS lists no network, and counts from when it is back", () => {
    networkUp = false;
    down(20 * MINUTE);
    expect(reports).toEqual([]);
    networkUp = true;
    down(5 * MINUTE);
    expect(reports).toHaveLength(1);
  });

  it("does not count a freeze of the process as outage time", () => {
    down(4 * MINUTE);
    // A sleep the power monitor has not reported: the heartbeat stalls, then resumes.
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    down(4 * MINUTE);
    expect(reports).toEqual([]);
  });
});
