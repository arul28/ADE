import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { ArrowUp, CheckCircle, Paperclip, ShieldWarning, Sparkle, WarningCircle, X } from "@phosphor-icons/react";
import { LEGACY_MAX_CHAT_ATTACHMENT_BYTES } from "../../shared/chatAttachmentLimits";
import {
  QUICK_PROMPT_COPY,
  QUICK_PROMPT_MAX_FILES,
  QUICK_PROMPT_MAX_TEXT_CHARS,
  createQuickPromptContextRequests,
  quickPromptBindingAfterResult,
  quickPromptBindingForSend,
  quickPromptDestination,
  quickPromptErrorTone,
  quickPromptMaySendAgain,
  quickPromptSendUnconfirmed,
  type QuickPromptContext,
  type QuickPromptDestination,
  type QuickPromptError,
  type QuickPromptFile,
  type QuickPromptSendBinding,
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
  | { kind: "sending"; requestId: string | null; clientSendId: string }
  | { kind: "sent"; sent: QuickPromptSent; projectKey: string | null }
  | { kind: "failed"; error: QuickPromptError };

/** Stage 1 writes to the CTO only (`QuickPromptTarget`). */
const TARGET: QuickPromptTarget = { kind: "cto" };

function newSendId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `quick-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Where the message goes, for the line above the text: a bound message names its own project. */
function whereLine(destination: QuickPromptDestination | null): string | null {
  if (!destination) return null;
  const project = destination.bound ? QUICK_PROMPT_COPY.boundDestination(destination.projectName) : destination.projectName;
  return destination.ctoMachineName ? `${project} · runs on ${destination.ctoMachineName}` : project;
}

/** The chip's label: what happened to this message, or why it can't go yet. */
function errorLabel(error: QuickPromptError, failedSend: boolean): string {
  if (!failedSend) return "Can't send yet";
  return quickPromptSendUnconfirmed(error.kind) ? "Couldn't confirm" : "Not sent";
}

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
  /**
   * One send id per message, bound to the project shown when it was first
   * sent: every retry of the same text and files carries both, so a send
   * that did land is not repeated and a retry never reaches another project.
   * A new one after "Sent" and after any edit (`quickPromptBindingAfterResult`).
   */
  const bindingRef = useRef<QuickPromptSendBinding | null>(null);
  // The same binding, for what the box shows (the ref is for callbacks).
  const [binding, setBindingState] = useState<QuickPromptSendBinding | null>(null);
  const setBinding = useCallback((next: QuickPromptSendBinding | null) => {
    bindingRef.current = next;
    setBindingState(next);
  }, []);
  /** Only the latest context request's answer is shown (`createQuickPromptContextRequests`). */
  const contextRequestsRef = useRef(createQuickPromptContextRequests());
  /**
   * A message that may already have reached the CTO as a steer (or nobody can
   * tell) is never submitted again, by any route, from any window: its error
   * comes back instead, until an edit makes it a new message.
   */
  const lockedRef = useRef<{ clientSendId: string; error: QuickPromptError } | null>(null);
  const forgetSendId = useCallback(() => {
    setBinding(null);
    lockedRef.current = null;
  }, [setBinding]);

  const refreshContext = useCallback(() => {
    if (!bridge) return;
    const request = contextRequestsRef.current.begin();
    // The last project's name never shows while the new answer is on its way.
    setContext(null);
    const show = (next: QuickPromptContext) => {
      if (contextRequestsRef.current.isCurrent(request)) setContext(next);
    };
    void bridge.getContext().then(show, () => show({
      ok: false,
      error: { kind: "context-failed", message: QUICK_PROMPT_COPY.contextFailed },
    }));
  }, [bridge]);

  const focusText = useCallback(() => {
    const element = textRef.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);
  // Focus once the change that asked for it has rendered: the text box may not
  // exist yet (after "Sent") or may still be disabled (after a failed send).
  const [focusAsks, setFocusAsks] = useState(0);
  const askFocus = useCallback(() => setFocusAsks((count) => count + 1), []);
  useEffect(() => {
    if (focusAsks) focusText();
  }, [focusAsks, focusText]);
  /** Pasted or dropped files still being read: nothing is sent until they are in. */
  const [reading, setReading] = useState(0);

  // Each time the box comes on screen: the theme may have changed, the
  // project in front may be another one, and a finished send is done.
  useEffect(() => {
    if (!bridge) return;
    const shown = () => {
      onShown();
      refreshContext();
      setPhase((current) => (current.kind === "sent" ? { kind: "editing" } : current));
      askFocus();
    };
    shown();
    return bridge.onShown(shown);
  }, [askFocus, bridge, onShown, refreshContext]);

  useEffect(() => {
    if (!bridge) return;
    return bridge.onResult(({ requestId, result }) => {
      const current = phaseRef.current;
      if (current.kind !== "sending" || (current.requestId && current.requestId !== requestId)) return;
      const sentKey = bindingRef.current?.projectKey ?? null;
      if (bindingRef.current?.clientSendId === current.clientSendId) {
        setBinding(quickPromptBindingAfterResult(bindingRef.current, result));
      }
      if (result.ok) {
        setText("");
        setFiles([]);
        setFileNote(null);
        forgetSendId();
        setPhase({ kind: "sent", sent: result.sent, projectKey: sentKey });
      } else {
        if (!quickPromptMaySendAgain(result.error)) lockedRef.current = { clientSendId: current.clientSendId, error: result.error };
        setPhase({ kind: "failed", error: result.error });
        // The project in front changed: show where a send would go now.
        if (result.error.kind === "project-changed") refreshContext();
        askFocus();
      }
    });
  }, [askFocus, bridge, forgetSendId, refreshContext, setBinding]);

  // The "Sent" row: up to four seconds, then out of the way.
  useEffect(() => {
    if (phase.kind !== "sent" || !bridge) return;
    const timer = window.setTimeout(() => bridge.hide("sent-timeout"), SENT_ROW_MS);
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
    // A file added while a message goes out would be cleared with it, unsent.
    if (phaseRef.current.kind === "sending") {
      setFileNote(QUICK_PROMPT_COPY.filesWhileSending);
      return;
    }
    const room = QUICK_PROMPT_MAX_FILES - files.length;
    const accepted: QuickPromptFile[] = [];
    let note: string | null = null;
    setReading((count) => count + 1);
    try {
      for (const file of incoming) {
        if (accepted.length >= room) {
          note = QUICK_PROMPT_COPY.tooManyFiles;
          break;
        }
        if (file.size > LEGACY_MAX_CHAT_ATTACHMENT_BYTES) {
          note = QUICK_PROMPT_COPY.fileTooLarge(file.name, LEGACY_MAX_CHAT_ATTACHMENT_BYTES);
          continue;
        }
        try {
          accepted.push({ name: file.name || "pasted-image.png", mimeType: file.type, dataBase64: await readAsBase64(file), size: file.size });
        } catch {
          note = QUICK_PROMPT_COPY.fileUnreadable(file.name);
        }
      }
      if (accepted.length) {
        forgetSendId();
        setFiles((current) => [...current, ...accepted].slice(0, QUICK_PROMPT_MAX_FILES));
      }
      setFileNote(note);
    } finally {
      setReading((count) => count - 1);
    }
  }, [files.length, forgetSendId]);

  const pickFiles = useCallback(async () => {
    if (!bridge || phaseRef.current.kind === "sending") return;
    // The dialog and main's read of the picked files count as files still
    // loading (`reading`): nothing is sent until they are in.
    setReading((count) => count + 1);
    try {
      const picked = await bridge.pickFiles().catch(() => ({ files: [], refused: QUICK_PROMPT_COPY.filesUnreadable }));
      // Read again after the wait: the phase may have moved on meanwhile.
      const phaseNow = phaseRef.current as Phase;
      if (phaseNow.kind === "sending") {
        // Never added to a message already going out (it would be cleared unsent).
        if (picked.files.length) setFileNote(QUICK_PROMPT_COPY.filesWhileSending);
        return;
      }
      if (picked.files.length) {
        forgetSendId();
        setFiles((current) => [...current, ...picked.files].slice(0, QUICK_PROMPT_MAX_FILES));
      }
      setFileNote(picked.refused);
    } finally {
      setReading((count) => count - 1);
    }
    focusText();
  }, [bridge, focusText, forgetSendId]);

  const send = useCallback(async () => {
    // Nothing goes before the box knows where it would go, or while a file is still being read.
    if (!bridge || !context || reading > 0 || phaseRef.current.kind === "sending") return;
    if (!text.trim() && files.length === 0) return;
    if (text.length > QUICK_PROMPT_MAX_TEXT_CHARS) {
      setPhase({ kind: "failed", error: { kind: "too-long", message: QUICK_PROMPT_COPY.tooLong } });
      return;
    }
    // A new message goes to the project shown; a retry keeps its first project.
    const next = quickPromptBindingForSend(bindingRef.current, context, newSendId);
    if (!next) return;
    setBinding(next);
    const { clientSendId, projectKey } = next;
    const sentTo = next.sentTo ?? null;
    const locked = lockedRef.current;
    if (locked && locked.clientSendId === clientSendId) {
      setPhase({ kind: "failed", error: locked.error });
      askFocus();
      return;
    }
    setPhase({ kind: "sending", requestId: null, clientSendId });
    try {
      const { requestId } = await bridge.submit({ target: TARGET, text, files, clientSendId, projectKey, sentTo });
      setPhase((current) => (current.kind === "sending" ? { ...current, requestId } : current));
    } catch {
      // Main refused the request itself, before any project window heard it.
      setPhase({ kind: "failed", error: { kind: "send-failed", message: QUICK_PROMPT_COPY.sendFailed, action: "retry" } });
      // Focus once the text box is enabled again, as after a failed result.
      askFocus();
    }
  }, [askFocus, bridge, context, files, reading, setBinding, text]);

  /** Opens that project's CTO: the message's own project, never just the window in front. */
  const open = useCallback((sessionId: string | null, projectKey: string | null) => {
    if (!bridge) return;
    void bridge.open({ target: TARGET, sessionId, projectKey });
  }, [bridge]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      bridge?.hide("escape");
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
    const sentKey = phase.projectKey;
    const onWindowKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") bridge?.hide("escape");
      if (event.key === "Enter") open(sent.sessionId, sentKey);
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
          <button type="button" className="kit-btn" data-size="sm" onClick={() => open(phase.sent.sessionId, phase.projectKey)}>
            Open in {BRAND.NAME}
            <kbd className="kit-kbd" data-size="sm">↵</kbd>
          </button>
        </div>
      </div>
    );
  }

  const sending = phase.kind === "sending";
  const failedSend = phase.kind === "failed";
  const error = failedSend ? phase.error : context && !context.ok ? context.error : null;
  const errorActions: StatusChipAction[] = [];
  if (failedSend && error?.action === "retry") errorActions.push({ label: "Try again", onClick: () => void send() });
  const destination = quickPromptDestination(binding, context);
  const destinationKey = destination?.projectKey ?? null;
  if (error?.action === "open-cto") errorActions.push({ label: "Open the CTO", onClick: () => open(null, destinationKey) });
  if (error?.action === "open-daex") errorActions.push({ label: `Open ${BRAND.NAME}`, onClick: () => open(null, destinationKey) });
  // Second to the CTO: it reuses this message's send id, so a plain send that did land is not repeated.
  if (failedSend && error && quickPromptSendUnconfirmed(error.kind) && quickPromptMaySendAgain(error)) {
    errorActions.push({ label: "Send again", onClick: () => void send() });
  }
  const where = whereLine(destination);
  const canSend = !sending && context != null && reading === 0 && (text.trim().length > 0 || files.length > 0);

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
        <span className="kit-tag" data-tone="accent" title="The message goes to this project's CTO.">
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
          forgetSendId();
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
                onClick={() => {
                  forgetSendId();
                  setFiles((current) => current.filter((_, at) => at !== index));
                }}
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
              tone={quickPromptErrorTone(error.kind)}
              icon={<WarningCircle size={12} weight="fill" />}
              label={errorLabel(error, failedSend)}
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
          {sending ? "Sending…" : QUICK_PROMPT_COPY.hint}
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
          className="kit-btn kit-btn-primary ade-qp-send"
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
