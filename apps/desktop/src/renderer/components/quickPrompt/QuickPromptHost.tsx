import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import {
  QUICK_PROMPT_COPY,
  type QuickPromptContext,
  type QuickPromptHostAnswer,
  type QuickPromptHostRequest,
  type QuickPromptStatus,
} from "../../../shared/quickPrompt";
import { BRAND } from "../../../shared/brand";
import { acceleratorLabel } from "../../../shared/globalAccelerator";
import { settingsRouteFor } from "../../../shared/settingsManifest";
import { selectActiveProjectStateKey, useAppStore } from "../../state/appStore";
import { cachedCtoHomeResolution } from "../../state/ctoHome";
import { isWebClientMode } from "../../lib/webClientMode";
import { useCtoHome } from "../cto/useCtoHome";
import { APP_BANNER_PRIORITY, useAppBanner } from "../ui/notice";
import { sendQuickPromptToCto, type CtoHomeAnswer } from "./quickPromptCtoSend";

/** How long a send waits for the CTO page's answer about where the CTO lives. */
const CTO_HOME_WAIT_MS = 8_000;

/**
 * The project window's half of the quick prompt, mounted once in the app
 * shell. Idle it is two IPC listeners and nothing else: it reads the CTO's
 * home only while a send waits for it, and does no work while the box is
 * hidden.
 *
 * It also owns the "key is taken" banner, because every project window shows
 * it and the shell is where app banners are registered.
 */
export function QuickPromptHost() {
  const web = isWebClientMode();
  const navigate = useNavigate();
  const [probing, setProbing] = useState(false);
  const waitersRef = useRef<Array<(answer: CtoHomeAnswer) => void>>([]);

  const settleWaiters = useCallback((answer: CtoHomeAnswer) => {
    const waiters = waitersRef.current.splice(0);
    for (const waiter of waiters) waiter(answer);
    setProbing(false);
  }, []);

  /** Where the CTO lives: the CTO page's answer, else a short read of the same answer here. */
  const resolveCtoHome = useCallback((): Promise<CtoHomeAnswer> => {
    const cached = cachedCtoHomeResolution(selectActiveProjectStateKey(useAppStore.getState()));
    if (cached?.status === "resolved" && cached.pin) {
      return Promise.resolve({ status: "ready", pin: cached.pin, machineName: cached.machineName || null });
    }
    return new Promise<CtoHomeAnswer>((resolve) => {
      let done = false;
      const finish = (answer: CtoHomeAnswer) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(answer);
      };
      const timer = window.setTimeout(() => {
        waitersRef.current = waitersRef.current.filter((waiter) => waiter !== finish);
        if (!waitersRef.current.length) setProbing(false);
        finish({ status: "timeout" });
      }, CTO_HOME_WAIT_MS);
      waitersRef.current.push(finish);
      setProbing(true);
    });
  }, []);

  const handle = useCallback(async (request: QuickPromptHostRequest): Promise<QuickPromptHostAnswer> => {
    const state = useAppStore.getState();
    const binding = state.projectBinding;
    const projectName = state.project?.displayName ?? null;
    switch (request.kind) {
      case "context": {
        const cached = cachedCtoHomeResolution(selectActiveProjectStateKey(state));
        const context: QuickPromptContext = binding
          ? { ok: true, projectName: projectName ?? "this project", ctoMachineName: cached?.machineName || null }
          : { ok: false, error: { kind: "no-project", message: QUICK_PROMPT_COPY.noWindow, action: "open-daex" } };
        return { kind: "context", context };
      }
      case "submit": {
        const result = await sendQuickPromptToCto(request.submit, {
          project: binding ? { name: projectName ?? "this project", binding } : null,
          projectOpening: state.projectTransition != null,
          resolveCtoHome,
          api: {
            ensureSession: async (pin) => (await window.ade.cto?.ensureSession({}, pin)) ?? null,
            saveTempAttachment: (args, pin) => window.ade.agentChat.saveTempAttachment(args, pin),
            send: (args, pin) => window.ade.agentChat.send(args, pin),
            steer: (args, pin) => window.ade.agentChat.steer(args, pin),
          },
          newClientSendId: () => globalThis.crypto?.randomUUID?.() ?? `quick-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        });
        return { kind: "submit", result };
      }
      case "open":
        // Main has already brought this window forward; with no project open
        // there is no CTO to show, so the window stays where it is.
        if (binding) navigate("/cto");
        return { kind: "open", ok: true };
    }
  }, [navigate, resolveCtoHome]);

  useEffect(() => {
    if (web) return;
    const bridge = window.ade?.quickPrompt;
    if (typeof bridge?.onHostRequest !== "function" || typeof bridge.answerHost !== "function") return;
    return bridge.onHostRequest((request) => {
      void handle(request).then(
        (answer) => bridge.answerHost(request.requestId, answer),
        () => bridge.answerHost(request.requestId, request.kind === "context"
          ? { kind: "context", context: { ok: false, error: { kind: "send-failed", message: `${BRAND.NAME} couldn't read this project.` } } }
          : request.kind === "open"
            ? { kind: "open", ok: false }
            : { kind: "submit", result: { ok: false, error: { kind: "send-failed", message: "The message didn't go out. Try again.", action: "retry" } } }),
      ).catch(() => undefined);
    });
  }, [handle, web]);

  return (
    <>
      {probing ? <CtoHomeProbe onSettled={settleWaiters} /> : null}
      {web ? null : <QuickPromptKeyBanner />}
    </>
  );
}

