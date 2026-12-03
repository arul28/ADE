/** Shared chat identity strip, lane-name lookup, cached chat_status hydration and phase mapping. */
import { laneDisplayName } from "../../../../../desktop/src/shared/laneDisplayName";
import { capitalize, h, isObj, modelName, providerColor, providerName, rows, str } from "./dom";
import { scoped } from "./frame";
import { callResult, canCallTools, reportSize } from "./host";
import type { ChatStatusResult, LaneRow, Scope } from "./types";

export type PhaseKind = "active" | "needs" | "done" | "failed" | "other";
export type PhaseInfo = { kind: PhaseKind; tone: string; label: string; active: boolean };

export function phaseMeta(phase: string): PhaseInfo {
  if (phase === "running" || phase === "waiting") return { kind: "active", tone: "info", label: "Working", active: true };
  if (phase === "setting_up") return { kind: "other", tone: "info", label: "Starting", active: false };
  if (phase === "blocked") return { kind: "needs", tone: "warn", label: "Needs you", active: false };
  if (phase === "idle") return { kind: "done", tone: "ok", label: "Done", active: false };
  return { kind: "other", tone: "", label: phase ? capitalize(phase.replace(/_/g, " ")) : "Status", active: false };
}

/** Lane id → display name ("Main checkout" for primary), cached per project + machine. */
const laneNameCache: Record<string, Promise<Record<string, string>>> = {};
export function fillLaneNames(spans: Array<{ el: HTMLElement; id: string }>, scope: Scope): void {
  if (!spans.length) return;
  const apply = (names: Record<string, string>) => {
    for (const s of spans) s.el.textContent = names[s.id] || "Lane";
    reportSize();
  };
  if (!canCallTools()) { apply({}); return; }
  const key = (scope.projectId ?? "") + "|" + (scope.machineKey ?? "");
  const names = laneNameCache[key] ?? (laneNameCache[key] = callResult<unknown>("lanes_list", scoped(scope, {}), "lanes_list failed").then((res) => {
    const map: Record<string, string> = {};
    for (const lane of rows<LaneRow>(res)) {
      if (lane.id) map[lane.id] = laneDisplayName({ name: lane.name ?? "", laneType: lane.laneType });
    }
    return map;
  }));
  // A failed read is not remembered: the rejection below drops it, so the next card asks again.
  names.then(apply, () => { delete laneNameCache[key]; apply({}); });
}

/** Cached chat_status lookup so chat cards hydrate title, lane, model, effort and phase at 0 LLM token cost. */
const chatMetaCache: Record<string, Promise<ChatStatusResult | null>> = {};
function chatMetaKey(sessionId: string, scope: Scope): string {
  return `${scope.projectId ?? ""}|${scope.machineKey ?? ""}|${sessionId}`;
}

export function fetchChatMeta(sessionId: string, scope: Scope): Promise<ChatStatusResult | null> {
  if (!canCallTools()) return Promise.resolve(null);
  const key = chatMetaKey(sessionId, scope);
  return chatMetaCache[key] ?? (chatMetaCache[key] = callResult<unknown>("chat_status", scoped(scope, { session: sessionId }), "chat_status failed")
    .then((res) => (isObj(res) ? res as ChatStatusResult : null))
    .catch(() => { delete chatMetaCache[key]; return null; }));
}

/** Always queries `chat_status`, throws on failure, and updates the cache with the fresh snapshot. */
export async function refreshChatMeta(sessionId: string, scope: Scope): Promise<ChatStatusResult> {
  const key = chatMetaKey(sessionId, scope);
  const res = await callResult<unknown>("chat_status", scoped(scope, { session: sessionId }), "Could not refresh.");
  const st = (isObj(res) ? res : {}) as ChatStatusResult;
  chatMetaCache[key] = Promise.resolve(st);
  return st;
}

export type ChatMetaBits = {
  lane?: string | null;
  laneId?: string | null;
  provider?: string | null;
  model?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  access?: string | null;
  phase?: string | null;
};

type MetaSource = {
  lane?: string | null;
  laneId?: string | null;
  provider?: string | null;
  model?: string | null;
  modelId?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  access?: string | null;
  phase?: string | null;
};

export function metaFrom(src: MetaSource, prev?: ChatMetaBits): ChatMetaBits {
  return {
    lane: str(src.lane) ?? prev?.lane ?? null,
    laneId: str(src.laneId) ?? prev?.laneId ?? null,
    provider: str(src.provider) ?? prev?.provider ?? null,
    model: str(src.model) ?? str(src.modelId) ?? prev?.model ?? null,
    reasoningEffort: str(src.reasoningEffort) ?? prev?.reasoningEffort ?? null,
    fastMode: src.fastMode ?? prev?.fastMode ?? null,
    access: str(src.access) ?? prev?.access ?? null,
    phase: str(src.phase) ?? prev?.phase ?? null,
  };
}

function effortLabel(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower === "xhigh") return "Extra high";
  return capitalize(lower.replace(/[_-]+/g, " "));
}

/** Renders the identity strip: lane · model · thinking level · access · optional live status. */
export function buildChatMetaBar(meta: ChatMetaBits, scope: Scope, opts: { showPhase?: boolean; flushBottom?: boolean } = {}): HTMLElement | null {
  const nodes: Array<Node | null> = [];
  const laneSpans: Array<{ el: HTMLElement; id: string }> = [];

  // When a lane name is "Primary" and we have a laneId, resolve through fillLaneNames so it reads "Main checkout".
  const rawLane = str(meta.lane);
  const isPrimaryName = rawLane?.toLowerCase() === "primary";
  const useLaneId = str(meta.laneId) && (!rawLane || isPrimaryName) && canCallTools();
  if (useLaneId) {
    const sp = h("span", { cls: "meta-item lane", title: "Lane" }, "…");
    laneSpans.push({ el: sp, id: str(meta.laneId)! });
    nodes.push(sp);
  } else if (rawLane) {
    nodes.push(h("span", { cls: "meta-item lane", title: "Lane" }, isPrimaryName ? laneDisplayName({ name: rawLane, laneType: "primary" }) : rawLane));
  }

  const provider = str(meta.provider) ?? "";
  const model = modelName(meta.model);
  if (model || provider) {
    nodes.push(h("span", { cls: "meta-item mono", title: "Model" },
      h("span", { cls: "swatch", style: "background:" + providerColor(provider) }),
      model || providerName(provider)));
  }

  const effort = effortLabel(meta.reasoningEffort);
  if (effort) nodes.push(h("span", { cls: "tag", title: "Thinking level" }, "thinking: " + effort.toLowerCase()));
  if (meta.fastMode === true) nodes.push(h("span", { cls: "tag", "data-t": "info", title: "Fast mode" }, "fast"));

  const access = str(meta.access);
  if (access && access !== "unknown") nodes.push(h("span", { cls: "tag", title: "Permissions" }, access));

  if (opts.showPhase && str(meta.phase)) {
    const pm = phaseMeta(str(meta.phase)!);
    nodes.push(h("span", { cls: "status", "data-s": pm.tone },
      h("span", { cls: "dot" + (pm.active ? " pulse" : ""), "data-s": pm.tone }), pm.label));
  }

  const real = nodes.filter((n): n is Node => n !== null);
  if (!real.length) return null;

  const bar = h("div", { cls: "meta-bar" + (opts.flushBottom ? " flush-b" : "") }, real);
  if (laneSpans.length) fillLaneNames(laneSpans, scope);
  return bar;
}
