import type {
  DesktopPairedMachineCredentials,
} from "../../../shared/types/pairedRuntime";
import type {
  RemoteRuntimeDoctorCheck,
  RemoteRuntimeDoctorResult,
  RemoteRuntimeTarget,
  RemoteRuntimeTargetRoute,
} from "../../../shared/types/remoteRuntime";
import {
  buildPairedEndpointCandidates,
  classifyPairedRuntimeFailure,
} from "./pairedRuntimeRoutes";
import type {
  RemoteRuntimeDoctorFailure,
  RemoteRuntimeHostStall,
} from "../../../shared/types/remoteRuntime";
import { hostStallFromHello } from "../../../shared/connectionDiagnosis";
import {
  openPairedSyncConnection,
  openSyncEnvelopeConnection,
  waitForSyncEnvelope,
  type AuthenticatedSyncConnection,
} from "./syncRuntimeTransport";
import { resolveAccountRelayProof, type AccountRelayProof } from "./pairedRuntimeErrors";
import {
  buildSshRouteCandidates,
  scanSshHostKeyForTarget,
} from "./sshTransport";
import { BRAND } from "../../../shared/brand";

const DEFAULT_DOCTOR_TIMEOUT_MS = 5_000;
/**
 * After a route's handshake, this many sync heartbeat pings measure its round
 * trip. Only when the person runs a check, never on a timer. Every host since
 * the sync protocol began answers a heartbeat ping with its request id.
 */
const DOCTOR_PING_COUNT = 5;
const DOCTOR_PING_TIMEOUT_MS = 2_000;
/** The ping phase never stretches a route's check by more than this. */
const DOCTOR_PING_PHASE_MS = 4_000;

/** What a successful paired probe learned from the machine's handshake, and the pings after it. */
type PairedProbeResult = { hostStall: RemoteRuntimeHostStall | null; pingRttMs?: number[]; handshakeMs?: number } | void;

/** Sends heartbeat pings one after another on an open, helloed connection; the round trips that came back. */
async function pingConnection(connection: AuthenticatedSyncConnection): Promise<number[]> {
  const rtts: number[] = [];
  const phaseEndsAt = Date.now() + DOCTOR_PING_PHASE_MS;
  for (let index = 0; index < DOCTOR_PING_COUNT; index += 1) {
    const remainingMs = phaseEndsAt - Date.now();
    if (remainingMs <= 0) break;
    const requestId = `doctor-ping-${index}-${Date.now()}`;
    const sentAt = performance.now();
    try {
      await waitForPong(connection, requestId, Math.min(DOCTOR_PING_TIMEOUT_MS, remainingMs));
      rtts.push(Math.round(performance.now() - sentAt));
    } catch {
      break;
    }
  }
  return rtts;
}

function waitForPong(connection: AuthenticatedSyncConnection, requestId: string, timeoutMs: number): Promise<void> {
  const reply = waitForSyncEnvelope(
    connection,
    (envelope) => envelope.type === "heartbeat" && envelope.requestId === requestId
      && (envelope.payload as { kind?: string } | null)?.kind === "pong",
    timeoutMs,
  ).then(() => undefined);
  connection.send("heartbeat", { kind: "ping", sentAt: new Date().toISOString(), dbVersion: 0 }, requestId);
  return reply;
}

/** Nearest-rank percentile of a few round trips. */
function percentile(values: readonly number[], pct: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((pct / 100) * sorted.length) - 1)] ?? null;
}

export type PairedProbeOptions = {
  /** The ADE account token a relay route needs, as on a real connect. */
  relayAccountToken?: string | null;
};

