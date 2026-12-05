import { randomUUID } from "node:crypto";
import { hostStallFromHello, hostStorageWaitFromHealth } from "../../../shared/connectionDiagnosis";
import { hostUpdatingFromHealth } from "../../../shared/machineUpdating";
import type {
  DesktopPairedMachineCredentials,
} from "../../../shared/types/pairedRuntime";
import type {
  RemoteRuntimeConnectResult,
  RemoteRuntimeConnectionAttemptFailure,
  RemoteRuntimeTarget,
} from "../../../shared/types/remoteRuntime";
import { DESKTOP_CLIENT_NAMES } from "../../../shared/runtimeClientNames";
import { AdeExpectedError, markExpected, type ExpectedErrorKind } from "../../../shared/expectedError";
import {
  coerceProjects,
  validateRemoteRuntimeInitializeResult,
} from "./remoteBootstrap";
import type { RemoteTargetRegistry } from "./remoteTargetRegistry";
import { RuntimeRpcClient } from "./runtimeRpcClient";
import type { DesktopPairedMachineStore } from "./syncPairedMachineStore";
import {
  createSyncPortForwardClient,
  type SyncPortForwardClient,
} from "./syncPortForwardClient";
import {
  openSyncRuntimeTransport,
  type SyncRuntimeTransport,
} from "./syncRuntimeTransport";
import {
  buildPairedEndpointCandidates,
  classifyPairedRuntimeFailure,
  createRouteAttemptRecorder,
  dominantPairedRuntimeFailure,
  isRelayHostReplacedError,
  orderPairedCandidates,
  pairedRuntimeFailureCode,
  pairedRuntimeFailureMessage,
  pairedRouteConnectTimeoutMs,
  PAIRED_RUNTIME_HANDSHAKE_TIMEOUT_MS,
  pairedRuntimeRouteHost,
  recordPairedRouteFailure,
  type PairedRuntimeAccountHelloCode,
  type PairedRuntimeEndpointCandidate,
} from "./pairedRuntimeRoutes";
import {
  PairedRuntimeCompatibilityError,
  PairedRuntimeHelloRejectedError,
  PairedRuntimeRelayAuthRequiredError,
  PairedRuntimeTransportUnavailableError,
  resolveAccountRelayProof,
  type AccountRelayProof,
} from "./pairedRuntimeErrors";
import { BRAND } from "../../../shared/brand";

export type PairedRuntimeBootstrapResult = {
  client: RuntimeRpcClient;
  transport: SyncRuntimeTransport;
  portForwardClient: SyncPortForwardClient;
  /** Ephemeral owner whose proof authorized the active Relay route. */
  relayAccountOwnerUserId: string | null;
  result: RemoteRuntimeConnectResult;
};

