import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import {
  QUICK_PROMPT_COPY,
  type QuickPromptContext,
  type QuickPromptHostAnswer,
  type QuickPromptHostRequest,
} from "../../../shared/quickPrompt";
import { settingsRouteFor } from "../../../shared/settingsManifest";
import { selectActiveProjectStateKey, useAppStore } from "../../state/appStore";
import { cachedCtoHomeResolution } from "../../state/ctoHome";
import { isWebClientMode } from "../../lib/webClientMode";
import { acceleratorLabel } from "../../lib/keybindings";
import { useCtoHome } from "../cto/useCtoHome";
import { APP_BANNER_PRIORITY, useAppBanner } from "../ui/notice";
import { ctoHomeAnswerForSend, ctoHomeAnswerFromState, sendQuickPromptToCto, type CtoHomeAnswer } from "./quickPromptCtoSend";
import { useQuickPromptStatus } from "./useQuickPromptStatus";

/** How long a send waits for the account's answer about where the CTO lives. */
const CTO_HOME_WAIT_MS = 8_000;
/** How many unconfirmed steers this window remembers (a few minutes of retries). */
const UNCONFIRMED_STEERS_KEPT = 32;

/** What the host answers when handling a request threw: never a "sent". */
function failedAnswer(request: QuickPromptHostRequest): QuickPromptHostAnswer {
  switch (request.kind) {
    case "context":
      return { kind: "context", context: { ok: false, error: { kind: "context-failed", message: QUICK_PROMPT_COPY.contextFailed } } };
    case "open":
      return { kind: "open", ok: false };
    case "submit":
      // It may have thrown after the send or a steer: the box can't say it didn't go, and won't send it again.
      return {
        kind: "submit",
        result: { ok: false, error: { kind: "send-unconfirmed", message: QUICK_PROMPT_COPY.unconfirmedLocked, action: "open-cto", steerAttempted: true } },
      };
  }
}

