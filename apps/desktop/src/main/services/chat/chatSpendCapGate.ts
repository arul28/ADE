/**
 * The spend cap's check before a chat turn starts (ADE-233), for the chat
 * service. A send (or a rerun) on an idle chat asks the cap; a steer into a
 * running turn never does, because a turn already running always finishes.
 *
 * - **Billing.** Dollar caps count only pay-per-use turns and percent caps
 *   only plan turns, so the check needs to know how the next turn bills. It
 *   is how the chat's last turn billed on the same route (provider, preset,
 *   key, login and model); after a switch, or before the first turn, it is
 *   what the chat's setup says, or unknown (which dollar caps count).
 * - **Answer.** Block: the message is refused in the chat with a "Spend cap
 *   reached" error and the turn ends failed. Warn: one notice per cap and
 *   period, and the turn runs. A cap that can't be read never stops work.
 */

import { randomUUID } from "node:crypto";
import type { AgentChatEvent, AgentChatSendArgs, AgentChatSession, AgentChatUsageAccount } from "../../../shared/types";
import type { ChatErrorPresentation } from "../../../shared/chatErrorPresentation";
import { billingOfAccount, type SpendCapBilling } from "../../../shared/spendCap";
import type { ProviderInstance } from "../../../shared/types/providerInstances";
import { providerInstanceHasAccount } from "../../../shared/types/providerInstances";
import { getModelDescriptorForPermissionMode } from "../../../shared/modelRegistry";
import type { SpendCapDecision } from "../usage/budgetCapService";

type GateSession = Pick<AgentChatSession, "id" | "provider" | "model" | "modelId" | "instanceId" | "presetId" | "credentialId" | "surface">;

/** The chat service's spend cap hook (`budgetCapService.checkSpendCap`). */
export type ChatSpendCapCheck = (args: {
  surface: "chat" | "automation";
  provider: string;
  billing: SpendCapBilling;
}) => Promise<SpendCapDecision>;

export type ChatSpendCapGateDeps<M extends { session: GateSession }> = {
  check: ChatSpendCapCheck | null | undefined;
  logger: { info: (event: string, meta?: Record<string, unknown>) => void; warn: (event: string, meta?: Record<string, unknown>) => void };
  /** The chat's harness preset launch plan, or null with none. */
  resolveLaunchPlan: (managed: M) => { instanceId?: string | null } | null;
  /** The provider login a Claude or Codex chat runs on. */
  lookupInstance: (provider: "claude" | "codex", instanceId: string | null) => ProviderInstance | null | undefined;
  emitEvent: (managed: M, event: AgentChatEvent) => void;
  emitRefusedUserMessage: (managed: M, sent: RefusedSend, turnId: string) => void;
  persist: (managed: M) => void;
  env?: NodeJS.ProcessEnv;
};

export type RefusedSend = Pick<AgentChatSendArgs, "text" | "displayText" | "attachments" | "contextAttachments" | "metadata">;

const MAX_REMEMBERED_SESSIONS = 2_000;
const MAX_SHOWN_WARNINGS = 256;

/** The route a chat's turn takes: a turn's billing holds for the next one only on the same route. */
function routeOf(session: GateSession): string {
  return [session.provider, session.presetId ?? "", session.credentialId ?? "", session.instanceId ?? "", session.modelId ?? session.model ?? ""].join("\u0000");
}

