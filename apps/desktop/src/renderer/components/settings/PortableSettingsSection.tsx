import React, { useRef, useState } from "react";
import { DownloadSimple, UploadSimple } from "@phosphor-icons/react";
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
import { SettingsSectionAction } from "./primitives";
import { currentKeyboardPlatform } from "./keyboard/keyboardParts";
import { showToast } from "../app/toast/toastStore";

type AppState = ReturnType<typeof useAppStore.getState>;
type Preview = { mode: "import" | "export"; values: PortableSettings; unsupported: string[]; invalid: PortableKey[] };

function capture(state: AppState): PortableSettings {
  return {
    "appearance.colorScheme": state.themeFollowsSystem ? "system" : state.theme,
    "appearance.theme": resolveThemeById(state.themeId, state.customThemes),
    "appearance.sansFont": state.interfacePreferences.sansFont,
    "appearance.monoFont": state.interfacePreferences.monoFont,
    "appearance.reduceMotion": state.interfacePreferences.reduceMotion,
    "layout.focusGridMaxChats": state.interfacePreferences.focusGridMaxChats,
    "shortcuts.overrides": readKeybindingsSnapshot().overrides,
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
  const previousTheme = state.themeId;
  const previousThemes = state.customThemes;
  const previousSystem = state.themeFollowsSystem;
  const restore = () => {
    for (const key of keys) {
      if (key === "appearance.colorScheme" || key === "appearance.theme") continue;
      if (key === "shortcuts.overrides") writeKeybindingOverrides(previous[key] ?? []);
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
    try {
      if (file.size > PORTABLE_SETTINGS_MAX_BYTES) throw new Error("This settings file is too large.");
      show({ mode: "import", ...parsePortableSettings(await file.text(), client) });
    } catch (error) {
      showToast({ tone: "error", title: error instanceof Error ? error.message : "Couldn't read this settings file." });
    }
  }

  function apply() {
    if (!preview || conflict || !selected.length || preview.invalid.length) return;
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
        setPrevious({ restore, after: JSON.stringify(capture(useAppStore.getState())) });
      }
      setPreview(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn't save the selected settings.");
    }
  }

  function undo() {
    if (!previous) return;
    if (JSON.stringify(capture(useAppStore.getState())) !== previous.after) {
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
    <section id="portable-settings" data-settings-anchor="portable-settings" className="kit-card">
      <header className="kit-card-head">Settings files</header>
      <div className="kit-card-body flex flex-wrap gap-2">
        <input ref={fileInput} hidden type="file" accept=".json,application/json" aria-label="Choose settings file" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void open(file);
        }} />
        <SettingsSectionAction icon={<UploadSimple size={14} />} label="Import settings" onClick={() => fileInput.current?.click()} />
        <SettingsSectionAction icon={<DownloadSimple size={14} />} label="Export settings" onClick={() => show({ mode: "export", values: capture(useAppStore.getState()), invalid: [], unsupported: [] })} />
        {previous ? <SettingsSectionAction label="Undo settings import" onClick={undo} /> : null}
      </div>
      <Dialog open={preview != null} onOpenChange={(open) => { if (!open) setPreview(null); }}
        title={preview?.mode === "import" ? "Import settings" : "Export settings"} size="lg"
        description={preview?.mode === "import" ? "Choose the values to apply. Keyboard shortcuts use this platform’s keys." : "Choose the values to include in the file."}
        actions={[
          { label: "Cancel", onClick: () => setPreview(null) },
          { label: preview?.mode === "import" ? "Apply selected settings" : "Download settings file", onClick: apply, variant: "solid", disabled: !selected.length || Boolean(conflict) || Boolean(preview?.invalid.length) },
        ]}>
        {preview ? <div className="flex max-h-[50vh] flex-col gap-3 overflow-auto">
          {PORTABLE_CATEGORIES.map((category) => {
            const fields = available.filter((key) => PORTABLE_FIELDS[key].category === category);
            if (!fields.length) return null;
            return <fieldset key={category} className="flex flex-col gap-1">
              <legend>{category}</legend>
              {fields.map((key) => <label key={key} className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={selected.includes(key)} onChange={(event) => setSelected(event.target.checked ? [...selected, key] : selected.filter((entry) => entry !== key))} />
                <span><strong>{PORTABLE_FIELDS[key].label}</strong> · {current ? `${displayValue(key, current)} → ` : ""}{displayValue(key, preview.values)}
                  {current ? <small className="block opacity-75">{PORTABLE_FIELDS[key].accountKey ? "Account preference when signed in" : client === "web" ? "This browser" : "This computer"}</small> : null}
                </span>
              </label>)}
            </fieldset>;
          })}
          <div className="text-sm">Excluded from settings files
            <ul className="list-disc pl-4">{PORTABLE_EXCLUSIONS.map((line) => <li key={line}>{line}</li>)}</ul>
          </div>
          {preview.unsupported.length ? <p>Unavailable here: {preview.unsupported.join(", ")}</p> : null}
          {preview.invalid.length ? <p role="alert">Invalid values: {preview.invalid.map((key) => PORTABLE_FIELDS[key].label).join(", ")}</p> : null}
          {conflict || error ? <p role="alert">{conflict || error}</p> : null}
        </div> : null}
      </Dialog>
    </section>
  );
}
