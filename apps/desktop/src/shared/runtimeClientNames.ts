import { syntheticCallerId } from "./syntheticCallerId";

/**
 * Every name the desktop's main process gives a brain when it connects: the
 * runtime connection, its probes, recovery and remote runtimes.
 *
 * The brain keeps user-only verbs (deleting an installed simulator) for these
 * names. The name is the client's own claim, so this separates the desktop from
 * the `ade` CLI; it is not authentication.
 */
export const DESKTOP_CLIENT_NAMES = {
  local: "ade-desktop-local",
  localProbe: "ade-desktop-local-probe",
  serviceInstallProbe: "ade-desktop-service-install-probe",
  recovery: "ade-desktop-recovery",
  remote: "ade-desktop-remote",
} as const;

const DESKTOP_CLIENT_NAME_SET: ReadonlySet<string> = new Set(Object.values(DESKTOP_CLIENT_NAMES));

export function isDesktopClientName(name: string | null | undefined): boolean {
  return typeof name === "string" && DESKTOP_CLIENT_NAME_SET.has(name);
}

/**
 * The name a brain's CTO connects with when it runs actions for its tools: on
 * another machine over the paired channel, and on its home machine in process.
 *
 * Not a desktop name, so it never reaches user-only verbs, and the brain does
 * not count it as a user client. The action surface also refuses it the
 * secret-bearing actions (`isSecretBearingAdeAction`).
 */
export const CTO_REMOTE_CLIENT_NAME = "ade-cto-remote";

export function isCtoRemoteClientName(name: string | null | undefined): boolean {
  return name === CTO_REMOTE_CLIENT_NAME;
}

/**
 * The `ade/initialize` params the CTO's action caller sends, in process and
 * over the paired channel alike, so both are the same caller to the dispatcher.
 *
 * Role `cto` with no chat session: a chat-bound claim would be clamped to
 * `agent`, and the brain clamps `cto` to its own ceiling anyway. No chat id
 * travels, so a target cannot mistake this caller for one of its own agents.
 */
export function ctoCallerInitializeParams(version: string): Record<string, unknown> {
  return {
    protocolVersion: "2025-06-18",
    clientName: CTO_REMOTE_CLIENT_NAME,
    clientInfo: { name: CTO_REMOTE_CLIENT_NAME, version },
    identity: { role: "cto", callerId: syntheticCallerId(CTO_REMOTE_CLIENT_NAME) },
  };
}

/** The name the machine brain connects with when it asks a lane brain to hand a chat back. */
export const CHAT_RUNTIME_RECLAIM_CLIENT_NAME = "ade-chat-reclaim";

/**
 * The `ade/initialize` params of that request: the same caller shape as the
 * CTO's (role `cto`, no chat session, a process caller id), so the lane brain
 * neither clamps it to `agent` nor lends it a chat identity from its own
 * environment.
 */
export function chatRuntimeReclaimInitializeParams(version: string): Record<string, unknown> {
  return {
    protocolVersion: "2025-06-18",
    clientName: CHAT_RUNTIME_RECLAIM_CLIENT_NAME,
    clientInfo: { name: CHAT_RUNTIME_RECLAIM_CLIENT_NAME, version },
    identity: { role: "cto", callerId: syntheticCallerId(CHAT_RUNTIME_RECLAIM_CLIENT_NAME) },
  };
}

/**
 * The name a brain connects with when an ordinary agent on that machine runs
 * an `ade` command against another machine (`ade chat list --machine …`).
 *
 * Unlike the CTO's caller, many agents share one connection, so the identity
 * of each call travels per request in `REMOTE_CALLER_PARAM`. The target turns
 * that claim into a foreign session id bound to the paired device it
 * authenticated (`foreignCallerSessionId`), so one machine's agent can never
 * pass as a local chat, nor as another machine's.
 */
export const AGENT_REMOTE_CLIENT_NAME = "ade-agent-remote";

export function isAgentRemoteClientName(name: string | null | undefined): boolean {
  return name === AGENT_REMOTE_CLIENT_NAME;
}

/** A model on another machine is driving this caller: the CTO's or an agent's. */
export function isRemoteBrainCallerClientName(name: string | null | undefined): boolean {
  return isCtoRemoteClientName(name) || isAgentRemoteClientName(name);
}

/** Per-request caller claim an `AGENT_REMOTE_CLIENT_NAME` connection attaches. */
export const REMOTE_CALLER_PARAM = "remoteCaller";

