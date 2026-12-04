import { useCallback, useEffect, useState } from "react";
import type {
  AiConfig,
  AgentChatScheduledWorkItem,
} from "../../../shared/types";
import { Clock } from "@phosphor-icons/react";
import { showToast } from "../app/toast/toastStore";
import { ModernRow, ModernRows, ModernSection, SettingsToggle } from "./primitives";
import { onlineCopyPin, ProjectCopyBar, ProjectCopyUnavailable, settingsCopyScope, useProjectCopyPage } from "./ProjectCopyScope";
import { requirePin } from "../../state/repositoryScope";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

/**
 * Scheduled work: the global pause, then the live job list in the same panel,
 * because inspecting a job and pausing every job are the same decision seen
 * from two distances.
 */
export function AiFeaturesSection() {
  // The pause covers every project on every computer. The jobs listed under it
  // are the picked copy's, the tab's copy by default.
  const copy = useProjectCopyPage(settingsCopyScope("notifications"));
  // No call while the copy's computer is offline.
  const pin = onlineCopyPin(copy);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [configLoadFailed, setConfigLoadFailed] = useState(false);
  const [scheduledWorkPaused, setScheduledWorkPaused] = useState(false);
  const [scheduledWork, setScheduledWork] = useState<AgentChatScheduledWorkItem[]>([]);
  const [scheduledWorkError, setScheduledWorkError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!pin) return;
    try {
      const [snapshotResult, scheduledWorkResult] = await Promise.all([
        window.ade.projectConfig.get(pin)
          .then((snapshot) => ({ snapshot, error: null as string | null }))
          .catch((error) => ({
            snapshot: null,
            error: plainErrorText(error, `${BRAND.NAME} couldn't read the project settings.`),
          })),
        window.ade.agentChat.listScheduledWork(undefined, pin)
          .then((items) => ({ items, error: null as string | null }))
          .catch((error) => ({
            items: [] as AgentChatScheduledWorkItem[],
            error: plainErrorText(error, `${BRAND.NAME} couldn't read the scheduled work.`),
          })),
      ]);
      setScheduledWork(scheduledWorkResult.items);
      setScheduledWorkError(scheduledWorkResult.error);
      if (!snapshotResult.snapshot) {
        setConfigLoadFailed(true);
        return;
      }
      setConfigLoadFailed(false);

      const effectiveAiRaw = snapshotResult.snapshot.effective?.ai;
      const effectiveAi = effectiveAiRaw && typeof effectiveAiRaw === "object" ? (effectiveAiRaw as AiConfig) : null;
      setScheduledWorkPaused(effectiveAi?.chat?.scheduledWorkPaused === true);
    } finally {
      setLoading(false);
    }
  }, [pin]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  /** Save one chat toggle optimistically; a failed save puts it back and says so. */
  const saveChatToggle = useCallback(async (
    key: "scheduledWorkPaused",
    value: boolean,
    setLocal: (value: boolean) => void,
  ) => {
    if (saving) return;
    setSaving(true);
    setLocal(value);
    try {
      await window.ade.ai.updateConfig({ chat: { [key]: value } }, pin);
    } catch (error) {
      setLocal(!value);
      showToast({
        title: "Couldn't save the setting",
        message: plainErrorText(error, `${BRAND.NAME} couldn't save the setting.`),
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  }, [pin, saving]);
  const handleScheduledWorkPaused = (paused: boolean) =>
    saveChatToggle("scheduledWorkPaused", paused, setScheduledWorkPaused);

  const handleCancelScheduledWork = useCallback(async (item: AgentChatScheduledWorkItem) => {
    setScheduledWorkError(null);
    try {
      const result = await window.ade.agentChat.cancelScheduledWork({
        sessionId: item.sessionId,
        scheduleId: item.id,
      }, requirePin(pin));
      if (result.schedule.status === "cancelled") {
        setScheduledWork((current) => current.filter((candidate) => candidate.id !== item.id));
      }
      await loadStatus();
    } catch (error) {
      console.error("[AiFeaturesSection] scheduled-work cancellation failed:", error);
      setScheduledWorkError(plainErrorText(error, `${BRAND.NAME} couldn't cancel that scheduled work.`));
    }
  }, [loadStatus, pin]);

  if (!pin) {
    return (
      <ModernSection group="Scheduled work" title="Scheduled work" hint="Jobs agents schedule.">
        <ProjectCopyUnavailable copy={copy} />
      </ModernSection>
    );
  }

  const unavailable = loading
    ? "Loading…"
    : configLoadFailed
      ? "Couldn't load the configuration. The pause switch stays off until it loads."
      : null;

  return (
    <ModernSection group="Scheduled work" title="Scheduled work" hint="Jobs agents schedule.">
      <ProjectCopyBar copy={copy} />
      <ModernRows>
        <ModernRow
          anchor="scheduled-work"
          title="Pause all scheduled work"
          hint={unavailable ?? "Pauses every project on every computer. Overdue work runs once when you resume."}
          control={
            <SettingsToggle
              label="Pause all scheduled work"
              checked={scheduledWorkPaused}
              disabled={unavailable != null || saving}
              onChange={(paused) => void handleScheduledWorkPaused(paused)}
            />
          }
        />
        {/* "Continue chats after restarts" moved to Settings › Chat: one value per machine. */}
        {unavailable ? null : scheduledWorkError ? (
          <ModernRow
            title="Scheduled work is unavailable"
            hint={<span style={{ color: "var(--color-warning)" }}>{scheduledWorkError}</span>}
          />
        ) : scheduledWork.length ? (
          scheduledWork.map((item) => (
            <ModernRow
              key={`${item.sessionId}:${item.id}`}
              title={(
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Clock size={14} style={{ color: "var(--kit-text-3)" }} />
                  {item.title}
                </span>
              )}
              hint={
                <span className="kit-num" style={{ fontSize: 11 }}>
                  {item.kind} · {item.status}
                  {item.nextRunAt ? ` · next ${new Date(item.nextRunAt).toLocaleString()}` : ""}
                </span>
              }
              control={
                <button
                  type="button"
                  className="ade-settings-section-action"
                  style={{ border: "1px solid color-mix(in srgb, var(--color-fg) 12%, transparent)", borderRadius: 7 }}
                  onClick={() => void handleCancelScheduledWork(item)}
                  disabled={!item.cancellable}
                >
                  Cancel
                </button>
              }
            />
          ))
        ) : (
          <ModernRow title="Nothing scheduled" hint="Jobs agents schedule show up here." />
        )}
      </ModernRows>
    </ModernSection>
  );
}
