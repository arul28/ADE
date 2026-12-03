import { describe, expect, it } from "vitest";
import {
  buildPairedEndpointCandidates,
  classifyPairedRuntimeEndpoint,
  classifyPairedRuntimeFailure,
  createRouteAttemptRecorder,
  dominantPairedRuntimeFailure,
  orderPairedCandidates,
  pairedRuntimeFailureCode,
  pairedRuntimeFailureMessage,
} from "./pairedRuntimeRoutes";
import {
  PairedRuntimeHelloRejectedError,
  PairedRuntimeRelayAuthRequiredError,
} from "./pairedRuntimeErrors";
import { isTailnetHostname } from "../../../shared/tailnet";

describe("paired runtime endpoint routes", () => {
  it("orders LAN before tailnet before relay and prefers recent success within a route kind", () => {
    const candidates = buildPairedEndpointCandidates({
      endpoints: [
        "wss://relay.example/connect/machine",
        "ws://100.64.20.3:8787",
        "ws://studio.local:8787",
        "ws://192.168.1.8:8787",
        "ws://studio.example.ts.net:8787",
      ],
      relayUrl: "wss://relay.example/connect/machine",
      endpointStates: [
        { endpoint: "ws://192.168.1.8:8787", lastSucceededAt: 200 },
        { endpoint: "ws://studio.local:8787", lastSucceededAt: 100 },
        { endpoint: "ws://studio.example.ts.net:8787", lastSucceededAt: 300 },
      ],
    });

    expect(
      candidates.map(({ endpoint, kind }) => ({ endpoint, kind })),
    ).toEqual([
      { endpoint: "ws://192.168.1.8:8787/", kind: "lan" },
      { endpoint: "ws://studio.local:8787/", kind: "lan" },
      { endpoint: "ws://studio.example.ts.net:8787/", kind: "tailnet" },
      { endpoint: "ws://100.64.20.3:8787/", kind: "tailnet" },
      { endpoint: "wss://relay.example/connect/machine", kind: "relay" },
    ]);
  });

  it("prefers a freshly discovered bound port within its route kind without jumping ahead of LAN", () => {
    const candidates = buildPairedEndpointCandidates({
      endpoints: [
        "ws://studio.local:8787",
        "ws://studio.local:8805",
        "ws://studio.example.ts.net:8805",
      ],
      endpointStates: [
        {
          endpoint: "ws://studio.local:8787",
          lastSucceededAt: 300,
          lastDiscoveredAt: 100,
        },
        {
          endpoint: "ws://studio.local:8805",
          lastSucceededAt: null,
          lastDiscoveredAt: 400,
        },
        {
          endpoint: "ws://studio.example.ts.net:8805",
          lastSucceededAt: null,
          lastDiscoveredAt: 500,
        },
      ],
    });

    expect(candidates.map((candidate) => candidate.endpoint)).toEqual([
      "ws://studio.local:8805/",
      "ws://studio.local:8787/",
      "ws://studio.example.ts.net:8805/",
    ]);
  });

  describe("a route whose failures have not been answered", () => {
    // Times are written as ages before now: the demotion has no clock window,
    // so the rows describe what the store remembers, not when it is read.
    const now = Date.now();
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    const lan = "ws://192.168.1.240:8787/";
    const tailnet = "ws://studio.example.ts.net:8787/";
    const relay = "wss://relay.example/connect/machine";

    it.each([
      {
        name: "stays last long after its failures once a tailnet route answered since",
        endpointStates: [
          { endpoint: lan, lastSucceededAt: now - HOUR, lastFailedAt: now - 10 * MINUTE, consecutiveFailures: 3 },
          { endpoint: tailnet, lastSucceededAt: now - MINUTE, lastFailedAt: null },
        ],
        expected: [tailnet, relay, lan],
      },
      {
        name: "is still demoted right after a fresh failure streak, and stays eligible",
        endpointStates: [
          { endpoint: lan, lastSucceededAt: now - HOUR, lastFailedAt: now - 1_000, consecutiveFailures: 2 },
        ],
        expected: [tailnet, relay, lan],
      },
      {
        name: "returns to kind order once mDNS has seen the address after its last failure",
        endpointStates: [
          { endpoint: lan, lastSucceededAt: now - HOUR, lastFailedAt: now - 1_000, consecutiveFailures: 2, lastDiscoveredAt: now - 500 },
        ],
        expected: [lan, tailnet, relay],
      },
      {
        name: "keeps a LAN address that never failed ahead of tailnet",
        endpointStates: [
          { endpoint: tailnet, lastSucceededAt: now - MINUTE, lastFailedAt: null },
        ],
        expected: [lan, tailnet, relay],
      },
      {
        name: "tries the more recently answering of two failing routes first",
        endpointStates: [
          { endpoint: lan, lastSucceededAt: now - HOUR, lastFailedAt: now - 30_000, consecutiveFailures: 2 },
          { endpoint: tailnet, lastSucceededAt: now - 20_000, lastFailedAt: now - 5_000, consecutiveFailures: 2 },
        ],
        expected: [relay, tailnet, lan],
      },
    ])("$name", ({ endpointStates, expected }) => {
      const candidates = buildPairedEndpointCandidates({
        endpoints: [lan, tailnet, relay],
        relayUrl: relay,
        endpointStates,
      });
      expect(orderPairedCandidates(candidates).map((candidate) => candidate.endpoint))
        .toEqual(expected);
    });
  });

  // A DAEX Cloud computer advertises a container-private address that changes
  // at each wake; dialed first, every new one held the relay back for seconds.
  describe("a machine that only the relay ever reached", () => {
    const relay = "wss://relay.example/connect/machine";
    const container = "ws://10.90.0.7:8787/";
    const oldContainer = "ws://10.90.0.3:8787/";
    const home = "ws://192.168.1.9:8787/";
    const oldHome = "ws://192.168.1.5:8787/";
    const tailnet = "ws://studio.example.ts.net:8787/";

    it.each([
      {
        name: "a cloud computer's new private address goes after the relay, an old failing one last",
        endpoints: [container, oldContainer, relay],
        endpointStates: [
          { endpoint: relay, lastSucceededAt: 500 },
          { endpoint: oldContainer, lastSucceededAt: null, lastFailedAt: 400, consecutiveFailures: 2 },
        ],
        expected: [relay, container, oldContainer],
      },
      {
        name: "an own machine once reached on the local network keeps a new address first",
        endpoints: [home, relay],
        endpointStates: [
          { endpoint: relay, lastSucceededAt: 500 },
          { endpoint: oldHome, lastSucceededAt: 100 },
        ],
        expected: [home, relay],
      },
      {
        name: "an own machine once reached over a tailnet keeps its local address first",
        endpoints: [home, tailnet, relay],
        endpointStates: [
          { endpoint: relay, lastSucceededAt: 500 },
          { endpoint: tailnet, lastSucceededAt: 100 },
        ],
        expected: [home, tailnet, relay],
      },
      {
        name: "an address mDNS saw on this network goes first",
        endpoints: [home, relay],
        endpointStates: [
          { endpoint: relay, lastSucceededAt: 500 },
          { endpoint: home, lastSucceededAt: null, lastDiscoveredAt: 600 },
        ],
        expected: [home, relay],
      },
      {
        name: "a new pairing, with no route answered yet, dials the local address first",
        endpoints: [home, relay],
        endpointStates: [],
        expected: [home, relay],
      },
    ])("$name", ({ endpoints, endpointStates, expected }) => {
      const candidates = buildPairedEndpointCandidates({ endpoints, relayUrl: relay, endpointStates });
      expect(candidates.map((candidate) => candidate.endpoint)).toEqual(expected);
      // The dial's own pass over the list (`pairedRuntimeBootstrap.ts`) keeps that order.
      expect(orderPairedCandidates(candidates).map((candidate) => candidate.endpoint)).toEqual(expected);
    });
  });

  it("classifies normalized CGNAT and ts.net hostnames as tailnet", () => {
    expect(classifyPairedRuntimeEndpoint("ws://100.127.255.254:8787")).toBe(
      "tailnet",
    );
    expect(classifyPairedRuntimeEndpoint("ws://100.128.0.1:8787")).toBe("lan");
    expect(
      classifyPairedRuntimeEndpoint("ws://studio.example.ts.net:8787"),
    ).toBe("tailnet");
    expect(classifyPairedRuntimeEndpoint("ws://192.168.1.2:8787")).toBe("lan");
    expect(
      classifyPairedRuntimeEndpoint("wss://relay.example/connect/id"),
    ).toBe("relay");
    expect(isTailnetHostname("  STUDIO.EXAMPLE.TS.NET. ")).toBe(true);
    expect(isTailnetHostname(" [100.64.0.1]. ")).toBe(true);
    expect(isTailnetHostname("100.128.0.1")).toBe(false);
  });

  it.each([
    ["refused", new Error("Failed to connect to sync endpoint: connect ECONNREFUSED 100.117.1.2:8787"), "ECONNREFUSED"],
    ["DNS", new Error("Failed to connect to sync endpoint: getaddrinfo ENOTFOUND mac.tailnet.ts.net"), "ENOTFOUND"],
    ["relay status", new Error("Failed to connect to sync endpoint: Unexpected server response: 502"), "http_502"],
    ["close frame", Object.assign(new Error("closed"), { closeCode: 4505 }), "ws_close_4505"],
    ["a known hello code", Object.assign(new Error("rejected"), { helloCode: "repair_required" }), "hello_repair_required"],
    ["a hello code this build does not know", Object.assign(new Error("rejected"), { helloCode: "my_machine_name" }), undefined],
    ["nested cause", new Error("wrapped", { cause: Object.assign(new Error("x"), { code: "EHOSTUNREACH" }) }), "EHOSTUNREACH"],
    ["deadline", new Error("Timed out connecting to sync endpoint after 3000ms."), "timeout"],
    ["an all-caps machine name", new Error("Can't reach EVAN-PC — it may be asleep."), undefined],
    ["a bare address", new Error("nothing answered at 192.168.1.5"), undefined],
  ])("reports only a fixed token for a failed route: %s", (_name, error, expected) => {
    expect(pairedRuntimeFailureCode(error)).toBe(expected);
  });

  it("classifies a host rejection from its code, never from the message it wrote", () => {
    // The exact rejection a host sends for a stale pairing. Its text mentions
    // no word any transport regex matches, which is how it used to surface as
    // "unknown" and hide the one instruction that helps.
    const repairRequired = "This device is not paired with this machine, or its saved"
      + " pairing is no longer valid. Pair it again.";
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError(repairRequired, "repair_required", {
        deviceId: "host-1",
        name: "Arul's Mac Studio",
      }),
    )).toBe("pairing");
    // Same message, host too old to send the specific code.
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError(repairRequired, "auth_failed"),
    )).toBe("pairing");
    // And with no code at all it is still a rejection, not a dead route.
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError(repairRequired, null),
    )).toBe("pairing");
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError("Sign in.", "relay_account_required"),
    )).toBe("authentication");
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeRelayAuthRequiredError("Sign in to ADE."),
    )).toBe("authentication");
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError(
        "A newer connection route already won this connection attempt.",
        "connection_attempt_superseded",
      ),
    )).toBe("superseded");
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError("Update ADE.", "protocol_version_mismatch"),
    )).toBe("protocol");
    // Neither of these is a pairing problem, and "pair it again" is the wrong
    // instruction for both: one machine needs an update, the other needs its
    // account session repaired. Both used to arrive as `auth_failed`.
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError(
        "The computer you're connecting to cannot verify ADE accounts. Update ADE there, then try again.",
        "host_update_required",
      ),
    )).toBe("protocol");
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError(
        "The ADE account session on the computer you're connecting to changed while connecting. Try again.",
        "account_session_changed",
      ),
    )).toBe("authentication");
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError(
        "The computer you're connecting to is not signed in to an ADE account. Sign in on that computer, then try again.",
        "account_not_signed_in",
      ),
    )).toBe("authentication");
    expect(classifyPairedRuntimeFailure(
      new PairedRuntimeHelloRejectedError(
        "The computer you're connecting to could not verify its ADE account session.",
        "account_verification_failed",
      ),
    )).toBe("authentication");
  });

  it("diagnoses one dominant cause and says it without routes or ports", () => {
    const attempts = [
      { kind: "lan", host: "192.168.1.240:8788", startedAt: 1, durationMs: 5, outcome: "failed", failure: "unreachable" },
      { kind: "tailnet", host: "studio.example.ts.net:8788", startedAt: 2, durationMs: 5, outcome: "failed", failure: "timeout" },
      { kind: "relay", host: "relay.example", startedAt: 3, durationMs: 5, outcome: "failed", failure: "pairing" },
    ] as const;
    // A single actionable rejection outranks a pile of dead routes.
    expect(dominantPairedRuntimeFailure([...attempts])).toBe("pairing");
    const message = pairedRuntimeFailureMessage("pairing", "Arul's Mac Studio");
    expect(message).toBe(
      "Arul's Mac Studio says this device's pairing is out of date — pair it again.",
    );
    for (const forbidden of ["192.168", "8788", "ts.net", "relay", "lan", "unknown"]) {
      expect(message.toLowerCase()).not.toContain(forbidden);
    }
    expect(dominantPairedRuntimeFailure([
      { kind: "lan", host: "a", startedAt: 1, durationMs: 1, outcome: "failed", failure: "unreachable" },
      { kind: "relay", host: "b", startedAt: 2, durationMs: 1, outcome: "failed", failure: "timeout" },
    ])).toBe("timeout");
    expect(pairedRuntimeFailureMessage("timeout", "Mac Studio")).toBe(
      "Can't reach Mac Studio. It may be asleep, or DAEX may be stopped there.",
    );
    expect(pairedRuntimeFailureMessage("authentication", "Mac Studio")).toBe(
      "Sign in to DAEX to connect through the relay.",
    );
    expect(pairedRuntimeFailureMessage(
      "authentication",
      "Mac Studio",
      "account_not_signed_in",
    )).toBe(
      "Mac Studio is not signed in to a DAEX account. Sign in there, then try again.",
    );
    expect(pairedRuntimeFailureMessage(
      "authentication",
      "Mac Studio",
      "account_verification_failed",
    )).toBe(
      "Mac Studio could not verify its DAEX account session. Open DAEX there and check that it is signed in to the same DAEX account, then try again.",
    );
    // No attempts recorded at all still produces a sentence, not an empty one.
    expect(dominantPairedRuntimeFailure([])).toBe("unknown");
    expect(pairedRuntimeFailureMessage("unknown", null)).toContain("that computer");
  });

  it("keeps transport failures meaningful when their sanitized text mentions a token", () => {
    expect(classifyPairedRuntimeFailure(
      new Error("socket failed with secret diagnostic-token"),
    )).toBe("unreachable");
    expect(classifyPairedRuntimeFailure(
      new Error("relay token rejected"),
    )).toBe("authentication");
    expect(classifyPairedRuntimeFailure(
      new Error("WebSocket closed: unauthorized"),
    )).toBe("authentication");
  });

  it("shares direct-before-relay ordering and preserves failures in bounded attempts", () => {
    const candidates = buildPairedEndpointCandidates({
      endpoints: [
        "wss://relay.example/connect/one",
        "ws://studio.local:8787",
      ],
      relayUrl: "wss://relay.example/connect/one",
    });
    expect(orderPairedCandidates([...candidates].reverse()).map((candidate) => candidate.kind))
      .toEqual(["lan", "relay"]);

    const recorder = createRouteAttemptRecorder(2);
    recorder.record({
      kind: "relay",
      host: "relay-one.example",
      startedAt: 1,
      durationMs: 1,
      outcome: "skipped",
      failure: "authentication",
    });
    recorder.record({
      kind: "relay",
      host: "relay-two.example",
      startedAt: 2,
      durationMs: 1,
      outcome: "skipped",
      failure: "authentication",
    });
    recorder.record({
      kind: "lan",
      host: "studio.local:8787",
      startedAt: 3,
      durationMs: 1,
      outcome: "failed",
      failure: "unreachable",
    });

    expect(recorder.attempts).toEqual([
      expect.objectContaining({ host: "relay-two.example", outcome: "skipped" }),
      expect.objectContaining({ host: "studio.local:8787", outcome: "failed" }),
    ]);
    expect(recorder.omittedAttemptCount).toBe(1);
  });
});
