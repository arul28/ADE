import React, { useCallback, useEffect, useState } from "react";
import { GearSix, Microphone } from "@phosphor-icons/react";
import { cn } from "../ui/cn";
import { ContextMenu, type ContextMenuState } from "../ui/ContextMenu";
import { openSettingsLink, settingsLinkTarget } from "../ui/MenuSettingsFooter";
import { SmartTooltip } from "../ui/SmartTooltip";
import { useRootAppStore } from "../../state/appStore";
import {
  globalVoiceRecorder,
  type GlobalVoiceRecorderError,
} from "../../services/globalVoiceRecorder";
import { RecordingPill } from "../voice/RecordingPill";
import { microphonePermissionGuidance } from "./microphonePermissionGuidance";
import { BRAND } from "../../../shared/brand";

/**
 * Voice-to-text dictation control for chat composers (desktop).
 *
 * This is now a THIN UI shell over the app-global `globalVoiceRecorder`
 * singleton: clicking the mic optimistically opens the recording pill (and the
 * composer's shimmer) before `getUserMedia` resolves, capture survives this
 * component unmounting (the singleton owns the audio graph), and the cleaned
 * transcript is inserted into whichever composer is currently registered as the
 * active dictation target (always also copied to the clipboard).
 *
 * Visibility is gated by the caller (settings toggle + model-installed status).
 * When the model is not installed the caller renders a disabled mic instead of
 * mounting this control.
 */

const DICTATION_SETTINGS_ENTRY_ID = "agents.dictation";

function messageForError(error: GlobalVoiceRecorderError): string {
  switch (error) {
    case "mic_denied":
      return microphonePermissionGuidance();
    case "mic_unavailable":
      return "Could not start the microphone.";
    case "no_audio":
      return "Didn't catch anything there, try again please.";
    case "model_not_installed":
      return "Voice model not installed.";
    case "engine_unsupported":
      return "Voice dictation needs a CPU with AVX2 (Intel 2013 / AMD 2015 or newer).";
    case "transcribe_failed":
    default:
      return "Transcription failed. Try again.";
  }
}

export function VoiceDictationButton({
  disabled = false,
  onError,
  onOptimisticStart,
  className,
}: {
  disabled?: boolean;
  /** Optional surface for a user-facing error (e.g. mic permission denied). */
  onError?: (message: string) => void;
  /**
   * Fired the instant the mic is clicked (before getUserMedia resolves) so the
   * composer can kick off its insert-shimmer / optimistic affordance.
   */
  onOptimisticStart?: () => void;
  className?: string;
}) {
  const phase = useRootAppStore((s) => s.dictationPhase);
  const elapsed = useRootAppStore((s) => s.dictationElapsed);
  const levels = useRootAppStore((s) => s.dictationLevels);
  // Right-click opens Voice input settings; a left click always records.
  const [menu, setMenu] = useState<ContextMenuState>(null);
  const settingsReachable = settingsLinkTarget(DICTATION_SETTINGS_ENTRY_ID) != null;

  // Surface recorder errors (permission denial, transcription failure, …)
  // through the composer's existing error channel.
  useEffect(() => {
    if (!onError) return;
    return globalVoiceRecorder.onError((error) => onError(messageForError(error)));
  }, [onError]);

  const handleStart = useCallback(() => {
    if (disabled) return;
    if (globalVoiceRecorder.isBusy()) return;
    // Optimistic affordance: flip the pill on immediately and shimmer the box,
    // BEFORE getUserMedia resolves. The recorder reverts to idle (and emits an
    // error) if permission is denied or capture fails.
    onOptimisticStart?.();
    void globalVoiceRecorder.start();
  }, [disabled, onOptimisticStart]);

  const handleCancel = useCallback(() => globalVoiceRecorder.cancel(), []);
  const handleDone = useCallback(() => {
    void globalVoiceRecorder.finish();
  }, []);

  if (phase !== "idle") {
    return (
      <RecordingPill
        phase={phase}
        elapsedSeconds={elapsed}
        levels={levels}
        onCancel={handleCancel}
        onDone={handleDone}
        className={className}
        fontSizeStyle="calc(var(--chat-font-size) * 10 / 14)"
      />
    );
  }

  return (
    <>
      <SmartTooltip
        forceEnabled
        content={{
          label: "Voice input",
          description: `Dictate a prompt. ${BRAND.NAME} transcribes on-device and inserts cleaned text at the cursor.${
            settingsReachable ? " Right-click for settings." : ""
          }`,
        }}
      >
        <button
          type="button"
          onClick={handleStart}
          onContextMenu={settingsReachable ? (event) => {
            event.preventDefault();
            setMenu({ x: event.clientX, y: event.clientY });
          } : undefined}
          disabled={disabled}
          className={cn(
            "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-all",
            "text-muted-fg/35 hover:bg-[color:color-mix(in_srgb,var(--chat-accent)_10%,transparent)] hover:text-[var(--chat-accent)]",
            disabled ? "cursor-not-allowed opacity-40" : "",
            className,
          )}
          aria-label="Start voice input"
        >
          <Microphone size={14} weight="regular" />
        </button>
      </SmartTooltip>
      {menu ? (
        <ContextMenu
          portal
          menu={menu}
          label="Voice input"
          onClose={() => setMenu(null)}
          entries={[{
            kind: "item",
            key: "voice-settings",
            label: "Voice input settings…",
            icon: GearSix,
            onSelect: () => { openSettingsLink(DICTATION_SETTINGS_ENTRY_ID); },
          }]}
        />
      ) : null}
    </>
  );
}
