import { CLOUD_WAKE_WAIT_MS } from "../../../shared/adeCloud";
import { normalizeGitRemoteIdentity } from "../../../shared/crossMachineHandoff";
import { remoteProjectBindingKey } from "../../../shared/projectIdentity";
import type { OpenProjectBinding } from "../../../shared/types/core";
import type { RemoteRuntimeConnectionStatus, RemoteRuntimeProjectRecord } from "../../../shared/types/remoteRuntime";
import { ipcErrorMessage } from "../../lib/format";
import type { AdeCloudLaneComputer } from "../../state/adeCloudLaneIndex";
import { connectWithRetry } from "./connectWithRetry";
import { connectMachine } from "../../lib/machineConnect";
import { MachineConnectError, sameMachineKey } from "../../../shared/machineAddress";
import { BRAND } from "../../../shared/brand";

type RemoteBinding = OpenProjectBinding & { kind: "remote" };

const CONNECT_RETRY_MS = 2_000;

function bindingFor(
  target: { id: string; name: string; hostname?: string | null },
  project: RemoteRuntimeProjectRecord,
): RemoteBinding {
  return {
    kind: "remote",
    key: remoteProjectBindingKey(target.id, project.projectId),
    targetId: target.id,
    runtimeName: target.name,
    transport: "paired",
    ...(target.hostname ? { hostname: target.hostname } : {}),
    projectId: project.projectId,
    rootPath: project.rootPath,
    displayName: project.displayName,
    gitOriginUrl: project.gitOriginUrl,
  };
}

/**
 * The lane computer's checkout of the project: under the tab's address, or
 * under the address the lane itself was made from (`lane.projectOrigin`, what
 * that computer cloned). A repository renamed on GitHub has both, and the Run
 * on menu lists the lane under either.
 */
function projectByOrigin(
  projects: readonly RemoteRuntimeProjectRecord[] | null | undefined,
  origins: readonly string[],
): RemoteRuntimeProjectRecord | null {
  if (origins.length === 0) return null;
  return (projects ?? []).find((project) => {
    const projectOrigin = normalizeGitRemoteIdentity(project.gitOriginUrl);
    return project.exists !== false && projectOrigin != null && origins.includes(projectOrigin);
  }) ?? null;
}

/**
 * The project binding of an ADE Cloud lane's computer, so a send to that lane
 * goes to that computer (every call of the chat keeps this pin).
 *
 * In order, cheapest first:
 * 1. A paired computer whose connection lists the project: its binding. The
 *    send wakes an asleep computer by itself (a person's write wakes it).
 * 2. A paired computer the Work list already holds a binding for.
 * 3. Else ADE pairs this computer with it if needed, connects (which wakes
 *    it), and finds the project there. `onWaking` fires first so the person
 *    sees why the send waits.
 */
export async function resolveAdeCloudLaneBinding(args: {
  lane: AdeCloudLaneComputer;
  originUrl: string | null;
  connections: readonly RemoteRuntimeConnectionStatus[];
  /** A binding the Work list holds for this remote target, if any. */
  knownBindingFor: (targetId: string) => OpenProjectBinding | null;
  stillWanted: () => boolean;
  onWaking: () => void;
}): Promise<RemoteBinding> {
  const { lane } = args;
  const origins = [...new Set([normalizeGitRemoteIdentity(args.originUrl), normalizeGitRemoteIdentity(lane.projectOrigin)])]
    .filter((origin): origin is string => origin != null);
  const connection = args.connections.find((candidate) => lane.machineKey && sameMachineKey(candidate.target.pairedMachine?.machineKey, lane.machineKey))
    ?? args.connections.find((candidate) => candidate.target.hostname?.trim().toLowerCase() === lane.instanceId.toLowerCase())
    ?? null;
  if (connection) {
    const project = projectByOrigin(connection.projects, origins);
    if (project) return bindingFor(connection.target, project);
    const known = args.knownBindingFor(connection.target.id);
    if (known?.kind === "remote" && known.targetId === connection.target.id) return known;
  }

  let target: { id: string; name: string; hostname?: string | null } | null = connection?.target ?? null;
  if (!target) {
    if (!lane.machineKey) throw new Error(`${BRAND.NAME} can't reach the computer of ${lane.laneName} yet. Try again in a minute.`);
    // Never connected from here: contract C2 wakes a sleeping computer, pairs
    // this one with it through the account, and connects.
    args.onWaking();
    const machineKey = lane.machineKey;
    const address = await connectMachine(machineKey).catch(async (error: unknown) => {
      // Paired but not connected yet (a just-woken computer still settling):
      // the retry below connects it. Anything else is the reason the send stops.
      if (!(error instanceof MachineConnectError) || error.failure.reason !== "unreachable") throw error;
      const saved = await window.ade.machines.addressFor(machineKey).catch(() => null);
      if (saved?.kind === "remote") return saved;
      throw error;
    });
    if (address.kind !== "remote") throw new Error(`The computer of ${lane.laneName} is this computer.`);
    target = { id: address.targetId, name: address.name || lane.laneName, hostname: lane.instanceId };
  } else {
    args.onWaking();
  }
  if (!args.stillWanted()) throw new Error("Send cancelled.");
  const targetId = target.id;
  const { value: connected, lastError } = await connectWithRetry({
    connect: () => window.ade.remoteRuntime.connect(targetId),
    stillWanted: args.stillWanted,
    waitMs: CLOUD_WAKE_WAIT_MS,
    retryMs: CONNECT_RETRY_MS,
  });
  if (!connected) {
    const reason = lastError ? ipcErrorMessage(lastError) : "";
    throw new Error(`${BRAND.NAME} couldn't wake ${lane.laneName}${reason ? `: ${reason}` : "."}`);
  }
  const project = projectByOrigin(await window.ade.remoteRuntime.listProjects(targetId), origins);
  if (!project) throw new Error(`The computer of ${lane.laneName} doesn't have this project.`);
  return bindingFor(connected.target ?? target, project);
}
