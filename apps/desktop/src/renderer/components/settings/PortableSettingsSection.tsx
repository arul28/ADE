import React, { useRef, useState } from "react";
import { ArrowRight, DownloadSimple, FileArrowUp, UploadSimple } from "@phosphor-icons/react";
import {
  parsePortableSettings,
  PORTABLE_CATEGORIES,
  PORTABLE_EXCLUSIONS,
  PORTABLE_FIELDS,
  PORTABLE_KEYS,
  PORTABLE_SETTINGS_MAX_BYTES,
  serializePortableSettings,
  type PortableKey,
  type PortableSettings,
} from "../../../shared/portableSettings";
import { allThemeOptions, getShippedTheme, normalizeAdeTheme, prepareImportedTheme, resolveThemeById, themeIdForMode } from "../../../shared/theme";
import { bareKeyRefusal, chordId, findBindingConflicts, reservedChord, resolveBindingChords } from "../../../shared/keybindingEditor";
import { KEYBINDING_UNASSIGNED } from "../../../shared/keybindings";
import { useAppStore } from "../../state/appStore";
import { readKeybindingsSnapshot, writeKeybindingOverrides } from "../../lib/keybindingStore";
import { isWebClientMode } from "../../lib/webClientMode";
import { Dialog } from "../ui/dialog";
import { ModernRow, ModernRows, ModernSection, SettingsSectionAction } from "./primitives";
import { Banner } from "../ui/notice";
import { isReadStillOwned, useAccountOwnedDropEpoch } from "../../state/accountOwnedCaches";
import { accountReadStamp } from "../../state/accountScopedStorage";
import { currentKeyboardPlatform } from "./keyboard/keyboardParts";
import { showToast } from "../app/toast/toastStore";
import "./portableSettings.css";

type AppState = ReturnType<typeof useAppStore.getState>;
type Preview = { mode: "import" | "export"; values: PortableSettings; unsupported: string[]; invalid: PortableKey[] };

function capture(state: AppState): PortableSettings {
  const { definitions, overrides } = readKeybindingsSnapshot();
  const knownShortcuts = new Set(definitions.map(({ id }) => id));
  return {
    "appearance.colorScheme": state.themeFollowsSystem ? "system" : state.theme,
    "appearance.theme": resolveThemeById(state.themeId, state.customThemes),
    "appearance.sansFont": state.interfacePreferences.sansFont,
    "appearance.monoFont": state.interfacePreferences.monoFont,
    "appearance.reduceMotion": state.interfacePreferences.reduceMotion,
    "layout.focusGridMaxChats": state.interfacePreferences.focusGridMaxChats,
    "shortcuts.overrides": overrides.filter(({ id }) => knownShortcuts.has(id)),
    "chat.fontSizePx": state.chatFontSizePx,
    "chat.transcriptDensity": state.chatTranscriptDensity,
    "chat.minimapEnabled": state.chatUserMinimapEnabled,
    "notifications.completionSound": state.agentTurnCompletionSound,
    "notifications.completionVolume": state.agentTurnCompletionSoundVolume,
    "notifications.quietWhenFocused": state.agentTurnCompletionSoundQuietWhenFocused,
  };
}

function shortcutConflict(values: PortableSettings): string | null {
  const overrides = values["shortcuts.overrides"];
  if (!overrides) return null;
  const { definitions, overrides: current } = readKeybindingsSnapshot();
  const keys = new Map([...current, ...overrides].map(({ id, binding }) => [id, binding]));
  const platform = currentKeyboardPlatform();
  const web = isWebClientMode();
  for (const row of overrides) {
    const definition = definitions.find(({ id }) => id === row.id);
    if (!definition) return "A shortcut is unavailable on this platform.";
    if (row.binding === KEYBINDING_UNASSIGNED) continue;
    const chords = resolveBindingChords(row.binding, platform);
    if (chords.length !== row.binding.split(",").length) return `${definition.description} contains an invalid key binding.`;
    const defaults = new Set(resolveBindingChords(definition.defaultBinding, platform).map(chordId));
    const refusal = chords.map((chord) => bareKeyRefusal(chord, definition, platform)
      ?? (defaults.has(chordId(chord)) ? null : reservedChord(chord, platform, { web })?.reason)).find(Boolean);
    if (refusal) return `${definition.description}: ${refusal}`;
    const conflicts = findBindingConflicts({ selfId: row.id, binding: row.binding, definitions, platform,
      effectiveBinding: (entry) => keys.get(entry.id) ?? entry.defaultBinding });
    if (conflicts.length) return `${definition.description} shares keys with ${conflicts[0].description}.`;
  }
  return null;
}

