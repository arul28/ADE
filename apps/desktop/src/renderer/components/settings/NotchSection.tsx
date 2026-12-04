import { useEffect, useState } from "react";
import { Check } from "@phosphor-icons/react";
import { NOTCH_COPY, NOTCH_PEEK_SECONDS, type NotchEventKind, type NotchSettingsPatch, type NotchStatus } from "../../../shared/notch";
import { plainErrorText } from "../../lib/plainError";
import { ModernRow, ModernRows, ModernSection, SettingsSelect, SettingsToggle } from "./primitives";

const EVENTS: readonly { kind: NotchEventKind; label: string }[] = [
  { kind: "needs_you", label: "Needs you" },
  { kind: "done", label: "Done" },
  { kind: "failed", label: "Failed" },
  { kind: "settled", label: "Merged" },
];

/**
 * Settings › Notifications › Notch: this Mac's own screen, kept by main. On a
 * computer without a notch it says why and offers nothing to switch.
 */
export function NotchSection() {
  const bridge = window.ade?.notch;
  const [status, setStatus] = useState<NotchStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge) return undefined;
    let alive = true;
    void bridge.getStatus().then((next) => { if (alive) setStatus(next); }).catch(() => undefined);
    const off = bridge.onStatus((next) => { if (alive) setStatus(next); });
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  const save = (patch: NotchSettingsPatch) => {
    setError(null);
    bridge?.setSettings(patch).then(setStatus, (cause: unknown) => setError(plainErrorText(cause, "That didn't save. Try again.")));
  };

  const reason = !bridge ? NOTCH_COPY.web : status && !status.support.supported ? status.support.reason : null;
  const settings = status?.settings;
  const peeks = settings?.peeks === true;
  const seconds = settings?.seconds ?? 5;
  const stays = [...new Set([...NOTCH_PEEK_SECONDS, seconds])].sort((a, b) => a - b);
  return (
    <ModernSection
      group="Notifications"
      anchor="notch"
      title="Notch"
      hint={reason ?? error ?? "While you're in another app, a chat that needs you or finishes drops out of the notch. Click it to open the chat."}
    >
      {reason || !settings ? null : (
        <ModernRows>
          <ModernRow
            title="Show chats in the notch"
            hint="In place of their macOS notifications on this Mac."
            control={<SettingsToggle label="Show chats in the notch" checked={peeks} onChange={(next) => save({ peeks: next })} />}
          />
          {peeks ? (
            <>
              <ModernRow
                title="Which ones"
                control={(
                  <div className="ade-nt-notch-events" role="group" aria-label="Which chats show in the notch">
                    {EVENTS.map(({ kind, label }) => {
                      const on = settings.events[kind];
                      return (
                        <button
                          key={kind}
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          data-kind={kind}
                          onClick={() => save({ events: { [kind]: !on } })}
                        >
                          <span aria-hidden>{on ? <Check size={9} weight="bold" /> : null}</span>
                          {label}
                        </button>
                      );
                    })}
                  </div>
                )}
              />
              <ModernRow
                title="Stays for"
                hint="Point at it to keep it open."
                control={(
                  <SettingsSelect
                    ariaLabel="How long a chat stays in the notch"
                    value={String(seconds)}
                    options={stays.map((value) => ({ value: String(value), label: `${value} seconds` }))}
                    onChange={(value) => save({ seconds: Number(value) })}
                  />
                )}
              />
              <ModernRow
                title="Sound"
                control={<SettingsToggle label="Play a sound" checked={settings.sound} onChange={(next) => save({ sound: next })} />}
              />
            </>
          ) : null}
          <ModernRow
            title="Quick prompt drops from the notch"
            hint="Off, it opens in the middle of the screen."
            control={<SettingsToggle label="Quick prompt drops from the notch" checked={settings.quickPrompt} onChange={(next) => save({ quickPrompt: next })} />}
          />
        </ModernRows>
      )}
    </ModernSection>
  );
}
