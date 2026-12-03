/** chat_list, chat_read, chat_status, chat_wait, and the small markdown renderer shared with prs_show. */
import { capitalize, h, listButton, isObj, modelName, num, plural, providerColor, providerName, rel, rows, safeLink, str } from "./dom";
import { drill, emptyFrame, frame, listBody, scoped, state } from "./frame";
import { callTool, canCallTools, openLink, reportSize, resultText } from "./host";
import type { AgentChatTranscriptEntry, ChatRow, ChatStatusResult, ChatWaitResult, LaneRow, Scope, TranscriptRead } from "./types";

/** chat_list rows carry a lane id only; one lanes_list call (same project and computer) names them. */
const laneNameCache: Record<string, Promise<Record<string, string>>> = {};
export function fillLaneNames(spans: Array<{ el: HTMLElement; id: string }>, scope: Scope): void {
  if (!spans.length) return;
  const apply = (names: Record<string, string>) => {
    for (const s of spans) s.el.textContent = names[s.id] || "Lane";
    reportSize();
  };
  if (!canCallTools()) { apply({}); return; }
  const key = (scope.projectId ?? "") + "|" + (scope.machineKey ?? "");
  const names = laneNameCache[key] ?? (laneNameCache[key] = callTool("lanes_list", scoped(scope, {})).then((res) => {
    if (!res || res.isError) throw new Error("lanes_list failed");
    const env = res.structuredContent;
    const map: Record<string, string> = {};
    for (const lane of rows<LaneRow>(isObj(env) ? env.result : null)) if (lane.id) map[lane.id] = lane.name ?? "";
    return map;
  }));
  names.then(apply, () => { delete laneNameCache[key]; apply({}); });
}

/** Cached chat_status lookup so chat_read/chat_wait cards hydrate chat name, lane, model, thinking level and phase at 0 LLM token cost. */
const chatMetaCache: Record<string, Promise<ChatStatusResult | null>> = {};
function chatMetaKey(sessionId: string, scope: Scope): string {
  return `${scope.projectId ?? ""}|${scope.machineKey ?? ""}|${sessionId}`;
}
function invalidateChatMeta(sessionId: string, scope: Scope): void {
  delete chatMetaCache[chatMetaKey(sessionId, scope)];
}
function seedChatMeta(sessionId: string, scope: Scope, st: ChatStatusResult): void {
  chatMetaCache[chatMetaKey(sessionId, scope)] = Promise.resolve(st);
}
function fetchChatMeta(sessionId: string, scope: Scope, force = false): Promise<ChatStatusResult | null> {
  if (!canCallTools()) return Promise.resolve(null);
  const key = chatMetaKey(sessionId, scope);
  if (force) delete chatMetaCache[key];
  return chatMetaCache[key] ?? (chatMetaCache[key] = callTool("chat_status", scoped(scope, { session: sessionId })).then((res) => {
    if (!res || res.isError) throw new Error("chat_status failed");
    const env = isObj(res.structuredContent) ? res.structuredContent : {};
    return isObj(env.result) ? env.result as ChatStatusResult : null;
  }).catch(() => {
    delete chatMetaCache[key];
    return null;
  }));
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

function effortLabel(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower === "xhigh") return "Extra high";
  return capitalize(lower.replace(/[_-]+/g, " "));
}

