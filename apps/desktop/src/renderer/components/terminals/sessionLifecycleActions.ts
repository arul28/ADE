import type {
  AutomationRuleDraft,
  AutomationRuleSummary,
  OpenProjectBinding,
  SessionSettleOverride,
  TerminalSessionSummary,
} from "../../../shared/types";
import { isTurnInFlightError } from "../../../shared/codedError";
import { READABLE_TOAST_DURATION_MS, showToast } from "../app/toast/toastStore";
import { ADE_FREE_MODELS_REPORTING_CHANGE_MESSAGE } from "../../../shared/adeFreeModels";
import { confirmDialog, promptDialog } from "../ui/dialog";
import {
  canonicalInputFromSummary,
  sessionNeedsYou,
} from "../../lib/terminalAttention";
import { CURSOR_CLOUD_RENAME_BLOCKED_MESSAGE, cursorOwnsSessionName, isChatToolType } from "../../lib/sessions";
import {
  snoozeConfirmationLabel,
  snoozeDeadlineIso,
  type SnoozeDurationKey,
} from "../../lib/sessionSnooze";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { machineErrorText } from "../../lib/machineErrorText";
import {
  PartialSavedChatsSettleError,
  savedChatsSettleMachineKey,
  sendWithCloudWakeMark,
  settleSavedCloudChats,
} from "../../state/cloudSavedChatsSync";
import { requireChatPin, withChatPin } from "../chat/chatMachinePin";
import {
  SupersededLifecycleWriteError,
  withOptimisticLifecycle,
  type LifecycleWriteAction,
} from "../../state/sessionLifecycleOptimism";
import {
  CLEAR_WOKE_LIFECYCLE_PATCH,
  settleLifecyclePatch,
  settleOverrideLifecyclePatch,
  snoozeLifecyclePatch,
  unsettleLifecyclePatch,
  wakeLifecyclePatch,
  type SessionLifecyclePatch,
} from "../../lib/sessionLifecycleOverlay";
import { BRAND } from "../../../shared/brand";

/**
 * One place for every write the Work tab's menus make against a session: the
 * lifecycle writes (snooze/wake/settle/keep-active), the rename and spawn-kind
 * writes, and the auto-handoff rules the chat menu arms through the automations
 * surface. The sidebar row menu, the row context menu and the composer
 * lifecycle pill all route through here, so none of
 * them can disagree about what an action does — or about the copy it confirms
 * with, which is why the toasts live here rather than at each call site.
 */

const UNDO_TOAST_MS = 5_000;

/**
 * Every lifecycle write below goes through here: the row shows the change at
 * once, the write still goes to the session's own machine by its pin, and a
 * failed write puts the row back before the caller reports it. Snooze, wake,
 * keep-active and the woke clear answer `false` when the machine changed
 * nothing (the row was already woken, say), which puts the row back too.
 */
function lifecycleWrite<T extends boolean | void>(
  action: LifecycleWriteAction,
  sessionId: string,
  patch: SessionLifecyclePatch,
  pin: OpenProjectBinding | null | undefined,
  write: (target: OpenProjectBinding) => Promise<T>,
): Promise<T> {
  return withOptimisticLifecycle([sessionId], patch, () => withChatPin(pin, write), {
    action,
    applied: (result) => (result === false ? [] : [sessionId]),
  });
}

const settleWrite = (
  sessionId: string,
  options: { dismissPendingInput?: boolean } | undefined,
  pin?: OpenProjectBinding | null,
) =>
  lifecycleWrite("settle", sessionId, settleLifecyclePatch(options ?? {}), pin, async (target) => {
    const savedMachineKey = savedChatsSettleMachineKey(target);
    if (savedMachineKey) {
      try {
        // `false` puts the row back: the server named no change, so it is not settled.
        const changed = await settleSavedCloudChats(savedMachineKey, [sessionId], true, target);
        return changed.includes(sessionId) ? undefined : false;
      } catch (error) {
        // A group's later batch can fail after this row reached the account:
        // keep the row settled, and report the rows that did not.
        if (error instanceof PartialSavedChatsSettleError && error.changed.includes(sessionId)) return undefined;
        throw error;
      }
    }
    await window.ade.sessions.settle(sessionId, options, target);
  });

