import { useCallback, useEffect, useState } from "react";
import type { ProviderFamily } from "../../../shared/modelRegistry";
import { useNavigate } from "react-router-dom";
import {
  getModelById,
  modelSupportsFastMode,
  resolveChatProviderForDescriptor,
  type ModelDescriptor,
} from "../../../shared/modelRegistry";
import { providerSupportsLiveRedirect } from "../../../shared/types/chat";
import type { AiProviderConnections, CtoModelPreferences, OpenProjectBinding } from "../../../shared/types";
import { deriveConfiguredModelIds } from "../../lib/modelOptions";
import { settingsRouteFor } from "../settings/settingsManifest";

/**
 * The providers the CTO can run on, in the words every CTO surface uses.
 * They are the ones whose chats take a new message in the middle of a turn
 * (`CTO_LIVE_REDIRECT_PROVIDERS`).
 */
export const CTO_ELIGIBLE_PROVIDERS_COPY = "Claude, Codex, Cursor, OpenCode or Copilot";

/**
 * The CTO only runs on a model whose chat can take a new message mid-turn
 * (Claude, Codex, Cursor, OpenCode or Copilot): child reports,
 * wakes and the person's follow-ups arrive constantly and must not wait for
 * a turn to end.
 *
 * Resolved through the provider the model would actually launch on, never its
 * registry family: an OpenAI model that is not CLI-wrapped runs under
 * OpenCode, and that is the provider that has to qualify.
 */
export function ctoModelSupportsLiveRedirect(descriptor: ModelDescriptor): boolean {
  return providerSupportsLiveRedirect(resolveChatProviderForDescriptor(descriptor).provider);
}

export type CtoModelSelection = {
  provider: string;
  model: string;
  modelId: string;
  reasoningEffort: string | null;
  supportsFastMode: boolean;
};

/** Resolve a full model selection (provider/model/reasoning) from a model id. */
export function resolveModelSelection(
  modelId: string,
  preferredReasoning: string | null | undefined,
): CtoModelSelection | null {
  const descriptor = getModelById(modelId);
  if (!descriptor) return null;
  return {
    provider: descriptor.family,
    model: descriptor.shortId ?? descriptor.id.split("/").pop() ?? descriptor.id,
    modelId: descriptor.id,
    // A model choice must not rewrite the selected thinking level. Runtime
    // capability handling belongs to launch; the raw preference stays visible.
    reasoningEffort: preferredReasoning ?? null,
    supportsFastMode: modelSupportsFastMode(descriptor),
  };
}

/** The stored form of a model choice (`CtoIdentity.modelPreferences` / `fallbackModels`). */
export function toCtoModelPreferences(
  modelId: string,
  reasoningEffort: string | null = null,
): CtoModelPreferences | null {
  const selection = resolveModelSelection(modelId, reasoningEffort);
  if (!selection) return null;
  return {
    provider: selection.provider,
    model: selection.model,
    modelId: selection.modelId,
    reasoningEffort: selection.reasoningEffort,
  };
}

/** The CTO's providers that DAEX downloads, by their picker family. */
const CTO_DOWNLOADED_PROVIDERS = [
  { provider: "claude", family: "anthropic" },
  { provider: "codex", family: "openai" },
  { provider: "copilot", family: "github-copilot" },
] as const satisfies readonly { provider: keyof AiProviderConnections; family: ProviderFamily }[];

/**
 * The CTO's providers that are signed in on its machine but whose agent is
 * not there yet, so they list no models: a sign-in made after launch, before
 * the download finishes (or after it failed). Each gets its download shown.
 */
export function ctoProvidersAwaitingTool(
  connections: Partial<AiProviderConnections> | null | undefined,
  modelIds: readonly string[],
): ProviderFamily[] {
  const listedFamilies = new Set(modelIds.map((id) => getModelById(id)?.family).filter(Boolean));
  return CTO_DOWNLOADED_PROVIDERS
    .filter(({ provider, family }) => {
      const connection = connections?.[provider];
      return providerSupportsLiveRedirect(provider)
        && connection?.authAvailable === true
        && connection.runtimeDetected === false
        && !listedFamilies.has(family);
    })
    .map(({ family }) => family);
}

/**
 * Loads the models the user has set up (API keys, signed-in CLIs) on the
 * CTO's home machine, narrowed to the ones the CTO can run on, so the CTO's
 * pickers draw from the same catalog as the chat composer. Also exposes a
 * jump to provider settings for the empty case.
 */
export function useCtoModelOptions(pin: OpenProjectBinding | null = null): {
  availableModelIds: string[];
  loadingModels: boolean;
  /** Signed in on the CTO's machine, its agent still downloading or missing there. */
  awaitingToolFamilies: ProviderFamily[];
  /** Read the machine's models again (an agent just landed there). */
  reloadModels: () => void;
  openProviderSettings: () => void;
} {
  const navigate = useNavigate();
  const [availableModelIds, setAvailableModelIds] = useState<string[]>([]);
  const [awaitingToolFamilies, setAwaitingToolFamilies] = useState<ProviderFamily[]>([]);
  const [loadingModels, setLoadingModels] = useState(true);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!pin) {
      // No home machine to ask yet.
      setAvailableModelIds([]);
      setAwaitingToolFamilies([]);
      setLoadingModels(false);
      return () => { cancelled = true; };
    }
    void (async () => {
      try {
        // The CTO runs on its home machine, so its models are that machine's.
        // A reload follows an agent landing there: past the status cache.
        const status = await window.ade.ai.getStatus(reloadTick > 0 ? { force: true } : undefined, pin);
        if (cancelled) return;
        // Narrowed here as well as in the picker's filter, so "no models set
        // up" counts only models the CTO can use.
        const modelIds = deriveConfiguredModelIds(status).filter((modelId) => {
          const descriptor = getModelById(modelId);
          return descriptor ? ctoModelSupportsLiveRedirect(descriptor) : false;
        });
        setAvailableModelIds(modelIds);
        setAwaitingToolFamilies(ctoProvidersAwaitingTool(status.providerConnections, modelIds));
      } catch {
        if (!cancelled) {
          setAvailableModelIds([]);
          setAwaitingToolFamilies([]);
        }
      } finally {
        if (!cancelled) setLoadingModels(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Keyed on the pin's key, not the object (CLAUDE.md, remote machines item 3).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin?.key, reloadTick]);

  const reloadModels = useCallback(() => setReloadTick((tick) => tick + 1), []);

  const openProviderSettings = useCallback(() => {
    navigate(settingsRouteFor("agents.providers"));
  }, [navigate]);

  return { availableModelIds, loadingModels, awaitingToolFamilies, reloadModels, openProviderSettings };
}
