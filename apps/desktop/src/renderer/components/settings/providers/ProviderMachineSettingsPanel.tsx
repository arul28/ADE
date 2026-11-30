/**
 * Provider behavior on the page's machine (`shared/providerMachineSettings.ts`):
 * Claude's history and worktrees, Pi's cache warming, Copilot's image
 * generation. Each value belongs to the
 * machine picked at the top of the Providers page, is stored there and applies
 * to the next chat or terminal that machine starts. Reads and writes go to that
 * machine by the page's pin.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { SlidersHorizontal } from "@phosphor-icons/react";
import { COLORS, MONO_FONT, SANS_FONT, outlineButton, primaryButton } from "../../lanes/laneDesignTokens";
import { ModernRow, ModernRows } from "../primitives/SettingsModern";
import { SettingsToggle } from "../primitives/SettingsControls";
import { useSettingsMachineScope } from "../SettingsMachineScope";
import { showToast } from "../../app/toast/toastStore";
import { plainErrorText } from "../../../lib/plainError";
import { isAdeAvailable } from "../../../lib/adeAvailability";
import { BRAND } from "../../../../shared/brand";
import {
  piSettingsFileCacheWarming,
  type ProviderMachineSettings,
  type ProviderMachineSettingsSnapshot,
} from "../../../../shared/providerMachineSettings";

type Handle = {
  snapshot: ProviderMachineSettingsSnapshot | null;
  failed: boolean;
  saving: boolean;
  save: (patch: Partial<ProviderMachineSettings>, writePiSettingsFile?: boolean) => Promise<boolean>;
};

function useProviderMachineSettings(): Handle {
  const { pin, machineName } = useSettingsMachineScope();
  const pinKey = pin?.key ?? null;
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const [snapshot, setSnapshot] = useState<ProviderMachineSettingsSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSnapshot(null);
    setFailed(false);
    window.ade.ai.getProviderMachineSettings(pinRef.current)
      .then((next) => {
        if (!cancelled) setSnapshot(next);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [pinKey]);

  const save = useCallback(async (patch: Partial<ProviderMachineSettings>, writePiSettingsFile = false): Promise<boolean> => {
    setSaving(true);
    try {
      const result = await window.ade.ai.setProviderMachineSettings({ patch, writePiSettingsFile }, pinRef.current);
      setSnapshot({ settings: result.settings, piSettingsFile: result.piSettingsFile });
      if (result.piSettingsFileError) {
        showToast({ tone: "error", title: "Pi's settings file was not changed", message: result.piSettingsFileError });
        return false;
      }
      return true;
    } catch (error) {
      showToast({
        tone: "error",
        title: "Couldn't save the setting",
        message: plainErrorText(error, `${BRAND.NAME} couldn't save the setting on ${machineName}.`),
      });
      return false;
    } finally {
      setSaving(false);
    }
  }, [machineName]);

  return { snapshot, failed, saving, save };
}

function MachineCard({ children }: { children: React.ReactNode }) {
  const { isThisMachine, machineName } = useSettingsMachineScope();
  return (
    <section className="kit-card">
      <header className="kit-card-head">
        <SlidersHorizontal size={14} />
        {isThisMachine ? "On this computer" : `On ${machineName}`}
      </header>
      <div className="kit-card-body">{children}</div>
    </section>
  );
}

function ClaudeMachineSettings() {
  const { snapshot, failed, saving, save } = useProviderMachineSettings();
  const settings = snapshot?.settings ?? null;
  const disabled = !settings || saving;
  return (
    <MachineCard>
      <ModernRows>
        <ModernRow
          title="Keep Claude chat history"
          hint={failed
            ? "Unavailable right now."
            : `Claude deletes a session's history after 30 days idle. On: Claude runs ${BRAND.NAME} starts here never delete theirs. Your own claude outside ${BRAND.NAME} keeps its own setting.`}
          control={(
            <SettingsToggle
              label="Keep Claude chat history"
              checked={settings?.claudeKeepChatHistory ?? true}
              disabled={disabled}
              onChange={(next) => void save({ claudeKeepChatHistory: next })}
            />
          )}
        />
        <ModernRow
          title="Let Claude make its own worktrees"
          hint={failed
            ? "Unavailable right now."
            : `Off: Claude works in the ${BRAND.NAME} lane. Its worktree tools are off and a subagent can't ask for a worktree of its own. Applies to chats and Claude terminals started here.`}
          control={(
            <SettingsToggle
              label="Let Claude make its own worktrees"
              checked={settings?.claudeAllowOwnWorktrees ?? false}
              disabled={disabled}
              onChange={(next) => void save({ claudeAllowOwnWorktrees: next })}
            />
          )}
        />
      </ModernRows>
    </MachineCard>
  );
}

function PiMachineSettings() {
  const { snapshot, failed, saving, save } = useProviderMachineSettings();
  const { machineName, isThisMachine } = useSettingsMachineScope();
  /** The choice just saved, waiting for "also change Pi's file?". */
  const [pendingFile, setPendingFile] = useState<boolean | null>(null);
  const settings = snapshot?.settings ?? null;
  const file = snapshot?.piSettingsFile ?? null;
  const fileValue = file?.state === "ok" ? file.cacheWarming : null;
  // Never chosen in DAEX: show what chats do today (the file's "idle", else off).
  const checked = settings?.piCacheWarmBetweenMessages ?? fileValue === "idle";
  const where = isThisMachine ? "this computer" : machineName;

  const change = async (next: boolean) => {
    const saved = await save({ piCacheWarmBetweenMessages: next });
    if (!saved) return;
    // Offer Pi's own file only when it would change and can be written.
    const wanted = piSettingsFileCacheWarming(next);
    setPendingFile(file?.state !== "unreadable" && fileValue !== wanted ? next : null);
  };

  return (
    <MachineCard>
      <ModernRows>
        <ModernRow
          title="Warm cache between messages"
          hint={failed
            ? "Unavailable right now."
            : "Pi keeps its prompt cache warm between your messages too, not only during a run. Each refresh is a billed request. Applies to Pi chats started here."}
          control={(
            <SettingsToggle
              label="Warm cache between messages"
              checked={checked}
              disabled={!settings || saving}
              onChange={(next) => void change(next)}
            />
          )}
        />
      </ModernRows>
      {pendingFile != null && file ? (
        <div role="group" aria-label="Also change Pi terminals" style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10, fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textSecondary, lineHeight: 1.5 }}>
          <span>
            Pi terminals read Pi's own settings file. Set <code style={{ fontFamily: MONO_FONT }}>cacheWarming</code> to{" "}
            <code style={{ fontFamily: MONO_FONT }}>"{piSettingsFileCacheWarming(pendingFile)}"</code> in{" "}
            <code style={{ fontFamily: MONO_FONT, overflowWrap: "anywhere" }}>{file.path}</code> on {where} too? Only that key changes.
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              style={primaryButton({ height: 26 })}
              disabled={saving}
              onClick={() => {
                const choice = pendingFile;
                void save({ piCacheWarmBetweenMessages: choice }, true).then((ok) => {
                  if (ok) {
                    setPendingFile(null);
                    showToast({ tone: "success", title: "Pi's settings file updated" });
                  }
                });
              }}
            >
              Change Pi's file
            </button>
            <button type="button" style={outlineButton({ height: 26 })} disabled={saving} onClick={() => setPendingFile(null)}>
              Not now
            </button>
          </div>
        </div>
      ) : file?.state === "unreadable" ? (
        <div style={{ marginTop: 8, fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.5 }}>
          Pi's settings file on {where} isn't valid JSON, so {BRAND.NAME} leaves it alone and Pi terminals keep what it says.
        </div>
      ) : null}
    </MachineCard>
  );
}

function CopilotMachineSettings() {
  const { snapshot, failed, saving, save } = useProviderMachineSettings();
  const settings = snapshot?.settings ?? null;
  return (
    <MachineCard>
      <ModernRows>
        <ModernRow
          title="Let Copilot make images"
          hint={failed
            ? "Unavailable right now."
            : "Copilot can make and edit images with its own image model, as its CLI does. Each image uses your Copilot AI credits. Applies to Copilot chats started here."}
          control={(
            <SettingsToggle
              label="Let Copilot make images"
              checked={settings?.copilotImageGeneration ?? true}
              disabled={!settings || saving}
              onChange={(next) => void save({ copilotImageGeneration: next })}
            />
          )}
        />
      </ModernRows>
    </MachineCard>
  );
}

/** The machine settings a provider page has, or nothing. */
export function ProviderMachineSettingsPanel({ providerId }: { providerId: string }) {
  if (!isAdeAvailable(window.ade?.ai?.getProviderMachineSettings)) return null;
  if (providerId === "claude") return <ClaudeMachineSettings />;
  if (providerId === "pi") return <PiMachineSettings />;
  if (providerId === "copilot") return <CopilotMachineSettings />;
  return null;
}