const snoozeWrite = (sessionId: string, untilIso: string, pin?: OpenProjectBinding | null) =>
  lifecycleWrite("snooze", sessionId, snoozeLifecyclePatch(untilIso), pin, (target) =>
    window.ade.sessions.snoozeSession(sessionId, untilIso, target));

const wakeWrite = (sessionId: string, pin?: OpenProjectBinding | null) =>
  lifecycleWrite("wake", sessionId, wakeLifecyclePatch("manual"), pin, (target) =>
    window.ade.sessions.wakeSession(sessionId, "manual", target));

const unsettleWrite = (
  session: Pick<TerminalSessionSummary, "id" | "settleOverride">,
  pin?: OpenProjectBinding | null,
) =>
  lifecycleWrite("unsettle", session.id, unsettleLifecyclePatch(session.settleOverride), pin, async (target) => {
    const savedMachineKey = savedChatsSettleMachineKey(target);
    if (savedMachineKey) {
      try {
        const changed = await settleSavedCloudChats(savedMachineKey, [session.id], false, target);
        return changed.includes(session.id) ? undefined : false;
      } catch (error) {
        if (error instanceof PartialSavedChatsSettleError && error.changed.includes(session.id)) return undefined;
        throw error;
      }
    }
    await window.ade.sessions.unsettle(session.id, target);
  });

/** What pinning does, said where the user pins and where a pin shows. */
export const SESSION_PIN_TOOLTIP = "Keep this chat at the top of its lane and of the Work list, on every machine";
export const SESSION_UNPIN_TOOLTIP = "Let this chat move with the rest of the list again";
export const SESSION_PINNED_TOOLTIP = "Pinned: stays at the top of its lane and of the Work list, on every machine";

/** Rename either a chat or a terminal through its owning runtime binding. */
export async function renameSession(
  session: Pick<TerminalSessionSummary, "id" | "toolType" | "cursorCloudAgentId">,
  title: string,
  pin?: OpenProjectBinding | null,
): Promise<void> {
  if (cursorOwnsSessionName(session)) {
    throw new Error(CURSOR_CLOUD_RENAME_BLOCKED_MESSAGE);
  }
  const input = { sessionId: session.id, title, manuallyNamed: true };
  if (isChatToolType(session.toolType)) {
    await withChatPin(pin, (target) => window.ade.agentChat.updateSession(input, target));
    return;
  }
  await withChatPin(pin, (target) => window.ade.sessions.updateMeta(input, target));
}

/**
 * A failed write, said as the machine's own sentence ("Can't reach …. It may
 * be asleep …"), never Electron's "Error invoking remote method …" wrapper.
 * `retry` adds Try again: a chat's computer that was waking is often back a
 * few seconds later.
 */
function reportFailure(action: string, sessionId: string, error: unknown, retry?: () => void): void {
  // The user acted on the row again before this write finished; the row shows
  // that later action, and a "failed" toast (with a Try again that would undo
  // it) would be wrong.
  if (error instanceof SupersededLifecycleWriteError) {
    console.info(`[sessionLifecycle] ${action} replaced by a later action`, { sessionId });
    return;
  }
  console.error(`[sessionLifecycle] ${action} failed`, { sessionId, error });
  showToast({
    // A retry that fails again replaces this toast instead of stacking a second.
    id: `session-lifecycle-failed:${action}:${sessionId}`,
    title: `${action} failed`,
    message: machineErrorText(error),
    tone: "error",
    ...(retry ? { actions: [{ label: "Try again", onClick: retry }] } : {}),
  });
}

/**
 * Snooze one session and offer a 5s undo. The deadline is computed here (client
 * side) and handed over as a concrete ISO instant — expiry is derived from it
 * everywhere, so no scheduler is involved.
 */