export function createChatSpendCapGate<M extends { session: GateSession }>(deps: ChatSpendCapGateDeps<M>) {
  const env = deps.env ?? process.env;
  const lastBilling = new Map<string, { route: string; billing: SpendCapBilling | "free" }>();
  const shownWarnings = new Set<string>();

  /**
   * How a chat with no turn on its current route will bill, when its setup
   * already says: a local model is free; a harness preset on a key (no login) pays per use; a Claude
   * or Codex chat on a signed-in login with no redirected endpoint runs on
   * the plan. Anything else is unknown.
   */
  const billingFromSetup = (managed: M): SpendCapBilling | "free" => {
    try {
      const modelRef = managed.session.modelId ?? managed.session.model ?? "";
      const auth = modelRef ? getModelDescriptorForPermissionMode(modelRef)?.authTypes : undefined;
      if (auth?.length && auth.every((type) => type === "local")) return "free";
      const plan = deps.resolveLaunchPlan(managed);
      if (plan && !plan.instanceId) return "pay_per_use";
      const sessionProvider = managed.session.provider;
      const provider = sessionProvider === "claude" ? "claude" : sessionProvider === "codex" ? "codex" : null;
      if (!provider) return "unknown";
      if (provider === "claude" && (env.ANTHROPIC_BASE_URL?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim() || env.ANTHROPIC_API_KEY?.trim())) return "unknown";
      if (provider === "codex" && env.OPENAI_API_KEY?.trim()) return "unknown";
      const instance = deps.lookupInstance(provider, plan?.instanceId ?? managed.session.instanceId ?? null);
      return instance && providerInstanceHasAccount(instance) ? "plan" : "unknown";
    } catch (error) {
      deps.logger.warn("agent_chat.spend_cap_billing_unknown", { sessionId: managed.session.id, error: error instanceof Error ? error.message : String(error) });
      return "unknown";
    }
  };

  const billingFor = (managed: M): SpendCapBilling | "free" => {
    const held = lastBilling.get(managed.session.id);
    return held && held.route === routeOf(managed.session) ? held.billing : billingFromSetup(managed);
  };

  return {
    /** A turn settled: how it billed holds for the chat's next turn on the same route. */
    noteSettledTurn(managed: M, account: AgentChatUsageAccount | null | undefined): void {
      const id = managed.session.id;
      lastBilling.delete(id);
      lastBilling.set(id, { route: routeOf(managed.session), billing: billingOfAccount(account) });
      while (lastBilling.size > MAX_REMEMBERED_SESSIONS) {
        const oldest = lastBilling.keys().next().value;
        if (oldest === undefined) break;
        lastBilling.delete(oldest);
      }
    },

    /**
     * Asks the cap before a turn starts. Returns the refusal message when the
     * cap blocks (the chat already shows it), else null. Never throws.
     */
    async refuse(managed: M, sent: RefusedSend | null): Promise<string | null> {
      if (!deps.check) return null;
      const billing = billingFor(managed);
      // A local model is free and never capped.
      if (billing === "free") return null;
      let decision: SpendCapDecision;
      try {
        decision = await deps.check({
          surface: managed.session.surface === "automation" ? "automation" : "chat",
          provider: managed.session.provider ?? "any",
          billing,
        });
      } catch (error) {
        deps.logger.warn("agent_chat.spend_cap_check_failed", { sessionId: managed.session.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      }
      if (decision.action === "warn" && decision.message && decision.noticeKey && !shownWarnings.has(decision.noticeKey)) {
        shownWarnings.add(decision.noticeKey);
        if (shownWarnings.size > MAX_SHOWN_WARNINGS) {
          const oldest = shownWarnings.values().next().value;
          if (oldest !== undefined) shownWarnings.delete(oldest);
        }
        deps.emitEvent(managed, { type: "system_notice", noticeKind: "warning", severity: "warning", message: decision.message });
      }
      if (decision.action !== "block" || !decision.message) return null;
      const turnId = randomUUID();
      if (sent) deps.emitRefusedUserMessage(managed, sent, turnId);
      deps.logger.info("agent_chat.spend_cap_refused_turn", { sessionId: managed.session.id, turnId, capSource: decision.capSource });
      const presentation: ChatErrorPresentation = {
        title: "Spend cap reached",
        body: decision.message,
        nextAction: "Change the spend cap in Settings › Project › Agents, then send again.",
      };
      deps.emitEvent(managed, {
        type: "error",
        message: decision.message,
        errorInfo: {
          category: "budget",
          provider: managed.session.provider,
          model: managed.session.model,
          presentation,
        },
        turnId,
      });
      deps.emitEvent(managed, { type: "status", turnStatus: "failed", message: decision.message, turnId });
      deps.emitEvent(managed, {
        type: "done",
        turnId,
        status: "failed",
        model: managed.session.model,
        ...(managed.session.modelId ? { modelId: managed.session.modelId } : {}),
      });
      deps.persist(managed);
      return decision.message;
    },
  };
}