/** A small set that forgets its oldest entry past `limit`. */
function boundedSet(limit: number) {
  const ids = new Set<string>();
  return {
    has: (id: string) => ids.has(id),
    add: (id: string) => {
      ids.delete(id);
      ids.add(id);
      while (ids.size > limit) ids.delete(ids.values().next().value as string);
    },
    delete: (id: string) => {
      ids.delete(id);
    },
  };
}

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
  /** Each send waiting for the CTO's home, with the project it was made in. */
  const waitersRef = useRef<Array<{ projectKey: string | null; finish: (answer: CtoHomeAnswer) => void }>>([]);
  const unconfirmedSteersRef = useRef(boundedSet(UNCONFIRMED_STEERS_KEPT));
  const inFlightRef = useRef(new Set<string>());

  /**
   * The probe answers for the project in front when it answers. A send made
   * in another project (the person switched tabs while it waited) never takes
   * that answer: it would reach the other project's CTO.
   */
  const settleWaiters = useCallback((answer: CtoHomeAnswer, answeredProjectKey: string | null) => {
    const waiters = waitersRef.current.splice(0);
    for (const waiter of waiters) waiter.finish(ctoHomeAnswerForSend(answer, waiter.projectKey, answeredProjectKey));
    setProbing(false);
  }, []);

  /**
   * Where the CTO lives, as the account confirms it for this send. Not
   * `waitForCtoHomeResolution` and never the cached answer: that cache holds
   * whatever the CTO page last showed, which can be this computer's own
   * record from before the account answered (the home may have moved on
   * another device since), and it never says "no home chosen". So this mounts
   * `useCtoHome` afresh (`CtoHomeProbe`) and waits, up to 8 s, for the
   * account's own read.
   */
  const resolveCtoHome = useCallback((projectKey: string | null): Promise<CtoHomeAnswer> => new Promise<CtoHomeAnswer>((resolve) => {
    let done = false;
    const finish = (answer: CtoHomeAnswer) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      resolve(answer);
    };
    const timer = window.setTimeout(() => {
      waitersRef.current = waitersRef.current.filter((waiter) => waiter.finish !== finish);
      if (!waitersRef.current.length) setProbing(false);
      finish({ status: "unconfirmed" });
    }, CTO_HOME_WAIT_MS);
    waitersRef.current.push({ projectKey, finish });
    setProbing(true);
  }), []);

  const handle = useCallback(async (request: QuickPromptHostRequest): Promise<QuickPromptHostAnswer> => {
    const state = useAppStore.getState();
    const binding = state.projectBinding;
    const projectName = state.project?.displayName ?? null;
    switch (request.kind) {
      case "context": {
        // Only a name to show above the text; the send confirms the home itself.
        const projectKey = selectActiveProjectStateKey(state);
        const cached = cachedCtoHomeResolution(projectKey);
        const context: QuickPromptContext = binding && projectKey
          ? { ok: true, projectName: projectName ?? "this project", projectKey, ctoMachineName: cached?.machineName || null }
          : { ok: false, error: { kind: "no-project", message: QUICK_PROMPT_COPY.noProject, action: "open-daex" } };
        return { kind: "context", context };
      }
      case "submit": {
        const projectKey = selectActiveProjectStateKey(state);
        const result = await sendQuickPromptToCto(request.submit, {
          project: binding && projectKey ? { name: projectName ?? "this project", key: projectKey, binding } : null,
          projectOpening: state.projectTransition != null,
          resolveCtoHome: () => resolveCtoHome(projectKey),
          api: {
            ensureSession: async (pin) => (await window.ade.cto?.ensureSession({}, pin)) ?? null,
            saveTempAttachment: (args, pin) => window.ade.agentChat.saveTempAttachment(args, pin),
            send: (args, pin) => window.ade.agentChat.send(args, pin),
            steer: (args, pin) => window.ade.agentChat.steer(args, pin),
          },
          unconfirmedSteers: unconfirmedSteersRef.current,
          inFlight: inFlightRef.current,
        });
        return { kind: "submit", result };
      }
      case "open": {
        // Main has already brought this window forward. It opens the CTO of
        // the project asked for only: a window on another project (or with
        // none open) stays where it is, never opening another project's CTO.
        const wanted = request.open.projectKey;
        if (!binding || (wanted && wanted !== selectActiveProjectStateKey(state))) return { kind: "open", ok: false };
        navigate("/cto");
        return { kind: "open", ok: true };
      }
    }
  }, [navigate, resolveCtoHome]);

  useEffect(() => {
    if (web) return;
    const bridge = window.ade?.quickPrompt;
    if (typeof bridge?.onHostRequest !== "function" || typeof bridge.answerHost !== "function") return;
    return bridge.onHostRequest((request) => {
      void handle(request).then(
        (answer) => bridge.answerHost(request.requestId, answer),
        () => bridge.answerHost(request.requestId, failedAnswer(request)),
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

/** Reads where the CTO lives the way the CTO page does, waits for the account's own read, then reports once. */
function CtoHomeProbe({ onSettled }: { onSettled: (answer: CtoHomeAnswer, projectKey: string | null) => void }) {
  // Pulls from the account first: a send never goes on this machine's stale copy.
  const home = useCtoHome(true, { pullFirst: true });
  // The project this answer is for: `useCtoHome` reads the same store.
  const projectKey = useAppStore(selectActiveProjectStateKey);
  const pinKey = home.pin?.key ?? null;
  useEffect(() => {
    // This computer's own record shows first; only the account's answer counts.
    const answer = ctoHomeAnswerFromState(home);
    if (answer) onSettled(answer, projectKey);
    // `pinKey` is the pin's identity; the object can be rebuilt with the same key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home.accountRead, home.status, pinKey, home.homeName, home.offlineReason, onSettled, projectKey]);
  return null;
}

/** "⌥ Space is taken by another app": a state, so a docked banner, while the OS refuses the key. */
function QuickPromptKeyBanner() {
  const navigate = useNavigate();
  // Asks nothing: main pushes the status only while the quick prompt is on.
  const [status] = useQuickPromptStatus({ ask: false });
  const taken = status?.keyState === "taken" && status.settings.enabled ? status.refusedAccelerator : null;
  const label = taken && status ? acceleratorLabel(taken, status.platform) : null;
  const active = status?.activeAccelerator ? acceleratorLabel(status.activeAccelerator, status.platform) : null;
  useAppBanner(
    taken && label
      ? {
          id: "quick-prompt-key-taken",
          tone: "warning",
          icon: <Keyboard size={16} weight="duotone" />,
          title: QUICK_PROMPT_COPY.bannerTitle(label),
          detail: active ? QUICK_PROMPT_COPY.bannerStillOpensWith(active) : QUICK_PROMPT_COPY.bannerCantOpen,
          actions: [{ label: "Choose a key", onClick: () => navigate(settingsRouteFor("keyboard.quick-prompt")) }],
          dismiss: { key: "quick-prompt-key-taken", fingerprint: taken },
        }
      : null,
    { priority: APP_BANNER_PRIORITY.app },
  );
  return null;
}