export async function snoozeSessionForDuration(
  session: Pick<TerminalSessionSummary, "id">,
  key: SnoozeDurationKey,
  nowMs: number = Date.now(),
  pin?: OpenProjectBinding | null,
): Promise<void> {
  const untilIso = snoozeDeadlineIso(key, nowMs);
  try {
    await snoozeWrite(session.id, untilIso, pin);
  } catch (error) {
    reportFailure("Snooze", session.id, error);
    return;
  }
  showToast({
    id: `session-snooze:${session.id}`,
    title: `Snoozed ${snoozeConfirmationLabel(key)}`,
    durationMs: UNDO_TOAST_MS,
    actions: [{
      label: "Undo",
      onClick: () => {
        void wakeWrite(session.id, pin)
          .catch((error: unknown) => reportFailure("Undo snooze", session.id, error));
      },
    }],
  });
}

export type BulkLifecycleTarget = {
  session: Pick<TerminalSessionSummary, "id"> & Partial<Pick<TerminalSessionSummary, "settleOverride">>;
  pin?: OpenProjectBinding | null;
};

let bulkToastSeq = 0;

/**
 * Run one lifecycle write over a multi-selection, each row on its own machine,
 * and report failures once. Per-row toasts would stack N copies of the same
 * message; one row failing must not stop the rest. Returns the rows that took.
 */
async function runBulkLifecycle(
  action: string,
  targets: ReadonlyArray<BulkLifecycleTarget>,
  write: (target: BulkLifecycleTarget) => Promise<unknown>,
): Promise<BulkLifecycleTarget[]> {
  const results = await Promise.allSettled(targets.map(write));
  // A row the user acted on again mid-write is not a failure (see `reportFailure`).
  const failed = (result: PromiseSettledResult<unknown>): result is PromiseRejectedResult =>
    result.status === "rejected" && !(result.reason instanceof SupersededLifecycleWriteError);
  const failedIndex = results.findIndex(failed);
  if (failedIndex >= 0) {
    const failure = results[failedIndex] as PromiseRejectedResult;
    const failedCount = results.filter(failed).length;
    reportFailure(
      targets.length > 1 ? `${action} (${failedCount} of ${targets.length})` : action,
      targets[failedIndex]!.session.id,
      failure.reason,
    );
  }
  return targets.filter((_, index) => results[index]?.status === "fulfilled");
}

function sessionCount(count: number): string {
  return `${count} session${count === 1 ? "" : "s"}`;
}

/**
 * Snooze a multi-selection to one shared deadline, with one toast and one Undo
 * for the whole batch.
 */
export async function snoozeSessionsForDuration(
  targets: ReadonlyArray<BulkLifecycleTarget>,
  key: SnoozeDurationKey,
  nowMs: number = Date.now(),
): Promise<void> {
  if (!targets.length) return;
  const untilIso = snoozeDeadlineIso(key, nowMs);
  const snoozed = await runBulkLifecycle("Snooze", targets, ({ session, pin }) => snoozeWrite(session.id, untilIso, pin));
  if (!snoozed.length) return;
  showToast({
    // Unique per batch: two batches snoozed to the same deadline each keep
    // their own Undo.
    id: `session-snooze-bulk:${++bulkToastSeq}`,
    title: `Snoozed ${sessionCount(snoozed.length)} ${snoozeConfirmationLabel(key)}`,
    durationMs: UNDO_TOAST_MS,
    actions: [{ label: "Undo", onClick: () => { void wakeSessions(snoozed); } }],
  });
}

/** Wake every snoozed row in a selection. */
export async function wakeSessions(targets: ReadonlyArray<BulkLifecycleTarget>): Promise<void> {
  await runBulkLifecycle("Wake", targets, ({ session, pin }) => wakeWrite(session.id, pin));
}

/**
 * Settle a selection of at-rest rows, with one Undo. Like the sidebar header's
 * bulk settle, it never dismisses pending input: callers leave needs-you rows
 * out, and none of these writes carries `dismissPendingInput`.
 */