function snapshotUndo(state: AppState, keys: readonly PortableKey[]) {
  const previous = capture(state);
  const previousShortcuts = readKeybindingsSnapshot().overrides;
  const previousTheme = state.themeId;
  const previousThemes = state.customThemes;
  const previousSystem = state.themeFollowsSystem;
  const restore = () => {
    for (const key of keys) {
      if (key === "appearance.colorScheme" || key === "appearance.theme") continue;
      if (key === "shortcuts.overrides") writeKeybindingOverrides(previousShortcuts);
      else applyField(state, key, previous);
    }
    if (keys.includes("appearance.theme")) state.setCustomThemes(previousThemes);
    if (keys.includes("appearance.theme") || keys.includes("appearance.colorScheme")) {
      state.setTheme(previousTheme);
      state.setThemeFollowsSystem(previousSystem);
    }
  };
  return restore;
}

function applyField(state: AppState, key: PortableKey, values: PortableSettings) {
  switch (key) {
    case "appearance.colorScheme": {
      const mode = values[key]!;
      if (mode !== "system") state.setTheme(themeIdForMode(useAppStore.getState().themeId, mode));
      state.setThemeFollowsSystem(mode === "system");
      break;
    }
    case "appearance.theme": {
      const theme = values[key]!;
      const shipped = getShippedTheme(theme.id);
      if (shipped && JSON.stringify(normalizeAdeTheme(shipped, { source: "custom" })) === JSON.stringify(theme)) {
        state.setTheme(shipped.id);
        break;
      }
      const current = useAppStore.getState().customThemes;
      const prepared = prepareImportedTheme(theme, "imported", allThemeOptions(current).map(({ id }) => id));
      state.setCustomThemes([...current, prepared]);
      state.setTheme(prepared.id);
      break;
    }
    case "appearance.sansFont": state.setInterfacePreferences({ sansFont: values[key]! }); break;
    case "appearance.monoFont": state.setInterfacePreferences({ monoFont: values[key]! }); break;
    case "appearance.reduceMotion": state.setInterfacePreferences({ reduceMotion: values[key]! }); break;
    case "layout.focusGridMaxChats": state.setInterfacePreferences({ focusGridMaxChats: values[key] ?? null }); break;
    case "shortcuts.overrides": {
      const overrides = new Map([...readKeybindingsSnapshot().overrides, ...values[key]!].map((entry) => [entry.id, entry]));
      writeKeybindingOverrides([...overrides.values()]);
      break;
    }
    case "chat.fontSizePx": state.setChatFontSizePx(values[key]!); break;
    case "chat.transcriptDensity": state.setChatTranscriptDensity(values[key]!); break;
    case "chat.minimapEnabled": state.setChatUserMinimapEnabled(values[key]!); break;
    case "notifications.completionSound": state.setAgentTurnCompletionSound(values[key]!); break;
    case "notifications.completionVolume": state.setAgentTurnCompletionSoundVolume(values[key]!); break;
    case "notifications.quietWhenFocused": state.setAgentTurnCompletionSoundQuietWhenFocused(values[key]!); break;
  }
}

function displayValue(key: PortableKey, values: PortableSettings): string {
  if (key === "appearance.theme") return values[key]?.name ?? "Default";
  if (key === "shortcuts.overrides") return values[key]?.map(({ id, binding }) => `${id} (${binding})`).join(", ") || "None";
  const value = values[key];
  return value == null ? "Automatic" : typeof value === "boolean" ? value ? "On" : "Off" : String(value);
}

export function PortableSettingsSection() {
  const epoch = useAccountOwnedDropEpoch();
  return <SettingsFiles key={epoch} />;
}

function snapshotForUndo() {
  const state = useAppStore.getState();
  return JSON.stringify([capture(state), state.customThemes, readKeybindingsSnapshot().overrides]);
}

