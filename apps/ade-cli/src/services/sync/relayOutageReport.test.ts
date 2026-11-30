import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ADE_TUNNEL_RELAY_URL } from "../../../../desktop/src/shared/accountDirectory";
import { createRelayOutageReporter, type RelayOutageReport } from "./relayOutageReport";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const TICK = 5 * SECOND;

describe("relay outage report", () => {
  let reports: RelayOutageReport[];
  let networkUp: boolean;
  let reporter: ReturnType<typeof createRelayOutageReporter>;
  // A machine in the reporting sample (one in four by its key's hash).
  const SAMPLED_KEY = "machine-1";
  const start = (options: { machineKey?: string | null; cloudComputer?: boolean } = {}) => {
    const created = createRelayOutageReporter({
      report: (report) => reports.push(report),
      isNetworkUp: () => networkUp,
      machineKey: () => (options.machineKey === undefined ? SAMPLED_KEY : options.machineKey),
      isCloudComputer: () => options.cloudComputer ?? false,
    });
    // The tunnel client's account-status heartbeat.
    setInterval(() => created.check(), TICK);
    return created;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    reports = [];
    networkUp = true;
    reporter = start();
    // The control socket reached relay once this run.
    reporter.noteUp();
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
      { outageMs: 5 * MINUTE, closeCode: 1006, failureKind: "closed", relayHost: "custom" },
    ]);
  });

  it("names only the default relay's host", () => {
    reporter.noteDown({ closeCode: 1006, failure: "Relay control closed (1006).", relayUrl: `${DEFAULT_ADE_TUNNEL_RELAY_URL}/host/key` });
    vi.advanceTimersByTime(5 * MINUTE);
    expect(reports.map((report) => report.relayHost)).toEqual([new URL(DEFAULT_ADE_TUNNEL_RELAY_URL).host]);
  });

  it("never reports from a run whose control socket never opened (a portal, proxy or firewall)", () => {
    vi.clearAllTimers();
    reporter = start();
    down(30 * MINUTE, "Relay control upgrade failed with HTTP 403: blocked by policy");
    expect(reports).toEqual([]);
    // Once it reached relay, a later outage reports.
    up(TICK);
    down(5 * MINUTE);
    expect(reports).toHaveLength(1);
  });

  it("never reports from a DAEX Cloud computer", () => {
    vi.clearAllTimers();
    reporter = start({ cloudComputer: true });
    reporter.noteUp();
    down(30 * MINUTE);
    expect(reports).toEqual([]);
  });

  it("reports from about one machine in four, the same machines on every run", () => {
    const reportingKeys = () => {
      const keys: string[] = [];
      for (let index = 0; index < 400; index += 1) {
        vi.clearAllTimers();
        reports = [];
        const key = `machine-key-${index}`;
        reporter = start({ machineKey: key });
        reporter.noteUp();
        down(5 * MINUTE);
        if (reports.length) keys.push(key);
      }
      return keys;
    };
    const first = reportingKeys();
    expect(first.length).toBeGreaterThan(70);
    expect(first.length).toBeLessThan(130);
    expect(reportingKeys()).toEqual(first);
    // No key, no sample.
    vi.clearAllTimers();
    reports = [];
    reporter = start({ machineKey: null });
    reporter.noteUp();
    down(5 * MINUTE);
    expect(reports).toEqual([]);
  });

  it.each([
    ["Relay control upgrade failed with HTTP 503: {\"error\":\"EOVERLOADED\"}", null, "http_503"],
    ["Unexpected server response: 502", null, "http_502"],
    ["Relay control closed (1011): ESHUTDOWN in progress", 1011, "closed"],
    ["Relay control upgrade failed with HTTP 0: EBUSY", null, "other"],
    ["connect ECONNREFUSED 203.0.113.7:443", null, "ECONNREFUSED"],
  ])("names the failure %j (close code %s) as %s, never a word the relay wrote", (failure, closeCode, kind) => {
    reporter.noteDown({ closeCode, failure, relayUrl: "https://relay.example.dev" });
    vi.advanceTimersByTime(5 * MINUTE);
    expect(reports.map((report) => report.failureKind)).toEqual([kind]);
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
