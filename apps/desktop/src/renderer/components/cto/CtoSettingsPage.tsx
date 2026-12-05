/**
 * The CTO's settings: a rail of five topics, one pane at a time.
 *
 *   Look          the avatar (live preview + state strip), name, shape, colour,
 *                 eyes, energy, personality. Saves as you go.
 *   Brain         main model, reasoning, Fast and (Copilot) the context
 *                 window and Fusion profile; the CTO chat's fallback chain
 *                 (the shared chain editor); Refresh context; the home
 *                 machine and cross-machine reach.
 *   Memory        project notes, notes about the person, open work.
 *   Routines      everything the CTO has scheduled on its chat.
 *   Instructions  standing instructions, and the whole prompt (folded).
 *
 * Props (`CtoSettingsPageProps`), all from `CtoPage`:
 *   pin                     the CTO home machine's binding. Every read and
 *                           write on this page goes there. Null = unreachable.
 *   identity                the CTO identity (null until the snapshot lands).
 *   sessionId               the CTO chat, for Routines and Refresh context.
 *   currentModelId / currentReasoningEffort / currentFastMode / currentContextTier
 *                           what the CTO thread runs on now.
 *   availableModelIds / loadingModels   from `useCtoModelOptions(pin)`.
 *   switchingModel          a model switch is in flight.
 *   onModelChange(modelId, effort)       switch the main model (the page
 *                           writes `modelPreferences` and moves the thread).
 *   fallbackChain / fallbackChainState   the CTO chat's chain, from its session.
 *   onFallbackChainSaved?(view)          the chain editor saved; the page
 *                           patches its copy of the session.
 *   onFastModeChange?(on)   toggle Fast on the thread.
 *   currentAutoTier         the thread's Copilot Auto (Fusion) profile.
 *   onAutoTierChange?(tier) Copilot Auto's Fusion profile for the main model
 *                           (saved on the identity, applied to the thread).
 *   onContextTierChange?(tier)  Copilot's context window for the main model
 *                           (saved on the identity, applied to the thread).
 *   onOpenProviderSettings  jump to Settings › AI › Providers.
 *   onIdentityChange(patch) => Promise   `cto.updateIdentity({ patch }, pin)`
 *                           and adopt the returned identity. Must reject on
 *                           failure so this page can say "Couldn't save".
 *   crossMachineAvailable?  the home's runtime can reach other machines.
 *   home?                   `{ machineName, onChange }` when the account has
 *                           more than one machine; omitted otherwise.
 *   initialSection?         open on this topic (e.g. "memory" for "See all").
 *   onBack                  close settings.
 *   active?                 the CTO tab is on screen (gates the sidebar portal).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowsClockwise,
  Brain,
  Notebook,
  Scroll,
} from "@phosphor-icons/react";
import {
  type AgentChatCopilotAutoTier,
  type AgentChatCopilotContextTier,
  CTO_AVATAR_EYES,
  CTO_AVATAR_SHAPES,
  CTO_PERSONALITIES,
  type CtoAvatarEyes,
  type CtoAvatarLook,
  type CtoAvatarShape,
  type CtoAvatarState,
  type CtoIdentity,
  type CtoPersonality,
  type OpenProjectBinding,
} from "../../../shared/types";
import type {
  AgentChatFallbackChain,
  AgentChatFallbackChainState,
  AgentChatFallbackChainView,
} from "../../../shared/chatFallbackChain";
import { getModelById, type ProviderFamily } from "../../../shared/modelRegistry";
import { FallbackChainEditor } from "../chat/fallbackChain/FallbackChainEditor";
import { fallbackChainMarkModel } from "../chat/fallbackChain/fallbackChainPresentation";
import { confirmDialog } from "../ui/dialog/confirm";
import {
  ModernPage,
  ModernRow,
  ModernRows,
  ModernSection,
  SavedFlash,
  SettingsSegmented,
  SettingsToggle,
  useSavedFlash,
} from "../settings/primitives";
import { ModelPicker } from "../shared/ModelPicker/ModelPicker";
import { ReasoningEffortPicker } from "../shared/ModelPicker/ReasoningEffortPicker";
import { CtoAccountPicker } from "./CtoAccountPicker";
import { ProjectSidebarSlot, useHasProjectSidebar } from "../app/projectSidebar/ProjectSidebarSlot";
import { useFastModeEnabled } from "../../lib/fastModePolicy";
import { ipcErrorMessage } from "../../lib/format";
import { cn } from "../ui/cn";
import { CtoAvatar, CTO_AVATAR_BLIP_MS } from "./avatar/CtoAvatar";
import { CTO_AVATAR_SWATCHES, normalizeHexColor, resolveCtoAvatarLook } from "./avatar/ctoAvatarLook";
import { CtoMemoryPanel } from "./CtoMemoryPanel";
import { CtoPromptPreview } from "./CtoPromptPreview";
import { CtoRoutineRows } from "./CtoRoutineRows";
import { AutosaveTextArea, CTO_SETTINGS_GROUP } from "./ctoSettingsUi";
import {
  CTO_ELIGIBLE_PROVIDERS_COPY,
  ctoModelSupportsLiveRedirect,
  ctoUnsupportedProviderReason,
} from "./useCtoModelOptions";
import { CtoContextWindowRow, CtoFusionProfileRow } from "./CtoCopilotRows";
import { BRAND } from "../../../shared/brand";
import type { BotLook, BotSummary } from "../../../shared/types/bots";
import { botLookToLegacyAvatar } from "../../../shared/botRegistry";
import { BotAvatar } from "../bots/avatar/BotAvatar";
import { botAnimalLabel, BotLookEditor } from "../bots/avatar/BotLookPicker";
import { writeBotLook } from "../bots/avatar/botLookRegistry";
import { botAnimalTrait, botLookTintVar } from "../bots/botTheme";
import { ctoLookAccent, type CtoDrawnLook } from "./ctoLook";
import { useCtoHomeBridge } from "./ctoHomeBridge";

export type CtoSettingsSection = "look" | "brain" | "memory" | "routines" | "instructions";

/** A section a scout's settings add after the CTO's own (Project, Notifications, Delete). */
export type CtoSettingsExtraSection = {
  id: string;
  label: string;
  icon: React.ReactNode;
  render: () => React.ReactNode;
  /** Drawn in the danger colour (Delete). */
  danger?: boolean;
};

