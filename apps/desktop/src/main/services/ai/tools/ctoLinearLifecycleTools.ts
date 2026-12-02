import { z } from "zod";
import type { IssueTracker, IssueTrackerLifecycleResult } from "../../cto/issueTracker";
import { getErrorMessage } from "../../shared/utils";
import { executableTool, type ExecutableTool } from "./executableTool";

/**
 * The CTO's Linear lifecycle tools: archive, restore, delete (to Linear's
 * trash), reopen, cancel, mark duplicate, and edit or delete a comment. Each
 * answer says what changed and which tool undoes it; none asks for a
 * confirmation. Registered in the linear pack by `ctoOperatorTools.ts`, which
 * builds each tool the first time it is read.
 */

const NOT_AVAILABLE = { success: false, error: "Linear issue tracker is not available." } as const;

/** Each tool's builder, by tool name. `tracker` is read when a tool runs. */
export function linearLifecycleToolBuilders(tracker: () => IssueTracker | null): Record<string, () => ExecutableTool> {
  /** One issue in, what happened and the tool that undoes it out. */
  const lifecycleTool = (
    description: string,
    run: (tracker: IssueTracker, issueId: string) => Promise<IssueTrackerLifecycleResult>,
    undoTool: string,
  ): ExecutableTool => executableTool({
    description,
    inputSchema: z.object({ issueId: z.string().trim().min(1) }),
    execute: async ({ issueId }) => {
      const issues = tracker();
      if (!issues) return NOT_AVAILABLE;
      try {
        const result = await run(issues, issueId);
        const issue = result.issue;
        return {
            success: true,
            changed: result.changed,
            // The brief only: `cancelIssue` answers the whole issue for the Linear tab.
            issue: issue ? { id: issue.id, identifier: issue.identifier, title: issue.title, url: issue.url, stateName: issue.stateName } : null,
            message: result.changed ? `${result.message} Undo: ${undoTool}.` : result.message,
          };
        } catch (error) {
          return { success: false, error: getErrorMessage(error) };
        }
      },
    });

    return {
    archiveLinearIssue: () => lifecycleTool(
      "Archive a Linear issue. restoreLinearIssue brings it back.",
      (tracker, issueId) => tracker.archiveIssue(issueId),
      "restoreLinearIssue",
    ),

    restoreLinearIssue: () => lifecycleTool(
      "Bring back an archived Linear issue, or one in Linear's trash.",
      (tracker, issueId) => tracker.restoreIssue(issueId),
      "archiveLinearIssue",
    ),

    deleteLinearIssue: () => lifecycleTool(
      "Move a Linear issue to Linear's trash (never a permanent delete). Linear keeps trashed issues for 30 days; restoreLinearIssue brings it back in that time.",
      (tracker, issueId) => tracker.deleteIssue(issueId),
      "restoreLinearIssue",
    ),

    reopenLinearIssue: () => lifecycleTool(
      "Reopen a completed or canceled Linear issue: moves it to its team's first open state.",
      (tracker, issueId) => tracker.reopenIssue(issueId),
      "updateLinearIssueState",
    ),

    cancelLinearIssue: () => lifecycleTool(
      "Cancel a Linear issue: moves it to its team's Canceled state. An issue already done or canceled stays as it is.",
      (tracker, issueId) => tracker.cancelIssue(issueId),
      "reopenLinearIssue",
    ),

    markLinearIssueDuplicate: () => executableTool({
      description: "Mark a Linear issue a duplicate of another: links them and moves it to its team's Duplicate (or Canceled) state.",
      inputSchema: z.object({
        issueId: z.string().trim().min(1),
        duplicateOfId: z.string().trim().min(1),
      }),
      execute: async ({ issueId, duplicateOfId }) => {
        const issues = tracker();
        if (!issues) return NOT_AVAILABLE;
        try {
          const result = await issues.markIssueDuplicate({ issueId, duplicateOfId });
          return { success: true, changed: result.changed, issue: result.issue, relationId: result.relationId, message: `${result.message} Undo: reopenLinearIssue.` };
        } catch (error) {
          return { success: false, error: getErrorMessage(error) };
        }
      },
    }),

    editLinearComment: () => executableTool({
      description: "Replace the text of a Linear comment. Comment ids come from the issue's comments.",
      inputSchema: z.object({
        commentId: z.string().trim().min(1),
        body: z.string().min(1),
      }),
      execute: async ({ commentId, body }) => {
        const issues = tracker();
        if (!issues) return NOT_AVAILABLE;
        try {
          await issues.updateComment(commentId, body);
          return { success: true, commentId, message: "Updated the comment. To undo, edit it again with its old text." };
        } catch (error) {
          return { success: false, error: getErrorMessage(error) };
        }
      },
    }),

    deleteLinearComment: () => executableTool({
      description: "Delete a Linear comment. Linear cannot bring it back; the result keeps its text (previousBody) so it can be posted again.",
      inputSchema: z.object({ commentId: z.string().trim().min(1) }),
      execute: async ({ commentId }) => {
        const issues = tracker();
        if (!issues) return NOT_AVAILABLE;
        try {
          const result = await issues.deleteComment(commentId);
          return {
            success: true,
            commentId: result.commentId,
            issueIdentifier: result.issueIdentifier,
            previousBody: result.previousBody,
            message: `${result.message} Undo: commentOnLinearIssue with previousBody.`,
          };
        } catch (error) {
          return { success: false, error: getErrorMessage(error) };
        }
      },
    }),
  };
}