/** Renders the sleek identity strip: lane · model · thinking level · access · optional live status. */
export function buildChatMetaBar(meta: ChatMetaBits, scope: Scope, opts: { showPhase?: boolean; flushBottom?: boolean } = {}): HTMLElement | null {
  const nodes: Array<Node | null> = [];
  const laneSpans: Array<{ el: HTMLElement; id: string }> = [];

  if (str(meta.lane)) {
    nodes.push(h("span", { cls: "meta-item lane", title: "Lane" }, str(meta.lane)!));
  } else if (str(meta.laneId)) {
    const sp = h("span", { cls: "meta-item lane", title: "Lane" }, "…");
    laneSpans.push({ el: sp, id: str(meta.laneId)! });
    nodes.push(sp);
  }

  const provider = str(meta.provider) ?? "";
  const model = modelName(meta.model);
  if (model || provider) {
    nodes.push(h("span", { cls: "meta-item mono", title: "Model" },
      h("span", { cls: "swatch", style: "background:" + providerColor(provider) }),
      model || providerName(provider)));
  }

  const effort = effortLabel(meta.reasoningEffort);
  if (effort) {
    nodes.push(h("span", { cls: "tag", title: "Thinking level" }, "thinking: " + effort.toLowerCase()));
  }
  if (meta.fastMode === true) {
    nodes.push(h("span", { cls: "tag", "data-t": "info", title: "Fast mode" }, "fast"));
  }
  const access = str(meta.access);
  if (access && access !== "unknown") {
    nodes.push(h("span", { cls: "tag", title: "Permissions" }, access));
  }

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

function chatStatus(status: unknown): [string, string] {
  const st = String(status ?? "").toLowerCase();
  if (st === "active") return ["info", "Working"];
  if (st === "idle") return ["ok", "Done"];
  if (st === "ended") return ["", "Ended"];
  return ["", st ? capitalize(st) : ""];
}
export function viewChatList(r: unknown, scope: Scope): HTMLElement {
  const chats = rows<ChatRow>(r);
  if (!chats.length) return emptyFrame(scope, "Chats", "No chats");
  const laneSpans: Array<{ el: HTMLElement; id: string }> = [];
  const items = chats.map((c) => {
    const [tone, word] = chatStatus(c.status);
    const title = str(c.title) || "Untitled chat";
    const when = rel(c.lastActivityAt ?? c.currentTurnStartedAt);
    const lane = c.laneId ? h("span", { cls: "lane", title: c.laneId }) : null;
    if (lane && c.laneId) laneSpans.push({ el: lane, id: c.laneId });
    const provider = str(c.provider) ?? "";
    const inner = [
      h("div", { cls: "wl" }, lane,
        h("span", { cls: "status", "data-s": tone }, tone ? h("span", { cls: "dot", "data-s": tone }) : null, word,
          when ? h("span", { cls: "dim" }, " · " + when) : null)),
      h("div", { cls: "wt trunc" }, title),
      h("div", { cls: "wp" }, h("i", null, str(c.lastOutputPreview) ?? ""),
        h("span", { cls: "mono small dim", style: "flex:none" },
          h("span", { cls: "swatch", style: "display:inline-block;margin-right:5px;background:" + providerColor(provider) }),
          modelName(c.model) || providerName(provider))),
    ];
    if (c.sessionId && canCallTools()) {
      return listButton({
        cls: "row wrow", "aria-label": title + ", " + word,
        onclick: () => drill("chat_read", scoped(scope, { session: c.sessionId }), "chat", title),
      }, inner);
    }
    return h("div", { cls: "wrow", role: "listitem" }, inner);
  });
  fillLaneNames(laneSpans, scope);
  return frame(scope, "Chats", chats.length, listBody(items, 12, "No chats."));
}

export function mdBlocks(text: string, container: HTMLElement): HTMLElement {
  const clean = text.replace(/<!--[\s\S]*?-->/g, "").replace(/<\/?(details|summary|br|sub|sup|p|div)[^>]*>/gi, "");
  const parts = clean.split(/\n?```[^\n]*\n?/);
  parts.forEach((part, i) => {
    if (i % 2 === 1) { container.appendChild(h("pre", null, part.replace(/\n$/, ""))); return; }
    for (const para of part.split(/\n{2,}/)) {
      let t = para.trim();
      if (!t) continue;
      const lines = t.split("\n");
      const table = mdTable(lines);
      if (table) { container.appendChild(table); continue; }
      const heading = /^#{1,6}\s+(.*)$/.exec(lines[0]!);
      if (heading) {
        container.appendChild(inlineMd(h("p", { cls: "mdh" }), heading[1]!));
        lines.shift();
        t = lines.join("\n").trim();
        if (!t) continue;
      } else if (/^\*\*[^*\n]+\*\*:?$/.test(lines[0]!.trim())) {
        const inner = lines[0]!.trim().replace(/^\*\*/, "").replace(/\*\*:?$/, (m) => m.endsWith(":") ? ":" : "");
        container.appendChild(inlineMd(h("p", { cls: "mdh" }), inner));
        lines.shift();
        t = lines.join("\n").trim();
        if (!t) continue;
      }
      const item = /^(\s*)([-*+]|\d+\.)\s+/;
      let textLines: string[] = [];
      let list: HTMLElement | null = null;
      const flush = () => { if (textLines.length) container.appendChild(inlineMd(h("p"), textLines.join("\n"))); textLines = []; };
      for (const l of t.split("\n")) {
        const m = item.exec(l);
        if (m) {
          flush();
          if (!list) { list = h("ul"); container.appendChild(list); }
          list.appendChild(inlineMd(h("li", m[1]!.length >= 2 ? { cls: "sub" } : null), l.slice(m[0].length)));
        } else {
          list = null;
          textLines.push(l);
        }
      }
      flush();
    }
  });
  return container;
}

const NUM_CELL = /^[$€£¥+-]?\d[\d.,%¢]*$/;
function mdTable(lines: string[]): HTMLElement | null {
  const sep = lines.findIndex((l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l));
  if (sep < 1 || !lines.slice(sep - 1).every((l) => l.includes("|"))) return null;
  const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const headCells = cells(lines[sep - 1]!);
  const bodyRows = lines.slice(sep + 1).map(cells);
  const numericCol = headCells.map((_, ci) => bodyRows.length > 0 && bodyRows.every((r) => !r[ci] || NUM_CELL.test(r[ci]!)));
  const wrap = h("div", { cls: "mdt" });
  const lead = lines.slice(0, sep - 1).join("\n").trim();
  if (lead) wrap.appendChild(inlineMd(h("p"), lead));
  const head = h("tr");
  headCells.forEach((c, ci) => head.appendChild(inlineMd(h("th", numericCol[ci] ? { cls: "num-cell" } : null), c)));
  const body = h("tbody");
  for (const r of bodyRows) {
    const tr = h("tr");
    r.forEach((c, ci) => tr.appendChild(inlineMd(h("td", numericCol[ci] ? { cls: "num-cell" } : null), c)));
    body.appendChild(tr);
  }
  wrap.appendChild(h("div", { cls: "mdt-scroll" }, h("table", null, h("thead", null, head), body)));
  return wrap;
}

function inlineMd(el: HTMLElement, t: string): HTMLElement {
  const plain = t.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  for (const b of plain.split(/(`[^`\n]+`|\*\*[^*\n]+?\*\*)/)) {
    if (!b) continue;
    if (b.charAt(0) === "`" && b.length > 1) el.appendChild(h("code", null, b.slice(1, -1)));
    else if (b.slice(0, 2) === "**" && b.length > 4) el.appendChild(inlineMd(h("strong"), b.slice(2, -2)));
    else el.appendChild(document.createTextNode(b));
  }
  return el;
}

