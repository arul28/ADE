import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEventHandler, type ReactNode } from "react";
import { DotsSixVertical, Hourglass, LinkSimple, Plus, StopCircle, X } from "@phosphor-icons/react";

import { BRAND } from "../../../../shared/brand";
import {
  detectableFallbackTriggers,
  FALLBACK_CHAIN_MAX_STEPS,
  FALLBACK_CHAIN_TRIGGERS,
  FALLBACK_TRIGGER_COPY,
  fallbackChainRefusalText,
  fallbackChainTriggers,
  fallbackModelLabel,
  fallbackProviderListText,
  isMissingFallbackAccount,
  missingFallbackAccountEmail,
  providerReportsUsageLimit,
  type AgentChatFallbackAccountRule,
  type AgentChatFallbackChainEnd,
  type AgentChatFallbackChainState,
  type AgentChatFallbackChainView,
  type AgentChatFallbackTrigger,
} from "../../../../shared/chatFallbackChain";
import { resolveProviderGroupForModel, type ModelDescriptor, type ProviderFamily } from "../../../../shared/modelRegistry";
import type { OpenProjectBinding } from "../../../../shared/types";
import {
  PROVIDER_INSTANCE_PROVIDERS,
  isProviderInstanceProvider,
  providerAccountCanTakeChats,
  providerAccountDisplayName,
  type ProviderInstance,
  type ProviderInstanceProvider,
} from "../../../../shared/types/providerInstances";
import { deriveConfiguredModelIds } from "../../../lib/modelOptions";
import { plainErrorText } from "../../../lib/plainError";
import { pinnedProviderInstances } from "../../settings/providers/accounts/useProviderInstances";
import { ModelPicker } from "../../shared/ModelPicker/ModelPicker";
import { resolveModelDescriptorWithRuntimeCatalog } from "../../shared/ModelPicker/modelCatalog";
import { providerLabel } from "../../shared/ModelPicker/modelFacts";
import type { UnsupportedProviderNotice } from "../../shared/ModelPicker/ModelPickerEmptyState";
import { pickerFamilyChatProvider } from "../../cto/useCtoModelOptions";
import { ReasoningEffortPicker } from "../../shared/ModelPicker/ReasoningEffortPicker";
import { ProviderLogo } from "../../shared/ProviderLogos";
import { Dialog } from "../../ui/dialog";
import { DrawerSwitch } from "../../ui/drawerPrimitives";
import { Banner } from "../../ui/notice";
import type { AgentChatApi } from "../agentChatApi";
import { NEUTRAL_CHAT_ACCENT, providerChatAccent } from "../chatSurfaceTheme";
import { withChatPin } from "../chatMachinePin";
import { fallbackLimitedUntil, fallbackReturnTimeLabel, fallbackShortTime } from "./fallbackChainPresentation";
import "./fallbackChain.css";

/** The two calls the editor makes, on the chat's own machine. */
export type FallbackChainEditorApi = Pick<AgentChatApi, "getFallbackChain" | "setFallbackChain">;

export type FallbackChainEditorProps = {
  sessionId: string;
  /** The chat's machine copy. Every read and write goes there. */
  pin: OpenProjectBinding;
  api: FallbackChainEditorApi;
  /** The chat's title, under the dialog title. */
  chatTitle?: string | null;
  onClose: () => void;
  /** The host's answer after a save or a removal, so the caller can patch its summary. */
  onSaved?: (view: AgentChatFallbackChainView) => void;
};

type DraftStep = {
  key: string;
  modelId: string;
  reasoningEffort: string | null;
  account: AgentChatFallbackAccountRule | null;
  /** The host's name for a named account (email, else label). */
  accountLabel: string | null;
};

type Loaded = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; view: AgentChatFallbackChainView };

/** Where a node stands: the model the chat runs on now, one it left at a limit, or one still to come. */
type NodeState = "current" | "spent" | "waiting";

const STEP_DND_MIME = "application/x-ade-fallback-step";
const MOST_ROOM_VALUE = "__most_room__";
const DEFAULT_ACCOUNT_VALUE = "";
/** What a named account is called when the host sent no name for it. */
const UNNAMED_ACCOUNT = "a named account";

