import React, { useMemo, useRef, useState } from "react";
import { Desktop } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import { BRAND } from "../../../shared/brand";
import { cloudAccountComputers } from "../../../shared/cloudComputerLimit";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { defaultBotLookFor, newBotId, normalizeBotName } from "../../../shared/botRegistry";
import {
  BOT_NAME_MAX_CHARS,
  BOTS_MAX_PER_ACCOUNT,
  type BotId,
  type BotLook,
  type BotProjectNote,
  type BotRecord,
  type BotSummary,
} from "../../../shared/types/bots";
import { botsSnapshot, noteBotMade, refreshBots, useBotIds, useProjectMainScout } from "../../state/botsStore";
import { retryCloudAccountRead, useCloudAccount, useCloudAccountReadFailed } from "../../state/cloudAccountStore";
import { useAdeCloudEnabled } from "../../state/cloudAccess";
import { ADE_CLOUD_PLAN_ANCHOR, adeCloudSettingsRoute } from "../settings/settingsHash";
import { SettingsToggle } from "../settings/primitives";
import { Dialog } from "../ui/dialog";
import { cn } from "../ui/cn";
import { BotLookEditor } from "./avatar/BotLookPicker";
import { useBotProjectOptions } from "./botProjectOptions";
import { useBotWhereOptions } from "./botWhereOptions";
import { BotBrainPicker, useBotHomeModelOptions } from "./BotBrainPicker";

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

/** A plain chat becoming a scout: its home is fixed to the machine it lives on. */
export type NewBotAdopt = { machineId: string; machineKey: string | null; machineName: string; sessionId: string; title: string };

/** The cloud cost line: how many of the plan's computers are in use, from the account as already read. */
export function botCloudComputersLine(computers: { total: number; limit: number } | null): { text: string; full: boolean } | null {
  if (!computers) return null;
  const { total, limit } = computers;
  if (limit <= 0) return { text: `Gets its own cloud computer · your plan has none`, full: true };
  if (total >= limit) return { text: `Needs its own cloud computer · all ${limit} of yours are in use`, full: true };
  return { text: `Gets its own cloud computer · ${total} of your ${limit} in use`, full: false };
}

/**
 * An older brain has no `bots.adoptChat`: its refusal reads as "needs an
 * update", not as a failure. The router's own refusal for an older brain
 * ("… is too old for DAEX Scouts. Update it …", `botCallRouter.olderBrainError`)
 * carries no code of its own, so the wording is matched.
 */
function isMissingAction(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unknown (ade )?action|unsupported|not (a )?function|no handler|isn't available|is too old for/i.test(message);
}