/** Reads where the CTO lives the way the CTO page does, then reports once. */
function CtoHomeProbe({ onSettled }: { onSettled: (answer: CtoHomeAnswer) => void }) {
  const home = useCtoHome(true);
  const pinKey = home.pin?.key ?? null;
  useEffect(() => {
    if (home.status === "loading") return;
    if (home.status === "ready" && home.pin) {
      onSettled({ status: "ready", pin: home.pin, machineName: home.homeName });
    } else if (home.status === "choose") {
      onSettled({ status: "choose" });
    } else {
      onSettled({ status: "offline", machineName: home.homeName, reason: home.offlineReason });
    }
    // `pinKey` is the pin's identity; the object can be rebuilt with the same key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home.status, pinKey, home.homeName, home.offlineReason, onSettled]);
  return null;
}

/** "⌥ Space is taken by another app": a state, so a banner, while the OS refuses the key. */
function QuickPromptKeyBanner() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<QuickPromptStatus | null>(null);

  useEffect(() => {
    const bridge = window.ade?.quickPrompt;
    if (typeof bridge?.getStatus !== "function" || typeof bridge.onStatus !== "function") return;
    let alive = true;
    void bridge.getStatus().then((next) => { if (alive) setStatus(next); }).catch(() => undefined);
    const off = bridge.onStatus((next) => setStatus(next));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const taken = status?.keyState === "taken" ? status.refusedAccelerator : null;
  const label = taken && status ? acceleratorLabel(taken, status.platform) : null;
  useAppBanner(
    taken && label
      ? {
          id: "quick-prompt-key-taken",
          tone: "warning",
          icon: <Keyboard size={16} weight="duotone" />,
          title: `${label} is taken by another app`,
          detail: status?.activeAccelerator
            ? `The quick prompt still opens with ${acceleratorLabel(status.activeAccelerator, status.platform)}. Pick another key in Settings › Keyboard.`
            : "The quick prompt can't open with it. Pick another key in Settings › Keyboard.",
          actions: [{ label: "Choose a key", onClick: () => navigate(settingsRouteFor("keyboard.quick-prompt")) }],
          dismiss: { key: "quick-prompt-key-taken", fingerprint: taken },
        }
      : null,
    { placement: "floating", priority: APP_BANNER_PRIORITY.prompt },
  );
  return null;
}
