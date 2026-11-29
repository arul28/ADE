import type { SyncCommandResultPayload } from "../../../../desktop/src/shared/types";

/**
 * One command's budget (ADE-123): its own (`budgetMs` on its registration) or
 * the sync host's message timeout. Set by the envelope's timer
 * (`handleCommandEnvelope`), which calls `onExpired` when a read runs past it.
 */
export type CommandBudget = {
  read: boolean;
  budgetMs: number;
  /** Set by `bindCommandAnswer`: answers a read that ran out of budget. */
  onExpired: (() => void) | null;
};

/**
 * The one way a command is answered: exactly once. A read past its budget is
 * answered with `command_timeout`, and its late result (a handler that ignored
 * the abort) is not sent after it. `beforeTimeout` runs first, only when the
 * timeout is the answer (the host drops the command's cached record, so a
 * resend runs the read again instead of replaying the timeout).
 */
export function bindCommandAnswer(
  budget: CommandBudget | null,
  args: {
    commandId: string;
    action: string;
    send: (result: SyncCommandResultPayload) => void;
    beforeTimeout?: () => void;
  },
): (result: SyncCommandResultPayload) => void {
  let answered = false;
  const answer = (result: SyncCommandResultPayload): void => {
    if (answered) return;
    answered = true;
    args.send(result);
  };
  if (budget?.read) {
    budget.onExpired = () => {
      if (answered) return;
      args.beforeTimeout?.();
      answer({
        commandId: args.commandId,
        ok: false,
        error: {
          code: "command_timeout",
          message: `${args.action} took longer than ${Math.round(budget.budgetMs / 1000)} s on this computer. Try again.`,
        },
      });
    };
  }
  return answer;
}