export async function settleSessions(targets: ReadonlyArray<BulkLifecycleTarget>): Promise<void> {
  const settled = await runBulkLifecycle("Settle", targets, ({ session, pin }) => settleWrite(session.id, undefined, pin));
  if (!settled.length) return;
  showToast({
    id: `session-settle-bulk:${++bulkToastSeq}`,
    title: `Settled ${sessionCount(settled.length)}`,
    durationMs: UNDO_TOAST_MS,
    actions: [{ label: "Undo", onClick: () => { void unsettleSessions(settled); } }],
  });
}

/**
 * Pin or unpin a selection. Written to each row's synced `pinned` column on the
 * machine that owns it, so the pin follows the user to every machine and the
 * phone. No undo toast: pinning again is the undo. Returns the rows written.
 */
export async function setSessionsPinned(
  targets: ReadonlyArray<BulkLifecycleTarget>,
  pinned: boolean,
): Promise<BulkLifecycleTarget[]> {
  return runBulkLifecycle(pinned ? "Pin" : "Unpin", targets, ({ session, pin }) => withChatPin(pin, (target) => window.ade.sessions.updateMeta({ sessionId: session.id, pinned }, target)));
}

/** Lift the settle on every settled row in a selection. */
export async function unsettleSessions(targets: ReadonlyArray<BulkLifecycleTarget>): Promise<void> {
  await runBulkLifecycle("Unsettle", targets, ({ session, pin }) => unsettleWrite(session, pin));
}

/** Wake a snoozed row right now (the user asked, so the reason is "manual"). */
export async function wakeSessionNow(
  session: Pick<TerminalSessionSummary, "id">,
  pin?: OpenProjectBinding | null,
): Promise<void> {
  try {
    await wakeWrite(session.id, pin);
  } catch (error) {
    reportFailure("Wake", session.id, error);
  }
}

/**
 * Pin a session's lifecycle. `"active"` is the keep-active pin that suppresses
 * a declared settle until real activity clears the override.
 */
export async function setSessionSettleOverride(
  session: Pick<TerminalSessionSummary, "id">,
  override: SessionSettleOverride,
  pin?: OpenProjectBinding | null,
): Promise<void> {
  try {
    await lifecycleWrite("settle_override", session.id, settleOverrideLifecyclePatch(override), pin, (target) =>
      window.ade.sessions.setSettleOverride(session.id, override, target));
  } catch (error) {
    reportFailure(override === "active" ? "Keep active" : "Settle", session.id, error);
  }
}

/**
 * Settle one session through the binding-aware endpoint. Needs-you rows require
 * an explicit dismissal flag so resolving their attention and filing them away
 * remains one atomic lifecycle action.
 */
export async function settleSession(
  session: TerminalSessionSummary,
  pin?: OpenProjectBinding | null,
): Promise<void> {
  const options = sessionNeedsYou(canonicalInputFromSummary(session))
    ? { dismissPendingInput: true }
    : undefined;
  try {
    await settleWrite(session.id, options, pin);
  } catch (error) {
    reportFailure("Settle", session.id, error, () => { void settleSession(session, pin); });
  }
}

/**
 * Lift a declared settle. Both the Work row menu and the chat header chip route
 * through here, so the branch can never drift apart — and a failed write is
 * reported instead of swallowed.
 */
export async function unsettleSession(
  session: Pick<TerminalSessionSummary, "id" | "settledAt"> & Partial<Pick<TerminalSessionSummary, "settleOverride">>,
  pin?: OpenProjectBinding | null,
): Promise<void> {
  try {
    await unsettleWrite(session, pin);
  } catch (error) {
    reportFailure("Unsettle", session.id, error, () => { void unsettleSession(session, pin); });
  }
}

/** Drop a row's "woke" marker once the user has actually looked at it. */
export function clearSessionWokeMarker(
  sessionId: string,
  pin?: OpenProjectBinding | null,
): void {
  const clear = window.ade.sessions?.clearWokeMarker;
  if (!clear) return;
  if (!pin) return;
  void lifecycleWrite("clear_woke", sessionId, CLEAR_WOKE_LIFECYCLE_PATCH, pin, (target) => clear(sessionId, target))
    .catch((error: unknown) => {
      console.error("[sessionLifecycle] clearWokeMarker failed", { sessionId, error });
    });
}

