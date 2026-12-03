import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ComposioCatalogEntry,
  ComposioConnectInput,
  ComposioConnectionPatch,
  ComposioConnectionRecord,
} from "../../../../shared/composioConnections";
import { captureError } from "../../../../shared/sentry/capture";
import { subscribeAccountStatus } from "../../../lib/account";
import { ipcErrorMessage } from "../../../lib/format";
import { notifyScopeUpdated } from "./integrationAppShared";

export type ComposioConnectionsState = {
  phase: "loading" | "ready" | "error";
  configured: boolean;
  connections: ComposioConnectionRecord[];
  remoteCatalog: ComposioCatalogEntry[];
  error: string | null;
  reload: (sync?: boolean) => Promise<void>;
  connect: (args: ComposioConnectInput) => Promise<{ connection: ComposioConnectionRecord; redirectUrl: string } | null>;
  update: (connectionId: string, patch: ComposioConnectionPatch) => Promise<ComposioConnectionRecord | null>;
  disconnect: (connectionId: string) => Promise<boolean>;
};

export function useComposioConnections(): ComposioConnectionsState {
  const api = window.ade?.composioApps;
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [configured, setConfigured] = useState(true);
  const [connections, setConnections] = useState<ComposioConnectionRecord[]>([]);
  const [remoteCatalog, setRemoteCatalog] = useState<ComposioCatalogEntry[]>([]);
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

  const connect = useCallback(async (args: ComposioConnectInput) => {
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

  const update = useCallback(async (connectionId: string, patch: ComposioConnectionPatch) => {
    if (!api) return null;
    try {
      const res = await api.update({ connectionId, ...patch });
      setConnections((prev) => prev.map((c) => (c.id === connectionId ? res.connection : c)));
      setError(null);
      if (patch.where !== undefined || patch.projects !== undefined) {
        notifyScopeUpdated();
      }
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
    error,
    reload,
    connect,
    update,
    disconnect,
  };
}
