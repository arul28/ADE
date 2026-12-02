import {
  ACCOUNT_PROJECT_PATHS,
  accountProjectAddRequestForOrigin,
  coerceAccountProjectView,
  type AccountProjectView,
} from "../../../../desktop/src/shared/accountProject";
import { BRAND } from "../../../../desktop/src/shared/brand";
import {
  LaneShareGrantError,
  resolveLaneShareDirectoryBase,
  sendLaneShareDirectoryRequest,
  type LaneShareDirectoryAccess,
} from "../sync/laneShareGrantService";
import { isAccountProjectCopyFolder } from "./accountProjectSync";
import type { ProjectRecord } from "./projectRegistry";

/**
 * Puts one of this computer's projects on the signed-in account
 * (`daex projects add <path|id> --account`, and `daex projects clone`, which
 * adds what it clones as the desktop's Add project does).
 *
 * The account server decides: this asks `POST /account/projects` with the
 * account token and shows its answer. The add is idempotent there: a project
 * already on the account answers `created: false`, a removed one comes back
 * (`revived`). Then the publishing brain sends a heartbeat, so the copy sync
 * links this folder to the project (it sends copies with `add: "none"` after
 * the first fill, and the project is on the account now).
 */

export type AccountProjectAddAnswer =
  | {
    ok: true;
    project: AccountProjectView;
    created: boolean;
    revived: boolean;
    /** This computer's project id (the copy's `checkoutId`) and folder. */
    checkoutId: string;
    rootPath: string;
    /**
     * `linked`: the account lists this folder as a copy now. `pending`: the
     * next heartbeat links it. `not_a_copy`: the folder is one the copy sync
     * leaves out (a lane worktree, a tool's or temp folder), so the project
     * is on the account without this folder as its copy.
     */
    copy: "linked" | "pending" | "not_a_copy";
  }
  | { ok: false; code: string; message: string };

type PublishNow = () => Promise<void>;

let publishNow: PublishNow | null = null;

/** The publishing brain sets it (one heartbeat now); it clears it when it stops publishing. */
export function provideAccountProjectPublishNow(next: PublishNow | null): void {
  publishNow = next;
}

export async function addProjectToAccount(args: {
  record: ProjectRecord;
  access: LaneShareDirectoryAccess;
  /** The registry as it is after a publish, to read the copy's link. */
  reread: (projectId: string) => ProjectRecord | null;
  warn: (event: string, data?: Record<string, unknown>) => void;
}): Promise<AccountProjectAddAnswer> {
  const { record } = args;
  const request = accountProjectAddRequestForOrigin(record.gitOriginUrl);
  if (!request) {
    return {
      ok: false,
      code: "not_github",
      message: `${record.displayName} has no GitHub origin, and a ${BRAND.NAME} account lists GitHub repositories only.`,
    };
  }
  let answer: { status: number; body: unknown };
  try {
    answer = await sendLaneShareDirectoryRequest(args.access, resolveLaneShareDirectoryBase(args.access), {
      method: "POST",
      path: ACCOUNT_PROJECT_PATHS.root,
      body: { ...request },
    });
  } catch (error) {
    if (error instanceof LaneShareGrantError && error.code === "signed_out") {
      return {
        ok: false,
        code: "signed_out",
        message: `This computer is not signed in to a ${BRAND.NAME} account. Run \`${BRAND.CLI} login\`, then try again.`,
      };
    }
    if (error instanceof LaneShareGrantError && error.code === "no_directory") {
      return { ok: false, code: "no_directory", message: "No trusted account directory is configured on this computer." };
    }
    return { ok: false, code: "unavailable", message: `${BRAND.NAME} couldn't reach your account. Try again.` };
  }
  const body = answer.body && typeof answer.body === "object" ? answer.body as Record<string, unknown> : {};
  if (answer.status < 200 || answer.status >= 300) {
    const error = body.error && typeof body.error === "object" ? body.error as Record<string, unknown> : {};
    return {
      ok: false,
      code: typeof error.code === "string" ? error.code : `http_${answer.status}`,
      message: typeof error.message === "string" && error.message.trim() ? error.message : "Your account refused the add.",
    };
  }
  const raw = body.project && typeof body.project === "object" ? body.project as Record<string, unknown> : null;
  const project = raw ? coerceAccountProjectView({ ...raw, removedAt: null, mergedInto: null }) : null;
  if (!project) return { ok: false, code: "bad_answer", message: `Your account sent an answer ${BRAND.NAME} can't read.` };

  const linked = (): boolean => args.reread(record.projectId)?.accountProjectId === project.id;
  let copy: "linked" | "pending" | "not_a_copy" = !isAccountProjectCopyFolder(record)
    ? "not_a_copy"
    : linked() ? "linked" : "pending";
  if (copy === "pending" && publishNow) {
    try {
      await publishNow();
    } catch (error) {
      // The next regular heartbeat links it.
      args.warn("account.project_add_publish_failed", { error: error instanceof Error ? error.message : String(error) });
    }
    if (linked()) copy = "linked";
  }
  return {
    ok: true,
    project,
    created: body.created === true,
    revived: body.revived === true,
    checkoutId: record.projectId,
    rootPath: record.rootPath,
    copy,
  };
}
