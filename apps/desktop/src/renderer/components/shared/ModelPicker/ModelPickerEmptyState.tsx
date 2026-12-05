import type { ReactNode } from "react";
import type { AuthType, ProviderFamily } from "../../../../shared/modelRegistry";
import type { AgentChatModelCatalogRefreshProvider, OpenProjectBinding } from "../../../../shared/types";
import { ProviderLogo } from "../ProviderLogos";
import { railSelectionFamily, type AuthStatus, type RailSelection } from "./ModelPickerRail";
import { PickerEmptyMessage } from "./PickerEmptyMessage";
import { ProviderEmptyState } from "./providerEmptyState";
import { ProviderToolGate } from "./ProviderToolGate";

export type UnsupportedProviderNotice = {
  title: string;
  body: string;
};

export type ModelPickerEmptyStateProps = {
  selection: RailSelection;
  searchActive: boolean;
  opencodeBinaryInstalled: boolean;
  opencodeBinaryKnown: boolean;
  refreshingProvider?: AgentChatModelCatalogRefreshProvider | null;
  refreshErrorProvider?: AgentChatModelCatalogRefreshProvider | null;
  onRetryRefresh?: () => void;
  providerAuthStatus?: Partial<Record<ProviderFamily, AuthStatus>>;
  onOpenSignIn?: (family?: ProviderFamily, authTypes?: readonly AuthType[]) => void;
  getProviderLabel: (provider: AgentChatModelCatalogRefreshProvider) => string;
  isProviderReady: (status: AuthStatus | undefined) => boolean;
  /** The machine the picker is for; a provider page shows its agent's download there. */
  runtimePin: OpenProjectBinding | null;
  /** The picker is for a terminal. */
  cli?: boolean;
  /** A download the page watched landed: read the machine's models again. */
  onProviderToolReady?: () => void;
  /** When set, this provider is intentionally excluded by the caller (e.g. scout eligibility). */
  unsupportedReason?: UnsupportedProviderNotice | null;
};

export function ModelPickerEmptyState({
  selection,
  searchActive,
  opencodeBinaryInstalled,
  opencodeBinaryKnown,
  refreshingProvider,
  refreshErrorProvider,
  onRetryRefresh,
  providerAuthStatus,
  onOpenSignIn,
  getProviderLabel,
  isProviderReady,
  runtimePin,
  cli = false,
  onProviderToolReady,
  unsupportedReason = null,
}: ModelPickerEmptyStateProps) {
  // The provider pages. The harnesses tab and the Free page draw their own
  // empty states, so they never reach here.
  const family = searchActive ? null : railSelectionFamily(selection);
  if (family) {
    if (unsupportedReason) {
      return (
        <PickerEmptyMessage
          icon={<ProviderLogo family={family} size={22} />}
          title={unsupportedReason.title}
          body={unsupportedReason.body}
          dataAttributes={{
            "data-empty-state-mode": "unsupported-provider",
            "data-unsupported-family": family,
          }}
        />
      );
    }
    if (refreshErrorProvider) {
      return (
        <ProviderRefreshError
          provider={refreshErrorProvider}
          onRetry={onRetryRefresh}
          getProviderLabel={getProviderLabel}
        />
      );
    }
    // An empty provider page may only lack its agent on this machine: the
    // page offers the download first, and its usual words otherwise.
    const toolGate = (fallback: ReactNode) => (
      <ProviderToolGate
        key={`${family}:${runtimePin?.key ?? "tab"}`}
        family={family}
        cli={cli}
        runtimePin={runtimePin}
        variant="page"
        {...(onProviderToolReady ? { onReady: onProviderToolReady } : {})}
      >
        {fallback}
      </ProviderToolGate>
    );
    if (
      opencodeBinaryKnown
      && !opencodeBinaryInstalled
      && (family === "opencode" || family === "ollama" || family === "lmstudio")
    ) {
      return toolGate(
        <ProviderEmptyState
          mode="opencode-required"
          family={family}
          {...(onOpenSignIn ? { onOpenSignIn } : {})}
        />,
      );
    }
    if (refreshingProvider) {
      const label = getProviderLabel(refreshingProvider);
      return (
        <div
          data-empty-state-mode="runtime-loading"
          data-refresh-provider={refreshingProvider}
          role="status"
          aria-live="polite"
          className="flex h-full min-h-[200px] flex-col items-center justify-center gap-1.5 px-4 py-6 text-center"
        >
          <span className="text-[12px] font-semibold text-fg/80">Checking {label}</span>
          <span className="max-w-[260px] text-[11px] leading-relaxed text-muted-fg/60">
            Loading the cached catalog and refreshing it in the background.
          </span>
        </div>
      );
    }
    return toolGate(
      <ProviderEmptyState
        family={family}
        mode={isProviderReady(providerAuthStatus?.[family]) ? "discovery-empty" : "default"}
        {...(onOpenSignIn ? { onOpenSignIn } : {})}
      />,
    );
  }

  let body = "No models match this view.";
  if (searchActive) body = "No models match your search.";
  else if (selection === "favorites") body = "Star a model to pin it here.";
  else if (selection === "recents") body = "Models you use will appear here.";
  return (
    <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-1 px-4 py-6 text-center">
      <span className="text-[11px] font-medium text-muted-fg/65">{body}</span>
    </div>
  );
}

export function ProviderRefreshError({
  provider,
  onRetry,
  getProviderLabel,
}: {
  provider: AgentChatModelCatalogRefreshProvider;
  onRetry?: () => void;
  getProviderLabel: (provider: AgentChatModelCatalogRefreshProvider) => string;
}) {
  const label = getProviderLabel(provider);
  return (
    <div
      data-empty-state-mode="runtime-error"
      data-refresh-provider={provider}
      role="alert"
      aria-live="assertive"
      className="mx-0.5 mb-1 flex items-center justify-between gap-2 rounded-md border border-amber-400/20 bg-amber-400/[0.06] px-2 py-1.5 text-[10px]"
    >
      <span className="min-w-0 truncate text-amber-100/80">Couldn’t refresh {label} models; cached results may be stale.</span>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded border border-amber-300/25 px-1.5 py-0.5 font-semibold text-amber-100/90 hover:bg-amber-300/[0.10]"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}
