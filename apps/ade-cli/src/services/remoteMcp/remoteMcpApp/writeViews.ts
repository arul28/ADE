/** chat_respond, chat_send and chat_start: confirmation with chat identity and live follow-up actions. */
import { buildChatMetaBar, type ChatMetaBits } from "./chatViews";
import { h, safeLink, str } from "./dom";
import { drill, scoped } from "./frame";
import { canCallTools, openLink } from "./host";
import type { RespondResult, Scope, SendResult, StartResult } from "./types";

type WriteLine = {
  line: string;
  tone: string;
  active?: boolean;
  note: string | null;
  link: string | null;
  sessionId?: string | null;
  title?: string | null;
  meta?: ChatMetaBits;
};
function chatName(title: unknown, sessionId: unknown): string {
  const id = str(sessionId);
  return str(title) ?? (id ? "chat " + id.slice(0, 8) : "chat");
}
export function respondLine(r: Partial<RespondResult>): WriteLine {
  const d = r.decision;
  const verb = d === "decline" ? "Denied" : d === "cancel" ? "Cancelled" : d === "accept_for_session" ? "Approved for this chat" : d === "accept" ? "Approved" : "Answered";
  return { line: verb + " · " + chatName(r.title, r.sessionId), tone: d === "decline" || d === "cancel" ? "crit" : "ok", note: null, link: safeLink(r.link), sessionId: str(r.sessionId), title: str(r.title) };
}
export function startLine(r: Partial<StartResult>): WriteLine {
  const title = chatName(r.title, r.sessionId);
  const meta: ChatMetaBits = {
    lane: str(r.lane),
    laneId: str(r.laneId),
    provider: str(r.provider),
    model: str(r.model) ?? str(r.modelId),
    reasoningEffort: str(r.reasoningEffort),
    fastMode: r.fastMode,
    access: str(r.access),
  };
  if (r.phase === "failed" || r.phase === "cancelled") {
    return { line: (r.phase === "failed" ? "Could not start " : "Cancelled ") + title, tone: "crit", note: str(r.error), link: safeLink(r.link), sessionId: str(r.sessionId), title: str(r.title), meta };
  }
  const settingUp = r.phase === "setting_up";
  return {
    line: (settingUp ? "Starting · " : "Started · ") + title,
    tone: "info",
    active: true,
    note: null,
    link: safeLink(r.link),
    sessionId: str(r.sessionId),
    title: str(r.title),
    meta,
  };
}
export function sendLine(r: Partial<SendResult>): WriteLine {
  const chat = chatName(null, r.sessionId);
  const how = r.routedAction === "steer" ? "Steered"
    : r.routedAction === "interrupt-replace" ? "Interrupted and sent"
    : r.delivery === "queued" ? "Queued"
    : "Message sent";
  return { line: how, tone: r.delivery === "queued" ? "info" : "ok", note: chat, link: safeLink(r.link), sessionId: str(r.sessionId) };
}
export function viewWrite(w: WriteLine, scope: Scope): HTMLElement {
  const canDrill = !!(w.sessionId && canCallTools());
  const metaBar = w.meta ? buildChatMetaBar(w.meta, scope, { flushBottom: true }) : null;
  const head = h("div", { cls: "head" + (metaBar ? " has-body" : ""), style: "height:auto;min-height:40px;padding:6px 12px" },
    h("span", { cls: "dot big" + (w.active ? " pulse" : ""), "data-s": w.tone }),
    h("span", { cls: "grow", style: "display:flex;flex-direction:column;min-width:0" },
      h("span", { cls: "trunc", style: "font-weight:550" }, w.line),
      w.note ? h("span", { cls: "small dim trunc" }, w.note) : null),
    scope.machineName ? h("span", { cls: "chip" }, scope.machineName) : null,
    canDrill && w.active ? h("button", { cls: "btn sm", type: "button", onclick: () => drill("chat_status", scoped(scope, { session: w.sessionId }), "status") }, "Track") : null,
    canDrill && !w.active ? h("button", { cls: "btn sm ghost", type: "button", onclick: () => drill("chat_read", scoped(scope, { session: w.sessionId }), "chat", w.title ?? undefined) }, "Read") : null,
    w.link ? h("button", { cls: "btn sm ghost", type: "button", onclick: () => openLink(w.link!) }, "Open ↗") : null);
  return h("section", { cls: "card", "aria-label": w.line }, head, metaBar);
}