let draftKeySeq = 0;
const nextDraftKey = () => `step-${++draftKeySeq}`;
/** A step names a model only, so rows served through a stored key are not offered. */
const stepCanRunModel = (model: ModelDescriptor): boolean => !model.credentialId?.trim();
const emptyStep = (): DraftStep => ({ key: nextDraftKey(), modelId: "", reasoningEffort: null, account: null, accountLabel: null });

/**
 * The email of an account missing on this machine (the chat came from
 * another one; the host refuses it unchanged), or null when the step's
 * account is not missing.
 */
function missingAccountEmail(step: Pick<DraftStep, "account" | "accountLabel">): string | null {
  if (!isMissingFallbackAccount(step.account)) return null;
  return step.accountLabel?.trim() || missingFallbackAccountEmail(step.account) || "an account";
}

function stepProvider(modelId: string, scopeKey: string): string | null {
  if (!modelId) return null;
  const descriptor = resolveModelDescriptorWithRuntimeCatalog(modelId, scopeKey);
  return descriptor ? resolveProviderGroupForModel(descriptor) : null;
}

function logoFamily(modelId: string | null | undefined, scopeKey: string, provider: string | null): string {
  return (modelId ? resolveModelDescriptorWithRuntimeCatalog(modelId, scopeKey)?.family : null) ?? provider ?? "";
}

function accentFor(provider: string | null | undefined): string {
  return providerChatAccent(provider) ?? NEUTRAL_CHAT_ACCENT;
}

function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return items.slice();
  next.splice(to, 0, moved);
  return next;
}

function accountRuleValue(rule: AgentChatFallbackAccountRule | null): string {
  if (!rule) return DEFAULT_ACCOUNT_VALUE;
  return rule.kind === "most_room" ? MOST_ROOM_VALUE : rule.instanceId;
}

function accountRuleFromValue(value: string): AgentChatFallbackAccountRule | null {
  if (value === DEFAULT_ACCOUNT_VALUE) return null;
  if (value === MOST_ROOM_VALUE) return { kind: "most_room" };
  return { kind: "account", instanceId: value };
}

/** "Ran out · resets 3:40 PM", from the limits this chat left. */
function spentLine(
  state: AgentChatFallbackChainState | null | undefined,
  provider: string | null,
  instanceId: string | null,
): string {
  const limited = fallbackLimitedUntil(state, provider, instanceId);
  const time = limited?.resetKnown ? fallbackShortTime(limited.until) : null;
  return time ? `Ran out · resets ${time}` : "Ran out";
}

/**
 * The fallback chain editor. The chain is drawn as a rail: the chat's own
 * model on top, a node per backup, and the end of the chain as a terminal
 * node. The model the chat runs on now is lit, the ones it left at a limit
 * look spent, and the ones below wait. One component for both entry points
 * (the session menu and the chat itself).
 *
 * It reads the chain only when it opens (`chat.getFallbackChain`) and writes
 * it once on Save (`chat.setFallbackChain`), both on the chat's own machine.
 */