function entryKey(e: AgentChatTranscriptEntry): string {
  const rec = e as unknown as Record<string, unknown>;
  const id = str(rec.messageId) ?? str(rec.itemId);
  if (id) return "id:" + id;
  return `${e.role}|${str(rec.timestamp) ?? ""}|${(str(e.displayText) ?? str(e.text) ?? "").slice(0, 120)}`;
}

function entryNode(e: AgentChatTranscriptEntry): HTMLElement {
  const text = str(e.displayText) ?? str(e.text) ?? "(empty)";
  return e.role === "user" ? h("div", { cls: "u" }, text) : mdBlocks(text, h("div", { cls: "a" }));
}

function syncScrollFades(el: HTMLElement): void {
  const overflow = el.scrollHeight > el.clientHeight + 4;
  el.dataset.ft = String(overflow && el.scrollTop > 6);
  el.dataset.fb = String(overflow && el.scrollTop + el.clientHeight < el.scrollHeight - 6);
}

function hydrateChatCard(
  card: HTMLElement,
  metaSlot: HTMLElement,
  openBtnSlot: HTMLElement | null,
  sessionId: string | null,
  scope: Scope,
  opts: { flushBottom?: boolean; force?: boolean } = {},
): void {
  if (!sessionId || !canCallTools()) return;
  fetchChatMeta(sessionId, scope, opts.force === true).then((st) => {
    if (!st) return;
    const title = str(st.title);
    if (title) {
      const lbl = card.querySelector(".head .lbl");
      if (lbl) lbl.textContent = title;
      card.setAttribute("aria-label", title);
    }
    const bar = buildChatMetaBar({
      lane: str(st.lane),
      laneId: str(st.laneId),
      provider: str(st.provider),
      model: str(st.model) ?? str(st.modelId),
      reasoningEffort: str(st.reasoningEffort),
      fastMode: st.fastMode,
      access: str(st.access),
      phase: str(st.phase),
    }, scope, { showPhase: true, flushBottom: opts.flushBottom });
    if (bar) {
      metaSlot.replaceChildren(bar);
      metaSlot.hidden = false;
    }
    const link = safeLink(st.link);
    if (link && openBtnSlot) {
      openBtnSlot.replaceChildren(h("button", { cls: "btn sm ghost", type: "button", onclick: () => openLink(link) }, "Open ↗"));
      openBtnSlot.hidden = false;
    }
    reportSize();
  });
}

