import { describe, expect, it, vi } from "vitest";
import type { SyncRoleSnapshot } from "../../../../desktop/src/shared/types/sync";
import { checkHostReachability } from "./hostReachabilityCheck";

function snapshot(tailscalePublished: boolean): SyncRoleSnapshot {
  return {
    localDevice: { name: "MacBook Pro" },
    routeHealth: {
      listener: {
        listenerBound: true,
        loopbackAdeValidated: true,
        port: 8787,
        lastFailureAt: null,
        reason: null,
        lastSuccessAt: null,
      },
      tailscale: {
        enabled: true,
        tailscalePublished,
        tailscaleReachable: tailscalePublished,
        lastFailureAt: tailscalePublished ? null : "2026-12-01T08:00:00.000Z",
        reason: tailscalePublished ? null : "Tailscale is stopped.",
        lastSuccessAt: null,
      },
      relay: {
        enabled: false,
        relayControlConnected: false,
        relayBridgeValidated: false,
        lastFailureAt: null,
        skipReason: null,
        lastControlError: null,
        lastControlOpenAt: null,
        lastBridgeValidationAt: null,
      },
    },
  } as unknown as SyncRoleSnapshot;
}

function tailnetCheck(report: Awaited<ReturnType<typeof checkHostReachability>>) {
  return report.checks.find((check) => check.id === "tailnet");
}

describe("checkHostReachability", () => {
  it("heals a stale 'Tailscale is stopped.' publication once Tailscale is running", async () => {
    let published = false;
    const getStatus = vi.fn(async () => snapshot(published));
    const retryTailscaleServe = vi.fn(async () => {
      published = true;
    });

    const report = await checkHostReachability({
      getStatus,
      runSelfProbe: null,
      accountSignedIn: false,
      readTailscaleStatus: async () => ({ installed: true, backendState: "Running", exitNodeName: null }),
      retryTailscaleServe,
    });

    expect(retryTailscaleServe).toHaveBeenCalledTimes(1);
    expect(getStatus).toHaveBeenCalledTimes(2);
    expect(tailnetCheck(report)?.state).toBe("ok");
  });

  it.each([
    { name: "already published", published: true, backendState: "Running" },
    { name: "Tailscale stopped", published: false, backendState: "Stopped" },
  ])("does not retry tailscale serve when $name", async ({ published, backendState }) => {
    const getStatus = vi.fn(async () => snapshot(published));
    const retryTailscaleServe = vi.fn(async () => {});

    await checkHostReachability({
      getStatus,
      runSelfProbe: null,
      accountSignedIn: false,
      readTailscaleStatus: async () => ({ installed: true, backendState, exitNodeName: null }),
      retryTailscaleServe,
    });

    expect(retryTailscaleServe).not.toHaveBeenCalled();
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it("still answers when the retry fails", async () => {
    const report = await checkHostReachability({
      getStatus: async () => snapshot(false),
      runSelfProbe: null,
      accountSignedIn: false,
      readTailscaleStatus: async () => ({ installed: true, backendState: "Running", exitNodeName: null }),
      retryTailscaleServe: async () => {
        throw new Error("tailscale serve failed");
      },
    });

    expect(tailnetCheck(report)).toMatchObject({ state: "warning", detail: "Tailscale is stopped." });
  });
});
