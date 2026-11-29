import { isUnavailableOnConnectedHostMessage, isUnsupportedAdeActionError, parseCodedErrorMessage } from "../../shared/codedError";
import type { OpenProjectBinding } from "../../shared/types";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";

/**
 * Whether a host's answer to `getBranchChanges` means "this host has no branch
 * diffs", as opposed to a real failure (an unresolvable base) worth showing.
 *
 * An older brain answers the runtime action with `action_not_callable` /
 * "Action 'x' is not callable"; the web client's command caller answers an
 * unadvertised remote command with `unsupported_action`.
 */
export function isBranchDiffUnsupported(error: unknown): boolean {
  if (isUnsupportedAdeActionError(error)) return true;
  const { code, message } = parseCodedErrorMessage(error);
  const errorCode = (error as { code?: unknown } | null)?.code;
  return code === "unsupported_action"
    || errorCode === "unsupported_action"
    || code === "unsupported_command"
    || isUnavailableOnConnectedHostMessage(message)
    || /Unsupported remote command/i.test(message);
}

const supportByLane = new Map<string, Promise<boolean>>();

/**
 * Whether the host behind a lane understands `mode: "branch"`, asked once per
 * lane and machine. An older host reads an unknown mode as "unstaged" without
 * complaint, so a surface offers Branch only after this answered true. A lane
 * whose base cannot be resolved still supports the mode: its diff shows that
 * error, which is the useful thing to see.
 */
export function hostSupportsBranchDiff(laneId: string, pin: OpenProjectBinding | null): Promise<boolean> {
  // No machine with the lane online: nothing to ask, so Branch is not offered.
  if (!pin) return Promise.resolve(false);
  const key = `${pin?.key ?? ""}\u0000${laneId}`;
  let pending = supportByLane.get(key);
  if (!pending) {
    const getBranchChanges = window.ade?.diff?.getBranchChanges;
    // Only a definite answer is kept: a diff that came back, or a refusal of
    // the action. A null (a client stub while reconnecting) or a failure
    // (a lane with no base, a dropped connection) is asked again next time.
    pending = getBranchChanges
      ? getBranchChanges({ laneId }, pin).then(
        (result) => {
          if (result == null) supportByLane.delete(key);
          return result != null;
        },
        (error: unknown) => {
          const unsupported = isBranchDiffUnsupported(error);
          if (!unsupported) supportByLane.delete(key);
          return !unsupported;
        },
      )
      : Promise.resolve(false);
    supportByLane.set(key, pending);
  }
  return pending;
}

/** A sign-out or another account: every answer about support goes (this computer's too, one extra ask) and is asked again. */
registerAccountOwnedCache("branchDiffSupport", () => supportByLane.clear());
