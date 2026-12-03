/** proof_review: renders screenshots and video keyframe sheets inline with paging, switching and feedback. */
import { h, isObj, num, rel, rows, safeLink, str } from "./dom";
import { drill, emptyFrame, frame, scoped, state } from "./frame";
import { callTool, canCallTools, openLink, reportSize, resultText } from "./host";
import type { ProofFrame, ProofOther, ProofReviewResult, Scope } from "./types";

const SAFE_IMAGE_MIME = /^image\/(png|jpeg|jpg|webp|gif)$/i;
const SAFE_BASE64 = /^[A-Za-z0-9+/=\s]+$/;

function extractImageSrc(): string | null {
  const blocks = state.result && Array.isArray(state.result.content) ? state.result.content : [];
  for (const b of blocks) {
    if (
      b && b.type === "image"
      && typeof b.data === "string" && b.data.length > 0 && SAFE_BASE64.test(b.data)
      && typeof b.mimeType === "string" && SAFE_IMAGE_MIME.test(b.mimeType)
    ) {
      return `data:${b.mimeType};base64,${b.data.replace(/\s+/g, "")}`;
    }
  }
  return null;
}

function fmtDur(sec: number | null): string {
  if (sec === null || sec < 0) return "";
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m ? `${m}:${String(rem).padStart(2, "0")}` : `${s}s`;
}

