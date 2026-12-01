/* @vitest-environment jsdom */

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rootAppStoreApi } from "../../state/appStore";
import { useAdeCloudDraft } from "./useAdeCloudDraft";
import { useAdeCloudLaneTarget } from "../lanes/useAdeCloudLaneTarget";

/**
 * The size a draft launches with. The saved size is an account setting; a
 * person's pick also saves it outside batch work; a saved draft brings its own
 * size back without touching the saved one. Only the IPC bridge is stubbed.
 */
const account = {
  rules: "paid",
  hours: { state: "ok", leftMilli: 20_000 },
  catalog: {
    plans: { free: {}, paid: {} },
    sizes: [
      { tier: "small", type: "default", cpu: 2, memoryGb: 4, multiplierMilli: 0 },
      { tier: "medium", type: "default", cpu: 4, memoryGb: 8, multiplierMilli: 1000 },
      { tier: "large", type: "vm", cpu: 4, memoryGb: 8, multiplierMilli: 1500 },
    ],
  },
};

beforeEach(() => {
  (window as unknown as { ade: unknown }).ade = {
    cloudAccess: { read: async () => ({ enabled: true, state: "on" }), onChanged: () => () => undefined },
    cloud: { listMachines: async () => ({ state: "ok", account, machines: [] }), onStatusChanged: () => () => undefined },
  };
  rootAppStoreApi.getState().setCloudDefaultTier("small");
});

afterEach(() => cleanup());

async function renderDraft(savedOs: boolean) {
  const view = renderHook(() => useAdeCloudDraft({ enabled: true, originUrl: null, savedOs }));
  await waitFor(() => expect(view.result.current.tiers.map((tier) => tier.id)).toEqual(["small", "medium", "large"]));
  return view;
}

describe("useAdeCloudDraft size", () => {
  it("a restored draft launches its own size and never writes the saved size", async () => {
    const { result } = await renderDraft(true);
    act(() => result.current.restoreTier("large"));
    expect(result.current.tierId).toBe("large");
    expect(result.current.pickedTier).toBe("large");
    expect(rootAppStoreApi.getState().cloudDefaultTier).toBe("small");
  });

  it.each([
    { savedOs: true, saved: "large" },
    { savedOs: false, saved: "small" },
  ])("a pick with savedOs=$savedOs shows the pick and leaves the saved size at $saved", async ({ savedOs, saved }) => {
    const { result } = await renderDraft(savedOs);
    act(() => result.current.chooseTier("large"));
    expect(result.current.tierId).toBe("large");
    expect(rootAppStoreApi.getState().cloudDefaultTier).toBe(saved);
  });

  it("a draft with no pick follows the saved size; a draft with its own pick keeps it", async () => {
    const { result } = await renderDraft(true);
    act(() => rootAppStoreApi.getState().setCloudDefaultTier("medium"));
    expect(result.current.tierId).toBe("medium");
    act(() => result.current.restoreTier("large"));
    act(() => rootAppStoreApi.getState().setCloudDefaultTier("small"));
    expect(result.current.tierId).toBe("large");
    act(() => result.current.resetTier());
    expect(result.current.tierId).toBe("small");
  });

  it.each([true, false])("a lane dialog (savedOs=%s) reopens on the saved size, not its last pick", async (savedOs) => {
    const { result, rerender } = renderHook(
      ({ open }) => useAdeCloudLaneTarget(open, null, { savedOs }),
      { initialProps: { open: true } },
    );
    await waitFor(() => expect(result.current.tiers.map((tier) => tier.id)).toEqual(["small", "medium", "large"]));
    act(() => result.current.chooseTier("large"));
    expect(result.current.tierId).toBe("large");
    rerender({ open: false });
    // Another surface picks Small while the dialog is closed.
    act(() => rootAppStoreApi.getState().setCloudDefaultTier("small"));
    rerender({ open: true });
    await waitFor(() => expect(result.current.tiers).toHaveLength(3));
    expect(result.current.tierId).toBe("small");
    expect(result.current.sizeChoice).toBe("default");
  });
});
