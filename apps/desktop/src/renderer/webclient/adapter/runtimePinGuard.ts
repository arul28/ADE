import { markExpected } from "../../../shared/expectedError";
import type { OpenProjectBinding } from "../../../shared/types";
import type { AdeSyncClient } from "../sync";
import type { AdapterProjectState } from "./infra/projectState";
import { BRAND } from "../../../shared/brand";

/**
 * Adapter-wide runtime-pin boundary guard.
 *
 * An Electron-contract call can arrive with a per-session runtime pin naming
 * the (machine, project) it must run against. A web adapter instance speaks to
 * exactly one machine and one bound project, and `CommandCaller` stamps that
 * project onto every project-scoped command — so a pin naming anything else
 * cannot be routed, and serving it anyway would be a wrong-machine or
 * wrong-project read or write.
 *
 * A pin naming THIS adapter's own machine and project is not a routing problem
 * at all: it restates where the call was already going. That is the common case
 * behind the Chats surface, which keeps the window's project binding while
 * showing a projectless page, so every pinned pty call it makes is pinned to
 * the machine already on the other end of the socket. Those proceed unpinned.
 *
 * The federated proxy (`federated.ts` `callDynamic`) routes every pinned call
 * to the adapter of the pin's own machine and project, and connects that
 * machine first when it is not connected (S14). So a foreign pin that reaches
 * an adapter here means a call went around the proxy; it still fails loudly
 * instead of being answered by the wrong machine.
 */

/**
 * The trailing runtime pin as the Electron contract declares it: a binding, or
 * nothing. Every pinned adapter member takes exactly this.
 */
export type RuntimePinArg = OpenProjectBinding | null | undefined;

/**
 * Whether a remote pin names the machine this adapter is connected to.
 *
 * A target id IS an environment id on the hosted client: `connectMachineEntry`
 * resolves a machine to `environment.envId` and hands that back as the target
 * the federated adapter binds, so the client's selected environment is the same
 * string the pin carries.
 */
function pinTargetsThisMachine(pin: { targetId: string }, client: AdeSyncClient): boolean {
  const envId = client.getStatus().selectedEnvId;
  return Boolean(envId) && pin.targetId === envId;
}

/**
 * The pin names a machine or project this adapter cannot reach. Callers that
 * have another way to deliver (the composer copying a message for a chat that
 * continues on another machine) test for it with
 * `isWebRuntimePinUnroutableError` instead of matching the message.
 */
export class WebRuntimePinUnroutableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebRuntimePinUnroutableError";
    // The browser has no path to that machine: a fact about where the chat
    // runs, which the caller shows or works around. Never a defect report.
    markExpected(this, "environment");
  }
}

export function isWebRuntimePinUnroutableError(error: unknown): boolean {
  return error instanceof WebRuntimePinUnroutableError
    || (error instanceof Error && error.name === "WebRuntimePinUnroutableError");
}

export type RuntimePinScope = {
  client: AdeSyncClient;
  state: AdapterProjectState;
};

/**
 * Throw unless the call can be served as-is: no pin, or a pin naming the
 * machine and project this adapter already talks to.
 *
 * Requiring the project to match too is the conservative half. Dropping a pin
 * means "use whatever project this adapter is bound to", which is the same
 * request only when the pin agrees; a same-machine pin naming a DIFFERENT
 * project would otherwise be silently answered for the wrong one.
 */
export function assertWebRuntimePinRoutable(
  operation: string,
  pin: RuntimePinArg,
  scope: RuntimePinScope,
): void {
  if (pin == null) return;
  // A `kind: "local"` pin names a runtime on the machine running the desktop
  // app — something the browser has no path to at all, and which carries no
  // targetId, so the remote comparison below could only report it as an
  // unroutable binding. Say what actually happened instead.
  if (pin.kind === "local") {
    throw new WebRuntimePinUnroutableError(`This chat runs on a machine ${BRAND.NAME} Web can't reach directly.`);
  }
  if (pinTargetsThisMachine(pin, scope.client) && pin.projectId === scope.state.getProjectId()) {
    return;
  }
  // The key is `remote:<targetId>:<projectId>` (federated.ts `bindingKey`) and
  // is used only to name the binding here — the routing decision above reads
  // the fields directly rather than splitting the key, which would break on any
  // id containing a colon.
  throw new WebRuntimePinUnroutableError(
    `${BRAND.NAME} Web sent ${operation} for ${pin.key || "an unknown binding"} to another machine's connection;`
    + " it was not run.",
  );
}

/**
 * The machine-only half of `assertWebRuntimePinRoutable`, for machine-scoped
 * calls (`machine_stats.*`, `shared/machineScope.ts`) that need no project: a
 * machine-only pin from Settings › Machines carries no matching project id, so
 * only the machine has to match. A `local` pin, or another machine's, throws.
 */
export function assertWebMachinePinRoutable(operation: string, pin: RuntimePinArg, client: AdeSyncClient): void {
  if (pin == null) return;
  if (pin.kind === "local") {
    throw new WebRuntimePinUnroutableError(`This machine can't be reached directly from ${BRAND.NAME} Web.`);
  }
  if (pinTargetsThisMachine(pin, client)) return;
  throw new WebRuntimePinUnroutableError(
    `${BRAND.NAME} Web sent ${operation} for ${pin.key || "an unknown binding"} to another machine's connection;`
    + " it was not run.",
  );
}

/**
 * Wrap the members of a namespace that take a trailing runtime pin, so each
 * one refuses a pin this adapter cannot serve (see
 * `assertWebRuntimePinRoutable`) before it runs. `pinArgIndex` maps a member
 * to the position of its pin in the desktop contract (`preload/global.d.ts`).
 */
export function guardPinnedMembers<T extends object>(
  namespace: T,
  operationPrefix: string,
  pinArgIndex: Record<string, number>,
  scope: RuntimePinScope,
): T {
  const members = namespace as Record<string, unknown>;
  for (const [name, index] of Object.entries(pinArgIndex)) {
    const member = members[name];
    if (typeof member !== "function") continue;
    // A subscription (`onEvent`) returns its unsubscribe synchronously, so it
    // throws; every other member is async and must reject instead, or a
    // caller's `.catch()` never sees the refusal.
    const subscription = /^on[A-Z]/.test(name);
    members[name] = (...args: unknown[]) => {
      try {
        assertWebRuntimePinRoutable(`${operationPrefix}.${name}`, args[index] as RuntimePinArg, scope);
      } catch (error) {
        if (subscription) throw error;
        return Promise.reject(error);
      }
      return (member as (...values: unknown[]) => unknown)(...args);
    };
  }
  return namespace;
}
