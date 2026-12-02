import { describe, expect, it, vi } from "vitest";
import {
  chromeUserAgent,
  configureAppChromeUserAgentFallback,
} from "./builtInBrowserChromeIdentity";

const CHROME_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
const NATIVE_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ade-desktop/1.2.3 Chrome/152.0.7977.169 Electron/44.10.1 Safari/537.36";

describe("chromeUserAgent", () => {
  it.each([
    [NATIVE_MAC, CHROME_MAC],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) DAEX/1.4.0-beta.2 Chrome/152.0.7977.169 Electron/44.10.1 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ade-desktop/0.0 Chrome/152.0.7977.169 Electron/44.10.1 Safari/537.36",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
    ],
    // Already Chrome's: unchanged, so applying it twice is safe.
    [CHROME_MAC, CHROME_MAC],
  ])("is Chrome's reduced UA, without the app and Electron tokens: %s", (native, expected) => {
    expect(chromeUserAgent(native)).toBe(expected);
  });
});

describe("configureAppChromeUserAgentFallback", () => {
  it("pins the app window's session to the native UA, then makes Chrome's the fallback workers read", () => {
    const order: string[] = [];
    const app = {
      get userAgentFallback() {
        return fallback;
      },
      set userAgentFallback(value: string) {
        order.push("fallback");
        fallback = value;
      },
    };
    let fallback = NATIVE_MAC;
    const defaultSession = { setUserAgent: vi.fn(() => order.push("pin")) };

    expect(configureAppChromeUserAgentFallback(app, defaultSession)).toBe(true);
    expect(fallback).toBe(CHROME_MAC);
    expect(defaultSession.setUserAgent).toHaveBeenCalledWith(NATIVE_MAC);
    // The pin must come first: the default session follows the fallback until it has its own.
    expect(order).toEqual(["pin", "fallback"]);

    // A second call finds Chrome's UA already and changes nothing.
    expect(configureAppChromeUserAgentFallback(app, defaultSession)).toBe(false);
    expect(defaultSession.setUserAgent).toHaveBeenCalledTimes(1);
  });
});