/** The identity fields this page writes. */
export type CtoIdentityPatch = Partial<Pick<
  CtoIdentity,
  "name" | "systemPromptExtension" | "crossMachineEnabled" | "avatar" | "personality"
>>;

export type CtoSettingsPageProps = {
  active?: boolean;
  /**
   * The CTO carried over to a scout (from the account's scout registry). With
   * it, Look picks an animal and its colour (skin); without it, the old shape kit.
   */
  bot?: BotSummary | null;
  /** Compact home badge rendered on the scout identity card in the settings rail. */
  botHomeBadge?: { label: string; tone: "live" | "cloud" | "warn" } | null;
  pin: OpenProjectBinding | null;
  identity: CtoIdentity | null;
  sessionId: string | null;
  currentModelId: string;
  currentReasoningEffort: string | null;
  currentFastMode: boolean;
  /** The thread's Copilot context window; null when it is not on Copilot. */
  currentContextTier?: AgentChatCopilotContextTier | null;
  /** The thread's Copilot Auto (Fusion) profile; null when unset or not on Copilot. */
  currentAutoTier?: AgentChatCopilotAutoTier | null;
  availableModelIds: string[];
  /**
   * The machine the models run on, when it is not the one `pin` names (a
   * scout's home): its sign-ins and the catalog bucket its models were parsed
   * into. Its picker lists only those models and offers no sign-in here.
   */
  modelPickerScope?: { providerAuthStatus: Partial<Record<ProviderFamily, "ok">>; catalogScopeKey: string } | null;
  loadingModels: boolean;
  switchingModel: boolean;
  onModelChange: (modelId: string, reasoningEffort: string | null) => void | Promise<void>;
  /** The CTO chat's fallback chain and where it stands (`shared/chatFallbackChain.ts`). */
  fallbackChain?: AgentChatFallbackChain | null;
  fallbackChainState?: AgentChatFallbackChainState | null;
  /** The chain editor saved or removed the chain; the host's answer. */
  onFallbackChainSaved?: (view: AgentChatFallbackChainView) => void;
  /** Which signed-in account runs the main model; null is the provider's default. */
  onAccountChange?: (instanceId: string | null) => void | Promise<void>;
  onFastModeChange?: (enabled: boolean) => void | Promise<void>;
  /** Copilot's context window for the main model; absent hides the choice. */
  onContextTierChange?: (tier: AgentChatCopilotContextTier) => void | Promise<void>;
  /** Copilot Auto's Fusion profile for the main model; absent hides the choice. */
  onAutoTierChange?: (tier: AgentChatCopilotAutoTier) => void | Promise<void>;
  onOpenProviderSettings: () => void;
  onIdentityChange: (patch: CtoIdentityPatch) => Promise<void>;
  crossMachineAvailable?: boolean;
  home?: { machineName: string; onChange: () => void } | null;
  initialSection?: CtoSettingsSection | string;
  onBack: () => void;
  /**
   * The name to show and edit (a scout's registry name). Absent: the
   * identity's. A rename still goes through `onIdentityChange({ name })`.
   */
  name?: string | null;
  /** Sections after the CTO's own, in order. */
  extraSections?: readonly CtoSettingsExtraSection[];
  /**
   * Replaces a built-in section's pane while it cannot be shown live (a
   * scout's resting DAEX Cloud home is waking). Undefined: the normal pane.
   */
  paneOverride?: (section: CtoSettingsSection) => React.ReactNode | undefined;
  /** No fallback chain editor (a scout's chat is not reached by a pin). */
  hideFallbackChain?: boolean;
  /** Called when the section changes (a scout's settings route follows it). */
  onSectionChange?: (section: string) => void;
};

const SHAPE_LABELS: Record<CtoAvatarShape, string> = {
  pebble: "Pebble", bean: "Bean", spark: "Spark", chip: "Chip", drop: "Drop", cloud: "Cloud", hex: "Hex",
};
const EYE_LABELS: Record<CtoAvatarEyes, string> = {
  caret: "Caret", round: "Round", visor: "Visor", pixel: "Pixel",
};
const PERSONALITY_COPY: Record<CtoPersonality, { title: string; example: string }> = {
  focused: {
    title: "Focused",
    example: "Fixed. A race in the login test; fix is on auth-fix.",
  },
  friendly: {
    title: "Friendly",
    example: "Good news: the login flake was a race. The fix is ready.",
  },
  playful: {
    title: "Playful",
    example: "Caught it! A sneaky race in the login test. Fix is up.",
  },
};
const PREVIEW_STATES: ReadonlyArray<{ state: CtoAvatarState; label: string }> = [
  { state: "idle", label: "Idle" },
  { state: "working", label: "Working" },
  { state: "thinking", label: "Thinking" },
  { state: "waiting", label: "Waiting" },
  { state: "asleep", label: "Asleep" },
  { state: "happy", label: "Happy" },
  { state: "error", label: "Error" },
];
const LOOK_SAVE_DELAY_MS = 450;

