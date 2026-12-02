import type { Logger } from "../logging/logger";
import { getErrorMessage } from "../shared/utils";
import type { KvDb } from "./ctoStallJudge";

/**
 * The CTO's own record of the chats it started on other machines.
 *
 * A chat the CTO starts here carries the CTO as its parent. A chat it starts
 * on another machine has no parent link (lineage is a same-machine link), so
 * nothing on this machine says the CTO started it. `spawnChat` writes one row
 * here when that chat is made, and `setNeed` reads it to prove the CTO
 * started a chat it cannot read here. A bare session id from the model is
 * never taken as proof.
 *
 * Stored in the project's kv on the CTO's machine. Bounded: the oldest rows go
 * first. A chat on DAEX Cloud has no machine id at launch (its computer is
 * made later), so its row names none and the CTO names the machine later.
 */

const REMOTE_CHILDREN_STATE_KEY = "cto:remote-children:v1";
const REMOTE_CHILDREN_CAP = 200;

export type CtoRemoteChild = {
  ctoSessionId: string;
  childSessionId: string;
  /** The account machine key the chat runs on; null for a DAEX Cloud launch, whose computer comes later. */
  machineId: string | null;
  machineName: string | null;
  title: string | null;
  startedAt: string;
};

/** What `spawnChat` notes about a chat it started on another machine; the host adds the CTO and the time. */
export type CtoRemoteChildNote = Omit<CtoRemoteChild, "startedAt" | "ctoSessionId">;

export type CtoRemoteChildren = {
  note: (child: CtoRemoteChildNote & { ctoSessionId: string }) => void;
  /** The row for a chat this CTO started on another machine, or null. */
  find: (ctoSessionId: string, childSessionId: string) => CtoRemoteChild | null;
};

function isRemoteChild(value: unknown): value is CtoRemoteChild {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<CtoRemoteChild>;
  return typeof row.ctoSessionId === "string"
    && typeof row.childSessionId === "string"
    && (row.machineId === null || typeof row.machineId === "string")
    && typeof row.startedAt === "string";
}

export function createCtoRemoteChildren(deps: {
  db: KvDb | null;
  logger?: Pick<Logger, "warn"> | null;
  now?: () => number;
}): CtoRemoteChildren {
  const now = deps.now ?? (() => Date.now());
  const read = (): CtoRemoteChild[] => {
    const raw = deps.db?.getJson(REMOTE_CHILDREN_STATE_KEY);
    return Array.isArray(raw) ? raw.filter(isRemoteChild) : [];
  };
  return {
    note: (child) => {
      const childSessionId = child.childSessionId.trim();
      if (!childSessionId || !child.ctoSessionId.trim()) return;
      const rows = read().filter((row) => row.childSessionId !== childSessionId);
      rows.push({
        ctoSessionId: child.ctoSessionId.trim(),
        childSessionId,
        machineId: child.machineId?.trim() || null,
        machineName: child.machineName?.trim() || null,
        title: child.title?.trim() || null,
        startedAt: new Date(now()).toISOString(),
      });
      try {
        deps.db?.setJson(REMOTE_CHILDREN_STATE_KEY, rows.slice(-REMOTE_CHILDREN_CAP));
      } catch (error) {
        deps.logger?.warn("cto.remote_children.save_failed", { error: getErrorMessage(error) });
      }
    },
    find: (ctoSessionId, childSessionId) =>
      read().find((row) => row.ctoSessionId === ctoSessionId && row.childSessionId === childSessionId.trim()) ?? null,
  };
}
