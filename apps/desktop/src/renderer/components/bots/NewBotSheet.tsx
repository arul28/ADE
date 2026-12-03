import React, { useEffect, useMemo, useState } from "react";
import { Cloud, Desktop, Laptop } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import { defaultBotLookFor, newBotId, normalizeBotName } from "../../../shared/botRegistry";
import {
  BOT_NAME_MAX_CHARS,
  BOTS_MAX_PER_ACCOUNT,
  type BotHome,
  type BotId,
  type BotLook,
  type BotProjectNote,
  type BotRecord,
  type BotSummary,
} from "../../../shared/types/bots";
import type { RecentProjectSummary } from "../../../shared/types";
import { isWebClientMode } from "../../lib/webClientMode";
import { peekLocalSyncStatus } from "../../lib/localSyncStatusReader";
import { botsSnapshot, noteBotMade, refreshBots, useBotIds } from "../../state/botsStore";
import { connectionOnline } from "../../state/laneMachineRouting";
import { useRemoteConnectionSnapshot } from "../../state/projectMachines";
import { isAdeCloudComputer, useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { Dialog } from "../ui/dialog";
import { cn } from "../ui/cn";
import { BotAvatar } from "./avatar/BotAvatar";
import { BotLookRows } from "./avatar/BotLookPicker";
import { useLocalDeviceId } from "./botHome";

/**
 * Making a scout: a name, a look (from the name until the person picks one),
 * where it lives and, if they like, a project. Nothing else: the person tells
 * it its job in its first message, on its page.
 *
 * The registry rows are written here (account data, no pin): the record,
 * then its home, then the project note. A scout on one of the person's own
 * computers is made there by its first call; one on DAEX Cloud gets its
 * computer with its first message.
 */

type WhereOption = {
  id: string;
  label: string;
  detail: string | null;
  icon: React.ReactNode;
  home: () => BotHome;
};

type ProjectOption = { key: string; note: NonNullable<BotProjectNote> };

function projectOptions(projects: readonly RecentProjectSummary[], localDeviceId: string | null): ProjectOption[] {
  const seen = new Set<string>();
  const options: ProjectOption[] = [];
  for (const project of projects) {
    if (project.exists === false) continue;
    const origin = project.gitOriginUrl?.trim() || null;
    const key = origin ? `origin:${origin.toLowerCase()}` : `local:${project.rootPath}`;
    if (seen.has(key)) continue;
    // A project with no origin exists on one machine only: this one.
    if (!origin && (!localDeviceId || project.kind === "remote")) continue;
    seen.add(key);
    options.push({
      key,
      note: { origin, name: project.displayName, ...(origin ? {} : { localDeviceId }) },
    });
  }
  return options;
}

export function NewBotSheet({ onClose, onMade }: { onClose: () => void; onMade: (id: BotId) => void }) {
  const web = isWebClientMode();
  const localDeviceId = useLocalDeviceId();
  const { snapshot } = useRemoteConnectionSnapshot(true);
  const cloudIndex = useAdeCloudLaneComputers();
  const count = useBotIds().length;
  const [name, setName] = useState("");
  const [pickedLook, setPickedLook] = useState<BotLook | null>(null);
  const [lookOpen, setLookOpen] = useState(false);
  const [whereId, setWhereId] = useState<string | null>(null);
  const [projects, setProjects] = useState<RecentProjectSummary[]>([]);
  const [projectKey, setProjectKey] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void window.ade?.project?.listRecent?.()
      .then((rows) => { if (!cancelled) setProjects(Array.isArray(rows) ? rows : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // The look follows the name until the person picks one; twins differ by colour.
  const takenLooks = useMemo(() => [...botsSnapshot().byId.values()].map((bot) => bot.look), []);
  const look = pickedLook ?? defaultBotLookFor(name.trim().toLowerCase() || "scout", takenLooks);

  const whereOptions = useMemo<WhereOption[]>(() => {
    const now = () => new Date().toISOString();
    const options: WhereOption[] = [];
    if (!web && localDeviceId) {
      const local = peekLocalSyncStatus()?.localDevice;
      options.push({
        id: "this",
        label: "This computer",
        detail: local?.name ?? null,
        icon: <Laptop size={15} />,
        home: () => ({ kind: "machine", deviceId: localDeviceId, name: local?.name || "This computer", hostname: local?.lastHost ?? null, chosenAt: now() }),
      });
    }
    // The person's other computers that are connected now (a cloud lane's computer is not one of them).
    for (const connection of snapshot?.connections ?? []) {
      const deviceId = connection.target.pairedMachine?.hostIdentity?.trim();
      if (!deviceId || deviceId === localDeviceId || !connectionOnline(connection)) continue;
      if (isAdeCloudComputer({ hostname: connection.target.hostname, machineKey: connection.target.pairedMachine?.machineKey ?? null, targetId: connection.target.id }, cloudIndex)) continue;
      if (options.some((option) => option.id === `machine:${deviceId}`)) continue;
      options.push({
        id: `machine:${deviceId}`,
        label: connection.target.name,
        detail: null,
        icon: <Desktop size={15} />,
        home: () => ({ kind: "machine", deviceId, name: connection.target.name, hostname: connection.target.hostname, chosenAt: now() }),
      });
    }
    options.push({
      id: "cloud",
      label: BRAND.CLOUD_NAME,
      detail: "Works while your computers are off",
      icon: <Cloud size={15} />,
      home: () => ({ kind: "cloud", instanceId: null, deviceId: null, machineKey: null, chosenAt: now() }),
    });
    return options;
  }, [cloudIndex, localDeviceId, snapshot?.connections, web]);

  // On the desktop a new scout lives on this computer unless picked otherwise; on the web, DAEX Cloud.
  const defaultWhere = whereOptions.find((option) => option.id === (web ? "cloud" : "this"))?.id ?? whereOptions[0]?.id ?? null;
  const where = whereOptions.find((option) => option.id === (whereId ?? defaultWhere)) ?? null;
  const projectChoices = useMemo(() => projectOptions(projects, localDeviceId), [localDeviceId, projects]);
  const full = count >= BOTS_MAX_PER_ACCOUNT;
  const cleanName = normalizeBotName(name);

  const make = async () => {
    if (!cleanName || !where || busy || full) return;
    setBusy(true);
    setError(null);
    const id = newBotId();
    const createdAt = new Date().toISOString();
    const record: BotRecord = { v: 1, id, kind: "bot", name: cleanName, look, createdAt, createdBy: { kind: "person" }, deletedAt: null };
    const home = where.home();
    const project = projectChoices.find((option) => option.key === projectKey)?.note ?? null;
    try {
      const api = window.ade?.bots;
      if (!api) throw new Error(`This build can't make ${BRAND.BOTS_NOUN} yet.`);
      const wrote = await api.registryWrite({ part: "bot", botId: id, value: record });
      if (!wrote.ok) throw new Error(wrote.message ?? `Couldn't make the ${BRAND.BOT_NOUN}.`);
      const summary: BotSummary = { ...record, project, home, brain: null, muted: false, status: null, readSeq: 0 };
      noteBotMade(summary);
      const homeWrite = await api.registryWrite({ part: "home", botId: id, value: home });
      if (!homeWrite.ok) throw new Error(homeWrite.message ?? `Couldn't save where the ${BRAND.BOT_NOUN} lives.`);
      if (project) {
        const projectWrite = await api.registryWrite({ part: "project", botId: id, value: project });
        if (!projectWrite.ok) throw new Error(projectWrite.message ?? "Couldn't save its project.");
      }
      void refreshBots();
      onMade(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Couldn't make the ${BRAND.BOT_NOUN}.`);
      void refreshBots();
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={`New ${BRAND.BOT_NOUN}`}
      width={460}
      dismissible={!busy}
      testId="new-bot-sheet"
      actions={[
        { label: busy ? "Making…" : "Make it", onClick: () => void make(), disabled: !cleanName || !where || busy || full, variant: "solid" },
        { label: "Cancel", onClick: onClose, disabled: busy, variant: "secondary" },
      ]}
    >
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-4">
          <button
            type="button"
            className="ade-bot-sheet-look"
            onClick={() => setLookOpen((open) => !open)}
            aria-expanded={lookOpen}
            aria-label="Change its look"
            title="Change its look"
          >
            <BotAvatar look={look} size={64} hoverPlays title={`${cleanName ?? BRAND.BOT_NOUN}'s look`} />
          </button>
          <label className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="text-[11.5px] font-medium text-[var(--kit-text-2)]">Name</span>
            <input
              autoFocus
              className="kit-input"
              value={name}
              maxLength={BOT_NAME_MAX_CHARS}
              placeholder="Release watcher"
              aria-label="Name"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") void make(); }}
            />
          </label>
        </div>
        {lookOpen ? (
          <div className="ade-modern-rows" data-testid="new-bot-look">
            <BotLookRows look={look} onChange={setPickedLook} />
          </div>
        ) : null}

        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-[11.5px] font-medium text-[var(--kit-text-2)]">Where it lives</legend>
          <div className="flex flex-col gap-1" role="radiogroup" aria-label="Where it lives">
            {whereOptions.map((option) => {
              const selected = option.id === where?.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setWhereId(option.id)}
                  className={cn("ade-bot-where", selected && "is-selected")}
                >
                  <span className="ade-bot-where-icon">{option.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium text-fg">{option.label}</span>
                    {option.detail ? <span className="block truncate text-[11px] text-[var(--kit-text-3)]">{option.detail}</span> : null}
                  </span>
                  <span className="ade-bot-where-dot" aria-hidden />
                </button>
              );
            })}
          </div>
        </fieldset>

        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-[var(--kit-text-2)]">Project <span className="font-normal text-[var(--kit-text-3)]">(optional)</span></span>
          <select className="kit-input" value={projectKey} onChange={(event) => setProjectKey(event.target.value)} aria-label="Project">
            <option value="">None</option>
            {projectChoices.map((option) => <option key={option.key} value={option.key}>{option.note.name}</option>)}
          </select>
        </label>

        {full ? (
          <p className="text-[11.5px] text-[var(--kit-warn)]">An account can have {BOTS_MAX_PER_ACCOUNT} {BRAND.BOTS_NOUN}. Delete one to make another.</p>
        ) : null}
        {error ? <p className="text-[11.5px] text-[var(--kit-crit)]" role="alert">{error}</p> : null}
      </div>
    </Dialog>
  );
}