/**
 * The repository (`repo:<host>/<owner>/<name>`) a call from another machine
 * means, sent when the caller picked a checkout there under ANOTHER address of
 * that repository (a rename; `sameRepository`). The receiving brain runs the
 * call only when its own proof says the checkout's address is that repository
 * (`repositoryKeys`: its own GitHub lookup gives the project's id); otherwise
 * it refuses and nothing runs. A brain that checks it advertises
 * `expectedRepositoryCheck`; a caller sends a call to a checkout under another
 * address only to one that does.
 */
export const EXPECTED_REPOSITORY_PARAM = "expectedRepository";

export type RemoteCallerClaim = {
  /** The calling chat on the calling machine; null for a person's terminal. */
  chatSessionId: string | null;
  /**
   * The calling machine's account key and name, so a child started here can
   * wake its parent there. A claim: a forged key can only aim a wake at a
   * machine that then refuses it, because that machine did not start the child.
   */
  machineKey?: string | null;
  machineName?: string | null;
  /**
   * The calling chat's permission level, the ceiling for any child it starts
   * here. Absent means unknown, and a child falls to the cautious default.
   */
  permissionLevel?: string | null;
  /**
   * The calling chat's current turn. The target keeps the latest one per
   * calling chat, so an end-of-turn release that arrives after the chat's next
   * turn already called there lets go of nothing. Absent from older callers.
   */
  turnId?: string | null;
  /**
   * Sent only with a request that starts the caller's own child. The target
   * stores it with the child and returns it with every report, so the calling
   * machine accepts the report from that machine and no other.
   */
  wakeToken?: string | null;
};

/**
 * Role `agent` with no chat session: the chat is per request. The target
 * clamps it to `agent` regardless; asking for less is the honest claim.
 */
export function agentCallerInitializeParams(version: string): Record<string, unknown> {
  return {
    protocolVersion: "2025-06-18",
    clientName: AGENT_REMOTE_CLIENT_NAME,
    clientInfo: { name: AGENT_REMOTE_CLIENT_NAME, version },
    identity: { role: "agent", callerId: syntheticCallerId(AGENT_REMOTE_CLIENT_NAME) },
  };
}

const FOREIGN_CALLER_PREFIX = "remote:";
const FOREIGN_SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * The session id a target records for a caller on another machine:
 * `remote:<paired device id>:<calling chat id | "terminal">`. It cannot collide
 * with a local chat id (those are UUIDs) and names the machine it came from.
 */
export function foreignCallerSessionId(peerDeviceId: string, chatSessionId: string | null): string | null {
  const device = peerDeviceId.trim();
  const chat = chatSessionId?.trim() || "terminal";
  if (!FOREIGN_SEGMENT.test(device) || !FOREIGN_SEGMENT.test(chat)) return null;
  return `${FOREIGN_CALLER_PREFIX}${device}:${chat}`;
}

export function parseForeignCallerSessionId(
  value: string | null | undefined,
): { peerDeviceId: string; chatSessionId: string | null } | null {
  const raw = value?.trim() ?? "";
  if (!raw.startsWith(FOREIGN_CALLER_PREFIX)) return null;
  const [device, chat, ...rest] = raw.slice(FOREIGN_CALLER_PREFIX.length).split(":");
  if (rest.length || !device || !chat || !FOREIGN_SEGMENT.test(device) || !FOREIGN_SEGMENT.test(chat)) return null;
  return { peerDeviceId: device, chatSessionId: chat === "terminal" ? null : chat };
}

/**
 * The id of a child chat's parent as the parent's own Work row has it. A child
 * started from another computer stores `remote:<device id>:<chat id>`; its
 * parent's row is `<chat id>` on that computer. Null for a terminal caller.
 */
export function parentChatRowId(parentId: string | null | undefined): string | null {
  const raw = parentId?.trim() || null;
  if (!raw) return null;
  const foreign = parseForeignCallerSessionId(raw);
  return foreign ? foreign.chatSessionId : raw;
}

/**
 * How a person is told that an agent on another machine holds something here
 * (a simulator, a screen): "an agent on Mac mini". One wording for the desktop
 * pane, the phone's owner ribbon, and anything after them.
 */
export function remoteAgentHolderLabel(
  machineName: string | null | undefined,
  options: { sentenceStart?: boolean } = {},
): string {
  return `${options.sentenceStart ? "An" : "an"} agent on ${machineName?.trim() || "another machine"}`;
}
