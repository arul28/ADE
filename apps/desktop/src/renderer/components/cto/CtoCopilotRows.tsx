/**
 * The CTO's Copilot rows (Settings › Brain › Model).
 *
 * Context window: a Copilot model whose catalog lists a long tier. Fusion
 * profile: Copilot's Auto model, with the tiers this account may pick. Every
 * other CTO provider has neither choice, so the rows render nothing for them.
 * Copilot's models are discovered per machine, so the catalog is read from
 * the CTO's home machine by its pin, into that machine's catalog bucket.
 */
import React, { useEffect, useMemo } from "react";
import type { AgentChatCopilotAutoTier, AgentChatCopilotContextTier, OpenProjectBinding } from "../../../shared/types";
import type { ModelDescriptor } from "../../../shared/modelRegistry";
import {
  copilotAutoTierIsMultiPass,
  copilotAutoTierLabel,
  copilotAutoTierPickerOptions,
} from "../../../shared/copilotAutoTier";
import { ModernRow, SettingsSegmented } from "../settings/primitives";
import {
  ensureRuntimeCatalogDescriptors,
  resolveModelDescriptorWithRuntimeCatalog,
} from "../shared/ModelPicker/modelCatalog";
import { formatTokenCount } from "../shared/ModelPicker/modelFacts";
import { DEFAULT_RUNTIME_CATALOG_SCOPE, getSharedRuntimeCatalog } from "../shared/ModelPicker/runtimeCatalogCache";
import { fetchSharedRuntimeCatalog } from "../shared/ModelPicker/sharedCatalogFetch";
import { useRuntimeCatalogVersion } from "../shared/ModelPicker/useRuntimeCatalogVersion";

/** The model's descriptor from the home machine's catalog, for a Copilot model; else null. */
function useCopilotDescriptor(pin: OpenProjectBinding | null, modelId: string): ModelDescriptor | null {
  const scopeKey = pin?.key ?? DEFAULT_RUNTIME_CATALOG_SCOPE;
  const catalogVersion = useRuntimeCatalogVersion(scopeKey);
  const onCopilot = modelId.startsWith("github-copilot/");
  useEffect(() => {
    if (!pin || !onCopilot || getSharedRuntimeCatalog(pin.key)) return;
    void fetchSharedRuntimeCatalog({ scopeKey: pin.key, mode: "cached", pin });
    // Keyed on the pin's key, not the object (CLAUDE.md, remote machines item 3).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin?.key, onCopilot]);
  return useMemo(() => {
    if (!onCopilot) return null;
    // The fetch stores the catalog unparsed; parse it here rather than wait
    // for the model picker to, or a cold load never shows the row.
    ensureRuntimeCatalogDescriptors(scopeKey);
    return resolveModelDescriptorWithRuntimeCatalog(modelId, scopeKey) ?? null;
    // The version: this machine's catalog arrived or changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogVersion, modelId, onCopilot, scopeKey]);
}

export function CtoContextWindowRow({
  pin,
  modelId,
  value,
  hint,
  disabled,
  onChange,
}: {
  /** The CTO home machine's binding; the catalog is read there. */
  pin: OpenProjectBinding | null;
  /** The main model (the person's pick), not a backup the thread is on for now. */
  modelId: string;
  value: AgentChatCopilotContextTier;
  hint: string;
  disabled: boolean;
  onChange: (tier: AgentChatCopilotContextTier) => void;
}) {
  const descriptor = useCopilotDescriptor(pin, modelId);
  if (!descriptor?.supportedContextTiers?.includes("long_context")) return null;
  const windows = {
    standard: formatTokenCount(descriptor.contextWindow),
    long: formatTokenCount(descriptor.longContextWindow),
  };
  return (
    <ModernRow
      title="Context window"
      hint={hint}
      control={
        <SettingsSegmented
          ariaLabel="Context window"
          value={value}
          disabled={disabled}
          options={[
            { value: "default", label: windows.standard ? `Standard · ${windows.standard}` : "Standard" },
            { value: "long_context", label: windows.long ? `Long · ${windows.long}` : "Long" },
          ]}
          onChange={onChange}
        />
      }
    />
  );
}

/**
 * Copilot Auto's Fusion profile. The tiers are the ones this account may pick
 * (the catalog's Auto row); a tier the plan refuses is left out, and a saved
 * tier the list lacks stays shown so it is not lost. Unset reads as Standard,
 * as the composer's picker shows it.
 */
export function CtoFusionProfileRow({
  pin,
  modelId,
  value,
  hint,
  disabled,
  onChange,
}: {
  /** The CTO home machine's binding; the catalog is read there. */
  pin: OpenProjectBinding | null;
  /** The main model (the person's pick), not a backup the thread is on for now. */
  modelId: string;
  value: AgentChatCopilotAutoTier | null;
  /** What to say when the picked tier runs a single pass. */
  hint: string;
  disabled: boolean;
  onChange: (tier: AgentChatCopilotAutoTier) => void;
}) {
  const descriptor = useCopilotDescriptor(pin, modelId);
  if (descriptor?.family !== "github-copilot" || descriptor.providerModelId !== "auto") return null;
  const selected = value ?? "standard";
  const listed = copilotAutoTierPickerOptions(descriptor.copilotAutoTiers).filter((option) => option.enabled);
  const options = listed.some((option) => option.tier === selected)
    ? listed
    : [...listed, { tier: selected, label: copilotAutoTierLabel(selected), enabled: true, multiPass: copilotAutoTierIsMultiPass(selected) }];
  return (
    <ModernRow
      title="Fusion profile"
      hint={copilotAutoTierIsMultiPass(selected)
        ? "Several passes per message; each counts toward your Copilot usage"
        : hint}
      control={
        <SettingsSegmented
          ariaLabel="Fusion profile"
          value={selected}
          disabled={disabled}
          options={options.map((option) => ({ value: option.tier, label: option.label }))}
          onChange={onChange}
        />
      }
    />
  );
}
