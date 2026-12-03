/** Live run tracker for `chat_status` and `chat_wait`. */
import { buildChatMetaBar, fetchChatMeta, metaFrom, phaseMeta, refreshChatMeta, type ChatMetaBits } from "./chatMeta";
import { createComposer } from "./composer";
import { h, isObj, num, plural, safeLink, str } from "./dom";
import { drill, frame, scoped, setFrameTitle, state } from "./frame";
import { callTool, canCallTools, canWrite, openLink, reportSize, resultText } from "./host";
import type { ChatStatusResult, ChatWaitResult, Scope } from "./types";

function formatElapsed(ms: number | null): string {
  if (ms === null || ms < 1000) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

function statusDetail(st: Partial<ChatStatusResult>): string | null {
  if (isObj(st.ask)) {
    const askText = str(st.ask.title) ?? str(st.ask.description);
    if (askText) return askText;
  }
  if (isObj(st.ownedElsewhere)) {
    const owner = str((st.ownedElsewhere as Record<string, unknown>).machineName)
      ?? str((st.ownedElsewhere as Record<string, unknown>).deviceName);
    if (owner) return `Running on ${owner}`;
  }
  if (isObj(st.usageLimitResume) && str(st.usageLimitResume.status)) return "Paused · usage limit";
  if (isObj(st.cliSession) && str(st.cliSession.status) && st.cliSession.status !== "running") {
    const code = num(st.cliSession.exitCode);
    return `CLI ${st.cliSession.status}${code !== null ? ` (exit ${code})` : ""}`;
  }
  const subs = Array.isArray(st.subagents) && st.subagents.length ? ` (${plural(st.subagents.length, "subagent")})` : "";
  if (isObj(st.currentTool)) {
    const name = str(st.currentTool.name);
    const detail = str(st.currentTool.detail);
    const tool = name && detail ? `${name} · ${detail}` : name ?? detail;
    if (tool) return tool + subs;
  }
  return subs ? subs.trim() : null;
}

type TrackerData = {
  sessionId: string | null;
  title: string | null;
  phase: string;
  detail: string | null;
  elapsed: string;
  link: string | null;
  meta: ChatMetaBits;
};

function statusToTracker(st: Partial<ChatStatusResult>, prev?: TrackerData): TrackerData {
  return {
    sessionId: str(st.sessionId) ?? prev?.sessionId ?? str(state.args.session),
    title: str(st.title) ?? prev?.title ?? null,
    phase: str(st.phase) ?? prev?.phase ?? "unknown",
    detail: statusDetail(st),
    elapsed: formatElapsed(num(st.turnElapsedMs)),
    link: safeLink(st.link) ?? prev?.link ?? null,
    meta: metaFrom(st, prev?.meta),
  };
}

function renderRunTracker(scope: Scope, initial: TrackerData, hydrateMissingMeta = false): HTMLElement {
  const metaSlot = h("div");
  const dot = h("span", { cls: "dot big" });
  const stateEl = h("span", { cls: "tracker-state" });
  const detailEl = h("span", { cls: "tracker-sub grow" });
  const elapsedEl = h("span", { cls: "small dim num" }, initial.elapsed);
  const acts = h("div", { cls: "tracker-acts" });

  let cur = { ...initial };
  const canRead = !!(cur.sessionId && canCallTools());
  const writable = !!(cur.sessionId && canWrite());
  let cardEl: HTMLElement | null = null;

  const composer = writable && cur.sessionId
    ? createComposer({ scope, sessionId: cur.sessionId, placeholder: "Steer this run…", ariaLabel: "Steer this run" })
    : null;
  const fallbackLive = composer ? composer.live : h("div", { cls: "small", "aria-live": "polite" });

  const paint = () => {
    const info = phaseMeta(cur.phase);
    dot.setAttribute("data-s", info.tone);
    dot.className = "dot big" + (info.active ? " pulse" : "");
    stateEl.textContent = info.label;
    detailEl.textContent = cur.detail ?? "";
    elapsedEl.textContent = cur.elapsed;

    const bar = buildChatMetaBar(cur.meta, scope);
    if (bar) { metaSlot.replaceChildren(bar); metaSlot.hidden = false; }
    else { metaSlot.textContent = ""; metaSlot.hidden = true; }
    if (cardEl && cur.title) setFrameTitle(cardEl, cur.title);

    acts.textContent = "";
    if (canRead && cur.sessionId) {
      if (info.kind === "needs") {
        acts.appendChild(h("button", {
          cls: "btn sm primary", type: "button",
          onclick: () => drill("inbox", scoped(scope, {}), "inbox"),
        }, "Answer"));
      } else if (info.kind === "done") {
        acts.appendChild(h("button", {
          cls: "btn sm primary", type: "button",
          onclick: () => drill("chat_read", scoped(scope, { session: cur.sessionId }), "chat", cur.title ?? undefined),
        }, "Read"));
      }

      const refBtn = h("button", { cls: "btn sm", type: "button" }, "Refresh");
      refBtn.addEventListener("click", () => {
        refBtn.disabled = true;
        refBtn.textContent = "Checking…";
        refreshChatMeta(cur.sessionId!, scope).then((st) => {
          cur = statusToTracker(st, cur);
          fallbackLive.textContent = "";
          paint();
          reportSize();
        }).catch((e: unknown) => {
          refBtn.disabled = false;
          refBtn.textContent = "Refresh";
          fallbackLive.className = "err";
          fallbackLive.textContent = e instanceof Error ? e.message : "Could not refresh.";
          reportSize();
        });
      });
      acts.appendChild(refBtn);

      if (info.active && writable && composer) {
        acts.appendChild(h("button", { cls: "btn sm", type: "button", onclick: composer.toggle }, "Steer"));
        const stopBtn = h("button", { cls: "btn sm", type: "button", "data-t": "crit" }, "Stop");
        stopBtn.addEventListener("click", () => {
          stopBtn.disabled = true;
          stopBtn.textContent = "Stopping…";
          callTool("chat_interrupt", scoped(scope, { session: cur.sessionId })).then((res) => {
            if (!res || res.isError) throw new Error(resultText(res) || "Could not stop.");
            // Re-read real status after interrupt: background work may still keep the chat waiting.
            return refreshChatMeta(cur.sessionId!, scope).catch(() => ({ phase: "idle" } as ChatStatusResult));
          }).then((st) => {
            cur = statusToTracker(st, cur);
            paint();
            reportSize();
          }).catch((e: unknown) => {
            stopBtn.disabled = false;
            stopBtn.textContent = "Stop";
            fallbackLive.className = "err";
            fallbackLive.textContent = e instanceof Error ? e.message : "Could not stop.";
            reportSize();
          });
        });
        acts.appendChild(stopBtn);
      }

      if (info.kind !== "done" && cur.phase !== "setting_up") {
        acts.appendChild(h("button", {
          cls: "btn sm ghost", type: "button",
          onclick: () => drill("chat_read", scoped(scope, { session: cur.sessionId }), "chat", cur.title ?? undefined),
        }, "Peek"));
      }
    }
    if (cur.link) {
      acts.appendChild(h("button", { cls: "btn sm ghost", type: "button", onclick: () => openLink(cur.link!) }, "Open ↗"));
    }
  };

  paint();
  const body = h("div", null,
    metaSlot,
    h("div", { cls: "tracker" },
      h("div", { cls: "tracker-top" }, dot, stateEl, detailEl, elapsedEl),
      acts,
      composer ? composer.bar : null,
      fallbackLive));
  cardEl = frame(scope, cur.title || "Chat", null, body);

  // Hydrate missing identity fields inside the tracker's own state so repaints keep them and phase never duplicates.
  if (hydrateMissingMeta && cur.sessionId && canRead) {
    fetchChatMeta(cur.sessionId, scope).then((st) => {
      if (!st) return;
      cur = { ...cur, title: cur.title ?? str(st.title), meta: metaFrom(st, cur.meta), link: cur.link ?? safeLink(st.link) };
      paint();
      reportSize();
    });
  }
  return cardEl;
}

export function viewChatStatus(r: unknown, scope: Scope): HTMLElement {
  const st = (isObj(r) ? r : {}) as Partial<ChatStatusResult>;
  return renderRunTracker(scope, statusToTracker(st));
}

export function viewChatWait(r: unknown, scope: Scope): HTMLElement {
  const w = (isObj(r) ? r : {}) as Partial<ChatWaitResult>;
  const summary = isObj(w.summary) ? w.summary : null;
  let phase = "running";
  if (w.ok === true) {
    phase = w.waitFor === "active" ? "running" : w.waitFor === "awaiting-input" ? "blocked" : "idle";
  } else if (w.error === "waiting_on_user" || summary?.awaitingInput === true) {
    phase = "blocked";
  } else if (w.error === "session_not_found") {
    phase = "setting_up";
  }
  const detail = w.error === "session_not_found"
    ? "Setting up…"
    : str(summary?.lastOutputPreview) ?? (w.waitAgain ? "Still working" : null);
  const needsMeta = w.error !== "session_not_found" && (!str(summary?.model) || !str(summary?.title));
  return renderRunTracker(scope, {
    sessionId: str(w.sessionId) ?? str(state.args.session),
    title: str(summary?.title),
    phase,
    detail,
    elapsed: formatElapsed(num(w.elapsedMs)),
    link: safeLink(w.link),
    meta: metaFrom({
      laneId: str(summary?.laneId),
      provider: str(summary?.provider),
      model: str(summary?.model),
      reasoningEffort: str(summary?.reasoningEffort),
      fastMode: summary?.fastMode,
      access: str(summary?.access),
    }),
  }, needsMeta);
}