export function FallbackChainEditor({ sessionId, pin, api, chatTitle, onClose, onSaved }: FallbackChainEditorProps) {
  const pinKey = pin.key;
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const apiRef = useRef(api);
  apiRef.current = api;

  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [steps, setSteps] = useState<DraftStep[]>([]);
  /** The card of the step the chat runs on now; it keeps the mark through a reorder. */
  const [activeStepKey, setActiveStepKey] = useState<string | null>(null);
  /** Cards of steps the chat already left at a limit. */
  const [spentKeys, setSpentKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [end, setEnd] = useState<AgentChatFallbackChainEnd>("wait");
  const [returnWhenReset, setReturnWhenReset] = useState(false);
  /** The failures that move the chat down; `usage_limit` is always on. */
  const [triggers, setTriggers] = useState<AgentChatFallbackTrigger[]>(["usage_limit"]);
  const [availableModelIds, setAvailableModelIds] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<Partial<Record<ProviderInstanceProvider, ProviderInstance[]>>>({});
  /** The account list could not be read on the chat's machine: account pickers would look empty for no reason. */
  const [accountsError, setAccountsError] = useState(false);
  const [saving, setSaving] = useState<"save" | "remove" | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  /** The card that just landed (added, dropped or moved), so it settles. */
  const [settle, setSettle] = useState<{ key: string; n: number } | null>(null);
  const handleRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterMoveRef = useRef<string | null>(null);

  const settleCard = useCallback((key: string) => {
    setSettle((current) => ({ key, n: (current?.n ?? 0) + 1 }));
  }, []);

  // The chain, the models and the accounts, read once per open from the
  // chat's own machine. Keyed on the pin's key, never the pin object.
  useEffect(() => {
    let alive = true;
    setLoaded({ kind: "loading" });
    const target = pinRef.current;
    void withChatPin(target, (chatPin) => apiRef.current.getFallbackChain({ sessionId }, chatPin)).then(
      (view) => {
        if (!alive) return;
        setLoaded({ kind: "ready", view });
        const drafts = (view.fallbackChain?.steps ?? []).map((step) => ({
          key: nextDraftKey(),
          modelId: step.modelId,
          reasoningEffort: step.reasoningEffort ?? null,
          account: step.account ?? null,
          accountLabel: step.accountLabel?.trim() || null,
        }));
        // A chat with no chain opens on its own model and the ghost node that invites the first backup.
        setSteps(drafts);
        const onIndex = view.fallbackChainState?.stepIndex;
        setActiveStepKey(onIndex != null ? drafts[onIndex]?.key ?? null : null);
        setSpentKeys(new Set(onIndex != null ? drafts.slice(0, onIndex).map((draft) => draft.key) : []));
        setEnd(view.fallbackChain?.end ?? "wait");
        setReturnWhenReset(view.fallbackChain?.returnWhenReset === true);
        setTriggers(fallbackChainTriggers(view.fallbackChain));
      },
      (error: unknown) => {
        if (alive) setLoaded({ kind: "error", message: plainErrorText(error, `${BRAND.NAME} couldn't read this chat's fallback chain.`) });
      },
    );
    void (async () => {
      try {
        const status = await window.ade?.ai?.getStatus?.({}, target);
        if (alive) setAvailableModelIds(deriveConfiguredModelIds(status ?? null));
      } catch {
        if (alive) setAvailableModelIds([]);
      }
    })();
    setAccountsError(false);
    const instancesApi = pinnedProviderInstances(target);
    if (instancesApi) {
      for (const provider of PROVIDER_INSTANCE_PROVIDERS) {
        void instancesApi.list({ provider }).then(
          (rows) => {
            if (alive) setAccounts((current) => ({ ...current, [provider]: rows.filter(providerAccountCanTakeChats) }));
          },
          (error: unknown) => {
            console.warn("[fallback-chain] couldn't read accounts", provider, error);
            if (alive) setAccountsError(true);
          },
        );
      }
    }
    return () => { alive = false; };
  }, [pinKey, sessionId]);

  useEffect(() => {
    const key = focusAfterMoveRef.current;
    if (!key) return;
    focusAfterMoveRef.current = null;
    handleRefs.current.get(key)?.focus();
  });

  const view = loaded.kind === "ready" ? loaded.view : null;
  const chainState = view?.fallbackChainState ?? null;
  const origin = chainState?.origin ?? null;
  // The top of the chain is the chat's own model: the one the chain left when
  // the chat is on a backup, else the model it runs on.
  const onBackup = Boolean(origin) && chainState?.stepIndex != null;
  const homeProvider = onBackup && origin ? origin.provider : view?.provider ?? null;
  const homeModelId = onBackup && origin ? origin.modelId : view?.modelId ?? null;
  const homeLabel = onBackup && origin ? origin.label : view ? fallbackModelLabel(view.provider, view.modelId) : "";
  // On its own model and stopped at a live limit (no chain yet, or a chain
  // that has not moved): it is not running.
  const homeLimitedNow = !onBackup && view?.limitedNow ? view.limitedNow : null;
  const homeLimitedTime = homeLimitedNow?.resetAt ? fallbackShortTime(homeLimitedNow.resetAt) : null;
  const homeStatus = onBackup
    ? spentLine(chainState, homeProvider, origin?.instanceId ?? null)
    : homeLimitedNow
      ? homeLimitedTime ? `Ran out · resets ${homeLimitedTime}` : "Ran out"
      : "Running now";
  const homeFalls = onBackup
    ? providerReportsUsageLimit(homeProvider)
    : view ? view.canFallFromCurrent && providerReportsUsageLimit(view.provider) : true;

  const updateStep = (key: string, patch: Partial<DraftStep>) => {
    setSaveError(null);
    setSteps((current) => current.map((step) => (step.key === key ? { ...step, ...patch } : step)));
  };
  const removeStep = (key: string) => {
    setSaveError(null);
    setSteps((current) => current.filter((step) => step.key !== key));
  };
  const addStep = () => {
    if (steps.length >= FALLBACK_CHAIN_MAX_STEPS) return;
    setSaveError(null);
    const step = emptyStep();
    setSteps((current) => [...current, step]);
    settleCard(step.key);
  };
  const moveStep = (key: string, toIndex: number, options: { focus?: boolean; settle?: boolean } = {}) => {
    const from = steps.findIndex((step) => step.key === key);
    if (from < 0 || toIndex < 0 || toIndex >= steps.length || from === toIndex) return;
    if (options.focus) {
      handleRefs.current.get(key)?.blur();
      focusAfterMoveRef.current = key;
    }
    setSteps((current) => {
      const at = current.findIndex((step) => step.key === key);
      return at < 0 ? current : moveItem(current, at, toIndex);
    });
    if (options.settle) settleCard(key);
  };
  const finishDrag = () => {
    if (draggingKey) settleCard(draggingKey);
    setDraggingKey(null);
  };

  // The chat may limit which providers a step runs on (the CTO); the host refuses the others.
  const allowedStepProviders = view?.allowedStepProviders ?? null;
  const stepModelFilter = useCallback((model: ModelDescriptor): boolean =>
    stepCanRunModel(model)
    && (!allowedStepProviders || allowedStepProviders.includes(resolveProviderGroupForModel(model))), [allowedStepProviders]);
  const stepUnsupportedProviderReason = useCallback((family: ProviderFamily): UnsupportedProviderNotice | null => {
    if (!allowedStepProviders) return null;
    const provider = pickerFamilyChatProvider(family);
    if (allowedStepProviders.includes(provider)) return null;
    const label = providerLabel(family);
    return {
      title: `${label} isn't supported here`,
      body: `Choose a backup model from ${fallbackProviderListText(allowedStepProviders)}.`,
    };
  }, [allowedStepProviders]);

  const incomplete = steps.some((step) => !step.modelId || missingAccountEmail(step) != null);
  const hadChain = Boolean(view?.fallbackChain?.steps.length);
  // Save only when the draft differs from what the host holds: an empty
  // editor, or one opened and left as it was, has nothing to save.
  const chainSignature = (
    rows: ReadonlyArray<{ modelId: string; reasoningEffort?: string | null; account?: AgentChatFallbackAccountRule | null }>,
    chainEnd: AgentChatFallbackChainEnd,
    chainReturns: boolean,
    chainTriggers: readonly AgentChatFallbackTrigger[],
  ): string => JSON.stringify([
    rows.map((row) => [row.modelId, row.reasoningEffort ?? null, accountRuleValue(row.account ?? null)]),
    rows.length ? chainEnd : null,
    rows.length ? chainReturns : null,
    rows.length ? chainTriggers : null,
  ]);
  const dirty = Boolean(view) && chainSignature(steps, end, returnWhenReset, triggers) !== chainSignature(
    view?.fallbackChain?.steps ?? [],
    view?.fallbackChain?.end ?? "wait",
    view?.fallbackChain?.returnWhenReset === true,
    fallbackChainTriggers(view?.fallbackChain),
  );
  // An older host knows usage limits only: no section, and no triggers sent.
  const hostTakesTriggers = Boolean(view?.supportedTriggers?.length);
  // Only what a model in this chain can report, plus any already on.
  const detectable = detectableFallbackTriggers([homeProvider, ...steps.map((step) => stepProvider(step.modelId, pinKey))]);
  const shownTriggers = FALLBACK_CHAIN_TRIGGERS.filter((trigger) => trigger === "usage_limit"
    || triggers.includes(trigger)
    || detectable.includes(trigger));
  const toggleTrigger = (trigger: AgentChatFallbackTrigger, on: boolean) => {
    if (trigger === "usage_limit") return;
    setSaveError(null);
    setTriggers((current) => FALLBACK_CHAIN_TRIGGERS.filter((entry) => (entry === trigger ? on : current.includes(entry))));
  };

  const write = async (mode: "save" | "remove") => {
    if (saving) return;
    setSaving(mode);
    setSaveError(null);
    try {
      const chain = mode === "remove" || steps.length === 0
        ? null
        : {
          steps: steps.map((step) => ({
            modelId: step.modelId,
            ...(step.reasoningEffort ? { reasoningEffort: step.reasoningEffort } : {}),
            ...(step.account ? { account: step.account } : {}),
          })),
          end,
          returnWhenReset,
          ...(hostTakesTriggers ? { triggers } : {}),
        };
      const next = await withChatPin(pinRef.current, (chatPin) => apiRef.current.setFallbackChain({ sessionId, chain }, chatPin));
      onSaved?.(next);
      onClose();
    } catch (error) {
      setSaveError(fallbackChainRefusalText(plainErrorText(error, `${BRAND.NAME} couldn't save the fallback chain.`)));
    } finally {
      setSaving(null);
    }
  };

  const supported = view?.supported !== false;
  const actions = !view || !supported
    ? [{ label: "Close", onClick: onClose, variant: "secondary" as const }]
    : [
      { label: "Cancel", onClick: onClose, variant: "secondary" as const },
      {
        label: saving === "save" ? "Saving…" : "Save",
        onClick: () => { void write("save"); },
        variant: "solid" as const,
        disabled: Boolean(saving) || incomplete || !dirty,
        busy: saving === "save",
      },
    ];
  const settleFor = (key: string) => (settle?.key === key ? (settle.n % 2 ? "a" : "b") : undefined);

  return (
    <Dialog
      open
      onOpenChange={(next) => { if (!next) onClose(); }}
      title="Fallback chain"
      description={chatTitle ? <span className="block truncate whitespace-nowrap" title={chatTitle}>{chatTitle}</span> : undefined}
      icon={<LinkSimple size={16} weight="duotone" />}
      tone="accent"
      width={560}
      maxHeight="min(780px, calc(100vh - 32px))"
      bodyPadding={false}
      scrollBody={false}
      bodyStyle={{ display: "flex", flexDirection: "column" }}
      testId="fallback-chain-editor"
      footerStart={view && supported && hadChain ? (
        <button
          type="button"
          className="kit-btn kit-btn-ghost"
          data-size="sm"
          data-tone="crit"
          disabled={Boolean(saving)}
          onClick={() => { void write("remove"); }}
          data-testid="fallback-chain-remove"
        >
          {saving === "remove" ? "Removing…" : "Remove chain"}
        </button>
      ) : undefined}
      actions={actions}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-3">
        {loaded.kind === "loading" ? (
          <p className="py-6 text-center text-[12px] text-muted-fg">Reading this chat's chain…</p>
        ) : loaded.kind === "error" ? (
          <Banner layout="inline" model={{ id: "fallback-chain-read", tone: "error", title: "Couldn't read the fallback chain", detail: loaded.message }} />
        ) : !supported ? (
          <Banner
            layout="inline"
            model={{ id: "fallback-chain-unsupported", tone: "info", title: "This chat can't have a fallback chain", detail: fallbackChainRefusalText(view?.unsupportedReason) ?? undefined, report: false }}
          />
        ) : (
          <div className="fc-chain">
            <p className="fc-lede">When a model runs out, this chat moves down the line and keeps going.</p>
            <ol className="fc-rail">
              {/* The chat's own model: the top of the chain, fixed. */}
              <RailNode
                kind="home"
                state={onBackup || homeLimitedNow ? "spent" : "current"}
                accent={accentFor(homeProvider)}
                glyph={<ProviderLogo family={logoFamily(homeModelId, pinKey, homeProvider)} size={13} />}
                testId="fallback-chain-current"
              >
                <div className="fc-eyebrow">
                  <span>This chat's model</span>
                  <span className="fc-status">{homeStatus}</span>
                </div>
                <div className="fc-title truncate">{homeLabel}</div>
                {onBackup && chainState?.returnAt && returnWhenReset ? (
                  <p className="fc-line">Goes back {fallbackReturnTimeLabel(chainState.returnAt)}, between turns.</p>
                ) : null}
                {!homeFalls ? (
                  <p className="fc-line" data-tone="warn" data-testid="fallback-chain-cannot-start">
                    This model does not tell {BRAND.NAME} when it runs out, so the chain will not start from it.
                  </p>
                ) : null}
                {steps.length > 0 ? (
                  <label className="mt-2 flex cursor-pointer items-center justify-between gap-3">
                    <span className="text-[11.5px] text-fg/80">Go back to {homeLabel} when it resets</span>
                    <DrawerSwitch
                      label={`Go back to ${homeLabel} when it resets`}
                      checked={returnWhenReset}
                      disabled={false}
                      onChange={setReturnWhenReset}
                    />
                  </label>
                ) : null}
              </RailNode>

              {steps.map((step, index) => {
                const provider = stepProvider(step.modelId, pinKey);
                const providerAccounts = provider && isProviderInstanceProvider(provider)
                  ? accounts[provider] ?? []
                  : [];
                const missingEmail = missingAccountEmail(step);
                // A step that already names an account keeps its picker, so a rule
                // left with fewer than two usable accounts (one signed out) still shows.
                const showAccounts = providerAccounts.length >= 2 || step.account != null || missingEmail != null;
                const hasTiers = (resolveModelDescriptorWithRuntimeCatalog(step.modelId, pinKey)?.reasoningTiers?.length ?? 0) > 0;
                const cannotContinue = Boolean(step.modelId && provider && !providerReportsUsageLimit(provider));
                const nodeState: NodeState = step.key === activeStepKey ? "current" : spentKeys.has(step.key) ? "spent" : "waiting";
                const namedAccount = step.account?.kind === "account" ? step.account.instanceId : null;
                return (
                  <RailNode
                    key={step.key}
                    kind="step"
                    state={nodeState}
                    accent={accentFor(provider)}
                    glyph={step.modelId
                      ? <ProviderLogo family={logoFamily(step.modelId, pinKey, provider)} size={13} />
                      : <span className="text-[10px] font-semibold">{index + 1}</span>}
                    dragging={draggingKey === step.key}
                    settle={settleFor(step.key)}
                    testId="fallback-chain-step"
                    onDragOver={(event) => {
                      if (!draggingKey || !event.dataTransfer.types.includes(STEP_DND_MIME)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      if (draggingKey === step.key) return;
                      // The rail re-threads as the card passes the middle of another.
                      const from = steps.findIndex((candidate) => candidate.key === draggingKey);
                      const rect = event.currentTarget.getBoundingClientRect();
                      const middle = rect.top + rect.height / 2;
                      if ((from < index && event.clientY > middle) || (from > index && event.clientY < middle)) {
                        moveStep(draggingKey, index);
                      }
                    }}
                    onDrop={(event) => {
                      if (!event.dataTransfer.types.includes(STEP_DND_MIME)) return;
                      event.preventDefault();
                      finishDrag();
                    }}
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        className="fc-handle"
                        ref={(element) => {
                          if (element) handleRefs.current.set(step.key, element);
                          else handleRefs.current.delete(step.key);
                        }}
                        draggable={steps.length > 1}
                        disabled={steps.length < 2}
                        aria-label={`Reorder backup ${index + 1} of ${steps.length}`}
                        title="Drag to reorder, or use the arrow keys"
                        aria-keyshortcuts="ArrowUp ArrowDown"
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData(STEP_DND_MIME, step.key);
                          const card = event.currentTarget.closest(".fc-card");
                          if (card) event.dataTransfer.setDragImage(card, 16, 16);
                          setDraggingKey(step.key);
                        }}
                        onDragEnd={finishDrag}
                        onKeyDown={(event) => {
                          const target = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : null;
                          if (target == null) return;
                          event.preventDefault();
                          moveStep(step.key, target, { focus: true, settle: true });
                        }}
                      >
                        <DotsSixVertical size={12} weight="bold" />
                      </button>
                      <span className="fc-eyebrow">
                        <span>Backup {index + 1}</span>
                        {nodeState === "current" ? <span className="fc-status">On this now</span> : null}
                        {nodeState === "spent" ? (
                          <span className="fc-status">{spentLine(chainState, provider, namedAccount)}</span>
                        ) : null}
                      </span>
                      <span className="flex-1" />
                      <button
                        type="button"
                        className="kit-icon-btn h-6 w-6"
                        aria-label={`Remove backup ${index + 1}`}
                        title="Remove this backup"
                        onClick={() => removeStep(step.key)}
                        data-testid="fallback-chain-step-remove"
                      >
                        <X size={12} weight="bold" />
                      </button>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <ModelPicker
                        value={step.modelId}
                        emptyLabel="Choose a model"
                        onChange={(modelId) => {
                          const nextProvider = stepProvider(modelId, pinKey);
                          if (modelId !== step.modelId && activeStepKey === step.key) setActiveStepKey(null);
                          updateStep(step.key, {
                            modelId,
                            reasoningEffort: null,
                            // An account names one provider's login.
                            account: nextProvider === provider ? step.account : null,
                            accountLabel: nextProvider === provider ? step.accountLabel : null,
                          });
                        }}
                        availableModelIds={availableModelIds}
                        constrainToAvailableModelIds={availableModelIds.length > 0}
                        // A step carries a model, not a preset or a stored key,
                        // so Custom picks and key-bound rows would be dropped.
                        listsHarnessPresets={false}
                        filter={stepModelFilter}
                        unsupportedProviderReason={stepUnsupportedProviderReason}
                        runtimePin={pin}
                        compact
                      />
                      {step.modelId && hasTiers ? (
                        <ReasoningEffortPicker
                          modelId={step.modelId}
                          reasoningEffort={step.reasoningEffort}
                          // An unset step runs on the model's default, not the family's remembered pick.
                          showFamilyDefault={false}
                          onChange={(effort) => updateStep(step.key, { reasoningEffort: effort })}
                          catalogScopeKey={pinKey}
                          compact
                        />
                      ) : null}
                      {showAccounts ? (
                        <select
                          className="fc-select"
                          aria-label={`Account for backup ${index + 1}`}
                          value={accountRuleValue(step.account)}
                          onChange={(event) => updateStep(step.key, { account: accountRuleFromValue(event.target.value), accountLabel: null })}
                          data-testid="fallback-chain-step-account"
                        >
                          <option value={DEFAULT_ACCOUNT_VALUE}>Default account</option>
                          {providerAccounts.length >= 2 || step.account?.kind === "most_room" ? <option value={MOST_ROOM_VALUE}>Most room left</option> : null}
                          {providerAccounts.map((instance) => (
                            <option key={instance.id} value={instance.id}>{providerAccountDisplayName(instance)}</option>
                          ))}
                          {namedAccount && !providerAccounts.some((instance) => instance.id === namedAccount) ? (
                            <option value={namedAccount}>
                              {missingEmail
                                ? `${missingEmail} (not here)`
                                : step.accountLabel ?? UNNAMED_ACCOUNT}
                            </option>
                          ) : null}
                        </select>
                      ) : null}
                    </div>
                    {missingEmail ? (
                      <p className="fc-line" data-tone="warn" data-testid="fallback-chain-step-missing-account">
                        {missingEmail} isn't signed in on this computer. Pick another account to save.
                      </p>
                    ) : null}
                    {cannotContinue ? (
                      <p className="fc-line">
                        This model does not tell {BRAND.NAME} when it runs out, so the chain cannot continue past it.
                      </p>
                    ) : null}
                  </RailNode>
                );
              })}

              {steps.length < FALLBACK_CHAIN_MAX_STEPS ? (
                <RailNode
                  kind="ghost"
                  state="waiting"
                  accent={NEUTRAL_CHAT_ACCENT}
                  glyph={<Plus size={11} weight="bold" />}
                  invite={steps.length === 0}
                  bare
                >
                  <button type="button" className="fc-ghost" onClick={addStep} data-testid="fallback-chain-add">
                    <span className="fc-ghost-title">{steps.length === 0 ? "Add your first backup" : "Add a backup"}</span>
                    {steps.length === 0 ? (
                      <span className="fc-ghost-line">The model this chat moves to when {homeLabel} runs out.</span>
                    ) : null}
                  </button>
                </RailNode>
              ) : null}

              {steps.length > 0 ? (
                <RailNode
                  kind="end"
                  state="waiting"
                  accent={NEUTRAL_CHAT_ACCENT}
                  glyph={end === "stop" ? <StopCircle size={14} weight="bold" /> : <Hourglass size={13} weight="bold" />}
                >
                  <div className="fc-eyebrow">When nothing is left</div>
                  <div className="fc-seg" role="radiogroup" aria-label="When nothing is left">
                    {([
                      { value: "wait", label: "Wait for the reset, then continue", icon: <Hourglass size={11} weight="bold" /> },
                      { value: "stop", label: "Stop", icon: <StopCircle size={11} weight="bold" /> },
                    ] as const).map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={end === option.value}
                        onClick={() => setEnd(option.value)}
                      >
                        {option.icon}
                        {option.label}
                      </button>
                    ))}
                  </div>
                </RailNode>
              ) : null}
            </ol>
            {steps.length >= FALLBACK_CHAIN_MAX_STEPS ? (
              <p className="fc-line pl-[42px]">A chain holds at most {FALLBACK_CHAIN_MAX_STEPS} backups.</p>
            ) : null}

            {steps.length > 0 && hostTakesTriggers ? (
              <section className="mt-3 pl-[42px]" aria-label="Move on when" data-testid="fallback-chain-triggers">
                <div className="fc-eyebrow"><span>Move on when…</span></div>
                <ul className="mt-1 space-y-1.5">
                  {shownTriggers.map((trigger) => {
                    const copy = FALLBACK_TRIGGER_COPY[trigger];
                    const always = trigger === "usage_limit";
                    return (
                      <li key={trigger}>
                        <label className={`flex items-start justify-between gap-3 ${always ? "" : "cursor-pointer"}`}>
                          <span className="min-w-0">
                            <span className="block text-[11.5px] text-fg/80">{copy.label}</span>
                            <span className="block text-[11px] leading-4 text-[color:var(--kit-text-3)]">{copy.line}</span>
                          </span>
                          <DrawerSwitch
                            label={copy.label}
                            checked={always || triggers.includes(trigger)}
                            disabled={always}
                            onChange={(on) => toggleTrigger(trigger, on)}
                          />
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            {accountsError ? (
              <p className="fc-line pl-[42px]" data-tone="warn" data-testid="fallback-chain-accounts-error">
                {BRAND.NAME} couldn't read this machine's accounts, so a backup can only use its default account for now.
              </p>
            ) : null}

            {view?.notes.length ? (
              <ul className="mt-3 space-y-1 pl-[42px] text-[11px] leading-4 text-[color:var(--kit-text-3)]" data-testid="fallback-chain-notes">
                {view.notes.map((note) => <li key={note}>{note}</li>)}
              </ul>
            ) : null}

            {saveError ? (
              <div className="mt-3">
                <Banner layout="inline" model={{ id: "fallback-chain-save", tone: "error", title: "The chain was not saved", detail: saveError, report: false }} />
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** One node on the rail: its dot (the provider's mark) and its card. */
function RailNode({
  kind,
  state,
  accent,
  glyph,
  children,
  dragging = false,
  settle,
  invite = false,
  bare = false,
  testId,
  onDragOver,
  onDrop,
}: {
  kind: "home" | "step" | "ghost" | "end";
  state: NodeState;
  accent: string;
  glyph: ReactNode;
  children: ReactNode;
  dragging?: boolean;
  settle?: "a" | "b";
  invite?: boolean;
  /** The child draws its own box (the ghost node's button). */
  bare?: boolean;
  testId?: string;
  onDragOver?: DragEventHandler<HTMLElement>;
  onDrop?: DragEventHandler<HTMLElement>;
}) {
  return (
    <li
      className="fc-node"
      data-kind={kind}
      data-state={state}
      data-dragging={dragging ? "true" : undefined}
      data-settle={settle}
      data-invite={invite ? "true" : undefined}
      style={{ "--fc-accent": accent } as CSSProperties}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <div className="fc-node-rail" aria-hidden>
        <span className="fc-node-dot">{glyph}</span>
      </div>
      {bare ? <div className="min-w-0">{children}</div> : <section className="fc-card" data-testid={testId}>{children}</section>}
    </li>
  );
}