function formatMessageCount(shown: number, total: number, hasEarlier: boolean): string {
  if (total > shown) return `${shown} of ${total}`;
  if (hasEarlier) return `${shown}+ messages`;
  return plural(shown, "message");
}

export function viewChatRead(r: unknown, scope: Scope): HTMLElement {
  const read = (isObj(r) ? r : {}) as Partial<TranscriptRead>;
  const entries = rows<AgentChatTranscriptEntry>(read.entries);
  const sessionId = str(read.sessionId) ?? str(state.args.session);
  let total = num(read.totalEntries) ?? entries.length;
  const writable = !!(sessionId && canCallTools());
  const metaSlot = h("div", { hidden: "" });

  if (!entries.length) {
    const filtered = !!(state.args.since || state.args.final);
    const msg = filtered ? "No new messages" : "No messages yet";
    const openSlot = h("span", { hidden: "" });
    const act = writable
      ? h("button", {
          cls: "btn sm ghost", type: "button",
          onclick: () => drill("chat_read", scoped(scope, { session: sessionId }), "chat"),
        }, filtered ? "Show recent" : "Refresh")
      : null;
    const body = h("div", null,
      metaSlot,
      h("div", { cls: "empty-note" }, h("span", { cls: "grow" }, msg), act, openSlot));
    const card = frame(scope, state.title || "Chat", null, body);
    hydrateChatCard(card, metaSlot, openSlot, sessionId, scope);
    return card;
  }

  let cursor: number | null = num(read.nextCursor);
  let hasEarlier = read.truncated === true || cursor !== null;
  const seen = new Set(entries.map(entryKey));
  let shownCount = entries.length;

  const tx = h("div", { cls: "tx", role: "log", "aria-label": "Transcript", tabindex: "0", "data-expanded": "false" });
  const earlierBtn: HTMLButtonElement | null = hasEarlier && writable
    ? h("button", { cls: "btn sm ghost tx-earlier", type: "button" }, "Load earlier messages")
    : null;
  if (earlierBtn) tx.appendChild(earlierBtn);
  else if (hasEarlier) tx.appendChild(h("div", { cls: "eyebrow", style: "text-align:center" }, "Earlier messages not shown"));

  const msgBox = h("div", { style: "display:flex;flex-direction:column;gap:12px" });
  for (const e of entries) msgBox.appendChild(entryNode(e));
  tx.appendChild(msgBox);

  const updateFades = () => syncScrollFades(tx);
  tx.addEventListener("scroll", updateFades, { passive: true });

  let cardRef: HTMLElement | null = null;
  const syncCount = () => {
    const el = cardRef?.querySelector(".head .count");
    if (el) el.textContent = formatMessageCount(shownCount, total, hasEarlier);
  };

  const fetchPage = async (beforeVal: number): Promise<Partial<TranscriptRead>> => {
    const res = await callTool("chat_read", scoped(scope, { session: sessionId, before: beforeVal, limit: Math.max(shownCount, 20) }));
    if (!res || res.isError) throw new Error(resultText(res) || "Could not load earlier messages.");
    const env = isObj(res.structuredContent) ? res.structuredContent : {};
    return (isObj(env.result) ? env.result : {}) as Partial<TranscriptRead>;
  };

  if (earlierBtn && sessionId) {
    earlierBtn.addEventListener("click", () => {
      earlierBtn.disabled = true;
      earlierBtn.textContent = "Loading…";
      const prevHeight = tx.scrollHeight;
      (async () => {
        // Default chat_read omits nextCursor; before: 0 returns the newest page + nextCursor.
        // If all entries from before: 0 are already shown, immediately chain to nextCursor.
        let page = await fetchPage(cursor ?? 0);
        let fresh = rows<AgentChatTranscriptEntry>(page.entries).filter((e) => !seen.has(entryKey(e)));
        let nextCur = num(page.nextCursor);
        if (!fresh.length && cursor === null && nextCur !== null) {
          page = await fetchPage(nextCur);
          fresh = rows<AgentChatTranscriptEntry>(page.entries).filter((e) => !seen.has(entryKey(e)));
          nextCur = num(page.nextCursor);
        }
        const frag = document.createDocumentFragment();
        for (const e of fresh) {
          seen.add(entryKey(e));
          frag.appendChild(entryNode(e));
        }
        if (fresh.length) {
          msgBox.insertBefore(frag, msgBox.firstChild);
          shownCount += fresh.length;
        }
        cursor = nextCur;
        hasEarlier = cursor !== null && fresh.length > 0;
        if (!hasEarlier) earlierBtn.remove();
        else { earlierBtn.disabled = false; earlierBtn.textContent = "Load earlier messages"; }
        syncCount();
        tx.scrollTop += tx.scrollHeight - prevHeight;
        updateFades();
        reportSize();
      })().catch(() => {
        earlierBtn.disabled = false;
        earlierBtn.textContent = "Try loading earlier again";
      });
    });
  }

  const expandBtn = h("button", { cls: "btn sm ghost", type: "button", hidden: "" }, "Expand");
  expandBtn.addEventListener("click", () => {
    const next = tx.dataset.expanded !== "true";
    tx.dataset.expanded = String(next);
    expandBtn.textContent = next ? "Compact" : "Expand";
    requestAnimationFrame(() => { updateFades(); reportSize(); });
  });

  const openSlot = h("span", { hidden: "" });
  const foot = h("div", { cls: "foot" }, expandBtn);
  const replyWrap = h("div", { cls: "reply-bar", hidden: "" });
  const live = h("div", { cls: "small", "aria-live": "polite" });

  if (writable && sessionId) {
    const replyToggle = h("button", { cls: "btn sm ghost", type: "button" }, "Reply");
    const refreshBtn = h("button", { cls: "btn sm ghost", type: "button", title: "Refresh messages" }, "Refresh");
    refreshBtn.addEventListener("click", () => {
      refreshBtn.disabled = true;
      refreshBtn.textContent = "Refreshing…";
      if (cardRef) hydrateChatCard(cardRef, metaSlot, openSlot, sessionId, scope, { force: true });
      callTool("chat_read", scoped(scope, { session: sessionId })).then((res) => {
        if (!res || res.isError) throw new Error("Refresh failed");
        const env = isObj(res.structuredContent) ? res.structuredContent : {};
        const fresh = (isObj(env.result) ? env.result : {}) as Partial<TranscriptRead>;
        const freshEntries = rows<AgentChatTranscriptEntry>(fresh.entries);
        if (freshEntries.length) {
          seen.clear();
          msgBox.textContent = "";
          for (const e of freshEntries) {
            seen.add(entryKey(e));
            msgBox.appendChild(entryNode(e));
          }
          shownCount = freshEntries.length;
          total = num(fresh.totalEntries) ?? shownCount;
          cursor = num(fresh.nextCursor);
          hasEarlier = fresh.truncated === true || cursor !== null;
          syncCount();
          requestAnimationFrame(() => { tx.scrollTop = tx.scrollHeight; updateFades(); reportSize(); });
        }
        refreshBtn.disabled = false;
        refreshBtn.textContent = "Refresh";
      }).catch(() => {
        refreshBtn.disabled = false;
        refreshBtn.textContent = "Refresh";
      });
    });

    const inp = h("input", { cls: "input", type: "text", placeholder: "Send a message…", "aria-label": "Send a message" });
    const sendBtn = h("button", { cls: "btn primary", type: "button" }, "Send");
    const doSend = () => {
      const text = inp.value.trim();
      if (!text) return;
      inp.disabled = true;
      sendBtn.disabled = true;
      sendBtn.textContent = "Sending…";
      live.textContent = "";
      callTool("chat_send", scoped(scope, { session: sessionId, text })).then((res) => {
        if (!res || res.isError) throw new Error(resultText(res) || "Could not send.");
        const localEntry = { role: "user", text } as AgentChatTranscriptEntry;
        seen.add(entryKey(localEntry));
        msgBox.appendChild(h("div", { cls: "u" }, text));
        shownCount += 1;
        total = Math.max(total + 1, shownCount);
        syncCount();
        inp.value = "";
        inp.disabled = false;
        sendBtn.disabled = false;
        sendBtn.textContent = "Send";
        replyWrap.hidden = true;
        requestAnimationFrame(() => { tx.scrollTop = tx.scrollHeight; updateFades(); reportSize(); });
      }).catch((e: unknown) => {
        inp.disabled = false;
        sendBtn.disabled = false;
        sendBtn.textContent = "Send";
        live.className = "err";
        live.textContent = e instanceof Error ? e.message : "Could not send.";
        reportSize();
      });
    };
    sendBtn.addEventListener("click", doSend);
    inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); doSend(); } });
    replyWrap.append(inp, sendBtn);
    replyToggle.addEventListener("click", () => {
      replyWrap.hidden = !replyWrap.hidden;
      if (!replyWrap.hidden) inp.focus();
      reportSize();
    });
    foot.append(h("span", { cls: "foot-spacer" }), refreshBtn, replyToggle, openSlot, replyWrap, live);
  }

  const wrap = h("div", { cls: "tx-wrap" }, metaSlot, tx, foot);
  const countLabel = formatMessageCount(shownCount, total, hasEarlier);
  const card = frame(scope, state.title || "Chat", countLabel, wrap);
  cardRef = card;
  hydrateChatCard(card, metaSlot, openSlot, sessionId, scope);

  requestAnimationFrame(() => {
    const overflows = tx.scrollHeight > tx.clientHeight + 12;
    expandBtn.hidden = !overflows;
    const last = msgBox.lastElementChild as HTMLElement | null;
    if (overflows && last && last.offsetHeight < tx.clientHeight - 16) {
      tx.scrollTop = tx.scrollHeight;
    } else if (overflows && last) {
      tx.scrollTop = Math.max(0, last.offsetTop - 10);
    }
    updateFades();
    if (!overflows && !writable) foot.hidden = true;
    reportSize();
  });
  return card;
}