export type RemoteRuntimeDoctorDependencies = {
  probePaired?: (
    endpoint: string,
    credentials: DesktopPairedMachineCredentials,
    timeoutMs: number,
    options?: PairedProbeOptions,
  ) => Promise<PairedProbeResult>;
  /** Opens the route without logging in (see `liveConnection`). */
  probeReachable?: (endpoint: string, timeoutMs: number) => Promise<void>;
  probeSsh?: (
    target: RemoteRuntimeTarget,
    route: RemoteRuntimeTargetRoute,
    timeoutMs: number,
  ) => Promise<void>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sshEndpoint(route: RemoteRuntimeTargetRoute, fallbackPort: number | null): string {
  const host = route.hostname.includes(":") && !route.hostname.startsWith("[")
    ? `[${route.hostname}]`
    : route.hostname;
  return `${host}:${route.port ?? fallbackPort ?? 22}`;
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms.`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function defaultPairedProbe(
  endpoint: string,
  credentials: DesktopPairedMachineCredentials,
  timeoutMs: number,
  options: PairedProbeOptions = {},
): Promise<PairedProbeResult> {
  let connection: AuthenticatedSyncConnection | null = null;
  const startedAt = Date.now();
  try {
    connection = await openPairedSyncConnection({
      endpoint,
      credentials,
      connectTimeoutMs: timeoutMs,
      authTimeoutMs: timeoutMs,
      relayAccountToken: options.relayAccountToken ?? null,
      // A host that knows probes answers without replacing this device's
      // open connection; an older one ignores the field.
      purpose: "probe",
    });
    if (connection.hello.features?.rpcChannel !== true) {
      throw new Error("The host does not advertise runtime RPC support.");
    }
    if (connection.hello.features?.portForward !== true) {
      throw new Error("The host does not advertise port-forward support.");
    }
    const handshakeMs = Date.now() - startedAt;
    const hostStall = hostStallFromHello(connection.hello, Date.now());
    return { hostStall, handshakeMs, pingRttMs: await pingConnection(connection) };
  } finally {
    connection?.close(1000, "Connection doctor probe finished.");
  }
}

/**
 * How long a reachability probe waits after the socket opens. The relay
 * accepts the socket and then closes it at once (4501) when the machine is not
 * connected to it; a direct route stays open.
 */
const REACHABILITY_SETTLE_MS = 400;

async function defaultReachableProbe(endpoint: string, timeoutMs: number): Promise<void> {
  // The settle wait counts against the same budget as the open.
  const connection = await openSyncEnvelopeConnection({
    endpoint,
    connectTimeoutMs: Math.max(250, timeoutMs - REACHABILITY_SETTLE_MS),
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let removeClose = () => {};
      const timer = setTimeout(() => {
        removeClose();
        resolve();
      }, REACHABILITY_SETTLE_MS);
      removeClose = connection.onClose((info) => {
        clearTimeout(timer);
        reject(Object.assign(
          new Error("Sync endpoint closed the connection right after it opened."),
          { closeCode: info?.code ?? null, closeReason: info?.reason ?? null },
        ));
      });
    });
  } finally {
    connection.close(1000, "Connection doctor probe finished.");
  }
}

async function defaultSshProbe(
  target: RemoteRuntimeTarget,
  route: RemoteRuntimeTargetRoute,
  timeoutMs: number,
): Promise<void> {
  await scanSshHostKeyForTarget({
    ...target,
    hostname: route.hostname,
    port: route.port ?? target.port,
    routes: [],
  }, {
    env: {
      ...process.env,
      ADE_REMOTE_SSH_CONNECT_TIMEOUT_MS: String(timeoutMs),
    },
  });
}

/** The relay's close code for "no host is connected for that machine". */
const RELAY_CLOSE_HOST_OFFLINE = 4501;

/**
 * Which part of the path failed, from the error's structure first and its
 * text last. A relay that answers and says the machine is not connected is a
 * different problem (the machine) from a relay this computer cannot resolve
 * (this computer's network).
 */
export function classifyDoctorFailure(
  route: RemoteRuntimeDoctorCheck["route"],
  error: unknown,
): RemoteRuntimeDoctorFailure {
  const record = error && typeof error === "object" ? error as { closeCode?: unknown; code?: unknown } : null;
  if (record?.closeCode === RELAY_CLOSE_HOST_OFFLINE) return "host_offline";
  const message = errorMessage(error);
  const errno = typeof record?.code === "string" ? record.code : "";
  if (errno === "ENETUNREACH" || errno === "ENETDOWN" || /\bENET(?:UNREACH|DOWN)\b/.test(message)) {
    return "no_network";
  }
  // A LAN or tailnet name that does not resolve is that machine missing from
  // the network. The relay's public name not resolving is this computer's DNS.
  if (route === "relay" && (/\b(?:ENOTFOUND|EAI_AGAIN)\b|getaddrinfo/.test(message) || errno === "ENOTFOUND" || errno === "EAI_AGAIN")) {
    return "no_network";
  }
  return classifyPairedRuntimeFailure(error);
}

async function checkedProbe(args: {
  route: RemoteRuntimeDoctorCheck["route"];
  endpoint: string;
  timeoutMs: number;
  probe: () => Promise<PairedProbeResult>;
}): Promise<RemoteRuntimeDoctorCheck & { hostStall?: RemoteRuntimeHostStall | null }> {
  const startedAt = Date.now();
  try {
    // The ping phase after a login comes on top of the handshake's own budget.
    const result = await withTimeout(args.probe(), args.timeoutMs + DOCTOR_PING_PHASE_MS, `${args.route} probe`);
    const rtts = result?.pingRttMs ?? [];
    return {
      route: args.route,
      endpoint: args.endpoint,
      ok: true,
      // The handshake (socket and hello), as before the pings were added.
      latencyMs: Math.max(0, result?.handshakeMs ?? Date.now() - startedAt),
      ...(rtts.length > 0
        ? { pingCount: rtts.length, rttP50Ms: percentile(rtts, 50) ?? undefined, rttP95Ms: percentile(rtts, 95) ?? undefined }
        : {}),
      ...(result?.hostStall ? { hostStall: result.hostStall } : {}),
    };
  } catch (error) {
    return {
      route: args.route,
      endpoint: args.endpoint,
      ok: false,
      error: errorMessage(error),
      failure: classifyDoctorFailure(args.route, error),
    };
  }
}

const FAILURE_LABEL_ORDER: readonly RemoteRuntimeDoctorFailure[] = [
  "pairing",
  "authentication",
  "identity",
  "capability",
  "protocol",
  "host_offline",
  "no_network",
  "timeout",
  "unreachable",
  "superseded",
  "unknown",
];

const ROUTE_NAMES: Record<RemoteRuntimeDoctorCheck["route"], string> = {
  lan: "your local network",
  tailnet: "Tailscale",
  relay: `${BRAND.NAME}'s relay`,
  ssh: "SSH",
};

/**
 * One sentence over every route, and the one thing to do. A route that
 * worked wins: the machine is reachable, and the failed routes only matter
 * as a note (a LAN address is expected to fail away from home).
 */
export function diagnoseDoctorChecks(
  checks: readonly RemoteRuntimeDoctorCheck[],
  machineNameValue: string | null | undefined,
): NonNullable<RemoteRuntimeDoctorResult["diagnosis"]> | undefined {
  if (checks.length === 0) return undefined;
  const machine = machineNameValue?.trim() || "That computer";
  const working = checks.filter((check) => check.ok);
  if (working.length > 0) {
    const via = [...new Set(working.map((check) => ROUTE_NAMES[check.route]))].join(" and ");
    return { tone: "success", title: `${machine} is reachable through ${via}.` };
  }
  const seen = new Set(checks.map((check) => check.failure ?? "unknown"));
  const failure = FAILURE_LABEL_ORDER.find((entry) => seen.has(entry)) ?? "unknown";
  switch (failure) {
    case "pairing":
      return { tone: "danger", title: `${machine} says this device's pairing is out of date.`, fix: "Pair it again." };
    case "authentication":
      return {
        tone: "danger",
        title: "The relay would not vouch for this device.",
        fix: `Sign in to the same ${BRAND.NAME} account here and on ${machine}, then test again.`,
      };
    case "identity":
      return {
        tone: "warning",
        title: `A different computer answered at ${machine}'s saved address.`,
        fix: "Test again. If it keeps happening, pair the machine again.",
      };
    case "capability":
    case "protocol":
      return {
        tone: "warning",
        title: `${machine} is running a different version of ${BRAND.NAME} that can't take this connection.`,
        fix: `Update ${BRAND.NAME} on ${machine} (or here, if this computer is older), then test again.`,
      };
    case "host_offline":
      return {
        tone: "danger",
        title: `${machine} isn't connected to ${BRAND.NAME}'s relay.`,
        fix: `Make sure ${machine} is awake, online, and ${BRAND.NAME} is open there. If it is, open Connections on ${machine} and press Check to see what's blocking it.`,
      };
    case "no_network":
      return {
        tone: "danger",
        title: "This computer can't reach the internet.",
        fix: "Check this computer's Wi-Fi or network, then test again.",
      };
    case "timeout":
      return {
        tone: "danger",
        title: `${machine} didn't answer in time.`,
        fix: `It may be overloaded, asleep, or on a slow network. Test again in a moment.`,
      };
    default:
      return {
        tone: "danger",
        title: `Nothing answered at ${machine}'s addresses.`,
        fix: seen.has("unreachable") && !checks.some((check) => check.route === "relay")
          ? `It may be asleep or off, or ${BRAND.NAME} may be stopped there. Away from its network? Sign in to ${BRAND.NAME} on both computers so they can connect through the relay.`
          : `It may be asleep or off, or ${BRAND.NAME} may be stopped there.`,
      };
  }
}

export async function runRemoteRuntimeDoctor(args: {
  target?: RemoteRuntimeTarget | null;
  credentials?: DesktopPairedMachineCredentials | null;
  timeoutMs?: number;
  dependencies?: RemoteRuntimeDoctorDependencies;
  machineName?: string | null;
  /**
   * `"reachability"`: only open each route, never log in (see
   * RemoteConnectionService.runDoctor for when). Defaults to `"login"`.
   */
  routeProbe?: "login" | "reachability";
  /** The ADE account proof a relay login needs, as on a real connect. */
  getAccountRelayProof?: () => Promise<AccountRelayProof | null>;
}): Promise<RemoteRuntimeDoctorResult> {
  const timeoutMs = Math.max(250, Math.floor(args.timeoutMs ?? DEFAULT_DOCTOR_TIMEOUT_MS));
  const checks: Array<Promise<RemoteRuntimeDoctorCheck & { hostStall?: RemoteRuntimeHostStall | null }>> = [];
  const pairedProbe = args.dependencies?.probePaired ?? defaultPairedProbe;
  const reachableProbe = args.dependencies?.probeReachable ?? defaultReachableProbe;
  const sshProbe = args.dependencies?.probeSsh ?? defaultSshProbe;

  if (args.credentials) {
    const credentials = args.credentials;
    for (const candidate of buildPairedEndpointCandidates({
      endpoints: credentials.endpoints,
      relayUrl: credentials.relayUrl,
      endpointStates: credentials.endpointStates,
    })) {
      checks.push(checkedProbe({
        route: candidate.kind,
        endpoint: candidate.endpoint,
        timeoutMs,
        probe: async () => {
          if (args.routeProbe === "reachability") return await reachableProbe(candidate.endpoint, timeoutMs);
          const relayAccountToken = candidate.kind === "relay"
            ? (await resolveAccountRelayProof(credentials, args.getAccountRelayProof)).token
            : null;
          return await pairedProbe(candidate.endpoint, credentials, timeoutMs, { relayAccountToken });
        },
      }));
    }
  }

  if (args.target) {
    for (const route of buildSshRouteCandidates(args.target)) {
      checks.push(checkedProbe({
        route: "ssh",
        endpoint: sshEndpoint(route, args.target.port),
        timeoutMs,
        probe: () => sshProbe(args.target!, route, timeoutMs),
      }));
    }
  }

  const settled = await Promise.all(checks);
  const hostStall = settled.find((check) => check.hostStall)?.hostStall ?? null;
  const plainChecks: RemoteRuntimeDoctorCheck[] = settled.map(({ hostStall: _hostStall, ...check }) => check);
  const machineName = args.machineName
    ?? args.target?.name
    ?? args.credentials?.hostIdentity?.name
    ?? null;
  const diagnosis = diagnoseDoctorChecks(plainChecks, machineName);
  return {
    checks: plainChecks,
    ...(diagnosis ? { diagnosis } : {}),
    ...(hostStall ? { hostStall } : {}),
  };
}

