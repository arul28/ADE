import { describe, expect, it } from "vitest";
import {
  connectionPhase,
  isSameLiveConnection,
  REMOTE_FAST_REDIAL_WINDOW_MS,
  type RemoteConnectionPhaseInput,
} from "./remoteConnectionPhase";

const NOW = 10_000_000;
const DROP = NOW - 60_000;

function status(overrides: Partial<RemoteConnectionPhaseInput>): RemoteConnectionPhaseInput {
  return {
    state: "connected",
    connectedAt: NOW - 600_000,
    reconnectingSinceMs: null,
    recovery: null,
    reconnectBlocked: null,
    disconnectedAt: null,
    ...overrides,
  };
}

describe("connectionPhase", () => {
  it.each([
    ["live", status({}), { phase: "live", sinceMs: NOW - 600_000, inFastRedialWindow: false }],
    ["held (declared down, shown connected)", status({ reconnectingSinceMs: DROP }), { phase: "held", sinceMs: DROP, inFastRedialWindow: true }],
    [
      "redialing inside the fast window",
      status({ state: "error", recovery: "reconnecting", disconnectedAt: DROP }),
      { phase: "redialing", sinceMs: DROP, inFastRedialWindow: true },
    ],
    [
      "redialing while it dials",
      status({ state: "connecting", recovery: "reconnecting", disconnectedAt: DROP }),
      { phase: "redialing", sinceMs: DROP, inFastRedialWindow: true },
    ],
    [
      "redialing past the fast window",
      status({ state: "error", recovery: "reconnecting", disconnectedAt: NOW - REMOTE_FAST_REDIAL_WINDOW_MS - 1 }),
      { phase: "redialing", sinceMs: NOW - REMOTE_FAST_REDIAL_WINDOW_MS - 1, inFastRedialWindow: false },
    ],
    [
      "a Reconnect the person pressed, of a link live in this session",
      status({ state: "connecting", recovery: null, disconnectedAt: DROP }),
      { phase: "redialing", sinceMs: DROP, inFastRedialWindow: true },
    ],
    ["a first connect", status({ state: "connecting", connectedAt: null }), { phase: "offline", sinceMs: null, inFastRedialWindow: false }],
    [
      "a deliberate Disconnect",
      status({ state: "error", recovery: "reconnecting", reconnectBlocked: "disconnected", disconnectedAt: DROP }),
      { phase: "offline", sinceMs: DROP, inFastRedialWindow: false },
    ],
    [
      "offline, waiting for the person",
      status({ state: "error", recovery: "waiting_for_user", disconnectedAt: DROP }),
      { phase: "offline", sinceMs: DROP, inFastRedialWindow: false },
    ],
    ["no status at all", null, { phase: "offline", sinceMs: null, inFastRedialWindow: false }],
  ] as const)("%s", (_name, input, expected) => {
    expect(connectionPhase(input, NOW)).toEqual(expected);
  });
});

describe("isSameLiveConnection", () => {
  it.each([
    ["the same live connection", status({ connectedAt: 42 }), "42", true],
    ["a new connection since", status({ connectedAt: 43 }), "42", false],
    ["the same connection, now held", status({ connectedAt: 42, reconnectingSinceMs: DROP }), "42", false],
    ["no longer connected", status({ state: "error", connectedAt: 42 }), "42", false],
  ] as const)("%s", (_name, input, mark, expected) => {
    expect(isSameLiveConnection(input, mark)).toBe(expected);
  });
});
