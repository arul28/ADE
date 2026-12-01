import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowCounterClockwise, Lightning } from "@phosphor-icons/react";
import type { KeybindingsSnapshot } from "../../../../shared/types";
import type { KeyboardPlatform } from "../../../../shared/keybindingEditor";
import type { QuickSlotsPreferences } from "../../../../shared/quickSlots";
import { captureGlobalAccelerator, globalAcceleratorRefusal } from "../../../../shared/globalAccelerator";
import {
  QUICK_PROMPT_CHECK_MS,
  QUICK_PROMPT_COPY,
  quickPromptSupport,
  type QuickPromptSettingsPatch,
  type QuickPromptStatus,
} from "../../../../shared/quickPrompt";
import { acceleratorKeyCaps, acceleratorLabel, getEffectiveBinding } from "../../../lib/keybindings";
import { beginKeyCapture } from "../../../lib/keyboardClaims";
import { plainErrorText } from "../../../lib/plainError";
import { useQuickPromptStatus } from "../../quickPrompt/useQuickPromptStatus";
import { IntegrationCard } from "../integrations/IntegrationChrome";
import { SettingsToggle } from "../primitives";
import { KeyCaps } from "./keyboardParts";

type Check = "idle" | "listening" | "heard" | "silent";

/** What the recorder is for: a new key, or the key the switch needs before it can turn on. */
type Recording = null | "key" | "switch";

/** The Key row's hint, when the recorder is not running. */
function keyHint(input: {
  status: QuickPromptStatus | null;
  key: string | null;
  shownKey: string | null;
  platform: KeyboardPlatform;
}): string {
  const { status, key, shownKey, platform } = input;
  if (status?.keyState === "taken" && status.refusedAccelerator) {
    return QUICK_PROMPT_COPY.keyTakenHint(acceleratorLabel(status.refusedAccelerator, platform));
  }
  if (!shownKey) return QUICK_PROMPT_COPY.noKeyHint;
  if (!key) return QUICK_PROMPT_COPY.suggestedHint;
  // "Works in every app" only while the OS holds the key; a saved key that is off says so.
  return status?.keyState === "ready" ? QUICK_PROMPT_COPY.readyHint : QUICK_PROMPT_COPY.offHint(acceleratorLabel(key, platform));
}

/** The "Check it" row's hint. */
function checkHint(check: Check, keyLabel: string): string {
  switch (check) {
    case "listening":
      return QUICK_PROMPT_COPY.checkListening(keyLabel);
    case "heard":
      return QUICK_PROMPT_COPY.checkHeard(keyLabel);
    case "silent":
      return QUICK_PROMPT_COPY.checkSilent(keyLabel);
    case "idle":
      return QUICK_PROMPT_COPY.checkIdle(keyLabel);
  }
}

/**
 * Settings › Keyboard › Quick prompt: a key for the whole computer that opens
 * a small box over any app and sends what you write to the CTO.
 *
 * Off until the person turns it on. The key is this computer's, kept by main
 * (it registers the key at launch, before any window). A key the OS refuses
 * says so here and in a banner; "Check it" proves a press really arrives,
 * because an app that grabs keys itself takes them with no refusal at all.
 */
