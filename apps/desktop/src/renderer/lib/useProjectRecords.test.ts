/* @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROJECT_RECORD_ICON_KEY } from "../../shared/projectRecord";
import { useProjectRecords } from "./useProjectRecords";

/**
 * The account's shared icon per repository reaches the tabs: a custom icon
 * as its data URL, a removed one as cleared, and a failed read keeps what the
 * tab showed.
 */

const SPLIT = "repo:github.com/o/split";
const GRAIN = "repo:github.com/o/grain";
const OTHER = "repo:github.com/o/other";
const ICON = "data:image/png;base64,AAAA";

type Answer = { ok: true; value: unknown } | { ok: false };

function installSettings(icons: Record<string, Answer>) {
  let onChanged: (() => void) | null = null;
  const get = vi.fn(async ({ scope, key }: { scope: string; key: string }) => (
    key === PROJECT_RECORD_ICON_KEY ? icons[scope] ?? { ok: true, value: null } : { ok: true, value: null }
  ));
  (window as unknown as { ade: unknown }).ade = {
    accountSettings: {
      get,
      onChanged: (listener: () => void) => {
        onChanged = listener;
        return () => { onChanged = null; };
      },
    },
  };
  return { get, change: () => onChanged?.() };
}

afterEach(() => {
  delete (window as unknown as { ade?: unknown }).ade;
});

describe("useProjectRecords icons", () => {
  it("decodes custom and removed icons, and keeps the shown icon when a read fails", async () => {
    const icons: Record<string, Answer> = {
      [SPLIT]: { ok: true, value: { v: 1, dataUrl: ICON } },
      [GRAIN]: { ok: true, value: { v: 1, none: true } },
      [OTHER]: { ok: true, value: { v: 1, dataUrl: "javascript:alert(1)" } },
    };
    const settings = installSettings(icons);
    const { result } = renderHook(() => useProjectRecords([SPLIT, GRAIN, OTHER], () => {}));
    await waitFor(() => expect(result.current.iconsByScope.get(SPLIT)).toBe(ICON));
    expect(result.current.clearedIcons.has(GRAIN)).toBe(true);
    expect(result.current.iconsByScope.has(OTHER)).toBe(false);
    expect(result.current.clearedIcons.has(OTHER)).toBe(false);

    icons[SPLIT] = { ok: false };
    icons[GRAIN] = { ok: false };
    const reads = settings.get.mock.calls.length;
    settings.change();
    await waitFor(() => expect(settings.get.mock.calls.length).toBeGreaterThan(reads));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(result.current.iconsByScope.get(SPLIT)).toBe(ICON);
    expect(result.current.clearedIcons.has(GRAIN)).toBe(true);
  });

  it("reads no icons when not watching them", async () => {
    const settings = installSettings({ [SPLIT]: { ok: true, value: { v: 1, dataUrl: ICON } } });
    const { result } = renderHook(() => useProjectRecords([SPLIT], null));
    await waitFor(() => expect(settings.get).toHaveBeenCalled());
    expect(settings.get.mock.calls.some(([args]) => args.key === PROJECT_RECORD_ICON_KEY)).toBe(false);
    expect(result.current.iconsByScope.size).toBe(0);
  });
});
