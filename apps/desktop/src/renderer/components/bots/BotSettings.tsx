import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, FolderSimple, Trash } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import type { AgentChatSessionSummary, CtoIdentity, CtoSnapshot, RecentProjectSummary } from "../../../shared/types";
import type { BotProjectNote, BotSummary } from "../../../shared/types/bots";
import { writeBotPart } from "../../state/botsStore";
import { ipcErrorMessage } from "../../lib/format";
import { ModernRow, ModernRows, ModernSection, SettingsToggle } from "../settings/primitives";
import { confirmDialog } from "../ui/dialog/confirm";
import { CTO_SETTINGS_GROUP } from "../cto/ctoSettingsUi";
import { CtoSettingsPage, type CtoIdentityPatch, type CtoSettingsExtraSection, type CtoSettingsSection } from "../cto/CtoSettingsPage";
import { resolveModelSelection, useCtoModelOptions } from "../cto/useCtoModelOptions";
import type { CtoHomeBridge } from "../cto/ctoHomeBridge";
import { botRecordOf, renameBot } from "./avatar/botLookRegistry";
import type { BotHomeView } from "./botHome";
import { botPath } from "./BotsPage";
import { useLocalDeviceId } from "./botHome";

/**
 * A scout's settings: the CTO's (Look, Brain, Memory, Routines,
 * Instructions), then Project, Notifications and Delete.
 *
 * - The name, the look, the personality, the brain, the project, mute and
 *   delete are registry rows (account data, no pin): they save from anywhere,
 *   also while the home rests or is off.
 * - What lives on the home (memory, routines, instructions, the live model)
 *   is read and written through the scout's bridge. A resting DAEX Cloud home
 *   is woken for those sections with a short "Waking…", never shown asleep;
 *   an own computer that is off says where they are.
 */