export function NewBotSheet({ onClose, onMade, adopt = null }: { onClose: () => void; onMade: (id: BotId) => void; adopt?: NewBotAdopt | null }) {
  const navigate = useNavigate();
  const { options: whereOptions, localDeviceId, web } = useBotWhereOptions();
  const count = useBotIds().length;
  const [name, setName] = useState(() => (adopt ? normalizeBotName(adopt.title.slice(0, BOT_NAME_MAX_CHARS)) ?? "" : ""));
  const [pickedLook, setPickedLook] = useState<BotLook | null>(null);
  const [whereId, setWhereId] = useState<string | null>(null);
  const [projectKey, setProjectKey] = useState<string>("");
  /** The person's own choice of "main scout"; null follows whether the project has one. */
  const [pickedMain, setPickedMain] = useState<boolean | null>(null);
  /** Its brain, picked for one home (another home lists other models): null leaves it to the home. */
  const [brainPick, setBrainPick] = useState<{ whereId: string; modelId: string; reasoningEffort: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Reuse the same scout id across retries inside this open dialog so a partial
  // failure followed by Retry never creates duplicate or orphaned scouts.
  const pendingIdRef = useRef<BotId | null>(null);

  // The look follows the name until the person picks one (its colour is still written, shown nowhere).
  const takenLooks = useMemo(() => [...botsSnapshot().byId.values()].map((bot) => bot.look), []);
  const look = pickedLook ?? defaultBotLookFor(name.trim().toLowerCase() || "scout", takenLooks);

  // On the desktop a new scout lives on this computer unless picked otherwise; on the web, DAEX Cloud.
  const defaultWhere = whereOptions.find((option) => option.id === (web ? "cloud" : "this"))?.id ?? whereOptions[0]?.id ?? null;
  const where = whereOptions.find((option) => option.id === (whereId ?? defaultWhere)) ?? null;
  // Its models from where it will live, before it exists (a DAEX Cloud home
  // from the account's list: its computer is made only by its first message).
  const brainModels = useBotHomeModelOptions(adopt ? null : where?.models ?? null);
  const brain = brainPick && where && brainPick.whereId === where.id && brainModels.availableModelIds.includes(brainPick.modelId)
    ? brainPick
    : null;
  const projectChoices = useBotProjectOptions(localDeviceId);
  const project = projectChoices.find((option) => option.key === projectKey)?.note ?? null;
  // A project left with no main scout (its CTO was deleted) gets this one unless the person says no.
  const projectMain = useProjectMainScout(project);
  const main = pickedMain ?? projectMain.none;
  const full = count >= BOTS_MAX_PER_ACCOUNT;
  const cleanName = normalizeBotName(name);
  // A scout on DAEX Cloud gets a computer of its own: say how many of the
  // plan's are in use (the account as already read; no new call).
  const cloudPicked = !adopt && where?.id === "cloud";
  const cloudAccount = useCloudAccount(cloudPicked);
  const cloudOn = useAdeCloudEnabled(cloudPicked);
  const cloudReadFailed = useCloudAccountReadFailed(cloudPicked);
  const cloudLine = cloudPicked ? botCloudComputersLine(cloudAccountComputers(cloudAccount)) : null;
  // Until the plan's limit is known, DAEX Cloud waits (reading, or failed with
  // Retry); a full plan blocks. Never fails open. Other homes never wait on it.
  const cloudState: "off" | "reading" | "failed" | "known" = !cloudPicked
    ? "known"
    : !cloudOn
      ? "off"
      : cloudLine
        ? "known"
        : cloudReadFailed ? "failed" : "reading";
  const cloudFull = cloudLine?.full ?? false;
  const blocked = !cleanName || busy || full || (adopt ? false : !where || cloudFull || cloudState !== "known");

  const adoptChat = async (from: NewBotAdopt, botName: string) => {
    const missing = `Needs an update on ${from.machineId === THIS_MACHINE_ID ? "this computer" : from.machineName}.`;
    const call = window.ade?.bots?.adoptChat;
    if (!call) throw new Error(missing);
    let answer: { botId: BotId };
    try {
      // This computer by its own id; another machine by its account key when known (the
      // router resolves a key the same way on the desktop and the web client).
      const machineId = from.machineId === THIS_MACHINE_ID ? THIS_MACHINE_ID : from.machineKey ?? from.machineId;
      answer = await call({ target: { machineId }, sessionId: from.sessionId, name: botName, look });
    } catch (err) {
      throw isMissingAction(err) ? new Error(missing) : err;
    }
    void refreshBots();
    onMade(answer.botId);
  };

  const make = async () => {
    if (blocked) return;
    if (adopt && cleanName) {
      setBusy(true);
      setError(null);
      try {
        await adoptChat(adopt, cleanName);
      } catch (err) {
        setError(err instanceof Error ? err.message : `Couldn't make the ${BRAND.BOT_NOUN}.`);
        setBusy(false);
      }
      return;
    }
    if (!where) return;
    setBusy(true);
    setError(null);
    const id = pendingIdRef.current ?? newBotId();
    pendingIdRef.current = id;
    const createdAt = new Date().toISOString();
    const record: BotRecord = { v: 1, id, kind: "bot", name: cleanName, look, createdAt, createdBy: { kind: "person" }, deletedAt: null };
    const home = where.home();
    const note: BotProjectNote = project && main ? { ...project, mainAt: createdAt } : project;
    try {
      const api = window.ade?.bots;
      if (!api) throw new Error(`This build can't make ${BRAND.BOTS_NOUN} yet.`);
      // Write sub-rows (home, project, brain) BEFORE the `bot` row so a dropped
      // connection mid-setup never leaves a half-created "No home yet" scout in
      // the list (`parseBotRows` ignores sub-rows until `bot` exists).
      const homeWrite = await api.registryWrite({ part: "home", botId: id, value: home });
      if (!homeWrite.ok) throw new Error(homeWrite.message ?? `Couldn't save where the ${BRAND.BOT_NOUN} lives.`);
      if (note) {
        const projectWrite = await api.registryWrite({ part: "project", botId: id, value: note });
        if (!projectWrite.ok) throw new Error(projectWrite.message ?? "Couldn't save its project.");
      }
      // Before its first message: the home starts its chat on this model (a
      // DAEX Cloud computer reads the row when it boots).
      if (brain) {
        const brainWrite = await api.registryWrite({ part: "brain", botId: id, value: { modelId: brain.modelId, reasoningEffort: brain.reasoningEffort } });
        if (!brainWrite.ok) throw new Error(brainWrite.message ?? "Couldn't save its model.");
      }
      const wrote = await api.registryWrite({ part: "bot", botId: id, value: record });
      if (!wrote.ok) throw new Error(wrote.message ?? `Couldn't make the ${BRAND.BOT_NOUN}.`);
      const summary: BotSummary = { ...record, project: note, home, brain: brain ? { modelId: brain.modelId, reasoningEffort: brain.reasoningEffort } : null, muted: false, status: null, readSeq: 0 };
      noteBotMade(summary);
      pendingIdRef.current = null;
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
      title={adopt ? `Make this a ${BRAND.BOT_NOUN}` : `New ${BRAND.BOT_NOUN}`}
      width={460}
      dismissible={!busy}
      testId="new-bot-sheet"
      actions={[
        { label: busy ? "Making…" : "Make it", onClick: () => void make(), disabled: blocked, variant: "solid" },
        { label: "Cancel", onClick: onClose, disabled: busy, variant: "secondary" },
      ]}
    >
      <div className="flex flex-col gap-5">
        <BotLookEditor
          look={look}
          onChange={setPickedLook}
          name={name}
          onNameChange={setName}
          onNameSubmit={() => void make()}
          namePlaceholder="Name it"
          nameMaxLength={BOT_NAME_MAX_CHARS}
          autoFocusName
          heroSize={96}
        />

        {adopt ? (
          <div className="flex flex-col gap-1.5" data-testid="new-bot-adopt-home">
            <span className="text-[11.5px] font-medium text-[var(--kit-text-2)]">Where it lives</span>
            <div className="ade-bot-where is-selected" aria-label={`Lives on ${adopt.machineName}`}>
              <span className="ade-bot-where-icon"><Desktop size={14} /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-medium text-fg">{adopt.machineName}</span>
                <span className="block truncate text-[11px] text-[var(--kit-text-3)]">Where the chat lives. The chat and its history become its chat.</span>
              </span>
            </div>
          </div>
        ) : (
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
          {cloudState === "reading" ? (
            <div className="mt-1 px-0.5 text-[11.5px] text-[var(--kit-text-3)]" role="status" data-testid="new-bot-cloud-reading">
              {`Reading your ${BRAND.CLOUD_NAME} plan…`}
            </div>
          ) : cloudState === "failed" || cloudState === "off" ? (
            <div className="mt-1 flex items-center gap-2 px-0.5 text-[11.5px] text-[var(--kit-crit)]" role="status" data-testid="new-bot-cloud-failed">
              <span className="min-w-0 flex-1">
                {cloudState === "off" ? `${BRAND.CLOUD_NAME} isn't available in this window.` : `Couldn't read your ${BRAND.CLOUD_NAME} plan.`}
              </span>
              {cloudState === "failed" ? (
                <button type="button" className="shrink-0 rounded-md border border-accent/25 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/15" onClick={retryCloudAccountRead}>Retry</button>
              ) : null}
            </div>
          ) : null}
          {cloudLine ? (
            <div className={cn("mt-1 flex items-center gap-2 px-0.5 text-[11.5px]", cloudFull ? "text-[var(--kit-warn)]" : "text-[var(--kit-text-3)]")} data-testid="new-bot-cloud-line">
              <span className="min-w-0 flex-1">{cloudLine.text}</span>
              {cloudFull ? (
                <button
                  type="button"
                  className="shrink-0 rounded-md border border-accent/25 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/15"
                  onClick={() => { onClose(); navigate(adeCloudSettingsRoute(ADE_CLOUD_PLAN_ANCHOR)); }}
                >
                  Upgrade
                </button>
              ) : null}
            </div>
          ) : null}
        </fieldset>
        )}

        {adopt || !where ? null : (
          <div className="flex flex-col gap-1.5" data-testid="new-bot-brain">
            <span className="text-[11.5px] font-medium text-[var(--kit-text-2)]">Brain <span className="font-normal text-[var(--kit-text-3)]">(optional)</span></span>
            <BotBrainPicker
              modelId={brain?.modelId ?? ""}
              reasoningEffort={brain?.reasoningEffort ?? null}
              availableModelIds={brainModels.availableModelIds}
              disabled={busy || brainModels.loadingModels || brainModels.availableModelIds.length === 0}
              emptyLabel={brainModels.loadingModels ? "Reading its models…" : brainModels.availableModelIds.length ? "Its home picks" : "No models signed in there"}
              onChange={(modelId, reasoningEffort) => setBrainPick({ whereId: where.id, modelId, reasoningEffort })}
            />
            {brainModels.machineUnread ? (
              <span className="px-0.5 text-[11px] text-[var(--kit-text-3)]" data-testid="new-bot-brain-unread">
                {`Couldn't read ${where.label}'s sign-ins (it may need a ${BRAND.NAME} update). These are ${BRAND.CLOUD_NAME}'s models; pick one it's signed in to.`}
              </span>
            ) : null}
          </div>
        )}

        {adopt ? null : (
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-[var(--kit-text-2)]">Project <span className="font-normal text-[var(--kit-text-3)]">(optional)</span></span>
          <select className="kit-input" value={projectKey} onChange={(event) => { setProjectKey(event.target.value); setPickedMain(null); }} aria-label="Project">
            <option value="">None</option>
            {projectChoices.map((option) => <option key={option.key} value={option.key}>{option.note.name}</option>)}
          </select>
        </label>
        )}

        {!adopt && project ? (
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="block text-[12.5px] font-medium text-fg">{`Main ${BRAND.BOT_NOUN}`}</span>
              <span className="block text-[11px] text-[var(--kit-text-3)]">
                {`Shows at the bottom left of ${project.name}${projectMain.scout ? `, in place of ${projectMain.scout.name}` : ""}`}
              </span>
            </span>
            <SettingsToggle label={`Main ${BRAND.BOT_NOUN} of ${project.name}`} checked={main} onChange={setPickedMain} />
          </div>
        ) : null}

        {full ? (
          <p className="text-[11.5px] text-[var(--kit-warn)]">An account can have {BOTS_MAX_PER_ACCOUNT} {BRAND.BOTS_NOUN}. Delete one to make another.</p>
        ) : null}
        {error ? <p className="text-[11.5px] text-[var(--kit-crit)]" role="alert">{error}</p> : null}
      </div>
    </Dialog>
  );
}
