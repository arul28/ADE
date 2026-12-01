import type { AgentChatDroidPermissionMode, AgentChatSession } from "../../../shared/types";

/**
 * How a chat's own provider mode and the generic permission word settle when
 * they disagree. Pure: each takes the fields it reads (and, for Droid, the level
 * `agentChatService` resolves) and returns what the session should hold.
 */

type PermissionFlags = Pick<AgentChatSession, "interactionMode" | "permissionMode">;

/**
 * Whether a Droid chat runs in plan (spec) mode, given its resolved Droid level.
 * Droid's plan is its own read-only level, so a chosen Droid mode decides it:
 * read-only plans, and AGI never does (it outranks spec when Droid starts). A
 * plan flag or a generic `plan` beside an auto level is a conflict, and the
 * narrower plan wins. With no Droid mode chosen, the flag and the generic word
 * decide alone.
 */
export function droidSessionInPlanMode(
  session: PermissionFlags,
  resolvedDroidMode: AgentChatDroidPermissionMode | null,
): boolean {
  if (resolvedDroidMode === "read-only") return true;
  if (resolvedDroidMode === "agi") return false;
  return session.interactionMode === "plan" || session.permissionMode === "plan";
}

/**
 * A Droid chat's plan flag in step with its mode: the fields to set on it. Plan
 * beside an auto level narrows the stored level to read-only; a level the
 * session does not store is left absent.
 */
export function settleDroidPlanMode(
  session: PermissionFlags & Pick<AgentChatSession, "droidPermissionMode">,
  resolvedDroidMode: AgentChatDroidPermissionMode | null,
): { interactionMode: "plan" | "default"; droidPermissionMode?: "read-only" } {
  const plan = droidSessionInPlanMode(session, resolvedDroidMode);
  return {
    interactionMode: plan ? "plan" : "default",
    ...(plan && session.droidPermissionMode && session.droidPermissionMode !== "read-only"
      ? { droidPermissionMode: "read-only" as const }
      : {}),
  };
}

/**
 * Whether a Muse chat is in plan mode. Plan rides `interactionMode`. A generic
 * `plan` means plan mode too, except beside an explicit `default` and Muse's
 * own read-only mode: that is how the desktop and older phones say Read-only,
 * and Muse runs it with the same approval mode as plan. Beside a looser Muse
 * mode it is a conflict, and the narrower plan wins.
 */
export function museSessionInPlanMode(
  session: PermissionFlags & Pick<AgentChatSession, "musePermissionMode">,
): boolean {
  if (session.interactionMode === "plan") return true;
  if (session.permissionMode !== "plan") return false;
  return session.interactionMode !== "default" || session.musePermissionMode !== "denyUnmatched";
}

/**
 * The provider modes that win over the generic word at create, and which of
 * their values read as `plan` (`legacyPermissionModeFromDevinPermissionMode`:
 * Devin's Plan and Ask both say `plan`).
 */
const PLAN_MODES_BESIDE_WORD = {
  copilotPermissionMode: ["plan"],
  acpPermissionMode: ["plan"],
  devinPermissionMode: ["plan", "ask"],
} as const satisfies Record<string, readonly string[]>;

/**
 * Copilot's, an ACP provider's and Devin's own mode as a new chat keeps it
 * beside the generic word. Those three let their own mode win over the word,
 * so beside a generic `plan` only a mode that also reads as plan is kept;
 * a looser one is dropped and the chat reads its mode from the word. Plan wins
 * on every provider, never the looser field (Droid and Muse settle the same
 * conflict in `settleDroidPlanMode` and `museSessionInPlanMode`).
 */
export function nativeModeBesideWord<T extends string>(
  field: keyof typeof PLAN_MODES_BESIDE_WORD,
  mode: T | null | undefined,
  permissionMode: unknown,
): T | undefined {
  if (mode == null) return undefined;
  const planModes: readonly string[] = PLAN_MODES_BESIDE_WORD[field];
  return permissionMode === "plan" && !planModes.includes(mode) ? undefined : mode;
}

type NativeUpdateSession = Pick<
  AgentChatSession,
  "provider" | "permissionMode" | "interactionMode" | "claudePermissionMode" | "codexApprovalPolicy" | "codexSandbox" | "codexConfigSource" | "opencodePermissionMode" | "droidPermissionMode" | "copilotPermissionMode" | "musePermissionMode" | "devinPermissionMode" | "cursorModeId"
>;

/**
 * A Droid or Muse update that names the provider's own mode (or the plan flag)
 * without the generic word is newer than the word stored beside it. Returns
 * the fields to set so the word is rebuilt from the native fields (`wordOf`,
 * the service's `syncLegacyPermissionMode`), so the normalization that follows
 * never reads a stale `plan` back as plan mode; null when nothing changes. A
 * Droid level sent alone also says whether Droid plans, because its plan is its
 * read-only level.
 */
export function syncPermissionWordAfterNativeUpdate<S extends NativeUpdateSession>(
  session: S,
  update: {
    permissionMode: unknown;
    interactionMode: unknown;
    droidPermissionMode: unknown;
    musePermissionMode: unknown;
  },
  wordOf: (session: S) => AgentChatSession["permissionMode"] | undefined,
): Partial<Pick<AgentChatSession, "interactionMode" | "permissionMode">> | null {
  if (update.permissionMode !== undefined) return null;
  if (session.provider !== "droid" && session.provider !== "muse") return null;
  const namesDroid = session.provider === "droid" && update.droidPermissionMode != null;
  const namesMuse = session.provider === "muse" && update.musePermissionMode != null;
  if (!namesDroid && !namesMuse && update.interactionMode === undefined) return null;
  if (namesDroid && update.interactionMode === undefined) {
    const interactionMode = session.droidPermissionMode === "read-only" ? "plan" as const : "default" as const;
    return { interactionMode, permissionMode: wordOf({ ...session, interactionMode }) };
  }
  return { permissionMode: wordOf(session) };
}
