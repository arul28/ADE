import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowCounterClockwise, Lightning } from "@phosphor-icons/react";
import type { KeybindingsSnapshot } from "../../../../shared/types";
import type { KeyboardPlatform } from "../../../../shared/keybindingEditor";
import type { QuickSlotsPreferences } from "../../../../shared/quickSlots";
import { acceleratorKeyCaps, acceleratorLabel, captureGlobalAccelerator, globalAcceleratorRefusal } from "../../../../shared/globalAccelerator";
import { quickPromptSupport, type QuickPromptStatus } from "../../../../shared/quickPrompt";
import { BRAND } from "../../../../shared/brand";
import { getEffectiveBinding } from "../../../lib/keybindings";
import { beginKeyCapture } from "../../../lib/keyboardClaims";
import { plainErrorText } from "../../../lib/plainError";
import { IntegrationCard } from "../integrations/IntegrationChrome";
import { SettingsToggle } from "../primitives";
import { KeyCaps } from "./keyboardParts";

type Check = "idle" | "listening" | "heard" | "silent";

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
  const [status, setStatus] = useState<QuickPromptStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>("idle");
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (typeof bridge?.getStatus !== "function") return;
    void bridge.getStatus().then((next) => { if (mounted.current) setStatus(next); }).catch(() => undefined);
    return bridge.onStatus((next) => setStatus(next));
  }, [bridge]);

  const save = useCallback(async (patch: { enabled?: boolean; accelerator?: string | null }) => {
    if (!bridge) return;
    setBusy(true);
    setRowError(null);
    try {
      const next = await bridge.setSettings(patch);
      if (mounted.current) setStatus(next);
    } catch (error) {
      if (mounted.current) setRowError(plainErrorText(error, `${BRAND.NAME} couldn't save the key.`));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [bridge]);

  // ── The recorder: a real key for the whole computer.
  useEffect(() => {
    if (!recording) return undefined;
    const endCapture = beginKeyCapture();
    const menu = window.ade?.app?.setIgnoreMenuShortcuts;
    void menu?.(true)?.catch?.(() => {});
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        setRecording(false);
        setRowError(null);
        return;
      }
      const captured = captureGlobalAccelerator(event, platform);
      if (captured.kind === "ignore" || captured.kind === "modifiers") return;
      if (captured.kind === "refuse") {
        setRowError(captured.reason);
        return;
      }
      const refusal = globalAcceleratorRefusal({
        accelerator: captured.accelerator,
        platform,
        definitions: snapshot.definitions,
        effectiveBinding: (definition) => getEffectiveBinding(snapshot, definition.id, definition.defaultBinding),
        leader,
      });
      if (refusal) {
        setRowError(refusal);
        return;
      }
      setRecording(false);
      void save({ accelerator: captured.accelerator });
    };
    const onBlur = () => setRecording(false);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
      endCapture();
      void menu?.(false)?.catch?.(() => {});
    };
  }, [leader, platform, recording, save, snapshot]);

  // ── "Check it": the next press comes here instead of opening the box.
  useEffect(() => {
    if (check !== "listening" || !bridge) return undefined;
    const off = bridge.onCheckPressed(() => setCheck("heard"));
    void bridge.setCheckMode(true).catch(() => undefined);
    const timer = window.setTimeout(() => setCheck("silent"), 15_000);
    return () => {
      off();
      window.clearTimeout(timer);
      void bridge.setCheckMode(false).catch(() => undefined);
    };
  }, [bridge, check]);

  // Until main answers, the card waits with its switch off; it never claims
  // "not available" for a computer that has not said so.
  const support = web || !bridge
    ? quickPromptSupport({ platform: "", web: true })
    : status?.support ?? { supported: true as const };
  const unavailable = !support.supported;
  const settings = status?.settings ?? null;
  const suggested = status?.suggestedAccelerator ?? null;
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
    if (!next) return void save({ enabled: false });
    const accelerator = key ?? (platform === "mac" ? suggested : null);
    if (!accelerator) {
      setRecording(true);
      return;
    }
    void save({ enabled: true, accelerator });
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
          checked={enabled}
          disabled={busy || !status}
          onChange={turnOn}
        />
      )}
    >
      {unavailable ? null : (
        <div className="ade-kbp-grid">
          <div className="ade-kbp-row" data-wide="true" data-active={recording || undefined}>
            <div className="ade-kbp-row-main">
              <span className="ade-kbp-row-title">Key</span>
              <span className="ade-kbp-row-hint">
                {recording
                  ? rowError ?? "Press the new keys. Esc cancels."
                  : rowError
                    ?? (status?.keyState === "taken" && status.refusedAccelerator
                      ? `Another app has ${acceleratorLabel(status.refusedAccelerator, platform)}. Pick another key.`
                      : !shownKey
                        ? "No key yet. Pick one, or use the suggested key."
                        : !key
                          ? "Suggested for this Mac. Turn the quick prompt on to use it."
                          : `Works in every app, ${BRAND.NAME} too.`)}
              </span>
            </div>
            <div className="ade-kbp-row-keys">
              {recording ? (
                <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" onClick={() => { setRecording(false); setRowError(null); }}>
                  Cancel
                </button>
              ) : (
                <>
                  {platform !== "mac" && suggested && key !== suggested ? (
                    <button type="button" className="ade-modern-btn" data-size="sm" disabled={busy} onClick={() => void save({ enabled: true, accelerator: suggested })}>
                      Use {acceleratorLabel(suggested, platform)}
                    </button>
                  ) : null}
                  {platform === "mac" && key && suggested && key !== suggested ? (
                    <button
                      type="button"
                      className="kit-icon-btn ade-kbp-icon"
                      title={`Back to ${acceleratorLabel(suggested, platform)}`}
                      aria-label={`Set the quick prompt key back to ${acceleratorLabel(suggested, platform)}`}
                      disabled={busy}
                      onClick={() => void save({ accelerator: suggested })}
                    >
                      <ArrowCounterClockwise size={12} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ade-kbp-keys"
                    aria-label={keyLabel ? `Change the quick prompt key, now ${keyLabel}` : "Choose a key for the quick prompt"}
                    disabled={busy}
                    onClick={() => { setRowError(null); setRecording(true); }}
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
                <span className="ade-kbp-row-hint">
                  {check === "listening"
                    ? `Press ${keyLabel} now.`
                    : check === "heard"
                      ? `It works: ${keyLabel} reached ${BRAND.NAME}.`
                      : check === "silent"
                        ? `Nothing arrived. Another app may take ${keyLabel} first. Pick another key.`
                        : `Some apps take keys without the system saying so. Press ${keyLabel} to be sure it reaches ${BRAND.NAME}.`}
                </span>
              </div>
              <div className="ade-kbp-row-keys">
                <button type="button" className="ade-modern-btn" data-size="sm" onClick={() => setCheck(check === "listening" ? "idle" : "listening")}>
                  {check === "listening" ? "Stop" : "Check it"}
                </button>
                <button type="button" className="ade-modern-btn" data-size="sm" onClick={() => void bridge?.openBox()}>
                  Open the box
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </IntegrationCard>
  );
}