function SettingsFiles() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<PortableKey[]>([]);
  const [previous, setPrevious] = useState<{ restore: () => void; after: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const client = isWebClientMode() ? "web" : "desktop";
  const current = preview?.mode === "import" ? capture(useAppStore.getState()) : null;
  const available = preview ? PORTABLE_KEYS.filter((key) => Object.hasOwn(preview.values, key)) : [];
  const conflict = preview?.mode === "import" && selected.includes("shortcuts.overrides") ? shortcutConflict(preview.values) : null;

  function show(next: Preview) {
    setError(null);
    setSelected(PORTABLE_KEYS.filter((key) => Object.hasOwn(next.values, key) && (key !== "shortcuts.overrides" || next.mode === "export")));
    setPreview(next);
  }

  async function open(file: File) {
    const stamp = accountReadStamp();
    try {
      if (file.size > PORTABLE_SETTINGS_MAX_BYTES) throw new Error("This settings file is too large.");
      const contents = await file.text();
      if (isReadStillOwned(null, stamp)) show({ mode: "import", ...parsePortableSettings(contents, client) });
    } catch (error) {
      showToast({ tone: "error", title: error instanceof Error ? error.message : "Couldn't read this settings file." });
    }
  }

  function apply() {
    if (!preview || conflict || !selected.length) return;
    try {
      if (preview.mode === "export") {
        const json = serializePortableSettings(preview.values, client, selected);
        const href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        const anchor = document.createElement("a");
        anchor.href = href;
        anchor.download = "daex-settings.json";
        anchor.click();
        URL.revokeObjectURL(href);
      } else {
        const state = useAppStore.getState();
        const restore = snapshotUndo(state, selected);
        try {
          // An explicit theme is applied before the color scheme so the final scheme belongs to that theme.
          const ordered = selected.includes("appearance.theme")
            ? ["appearance.theme" as const, ...selected.filter((key) => key !== "appearance.theme")]
            : selected;
          for (const key of ordered) applyField(state, key, preview.values);
        } catch (error) {
          restore();
          throw error;
        }
        setPrevious({ restore, after: snapshotForUndo() });
      }
      setPreview(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn't save the selected settings.");
    }
  }

  function undo() {
    if (!previous) return;
    if (snapshotForUndo() !== previous.after) {
      showToast({ tone: "error", title: "Settings changed after this import." });
      return;
    }
    try {
      previous.restore();
      setPrevious(null);
      showToast({ tone: "success", title: "Settings import undone" });
    } catch {
      showToast({ tone: "error", title: "Couldn't undo the settings import." });
    }
  }

  return (
    <ModernSection group="settings-files" anchor="portable-settings" title="Settings files">
      <ModernRows>
        <ModernRow title="Transfer preferences" hint="Choose which settings to move with a JSON file." icon={<FileArrowUp size={16} />}
          control={<div className="ade-portable-settings-actions">
            <SettingsSectionAction icon={<UploadSimple size={14} />} label="Import settings" onClick={() => fileInput.current?.click()} />
            <SettingsSectionAction icon={<DownloadSimple size={14} />} label="Export settings" onClick={() => show({ mode: "export", values: capture(useAppStore.getState()), invalid: [], unsupported: [] })} />
            {previous ? <SettingsSectionAction label="Undo settings import" onClick={undo} /> : null}
          </div>} />
        <input ref={fileInput} hidden type="file" accept=".json,application/json" aria-label="Choose settings file" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void open(file);
        }} />
      </ModernRows>
      <Dialog open={preview != null} onOpenChange={(open) => { if (!open) setPreview(null); }}
        title={preview?.mode === "import" ? "Import settings" : "Export settings"} size="lg"
        description={preview?.mode === "import" ? "Review the changes and choose which preferences to apply." : "Choose the preferences to include in the file."}
        actions={[
          { label: "Cancel", onClick: () => setPreview(null), variant: "secondary" },
          { label: preview?.mode === "import" ? "Apply selected settings" : "Download settings file", onClick: apply, variant: "solid", disabled: !selected.length || Boolean(conflict) },
        ]}>
        {preview ? <div className="ade-portable-settings-preview">
          {PORTABLE_CATEGORIES.map((category) => {
            const fields = available.filter((key) => PORTABLE_FIELDS[key].category === category);
            if (!fields.length) return null;
            return <fieldset key={category}>
              <legend className="kit-eyebrow">{category}</legend>
              <div className="ade-modern-rows">
              {fields.map((key) => <label key={key} className="kit-row ade-portable-settings-field">
                <input type="checkbox" checked={selected.includes(key)} onChange={(event) => setSelected(event.target.checked ? [...selected, key] : selected.filter((entry) => entry !== key))} />
                <span className="ade-portable-settings-name">
                  <strong>{PORTABLE_FIELDS[key].label}</strong>
                  {current ? <small>{PORTABLE_FIELDS[key].accountKey ? "Account preference when signed in" : client === "web" ? "This browser" : "This computer"}</small> : null}
                </span>
                <span className="ade-portable-settings-values">
                  {current ? <><span className="ade-portable-settings-current" aria-label="Current value">{displayValue(key, current)}</span><ArrowRight size={12} aria-hidden /></> : null}
                  <span aria-label={current ? "Proposed value" : "Export value"}>{displayValue(key, preview.values)}</span>
                </span>
              </label>)}
              </div>
            </fieldset>;
          })}
          {preview.unsupported.length || preview.invalid.length ? <Banner layout="inline" model={{
            id: "portable-settings-skipped", tone: "warning", title: "Some preferences will be skipped",
            detail: [...preview.unsupported, ...preview.invalid.map((key) => PORTABLE_FIELDS[key].label)].join(", "),
          }} /> : null}
          {conflict || error ? <Banner layout="inline" model={{ id: "portable-settings-error", tone: "error", title: conflict || error }} /> : null}
          <details className="ade-portable-settings-exclusions">
            <summary>What settings files leave out</summary>
            <ul>{PORTABLE_EXCLUSIONS.map((line) => <li key={line}>{line}</li>)}</ul>
          </details>
        </div> : null}
      </Dialog>
    </ModernSection>
  );
}
