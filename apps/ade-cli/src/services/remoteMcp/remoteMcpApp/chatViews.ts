/** `chat_list` and `chat_read`. */
import { buildChatMetaBar, fetchChatMeta, fillLaneNames, metaFrom, refreshChatMeta } from "./chatMeta";
import { createComposer } from "./composer";
import { capitalize, h, listButton, isObj, modelName, num, plural, providerColor, providerName, rel, rows, safeLink, str } from "./dom";
import { drill, emptyFrame, frame, listBody, scoped, setFrameTitle, state } from "./frame";
import { callResult, canCallTools, canWrite, openLink, reportSize } from "./host";
import { mdBlocks } from "./markdown";
import type { AgentChatTranscriptEntry, ChatRow, ChatStatusResult, Scope, TranscriptRead } from "./types";

const CHAT_STATUS_MAP: Record<string, [string, string]> = {
  active: ["info", "Working"],
  idle: ["ok", "Done"],
  ended: ["", "Ended"],
};

function chatStatus(status: unknown): [string, string] {
  const st = String(status ?? "").toLowerCase();
  return CHAT_STATUS_MAP[st] ?? ["", st ? capitalize(st) : ""];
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
  return frame(scope, "Chats", chats.length, listBody(items, 12, ""));
}

function entryKey(e: AgentChatTranscriptEntry): string {
  const id = str(e.messageId) ?? str(e.itemId);
  // Codex can assign commentary and the final reply the same messageId with distinct phases.
  if (id) return `id:${id}\u0000${str(e.phase) ?? ""}`;
  return `${e.role}|${str(e.timestamp) ?? ""}|${(str(e.displayText) ?? str(e.text) ?? "").slice(0, 120)}`;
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

function applyChatMeta(
  card: HTMLElement,
  metaSlot: HTMLElement,
  openSlot: HTMLElement | null,
  st: ChatStatusResult | null,
  scope: Scope,
): void {
  if (!st) return;
  const title = str(st.title);
  if (title) setFrameTitle(card, title);
  const bar = buildChatMetaBar(metaFrom(st), scope, { showPhase: true });
  if (bar) {
    metaSlot.replaceChildren(bar);
    metaSlot.hidden = false;
  }
  const link = safeLink(st.link);
  if (link && openSlot) {
    openSlot.replaceChildren(h("button", { cls: "btn sm ghost", type: "button", onclick: () => openLink(link) }, "Open ↗"));
    openSlot.hidden = false;
  }
  reportSize();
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
  const canRead = !!(sessionId && canCallTools());
  const writable = !!(sessionId && canWrite());
  const metaSlot = h("div", { hidden: "" });

  if (!entries.length) {
    const filtered = !!(state.args.since || state.args.final);
    const msg = filtered ? "No new messages" : "No messages yet";
    const openSlot = h("span", { hidden: "" });
    const act = canRead
      ? h("button", {
          cls: "btn sm ghost", type: "button",
          onclick: () => drill("chat_read", scoped(scope, { session: sessionId }), "chat"),
        }, filtered ? "Show recent" : "Refresh")
      : null;
    const body = h("div", null,
      metaSlot,
      h("div", { cls: "empty-note" }, h("span", { cls: "grow" }, msg), act, openSlot));
    const card = frame(scope, state.title || "Chat", null, body);
    if (canRead && sessionId) fetchChatMeta(sessionId, scope).then((st) => applyChatMeta(card, metaSlot, openSlot, st, scope));
    return card;
  }

  let cursor: number | null = num(read.nextCursor);
  let hasEarlier = read.truncated === true || cursor !== null;
  const seen = new Set(entries.map(entryKey));
  let shownCount = entries.length;
  let opSeq = 0;

  const tx = h("div", { cls: "tx", role: "log", "aria-label": "Transcript", tabindex: "0", "data-expanded": "false" });
  const earlierBtn: HTMLButtonElement | null = canRead
    ? h("button", { cls: "btn sm ghost tx-earlier", type: "button", hidden: !hasEarlier }, "Load earlier messages")
    : null;
  if (earlierBtn) tx.appendChild(earlierBtn);
  else if (hasEarlier) tx.appendChild(h("div", { cls: "eyebrow tx-note" }, "Earlier messages not shown"));

  const msgBox = h("div", { cls: "tx-msgs" });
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
    const res = await callResult<unknown>(
      "chat_read",
      scoped(scope, { session: sessionId, before: beforeVal, limit: Math.max(shownCount, 20) }),
      "Could not load earlier messages.",
    );
    return (isObj(res) ? res : {}) as Partial<TranscriptRead>;
  };

  let refreshBtn: HTMLButtonElement | null = null;
  const setReadBusy = (mode: "earlier" | "refresh" | null, earlierLabel = "Load earlier messages") => {
    const busy = mode !== null;
    if (earlierBtn) {
      earlierBtn.disabled = busy;
      earlierBtn.textContent = mode === "earlier" ? "Loading…" : earlierLabel;
    }
    if (refreshBtn) {
      refreshBtn.disabled = busy;
      refreshBtn.textContent = mode === "refresh" ? "Refreshing…" : "Refresh";
    }
  };

  if (earlierBtn && sessionId) {
    earlierBtn.addEventListener("click", () => {
      const mine = ++opSeq;
      setReadBusy("earlier");
      const prevHeight = tx.scrollHeight;
      (async () => {
        // Default chat_read omits nextCursor; `before: 0` returns the newest page + nextCursor.
        // Keep only entries strictly older than the first displayed entry so newly arrived replies never land at the top.
        let page = await fetchPage(cursor ?? 0);
        let pageEntries = rows<AgentChatTranscriptEntry>(page.entries);
        let nextCur = num(page.nextCursor);
        let older: AgentChatTranscriptEntry[];
        if (cursor === null) {
          const overlap = pageEntries.findIndex((e) => seen.has(entryKey(e)));
          if (overlap > 0) {
            older = pageEntries.slice(0, overlap);
          } else if (nextCur !== null) {
            page = await fetchPage(nextCur);
            pageEntries = rows<AgentChatTranscriptEntry>(page.entries);
            nextCur = num(page.nextCursor);
            const secondOverlap = pageEntries.findIndex((e) => seen.has(entryKey(e)));
            older = secondOverlap >= 0 ? pageEntries.slice(0, secondOverlap) : pageEntries;
          } else {
            older = [];
          }
        } else {
          const overlap = pageEntries.findIndex((e) => seen.has(entryKey(e)));
          older = overlap >= 0 ? pageEntries.slice(0, overlap) : pageEntries;
        }
        if (opSeq !== mine) return;
        const fresh = older.filter((e) => !seen.has(entryKey(e)));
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
        // Tool-only stretches can return 0 text entries while nextCursor still points to earlier messages.
        hasEarlier = cursor !== null;
        earlierBtn.hidden = !hasEarlier;
        setReadBusy(null);
        syncCount();
        tx.scrollTop += tx.scrollHeight - prevHeight;
        updateFades();
        reportSize();
      })().catch(() => {
        if (opSeq !== mine) return;
        setReadBusy(null, "Try loading earlier again");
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

  if (canRead && sessionId) {
    refreshBtn = h("button", { cls: "btn sm ghost", type: "button", title: "Refresh messages" }, "Refresh");
    refreshBtn.addEventListener("click", () => {
      const mine = ++opSeq;
      setReadBusy("refresh");
      refreshChatMeta(sessionId, scope).then((st) => {
        if (opSeq === mine && cardRef) applyChatMeta(cardRef, metaSlot, openSlot, st, scope);
      }).catch(() => { /* keep existing header metadata */ });
      callResult<unknown>("chat_read", scoped(scope, { session: sessionId }), "Refresh failed").then((res) => {
        if (opSeq !== mine) return;
        const fresh = (isObj(res) ? res : {}) as Partial<TranscriptRead>;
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
          if (earlierBtn) earlierBtn.hidden = !hasEarlier;
          syncCount();
          requestAnimationFrame(() => { tx.scrollTop = tx.scrollHeight; updateFades(); reportSize(); });
        }
        setReadBusy(null);
      }).catch(() => {
        if (opSeq !== mine) return;
        setReadBusy(null);
      });
    });

    const composer = writable
      ? createComposer({
          scope,
          sessionId,
          placeholder: "Send a message…",
          ariaLabel: "Send a message",
          onSent: (text) => {
            msgBox.appendChild(h("div", { cls: "u" }, text));
            shownCount += 1;
            total = Math.max(total + 1, shownCount);
            syncCount();
            requestAnimationFrame(() => { tx.scrollTop = tx.scrollHeight; updateFades(); reportSize(); });
          },
        })
      : null;

    foot.append(h("span", { cls: "foot-spacer" }), refreshBtn);
    if (composer) foot.append(h("button", { cls: "btn sm ghost", type: "button", onclick: composer.toggle }, "Reply"));
    foot.append(openSlot);
    if (composer) foot.append(composer.bar, composer.live);
  }

  const wrap = h("div", { cls: "tx-wrap" }, metaSlot, tx, foot);
  const countLabel = formatMessageCount(shownCount, total, hasEarlier);
  const card = frame(scope, state.title || "Chat", countLabel, wrap);
  cardRef = card;
  if (canRead && sessionId) fetchChatMeta(sessionId, scope).then((st) => applyChatMeta(card, metaSlot, openSlot, st, scope));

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
    if (!overflows && !canRead) foot.hidden = true;
    reportSize();
  });
  return card;
}