/**
 * Auto-handoff rules ride the EXISTING automations surface: there is no chat
 * -menu IPC channel. `saveDraft` upserts by rule id, `list` reads them back and
 * `deleteRule` removes them, so the Work menu can add, edit and remove one
 * without the Automations tab ever being open.
 */
export function automationRulesReadable(): boolean {
  return typeof window.ade?.automations?.list === "function";
}

/**
 * Reads the automations rules. `null` means the read itself failed (or the
 * surface is absent) and is deliberately distinct from `[]` ("authoritatively
 * no rules"): the auto-handoff editor deletes conditions the user turned off by
 * their deterministic ids, so a failed read treated as "no rules" would delete
 * rules it never saw. `pin` targets the chat's own machine when it is not this
 * tab's bound project.
 */
export async function listAutomationRules(
  pin?: OpenProjectBinding | null,
): Promise<AutomationRuleSummary[] | null> {
  const list = window.ade?.automations?.list;
  if (!list) return null;
  try {
    return await withChatPin(pin, (chatPin) => list(chatPin));
  } catch (error) {
    console.error("[sessionLifecycle] automations.list failed", error);
    return null;
  }
}

/**
 * Writes one rule per selected condition and deletes the ones the user turned
 * off. Writes run FIRST: `saveDraft` upserts by id, so the worst a partial
 * write can leave behind is the old rule next to the new one, whereas deleting
 * first and then throwing on the second draft leaves the user with the rules
 * they had removed and only half of what they asked for. Resolves `false` when
 * anything failed — including a delete — so the caller keeps the modal open on
 * the user's input.
 */
export async function saveAutoHandoffRules(args: {
  drafts: readonly AutomationRuleDraft[];
  staleRuleIds: readonly string[];
  sessionId: string;
  pin?: OpenProjectBinding | null;
}): Promise<boolean> {
  const automations = window.ade?.automations;
  if (!isAdeAvailable(automations?.saveDraft)) {
    reportFailure("Auto handoff", args.sessionId, new Error("Automations are unavailable in this window."));
    return false;
  }
  try {
    for (const draft of args.drafts) {
      await withChatPin(args.pin, (chatPin) => automations.saveDraft({ draft }, chatPin));
    }
    // A delete that failed for anything other than "already gone" leaves the
    // rule the user just turned off still ARMED, so its result decides the
    // outcome instead of being discarded under a "saved" toast.
    const { failure } = await deleteAutomationRules(args.staleRuleIds, args.pin);
    if (failure) {
      reportFailure(
        "Auto handoff",
        args.sessionId,
        new Error("The conditions you turned off could not be removed, so they are still armed."),
      );
      return false;
    }
    showToast({
      id: `auto-handoff:${args.sessionId}`,
      title: args.drafts.length ? "Auto handoff saved" : "Auto handoff removed",
      message: args.drafts.length
        ? `${args.drafts.length} condition${args.drafts.length === 1 ? "" : "s"} armed.`
        : undefined,
    });
    return true;
  } catch (error) {
    reportFailure("Auto handoff", args.sessionId, error);
    return false;
  }
}

/**
 * Deletes rules by id and says nothing about it — no toast, no error report.
 * Missing ids are not an error: "Remove auto handoff" must succeed even when
 * one of the conditions was already retired by a one-shot run.
 *
 * Returns the first real failure so the caller decides how to phrase it.
 * `attempted` is false when there was nothing to delete (or no automations
 * surface at all), which is what keeps the toasting wrapper from announcing a
 * removal that never happened.
 */
