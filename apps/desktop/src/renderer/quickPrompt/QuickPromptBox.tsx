import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { ArrowUp, CheckCircle, Paperclip, ShieldWarning, Sparkle, WarningCircle, X } from "@phosphor-icons/react";
import { LEGACY_MAX_CHAT_ATTACHMENT_BYTES } from "../../shared/chatAttachmentLimits";
import {
  QUICK_PROMPT_MAX_FILES,
  type QuickPromptContext,
  type QuickPromptError,
  type QuickPromptFile,
  type QuickPromptSent,
  type QuickPromptTarget,
} from "../../shared/quickPrompt";
import { BRAND } from "../../shared/brand";
import { StatusChip, StatusStrip, type StatusChipAction } from "../components/ui/notice/StatusChip";
import { quickPromptBridge } from "./quickPromptBridge";

/** The "Sent" row stays this long, then the box hides (sooner on a click elsewhere). */
const SENT_ROW_MS = 4_000;

type Phase =
  | { kind: "editing" }
  | { kind: "sending"; requestId: string | null }
  | { kind: "sent"; sent: QuickPromptSent }
  | { kind: "failed"; error: QuickPromptError };

/** Stage 1 writes to the CTO only (`QuickPromptTarget`). */
const TARGET: QuickPromptTarget = { kind: "cto" };

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : "";
      resolve(value.slice(value.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * The quick prompt box: a target chip, the message, files, and send. The send
 * itself happens in a project window (main relays it); this page only shows
 * where the message goes and what happened to it.
 */
export function QuickPromptBox({ onShown }: { onShown: () => void }) {
  const bridge = quickPromptBridge();
  const rootRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<QuickPromptFile[]>([]);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [context, setContext] = useState<QuickPromptContext | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const refreshContext = useCallback(() => {
    if (!bridge) return;
    void bridge.getContext().then(setContext, () => setContext(null));
  }, [bridge]);

  const focusText = useCallback(() => {
    const element = textRef.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  // Each time the box comes on screen: the theme may have changed, the
  // project in front may be another one, and a finished send is done.
  useEffect(() => {
    if (!bridge) return;
    const shown = () => {
      onShown();
      refreshContext();
      setPhase((current) => (current.kind === "sent" ? { kind: "editing" } : current));
      focusText();
    };
    shown();
    return bridge.onShown(shown);
  }, [bridge, focusText, onShown, refreshContext]);

  useEffect(() => {
    if (!bridge) return;
    return bridge.onResult(({ requestId, result }) => {
      const current = phaseRef.current;
      if (current.kind !== "sending" || (current.requestId && current.requestId !== requestId)) return;
      if (result.ok) {
        setText("");
        setFiles([]);
        setFileNote(null);
        setPhase({ kind: "sent", sent: result.sent });
      } else {
        setPhase({ kind: "failed", error: result.error });
        focusText();
      }
    });
  }, [bridge, focusText]);

  // The "Sent" row: up to four seconds, then out of the way.
  useEffect(() => {
    if (phase.kind !== "sent" || !bridge) return;
    const timer = window.setTimeout(() => bridge.hide(), SENT_ROW_MS);
    return () => window.clearTimeout(timer);
  }, [bridge, phase]);

  // The window is as tall as what it shows.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !bridge || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => bridge.fit(Math.ceil(root.getBoundingClientRect().height)));
    observer.observe(root);
    return () => observer.disconnect();
  }, [bridge]);

  const addFiles = useCallback(async (incoming: File[]) => {
    const room = QUICK_PROMPT_MAX_FILES - files.length;
    const accepted: QuickPromptFile[] = [];
    let note: string | null = null;
    for (const file of incoming) {
      if (accepted.length >= room) {
        note = `Only ${QUICK_PROMPT_MAX_FILES} files can go with one message.`;
        break;
      }
      if (file.size > LEGACY_MAX_CHAT_ATTACHMENT_BYTES) {
        note = `${file.name || "That file"} is larger than 10 MB.`;
        continue;
      }
      try {
        accepted.push({ name: file.name || "pasted-image.png", mimeType: file.type, dataBase64: await readAsBase64(file), size: file.size });
      } catch {
        note = `${file.name || "That file"} couldn't be read.`;
      }
    }
    if (accepted.length) setFiles((current) => [...current, ...accepted].slice(0, QUICK_PROMPT_MAX_FILES));
    setFileNote(note);
  }, [files.length]);

  const pickFiles = useCallback(async () => {
    if (!bridge) return;
    const picked = await bridge.pickFiles().catch(() => ({ files: [], refused: "Those files couldn't be read." }));
    if (picked.files.length) setFiles((current) => [...current, ...picked.files].slice(0, QUICK_PROMPT_MAX_FILES));
    setFileNote(picked.refused);
    focusText();
  }, [bridge, focusText]);

  const send = useCallback(async () => {
    if (!bridge || phaseRef.current.kind === "sending") return;
    if (!text.trim() && files.length === 0) return;
    setPhase({ kind: "sending", requestId: null });
    try {
      const { requestId } = await bridge.submit({ target: TARGET, text, files });
      setPhase((current) => (current.kind === "sending" ? { kind: "sending", requestId } : current));
    } catch {
      setPhase({ kind: "failed", error: { kind: "send-failed", message: "The message didn't go out. Try again.", action: "retry" } });
    }
  }, [bridge, files, text]);

  const open = useCallback((sessionId: string | null) => {
    if (!bridge) return;
    void bridge.open({ target: TARGET, sessionId });
  }, [bridge]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      bridge?.hide();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(event.clipboardData.files ?? []);
    if (!pasted.length) return;
    event.preventDefault();
    void addFiles(pasted);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const dropped = Array.from(event.dataTransfer.files ?? []);
    if (!dropped.length) return;
    event.preventDefault();
    void addFiles(dropped);
  };

  // Escape and Enter still work once the text box is gone (the "Sent" row).
  useEffect(() => {
    if (phase.kind !== "sent") return;
    const sent = phase.sent;
    const onWindowKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") bridge?.hide();
      if (event.key === "Enter") open(sent.sessionId);
    };
    window.addEventListener("keydown", onWindowKey);
    return () => window.removeEventListener("keydown", onWindowKey);
  }, [bridge, open, phase]);

  if (!bridge) return null;

  if (phase.kind === "sent") {
    const where = phase.sent.machineName ? `${phase.sent.projectName} · on ${phase.sent.machineName}` : phase.sent.projectName;
    return (
      <div ref={rootRef} className="ade-qp-box" data-phase="sent">
        <div className="ade-qp-sent" role="status">
          <CheckCircle size={16} weight="fill" className="ade-qp-sent-icon" aria-hidden />
          <span className="ade-qp-sent-title">Sent to the CTO</span>
          <span className="ade-qp-sent-where">{where}</span>
          <button type="button" className="kit-btn" data-size="sm" onClick={() => open(phase.sent.sessionId)}>
            Open in {BRAND.NAME}
            <kbd className="kit-kbd" data-size="sm">↵</kbd>
          </button>
        </div>
      </div>
    );
  }

  const sending = phase.kind === "sending";
  const error = phase.kind === "failed" ? phase.error : !context ? null : context.ok ? null : context.error;
  const errorActions: StatusChipAction[] = [];
  if (error?.action === "retry" && phase.kind === "failed") errorActions.push({ label: "Try again", onClick: () => void send() });
  if (error?.action === "open-cto") errorActions.push({ label: "Open the CTO", onClick: () => open(null) });
  if (error?.action === "open-daex") errorActions.push({ label: `Open ${BRAND.NAME}`, onClick: () => open(null) });
  const where = context?.ok
    ? context.ctoMachineName ? `${context.projectName} · runs on ${context.ctoMachineName}` : context.projectName
    : null;
  const canSend = !sending && (text.trim().length > 0 || files.length > 0);

  return (
    <div
      ref={rootRef}
      className="ade-qp-box"
      data-phase={phase.kind}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={onDrop}
    >
      <div className="ade-qp-head">
        <span className="ade-qp-target" title="The message goes to this project's CTO.">
          <Sparkle size={12} weight="fill" aria-hidden />
          CTO
        </span>
        {where ? <span className="ade-qp-where">{where}</span> : null}
        <span className="ade-qp-spacer" />
        <span
          className="kit-tag"
          data-tone="warn"
          title="The CTO always works with full access on its own computer: it can run commands and change files without asking."
        >
          <ShieldWarning size={11} weight="fill" aria-hidden />
          Full auto
        </span>
      </div>
      <textarea
        ref={textRef}
        className="ade-qp-text"
        rows={2}
        value={text}
        placeholder="Ask the CTO…"
        aria-label="Message to the CTO"
        disabled={sending}
        onChange={(event) => {
          setText(event.target.value);
          if (phase.kind === "failed") setPhase({ kind: "editing" });
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      {files.length ? (
        <div className="ade-qp-files">
          {files.map((file, index) => (
            <span key={`${file.name}-${index}`} className="ade-qp-file">
              <Paperclip size={11} aria-hidden />
              <span className="ade-qp-file-name">{file.name}</span>
              <button
                type="button"
                className="ade-qp-file-remove"
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles((current) => current.filter((_, at) => at !== index))}
              >
                <X size={9} weight="bold" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {error || fileNote ? (
        <StatusStrip className="ade-qp-status">
          {error ? (
            <StatusChip
              tone={error.kind === "cto-not-ready" || error.kind === "project-opening" || error.kind === "cto-waking" ? "warning" : "error"}
              icon={<WarningCircle size={12} weight="fill" />}
              label={phase.kind === "failed" ? "Not sent" : "Can't send yet"}
              detail={error.message}
              tooltip={error.message}
              actions={errorActions}
            />
          ) : null}
          {fileNote ? (
            <StatusChip tone="warning" icon={<Paperclip size={12} />} label="Not attached" detail={fileNote} tooltip={fileNote} onDismiss={() => setFileNote(null)} />
          ) : null}
        </StatusStrip>
      ) : null}
      <div className="ade-qp-foot">
        <span className="ade-qp-hint">
          {sending ? "Sending…" : "Enter to send · Shift+Enter for a new line · Esc to close"}
        </span>
        <span className="ade-qp-spacer" />
        <button
          type="button"
          className="kit-icon-btn"
          title="Attach files"
          aria-label="Attach files"
          disabled={sending || files.length >= QUICK_PROMPT_MAX_FILES}
          onClick={() => void pickFiles()}
        >
          <Paperclip size={15} />
        </button>
        <button
          type="button"
          className="ade-qp-send"
          title="Send to the CTO"
          aria-label="Send to the CTO"
          disabled={!canSend}
          onClick={() => void send()}
        >
          <ArrowUp size={14} weight="bold" />
        </button>
      </div>
    </div>
  );
}