export function viewProofReview(r: unknown, scope: Scope): HTMLElement {
  const p = (isObj(r) ? r : {}) as Partial<ProofReviewResult>;
  const imgSrc = extractImageSrc();
  const errNote = str(p.sheetError) ?? str(p.cropError);
  const title = str(p.title) ?? str(p.caption) ?? (p.media === "video" ? "Recording" : "Proof");
  const other = rows<ProofOther>(p.otherProof);
  const frames = rows<ProofFrame>(p.frames).filter((f) => str(f.step));
  const findings = Array.isArray(p.findings)
    ? p.findings.map((x) => str(x)).filter((x): x is string => !!x)
    : str(p.findings) ? [str(p.findings)!] : [];
  const page = num(p.page);
  const pages = num(p.pages);
  const dur = fmtDur(num(p.durationSeconds));
  const link = safeLink(p.link);
  const sessionId = str(p.chatSessionId) ?? str(state.args.session);
  const artifactId = str(p.artifactId) ?? str(state.args.proof);
  const canAct = canCallTools();

  if (!imgSrc && !errNote && !findings.length) {
    return emptyFrame(scope, "Proof", "No capture available");
  }

  const body = h("div", { cls: "proof" });

  if (imgSrc) {
    const img = h("img", { src: imgSrc, alt: title });
    const stage = h("div", { cls: "proof-stage", "data-zoom": "false", title: "Click to toggle full size" }, img);
    stage.addEventListener("click", () => {
      const zoomed = stage.dataset.zoom !== "true";
      stage.dataset.zoom = String(zoomed);
      reportSize();
    });
    img.addEventListener("load", () => reportSize());
    body.appendChild(stage);
  } else if (errNote) {
    body.appendChild(h("div", { cls: "small dim" }, errNote));
  }

  const metaBits: Array<Node | string | null> = [];
  if (str(p.caption) && str(p.caption) !== title) metaBits.push(h("span", null, str(p.caption)!));
  if (p.media === "video" && dur) metaBits.push(h("span", { cls: "tag" }, "video · " + dur));
  else if (p.width && p.height) metaBits.push(h("span", { cls: "mono small dim" }, `${p.width}×${p.height}`));
  if (p.createdAt) metaBits.push(h("span", { cls: "small dim" }, rel(p.createdAt)));
  if (metaBits.length) body.appendChild(h("div", { cls: "proof-meta" }, metaBits));

  if (frames.length) {
    const stepPills = h("div", { cls: "proof-pills" });
    for (const f of frames.slice(0, 6)) {
      const t = num(f.t) !== null ? fmtDur(num(f.t)) + " " : "";
      stepPills.appendChild(h("span", { cls: "chip" }, t + (str(f.step) ?? "")));
    }
    body.appendChild(stepPills);
  }

  if (findings.length) {
    const ul = h("ul", { cls: "proof-findings" });
    for (const f of findings) ul.appendChild(h("li", null, f));
    body.appendChild(ul);
  }

  if (canAct && ((pages && pages > 1 && page) || other.length)) {
    const pills = h("div", { cls: "proof-pills" });
    if (pages && pages > 1 && page && (artifactId || sessionId)) {
      const target = artifactId ? { proof: artifactId } : { session: sessionId };
      if (page > 1) {
        pills.appendChild(h("button", {
          cls: "btn sm", type: "button",
          onclick: () => drill("proof_review", scoped(scope, { ...target, page: page - 1 }), "proof"),
        }, "‹ Prev"));
      }
      pills.appendChild(h("span", { cls: "chip mono" }, `${page} / ${pages}`));
      if (page < pages) {
        pills.appendChild(h("button", {
          cls: "btn sm", type: "button",
          onclick: () => drill("proof_review", scoped(scope, { ...target, page: page + 1 }), "proof"),
        }, "Next ›"));
      }
    }
    for (const o of other.slice(0, 5)) {
      if (!o.id) continue;
      pills.appendChild(h("button", {
        cls: "btn sm ghost", type: "button",
        onclick: () => drill("proof_review", scoped(scope, { proof: o.id }), "proof"),
      }, str(o.title) ?? (o.kind === "video" ? "Video" : "Capture")));
    }
    body.appendChild(pills);
  }

  const foot = h("div", { cls: "foot" });
  const feedbackWrap = h("div", { cls: "reply-bar", hidden: "" });
  const live = h("div", { cls: "small", "aria-live": "polite" });

  if (canAct && sessionId) {
    const okBtn = h("button", { cls: "btn sm primary", type: "button" }, "Looks good");
    const tweakBtn = h("button", { cls: "btn sm", type: "button" }, "Request tweak");
    const inp = h("input", { cls: "input", type: "text", placeholder: "Describe what to change…", "aria-label": "Feedback" });
    const go = h("button", { cls: "btn primary", type: "button" }, "Send");

    const setBusy = (busy: boolean, activeBtn?: HTMLButtonElement) => {
      okBtn.disabled = busy;
      tweakBtn.disabled = busy;
      inp.disabled = busy;
      go.disabled = busy;
      if (busy && activeBtn) activeBtn.textContent = "Sending…";
      else {
        okBtn.textContent = "Looks good";
        tweakBtn.textContent = "Request tweak";
        go.textContent = "Send";
      }
    };

    const sendNote = (text: string, activeBtn: HTMLButtonElement, doneText: string) => {
      setBusy(true, activeBtn);
      live.textContent = "";
      live.style.color = "";
      callTool("chat_send", scoped(scope, { session: sessionId, text })).then((res) => {
        if (!res || res.isError) throw new Error(resultText(res) || "Could not send.");
        feedbackWrap.hidden = true;
        inp.value = "";
        live.className = "small";
        live.style.color = "var(--ok)";
        live.textContent = doneText;
        setBusy(false);
        reportSize();
      }).catch((e: unknown) => {
        setBusy(false);
        live.className = "err";
        live.textContent = e instanceof Error ? e.message : "Could not send.";
        reportSize();
      });
    };

    okBtn.addEventListener("click", () => sendNote("Looks good — approved.", okBtn, "Sent · Approved"));
    const submitTweak = () => {
      const v = inp.value.trim();
      if (!v) return;
      sendNote(v, go, "Sent · " + v);
    };
    go.addEventListener("click", submitTweak);
    inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submitTweak(); } });
    feedbackWrap.append(inp, go);

    tweakBtn.addEventListener("click", () => {
      feedbackWrap.hidden = !feedbackWrap.hidden;
      if (!feedbackWrap.hidden) inp.focus();
      reportSize();
    });
    foot.append(okBtn, tweakBtn);
  }

  if (link) {
    foot.append(h("span", { cls: "foot-spacer" }),
      h("button", { cls: "btn sm ghost", type: "button", onclick: () => openLink(link) }, p.media === "video" ? "Watch in DAEX ↗" : "Open ↗"));
  }
  if (feedbackWrap.childNodes.length) foot.append(feedbackWrap, live);

  const wrap = h("div", null, body, foot.childNodes.length ? foot : null);
  return frame(scope, title, null, wrap);
}
