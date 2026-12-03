/** Shared inline `chat_send` composer reused by Reply, Steer and Proof feedback. */
import { h } from "./dom";
import { scoped } from "./frame";
import { callTool, reportSize, resultText } from "./host";
import type { Scope } from "./types";

export type ComposerOpts = {
  scope: Scope;
  sessionId: string;
  placeholder: string;
  ariaLabel: string;
  onSent?: (text: string) => void;
  onBusyChange?: (busy: boolean) => void;
};

export type ComposerHandle = {
  bar: HTMLElement;
  live: HTMLElement;
  toggle: () => void;
  send: (text: string, doneMessage?: string, busyBtn?: HTMLButtonElement) => void;
};

export function createComposer(opts: ComposerOpts): ComposerHandle {
  const inp = h("input", { cls: "input", type: "text", placeholder: opts.placeholder, "aria-label": opts.ariaLabel });
  const go = h("button", { cls: "btn primary", type: "button" }, "Send");
  const bar = h("div", { cls: "reply-bar", hidden: "" }, inp, go);
  const live = h("div", { cls: "small", "aria-live": "polite" });

  let busy = false;
  const setBusy = (next: boolean, activeBtn?: HTMLButtonElement) => {
    busy = next;
    inp.disabled = next;
    go.disabled = next;
    opts.onBusyChange?.(next);
    if (next && activeBtn) activeBtn.textContent = "Sending…";
    else go.textContent = "Send";
  };

  const send = (text: string, doneMessage?: string, busyBtn?: HTMLButtonElement) => {
    if (busy) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    setBusy(true, busyBtn ?? go);
    live.textContent = "";
    live.className = "small";
    callTool("chat_send", scoped(opts.scope, { session: opts.sessionId, text: trimmed })).then((res) => {
      if (!res || res.isError) throw new Error(resultText(res) || "Could not send.");
      inp.value = "";
      bar.hidden = true;
      setBusy(false);
      if (doneMessage) {
        live.className = "small sent-ok";
        live.textContent = doneMessage;
      }
      opts.onSent?.(trimmed);
      reportSize();
    }).catch((e: unknown) => {
      setBusy(false);
      live.className = "err";
      live.textContent = e instanceof Error ? e.message : "Could not send.";
      reportSize();
    });
  };

  const submitInput = () => {
    const v = inp.value.trim();
    if (v) send(v, opts.onSent ? undefined : "Sent · " + v, go);
  };
  go.addEventListener("click", submitInput);
  inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submitInput(); } });

  return {
    bar,
    live,
    toggle: () => {
      bar.hidden = !bar.hidden;
      if (!bar.hidden) inp.focus();
      reportSize();
    },
    send,
  };
}