type PairedRuntimeBootstrapOptions = {
  openTransport?: typeof openSyncRuntimeTransport;
  getAccountRelayProof?: () => Promise<AccountRelayProof | null>;
  relayWaitForHostMs?: number;
  signal?: AbortSignal;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pairedArch(
  target: RemoteRuntimeTarget,
  credentials: DesktopPairedMachineCredentials,
): string {
  if (target.lastSeenArch?.trim()) return target.lastSeenArch.trim();
  switch (credentials.hostIdentity.platform) {
    case "macOS":
      return "darwin";
    case "windows":
      return "windows";
    case "linux":
      return "linux";
    default:
      return "unknown";
  }
}

function isPairedTransportFailure(error: unknown): boolean {
  const message = errorMessage(error);
  return /sync (?:websocket|connection|endpoint)|runtime rpc channel|rpc channel (?:is )?(?:closed|unavailable)|failed to connect|timed out (?:connecting|waiting for (?:sync|method))|connection closed|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|socket hang up/i.test(
    message,
  );
}

function compatibilityError(error: unknown): PairedRuntimeCompatibilityError {
  return new PairedRuntimeCompatibilityError(
    `The paired ${BRAND.NAME} runtime could not initialize compatibly: ${errorMessage(error)} `
      + `Connect to this machine with SSH to update its ${BRAND.NAME} runtime, then try the paired connection again.`,
    error,
  );
}

export async function bootstrapPairedRuntime(args: {
  target: RemoteRuntimeTarget;
  registry: RemoteTargetRegistry;
  pairedStore: DesktopPairedMachineStore;
  appVersion: string;
  options?: PairedRuntimeBootstrapOptions;
}): Promise<PairedRuntimeBootstrapResult> {
  const credentials = args.target.pairedMachine
    ? args.pairedStore.getForReference(args.target.pairedMachine)
    : null;
  if (!credentials) {
    // The person removed this machine from ADE (its pairing goes with it)
    // while a project tab or recent still names it (ADE-DESKTOP-E3: Remove,
    // then open that project). They pair it again; nothing is broken.
    throw markExpected(new PairedRuntimeTransportUnavailableError(
      "The paired-machine credentials for this remote target were not found.",
    ), "user");
  }
  const candidates = buildPairedEndpointCandidates({
    endpoints: credentials.endpoints,
    relayUrl: credentials.relayUrl,
    endpointStates: credentials.endpointStates,
  });
  if (candidates.length === 0) {
    throw new PairedRuntimeTransportUnavailableError(
      "The paired machine has no usable sync endpoints.",
    );
  }

  const openTransport = args.options?.openTransport ?? openSyncRuntimeTransport;
  const correlationId = randomUUID();
  const attemptRecorder = createRouteAttemptRecorder();
  const { attempts } = attemptRecorder;
  // Seen on every attempt, also the ones the capped list drops: one malformed
  // hello anywhere keeps the failure a report.
  let protocolDriftSeen = false;
  const recordAttempt: typeof attemptRecorder.record = (attempt) => {
    if (isProtocolDrift(attempt)) protocolDriftSeen = true;
    attemptRecorder.record(attempt);
  };
  let relayAuthError: PairedRuntimeRelayAuthRequiredError | null = null;
  let accountHelloCode: PairedRuntimeAccountHelloCode | null = null;
  let relayRetried = false;
  // A route whose socket and hello went through but whose runtime never
  // answered `ade/initialize`: the final message names that step.
  let handshakeTimedOut = false;
  // Keep the phases explicit even if a future candidate-builder change
  // accidentally reorders endpoints.
  const orderedCandidates = orderPairedCandidates(candidates);
  // The user can remove (or re-pair) the machine while a dial is still running,
  // and the route bookkeeping below then finds no record to update. That ends
  // the connect: there is nothing left to connect to, and the answer says so
  // instead of the store's bare "not found".
  const unpairedMidDial = (error: unknown): unknown =>
    args.pairedStore.get(credentials.hostIdentity.deviceId)
      ? error
      : new AdeExpectedError(
        `${credentials.hostIdentity.name?.trim() || "This machine"} is no longer paired with this computer. Pair it again to connect.`,
        "user",
        { cause: error },
      );
  // The host just opened a new relay link (a machine back from sleep), during
  // the connect or the first calls: try the relay once more now, and don't
  // count it against the route.
  const failEndpoint = (
    candidate: PairedRuntimeEndpointCandidate,
    candidateIndex: number,
    error: unknown,
    failure: RemoteRuntimeConnectionAttemptFailure,
  ): void => {
    if (candidate.kind === "relay" && !relayRetried && isRelayHostReplacedError(error)) {
      relayRetried = true;
      orderedCandidates.splice(candidateIndex + 1, 0, candidate);
      return;
    }
    try {
      recordPairedRouteFailure(args.pairedStore, credentials.hostIdentity.deviceId, candidate.endpoint, failure);
    } catch (recordError) {
      throw unpairedMidDial(recordError);
    }
  };
  for (const [candidateIndex, candidate] of orderedCandidates.entries()) {
    if (args.options?.signal?.aborted) {
      throw args.options.signal.reason instanceof Error
        ? args.options.signal.reason
        : new Error("Sync connection cancelled.");
    }
    const attemptStartedAt = Date.now();
    const hasFallback = candidateIndex < orderedCandidates.length - 1;
    const safeHost = pairedRuntimeRouteHost(candidate.endpoint);
    let relayAccountToken: string | null = null;
    let relayAccountOwnerUserId: string | null = null;
    if (candidate.kind === "relay") {
      let proof: AccountRelayProof;
      try {
        proof = await resolveAccountRelayProof(credentials, args.options?.getAccountRelayProof);
      } catch (error) {
        relayAuthError = error instanceof PairedRuntimeRelayAuthRequiredError
          ? error
          : new PairedRuntimeRelayAuthRequiredError(`Sign in to ${BRAND.NAME} to connect through ${BRAND.NAME} Relay.`, error);
        recordAttempt({
          kind: candidate.kind,
          host: safeHost,
          startedAt: attemptStartedAt,
          durationMs: Math.max(0, Date.now() - attemptStartedAt),
          outcome: "skipped",
          failure: "authentication",
        });
        continue;
      }
      relayAccountToken = proof.token;
      relayAccountOwnerUserId = proof.userId;
    }
    let transport: SyncRuntimeTransport;
    const directConnectTimeoutMs = pairedRouteConnectTimeoutMs(candidate.kind, hasFallback);
    // The connect's phases on this route, for the connected attempt's record.
    let socketOpenAt: number | null = null;
    try {
      transport = await openTransport({
        credentials,
        endpoint: candidate.endpoint,
        appVersion: args.appVersion,
        relayAccountToken,
        ...(candidate.kind === "relay" ? { correlationId } : {}),
        ...(candidate.kind === "relay" && args.options?.relayWaitForHostMs
          ? { relayWaitForHostMs: args.options.relayWaitForHostMs }
          : {}),
        ...(args.options?.signal ? { signal: args.options.signal } : {}),
        ...(directConnectTimeoutMs != null ? { connectTimeoutMs: directConnectTimeoutMs } : {}),
        onSocketOpen: () => { socketOpenAt = Date.now(); },
      });
    } catch (error) {
      if (args.options?.signal?.aborted) {
        throw error;
      }
      if (error instanceof PairedRuntimeRelayAuthRequiredError) {
        relayAuthError = error;
        recordAttempt({
          kind: candidate.kind,
          host: safeHost,
          startedAt: attemptStartedAt,
          durationMs: Math.max(0, Date.now() - attemptStartedAt),
          outcome: "failed",
          failure: "authentication",
        });
        continue;
      }
      if (
        error instanceof PairedRuntimeHelloRejectedError
        && (
          error.helloCode === "account_not_signed_in"
          || error.helloCode === "account_verification_failed"
        )
        && accountHelloCode == null
      ) {
        accountHelloCode = error.helloCode;
      }
      const failure = classifyPairedRuntimeFailure(error);
      failEndpoint(candidate, candidateIndex, error, failure);
      recordAttempt({
        kind: candidate.kind,
        host: safeHost,
        startedAt: attemptStartedAt,
        durationMs: Math.max(0, Date.now() - attemptStartedAt),
        outcome: "failed",
        failure,
        errorCode: pairedRuntimeFailureCode(error),
      });
      continue;
    }

    if (transport.connection.hello.features?.portForward !== true) {
      transport.close();
      recordAttempt({
        kind: candidate.kind,
        host: safeHost,
        startedAt: attemptStartedAt,
        durationMs: Math.max(0, Date.now() - attemptStartedAt),
        outcome: "failed",
        failure: "capability",
      });
      continue;
    }

    const helloAnsweredAt = Date.now();
    const client = new RuntimeRpcClient(transport);
    let initializeResult: unknown;
    const latencyStartedAt = Date.now();
    // Pipelined: `projects.list` goes out right behind `initialize` instead of
    // one round trip later. The runtime marks the session initialized before
    // its first await, so the second request finds it ready. Its answer is
    // used only once `initialize` proves the runtime compatible; any failure
    // other than a dead transport falls back to asking again afterwards.
    const initializing = client.initialize(
      DESKTOP_CLIENT_NAMES.remote,
      args.appVersion,
      { timeoutMs: PAIRED_RUNTIME_HANDSHAKE_TIMEOUT_MS },
    );
    const pipelinedProjects = client.call("projects.list", {}, { timeoutMs: PAIRED_RUNTIME_HANDSHAKE_TIMEOUT_MS });
    pipelinedProjects.catch(() => {});
    try {
      initializeResult = await initializing;
    } catch (error) {
      client.close();
      if (isPairedTransportFailure(error)) {
        const failure = classifyPairedRuntimeFailure(error);
        if (failure === "timeout") handshakeTimedOut = true;
        failEndpoint(candidate, candidateIndex, error, failure);
        recordAttempt({
          kind: candidate.kind,
          host: safeHost,
          startedAt: attemptStartedAt,
          durationMs: Math.max(0, Date.now() - attemptStartedAt),
          outcome: "failed",
          failure,
          errorCode: failure === "timeout" ? "handshake_timeout" : pairedRuntimeFailureCode(error),
        });
        continue;
      }
      throw compatibilityError(error);
    }
    const latencyMs = Math.max(0, Date.now() - latencyStartedAt);
    const sinceAttempt = (at: number | null) => (at == null ? null : Math.max(0, at - attemptStartedAt));
    const phases = {
      socketMs: sinceAttempt(socketOpenAt),
      helloMs: sinceAttempt(helloAnsweredAt),
      initializeMs: sinceAttempt(latencyStartedAt + latencyMs),
    };

    let initializeInfo: ReturnType<typeof validateRemoteRuntimeInitializeResult>;
    try {
      initializeInfo = validateRemoteRuntimeInitializeResult({
        result: initializeResult,
        expectedVersion: args.appVersion,
      });
    } catch (error) {
      client.close();
      throw compatibilityError(error);
    }

    let projects;
    try {
      projects = coerceProjects(await pipelinedProjects.catch(async (error) => {
        if (isPairedTransportFailure(error)) throw error;
        return await client.call("projects.list", {}, { timeoutMs: PAIRED_RUNTIME_HANDSHAKE_TIMEOUT_MS });
      }));
    } catch (error) {
      client.close();
      if (isPairedTransportFailure(error)) {
        const failure = classifyPairedRuntimeFailure(error);
        failEndpoint(candidate, candidateIndex, error, failure);
        recordAttempt({
          kind: candidate.kind,
          host: safeHost,
          startedAt: attemptStartedAt,
          durationMs: Math.max(0, Date.now() - attemptStartedAt),
          outcome: "failed",
          failure,
          errorCode: pairedRuntimeFailureCode(error),
        });
        continue;
      }
      throw compatibilityError(error);
    }

    try {
      const connectedAt = Date.now();
      recordAttempt({
        kind: candidate.kind,
        host: safeHost,
        startedAt: attemptStartedAt,
        durationMs: Math.max(0, connectedAt - attemptStartedAt),
        outcome: "connected",
        phases,
      });
      const updated = args.registry.update(args.target.id, {
        lastSeenArch: pairedArch(args.target, credentials),
        runtimeBinaryVersion: initializeInfo.version,
        lastConnectedAt: connectedAt,
      });
      const routeUpdatedCredentials = args.pairedStore.markEndpointSucceeded(
        credentials.hostIdentity.deviceId,
        candidate.endpoint,
        connectedAt,
      );
      if (Object.prototype.hasOwnProperty.call(
        transport.connection.hello,
        "cloudRelayWssUrl",
      )) {
        const learnedRelay = transport.connection.hello.cloudRelayWssUrl ?? null;
        const endpointsWithoutPreviousRelay = routeUpdatedCredentials.endpoints.filter(
          (endpoint) => endpoint !== credentials.relayUrl,
        );
        args.pairedStore.save(
          {
            ...routeUpdatedCredentials,
            relayUrl: learnedRelay,
            endpoints: learnedRelay
              ? [learnedRelay, ...endpointsWithoutPreviousRelay]
              : endpointsWithoutPreviousRelay,
          },
          { replaceConnectionMetadata: true },
        );
      }
      const portForwardClient = createSyncPortForwardClient(transport.connection, {
        machineLabel: updated.name?.trim() || updated.hostname?.trim() || null,
      });
      return {
        client,
        transport,
        portForwardClient,
        relayAccountOwnerUserId,
        result: {
          target: updated,
          arch: updated.lastSeenArch ?? "unknown",
          version: initializeInfo.version,
          appVersion: initializeInfo.desktopAppVersion,
          hostStartedAt: initializeInfo.hostStartedAt,
          hostUpdateBlock: initializeInfo.hostUpdateBlock,
          updateInstallMode: initializeInfo.updateInstallMode,
          downloadUrl: initializeInfo.downloadUrl,
          route: {
            kind: candidate.kind,
            endpoint: candidate.endpoint,
            latencyMs,
            correlationId,
            attempts,
            ...(attemptRecorder.omittedAttemptCount > 0
              ? { omittedAttemptCount: attemptRecorder.omittedAttemptCount }
              : {}),
          },
          capabilities: initializeInfo.capabilities,
          compatibilityWarnings: initializeInfo.compatibilityWarnings,
          projects,
          hostStall: hostStallFromHello(transport.connection.hello, Date.now()),
          hostStorageWait: hostStorageWaitFromHealth(transport.connection.hello.hostHealth, Date.now()),
          hostUpdating: hostUpdatingFromHealth(transport.connection.hello.hostHealth, Date.now()),
        },
      };
    } catch (error) {
      client.close();
      throw unpairedMidDial(error);
    }
  }

  // Every route is spent. Diagnose once from the recorded attempts and say it
  // in one sentence — the per-route hosts, ports and outcomes stay in
  // `attempts` for the UI's route details and the diagnostic ID.
  const failure = dominantPairedRuntimeFailure(attempts);
  const diagnostic = {
    correlationId,
    attempts,
    failure,
    ...(attemptRecorder.omittedAttemptCount > 0
      ? { omittedAttemptCount: attemptRecorder.omittedAttemptCount }
      : {}),
  };
  // A skipped relay leg only wins when nothing more actionable was found; a
  // host that rejected the pairing outranks "you aren't signed in".
  if (relayAuthError && failure === "authentication" && accountHelloCode == null) {
    throw new PairedRuntimeRelayAuthRequiredError(
      relayAuthError.message,
      relayAuthError.cause,
      diagnostic,
    );
  }
  const unavailable = new PairedRuntimeTransportUnavailableError(
    // The message names the computer as ADE shows it (its ADE name), not
    // the host name of its operating system.
    pairedRuntimeFailureMessage(failure, args.target.name.trim() || credentials.hostIdentity.name, accountHelloCode, { handshakeTimedOut }),
    undefined,
    diagnostic,
  );
  const kind = pairedRouteFailureKind(failure, protocolDriftSeen);
  throw kind ? markExpected(unavailable, kind) : unavailable;
}

/**
 * Only an older or newer ADE on the other machine is the person's to fix
 * among protocol failures. A malformed hello or a payload this build cannot
 * read is contract drift between two ADE builds, and stays a report.
 */
const VERSION_SKEW_ERROR_CODES = new Set(["hello_host_update_required", "hello_protocol_version_mismatch"]);

function isProtocolDrift(attempt: { failure?: RemoteRuntimeConnectionAttemptFailure; errorCode?: string }): boolean {
  return attempt.failure === "protocol" && !VERSION_SKEW_ERROR_CODES.has(attempt.errorCode ?? "");
}

/**
 * Drift on any route stays a report, whatever cause dominates the headline;
 * otherwise every protocol failure was version skew, the person's to fix.
 */
function pairedRouteFailureKind(
  failure: RemoteRuntimeConnectionAttemptFailure,
  protocolDriftSeen: boolean,
): ExpectedErrorKind | null {
  return protocolDriftSeen ? null : PAIRED_ROUTE_FAILURE_KIND[failure];
}

/**
 * Every route spent, by its dominant cause. The machine asleep, busy, or
 * another computer at its saved address is the network between the two; a
 * stale pairing, a sign-in or an older ADE there is the person's to fix, and
 * the headline says how. Only a cause ADE could not name stays a report.
 */
const PAIRED_ROUTE_FAILURE_KIND: Record<RemoteRuntimeConnectionAttemptFailure, ExpectedErrorKind | null> = {
  unreachable: "network",
  timeout: "network",
  identity: "network",
  superseded: "network",
  pairing: "user",
  authentication: "user",
  capability: "user",
  protocol: "user",
  unknown: null,
};
