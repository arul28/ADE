import { useEffect, useMemo, useState } from "react";
import type { AgentChatModelCatalog } from "../../../shared/types";
import type { BotId } from "../../../shared/types/bots";
import { descriptorsFromAgentChatModelCatalog, resolveScopedModelDescriptor } from "../shared/ModelPicker/modelCatalog";
import { isPiRoutedModel } from "../shared/ModelPicker/modelFacts";
import { getModelById, resolveChatProviderForDescriptor, type ModelDescriptor, type ProviderFamily } from "../../../shared/modelRegistry";
import { resolveAdeCloudDraftModelIds, useCloudModelCatalog } from "../../state/cloudModelCatalog";
import { botMayRunOnProvider } from "../../../shared/botBrain";
import type { BotHomeView } from "./botHome";
import { useAdeCloudAccountRead } from "../../lib/adeCloudAccountRead";
import { catalogFromCopyModels } from "../../../shared/botRestingCopy";

/**
 * The models a scout can run on: its HOME's sign-ins, never this computer's.
 * Read once from the home's chat catalog (`chat.modelCatalog` through
 * `bots.call`) while the home is live, again only when the home changes; no
 * poll. Narrowed to the models a scout can run on (`botMayRunOnProvider`: a
 * new message joins the running turn). A resting cloud home is not read (a call would wake it): its
 * list comes from the account copy its computer saved after its last turn
 * (`copy.models`), so the picker works with the computer asleep; a pick is
 * the registry's brain row, which the home applies from its next turn.
 *
 * `providerAuthStatus` is the home's sign-ins as the picker reads them (a
 * family with a model the home can run is signed in there), so the picker
 * never shows this computer's sign-ins for a scout that lives elsewhere.
 * `catalogScopeKey` is where the home's descriptors were parsed.
 */
export function useBotModelOptions(botId: BotId, home: BotHomeView): {
  availableModelIds: string[];
  loadingModels: boolean;
  providerAuthStatus: Partial<Record<ProviderFamily, "ok">>;
  catalogScopeKey: string;
} {
  const catalogScopeKey = `bot:${botId}`;
  const runsOn = (descriptor: ModelDescriptor): boolean =>
    botMayRunOnProvider(resolveChatProviderForDescriptor(descriptor).provider);
  const [state, setState] = useState<{ key: string; ids: string[]; loading: boolean }>({ key: "", ids: [], loading: false });
  const target = home.live ? home.target : null;
  const copyRead = useAdeCloudAccountRead(home.resting ? { call: "botCopy" as const, botId } : null);
  const savedModels = home.resting && copyRead.state.data?.available ? copyRead.state.data.copy?.models ?? null : null;
  const restingLoading = home.resting && copyRead.state.status === "loading";
  // A DAEX Cloud home with no list saved yet (its computer is not made, or
  // never finished a turn): the account server's list, the one every new
  // cloud chat picks from. Reading it needs no computer.
  const needsCloudList = home.kind === "cloud" && home.resting && !savedModels && !restingLoading;
  const cloudCatalog = useCloudModelCatalog(needsCloudList);
  const cloudIds = useMemo(() => (needsCloudList
    ? resolveAdeCloudDraftModelIds(cloudCatalog.catalog).filter((id) => {
        const descriptor = getModelById(id);
        return descriptor ? botMayRunOnProvider(resolveChatProviderForDescriptor(descriptor).provider) : false;
      })
    : null), [cloudCatalog.catalog, needsCloudList]);
  const cloudLoading = needsCloudList && !cloudCatalog.catalog && !cloudCatalog.error;
  useEffect(() => {
    if (!target) {
      // A resting cloud home: the list its computer saved, parsed like a live catalog.
      const ids = savedModels
        ? descriptorsFromAgentChatModelCatalog(catalogFromCopyModels(savedModels), runsOn, catalogScopeKey).availableModelIds
        : [];
      setState({ key: home.key, ids, loading: restingLoading });
      return undefined;
    }
    let cancelled = false;
    setState({ key: home.key, ids: [], loading: true });
    void window.ade.bots.call<AgentChatModelCatalog>({ botId, method: "chat.modelCatalog", args: {} }, target)
      .then((catalog) => {
        if (cancelled) return;
        const { availableModelIds } = descriptorsFromAgentChatModelCatalog(catalog, runsOn, catalogScopeKey);
        setState({ key: home.key, ids: availableModelIds, loading: false });
      })
      .catch(() => {
        if (!cancelled) setState({ key: home.key, ids: [], loading: false });
      });
    return () => { cancelled = true; };
    // Keyed on the home's key: a rebuilt target for the same home reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId, home.key, savedModels, restingLoading]);
  const fromHome = state.key === home.key ? state : { ids: [] as string[], loading: Boolean(target) };
  const current = cloudIds ? { ids: cloudIds, loading: cloudLoading } : fromHome;
  const ids = current.ids;
  const providerAuthStatus = useMemo(() => {
    const status: Partial<Record<ProviderFamily, "ok">> = {};
    for (const id of ids) {
      const descriptor = resolveScopedModelDescriptor(id, catalogScopeKey);
      if (descriptor) status[isPiRoutedModel(descriptor) ? "pi" : descriptor.family] = "ok";
    }
    return status;
  }, [catalogScopeKey, ids]);
  return { availableModelIds: ids, loadingModels: current.loading, providerAuthStatus, catalogScopeKey };
}
