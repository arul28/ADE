/* @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClipboardDeeplinkBanner } from "./ClipboardDeeplinkBanner";
import { useAppBanner } from "../ui/notice";
import {
  resetSuppressedClipboardDeeplinksForTests,
  suppressClipboardDeeplink,
} from "../../lib/clipboardDeeplinkSuppression";

vi.mock("../ui/notice", () => ({
  useAppBanner: vi.fn(),
  APP_BANNER_PRIORITY: { app: 20, updatePrompt: 50 },
}));

vi.mock("../../lib/webClientMode", () => ({
  isWebClientMode: () => false,
}));

function lastBannerCall() {
  return vi.mocked(useAppBanner).mock.calls.at(-1);
}

beforeEach(() => {
  resetSuppressedClipboardDeeplinksForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(useAppBanner).mockClear();
  delete (window as { ade?: unknown }).ade;
});

describe("ClipboardDeeplinkBanner", () => {
  it("renders as a floating pill and auto-dismisses after 10s without re-showing on focus", async () => {
    vi.useFakeTimers();
    const url = "daex://pr/arul28/DAEX/123";
    const readClipboardText = vi.fn().mockResolvedValue(url);
    (window as { ade?: unknown }).ade = { app: { readClipboardText, openExternal: vi.fn() } };

    render(<ClipboardDeeplinkBanner />);
    await act(async () => { await Promise.resolve(); });

    const shown = lastBannerCall();
    expect(shown?.[0]).toMatchObject({
      id: "clipboard-deeplink",
      tone: "accent",
    });
    expect(shown?.[1]).toEqual({ placement: "floating", priority: 50 });

    // Auto-dismisses after 10 seconds.
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(lastBannerCall()?.[0]).toBeNull();

    // Refocusing with the same clipboard URL must not re-pop the pill.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(lastBannerCall()?.[0]).toBeNull();
  });

  it("ignores DAEX links copied inside DAEX (via suppression helper or window blur)", async () => {
    const ownUrl = "daex://pr/arul28/DAEX/456";
    let clipboard = ownUrl;
    const readClipboardText = vi.fn().mockImplementation(async () => clipboard);
    (window as { ade?: unknown }).ade = { app: { readClipboardText, openExternal: vi.fn() } };

    suppressClipboardDeeplink(ownUrl);
    render(<ClipboardDeeplinkBanner />);
    await act(async () => { await Promise.resolve(); });
    expect(lastBannerCall()?.[0]).toBeNull();

    // Simulate copying a different DAEX link inside the app, then leaving (blur)
    // and returning (focus): it must stay suppressed.
    clipboard = "daex://pr/arul28/DAEX/789";
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      await Promise.resolve();
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(lastBannerCall()?.[0]).toBeNull();

    // Copying a new external DAEX link while outside DAEX and returning pops the pill.
    clipboard = "daex://pr/arul28/DAEX/999";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(lastBannerCall()?.[0]).toMatchObject({ id: "clipboard-deeplink" });
  });
});