/* ── Look ── */

/**
 * Patches queued from several controls, sent together once the person stops
 * for a moment. `pending` is true while anything is queued or in flight, so
 * an identity echo cannot overwrite a choice that has not landed yet.
 */
function useQueuedIdentitySave(onIdentityChange: CtoSettingsPageProps["onIdentityChange"]) {
  const queuedRef = useRef<CtoIdentityPatch>({});
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const { state, flash, fail } = useSavedFlash();

  const flush = useCallback(async () => {
    timerRef.current = null;
    if (inFlightRef.current) {
      timerRef.current = window.setTimeout(() => void flush(), LOOK_SAVE_DELAY_MS);
      return;
    }
    const patch = queuedRef.current;
    queuedRef.current = {};
    if (Object.keys(patch).length === 0) return;
    inFlightRef.current = true;
    try {
      await onIdentityChange(patch);
      flash();
    } catch (err) {
      fail(ipcErrorMessage(err) || "Couldn't save.");
    } finally {
      inFlightRef.current = false;
    }
  }, [fail, flash, onIdentityChange]);

  const queue = useCallback((patch: CtoIdentityPatch) => {
    queuedRef.current = { ...queuedRef.current, ...patch };
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void flush(), LOOK_SAVE_DELAY_MS);
  }, [flush]);

  useEffect(() => () => {
    // Leaving the pane sends what is queued rather than dropping it.
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      void flush();
    }
  }, [flush]);

  const isPending = () => timerRef.current != null || inFlightRef.current;
  return { queue, state, isPending };
}

function LookTile({
  active,
  label,
  onSelect,
  children,
}: {
  active: boolean;
  label: string;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="ade-ap-choice"
      data-active={active ? "true" : undefined}
      aria-pressed={active}
      onClick={onSelect}
    >
      <span className="flex items-center justify-center pb-1 pt-3">{children}</span>
      <span className="pb-2.5 text-center text-[11.5px] font-medium text-[var(--kit-text-2)]">{label}</span>
    </button>
  );
}

const TILE_GRID: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(78px, 1fr))",
  gap: 8,
  marginTop: 10,
};

/**
 * An animal look's save: the scout's registry record first (what every
 * client draws), then the old avatar mapped from it, so an older client that
 * draws only shapes shows the nearest shape and colour, and the page accent
 * follows. Queued like the other Look changes.
 */
function useQueuedBotLookSave(bot: BotSummary | null | undefined, queueIdentity: (patch: CtoIdentityPatch) => void, baseAvatar: CtoAvatarLook | null | undefined) {
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<BotLook | null>(null);
  const botRef = useRef(bot);
  botRef.current = bot;
  const { state, flash, fail } = useSavedFlash();
  const flush = useCallback(async () => {
    timerRef.current = null;
    const look = pendingRef.current;
    const current = botRef.current;
    pendingRef.current = null;
    if (!look || !current) return;
    try {
      await writeBotLook(current, look);
      flash();
    } catch (err) {
      fail(ipcErrorMessage(err) || "Couldn't save.");
    }
  }, [fail, flash]);
  const save = useCallback((look: BotLook) => {
    pendingRef.current = look;
    queueIdentity({ avatar: botLookToLegacyAvatar(look, baseAvatar) });
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void flush(), LOOK_SAVE_DELAY_MS);
  }, [baseAvatar, flush, queueIdentity]);
  useEffect(() => () => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      void flush();
    }
  }, [flush]);
  return { save, state };
}

