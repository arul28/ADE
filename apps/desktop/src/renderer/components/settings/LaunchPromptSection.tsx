import React from "react";
import { isMacPlatform, modifierChordLabel } from "../../lib/platform";
import { promptSearchShortcutLabel } from "../chat/chatPromptHistory";
import { useAppStore, useRootAppStore } from "../../state/appStore";
import { noteProjectConfigSaved } from "../../lib/projectConfigCache";
import { onlineCopyPin, ProjectCopyScopeProvider, settingsCopyScope, useProjectCopyPage } from "./ProjectCopyScope";
import { isStandaloneSettings } from "./settingsManifest";
import { useChatConfigToggle } from "./useChatConfigToggle";
import { ModernRow, ModernRows, ModernSection, SettingsToggle } from "./primitives";

/** Reads the same copy of the project as the rest of this page. */
function SendWithEnterRow() {
  const copy = useProjectCopyPage(settingsCopyScope("chat"));
  if (!copy.page || !onlineCopyPin(copy)) return null;
  return (
    <ProjectCopyScopeProvider page={copy.page}>
      <SendWithEnterControl />
    </ProjectCopyScopeProvider>
  );
}

function SendWithEnterControl() {
  const { onWeb, status, saving, enabled, save } = useChatConfigToggle("sendOnEnter", { defaultOn: true });
  if (onWeb) return null;
  return (
    <ModernRow
      anchor="send-with-enter"
      title="Send with Enter"
      hint={status === "failed"
        ? "Couldn't load this setting."
        : enabled
          ? "Shift+Enter adds a line."
          : `Enter adds a line. ${modifierChordLabel("Enter")} sends.`}
      control={(
        <SettingsToggle
          label="Send with Enter"
          checked={enabled}
          disabled={status !== "loaded" || saving}
          onChange={(value) => void save(value).then(noteProjectConfigSaved)}
        />
      )}
    />
  );
}

/** What the composer does with a launch prompt, and the small composer helpers. */
export function LaunchPromptSection() {
  const launchPromptClipboardEnabled = useAppStore((s) => s.promptClipboardCopyEnabled);
  const setPromptClipboardCopyEnabled = useAppStore((s) => s.setPromptClipboardCopyEnabled);
  const launchPromptClipboardNoticeEnabled = useAppStore((s) => s.launchPromptClipboardNoticeEnabled);
  const setLaunchPromptClipboardNoticeEnabled = useAppStore((s) => s.setLaunchPromptClipboardNoticeEnabled);
  const draftsButtonEnabled = useRootAppStore((s) => s.draftsButtonEnabled);
  const setDraftsButtonEnabled = useRootAppStore((s) => s.setDraftsButtonEnabled);

  return (
    <ModernSection
      group="Composer"
      title="Composer"
      hint="Your earlier prompts, and what happens to a prompt when you send it."
    >
      <ModernRows>
        {isStandaloneSettings() ? null : <SendWithEnterRow />}
        <ModernRow
          anchor="prompt-history"
          title="Prompt history"
          hint={`↑ in the composer recalls your earlier prompts: this chat's first, then every chat's on this computer. ↓ past the newest brings back what you were typing. ${promptSearchShortcutLabel(isMacPlatform())} searches them.`}
        />
        <ModernRow
          anchor="chat-launch-clipboard"
          title="Copy prompts to clipboard"
          hint="Also put each prompt you send on the clipboard. Off by default: prompt history keeps them."
          control={(
            <SettingsToggle
              label="Copy prompts to clipboard"
              checked={launchPromptClipboardEnabled}
              onChange={setPromptClipboardCopyEnabled}
            />
          )}
        />
        {/* Only meaningful while copying is on. */}
        {launchPromptClipboardEnabled ? (
          <ModernRow
            title="Show a copy reminder"
            hint="A short note in the composer when the prompt is copied."
            control={(
              <SettingsToggle
                label="Show reminder in composer"
                checked={launchPromptClipboardNoticeEnabled}
                onChange={setLaunchPromptClipboardNoticeEnabled}
              />
            )}
          />
        ) : null}
        <ModernRow
          anchor="drafts-button"
          title="Drafts button"
          hint={`The bookmark beside the context meter. ${modifierChordLabel("S")} works either way.`}
          control={(
            <SettingsToggle
              label="Drafts button"
              checked={draftsButtonEnabled}
              onChange={setDraftsButtonEnabled}
            />
          )}
        />
      </ModernRows>
    </ModernSection>
  );
}
