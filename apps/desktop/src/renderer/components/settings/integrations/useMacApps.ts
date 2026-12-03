import { useCallback, useEffect, useState } from "react";
import type { MacAppId, MacAppSettings, MacAppStatus } from "../../../../shared/types/macAppsIntegration";
import { ipcErrorMessage } from "../../../lib/format";

export type MacAppsState = {
  phase: "loading" | "ready" | "error";
  statuses: MacAppStatus[];
  supported: boolean;
  error: string | null;
  reload: () => Promise<void>;
  update: (id: MacAppId, patch: Partial<MacAppSettings>) => Promise<MacAppStatus | null>;
};

export function useMacApps(): MacAppsState {
  const api = window.ade?.macApps;
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [statuses, setStatuses] = useState<MacAppStatus[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!api) {
      setPhase("ready");
      setStatuses([]);
      return;
    }
    try {
      const list = await api.listStatuses();
      setStatuses(list);
      setError(null);
      setPhase("ready");
    } catch (failure) {
      setError(ipcErrorMessage(failure) || "Couldn't read Mac app integrations.");
      setPhase("error");
    }
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const update = useCallback(async (id: MacAppId, patch: Partial<MacAppSettings>) => {
    if (!api) return null;
    try {
      const next = await api.setSettings(id, patch);
      setStatuses((prev) => prev.map((s) => (s.id === id ? next : s)));
      setError(null);
      return next;
    } catch (failure) {
      setError(ipcErrorMessage(failure) || "Could not update Mac app settings.");
      return null;
    }
  }, [api]);

  return {
    phase,
    statuses,
    supported: statuses.some((s) => s.supported),
    error,
    reload,
    update,
  };
}