function LookPane({
  identity,
  bot,
  nameOverride,
  onIdentityChange,
}: {
  identity: CtoIdentity | null;
  bot?: BotSummary | null;
  /** A scout's registry name: shown and followed instead of the identity's. */
  nameOverride?: string | null;
  onIdentityChange: CtoSettingsPageProps["onIdentityChange"];
}) {
  const storedName = nameOverride ?? identity?.name ?? "";
  const { queue, state: saveState, isPending } = useQueuedIdentitySave(onIdentityChange);
  const botSave = useQueuedBotLookSave(bot, queue, identity?.avatar);
  const [botLook, setBotLook] = useState<BotLook | null>(bot?.look ?? null);
  const botLookKey = bot ? `${bot.look.animal}:${bot.look.color}:${bot.look.skin ?? "natural"}` : "";
  useEffect(() => {
    setBotLook(bot?.look ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the look's values
  }, [botLookKey]);
  const [look, setLook] = useState<CtoAvatarLook>(() => resolveCtoAvatarLook(identity?.avatar));
  const [name, setName] = useState(storedName);
  const [personality, setPersonality] = useState<CtoPersonality>(identity?.personality ?? "focused");
  const isSwatch = CTO_AVATAR_SWATCHES.some((swatch) => swatch.color === look.color);
  const [hexDraft, setHexDraft] = useState(isSwatch ? "" : look.color);
  const [preview, setPreview] = useState<{ state: CtoAvatarState; key: number }>({ state: "idle", key: 0 });

  // Follow the stored identity (another device, the CTO itself) unless a
  // change made here has not landed yet.
  const avatarKey = JSON.stringify(identity?.avatar ?? null);
  useEffect(() => {
    if (isPending()) return;
    const next = resolveCtoAvatarLook(identity?.avatar);
    setLook(next);
    setPersonality(identity?.personality ?? "focused");
    setName((current) => (document.activeElement?.id === "cto-name" ? current : storedName));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the identity's values
  }, [avatarKey, identity?.personality, storedName]);

  // The two once-only states hand back to idle after they play.
  useEffect(() => {
    if (preview.state !== "happy" && preview.state !== "error") return undefined;
    const timer = window.setTimeout(() => setPreview((current) => ({ ...current, state: "idle" })), CTO_AVATAR_BLIP_MS);
    return () => window.clearTimeout(timer);
  }, [preview]);

  const changeLook = (patch: Partial<CtoAvatarLook>) => {
    const next = { ...look, ...patch };
    setLook(next);
    queue({ avatar: next });
  };

  const displayName = name.trim() || (nameOverride != null ? BRAND.BOT_NOUN : "CTO");

  return (
    <ModernPage>
      <ModernSection
        group={CTO_SETTINGS_GROUP}
        anchor="cto.look"
        title="Look"
        actions={<SavedFlash state={botLook && botSave.state.kind !== "idle" ? botSave.state : saveState} />}
      >
        {botLook ? (
          <BotLookEditor
            look={botLook}
            onChange={(next) => {
              setBotLook(next);
              botSave.save(next);
            }}
            name={name}
            onNameChange={(next) => {
              setName(next);
              const trimmed = next.trim();
              if (trimmed) queue({ name: trimmed });
            }}
            namePlaceholder={nameOverride != null ? BRAND.BOT_NOUN : "CTO"}
            nameMaxLength={40}
            nameInputId="cto-name"
          />
        ) : (
        <>
        <div
          className="flex flex-col items-center gap-4 rounded-[var(--radius-lg)] border border-[var(--kit-panel-edge)] px-4 pb-4 pt-8"
          style={{
            background: `radial-gradient(ellipse 60% 70% at 50% 62%, color-mix(in srgb, ${look.color} 13%, transparent), transparent 70%), var(--kit-panel-bg)`,
          }}
        >
          <CtoAvatar
            key={preview.key}
            look={look}
            state={preview.state}
            size={132}
            motion="live"
            title={`${displayName}, ${preview.state}`}
          />
          <div className="max-w-full truncate text-[15px] font-semibold text-fg">{displayName}</div>
          <div className="kit-seg max-w-full overflow-x-auto" data-case="sentence" role="group" aria-label="Play a state">
            {PREVIEW_STATES.map((entry) => (
              <button
                key={entry.state}
                type="button"
                aria-pressed={preview.state === entry.state}
                onClick={() => setPreview((current) => ({ state: entry.state, key: current.key + 1 }))}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>

        <ModernRows>
          <ModernRow
            title="Name"
            control={
              <input
                id="cto-name"
                className="kit-input"
                style={{ width: 200 }}
                value={name}
                placeholder="CTO"
                aria-label="Name"
                maxLength={40}
                onChange={(event) => {
                  setName(event.target.value);
                  const trimmed = event.target.value.trim();
                  if (trimmed) queue({ name: trimmed });
                }}
              />
            }
          />
          <ModernRow title="Shape">
            <div style={TILE_GRID} role="group" aria-label="Shape">
              {CTO_AVATAR_SHAPES.map((shape) => (
                <LookTile key={shape} active={look.shape === shape} label={SHAPE_LABELS[shape]} onSelect={() => changeLook({ shape })}>
                  <CtoAvatar look={{ ...look, shape }} state="idle" size={44} motion="static" />
                </LookTile>
              ))}
            </div>
          </ModernRow>
          <ModernRow title="Colour">
            <div className="mt-2.5 flex flex-wrap items-center gap-2.5" role="group" aria-label="Colour">
              {CTO_AVATAR_SWATCHES.map((swatch) => {
                const selected = swatch.color === look.color;
                return (
                  <button
                    key={swatch.color}
                    type="button"
                    title={swatch.name}
                    aria-label={swatch.name}
                    aria-pressed={selected}
                    onClick={() => {
                      setHexDraft("");
                      changeLook({ color: swatch.color });
                    }}
                    className="h-[26px] w-[26px] rounded-full transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg/60 motion-reduce:transition-none motion-reduce:hover:scale-100"
                    style={{
                      background: swatch.color,
                      boxShadow: selected ? `0 0 0 2px var(--color-bg), 0 0 0 4px ${swatch.color}` : undefined,
                    }}
                  />
                );
              })}
              <input
                className="kit-input kit-num ml-1"
                data-size="sm"
                style={{ width: 92 }}
                value={hexDraft}
                placeholder="#hex"
                aria-label="Custom colour (hex)"
                aria-invalid={hexDraft.trim() && !normalizeHexColor(hexDraft) ? true : undefined}
                spellCheck={false}
                onChange={(event) => {
                  setHexDraft(event.target.value);
                  const color = normalizeHexColor(event.target.value);
                  if (color) changeLook({ color });
                }}
              />
            </div>
          </ModernRow>
          <ModernRow title="Eyes">
            <div style={TILE_GRID} role="group" aria-label="Eyes">
              {CTO_AVATAR_EYES.map((eyes) => (
                <LookTile key={eyes} active={look.eyes === eyes} label={EYE_LABELS[eyes]} onSelect={() => changeLook({ eyes })}>
                  <CtoAvatar look={{ ...look, eyes }} state="idle" size={44} motion="static" />
                </LookTile>
              ))}
            </div>
          </ModernRow>
          <ModernRow
            title="Energy"
            hint="How much it moves"
            control={
              <SettingsSegmented
                ariaLabel="Energy"
                value={look.energy}
                options={[{ value: "calm", label: "Calm" }, { value: "lively", label: "Lively" }]}
                onChange={(energy) => {
                  changeLook({ energy });
                  setPreview((current) => ({ state: "working", key: current.key + 1 }));
                }}
              />
            }
          />
        </ModernRows>
        </>
        )}
      </ModernSection>

      <ModernSection
        group={CTO_SETTINGS_GROUP}
        anchor="cto.personality"
        title="Personality"
        hint={`How ${displayName} talks`}
      >
        <div className="ade-modern-choices" role="radiogroup" aria-label="Personality">
          {CTO_PERSONALITIES.map((value) => {
            const copy = PERSONALITY_COPY[value];
            const selected = personality === value;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={selected}
                className="ade-ap-choice"
                data-active={selected ? "true" : undefined}
                onClick={() => {
                  setPersonality(value);
                  queue({ personality: value });
                }}
              >
                <span className="ade-modern-choice-body">
                  <span className="ade-modern-choice-title">{copy.title}</span>
                  <span className="ade-modern-choice-hint">“{copy.example}”</span>
                </span>
              </button>
            );
          })}
        </div>
      </ModernSection>
    </ModernPage>
  );
}

/* ── Brain ── */

function modelName(modelId: string | undefined): string {
  if (!modelId) return "this model";
  return getModelById(modelId)?.displayName ?? modelId;
}

function BrainPane(props: CtoSettingsPageProps & { name: string }) {
  const {
    pin,
    identity,
    sessionId,
    currentModelId,
    currentReasoningEffort,
    currentFastMode,
    currentContextTier = null,
    currentAutoTier = null,
    availableModelIds,
    modelPickerScope = null,
    loadingModels,
    switchingModel,
    onModelChange,
    onAccountChange,
    onFastModeChange,
    onContextTierChange,
    onAutoTierChange,
    onOpenProviderSettings,
    onIdentityChange,
    crossMachineAvailable = false,
    home,
    name,
    fallbackChain,
    fallbackChainState,
    onFallbackChainSaved,
  } = props;
  const fastModeAllowed = useFastModeEnabled();
  const [refresh, setRefresh] = useState<{ kind: "idle" | "busy" | "done" | "error"; message?: string }>({ kind: "idle" });
  const [chainEditorOpen, setChainEditorOpen] = useState(false);

  // The main model is the person's pick (the identity preference), not the
  // thread's: after a limit the thread can be on a backup for now.
  const mainModelId = identity?.modelPreferences?.modelId ?? currentModelId;
  const mainReasoningEffort = identity?.modelPreferences
    ? identity.modelPreferences.reasoningEffort ?? null
    : currentReasoningEffort;
  const runningOnBackup = Boolean(currentModelId && mainModelId && currentModelId !== mainModelId);

  // Copilot's context window for the main model (the row hides itself elsewhere).
  const mainContextTier: AgentChatCopilotContextTier = identity?.modelPreferences?.copilotContextTier
    ?? (runningOnBackup ? null : currentContextTier)
    ?? "default";
  // Copilot Auto's Fusion profile: the live thread's while it is on the main
  // model (a refused tier is not kept there, and unset is Copilot's default),
  // else the saved one.
  const mainAutoTier: AgentChatCopilotAutoTier | null = sessionId && !runningOnBackup
    ? currentAutoTier
    : identity?.modelPreferences?.copilotAutoTier ?? null;

  // The backups are the CTO chat's fallback chain, edited in the same editor
  // as any chat's, on the CTO's own machine.
  const chainSteps = fallbackChain?.steps.length ?? 0;
  const chainModel = fallbackChain && chainSteps ? fallbackChainMarkModel(fallbackChain, fallbackChainState) : null;
  const chainSummary = !chainModel
    ? "No backups. At a usage limit the CTO waits for the reset."
    : chainModel.onBackup
      ? `${chainSteps} backup${chainSteps === 1 ? "" : "s"} · on ${chainModel.label}`
      : `${chainSteps} backup${chainSteps === 1 ? "" : "s"}`;
  const chainEditable = Boolean(pin && sessionId && window.ade?.agentChat);
  const homeBridge = useCtoHomeBridge(pin);

  /**
   * A new main model changes the CTO chat's model, which removes its fallback
   * chain (as on any chat); ask first. A thinking-level change keeps it.
   */
  const changeMainModel = async (modelId: string, reasoningEffort: string | null) => {
    if (modelId === mainModelId) {
      await onModelChange(modelId, reasoningEffort);
      return;
    }
    // Asked on the chain as the CTO's machine holds it now: this page's copy
    // can be older (a save from the composer, a move down the chain).
    let steps: number | null = chainSteps;
    let liveModelId: string | null = currentModelId;
    if (pin && sessionId && window.ade?.agentChat?.getFallbackChain) {
      try {
        const view = await window.ade.agentChat.getFallbackChain({ sessionId }, pin);
        steps = view.fallbackChain?.steps.length ?? 0;
        liveModelId = view.modelId ?? currentModelId;
        onFallbackChainSaved?.(view);
      } catch {
        // Not readable now: ask anyway rather than drop a chain unasked,
        // whatever this page's (maybe stale) copy says the thread runs.
        steps = null;
        liveModelId = null;
      }
    }
    if (steps !== 0 && modelId !== liveModelId) {
      const ok = await confirmDialog({
        title: "Change the main model?",
        message: steps == null
          ? `Changing the main model removes ${name}'s fallback chain, if it has one. Changing only the thinking level keeps it.`
          : `Changing the main model removes ${name}'s fallback chain (${steps} backup${steps === 1 ? "" : "s"}). Changing only the thinking level keeps it.`,
        confirmLabel: "Continue",
        cancelLabel: "Cancel",
        tone: "warning",
      });
      if (!ok) return;
    }
    await onModelChange(modelId, reasoningEffort);
  };

  const runRefresh = async () => {
    if (!homeBridge) return;
    setRefresh({ kind: "busy" });
    try {
      const result = await homeBridge.refreshContext();
      if (result && result.refreshed === false) {
        setRefresh({ kind: "error", message: result.reason || "Not refreshed" });
        return;
      }
      setRefresh({ kind: "done" });
    } catch (err) {
      setRefresh({ kind: "error", message: ipcErrorMessage(err) || "Couldn't refresh" });
    }
  };

  const crossMachineEnabled = identity?.crossMachineEnabled !== false;

  return (
    <ModernPage>
      <ModernSection
        group={CTO_SETTINGS_GROUP}
        anchor="cto.brain.model"
        title="Model"
      >
        <ModernRows>
          <ModernRow
            title="Main model"
            hint={
              loadingModels
                ? "Checking sign-ins…"
                : availableModelIds.length === 0
                  ? (
                    <button type="button" className="kit-btn" data-size="xs" onClick={onOpenProviderSettings}>
                      Sign in to a provider
                    </button>
                  )
                  : switchingModel
                    ? "Switching…"
                    : runningOnBackup
                      ? (
                        <span className="block truncate" title={chainModel?.tooltip ?? `On ${modelName(currentModelId)} after a limit`}>
                          On {modelName(currentModelId)} for now
                        </span>
                      )
                      : null
            }
            control={
              // Only models that take a message mid-turn are listed; the
              // tooltip says which, for the person whose favourite is missing.
              <span className="flex items-center gap-2" title={`${name} runs on ${CTO_ELIGIBLE_PROVIDERS_COPY}`}>
                <ModelPicker
                  value={mainModelId}
                  availableModelIds={availableModelIds}
                  filter={ctoModelSupportsLiveRedirect}
                  unsupportedProviderReason={ctoUnsupportedProviderReason}
                  disabled={switchingModel}
                  runtimePin={pin}
                  fastMode={fastModeAllowed ? currentFastMode : false}
                  onFastModeChange={fastModeAllowed && onFastModeChange ? (next) => void onFastModeChange(next) : undefined}
                  fastModeAllowed={fastModeAllowed}
                  onChange={(modelId) => void changeMainModel(modelId, mainReasoningEffort)}
                  {...(modelPickerScope
                    ? {
                        providerAuthStatus: modelPickerScope.providerAuthStatus,
                        providerRuntimeMissing: {},
                        catalogScopeKey: modelPickerScope.catalogScopeKey,
                        constrainToAvailableModelIds: true,
                      }
                    : { onOpenSignIn: onOpenProviderSettings })}
                />
                {mainModelId ? (
                  <ReasoningEffortPicker
                    modelId={mainModelId}
                    reasoningEffort={mainReasoningEffort}
                    disabled={switchingModel}
                    onChange={(effort) => void onModelChange(mainModelId, effort)}
                  />
                ) : null}
                {onAccountChange ? (
                  <CtoAccountPicker
                    modelId={mainModelId}
                    value={identity?.modelPreferences?.instanceId ?? null}
                    pin={pin}
                    disabled={switchingModel}
                    onChange={(instanceId) => void onAccountChange(instanceId)}
                  />
                ) : null}
              </span>
            }
          />
          {onContextTierChange ? (
            <CtoContextWindowRow
              pin={pin}
              modelId={mainModelId}
              value={mainContextTier}
              hint={runningOnBackup
                ? `Applies when ${name} is back on ${modelName(mainModelId)}`
                : "The long window holds far more and costs more per request"}
              disabled={switchingModel}
              onChange={(tier) => void onContextTierChange(tier)}
            />
          ) : null}
          {onAutoTierChange ? (
            <CtoFusionProfileRow
              pin={pin}
              modelId={mainModelId}
              value={mainAutoTier}
              hint={runningOnBackup
                ? `Applies when ${name} is back on ${modelName(mainModelId)}`
                : "How hard Copilot Auto works on each message"}
              disabled={switchingModel}
              onChange={(tier) => void onAutoTierChange(tier)}
            />
          ) : null}
        </ModernRows>
      </ModernSection>

      {props.hideFallbackChain ? null : (
      <ModernSection
        group={CTO_SETTINGS_GROUP}
        anchor="cto.brain.fallbacks"
        title="Fallback chain"
        hint="Backup models, in order, when a usage limit or a failure you pick hits"
      >
        <ModernRows>
          <ModernRow
            title="Backups"
            hint={
              <span className="block truncate" title={chainModel?.tooltip ?? `Only ${CTO_ELIGIBLE_PROVIDERS_COPY} models can be backups`}>
                {chainEditable ? chainSummary : `Available once ${name} is awake`}
              </span>
            }
            control={
              <button
                type="button"
                className="kit-btn"
                data-size="sm"
                data-testid="cto-fallback-chain-edit"
                disabled={!chainEditable}
                onClick={() => setChainEditorOpen(true)}
              >
                {chainSteps ? "Edit" : "Add a backup"}
              </button>
            }
          />
        </ModernRows>
      </ModernSection>
      )}
      {chainEditorOpen && pin && sessionId && window.ade?.agentChat ? (
        <FallbackChainEditor
          key={`${pin.key}:${sessionId}`}
          sessionId={sessionId}
          pin={pin}
          api={window.ade.agentChat}
          chatTitle={name}
          onClose={() => setChainEditorOpen(false)}
          onSaved={(view) => onFallbackChainSaved?.(view)}
        />
      ) : null}

      <ModernSection group={CTO_SETTINGS_GROUP} anchor="cto.brain.context" title="Context">
        <ModernRows>
          <ModernRow
            title="Refresh context"
            hint={
              refresh.kind === "error"
                ? <span className="block truncate" style={{ color: "var(--kit-crit)" }} title={refresh.message}>{refresh.message}</span>
                : <span title="Notes, open work and the last 40 messages carry over">Keeps notes and recent messages</span>
            }
            control={
              <>
                {refresh.kind === "done" ? <span role="status" className="text-[11px] text-[var(--kit-ok)]">Refreshed</span> : null}
                <button
                  type="button"
                  className="kit-btn"
                  data-size="sm"
                  disabled={!homeBridge || !sessionId || refresh.kind === "busy"}
                  onClick={() => void runRefresh()}
                >
                  <ArrowsClockwise size={12} />
                  {refresh.kind === "busy" ? "Refreshing…" : "Refresh"}
                </button>
              </>
            }
          />
          {home ? (
            <ModernRow
              title="Home machine"
              hint={<span className="block truncate" title={home.machineName}>{home.machineName}</span>}
              control={
                <button type="button" className="kit-btn" data-size="sm" onClick={home.onChange}>
                  Change
                </button>
              }
            />
          ) : null}
          {crossMachineAvailable ? (
            <ModernRow
              title="Reach my other machines"
              hint={<span title={`${name} can list, inspect and start work on your other signed-in machines`}>Their permissions still apply</span>}
              control={
                <SettingsToggle
                  label={`Let ${name} reach my other machines`}
                  checked={crossMachineEnabled}
                  onChange={(next) => void onIdentityChange({ crossMachineEnabled: next }).catch(() => {})}
                />
              }
            />
          ) : null}
        </ModernRows>
      </ModernSection>
    </ModernPage>
  );
}

/* ── Instructions ── */

function InstructionsPane({
  pin,
  identity,
  onIdentityChange,
}: {
  pin: OpenProjectBinding | null;
  identity: CtoIdentity | null;
  onIdentityChange: CtoSettingsPageProps["onIdentityChange"];
}) {
  const [promptOpen, setPromptOpen] = useState(false);
  const saveInstructions = useCallback(
    (text: string) => onIdentityChange({ systemPromptExtension: text }),
    [onIdentityChange],
  );
  return (
    <ModernPage>
      <ModernSection
        group={CTO_SETTINGS_GROUP}
        anchor="cto.instructions"
        title="Standing instructions"
        hint="Read on every turn"
      >
        <AutosaveTextArea
          ariaLabel="Standing instructions"
          value={identity?.systemPromptExtension ?? ""}
          rows={9}
          mono={false}
          placeholder="We ship on Fridays. Never touch the billing service without asking me first."
          onSave={saveInstructions}
        />
      </ModernSection>
      <ModernSection
        group={CTO_SETTINGS_GROUP}
        anchor="cto.instructions.prompt"
        title="Full prompt"
      >
        <details
          className="rounded-[var(--radius-lg)] border border-[var(--kit-panel-edge)] bg-[var(--kit-panel-bg)]"
          onToggle={(event) => setPromptOpen((event.currentTarget as HTMLDetailsElement).open)}
        >
          <summary
            className="cursor-pointer rounded-[var(--radius-lg)] px-3.5 py-2.5 text-[12.5px] font-medium text-[var(--kit-text-2)] outline-none hover:text-fg focus-visible:ring-1 focus-visible:ring-[var(--cto-accent-line)]"
            title={`${BRAND.NAME}'s rules, these instructions, the notes and the live state`}
          >
            {promptOpen ? "Hide" : "Show"}
          </summary>
          {promptOpen ? (
            <div className="border-t border-[var(--kit-rule)] p-3.5">
              <CtoPromptPreview pin={pin} />
            </div>
          ) : null}
        </details>
      </ModernSection>
    </ModernPage>
  );
}

/* ── Page ── */

export function CtoSettingsPage(props: CtoSettingsPageProps) {
  const { active = true, pin, identity, sessionId, initialSection = "look", onBack, onIdentityChange, extraSections, paneOverride, onSectionChange } = props;
  const [section, setSectionState] = useState<string>(initialSection);
  const setSection = useCallback((next: string) => {
    setSectionState(next);
    onSectionChange?.(next);
  }, [onSectionChange]);
  const hasProjectSidebar = useHasProjectSidebar();
  const legacyLook = useMemo(() => resolveCtoAvatarLook(identity?.avatar), [identity?.avatar]);
  const look: CtoDrawnLook = props.bot?.look ?? legacyLook;
  const accent = props.bot ? botLookTintVar(props.bot.look) : ctoLookAccent(look);
  const name = props.name?.trim() || identity?.name?.trim() || "CTO";

  useEffect(() => { setSectionState(initialSection); }, [initialSection]);

  const entries: ReadonlyArray<{ id: string; label: string; icon: React.ReactNode; danger?: boolean }> = [
    { id: "look", label: "Look", icon: <CtoAvatar look={look} state="idle" size={16} motion="static" /> },
    { id: "brain", label: "Brain", icon: <Brain size={15} /> },
    { id: "memory", label: "Memory", icon: <Notebook size={15} /> },
    { id: "routines", label: "Routines", icon: <ArrowsClockwise size={15} /> },
    { id: "instructions", label: "Instructions", icon: <Scroll size={15} /> },
    ...(extraSections ?? []).map((extra) => ({ id: extra.id, label: extra.label, icon: extra.icon, danger: extra.danger })),
  ];

  const rail = (
    <nav aria-label={`${name} settings`} className="ade-bot-settings-nav flex min-h-0 flex-1 flex-col overflow-y-auto">
      <button
        type="button"
        onClick={onBack}
        className="ade-bot-settings-back mx-2 mt-2 flex items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] font-medium text-[var(--kit-text-2)] outline-none transition-colors hover:bg-[var(--kit-hover)] hover:text-fg focus-visible:ring-1 focus-visible:ring-[var(--cto-accent-line)]"
      >
        <ArrowLeft size={13} weight="bold" />
        Back to chat
      </button>
      {props.bot ? (
        <div className="ade-bot-settings-card" data-testid="bot-settings-identity-card">
          <div className="ade-bot-settings-card-av">
            <span className="ade-bot-settings-card-halo" aria-hidden />
            <BotAvatar look={props.bot.look} size={42} hoverPlays title={`${name}, ${botAnimalLabel(props.bot.look.animal)}`} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-fg">{name}</div>
            <div className="truncate text-[11px] text-[var(--kit-text-3)]">
              {botAnimalLabel(props.bot.look.animal)} · {botAnimalTrait(props.bot.look.animal)}
            </div>
            {props.botHomeBadge ? (
              <span className="ade-bot-settings-home-pill" data-tone={props.botHomeBadge.tone}>
                {props.botHomeBadge.label}
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="kit-rule mx-3 my-2" />
      )}
      <div className="ade-bot-settings-items flex flex-col gap-0.5 px-2 pb-3">
        {entries.map((entry) => {
          const selected = entry.id === section;
          return (
            <button
              key={entry.id}
              type="button"
              aria-current={selected ? "page" : undefined}
              onClick={() => setSection(entry.id)}
              className={cn(
                "ade-bot-settings-item flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[12.5px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-[var(--cto-accent-line)]",
                selected ? "is-selected font-semibold text-fg" : "font-medium text-[var(--kit-text-2)] hover:bg-[var(--kit-hover)] hover:text-fg",
              )}
              style={entry.danger ? { color: "var(--kit-crit)" } : undefined}
            >
              <span
                className="flex h-4 w-4 shrink-0 items-center justify-center"
                style={{ color: entry.danger ? "var(--kit-crit)" : selected ? accent : "var(--kit-text-3)" }}
              >
                {entry.icon}
              </span>
              {entry.label}
            </button>
          );
        })}
      </div>
    </nav>
  );

  const pane = (() => {
    const extra = extraSections?.find((entry) => entry.id === section);
    if (extra) return <ModernPage>{extra.render()}</ModernPage>;
    const override = paneOverride?.(section as CtoSettingsSection);
    if (override !== undefined) return <ModernPage>{override}</ModernPage>;
    switch (section) {
      case "look":
        return <LookPane identity={identity} bot={props.bot} nameOverride={props.name} onIdentityChange={onIdentityChange} />;
      case "brain":
        return <BrainPane {...props} name={name} />;
      case "memory":
        return <ModernPage><CtoMemoryPanel pin={pin} sessionId={sessionId} /></ModernPage>;
      case "routines":
        return (
          <ModernPage>
            <ModernSection
              group={CTO_SETTINGS_GROUP}
              anchor="cto.routines"
              title="Routines"
              hint="Ask in chat to add one"
            >
              <CtoRoutineRows sessionId={sessionId} pin={pin} variant="settings" />
            </ModernSection>
          </ModernPage>
        );
      case "instructions":
        return <InstructionsPane pin={pin} identity={identity} onIdentityChange={onIdentityChange} />;
      default:
        return null;
    }
  })();

  return (
    <div
      className={cn("ade-bot-settings-shell flex min-h-0 flex-1", props.bot && "ade-bot-settings-shell--scout")}
      data-testid="cto-settings-page"
      style={{
        ["--cto-accent" as string]: accent,
        ["--scout-tint" as string]: accent,
        ["--cto-accent-line" as string]: `color-mix(in srgb, ${accent} 40%, transparent)`,
      }}
    >
      {hasProjectSidebar ? (
        <ProjectSidebarSlot active={active}>{rail}</ProjectSidebarSlot>
      ) : (
        <div className="ade-bot-settings-rail flex w-[224px] shrink-0 flex-col border-r border-[var(--kit-rule)]">{rail}</div>
      )}
      <div className="min-w-0 flex-1 overflow-auto">
        <div className="ade-bot-settings-body px-8 py-7" style={{ maxWidth: 780 }}>
          {pane}
        </div>
      </div>
    </div>
  );
}
