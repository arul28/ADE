import React, { useMemo } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { getModelById, resolveChatProviderForDescriptor, type ModelDescriptor, type ProviderFamily } from "../../../shared/modelRegistry";
import { botMayRunOnProvider } from "../../../shared/botBrain";
import { ModelPicker } from "../shared/ModelPicker/ModelPicker";
import { ReasoningEffortPicker } from "../shared/ModelPicker/ReasoningEffortPicker";
import { resolveScopedModelDescriptor } from "../shared/ModelPicker/modelCatalog";
import { isPiRoutedModel } from "../shared/ModelPicker/modelFacts";
import { resolveAdeCloudDraftModelIds, useCloudModelCatalog } from "../../state/cloudModelCatalog";
import { ctoUnsupportedProviderReason, useCtoModelOptions } from "../cto/useCtoModelOptions";

/** Whether a scout can run on this model (a new message joins the running turn). */
export function botRunsOnModel(descriptor: ModelDescriptor): boolean {
  return botMayRunOnProvider(resolveChatProviderForDescriptor(descriptor).provider);
}

/** The families with a model in the list: the home's sign-ins, as the picker reads them. */
function authStatusOf(ids: readonly string[], catalogScopeKey: string | undefined): Partial<Record<ProviderFamily, "ok">> {
  const status: Partial<Record<ProviderFamily, "ok">> = {};
  for (const id of ids) {
    const descriptor = catalogScopeKey ? resolveScopedModelDescriptor(id, catalogScopeKey) : getModelById(id);
    if (descriptor) status[isPiRoutedModel(descriptor) ? "pi" : descriptor.family] = "ok";
  }
  return status;
}

/**
 * The models a scout could run on where it is about to live, before it (or
 * its computer) exists: one of the person's computers by its machine pin
 * (`machineScopePin`: that computer's sign-ins, never this window's tab), or
 * DAEX Cloud from the account server's list (`GET /cloud/models`, the same on
 * every client), which needs no computer.
 */
export function useBotHomeModelOptions(where: { kind: "cloud" } | { kind: "machine"; pin: OpenProjectBinding } | null): {
  availableModelIds: string[];
  loadingModels: boolean;
  /** The computer didn't answer (an older DAEX there): the list is DAEX Cloud's, not its own sign-ins. */
  machineUnread: boolean;
} {
  const machine = useCtoModelOptions(where?.kind === "machine" ? where.pin : null);
  // A computer that can't answer the machine read gets the account's list instead of none.
  const machineUnread = where?.kind === "machine" && machine.readFailed;
  const cloud = where?.kind === "cloud" || machineUnread;
  const cloudCatalog = useCloudModelCatalog(cloud);
  const cloudIds = useMemo(() => {
    const ids = resolveAdeCloudDraftModelIds(cloudCatalog.catalog);
    return ids.filter((id) => {
      const descriptor = getModelById(id);
      return descriptor ? botRunsOnModel(descriptor) : false;
    });
  }, [cloudCatalog.catalog]);
  if (!where) return { availableModelIds: [], loadingModels: false, machineUnread: false };
  return cloud
    ? { availableModelIds: cloudIds, loadingModels: cloudCatalog.loading || (!cloudCatalog.catalog && !cloudCatalog.error), machineUnread }
    : { availableModelIds: machine.availableModelIds, loadingModels: machine.loadingModels, machineUnread: false };
}

/**
 * A scout's brain: its main model and thinking level, from the models its
 * home can run. The same picker in the new-scout sheet and in Settings ›
 * Brain while its home is not live (a DAEX Cloud computer that rests or is
 * not made yet): a pick there is the registry's `brain` row, which the home
 * reads when it next starts the scout's chat.
 */
export function BotBrainPicker({
  modelId,
  reasoningEffort,
  availableModelIds,
  catalogScopeKey,
  disabled = false,
  emptyLabel = "Its home picks",
  onChange,
}: {
  modelId: string;
  reasoningEffort: string | null;
  availableModelIds: string[];
  catalogScopeKey?: string;
  disabled?: boolean;
  emptyLabel?: string;
  onChange: (modelId: string, reasoningEffort: string | null) => void;
}) {
  const providerAuthStatus = useMemo(() => authStatusOf(availableModelIds, catalogScopeKey), [availableModelIds, catalogScopeKey]);
  return (
    <span className="flex items-center gap-2">
      <ModelPicker
        value={modelId}
        emptyLabel={emptyLabel}
        availableModelIds={availableModelIds}
        filter={botRunsOnModel}
        unsupportedProviderReason={ctoUnsupportedProviderReason}
        disabled={disabled}
        // The list is the home's, never this window's tab machine.
        runtimePin={null}
        providerAuthStatus={providerAuthStatus}
        providerRuntimeMissing={{}}
        {...(catalogScopeKey ? { catalogScopeKey } : {})}
        constrainToAvailableModelIds
        skipRuntimeCatalogFilter
        onChange={(next) => onChange(next, reasoningEffort)}
      />
      {modelId ? (
        <ReasoningEffortPicker
          modelId={modelId}
          reasoningEffort={reasoningEffort}
          {...(catalogScopeKey ? { catalogScopeKey } : {})}
          disabled={disabled}
          onChange={(effort) => onChange(modelId, effort)}
        />
      ) : null}
    </span>
  );
}
