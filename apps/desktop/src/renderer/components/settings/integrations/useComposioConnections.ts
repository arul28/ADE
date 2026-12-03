import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ComposioCatalogEntry,
  ComposioConnectionRecord,
  ComposioTierPolicy,
  ComposioWhereScope,
} from "../../../../shared/composioConnections";
import { DAEX_CLOUD_WHERE_KEY, type WhereMachineOption } from "../../../../shared/whereScope";
import { captureError } from "../../../../shared/sentry/capture";
import { subscribeAccountStatus } from "../../../lib/account";
import { ipcErrorMessage } from "../../../lib/format";

export type ComposioConnectionsState = {
  phase: "loading" | "ready" | "error";
  configured: boolean;
  connections: ComposioConnectionRecord[];
  remoteCatalog: ComposioCatalogEntry[];
  machines: WhereMachineOption[];
  error: string | null;
  reload: (sync?: boolean) => Promise<void>;
  connect: (args: { toolkitSlug: string; appName?: string; label?: string }) => Promise<{ connection: ComposioConnectionRecord; redirectUrl: string } | null>;
  update: (
    connectionId: string,
    patch: { label?: string; where?: ComposioWhereScope; permissions?: Partial<ComposioTierPolicy>; allowedActions?: string[] },
  ) => Promise<ComposioConnectionRecord | null>;
  disconnect: (connectionId: string) => Promise<boolean>;
};

export function useComposioConnections(): ComposioConnectionsState {
  const api = window.ade?.composioApps;
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [configured, setConfigured] = useState(true);
  const [connections, setConnections] = useState<ComposioConnectionRecord[]>([]);
  const [remoteCatalog, setRemoteCatalog] = useState<ComposioCatalogEntry[]>([]);
  const [machines, setMachines] = useState<WhereMachineOption[]>([
    { key: DAEX_CLOUD_WHERE_KEY, name: "DAEX Cloud" },
  ]);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async (sync = false) => {
    if (!api) {
      setPhase("ready");
      setConfigured(false);
      return;
    }
    try {
      const res = await api.list(sync);
      setConfigured(res.configured);
      setConnections(res.connections);
      setError(null);
      setPhase("ready");
    } catch (failure) {
      setError(ipcErrorMessage(failure) || "Couldn't load connected apps.");
      setPhase("error");
    }
  }, [api]);

  const lastAccountKeyRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    let active = true;
    const loadSupporting = () => {
      void reload(true);
      if (api) {
        void api.catalog().then((res) => {
          if (active && Array.isArray(res.items)) setRemoteCatalog(res.items);
        }).catch((err: unknown) => {
          captureError(err, {
            tags: { feature: "composio_connections", action: "catalog" },
            fingerprint: ["composio_connections", "catalog"],
            handled: true,
          });
        });
      }
      // Load the account's computers for the Where picker (DAEX Cloud always included as one machine).
      const listMachines = window.ade?.account?.listMachines;
      if (listMachines) {
        void listMachines().then((res) => {
          if (!active) return;
          const own: WhereMachineOption[] = (res?.machines ?? [])
            .filter((m) => m.deviceType !== "cloud" && m.machineKey)
            .map((m) => ({
              key: m.machineKey,
              name: m.customName?.trim() || m.name?.trim() || m.machineKey.slice(0, 8),
            }));
          setMachines([...own, { key: DAEX_CLOUD_WHERE_KEY, name: "DAEX Cloud" }]);
        }).catch((err: unknown) => {
          captureError(err, {
            tags: { feature: "composio_connections", action: "list_machines" },
            fingerprint: ["composio_connections", "list_machines"],
            handled: true,
          });
        });
      }
    };
    loadSupporting();
    const unsub = subscribeAccountStatus((status) => {
      if (!active) return;
      const nextKey = status.signedIn ? (status.userId?.trim() || "__signed_in__") : null;
      if (lastAccountKeyRef.current === nextKey) return;
      const prevKey = lastAccountKeyRef.current;
      lastAccountKeyRef.current = nextKey;
      if (!status.signedIn) {
        setConnections([]);
        setRemoteCatalog([]);
        setMachines([{ key: DAEX_CLOUD_WHERE_KEY, name: "DAEX Cloud" }]);
        setError(null);
        setPhase("ready");
      } else if (prevKey !== undefined) {
        loadSupporting();
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, [api, reload]);

  const connect = useCallback(async (args: { toolkitSlug: string; appName?: string; label?: string }) => {
    if (!api) return null;
    try {
      const started = await api.connect({ ...args, openBrowser: true });
      setConnections((prev) => [...prev.filter((c) => c.id !== started.connection.id), started.connection]);
      setError(null);
      return started;
    } catch (failure) {
      setError(ipcErrorMessage(failure) || "Could not start app connection.");
      return null;
    }
  }, [api]);

  const update = useCallback(async (
    connectionId: string,
    patch: { label?: string; where?: ComposioWhereScope; permissions?: Partial<ComposioTierPolicy>; allowedActions?: string[] },
  ) => {
    if (!api) return null;
    try {
      const res = await api.update({ connectionId, ...patch });
      setConnections((prev) => prev.map((c) => (c.id === connectionId ? res.connection : c)));
      setError(null);
      return res.connection;
    } catch (failure) {
      setError(ipcErrorMessage(failure) || "Could not update connection settings.");
      return null;
    }
  }, [api]);

  const disconnect = useCallback(async (connectionId: string) => {
    if (!api) return false;
    try {
      await api.disconnect(connectionId);
      setConnections((prev) => prev.filter((c) => c.id !== connectionId));
      setError(null);
      return true;
    } catch (failure) {
      setError(ipcErrorMessage(failure) || "Could not disconnect app.");
      return false;
    }
  }, [api]);

  return {
    phase,
    configured,
    connections,
    remoteCatalog,
    machines,
    error,
    reload,
    connect,
    update,
    disconnect,
  };
}