export function QuickPromptSection({
  snapshot,
  platform,
  web,
  leader,
}: {
  snapshot: KeybindingsSnapshot;
  platform: KeyboardPlatform;
  web: boolean;
  leader: QuickSlotsPreferences["leader"];
}) {
  const bridge = web ? null : window.ade?.quickPrompt ?? null;
  const [status, setStatus] = useQuickPromptStatus({ ask: true, skip: !bridge });
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState<Recording>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  // "Check it" belongs to the key it checked: a new key starts unchecked.
  const savedKey = status?.settings.accelerator ?? null;
  const [checkRun, setCheckRun] = useState<{ state: Check; key: string | null }>({ state: "idle", key: null });
  const check: Check = checkRun.key === savedKey ? checkRun.state : "idle";
  const setCheck = useCallback((state: Check) => setCheckRun({ state, key: savedKey }), [savedKey]);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const save = useCallback(async (patch: QuickPromptSettingsPatch) => {
    if (!bridge) return;
    setBusy(true);
    setRowError(null);
    try {
      const next = await bridge.setSettings(patch);
      if (mounted.current) setStatus(next);
    } catch (error) {
      if (mounted.current) setRowError(plainErrorText(error, QUICK_PROMPT_COPY.saveFailed));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [bridge, setStatus]);

  /** Every way a key gets here (the recorder, the suggested key, the Mac switch) asks this. */
  const refusal = useCallback((accelerator: string): string | null => globalAcceleratorRefusal({
    accelerator,
    platform,
    definitions: snapshot.definitions,
    effectiveBinding: (definition) => getEffectiveBinding(snapshot, definition.id, definition.defaultBinding),
    leader,
  }), [leader, platform, snapshot]);

  const suggested = status?.suggestedAccelerator ?? null;
  const suggestedLabel = suggested ? acceleratorLabel(suggested, platform) : null;
  const suggestedRefusal = useMemo(() => (suggested ? refusal(suggested) : null), [refusal, suggested]);

  /** Save a key the person picked, unless it is refused; the recorder's key turns the switch on with it. */
  const saveKey = useCallback((accelerator: string, patch: QuickPromptSettingsPatch = {}): boolean => {
    const refused = refusal(accelerator);
    if (refused) {
      setRowError(refused);
      return false;
    }
    void save({ ...patch, accelerator });
    return true;
  }, [refusal, save]);

  // ── The recorder: a real key for the whole computer.
  useEffect(() => {
    if (!recording) return undefined;
    const endCapture = beginKeyCapture();
    const menu = window.ade?.app?.setIgnoreMenuShortcuts;
    void menu?.(true)?.catch?.(() => {});
    const stop = () => setRecording(null);
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        stop();
        setRowError(null);
        return;
      }
      const captured = captureGlobalAccelerator(event, platform);
      if (captured.kind === "ignore" || captured.kind === "modifiers") return;
      if (captured.kind === "refuse") {
        setRowError(captured.reason);
        return;
      }
      // Started from the switch: the key and "on" are saved in one call. A
      // refused key keeps recording; Esc or a click away leaves the switch off.
      if (saveKey(captured.accelerator, recording === "switch" ? { enabled: true } : {})) stop();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", stop);
      endCapture();
      void menu?.(false)?.catch?.(() => {});
    };
  }, [platform, recording, saveKey]);

  // ── "Check it": the next press comes here instead of opening the box.
  useEffect(() => {
    if (check !== "listening" || !bridge) return undefined;
    const off = bridge.onCheckPressed(() => setCheck("heard"));
    void bridge.setCheckMode(true).catch(() => undefined);
    const timer = window.setTimeout(() => setCheck("silent"), QUICK_PROMPT_CHECK_MS);
    return () => {
      off();
      window.clearTimeout(timer);
      void bridge.setCheckMode(false).catch(() => undefined);
    };
  }, [bridge, check, setCheck]);

  // Until main answers, the card waits with its switch off; it never claims
  // "not available" for a computer that has not said so.
  const support = !bridge
    ? quickPromptSupport({ platform: "", web: true })
    : status?.support ?? { supported: true as const };
  const unavailable = !support.supported;
  const settings = status?.settings ?? null;
  const key = settings?.accelerator ?? null;
  // A Mac shows its suggested key filled in; elsewhere no key is chosen until the person picks one.
  const shownKey = key ?? (platform === "mac" ? suggested : null);
  const enabled = Boolean(settings?.enabled);
  const keyLabel = shownKey ? acceleratorLabel(shownKey, platform) : null;

  const stateTag = (() => {
    if (!status || unavailable || !bridge) return null;
    switch (status.keyState) {
      case "ready":
        return <span className="kit-tag" data-tone="ok">Ready</span>;
      case "taken":
        return <span className="kit-tag" data-tone="crit">Taken by another app</span>;
      default:
        return <span className="kit-tag">Off</span>;
    }
  })();

  const turnOn = (next: boolean) => {
    if (!next) {
      if (recording === "switch") setRecording(null);
      else void save({ enabled: false });
      return;
    }
    const accelerator = key ?? (platform === "mac" ? suggested : null);
    setRowError(null);
    if (!accelerator) {
      setRecording("switch");
      return;
    }
    saveKey(accelerator, { enabled: true });
  };

  return (
    <IntegrationCard
      anchor="quick-prompt"
      icon={<Lightning size={16} weight="duotone" />}
      title="Quick prompt"
      hint={support.supported
        ? "A key for the whole computer opens a small box over any app. What you write there goes to the CTO."
        : support.reason}
      badge={stateTag}
      actions={unavailable ? null : (
        <SettingsToggle
          id="quick-prompt-toggle"
          label="Quick prompt"
          checked={enabled || recording === "switch"}
          disabled={busy || !status}
          onChange={turnOn}
        />
      )}
    >
      {unavailable ? null : (
        <div className="ade-kbp-grid">
          <div className="ade-kbp-row" data-wide="true" data-active={recording ? true : undefined}>
            <div className="ade-kbp-row-main">
              <span className="ade-kbp-row-title">Key</span>
              <span className="ade-kbp-row-hint">
                {rowError ?? (recording ? QUICK_PROMPT_COPY.recording : keyHint({ status, key, shownKey, platform }))}
              </span>
            </div>
            <div className="ade-kbp-row-keys">
              {recording ? (
                <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" onClick={() => { setRecording(null); setRowError(null); }}>
                  Cancel
                </button>
              ) : (
                <>
                  {platform !== "mac" && suggested && suggestedLabel && key !== suggested ? (
                    <button
                      type="button"
                      className="ade-modern-btn"
                      data-size="sm"
                      disabled={busy || suggestedRefusal != null}
                      title={suggestedRefusal ?? undefined}
                      onClick={() => saveKey(suggested, { enabled: true })}
                    >
                      Use {suggestedLabel}
                    </button>
                  ) : null}
                  {platform === "mac" && key && suggested && suggestedLabel && key !== suggested ? (
                    <button
                      type="button"
                      className="kit-icon-btn ade-kbp-icon"
                      title={suggestedRefusal ?? `Back to ${suggestedLabel}`}
                      aria-label={`Set the quick prompt key back to ${suggestedLabel}`}
                      disabled={busy || suggestedRefusal != null}
                      onClick={() => saveKey(suggested)}
                    >
                      <ArrowCounterClockwise size={12} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ade-kbp-keys"
                    aria-label={keyLabel ? `Change the quick prompt key, now ${keyLabel}` : "Choose a key for the quick prompt"}
                    disabled={busy}
                    onClick={() => { setRowError(null); setRecording("key"); }}
                  >
                    {shownKey ? <KeyCaps keys={acceleratorKeyCaps(shownKey, platform)} /> : <span className="ade-kbp-unassigned">Choose a key</span>}
                  </button>
                </>
              )}
            </div>
          </div>
          {enabled && status?.keyState === "ready" && keyLabel ? (
            <div className="ade-kbp-row" data-wide="true">
              <div className="ade-kbp-row-main">
                <span className="ade-kbp-row-title">Check it</span>
                <span className="ade-kbp-row-hint">{checkHint(check, keyLabel)}</span>
              </div>
              <div className="ade-kbp-row-keys">
                <button type="button" className="ade-modern-btn" data-size="sm" onClick={() => setCheck(check === "listening" ? "idle" : "listening")}>
                  {check === "listening" ? "Stop" : "Check it"}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </IntegrationCard>
  );
}
