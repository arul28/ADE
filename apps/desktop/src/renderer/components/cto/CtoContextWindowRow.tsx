/**
 * The CTO's context window row (Settings › Brain › Model).
 *
 * Only Copilot offers a choice: a Copilot model whose catalog lists a long
 * tier. Every other CTO provider's model has one fixed window, so the row
 * renders nothing for them. Copilot's models are discovered per machine, so
 * the catalog is read from the CTO's home machine by its pin, into that
 * machine's catalog bucket.
 */
import React, { useEffect, useMemo } from "react";
import type { AgentChatCopilotContextTier, OpenProjectBinding } from "../../../shared/types";
import { ModernRow, SettingsSegmented } from "../settings/primitives";
import {
  ensureRuntimeCatalogDescriptors,
  resolveModelDescriptorWithRuntimeCatalog,
} from "../shared/ModelPicker/modelCatalog";
import { formatTokenCount } from "../shared/ModelPicker/modelFacts";
import { DEFAULT_RUNTIME_CATALOG_SCOPE, getSharedRuntimeCatalog } from "../shared/ModelPicker/runtimeCatalogCache";
import { fetchSharedRuntimeCatalog } from "../shared/ModelPicker/sharedCatalogFetch";
import { useRuntimeCatalogVersion } from "../shared/ModelPicker/useRuntimeCatalogVersion";

/** The two windows the model offers, as labels ("272K", "1M"), or null when it has no choice. */
function useCopilotContextWindows(
  pin: OpenProjectBinding | null,
  modelId: string,
): { standard: string | null; long: string | null } | null {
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
    const descriptor = resolveModelDescriptorWithRuntimeCatalog(modelId, scopeKey);
    if (!descriptor?.supportedContextTiers?.includes("long_context")) return null;
    return {
      standard: formatTokenCount(descriptor.contextWindow),
      long: formatTokenCount(descriptor.longContextWindow),
    };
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
  const windows = useCopilotContextWindows(pin, modelId);
  if (!windows) return null;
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