export async function deleteAutomationRules(
  ruleIds: readonly string[],
  pin?: OpenProjectBinding | null,
): Promise<{ attempted: boolean; failure: unknown }> {
  const deleteRule = window.ade?.automations?.deleteRule;
  if (!isAdeAvailable(deleteRule) || ruleIds.length === 0) return { attempted: false, failure: null };
  let failure: unknown = null;
  for (const id of ruleIds) {
    try {
      await withChatPin(pin, (chatPin) => deleteRule({ id }, chatPin));
    } catch (error) {
      // `deleteRule` throws for an id that is not in the local config. A rule
      // this menu armed can retire itself (one-shot, or `maxRuns` reached), so
      // "already gone" is the success case, not a failure to report.
      const message = error instanceof Error ? error.message : String(error);
      if (/not found/i.test(message)) continue;
      failure = failure ?? error;
    }
  }
  return { attempted: true, failure };
}

/**
 * `deleteAutomationRules` plus the user-facing half: a confirmation toast, or
 * the error report. This is the "Remove auto handoff" menu item.
 *
 * Split from the core rather than gated by a `silent` flag, because the flag
 * suppressed the toast AND the error report together — so `saveAutoHandoffRules`,
 * which folds a failed sweep into its own message, had to ask for silence to get
 * the one behaviour it wanted, and one call site's needs were spelled as a
 * negation of the other's.
 */
export async function removeAutomationRules(
  ruleIds: readonly string[],
  pin?: OpenProjectBinding | null,
): Promise<boolean> {
  const { attempted, failure } = await deleteAutomationRules(ruleIds, pin);
  if (failure) {
    reportFailure("Remove auto handoff", ruleIds[0] ?? "", failure);
    return false;
  }
  if (attempted) {
    showToast({ id: `auto-handoff-remove:${ruleIds[0]}`, title: "Auto handoff removed" });
  }
  return true;
}

/**
 * Whether a chat started by another chat reports back to it: `subagent`
 * reports, `peer` (the stored name) does not. `parentName` is how the toast
 * names the parent chat.
 */
export async function setChatSpawnKind(
  session: Pick<TerminalSessionSummary, "id">,
  spawnKind: "subagent" | "peer",
  pin?: OpenProjectBinding | null,
  parentName = "the chat that started it",
): Promise<void> {
  const reports = spawnKind === "subagent";
  try {
    await withChatPin(pin, (target) => window.ade.agentChat.updateSession({ sessionId: session.id, spawnKind }, target));
    showToast({
      title: reports ? `Reports back to ${parentName}` : `Stopped reports to ${parentName}`,
      tone: "success",
    });
  } catch (error) {
    // The free-model rule is an answer, not a failure: the person takes the
    // chat over or starts a new one. It is said as it is, with no "failed" and
    // no Report. The text is the match: an error's kind does not cross IPC.
    if (machineErrorText(error).includes(ADE_FREE_MODELS_REPORTING_CHANGE_MESSAGE)) {
      showToast({
        id: `session-spawn-kind-refused:${session.id}`,
        tone: "info",
        title: "This chat can't report back",
        message: ADE_FREE_MODELS_REPORTING_CHANGE_MESSAGE,
        durationMs: READABLE_TOAST_DURATION_MS,
      });
      return;
    }
    reportFailure(reports ? "Report back" : "Stop reports", session.id, error);
  }
}

/**
 * "Restart agent session": stop the chat's provider process and keep the
 * conversation, so the next message starts a fresh process that picks up new
 * skills, plugins, and MCP servers. A running turn is not stopped silently —
 * the user confirms first.
 */
export async function restartAgentSession(
  session: Pick<TerminalSessionSummary, "id">,
  pin?: OpenProjectBinding | null,
): Promise<void> {
  const call = (stopFirst: boolean) => {
    const args = { sessionId: session.id, ...(stopFirst ? { stopFirst: true } : {}) };
    return withChatPin(pin, (target) => window.ade.agentChat.restartSession(args, target));
  };
  try {
    let result;
    try {
      result = await call(false);
    } catch (error) {
      if (!isTurnInFlightError(error)) throw error;
      const confirmed = await confirmDialog({
        title: "Stop the turn and restart?",
        message: "The agent is mid-turn. Restarting stops this turn and any background jobs it started. The conversation is kept.",
        confirmLabel: "Stop and restart",
        tone: "warning",
      });
      if (!confirmed) return;
      result = await call(true);
    }
    const stopped = result.backgroundJobsStopped > 0
      ? ` ${result.backgroundJobsStopped === 1 ? "1 background job" : `${result.backgroundJobsStopped} background jobs`} stopped.`
      : "";
    showToast({
      id: `restart-agent-session:${session.id}`,
      title: "Agent session restarted",
      message: `Your next message starts a fresh process with the current skills, plugins, and MCP servers.${stopped}`,
    });
  } catch (error) {
    reportFailure("Restart agent session", session.id, error);
  }
}

