import React from "react";
import type { ProviderFamily } from "../../../shared/modelRegistry";
import type { CtoAvatarLook, OpenProjectBinding } from "../../../shared/types";
import { ModelPicker } from "../shared/ModelPicker/ModelPicker";
import { familyToolProvider, ProviderToolGate } from "../shared/ModelPicker/ProviderToolGate";
import { TechnicalDetailsFold } from "../app/errorSurfaceKit";
import { CtoAvatar } from "./avatar/CtoAvatar";
import { CTO_ELIGIBLE_PROVIDERS_COPY, ctoModelSupportsLiveRedirect } from "./useCtoModelOptions";

/**
 * The CTO's welcome: it is asleep until it has a model. Picking one wakes it
 * (a happy hop) before the thread takes the page. There is no setup wizard and
 * no pitch: the sleeping avatar, its name, one status word and the picker.
 */
export function CtoWelcome({
  look,
  name,
  availableModelIds,
  loadingModels,
  runtimePin = null,
  awaitingToolFamilies = [],
  onModelsChanged,
  switchingModel,
  waking,
  error,
  onPick,
  onOpenProviderSettings,
}: {
  look: CtoAvatarLook;
  name: string;
  availableModelIds: string[];
  loadingModels: boolean;
  /** The CTO's home machine: its models, and where an agent downloads. */
  runtimePin?: OpenProjectBinding | null;
  /** Signed in there, its agent not downloaded yet (`ctoProvidersAwaitingTool`). */
  awaitingToolFamilies?: readonly ProviderFamily[];
  /** An agent landed on the CTO's machine: read its models again. */
  onModelsChanged?: () => void;
  switchingModel: boolean;
  /** A model was just picked: the avatar wakes before the thread appears. */
  waking: boolean;
  error: string | null;
  onPick: (modelId: string) => void;
  onOpenProviderSettings: () => void;
}) {
  const avatarState = waking ? "happy" : switchingModel ? "thinking" : "asleep";
  const noModels = !loadingModels && availableModelIds.length === 0;
  // A signed-in provider whose agent is still on its way is not "no models".
  const awaitingLabel = noModels && awaitingToolFamilies.length > 0
    ? familyToolProvider(awaitingToolFamilies[0]!)?.label ?? null
    : null;
  const status = waking
    ? "Morning! Let's go."
    : switchingModel
      ? "Waking up…"
      : loadingModels
        ? "Checking sign-ins…"
        : awaitingLabel
          ? `Waiting for ${awaitingLabel}`
          : noModels
            ? "No models signed in"
            : "Asleep";
  return (
    <div className="ade-cto-welcome" data-testid="cto-model-pick" data-waking={waking ? "true" : undefined}>
      <div className="ade-cto-welcome-inner">
        <div className="ade-cto-welcome-avatar">
          <div className="ade-cto-profile-halo" aria-hidden />
          <CtoAvatar look={look} state={avatarState} size={120} motion="live" title={`${name}, ${status}`} />
        </div>
        <h1 className="ade-cto-welcome-title">{name}</h1>
        <p
          key={waking ? "wake" : "sleep"}
          className={`ade-cto-status-word${waking ? " ade-cto-welcome-wake" : ""}`}
          data-tone={noModels && !awaitingLabel && !waking ? "warn" : undefined}
          role="status"
        >
          <span>{status}</span>
        </p>

        {!waking && awaitingToolFamilies.length > 0 ? (
          // The download of each signed-in provider's agent, on the CTO's machine.
          <div className="mb-3 flex w-full max-w-[360px] flex-col gap-2">
            {awaitingToolFamilies.map((family) => (
              <ProviderToolGate
                key={`${family}:${runtimePin?.key ?? "tab"}`}
                family={family}
                runtimePin={runtimePin}
                variant="card"
                {...(onModelsChanged ? { onReady: onModelsChanged } : {})}
              />
            ))}
          </div>
        ) : null}

        {noModels && awaitingLabel && !waking ? null : noModels && !waking ? (
          <button
            type="button"
            className="kit-btn kit-btn-primary"
            title={`${name} runs on ${CTO_ELIGIBLE_PROVIDERS_COPY}`}
            onClick={onOpenProviderSettings}
          >
            Sign in
          </button>
        ) : (
          // Only models that take a message mid-turn are listed; the tooltip
          // says which, for the person whose favourite is missing. While it
          // wakes the slot stays (hidden) so the hop doesn't shift the page.
          <div
            className="ade-cto-welcome-picker"
            title={`${name} runs on ${CTO_ELIGIBLE_PROVIDERS_COPY}`}
            aria-hidden={waking || undefined}
            style={waking ? { visibility: "hidden" } : undefined}
          >
            <ModelPicker
              value=""
              emptyLabel="Pick a model to wake"
              availableModelIds={availableModelIds}
              {...(runtimePin ? { runtimePin } : {})}
              filter={ctoModelSupportsLiveRedirect}
              disabled={switchingModel || loadingModels || waking}
              onChange={onPick}
              onOpenSignIn={onOpenProviderSettings}
            />
          </div>
        )}

        {error ? <TechnicalDetailsFold text={error} className="mt-4 w-full text-left" /> : null}
      </div>
    </div>
  );
}