function sameProject(a: BotProjectNote, b: BotProjectNote): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function BotSettings({
  bot,
  home,
  bridge,
  sessionId,
  liveSummary,
  section,
  onBack,
}: {
  bot: BotSummary;
  home: BotHomeView;
  bridge: CtoHomeBridge | null;
  sessionId: string | null;
  liveSummary: AgentChatSessionSummary | null;
  section: string | null;
  onBack: () => void;
}) {
  const navigate = useNavigate();
  const [identity, setIdentity] = useState<CtoIdentity | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  const { availableModelIds, loadingModels, openProviderSettings } = useCtoModelOptions(null);
  const target = home.live ? home.target : null;

  // The home's identity (instructions, personality, the live model) while it is live.
  useEffect(() => {
    setIdentity(null);
    if (!target) return undefined;
    let cancelled = false;
    void window.ade.bots.call<CtoSnapshot>({ botId: bot.id, method: "getState" }, target)
      .then((snapshot) => { if (!cancelled) setIdentity(snapshot?.identity ?? null); })
      .catch(() => {});
    return () => { cancelled = true; };
    // Keyed on the home's key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, home.key]);

  // A section that needs the home, on a resting cloud home: wake it (any call
  // to a resting cloud home's computer wakes it), once per open.
  const [waking, setWaking] = useState(false);
  const wake = useCallback(() => {
    if (!home.resting || !home.target || waking) return;
    setWaking(true);
    void window.ade.bots.call({ botId: bot.id, method: "getState" }, home.target).catch(() => {});
  }, [bot.id, home.resting, home.target, waking]);

  const onIdentityChange = useCallback(async (patch: CtoIdentityPatch) => {
    const { name, avatar: _avatar, personality, ...rest } = patch;
    // The registry holds the name, the look and the personality: every client draws them from there.
    if (name) await renameBot(bot, name);
    if (personality && personality !== bot.personality) {
      await writeBotPart({ part: "bot", botId: bot.id, value: { ...botRecordOf(bot), personality } });
    }
    const homePatch = { ...rest, ...(personality ? { personality } : {}), ...(name ? { name } : {}) };
    if (Object.keys(homePatch).length === 0) return;
    if (!target) {
      // Only what the home keeps needs it: the registry parts above are saved.
      if (Object.keys(rest).length === 0) return;
      throw new Error(home.offline ? `${home.label} is offline.` : "Waking its computer…");
    }
    const snapshot = await window.ade.bots.call<CtoSnapshot>({ botId: bot.id, method: "updateIdentity", args: { patch: homePatch } }, target);
    setIdentity(snapshot?.identity ?? null);
  }, [bot, home.label, home.offline, target]);

  const onModelChange = useCallback(async (modelId: string, reasoningEffort: string | null) => {
    const selection = resolveModelSelection(modelId, reasoningEffort);
    if (!selection || switchingModel) return;
    setSwitchingModel(true);
    try {
      // The registry's brain is the scout's main model everywhere (a new home reads it).
      await writeBotPart({ part: "brain", botId: bot.id, value: { modelId: selection.modelId, reasoningEffort: selection.reasoningEffort ?? null } });
      if (target) {
        const saved = await window.ade.bots.call<CtoSnapshot>({
          botId: bot.id,
          method: "updateIdentity",
          args: { patch: { modelPreferences: { provider: selection.provider, model: selection.model, modelId: selection.modelId, reasoningEffort: selection.reasoningEffort } } },
        }, target);
        setIdentity(saved?.identity ?? null);
        await window.ade.bots.call({ botId: bot.id, method: "chat.updateSession", args: { modelId: selection.modelId, reasoningEffort: selection.reasoningEffort } }, target)
          .catch(() => {
            // The next ensure applies the saved preference.
          });
      }
    } finally {
      setSwitchingModel(false);
    }
  }, [bot.id, switchingModel, target]);

  const paneOverride = useCallback((pane: CtoSettingsSection): React.ReactNode | undefined => {
    if (pane === "look" || bridge) return undefined;
    if (home.offline) return <p className="ade-modern-muted">These live on {home.label}. They open once that computer is back.</p>;
    if (home.resting && !home.target) return <p className="ade-modern-muted">These open once its {BRAND.CLOUD_NAME} computer starts, with its first message.</p>;
    if (home.resting) return <WakeLine onWake={wake} />;
    return <p className="ade-modern-muted">Loading…</p>;
  }, [bridge, home.label, home.offline, home.resting, home.target, wake]);

  const extraSections = useMemo<CtoSettingsExtraSection[]>(() => [
    { id: "project", label: "Project", icon: <FolderSimple size={15} />, render: () => <ProjectSection bot={bot} /> },
    { id: "notifications", label: "Notifications", icon: <Bell size={15} />, render: () => <NotificationsSection bot={bot} /> },
    {
      id: "delete",
      label: "Delete",
      icon: <Trash size={15} />,
      danger: true,
      render: () => <DeleteSection bot={bot} onDeleted={() => navigate("/bots")} />,
    },
  ], [bot, navigate]);

  const currentModelId = liveSummary?.modelId ?? identity?.modelPreferences?.modelId ?? bot.brain?.modelId ?? "";
  const currentEffort = liveSummary?.reasoningEffort ?? identity?.modelPreferences?.reasoningEffort ?? bot.brain?.reasoningEffort ?? null;

  return (
    <CtoSettingsPage
      bot={bot}
      name={bot.name}
      cloudHome={home.kind === "cloud"}
      pin={null}
      identity={identity}
      sessionId={sessionId}
      currentModelId={currentModelId}
      currentReasoningEffort={currentEffort}
      currentFastMode={liveSummary?.fastMode === true}
      availableModelIds={availableModelIds}
      loadingModels={loadingModels}
      switchingModel={switchingModel}
      onModelChange={onModelChange}
      onOpenProviderSettings={openProviderSettings}
      onIdentityChange={onIdentityChange}
      hideFallbackChain
      initialSection={section ?? "look"}
      onSectionChange={(next) => navigate(botPath(bot.id, next), { replace: true })}
      extraSections={extraSections}
      paneOverride={paneOverride}
      onBack={onBack}
    />
  );
}

function WakeLine({ onWake }: { onWake: () => void }) {
  useEffect(() => {
    onWake();
  }, [onWake]);
  return <p className="ade-modern-muted" role="status">Waking…</p>;
}

function ProjectSection({ bot }: { bot: BotSummary }) {
  const localDeviceId = useLocalDeviceId();
  const [projects, setProjects] = useState<RecentProjectSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void window.ade?.project?.listRecent?.()
      .then((rows) => { if (!cancelled) setProjects(Array.isArray(rows) ? rows : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const options = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ key: string; note: NonNullable<BotProjectNote> }> = [];
    if (bot.project) {
      const key = bot.project.origin ? `origin:${bot.project.origin.toLowerCase()}` : `local:${bot.project.name}`;
      seen.add(key);
      out.push({ key, note: bot.project });
    }
    for (const project of projects) {
      if (project.exists === false) continue;
      const origin = project.gitOriginUrl?.trim() || null;
      const key = origin ? `origin:${origin.toLowerCase()}` : `local:${project.displayName}`;
      if (seen.has(key) || (!origin && (!localDeviceId || project.kind === "remote"))) continue;
      seen.add(key);
      out.push({ key, note: { origin, name: project.displayName, ...(origin ? {} : { localDeviceId }) } });
    }
    return out;
  }, [bot.project, localDeviceId, projects]);
  const selected = options.find((option) => sameProject(option.note, bot.project))?.key ?? "";
  return (
    <ModernSection group={CTO_SETTINGS_GROUP} anchor="bot.project" title="Project" hint={`The repository ${bot.name} starts lanes in by default`}>
      <ModernRows>
        <ModernRow
          title="Default project"
          hint={error ? <span style={{ color: "var(--kit-crit)" }}>{error}</span> : "Optional. It can still work anywhere you ask."}
          control={(
            <select
              className="kit-input"
              style={{ width: 220 }}
              aria-label="Default project"
              value={selected}
              onChange={(event) => {
                const note = options.find((option) => option.key === event.target.value)?.note ?? null;
                setError(null);
                void writeBotPart({ part: "project", botId: bot.id, value: note }).catch((err) => setError(ipcErrorMessage(err) || "Couldn't save."));
              }}
            >
              <option value="">None</option>
              {options.map((option) => <option key={option.key} value={option.key}>{option.note.name}</option>)}
            </select>
          )}
        />
      </ModernRows>
    </ModernSection>
  );
}

function NotificationsSection({ bot }: { bot: BotSummary }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <ModernSection group={CTO_SETTINGS_GROUP} anchor="bot.notifications" title="Notifications">
      <ModernRows>
        <ModernRow
          title="Mute"
          hint={error ? <span style={{ color: "var(--kit-crit)" }}>{error}</span> : "No sound, push or unread badge. “Needs you” still shows."}
          control={(
            <SettingsToggle
              label={`Mute ${bot.name}`}
              checked={bot.muted}
              onChange={(next) => {
                setError(null);
                void writeBotPart({ part: "mute", botId: bot.id, value: next }).catch((err) => setError(ipcErrorMessage(err) || "Couldn't save."));
              }}
            />
          )}
        />
      </ModernRows>
    </ModernSection>
  );
}

function DeleteSection({ bot, onDeleted }: { bot: BotSummary; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    const confirmed = await confirmDialog({
      title: `Delete ${bot.name}?`,
      message: bot.kind === "cto"
        ? `Its chat, memory and routines go for good, on every computer, and this project's CTO is not made again.`
        : `Its chat, memory and routines go for good, on every computer.`,
      confirmLabel: "Delete",
      cancelLabel: "Keep it",
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    const deletedAt = new Date().toISOString();
    try {
      const api = window.ade?.bots;
      if (!api) throw new Error(`This build can't delete ${BRAND.BOTS_NOUN} yet.`);
      // The record says deleted, and the tombstone (never written over) makes it final.
      const record = await api.registryWrite({ part: "bot", botId: bot.id, value: botRecordOf(bot, { deletedAt }) });
      if (!record.ok) throw new Error(record.message ?? "Couldn't delete it.");
      await writeBotPart({ part: "deleted", botId: bot.id, value: { v: 1, deletedAt } });
      onDeleted();
    } catch (err) {
      setError(ipcErrorMessage(err) || "Couldn't delete it.");
      setBusy(false);
    }
  };
  return (
    <ModernSection group={CTO_SETTINGS_GROUP} anchor="bot.delete" title={`Delete ${bot.name}`}>
      <ModernRows>
        <ModernRow
          title={`Delete this ${BRAND.BOT_NOUN}`}
          hint={error ? <span style={{ color: "var(--kit-crit)" }}>{error}</span> : "Its chat, memory and routines go for good."}
          control={(
            <button type="button" className="kit-btn" data-tone="crit" data-size="sm" disabled={busy} onClick={() => void remove()} data-testid="bot-delete-button">
              <Trash size={12} /> {busy ? "Deleting…" : "Delete"}
            </button>
          )}
        />
      </ModernRows>
    </ModernSection>
  );
}