/**
 * Set a chat's goal through the shared `chat.setGoal` action, on the chat's
 * own machine: the brain picks the provider's engine (Codex's goal API,
 * Claude's and the ACP agents' `/goal`, OpenCode's goal plugin, Muse's MSP).
 * The agent keeps working across turns until the goal is met.
 */
export async function setChatGoal(
  session: Pick<TerminalSessionSummary, "id" | "toolType">,
  pin?: OpenProjectBinding | null,
): Promise<void> {
  const objective = (await promptDialog({
    title: "Set a goal",
    message: "The agent keeps working across turns until this is true. Edit or clear it from the Goal section of the chat actions drawer.",
    placeholder: "e.g. All tests pass and the PR is merged",
    confirmLabel: "Set goal",
  }))?.replace(/\s*[\r\n]+\s*/g, " ").trim();
  if (!objective) return;
  try {
    await sendWithCloudWakeMark(session.id, pin, () => withChatPin(pin, (target) => window.ade.agentChat.goal.set({ sessionId: session.id, objective }, target)));
    showToast({ id: `chat-goal:${session.id}`, title: "Goal set", message: objective });
  } catch (error) {
    reportFailure("Set goal", session.id, error);
  }
}

/**
 * Archive an agent CLI (Claude Code, Codex, …) on the machine that owns it,
 * like a chat: one at its prompt stops and resumes later; one mid-turn
 * finishes first. Settings › Deleted & Archived › Archive brings it back.
 */
export async function archiveAgentCliSession(
  session: Pick<TerminalSessionSummary, "id">,
  pin?: OpenProjectBinding | null,
): Promise<boolean> {
  try {
    await window.ade.agentChat.archive({ sessionId: session.id }, requireChatPin(pin));
    showToast({
      id: `archive-cli:${session.id}`,
      title: "CLI session archived",
      message: "Restore it from Settings › Deleted & Archived › Archive.",
    });
    return true;
  } catch (error) {
    reportFailure("Archive", session.id, error);
    return false;
  }
}

/**
 * Hand off or fork an agent CLI into a new chat on the CLI's own machine, on
 * the model the CLI ran. A fork copies the CLI's own conversation when ADE
 * knows it; a handoff sends a brief (from the terminal's output when ADE
 * cannot read the conversation). Opens the new chat.
 */
export async function handoffAgentCliSession(
  session: Pick<TerminalSessionSummary, "id" | "laneId">,
  mode: "brief" | "fork",
  pin?: OpenProjectBinding | null,
): Promise<void> {
  const action = mode === "fork" ? "Fork into a chat" : "Hand off to a chat";
  const toastId = `cli-handoff:${session.id}`;
  showToast({ id: toastId, title: mode === "fork" ? "Forking into a chat…" : "Handing off to a chat…" });
  try {
    const args = { sourceSessionId: session.id, targetModelId: "", mode };
    const result = await window.ade.agentChat.handoff(args, requireChatPin(pin));
    window.dispatchEvent(new CustomEvent("ade:work:select-session", {
      detail: { sessionId: result.session.id, laneId: result.session.laneId, ...(pin ? { binding: pin } : {}) },
    }));
    showToast({
      id: toastId,
      tone: "success",
      title: mode === "fork" ? "Forked into a chat" : "Handed off to a chat",
      message: result.cliContextSource === "terminal_output"
        ? `${BRAND.NAME} couldn't read the CLI's conversation, so the chat starts from its last terminal output.`
        : "The chat carries the CLI's conversation. The CLI is left as it was.",
    });
  } catch (error) {
    reportFailure(action, session.id, error);
  }
}