/* ---------- Live Run Tracker (chat_status & chat_wait) ---------- */

function formatElapsed(ms: number | null): string {
  if (ms === null || ms < 1000) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

function phaseMeta(phase: string): { tone: string; label: string; active: boolean } {
  if (phase === "running" || phase === "waiting") return { tone: "info", label: "Working", active: true };
  if (phase === "blocked" || phase === "waiting_on_user") return { tone: "warn", label: "Needs you", active: false };
  if (phase === "idle" || phase === "done") return { tone: "ok", label: "Done", active: false };
  if (phase === "failed" || phase === "error") return { tone: "crit", label: "Failed", active: false };
  return { tone: "", label: phase ? capitalize(phase.replace(/_/g, " ")) : "Status", active: false };
}

function toolDetailText(v: ChatStatusResult["currentTool"]): string | null {
  if (typeof v === "string") return str(v);
  if (isObj(v)) {
    const name = str(v.name);
    const detail = str(v.detail);
    return name && detail ? `${name} · ${detail}` : name ?? detail;
  }
  return null;
}

function askDetailText(v: ChatStatusResult["ask"]): string | null {
  if (typeof v === "string") return str(v);
  if (isObj(v)) return str(v.title) ?? str(v.description);
  return null;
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

function renderRunTracker(scope: Scope, initial: TrackerData): HTMLElement {
  const metaSlot = h("div");
  const dot = h("span", { cls: "dot big" });
  const stateEl = h("span", { cls: "tracker-state" });
  const detailEl = h("span", { cls: "tracker-sub grow" });
  const elapsedEl = h("span", { cls: "small dim num" }, initial.elapsed);
  const acts = h("div", { cls: "tracker-acts" });
  const steerWrap = h("div", { cls: "reply-bar", hidden: "" });
  const live = h("div", { cls: "small", "aria-live": "polite" });

  let cur = { ...initial };
  const writable = !!(cur.sessionId && canCallTools());
  let cardEl: HTMLElement | null = null;

  const paint = () => {
    const meta = phaseMeta(cur.phase);
    dot.setAttribute("data-s", meta.tone);
    dot.className = "dot big" + (meta.active ? " pulse" : "");
    stateEl.textContent = meta.label;
    detailEl.textContent = cur.detail ?? "";
    elapsedEl.textContent = cur.elapsed;

    const bar = buildChatMetaBar(cur.meta, scope);
    if (bar) { metaSlot.replaceChildren(bar); metaSlot.hidden = false; }
    else { metaSlot.textContent = ""; metaSlot.hidden = true; }
    if (cardEl && cur.title) {
      const lbl = cardEl.querySelector(".head .lbl");
      if (lbl) lbl.textContent = cur.title;
    }

    acts.textContent = "";
    if (writable && cur.sessionId) {
      if (cur.phase === "blocked" || cur.phase === "waiting_on_user") {
        acts.appendChild(h("button", {
          cls: "btn sm primary", type: "button",
          onclick: () => drill("inbox", scoped(scope, {}), "inbox"),
        }, "Answer"));
      }
      if (cur.phase === "idle" || cur.phase === "done") {
        acts.appendChild(h("button", {
          cls: "btn sm primary", type: "button",
          onclick: () => drill("chat_read", scoped(scope, { session: cur.sessionId }), "chat", cur.title ?? undefined),
        }, "Read"));
      }
      const refBtn = h("button", { cls: "btn sm", type: "button" }, "Refresh");
      refBtn.addEventListener("click", () => {
        refBtn.disabled = true;
        refBtn.textContent = "Checking…";
        invalidateChatMeta(cur.sessionId!, scope);
        callTool("chat_status", scoped(scope, { session: cur.sessionId })).then((res) => {
          if (!res || res.isError) throw new Error(resultText(res) || "Could not refresh.");
          const env = isObj(res.structuredContent) ? res.structuredContent : {};
          const st = (isObj(env.result) ? env.result : {}) as Partial<ChatStatusResult>;
          if (cur.sessionId) seedChatMeta(cur.sessionId, scope, st);
          cur = statusToTracker(st, cur);
          live.textContent = "";
          paint();
          reportSize();
        }).catch((e: unknown) => {
          refBtn.disabled = false;
          refBtn.textContent = "Refresh";
          live.className = "err";
          live.textContent = e instanceof Error ? e.message : "Could not refresh.";
          reportSize();
        });
      });
      acts.appendChild(refBtn);

      if (meta.active) {
        const steerBtn = h("button", { cls: "btn sm", type: "button" }, "Steer");
        steerBtn.addEventListener("click", () => {
          steerWrap.hidden = !steerWrap.hidden;
          if (!steerWrap.hidden) steerWrap.querySelector("input")?.focus();
          reportSize();
        });
        const stopBtn = h("button", { cls: "btn sm", type: "button", "data-t": "crit" }, "Stop");
        stopBtn.addEventListener("click", () => {
          stopBtn.disabled = true;
          stopBtn.textContent = "Stopping…";
          callTool("chat_interrupt", scoped(scope, { session: cur.sessionId })).then((res) => {
            if (!res || res.isError) throw new Error(resultText(res) || "Could not stop.");
            cur = { ...cur, phase: "idle", detail: "Stopped" };
            paint();
            reportSize();
          }).catch((e: unknown) => {
            stopBtn.disabled = false;
            stopBtn.textContent = "Stop";
            live.className = "err";
            live.textContent = e instanceof Error ? e.message : "Could not stop.";
            reportSize();
          });
        });
        acts.append(steerBtn, stopBtn);
      }
      if (cur.phase !== "idle" && cur.phase !== "done") {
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

  if (writable && cur.sessionId) {
    const inp = h("input", { cls: "input", type: "text", placeholder: "Steer this run…", "aria-label": "Steer this run" });
    const go = h("button", { cls: "btn primary", type: "button" }, "Send");
    const sendSteer = () => {
      const text = inp.value.trim();
      if (!text || !cur.sessionId) return;
      inp.disabled = true;
      go.disabled = true;
      go.textContent = "Sending…";
      callTool("chat_send", scoped(scope, { session: cur.sessionId, text })).then((res) => {
        if (!res || res.isError) throw new Error(resultText(res) || "Could not send.");
        inp.value = "";
        inp.disabled = false;
        go.disabled = false;
        go.textContent = "Send";
        steerWrap.hidden = true;
        live.className = "small dim";
        live.textContent = "Sent · " + text;
        reportSize();
      }).catch((e: unknown) => {
        inp.disabled = false;
        go.disabled = false;
        go.textContent = "Send";
        live.className = "err";
        live.textContent = e instanceof Error ? e.message : "Could not send.";
        reportSize();
      });
    };
    go.addEventListener("click", sendSteer);
    inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); sendSteer(); } });
    steerWrap.append(inp, go);
  }

  paint();
  const body = h("div", null,
    metaSlot,
    h("div", { cls: "tracker" },
      h("div", { cls: "tracker-top" }, dot, stateEl, detailEl, elapsedEl),
      acts,
      steerWrap,
      live));
  cardEl = frame(scope, cur.title || "Chat", null, body);
  return cardEl;
}

function statusToTracker(st: Partial<ChatStatusResult>, prev?: TrackerData): TrackerData {
  const subs = Array.isArray(st.subagents) && st.subagents.length ? ` (${plural(st.subagents.length, "subagent")})` : "";
  const tool = toolDetailText(st.currentTool);
  const elsewhere = isObj(st.ownedElsewhere) ? (str(st.ownedElsewhere.machineName) ?? str(st.ownedElsewhere.deviceName)) : null;
  const cli = isObj(st.cliSession) && str(st.cliSession.status) && st.cliSession.status !== "running"
    ? `CLI ${st.cliSession.status}${num(st.cliSession.exitCode) !== null ? ` (exit ${st.cliSession.exitCode})` : ""}`
    : null;
  const limited = isObj(st.usageLimitResume) && str(st.usageLimitResume.status) ? "Paused · usage limit" : null;
  const detail = askDetailText(st.ask)
    ?? (elsewhere ? `Running on ${elsewhere}` : null)
    ?? limited
    ?? cli
    ?? (tool ? tool + subs : subs ? subs.trim() : null);
  return {
    sessionId: str(st.sessionId) ?? prev?.sessionId ?? str(state.args.session),
    title: str(st.title) ?? prev?.title ?? null,
    phase: str(st.phase) ?? prev?.phase ?? "unknown",
    detail,
    elapsed: formatElapsed(num(st.turnElapsedMs)),
    link: safeLink(st.link) ?? prev?.link ?? null,
    meta: {
      lane: str(st.lane) ?? prev?.meta.lane ?? null,
      laneId: str(st.laneId) ?? prev?.meta.laneId ?? null,
      provider: str(st.provider) ?? prev?.meta.provider ?? null,
      model: str(st.model) ?? str(st.modelId) ?? prev?.meta.model ?? null,
      reasoningEffort: str(st.reasoningEffort) ?? prev?.meta.reasoningEffort ?? null,
      fastMode: st.fastMode ?? prev?.meta.fastMode ?? null,
      access: str(st.access) ?? prev?.meta.access ?? null,
    },
  };
}

export function viewChatStatus(r: unknown, scope: Scope): HTMLElement {
  const st = (isObj(r) ? r : {}) as Partial<ChatStatusResult>;
  const sid = str(st.sessionId) ?? str(state.args.session);
  if (sid) seedChatMeta(sid, scope, st);
  return renderRunTracker(scope, statusToTracker(st));
}

export function viewChatWait(r: unknown, scope: Scope): HTMLElement {
  const w = (isObj(r) ? r : {}) as Partial<ChatWaitResult>;
  const summary = isObj(w.summary) ? w.summary : null;
  const sid = str(w.sessionId) ?? str(state.args.session);
  let phase = "running";
  if (w.ok === true) phase = "idle";
  else if (w.error === "waiting_on_user" || summary?.awaitingInput === true) phase = "blocked";
  else if (w.error === "session_not_found") phase = "waiting";
  else if (w.waitAgain === true || w.error === "timed_out") phase = "running";
  const detail = w.error === "session_not_found"
    ? "Setting up…"
    : str(summary?.lastOutputPreview) ?? (w.waitAgain ? "Still working" : null);
  const card = renderRunTracker(scope, {
    sessionId: sid,
    title: str(summary?.title),
    phase,
    detail,
    elapsed: formatElapsed(num(w.elapsedMs)),
    link: safeLink(w.link),
    meta: {
      laneId: str(summary?.laneId),
      provider: str(summary?.provider),
      model: str(summary?.model),
      reasoningEffort: str(summary?.reasoningEffort),
    },
  });
  // Hydrate thinking effort, permissions & full title if summary omitted them.
  if (sid && !str(summary?.reasoningEffort) && w.error !== "session_not_found") {
    const slot = card.querySelector(".meta-bar")?.parentElement ?? card.children[1]?.firstElementChild as HTMLElement | null;
    if (slot) hydrateChatCard(card, slot, null, sid, scope);
  }
  return card;
}
