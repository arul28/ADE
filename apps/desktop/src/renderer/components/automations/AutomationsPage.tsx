import { type ReactElement, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { AutomationRuleDraft } from "../../../shared/types";
import { AutomationsWorkspace } from "./AutomationsWorkspace";
import { ProductionAutomationsComingSoon, WebAutomationsOverview } from "./AutomationsComingSoon";
import { isWebClientMode } from "../../lib/webClientMode";
import { useAppStore } from "../../state/appStore";
import { isAdeCloudBinding } from "../../../shared/adeCloud/binding";
import { AutomationsAccountList } from "./AutomationsAccountList";

type AutomationsAvailabilityState = "checking" | "disabled" | "enabled";

// `isPackaged` and `automationsEnabled` never change for a given app session,
// so cache the first resolved verdict keyed by the `getInfo` function identity
// (preserving test isolation when tests swap `window.ade.app.getInfo`).
let cachedAvailabilityFn: unknown = null;
let cachedAvailabilityState: Exclude<AutomationsAvailabilityState, "checking"> | null = null;

function readCachedAvailability(): Exclude<AutomationsAvailabilityState, "checking"> | null {
  try {
    const getInfo = window.ade?.app?.getInfo;
    if (typeof getInfo !== "function") return "enabled";
    return cachedAvailabilityFn === getInfo ? cachedAvailabilityState : null;
  } catch {
    return "enabled";
  }
}

function useAutomationsAvailabilityState(): AutomationsAvailabilityState {
  const [state, setState] = useState<AutomationsAvailabilityState>(
    () => readCachedAvailability() ?? "checking",
  );

  useEffect(() => {
    const cached = readCachedAvailability();
    if (cached) {
      setState(cached);
      return;
    }
    let cancelled = false;
    let getInfoFn: (() => Promise<{ isPackaged: boolean; automationsEnabled?: boolean }>) | null = null;
    let probe: Promise<{ isPackaged: boolean; automationsEnabled?: boolean }> | null = null;
    try {
      const getInfo = window.ade?.app?.getInfo;
      if (typeof getInfo === "function") {
        getInfoFn = getInfo;
        probe = getInfo();
      }
    } catch {
      probe = null;
    }
    if (!probe) {
      setState("enabled");
      return () => {
        cancelled = true;
      };
    }
    probe.then(
      (info) => {
        // Older runtimes without the flag fall back to the pre-flag rule.
        const next: Exclude<AutomationsAvailabilityState, "checking"> =
          (info.automationsEnabled ?? !info.isPackaged) ? "enabled" : "disabled";
        cachedAvailabilityFn = getInfoFn;
        cachedAvailabilityState = next;
        if (!cancelled) setState(next);
      },
      () => {
        if (!cancelled) setState("enabled");
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}

export function AutomationsProductionGate({ children }: { children: ReactElement }) {
  const state = useAutomationsAvailabilityState();

  if (state === "checking") {
    return (
      <div className="flex h-full min-w-0 flex-col bg-bg">
        <div className="flex flex-1 flex-col items-center justify-center gap-3">
          <div className="h-4 w-48 animate-pulse rounded-md bg-fg/[0.06]" />
          <div className="text-[11px] font-medium text-muted-fg/60">Checking automation availability…</div>
        </div>
      </div>
    );
  }

  if (state === "disabled") return isWebClientMode() ? <WebAutomationsOverview /> : <ProductionAutomationsComingSoon />;

  return children;
}

export function AutomationsPage({ active = true }: { active?: boolean } = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const [pendingDraft, setPendingDraft] = useState<AutomationRuleDraft | null>(null);
  // No own computer online: the tab is on ADE Cloud, and the rules come from the account.
  const binding = useAppStore((state) => state.projectBinding);
  const accountOnly = isAdeCloudBinding(binding);

  useEffect(() => {
    console.info(`renderer.page ${JSON.stringify({ page: "automations" })}`);
  }, []);

  // /automations/templates is a view of this page, not its own page, so the
  // rule list and whatever you had open stay put while you browse templates.
  const templatesOpen = location.pathname === "/automations/templates";

  // A draft handed over in location.state, for direct navigations.
  useEffect(() => {
    if (!active) return;
    const state = location.state as { draft?: AutomationRuleDraft } | null;
    if (state?.draft) {
      setPendingDraft(state.draft);
      // Clear state so refresh doesn't re-seed.
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [active, location.pathname, location.state, navigate]);

  return (
    <AutomationsProductionGate>
      <div className="flex h-full w-full flex-col overflow-hidden bg-bg text-fg" data-testid="automations-page">
        <div className="flex-1 min-h-0 overflow-hidden">
          {accountOnly ? (
            <AutomationsAccountList origin={binding.gitOriginUrl ?? null} active={active} />
          ) : (
          <AutomationsWorkspace
            active={active}
            pendingDraft={pendingDraft}
            onDraftConsumed={() => setPendingDraft(null)}
            onOpenTemplates={() => navigate("/automations/templates")}
            templatesOpen={templatesOpen}
            onCloseTemplates={() => {
              if (templatesOpen) navigate("/automations");
            }}
          />
          )}
        </div>
      </div>
    </AutomationsProductionGate>
  );
}
