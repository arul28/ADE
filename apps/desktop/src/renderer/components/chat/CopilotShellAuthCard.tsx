import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Key } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { CopilotShellAuthPrompt } from "../../../shared/copilotShellAuth";
import { BRAND } from "../../../shared/brand";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { plainErrorText } from "../../lib/plainError";
import { Button } from "../ui/Button";
import { showToast } from "../app/toast/toastStore";
import { withChatPin } from "./chatMachinePin";

function copilotShellAuthApi() {
  if (typeof window === "undefined") return undefined;
  const api = window.ade?.agentChat?.copilotShellAuth;
  return isAdeAvailable(api) ? api : undefined;
}

/**
 * The shell password prompts open on one Copilot chat, read from the chat's
 * machine by its pin. A push says the list changed; this window then reads it,
 * and that read is what tells the chat someone is here (an unread prompt is
 * cancelled after a short wait). Nothing here is stored past this window.
 */
function useCopilotShellAuthPrompts(
  sessionId: string,
  pin: OpenProjectBinding | null | undefined,
): CopilotShellAuthPrompt[] {
  const [prompts, setPrompts] = useState<CopilotShellAuthPrompt[]>([]);
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const pinKey = pin?.key ?? null;
  useEffect(() => {
    setPrompts([]);
    const effectPin = pinRef.current;
    // No known machine: no feed and no read.
    if (!pinKey || !effectPin) return undefined;
    let cancelled = false;
    let readVersion = 0;
    const read = () => {
      const api = copilotShellAuthApi();
      if (!api) return;
      const version = ++readVersion;
      void withChatPin(pinRef.current ?? null, (chatPin) => api.get({ sessionId }, chatPin))
        .then((next) => {
          if (!cancelled && version === readVersion) setPrompts(Array.isArray(next) ? next : []);
        })
        .catch(() => {
          // An older host has no such action; the chat shows no card.
        });
    };
    const unsubscribe = window.ade?.agentChat?.onEvent?.((envelope) => {
      if (envelope.sessionId !== sessionId || envelope.event.type !== "session_meta_updated") return;
      const pushed = envelope.event.copilotShellAuth;
      if (pushed === undefined) return;
      if (pushed.length === 0) {
        readVersion += 1;
        setPrompts([]);
        return;
      }
      read();
    }, effectPin);
    read();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
    // The pin object is rebuilt on most renders; its key names the machine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, pinKey]);
  return prompts;
}

function promptHeading(prompt: CopilotShellAuthPrompt): string {
  const program = prompt.program || "A command";
  if (prompt.inputKind === "confirm") return `${program} is asking you to confirm`;
  if (prompt.inputKind === "text") return `${program} is asking for an answer`;
  return `${program} is asking for a password`;
}

/** One prompt. The typed value lives only in this input until it is sent. */
const CopilotShellAuthPromptRow = memo(function CopilotShellAuthPromptRow(props: {
  sessionId: string;
  prompt: CopilotShellAuthPrompt;
  pin: OpenProjectBinding | null | undefined;
}) {
  const { sessionId, prompt, pin } = props;
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const confirm = prompt.inputKind === "confirm";

  const answer = useCallback((action: "accept" | "cancel", typed: string) => {
    const api = copilotShellAuthApi();
    if (!api) return;
    setSending(true);
    // Clear the field at once: the value is not kept in this window.
    setValue("");
    const args = action === "accept"
      ? { sessionId, promptId: prompt.promptId, action, value: confirm ? "yes" : typed }
      : { sessionId, promptId: prompt.promptId, action };
    void withChatPin(pinRef.current ?? null, (chatPin) => api.answer(args, chatPin))
      .then((result) => {
        if (!result?.delivered) {
          showToast({ id: `copilot-shell-auth:${sessionId}`, title: "That prompt already closed", message: "The command finished or stopped waiting before the answer arrived.", tone: "warning" });
        }
      }, (error: unknown) => {
        // A failure: the error template, with only the error's kind behind
        // Report. The typed answer never rides along, even if an error were
        // to quote it, raw or JSON-escaped.
        const escaped = typed ? JSON.stringify(typed).slice(1, -1) : "";
        const hide = (text: string) => (typed ? text.split(escaped).join("•••").split(typed).join("•••") : text);
        showToast({
          id: `copilot-shell-auth:${sessionId}`,
          tone: "error",
          title: "That answer did not reach the chat",
          message: `${hide(plainErrorText(error, "The chat's computer could not be reached."))} The command will time out.`,
          report: {
            surface: "copilot_shell_auth",
            code: "shell_auth_answer_failed",
            technicalDetail: error instanceof Error ? error.name : typeof error,
          },
        });
      })
      .finally(() => setSending(false));
  }, [confirm, prompt.promptId, sessionId]);

  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-fg/[0.08] bg-fg/[0.03] p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending && (confirm || value.length > 0)) answer("accept", value);
      }}
    >
      <div className="flex items-center gap-2 font-sans text-[12px] font-medium text-fg/90">
        <Key size={13} weight="bold" className="shrink-0 text-fg/60" />
        <span className="truncate">{promptHeading(prompt)}</span>
      </div>
      {prompt.prompt ? <p className="font-mono text-[11px] leading-4 text-fg/80 break-words">{prompt.prompt}</p> : null}
      {prompt.command ? (
        <p className="truncate font-mono text-[10px] leading-4 text-muted-fg/70" title={prompt.cwd ? `${prompt.command}\nin ${prompt.cwd}` : prompt.command}>
          {prompt.command}
        </p>
      ) : null}
      {confirm ? null : (
        <input
          type={prompt.inputKind === "secret" ? "password" : "text"}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoFocus
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-sensitive="true"
          aria-label={prompt.prompt || promptHeading(prompt)}
          className="h-8 rounded-md border border-fg/[0.1] bg-transparent px-2 font-mono text-[12px] text-fg outline-none focus-visible:ring-1 focus-visible:ring-fg/25"
        />
      )}
      <p className="font-sans text-[10px] leading-4 text-muted-fg/60">
        Goes only to {prompt.program || "the program"} on the chat's computer. Copilot does not see it, and {BRAND.NAME} does not keep it.
      </p>
      <div className="flex items-center justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" casing="sentence" disabled={sending} onClick={() => answer("cancel", "")}>
          {confirm ? "No" : "Cancel"}
        </Button>
        <Button type="submit" size="sm" variant="primary" casing="sentence" disabled={sending || (!confirm && value.length === 0)}>
          {confirm ? "Yes" : "Send"}
        </Button>
      </div>
    </form>
  );
});

/**
 * A command the Copilot agent runs asked for a password, passphrase, user name
 * or yes/no (`sudo -A`, `ssh`, git over HTTPS). Shown to the person on the
 * chat's window only, above the prompt box; it closes when Copilot stops
 * waiting. Never a transcript row.
 */
export const CopilotShellAuthCard = memo(function CopilotShellAuthCard(props: {
  sessionId: string;
  pin: OpenProjectBinding | null | undefined;
}) {
  const prompts = useCopilotShellAuthPrompts(props.sessionId, props.pin);
  if (prompts.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 px-3 pb-2" role="region" aria-label="Command asking for a password">
      {prompts.map((prompt) => (
        <CopilotShellAuthPromptRow key={prompt.promptId} sessionId={props.sessionId} prompt={prompt} pin={props.pin} />
      ))}
    </div>
  );
});
