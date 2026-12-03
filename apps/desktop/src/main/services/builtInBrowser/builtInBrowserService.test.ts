import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BuiltInBrowserEventPayload } from "../../../shared/types";
import {
  BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN,
  BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_HEIGHT,
  BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_WIDTH,
  BUILT_IN_BROWSER_PREVIEW_WARM_MS,
} from "../../../shared/types";
import {
  BuiltInBrowserNoTabError,
  createBuiltInBrowserService,
  isBuiltInBrowserCaptureUnavailableError,
  isBuiltInBrowserNoTabError,
} from "./builtInBrowserService";
import { createDevServerRegistry } from "../devServers/devServerRegistry";
import { builtInBrowserAgentPresence } from "./builtInBrowserPresence";

// jsdom ships no type declarations; this is the slice the inspect-script test uses.
type PageDom = { window: { document: Document; eval: (code: string) => unknown } };
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string, options: { runScripts: "outside-only"; url: string }) => PageDom;
};
import { narrowPageHint } from "./builtInBrowserRecordingViewport";
import type { BuiltInBrowserTabRecorder } from "./builtInBrowserRecording";

const fakes = vi.hoisted(() => {
  type DebuggerHandler = (...args: unknown[]) => void;
  type WindowOpenHandlerResponse = {
    action: "allow" | "deny";
    createWindow?: (options: Record<string, unknown>) => FakeWebContents;
  };
  type WindowOpenDetails = {
    url: string;
    disposition?: "background-tab" | "foreground-tab" | "new-window";
    referrer?: { url: string; policy: string };
    postBody?: {
      boundary?: string;
      contentType: string;
      data: Array<Record<string, unknown>>;
    };
  };
  type WindowOpenHandler = (details: WindowOpenDetails) => WindowOpenHandlerResponse;
  type BeforeSendHeadersHandler = (
    details: { requestHeaders: Record<string, string | string[] | undefined> },
    callback: (response: { requestHeaders: Record<string, string | string[] | undefined> }) => void,
  ) => void;
  type BeforeRequestHandler = (
    details: Record<string, unknown>,
    callback?: (response: { cancel?: boolean }) => void,
  ) => void;
  type RequestFinishedHandler = (details: Record<string, unknown>) => void;
  type PermissionCheckHandler = (
    webContents: FakeWebContents | null,
    permission: string,
    requestingOrigin: string,
    details: { requestingUrl?: string; embeddingOrigin?: string; securityOrigin?: string; isMainFrame: boolean },
  ) => boolean;
  type PermissionRequestHandler = (
    webContents: FakeWebContents,
    permission: string,
    callback: (granted: boolean) => void,
    details: { requestingUrl: string; isMainFrame: boolean; requestingOrigin?: string },
  ) => void;
  type DownloadDoneHandler = (_event: unknown, state: "completed" | "cancelled" | "interrupted") => void;
  type FakeDownloadItem = {
    getFilename: () => string;
    getURL: () => string;
    setSavePath: (path: string) => void;
    once: (event: "done", handler: DownloadDoneHandler) => void;
  };

  class FakeDebugger {
    attached = false;
    sendCommandImpl: (method: string, params?: Record<string, unknown>) => Promise<unknown> = async () => ({});
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown> {
      return this.sendCommandImpl(method, params);
    }
    private listeners: Record<string, DebuggerHandler[]> = {};
    attach = (): void => {
      this.attached = true;
    };
    detach = (): void => {
      this.attached = false;
    };
    isAttached = (): boolean => this.attached;
    on = (event: string, fn: DebuggerHandler): void => {
      (this.listeners[event] ??= []).push(fn);
    };
    off = (event: string, fn: DebuggerHandler): void => {
      const list = this.listeners[event];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    };
    emit = (event: string, ...args: unknown[]): void => {
      for (const listener of this.listeners[event] ?? []) {
        listener(...args);
      }
    };
  }

  class FakeWebContents {
    id = Math.floor(Math.random() * 1_000_000);
    debugger = new FakeDebugger();
    session: unknown = null;
    audioMutedCalls: boolean[] = [];
    userAgentCalls: string[] = [];
    loadURLCalls: Array<{ url: string; options?: Record<string, unknown> }> = [];
    currentUrl = "";
    private listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
    private windowOpenHandler: WindowOpenHandler | null = null;
    loadURL = async (url: string, options?: Record<string, unknown>): Promise<void> => {
      this.loadURLCalls.push({ url, options });
      const event = { preventDefault: vi.fn() };
      this.emit("will-navigate", event, url);
      if (event.preventDefault.mock.calls.length === 0) {
        this.currentUrl = url;
        this.emit("did-navigate", {}, url);
      }
    };
    reload = (): void => undefined;
    goBack = (): void => undefined;
    goForward = (): void => undefined;
    stop = (): void => undefined;
    isLoading = (): boolean => false;
    canGoBack = (): boolean => false;
    canGoForward = (): boolean => false;
    capturePageCalls: { stayHidden: boolean | undefined }[] = [];
    /** Set by the tests that model a view with no compositor surface at all. */
    captureAlwaysEmpty = false;
    capturePage = async (
      _rect?: unknown,
      opts?: { stayHidden?: boolean },
    ): Promise<{
      isEmpty: () => boolean;
      toDataURL: () => string;
      getSize: () => { width: number; height: number };
      resize: (options: { width: number }) => unknown;
      toJPEG: (quality: number) => Buffer;
    }> => {
      this.capturePageCalls.push({ stayHidden: opts?.stayHidden });
      // Models the rule the corner card was broken by: Chromium can only hand
      // back a frame for a view that HAS a compositor surface, and `stayHidden`
      // is a promise not to create one. A tab the panel has never shown — the
      // exact tab the card exists to picture — therefore answers an empty image
      // to every `stayHidden` capture, forever, without ever erroring.
      const empty = this.captureAlwaysEmpty || opts?.stayHidden === true;
      const image = {
        isEmpty: () => empty,
        toDataURL: () => "data:image/png;base64,dGVzdA==",
        getSize: () => ({ width: 320, height: 180 }),
        resize: (): unknown => image,
        toJPEG: (): Buffer => Buffer.from("jpeg-bytes"),
      };
      return image;
    };
    isDestroyed = (): boolean => false;
    getURL = (): string => this.currentUrl;
    getTitle = (): string => "";
    setAudioMuted = (muted: boolean): void => {
      this.audioMutedCalls.push(muted);
    };
    isAudioMuted = (): boolean => this.audioMutedCalls.at(-1) ?? false;
    setUserAgent = (userAgent: string): void => {
      this.userAgentCalls.push(userAgent);
    };
    setWindowOpenHandler = (handler: WindowOpenHandler): void => {
      this.windowOpenHandler = handler;
    };
    openWindow = (url: string, details: Partial<WindowOpenDetails> = {}): WindowOpenHandlerResponse | null => this.windowOpenHandler?.({ ...details, url }) ?? null;
    on = (event: string, fn: (...args: unknown[]) => void): void => {
      (this.listeners[event] ??= []).push(fn);
    };
    once = (event: string, fn: (...args: unknown[]) => void): void => {
      this.on(event, fn);
    };
    emit = (event: string, ...args: unknown[]): void => {
      for (const listener of this.listeners[event] ?? []) {
        listener(...args);
      }
    };
  }

  class FakeWebContentsView {
    webContents: FakeWebContents;
    webPreferences: unknown;
    backgroundColor: string | null = null;
    constructor(options?: { webPreferences?: unknown; webContents?: FakeWebContents }) {
      this.webContents = options?.webContents ?? new FakeWebContents();
      this.webPreferences = options?.webPreferences;
    }
    setBackgroundColor = (color: string): void => {
      this.backgroundColor = color;
    };
    boundsCalls: { x: number; y: number; width: number; height: number }[] = [];
    visibleCalls: boolean[] = [];
    setBounds = (rect: { x: number; y: number; width: number; height: number }): void => {
      this.boundsCalls.push({ ...rect });
    };
    setVisible = (visible: boolean): void => {
      this.visibleCalls.push(visible);
    };
    borderRadiusCalls: number[] = [];
    setBorderRadius = (radius: number): void => {
      this.borderRadiusCalls.push(radius);
    };
  }

  // Track the most recently constructed FakeDebugger so tests can wire sendCommand impls.
  /**
   * A `screen` that a test can reshape and fire events from — the two things
   * the parked-preview geometry depends on and neither of which a static stub
   * can express.
   */
  const screenListeners: { event: string; handler: (...args: unknown[]) => void }[] = [];
  let displays: { bounds: { x: number; y: number; width: number; height: number } }[] = [
    { bounds: { x: 0, y: 0, width: 1280, height: 720 } },
  ];
  const fakeScreen = {
    getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
    getAllDisplays: () => displays,
    setDisplays: (next: { bounds: { x: number; y: number; width: number; height: number } }[]): void => {
      displays = next;
    },
    on: (event: string, handler: (...args: unknown[]) => void): void => {
      screenListeners.push({ event, handler });
    },
    removeListener: (event: string, handler: (...args: unknown[]) => void): void => {
      const index = screenListeners.findIndex((entry) => entry.event === event && entry.handler === handler);
      if (index >= 0) screenListeners.splice(index, 1);
    },
    emit: (event: string): void => {
      for (const entry of [...screenListeners]) {
        if (entry.event === event) entry.handler();
      }
    },
    listenerCount: (event: string): number => screenListeners.filter((entry) => entry.event === event).length,
    clearListeners: (): void => {
      screenListeners.length = 0;
    },
  };

  const debuggerInstances: FakeDebugger[] = [];
  const webContentsInstances: FakeWebContents[] = [];
  const webContentsViewInstances: FakeWebContentsView[] = [];
  const partitionCalls: string[] = [];
  const beforeSendHeadersHandlers: BeforeSendHeadersHandler[] = [];
  type FilteredBeforeSendHeaders = (
    details: { requestHeaders: Record<string, string> },
    callback: (response: { requestHeaders?: Record<string, string> }) => void,
  ) => void;
  const filteredBeforeSendHeaders: Array<{ urls: string[]; listener: FilteredBeforeSendHeaders }> = [];
  const beforeRequestHandlers: BeforeRequestHandler[] = [];
  const requestCompletedHandlers: RequestFinishedHandler[] = [];
  const requestErrorHandlers: RequestFinishedHandler[] = [];
  const sessionEventHandlers: Array<{ session: FakeSession; event: string; handler: (...args: unknown[]) => void }> = [];
  const appGetPath = vi.fn((name: string): string => name === "downloads" ? "/Users/test/Downloads" : "/tmp");
  const appIsReady = vi.fn(() => false);
  const permissionPrompt = vi.fn(async () => ({ response: 1, checkboxChecked: false }));
  let permissionCheckHandler: PermissionCheckHandler | null = null;
  let permissionRequestHandler: PermissionRequestHandler | null = null;
  type FakeSession = {
    cookies: {
      flushStore: () => Promise<void>;
      get: () => Promise<Array<{ domain?: string; expirationDate?: number }>>;
    };
    flushStorageData: () => void;
    clearStorageData: () => Promise<void>;
    clearCache: () => Promise<void>;
    getCacheSize: () => Promise<number>;
    webRequest: {
      onBeforeSendHeaders: (filterOrHandler: unknown, listener?: unknown) => void;
      onBeforeRequest: (handler: unknown) => void;
      onCompleted: (handler: unknown) => void;
      onErrorOccurred: (handler: unknown) => void;
    };
    on: (event: string, handler: (...args: unknown[]) => void) => void;
    off: (event: string, handler: (...args: unknown[]) => void) => void;
    removeListener: (event: string, handler: (...args: unknown[]) => void) => void;
    setPermissionCheckHandler: (handler: unknown) => void;
    setPermissionRequestHandler: (handler: unknown) => void;
  };
  const flushCookieStore = vi.fn(async (): Promise<void> => undefined);
  const getCookies = vi.fn(async (): Promise<Array<{ domain?: string; expirationDate?: number }>> => []);
  const getCacheSize = vi.fn(async (): Promise<number> => 0);
  const flushStorageData = vi.fn((): void => undefined);
  /** Electron's storage wipe, recorded per partition so a test can hold it open. */
  const clearStorageData = vi.fn(async (_partition: string): Promise<void> => undefined);
  const sessionsByPartition = new Map<string, FakeSession>();
  const sessionForPartition = (partition: string): FakeSession => {
    const existing = sessionsByPartition.get(partition);
    if (existing) return existing;
    const nextSession: FakeSession = {
      cookies: {
        flushStore: flushCookieStore,
        get: getCookies,
      },
      flushStorageData,
      clearStorageData: () => clearStorageData(partition),
      clearCache: async () => undefined,
      getCacheSize,
      webRequest: {
        onBeforeSendHeaders: (filterOrHandler: unknown, listener?: unknown) => {
          if (listener) {
            filteredBeforeSendHeaders.push({ urls: (filterOrHandler as { urls: string[] }).urls, listener: listener as FilteredBeforeSendHeaders });
            return;
          }
          beforeSendHeadersHandlers.push(filterOrHandler as Parameters<typeof beforeSendHeadersHandlers.push>[0]);
        },
        onBeforeRequest: (handler: unknown) => {
          beforeRequestHandlers.push(handler as Parameters<typeof beforeRequestHandlers.push>[0]);
        },
        onCompleted: (handler: unknown) => {
          requestCompletedHandlers.push(handler as Parameters<typeof requestCompletedHandlers.push>[0]);
        },
        onErrorOccurred: (handler: unknown) => {
          requestErrorHandlers.push(handler as Parameters<typeof requestErrorHandlers.push>[0]);
        },
      },
      on: (event: string, handler: (...args: unknown[]) => void) => {
        sessionEventHandlers.push({ session: nextSession, event, handler });
      },
      off: (event: string, handler: (...args: unknown[]) => void) => {
        const index = sessionEventHandlers.findIndex((entry) => (
          entry.session === nextSession
          && entry.event === event
          && entry.handler === handler
        ));
        if (index >= 0) sessionEventHandlers.splice(index, 1);
      },
      removeListener: (event: string, handler: (...args: unknown[]) => void) => {
        const index = sessionEventHandlers.findIndex((entry) => (
          entry.session === nextSession
          && entry.event === event
          && entry.handler === handler
        ));
        if (index >= 0) sessionEventHandlers.splice(index, 1);
      },
      setPermissionCheckHandler: (handler: unknown) => {
        permissionCheckHandler = handler as PermissionCheckHandler;
      },
      setPermissionRequestHandler: (handler: unknown) => {
        permissionRequestHandler = handler as PermissionRequestHandler;
      },
    };
    sessionsByPartition.set(partition, nextSession);
    return nextSession;
  };
  const OriginalFakeDebugger = FakeDebugger;
  class TrackedFakeDebugger extends OriginalFakeDebugger {
    constructor() {
      super();
      debuggerInstances.push(this);
    }
  }
  const onWebContentsCreated = vi.fn((_wc: FakeWebContents): void => undefined);
  // Replace FakeWebContents.debugger with the tracked variant.
  class TrackedFakeWebContents extends FakeWebContents {
    constructor() {
      super();
      this.debugger = new TrackedFakeDebugger();
      webContentsInstances.push(this);
      onWebContentsCreated(this);
    }
  }
  class TrackedFakeWebContentsView extends FakeWebContentsView {
    constructor(options?: { webPreferences?: unknown; webContents?: FakeWebContents }) {
      super(options);
      if (!options?.webContents) {
        this.webContents = new TrackedFakeWebContents();
        const partition = (options?.webPreferences as { partition?: string } | undefined)?.partition ?? "persist:ade-browser";
        this.webContents.session = sessionForPartition(partition);
      }
      webContentsViewInstances.push(this);
    }
  }

  let activeImpl: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown> = async () => ({});
  // Override sendCommand on the prototype to delegate to the shared activeImpl, so future
  // instances pick it up automatically without per-instance patching races.
  OriginalFakeDebugger.prototype.sendCommand = function (method: string, params?: Record<string, unknown>, sessionId?: string) {
    return activeImpl(method, params, sessionId);
  };

  return {
    fakeScreen,
    WebContentsView: TrackedFakeWebContentsView,
    WebContents: TrackedFakeWebContents,
    debuggerInstances,
    webContentsInstances,
    webContentsViewInstances,
    partitionCalls,
    clearStorageData,
    openExternal: vi.fn(async (_url: string) => undefined),
    screen: fakeScreen,
    beforeSendHeadersHandlers,
    filteredBeforeSendHeaders,
    beforeRequestHandlers,
    requestCompletedHandlers,
    requestErrorHandlers,
    dispatchBeforeSendHeaders: (
      requestHeaders: Record<string, string | string[] | undefined>,
    ): { requestHeaders: Record<string, string | string[] | undefined> } | null => {
      let response: { requestHeaders: Record<string, string | string[] | undefined> } | null = null;
      const handler = beforeSendHeadersHandlers.at(-1);
      handler?.({ requestHeaders }, (next) => {
        response = next;
      });
      return response as { requestHeaders: Record<string, string | string[] | undefined> } | null;
    },
    dispatchBeforeRequest: (details: Record<string, unknown>): { cancel?: boolean } | null => {
      let response: { cancel?: boolean } | null = null;
      const handler = beforeRequestHandlers.at(-1);
      handler?.(details, (next) => {
        response = next;
      });
      return response;
    },
    dispatchRequestCompleted: (details: Record<string, unknown>) => {
      requestCompletedHandlers.at(-1)?.(details);
    },
    dispatchRequestError: (details: Record<string, unknown>) => {
      requestErrorHandlers.at(-1)?.(details);
    },
    setSendCommand: (impl: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>) => {
      activeImpl = impl;
    },
    resetSendCommand: () => {
      activeImpl = async () => ({});
    },
    clearDebuggerInstances: () => {
      debuggerInstances.length = 0;
    },
    clearWebContentsInstances: () => {
      webContentsInstances.length = 0;
      webContentsViewInstances.length = 0;
      partitionCalls.length = 0;
      sessionsByPartition.clear();
    },
    clearBeforeSendHeadersHandlers: () => {
      beforeSendHeadersHandlers.length = 0;
      filteredBeforeSendHeaders.length = 0;
      beforeRequestHandlers.length = 0;
      requestCompletedHandlers.length = 0;
      requestErrorHandlers.length = 0;
    },
    clearSessionEventHandlers: () => {
      sessionEventHandlers.length = 0;
    },
    flushCookieStore,
    getCookies,
    getCacheSize,
    flushStorageData,
    sessionEventHandlers,
    appGetPath,
    appIsReady,
    onWebContentsCreated,
    dispatchWillDownload: (
      item: FakeDownloadItem,
      downloadWebContents: FakeWebContents | null = webContentsInstances[0] ?? null,
    ): { preventDefault: ReturnType<typeof vi.fn> } => {
      const event = { preventDefault: vi.fn() };
      const downloadSession = downloadWebContents?.session as FakeSession | null | undefined;
      const handlers = sessionEventHandlers.filter((entry) => (
        entry.session === downloadSession
        && entry.event === "will-download"
      ));
      for (const { handler } of handlers) {
        handler(event, item, downloadWebContents);
      }
      return event;
    },
    setPermissionCheckHandler: (handler: PermissionCheckHandler | null) => {
      permissionCheckHandler = handler;
    },
    setPermissionRequestHandler: (handler: PermissionRequestHandler | null) => {
      permissionRequestHandler = handler;
    },
    dispatchPermissionCheck: (
      permission: string,
      requestingOrigin: string,
      details: { requestingUrl?: string; embeddingOrigin?: string; securityOrigin?: string; isMainFrame?: boolean } = {},
    ): boolean | null => {
      return permissionCheckHandler?.(webContentsInstances[0] ?? null, permission, requestingOrigin, {
        isMainFrame: details.isMainFrame ?? true,
        requestingUrl: details.requestingUrl,
        embeddingOrigin: details.embeddingOrigin,
        securityOrigin: details.securityOrigin,
      }) ?? null;
    },
    dispatchPermissionRequest: (
      permission: string,
      details: { requestingUrl: string; isMainFrame?: boolean; requestingOrigin?: string },
    ): Promise<boolean | null> => {
      const wc = webContentsInstances[0];
      if (!wc || !permissionRequestHandler) return Promise.resolve(null);
      return new Promise((resolve) => {
        permissionRequestHandler?.(wc, permission, resolve, {
          requestingUrl: details.requestingUrl,
          isMainFrame: details.isMainFrame ?? true,
          requestingOrigin: details.requestingOrigin,
        });
      });
    },
    clearPermissionHandlers: () => {
      permissionCheckHandler = null;
      permissionRequestHandler = null;
    },
    sessionForPartition,
    permissionPrompt,
  };
});

vi.mock("electron", () => ({
  WebContentsView: fakes.WebContentsView,
  app: { getPath: fakes.appGetPath, isReady: fakes.appIsReady },
  dialog: { showMessageBox: fakes.permissionPrompt },
  nativeImage: { createFromDataURL: () => ({ getSize: () => ({ width: 0, height: 0 }) }) },
  screen: fakes.screen,
  session: {
    fromPartition: (partition: string) => {
      fakes.partitionCalls.push(partition);
      return fakes.sessionForPartition(partition);
    },
  },
  shell: { openExternal: fakes.openExternal },
  webContents: {
    fromId: (id: number) => fakes.webContentsInstances.find((wc) => wc.id === id) ?? null,
  },
}));

function captureStatusEvents(): {
  events: BuiltInBrowserEventPayload[];
  onEvent: (payload: BuiltInBrowserEventPayload) => void;
} {
  const events: BuiltInBrowserEventPayload[] = [];
  return {
    events,
    onEvent: (payload) => {
      events.push(payload);
    },
  };
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

let fakeWindowId = 1;

function fakeBrowserWindow() {
  const children: unknown[] = [];
  const addChildViewCalls: unknown[] = [];
  const removeChildViewCalls: unknown[] = [];
  // Real listener bookkeeping, not `vi.fn()`: the service now registers window
  // geometry watchers whose whole job is to fire, and a spy cannot be fired.
  const listeners: { event: string; handler: (...args: unknown[]) => void }[] = [];
  const hostListeners: { event: string; handler: (...args: unknown[]) => void }[] = [];
  const webContents = {
    isDestroyed: () => false,
    focusCalls: 0,
    focus() {
      webContents.focusCalls += 1;
    },
    on: (event: string, handler: (...args: unknown[]) => void) => {
      hostListeners.push({ event, handler });
    },
    once: (event: string, handler: (...args: unknown[]) => void) => {
      hostListeners.push({ event, handler });
    },
    removeListener: (event: string, handler: (...args: unknown[]) => void) => {
      const index = hostListeners.findIndex((entry) => entry.event === event && entry.handler === handler);
      if (index >= 0) hostListeners.splice(index, 1);
    },
    emit: (event: string) => {
      for (const entry of [...hostListeners]) {
        if (entry.event === event) entry.handler();
      }
    },
    listenerCount: (event: string) => hostListeners.filter((entry) => entry.event === event).length,
  };
  let contentBounds = { x: 0, y: 0, width: 1280, height: 720 };
  let focused = true;
  let visibleOnScreen = false;
  return {
    id: fakeWindowId++,
    isDestroyed: () => false,
    // The preview loop pauses on a window nobody can see, which is what keeps
    // a stream a test forgot to stop from capturing against these stubs. The
    // preview tests opt in explicitly with `setVisibleOnScreen(true)`.
    isVisible: () => visibleOnScreen,
    setVisibleOnScreen: (next: boolean): void => {
      visibleOnScreen = next;
    },
    isMinimized: () => false,
    // Focused by default: handing the keyboard back is guarded on it, and the
    // sequences these tests drive are all ones the user just clicked through.
    isFocused: () => focused,
    setFocused: (next: boolean): void => {
      focused = next;
    },
    getContentBounds: () => contentBounds,
    setContentBounds: (next: { x: number; y: number; width: number; height: number }) => {
      contentBounds = next;
    },
    webContents,
    addChildViewCalls,
    removeChildViewCalls,
    contentView: {
      children,
      addChildView: (view: unknown) => {
        addChildViewCalls.push(view);
        if (!children.includes(view)) children.push(view);
      },
      removeChildView: (view: unknown) => {
        removeChildViewCalls.push(view);
        const index = children.indexOf(view);
        if (index >= 0) children.splice(index, 1);
      },
    },
    on: (event: string, handler: (...args: unknown[]) => void) => {
      listeners.push({ event, handler });
    },
    once: (event: string, handler: (...args: unknown[]) => void) => {
      listeners.push({ event, handler });
    },
    removeListener: (event: string, handler: (...args: unknown[]) => void) => {
      const index = listeners.findIndex((entry) => entry.event === event && entry.handler === handler);
      if (index >= 0) listeners.splice(index, 1);
    },
    emit: (event: string) => {
      for (const entry of [...listeners]) {
        if (entry.event === event) entry.handler();
      }
    },
    listenerCount: (event: string) => listeners.filter((entry) => entry.event === event).length,
  };
}

/** The `BrowserWindow` shape the service's public methods take. */
type ServiceBrowserWindow = Parameters<
  ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]
>[0];

/**
 * A recorder that does nothing but satisfy the session's contract, so a
 * recording can be started without Electron or a capture page. The factory
 * seam the tests inject is `createTabRecorder`; the recording module calls it
 * once, at the moment it is about to negotiate the stream.
 */
function fakeTabRecorder(): BuiltInBrowserTabRecorder {
  return {
    format: "webm",
    mimeType: "video/webm",
    start: async (): Promise<void> => undefined,
    stop: async () => ({ filePath: "/tmp/ade-recording.webm", frameCount: 1, manifestPath: null }),
    abort: (): void => undefined,
  };
}

/**
 * Let every promise already queued run. A recording's viewport move and an
 * emulation re-apply both settle through chained promises with no timer, so a
 * macrotask boundary (not a wall-clock sleep) is what makes their result
 * observable.
 */
async function settlePromises(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/**
 * A service wired for project-scoped routing, plus the two registries it reads.
 *
 * Six tests built this by hand, each repeating the same `as unknown as
 * Parameters<…>[0]` double cast — the kind of cast that quietly stops matching
 * the signature it names. One place to fix when the signature moves.
 */
function projectScopedService(onEvent?: Parameters<typeof createBuiltInBrowserService>[0]["onEvent"]) {
  const projectRootByWindow = new Map<number, string>();
  const windowsByProjectRoot = new Map<string, ReturnType<typeof fakeBrowserWindow>>();
  const service = createBuiltInBrowserService({
    onEvent,
    getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
    getWindowForProjectRoot: (projectRoot) =>
      (windowsByProjectRoot.get(projectRoot) as unknown as ServiceBrowserWindow | undefined) ?? null,
  });
  /** Mints a window, registers it in both directions, and returns both shapes. */
  const openWindow = (projectRoot?: string | null) => {
    const win = fakeBrowserWindow();
    if (projectRoot) {
      projectRootByWindow.set(win.id, projectRoot);
      windowsByProjectRoot.set(projectRoot, win);
    }
    return { win, browserWin: win as unknown as ServiceBrowserWindow };
  };
  /** The window's own project changed (the human switched project tabs). */
  const setWindowProject = (
    win: ReturnType<typeof fakeBrowserWindow>,
    projectRoot: string,
  ): void => {
    projectRootByWindow.set(win.id, projectRoot);
  };
  /** A project the window merely has OPEN, without being its current one. */
  const serveProjectFromWindow = (
    projectRoot: string,
    win: ReturnType<typeof fakeBrowserWindow>,
  ): void => {
    windowsByProjectRoot.set(projectRoot, win);
  };
  return { service, projectRootByWindow, openWindow, setWindowProject, serveProjectFromWindow };
}

describe("createBuiltInBrowserService — bounds and status dedupe", () => {
  let collector: ReturnType<typeof captureStatusEvents>;

  beforeEach(() => {
    collector = captureStatusEvents();
    fakeWindowId = 1;
    fakes.resetSendCommand();
    fakes.clearDebuggerInstances();
    fakes.clearWebContentsInstances();
    fakes.clearBeforeSendHeadersHandlers();
    fakes.clearSessionEventHandlers();
    fakes.clearPermissionHandlers();
    fakes.flushCookieStore.mockClear();
    fakes.getCookies.mockReset();
    fakes.getCookies.mockResolvedValue([]);
    fakes.getCacheSize.mockReset();
    fakes.getCacheSize.mockResolvedValue(0);
    fakes.flushStorageData.mockClear();
    fakes.clearStorageData.mockReset();
    fakes.clearStorageData.mockResolvedValue(undefined);
    fakes.openExternal.mockClear();
    fakes.appGetPath.mockClear();
    fakes.appIsReady.mockReset();
    fakes.appIsReady.mockReturnValue(false);
    fakes.permissionPrompt.mockClear();
    fakes.permissionPrompt.mockResolvedValue({ response: 0, checkboxChecked: false });
    fakes.appGetPath.mockImplementation((name: string) => name === "downloads" ? "/Users/test/Downloads" : "/tmp");
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    // `screen` is a process singleton, so a service from an earlier test that
    // was never detached leaves its watchers behind.
    fakes.fakeScreen.clearListeners();
  });

  it("getStatus returns sane defaults before any window or tab is attached", () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const status = service.getStatus();
    expect(status.partition).toBe("persist:ade-browser");
    expect(status.storageProfileKey).toBe("global");
    expect(status.tabs).toEqual([]);
    expect(status.activeTabId).toBeNull();
    expect(status.attached).toBe(false);
    expect(status.visible).toBe(false);
    expect(status.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it("keeps personal and window fallback collections independent before a window attaches", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://window.example.test", activate: true });
    await service.createTab({
      tabCollection: "personal",
      url: "https://personal.example.test",
      activate: true,
    });

    expect(service.getStatus().url).toBe("https://window.example.test/");
    expect(service.getStatus({ tabCollection: "personal" }).url).toBe("https://personal.example.test/");
    expect(service.getStatus().partition).toBe(service.getStatus({ tabCollection: "personal" }).partition);
  });

  it("reports non-secret global profile diagnostics", async () => {
    fakes.getCookies.mockResolvedValue([
      { domain: ".github.com", expirationDate: 1_900_000_000 },
      { domain: "github.com" },
      { domain: ".console.aws.amazon.com", expirationDate: 1_900_000_000 },
    ]);
    fakes.getCacheSize.mockResolvedValue(12_345);
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await expect(service.getProfileDiagnostics()).resolves.toEqual({
      partition: "persist:ade-browser",
      storageProfileKey: "global",
      persistentProfile: true,
      cookieCount: 3,
      persistentCookieCount: 2,
      sessionCookieCount: 1,
      cookieDomains: ["console.aws.amazon.com", "github.com"],
      cacheSizeBytes: 12_345,
      persistedPermissionDecisionCount: 0,
      tabRestorationEnabled: false,
      lastStorageFlushAt: null,
    });

    await service.flushStorage();
    expect((await service.getProfileDiagnostics()).lastStorageFlushAt).toEqual(expect.any(String));
  });

  it("awaits cookie and DOM storage flushes for the global profile", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.flushStorage();

    expect(fakes.flushCookieStore).toHaveBeenCalledTimes(1);
    expect(fakes.flushStorageData).toHaveBeenCalledTimes(1);
    expect(fakes.partitionCalls).toEqual(["persist:ade-browser"]);
  });

  it("still attempts the DOM storage flush when the cookie flush fails", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    fakes.flushCookieStore.mockRejectedValueOnce(new Error("cookie flush failed"));

    await expect(service.flushStorage()).rejects.toThrow("Failed to flush DAEX browser storage");

    expect(fakes.flushCookieStore).toHaveBeenCalledTimes(1);
    expect(fakes.flushStorageData).toHaveBeenCalledTimes(1);
  });

  it("setBounds short-circuits and does not emit when args are unchanged", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    // First call with non-default invisible bounds — width=0 keeps visible=false so no tab is created.
    await service.setBounds({ x: 10, y: 10, width: 0, height: 0, visible: true });
    const firstEmitCount = collector.events.length;
    expect(firstEmitCount).toBe(1);

    // Identical args — must not produce another emit.
    await service.setBounds({ x: 10, y: 10, width: 0, height: 0, visible: true });
    await service.setBounds({ x: 10, y: 10, width: 0, height: 0, visible: true });
    expect(collector.events.length).toBe(firstEmitCount);
  });

  it("setBounds emits exactly one new status when args actually change", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false });
    // visible=false with zero bounds matches the initial state — short-circuited (no emit).
    const initialEmits = collector.events.length;

    await service.setBounds({ x: 0, y: 0, width: 0, height: 100, visible: false });
    await service.setBounds({ x: 0, y: 0, width: 0, height: 200, visible: false });
    await service.setBounds({ x: 0, y: 0, width: 0, height: 200, visible: false });

    // Two genuine changes (height 0→100, 100→200), one duplicate that must be suppressed.
    expect(collector.events.length - initialEmits).toBe(2);
  });

  it("emitStatus dedupes when serialized status is identical across calls", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    // First navigation through setBounds emits once.
    await service.setBounds({ x: 5, y: 5, width: 0, height: 0, visible: false });
    const firstCount = collector.events.length;
    expect(firstCount).toBe(1);

    const firstPayload = collector.events[0];
    if (firstPayload.type !== "status") throw new Error(`Expected status event, got ${firstPayload.type}`);
    expect(firstPayload.status.bounds).toEqual({ x: 5, y: 5, width: 0, height: 0 });

    // Repeat — diff key matches, suppressed entirely.
    await service.setBounds({ x: 5, y: 5, width: 0, height: 0, visible: false });
    expect(collector.events.length).toBe(firstCount);
  });

  it("dispose clears emitted state and stops further events", () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    service.dispose();
    // dispose itself must not throw; subsequent getStatus reflects an empty service.
    const status = service.getStatus();
    expect(status.tabs).toEqual([]);
    expect(status.attached).toBe(false);
  });

  it("captureScreenshot rejects when no tab is active instead of silently spawning one", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await expect(service.captureScreenshot()).rejects.toThrow(/no active browser tab/i);
    // No tab should have been created as a side effect.
    expect(service.getStatus().tabs).toEqual([]);
    expect(service.getStatus().activeTabId).toBeNull();
  });

  it("selectPoint rejects when no tab is active instead of silently spawning one", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await expect(service.selectPoint({ x: 10, y: 10 })).rejects.toThrow(/no active browser tab/i);
    expect(service.getStatus().tabs).toEqual([]);
  });

  it("keeps owned tabs alive while hidden and mutes them until visible", async () => {
    vi.useFakeTimers();
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    const panel = { x: 12, y: 24, width: 640, height: 360 };
    try {
      service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
      await service.createTab({ url: "https://example.test", activate: true });
      const view = fakes.webContentsViewInstances.at(-1)!;
      expect(service.getStatus().tabs).toHaveLength(1);
      expect(win.contentView.children).toHaveLength(0);
      expect(view.webContents.isAudioMuted()).toBe(true);

      await service.setBounds({ ...panel, visible: true });
      expect(win.contentView.children).toEqual([view]);
      expect(view.webContents.isAudioMuted()).toBe(false);
      // The pane stops at this size; that is the size the page keeps.
      await vi.advanceTimersByTimeAsync(300);
      service.handTabToChat({ tabId: service.getStatus().activeTabId!, chatSessionId: "chat-1" });

      await service.setBounds({ ...panel, width: 0, height: 0, visible: false });
      expect(win.contentView.children).toEqual([view]);
      expect(view.webContents.isAudioMuted()).toBe(true);
      // An owned tab keeps the person's layout; only a recording pins 1280×800.
      expect(service.getStatus().tabs[0]!.agentViewport).toBeNull();
      const parked = view.boundsCalls.at(-1)!;
      expect(parked).toMatchObject({ width: panel.width, height: panel.height });
      expect(parked.x).toBeGreaterThanOrEqual(win.getContentBounds().width);
      expect(parked.y).toBeGreaterThanOrEqual(win.getContentBounds().height);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(win.contentView.children).toEqual([view]);
      expect(view.webContents.isAudioMuted()).toBe(true);
      // The expiry sweep runs just after the sixty-second grace ends.
      await vi.advanceTimersByTimeAsync(101);
      expect(win.contentView.children).toHaveLength(0);
      expect(service.getStatus().tabs).toHaveLength(1);
      expect(view.webContents.isAudioMuted()).toBe(true);

      await service.setBounds({ ...panel, visible: true });
      expect(win.contentView.children).toEqual([view]);
      expect(view.webContents.isAudioMuted()).toBe(false);
    } finally {
      service.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps the same view attached when the panel returns within the parking grace", async () => {
    vi.useFakeTimers();
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    const panel = { x: 12, y: 24, width: 640, height: 360 };
    try {
      service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
      await service.createTab({ url: "https://example.test", activate: true });
      await service.setBounds({ ...panel, visible: true });
      const view = fakes.webContentsViewInstances.at(-1)!;
      const adds = win.addChildViewCalls.length;
      const removes = win.removeChildViewCalls.length;

      await service.setBounds({ ...panel, width: 0, height: 0, visible: false });
      await vi.advanceTimersByTimeAsync(30_000);
      await service.setBounds({ ...panel, visible: true });
      expect(win.contentView.children).toEqual([view]);
      expect(win.addChildViewCalls).toHaveLength(adds);
      expect(win.removeChildViewCalls).toHaveLength(removes);
      expect(view.boundsCalls.at(-1)).toEqual(panel);
      expect(view.webContents.isAudioMuted()).toBe(false);

      // An old expiry timer must not remove the view after it returns.
      await vi.advanceTimersByTimeAsync(30_100);
      expect(win.contentView.children).toEqual([view]);
      expect(win.addChildViewCalls).toHaveLength(adds);
      expect(win.removeChildViewCalls).toHaveLength(removes);
    } finally {
      service.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps a tab that started playing while heard audible when hidden, until it navigates", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
    const show = (visible: boolean) => service.setBounds({ x: 0, y: 0, width: 640, height: 360, visible });

    await service.createTab({ url: "https://music.example.test", activate: true });
    const player = fakes.webContentsInstances[0]!;
    await show(true);
    expect(player.isAudioMuted()).toBe(false);
    player.emit("media-started-playing");

    // Leaving the Browser tab does not cut the song off.
    await show(false);
    expect(player.isAudioMuted()).toBe(false);

    // Going to another page ends that: the hidden tab is quiet again.
    player.emit("did-navigate", {}, "https://example.test/next");
    expect(player.isAudioMuted()).toBe(true);
  });

  it("never lets a tab that started playing while muted keep sound when hidden", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
    const show = (visible: boolean) => service.setBounds({ x: 0, y: 0, width: 640, height: 360, visible });

    // A tab an agent drives while nobody watches is parked and muted.
    await service.createTab({ url: "https://autoplay.example.test", activate: true });
    const parked = fakes.webContentsInstances[0]!;
    expect(parked.isAudioMuted()).toBe(true);
    parked.emit("media-started-playing");

    await show(true);
    expect(parked.isAudioMuted()).toBe(false);
    await show(false);
    expect(parked.isAudioMuted()).toBe(true);
  });

  it("lets go of a hidden tab's parked view when an agent action on it fails", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
    await service.createTab({ url: "https://example.test", activate: true });
    const tabId = service.getStatus().activeTabId ?? "";
    expect(win.contentView.children).toHaveLength(0);

    let parkedDuringAction = -1;
    fakes.setSendCommand(async (method) => {
      if (method !== "Input.dispatchMouseEvent") return {};
      parkedDuringAction = win.contentView.children.length;
      throw new Error("Target closed");
    });
    await expect(service.click({ tabId, x: 10, y: 10, observe: false })).rejects.toThrow(/Target closed/);

    // The action held the view parked while it ran, and gave it back on the throw.
    expect(parkedDuringAction).toBe(1);
    expect(win.contentView.children).toHaveLength(0);
  });

  it("parks a previewed tab's view instead of detaching it when the panel hides", async () => {
    vi.useFakeTimers();
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    try {
      service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
      await service.createTab({ url: "https://example.test", activate: true });
      await service.setBounds({ x: 12, y: 24, width: 640, height: 360, visible: true });
      await vi.advanceTimersByTimeAsync(300);
      const view = fakes.webContentsViewInstances.at(-1)!;
      const tabId = service.getStatus().activeTabId!;
      service.startPreviewStream({ tabId });
      await service.setBounds({ x: 12, y: 24, width: 640, height: 360, visible: false });
      expect(win.contentView.children).toEqual([view]);
      expect(view.webContents.isAudioMuted()).toBe(true);

      // The last watcher leaves, but the attended surface keeps its grace.
      service.stopPreviewStream({ tabId });
      expect(win.contentView.children).toEqual([view]);
      expect(view.boundsCalls.at(-1)).toMatchObject({ width: 640, height: 360 });
      await vi.advanceTimersByTimeAsync(59_999);
      expect(win.contentView.children).toEqual([view]);
      expect(view.webContents.isAudioMuted()).toBe(true);
      await vi.advanceTimersByTimeAsync(101);
      expect(win.contentView.children).toHaveLength(0);
      expect(view.webContents.isAudioMuted()).toBe(true);
    } finally {
      service.dispose();
      vi.useRealTimers();
    }
  });

  it("warms a never-attended view against the window before parking it off screen", async () => {
    /*
      The mechanism behind the black card, pinned as geometry.

      Parking preserves a compositor surface; it cannot create one. Measured
      live over CDP: a tab the panel had shown captured 469x739 frames while
      parked, and a tab created in the background captured `empty=true,
      size=0x0` forever — same code path, same park point, same watcher. One
      pixel of overlap with the window's content rect is what makes Chromium
      allocate the surface, so the view is placed there for two frames and only
      then moved past every display.
    */
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    // On screen: the overlap only produces a surface if there is a window
    // being composited to overlap with.
    win.setVisibleOnScreen(true);
    win.setContentBounds({ x: 0, y: 0, width: 1280, height: 720 });
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    service.attachToWindow(win as unknown as ServiceBrowserWindow);

    // Never shown in the panel: no `setBounds(visible: true)` anywhere.
    await service.createTab({ url: "https://example.test", activate: true });
    const view = fakes.webContentsViewInstances.at(-1)!;
    const tabId = service.getStatus().activeTabId!;

    vi.useFakeTimers();
    try {
      service.startPreviewStream({ tabId });
      const warming = view.boundsCalls.at(-1)!;
      // Exactly one pixel inside, at the far corner — the least of the window
      // it is possible to cover while still being on it.
      expect(warming).toMatchObject({ x: 1279, y: 719 });
      // Full size while warming, so the page lays out once at the size it will
      // be captured at rather than resizing again on the way out.
      expect(warming.width).toBe(BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_WIDTH);
      expect(warming.height).toBe(BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_HEIGHT);

      vi.advanceTimersByTime(BUILT_IN_BROWSER_PREVIEW_WARM_MS + 5);
    } finally {
      vi.useRealTimers();
    }

    // …and then off every display, where nothing can reach it.
    const parked = view.boundsCalls.at(-1)!;
    expect(parked.x).toBe(1280 + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN);
    expect(parked.y).toBe(720 + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN);

    service.stopPreviewStream({ tabId });
    service.dispose();
  });

  it("clips the warming pixel and never holds it longer than the warm bound", async () => {
    // The overlap is a live web page composited over the ADE UI. Electron 41
    // exposes no hit-test opt-out for a `View` — `setBorderRadius` is a layer
    // mask — so the two things that keep it harmless are that the pixel is not
    // painted and that it does not last. Both are pinned here.
    expect(BUILT_IN_BROWSER_PREVIEW_WARM_MS).toBeLessThanOrEqual(120);

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    win.setVisibleOnScreen(true);
    win.setContentBounds({ x: 0, y: 0, width: 1280, height: 720 });
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    service.attachToWindow(win as unknown as ServiceBrowserWindow);
    await service.createTab({ url: "https://example.test", activate: true });
    const view = fakes.webContentsViewInstances.at(-1)!;
    const tabId = service.getStatus().activeTabId!;

    vi.useFakeTimers();
    try {
      service.startPreviewStream({ tabId });
      // Rounded while the corner pixel is on the UI, so it is outside the
      // view's painted shape even on a window the OS does not round itself.
      expect(view.borderRadiusCalls.at(-1)).toBeGreaterThan(0);

      vi.advanceTimersByTime(BUILT_IN_BROWSER_PREVIEW_WARM_MS + 5);
      // Square again once parked: a preview frame with four transparent
      // notches in it is not what the corner card is asking for.
      expect(view.borderRadiusCalls.at(-1)).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    service.stopPreviewStream({ tabId });
    service.dispose();
  });

  it("warms a shown view again when it is parked at a different size", async () => {
    // A view parked wholly off the window keeps the layout it last had on it.
    // Shown in a 300px pane and then parked in the 960x600 box, the page stayed
    // a 300px strip inside that box unless the resize lands while the view
    // still overlaps the window by a pixel.
    vi.useFakeTimers();
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    win.setVisibleOnScreen(true);
    win.setContentBounds({ x: 0, y: 0, width: 1280, height: 720 });
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    try {
      service.attachToWindow(win as unknown as ServiceBrowserWindow);
      await service.createTab({ url: "https://example.test", activate: true });
      const view = fakes.webContentsViewInstances.at(-1)!;
      const tabId = service.getStatus().activeTabId!;
      await service.setBounds({ x: 12, y: 24, width: 300, height: 660, visible: true });
      service.startPreviewStream({ tabId });

      await service.setBounds({ x: 12, y: 24, width: 0, height: 0, visible: false });
      const warming = view.boundsCalls.at(-1)!;
      expect(warming).toMatchObject({ x: 1279, y: 719 });
      expect(warming).toMatchObject({
        width: BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_WIDTH,
        height: BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_HEIGHT,
      });

      vi.advanceTimersByTime(BUILT_IN_BROWSER_PREVIEW_WARM_MS + 5);
      const parked = view.boundsCalls.at(-1)!;
      expect(parked.x).toBe(1280 + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN);
      expect(parked.width).toBe(BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_WIDTH);

      // Same size from here on: a later pass re-parks without warming again.
      const calls = view.boundsCalls.length;
      vi.advanceTimersByTime(BUILT_IN_BROWSER_PREVIEW_WARM_MS * 4);
      expect(view.boundsCalls.slice(calls).every((rect) => rect.x > 1280)).toBe(true);
      service.stopPreviewStream({ tabId });
    } finally {
      service.dispose();
      vi.useRealTimers();
    }
  });

  it("parks a tab with a device preset at the device's size, not the default box", async () => {
    // The device is drawn pinned to the view's top-left at its own size, so a
    // larger park box frames it with blank space, and that blank space is
    // every frame the corner card shows.
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    service.attachToWindow(win as unknown as ServiceBrowserWindow);
    await service.createTab({ url: "https://example.test", activate: true });
    const view = fakes.webContentsViewInstances.at(-1)!;
    const tabId = service.getStatus().activeTabId!;
    service.startPreviewStream({ tabId });
    expect(view.boundsCalls.at(-1)).toMatchObject({
      width: BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_WIDTH,
      height: BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_HEIGHT,
    });

    await service.setEmulation({ tabId, width: 390, height: 844, mobile: true });
    expect(view.boundsCalls.at(-1)).toMatchObject({ width: 390, height: 844 });
    expect(view.boundsCalls.at(-1)!.x).toBeGreaterThanOrEqual(1280);

    // Clearing the preset gives the tab the ordinary park box back.
    await service.setEmulation({ tabId, preset: "off" });
    expect(view.boundsCalls.at(-1)).toMatchObject({
      width: BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_WIDTH,
      height: BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_HEIGHT,
    });
    service.stopPreviewStream({ tabId });
    service.dispose();
  });

  it("lays a recording's tab out on the fixed viewport before its first frame", async () => {
    // The recorder is negotiated only after `prepareRecordingViewport` has
    // settled, so what it reads here is the layout of the very first frame:
    // without the fix the page is still the pane's size and relayouts to
    // 1280×800 part-way through the video.
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-rec-viewport-"));
    const win = fakeBrowserWindow();
    let capturedAtNegotiation: { width: number; height: number } | null = null;
    let factoryCalls = 0;
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getProjectRootForWindow: () => projectRoot,
      createTabRecorder: async () => {
        factoryCalls += 1;
        capturedAtNegotiation = service.getStatus({ projectRoot }).tabs[0]?.agentViewport ?? null;
        return fakeTabRecorder();
      },
    });
    service.attachToWindow(win as unknown as ServiceBrowserWindow);
    await service.createTab({ projectRoot, url: "https://example.test", activate: true });
    try {
      await service.startRecording({ projectRoot });
      expect(factoryCalls).toBe(1);
      expect(capturedAtNegotiation).toEqual({ width: 1280, height: 800 });
    } finally {
      service.dispose();
    }
  });

  it("leaves a tab on the pane's layout when a recording fails to start", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-rec-start-fail-"));
    const win = fakeBrowserWindow();
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getProjectRootForWindow: () => projectRoot,
      createTabRecorder: async () => {
        throw new Error("recorder creation failed");
      },
    });
    service.attachToWindow(win as unknown as ServiceBrowserWindow);
    await service.createTab({ projectRoot, url: "https://example.test", activate: true });
    try {
      await expect(service.startRecording({ projectRoot })).rejects.toThrow(/recorder/i);
      const tab = service.getStatus({ projectRoot }).tabs[0]!;
      // The start flag is cleared and the viewport reconciled back: a failed
      // start must not leave the tab pinned to 1280×800.
      expect(tab.recording).toBeNull();
      expect(tab.agentViewport).toBeNull();
    } finally {
      service.dispose();
    }
  });

  it("keeps a hidden emulated tab at the device's full size, not the pane's shrunk fit", async () => {
    // A pane closing reports the smallest fit (0). Read as a real fit, that
    // would shrink the parked box to a sliver and every preview frame with it;
    // a hidden tab is parked at the device's own size, scale 1.
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    service.attachToWindow(win as unknown as ServiceBrowserWindow);
    await service.createTab({ url: "https://example.test", activate: true });
    const view = fakes.webContentsViewInstances.at(-1)!;
    const tabId = service.getStatus().activeTabId!;

    await service.setBounds({ x: 0, y: 0, width: 640, height: 360, visible: true, scale: 1 });
    await service.setEmulation({ tabId, width: 390, height: 844, mobile: true });
    service.startPreviewStream({ tabId });
    // Hide it, so it is parked with a surface to preview until the pane returns.
    await service.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false, scale: 0 });
    await settlePromises();

    expect(view.boundsCalls.at(-1)).toMatchObject({ width: 390, height: 844 });
    service.stopPreviewStream({ tabId });
    service.dispose();
  });

  it("reports a failed main-frame load on the tab until it loads again", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "http://127.0.0.1:47899/", activate: true });
    const wc = fakes.webContentsInstances.at(-1)!;
    expect(service.getStatus().tabs[0]!.loadError).toBeNull();

    wc.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "http://127.0.0.1:47899/", true);
    expect(service.getStatus().tabs[0]!.loadError).toEqual({
      code: -102,
      description: "ERR_CONNECTION_REFUSED",
      url: "http://127.0.0.1:47899/",
      certificate: null,
    });

    // A subframe failing, or a load the page itself aborted (-3), is not the page failing.
    wc.emit("did-start-loading");
    wc.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "http://ads.example.test/", false);
    wc.emit("did-fail-load", {}, -3, "ERR_ABORTED", "http://127.0.0.1:47899/", true);
    expect(service.getStatus().tabs[0]!.loadError).toBeNull();
    service.dispose();
  });

  it("does not warm — or claim a surface — while the window is off screen", async () => {
    // A minimised or hidden window has no surface to lend. Marking the tab
    // surfaced on that evidence is how the black card comes back: nothing
    // re-warms it until the view next leaves the window. And warming against it
    // anyway would re-arm the 120 ms timer forever, because the warm can never
    // complete.
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    win.setContentBounds({ x: 0, y: 0, width: 1280, height: 720 });
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    service.attachToWindow(win as unknown as ServiceBrowserWindow);
    await service.createTab({ url: "https://example.test", activate: true });
    const view = fakes.webContentsViewInstances.at(-1)!;
    const tabId = service.getStatus().activeTabId!;

    vi.useFakeTimers();
    try {
      service.startPreviewStream({ tabId });
      // Parked directly, never on the window's corner.
      expect(view.boundsCalls.at(-1)).toMatchObject({
        x: 1280 + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN,
        y: 720 + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN,
      });
      const parkedCalls = view.boundsCalls.length;
      vi.advanceTimersByTime(BUILT_IN_BROWSER_PREVIEW_WARM_MS * 5);
      // No armed timer means no re-park storm behind a hidden window.
      expect(view.boundsCalls.length).toBe(parkedCalls);

      // The window comes back: now the warm happens, because now it can.
      win.setVisibleOnScreen(true);
      await service.setBounds({ x: 12, y: 24, width: 640, height: 360, visible: false });
      expect(view.boundsCalls.at(-1)).toMatchObject({ x: 1279, y: 719 });
    } finally {
      vi.useRealTimers();
    }

    service.stopPreviewStream({ tabId });
    service.dispose();
  });

  it("drops the warming timer and surfaced entry when the tab is closed mid-warm", async () => {
    // `closeTab` removes the view itself instead of going through
    // `removeTabViewFromWindow`, so it has to drop the same warming state. An
    // armed timer fires after the tab is gone, re-adds a dead id to the
    // surfaced set and runs a pointless attach pass over every tab.
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    win.setVisibleOnScreen(true);
    win.setContentBounds({ x: 0, y: 0, width: 1280, height: 720 });
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    service.attachToWindow(win as unknown as ServiceBrowserWindow);
    await service.createTab({ url: "https://example.test", activate: true });
    const view = fakes.webContentsViewInstances.at(-1)!;
    const tabId = service.getStatus().activeTabId!;

    vi.useFakeTimers();
    try {
      service.startPreviewStream({ tabId });
      expect(view.boundsCalls.at(-1)).toMatchObject({ x: 1279, y: 719 });

      await service.closeTab({ tabId });
      const afterClose = view.boundsCalls.length;
      vi.advanceTimersByTime(BUILT_IN_BROWSER_PREVIEW_WARM_MS * 3);
      // The timer that was armed for this tab is gone with it.
      expect(view.boundsCalls.length).toBe(afterClose);
    } finally {
      vi.useRealTimers();
    }

    service.dispose();
  });

  it("tags a capture that has no surface to photograph instead of throwing a bare error", async () => {
    /*
      The other half of the same P0. Switching Browser -> Terminal printed
      `Error occurred in handler for 'ade.builtInBrowser.captureScreenshot':
      Page.enable timed out after 3000ms` three times, because the panel's
      underlay capture races the hide it belongs to: by the time it lands the
      view has no surface, `capturePage` answers an empty image, and the CDP
      fallback's `Page.enable` never returns against a surfaceless target.

      Nothing was actually wrong — the panel has a last frame to fall back on —
      so the failure is TAGGED here and softened to `{ ok: false }` at the
      trusted-renderer IPC boundary. Agents do not come through that boundary
      and still see a real failure.
    */
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as ServiceBrowserWindow);
    await service.createTab({ url: "https://example.test", activate: true });
    const wc = fakes.webContentsInstances.at(-1)!;
    wc.captureAlwaysEmpty = true;
    fakes.setSendCommand(async (method) => {
      if (method === "Page.enable") throw new Error("Page.enable timed out after 3000ms");
      return {};
    });

    const error = await service.captureScreenshot({}).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(isBuiltInBrowserCaptureUnavailableError(error)).toBe(true);
    expect((error as Error).message).toContain("Page.enable timed out");
    // Not the no-tab shape: there IS a tab, and conflating the two would have
    // the renderer report "the browser closed" for a pane that is wide open.
    expect(isBuiltInBrowserNoTabError(error)).toBe(false);

    fakes.resetSendCommand();
    service.dispose();
  });

  it("paints preview frames in the order the corner card actually drives: hide, subscribe, frames", async () => {
    /*
      The P0 the round-4 review caught: the card was a 320x200 black rectangle
      with a live dot on it, every time.

      The ordering is the whole bug. The card only exists for the tool you are
      NOT looking at, so the tools pane hides the browser FIRST and the card
      subscribes AFTER — by which point the view has no compositor surface, and
      `capturePage({ stayHidden: true })` answers an empty image rather than an
      error. The loop ticked, `isEmpty()` swallowed every frame as "nothing to
      show right now", and nothing anywhere said a word.

      Parking preserves a surface Chromium already has; it does not create one.
      Raising the capturer count — which is what omitting `stayHidden` does — is
      what makes a parked or never-attended view answer at all.
    */
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    win.setVisibleOnScreen(true);
    service.attachToWindow(win as unknown as ServiceBrowserWindow);

    await service.createTab({ url: "https://example.test", activate: true });
    const tabId = service.getStatus().activeTabId!;
    const wc = fakes.webContentsInstances.at(-1)!;

    // 1. The pane switches away from Browser. Nothing is watching yet, so the
    //    view is not even parked.
    await service.setBounds({ x: 12, y: 24, width: 0, height: 0, visible: false });
    expect(win.contentView.children).toHaveLength(0);

    // 2. The card mounts and subscribes, which is what parks the view.
    vi.useFakeTimers();
    try {
      service.startPreviewStream({ tabId, fps: 10 });
      expect(win.contentView.children).toHaveLength(1);
      // 3. Frames — the assertion that was false before this fix.
      await vi.advanceTimersByTimeAsync(450);
    } finally {
      vi.useRealTimers();
    }

    const frames = collector.events.filter((event) => event.type === "preview-frame");
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]).toMatchObject({ tabId, width: 320, height: 180 });
    expect(frames[0]).toHaveProperty("dataUrl", expect.stringContaining("data:image/jpeg;base64,"));
    // The mechanism, pinned separately from the outcome, in both directions.
    //
    // Before the view has a surface, the capture must NOT ask to stay hidden —
    // forcing visibility is the only thing that makes a surfaceless view answer,
    // and a refactor that reintroduces the flag there brings the black card back
    // with it. After the warm the parked view is attached and visible, so the
    // page is already steadily visible for the whole watch: asking to stay
    // hidden changes nothing except that it stops toggling `visibilityState`
    // up to 24 times a second under the page.
    expect(wc.capturePageCalls.length).toBeGreaterThan(0);
    expect(wc.capturePageCalls.some((call) => call.stayHidden !== true)).toBe(true);
    expect(wc.capturePageCalls.at(-1)?.stayHidden).toBe(true);

    service.stopPreviewStream({ tabId });
    service.dispose();
  });

  /**
   * A helper for the parking tests: a service with one tab that has been shown
   * in the panel at `panel`, then hidden with a live preview watcher.
   */
  /**
   * A tab the panel showed at each of `panels` in turn, then hid. Every size
   * but the last settles (the pane stopped there); the last one is passed
   * through on the way to closed, as a closing pane's frames are.
   */
  const parkedTabFixture = async (
    collectorArg: ReturnType<typeof captureStatusEvents>,
    panel: { width: number; height: number } | null,
    unsettled: { width: number; height: number } | null = null,
  ) => {
    const service = createBuiltInBrowserService({ onEvent: collectorArg.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
    await service.createTab({ url: "https://example.test", activate: true });
    const view = fakes.webContentsViewInstances.at(-1)!;
    if (panel) {
      vi.useFakeTimers();
      try {
        await service.setBounds({ x: 12, y: 24, width: panel.width, height: panel.height, visible: true });
        await vi.advanceTimersByTimeAsync(300);
      } finally {
        vi.useRealTimers();
      }
    }
    if (unsettled) {
      await service.setBounds({ x: 12, y: 24, width: unsettled.width, height: unsettled.height, visible: true });
    }
    const tabId = service.getStatus().activeTabId!;
    service.startPreviewStream({ tabId });
    await service.setBounds({ x: 12, y: 24, width: 0, height: 0, visible: false });
    return { service, win, view, tabId };
  };

  it("parks a previewed view past every display, not just past this window", async () => {
    // The blocker: the park point was `contentWidth + 64`, computed once. A
    // window that later widened past it painted a live page over the ADE UI.
    fakes.fakeScreen.setDisplays([
      { bounds: { x: 0, y: 0, width: 1280, height: 720 } },
      { bounds: { x: 1280, y: 0, width: 1920, height: 1080 } },
    ]);
    const { service, view, tabId } = await parkedTabFixture(collector, { width: 640, height: 360 });

    const parked = view.boundsCalls.at(-1)!;
    expect(parked.x).toBe(1280 + 1920 + 64);
    expect(parked.y).toBe(1080 + 64);

    service.stopPreviewStream({ tabId });
  });

  it("re-parks on window geometry events while a tab is parked", async () => {
    const { service, win, view, tabId } = await parkedTabFixture(collector, { width: 640, height: 360 });
    const beforeCalls = view.boundsCalls.length;

    // Maximise onto a display that did not exist when the park was computed.
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 3840, height: 2160 } }]);
    win.setContentBounds({ x: 0, y: 0, width: 3840, height: 2160 });
    vi.useFakeTimers();
    try {
      win.emit("maximize");
      vi.advanceTimersByTime(60);
    } finally {
      vi.useRealTimers();
    }

    expect(view.boundsCalls.length).toBeGreaterThan(beforeCalls);
    const reparked = view.boundsCalls.at(-1)!;
    // The whole point: outside the new content rect, in both axes.
    expect(reparked.x).toBeGreaterThanOrEqual(3840);
    expect(reparked.y).toBeGreaterThanOrEqual(2160);

    service.stopPreviewStream({ tabId });
  });

  it("re-parks when a display is added or its metrics change", async () => {
    const { service, view, tabId } = await parkedTabFixture(collector, { width: 640, height: 360 });
    const beforeCalls = view.boundsCalls.length;

    fakes.fakeScreen.setDisplays([
      { bounds: { x: 0, y: 0, width: 1280, height: 720 } },
      { bounds: { x: 1280, y: 0, width: 2560, height: 1440 } },
    ]);
    vi.useFakeTimers();
    try {
      fakes.fakeScreen.emit("display-added");
      vi.advanceTimersByTime(60);
    } finally {
      vi.useRealTimers();
    }

    expect(view.boundsCalls.length).toBeGreaterThan(beforeCalls);
    expect(view.boundsCalls.at(-1)!.x).toBeGreaterThanOrEqual(1280 + 2560);

    service.stopPreviewStream({ tabId });
  });

  it("drops its geometry watchers when it lets go of the window", async () => {
    const { service, view, win, tabId } = await parkedTabFixture(collector, { width: 640, height: 360 });
    expect(win.listenerCount("resize")).toBe(1);
    // One PROCESS-wide screen subscription, fanned out — not one per service.
    expect(fakes.fakeScreen.listenerCount("display-metrics-changed")).toBe(1);

    service.stopPreviewStream({ tabId });
    service.dispose();

    expect(win.listenerCount("resize")).toBe(0);
    expect(win.listenerCount("maximize")).toBe(0);
    // The shared listener may still be armed for another live service, so the
    // contract is behavioural: a disposed service takes no more rechecks.
    const afterDispose = view.boundsCalls.length;
    vi.useFakeTimers();
    try {
      fakes.fakeScreen.emit("display-metrics-changed");
      vi.advanceTimersByTime(60);
    } finally {
      vi.useRealTimers();
    }
    expect(view.boundsCalls).toHaveLength(afterDispose);
  });

  it("registers the screen listeners once per process, not once per window service", async () => {
    // `screen` is a singleton but services are keyed per (window, collection),
    // so three listeners each tripped Node's MaxListenersExceededWarning at
    // eleven live services — 33 registrations for one question.
    const services = Array.from({ length: 12 }, () => {
      const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
      service.attachToWindow(fakeBrowserWindow() as unknown as Parameters<typeof service.attachToWindow>[0]);
      return service;
    });

    for (const event of ["display-metrics-changed", "display-added", "display-removed"]) {
      expect(fakes.fakeScreen.listenerCount(event)).toBe(1);
    }

    // Ref-counted, so a service letting go never leaves the others unwatched:
    // the count is still exactly one, not zero and not twelve.
    services[0].dispose();
    expect(fakes.fakeScreen.listenerCount("display-metrics-changed")).toBe(1);
    for (const service of services) service.dispose();
  });

  it.each([
    ["a focused window with an attended page", true, true, 1],
    ["a background window with an attended page", false, true, 0],
    ["a focused window with no attended page", true, false, 0],
  ] as const)("returns keyboard focus only from an attended page in %s", async (_label, focused, attended, focusCalls) => {
    vi.useFakeTimers();
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    try {
      win.setFocused(focused);
      service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
      await service.createTab({ url: "https://example.test", activate: true });
      if (attended) await service.setBounds({ x: 12, y: 24, width: 480, height: 640, visible: true });
      const tabId = service.getStatus().activeTabId!;

      // The product hides the panel before the preview card subscribes.
      await service.setBounds({ x: 12, y: 24, width: 0, height: 0, visible: false });
      expect(win.webContents.focusCalls).toBe(focusCalls);
      service.startPreviewStream({ tabId });
      expect(win.webContents.focusCalls).toBe(focusCalls);
      service.stopPreviewStream({ tabId });
      await vi.advanceTimersByTimeAsync(60_100);
      expect(win.contentView.children).toHaveLength(0);
      expect(win.webContents.focusCalls).toBe(focusCalls);
    } finally {
      service.dispose();
      vi.useRealTimers();
    }
  });

  it("hands the keyboard back to the window exactly once when an attended tab is parked", async () => {
    // The parked branch neither detaches nor hides the view, and those were the
    // two operations that used to release the page's keyboard focus. Reachable
    // only in the window between the panel hiding and the card's stop landing —
    // kept because the guard has to hold if a second `startPreviewStream`
    // caller (mobile, CLI) is ever added.
    const { service, win, tabId } = await parkedTabFixture(collector, { width: 640, height: 360 });
    expect(win.webContents.focusCalls).toBe(1);

    // Idempotent re-park passes must not keep stealing focus back.
    await service.setBounds({ x: 12, y: 24, width: 0, height: 0, visible: false });
    expect(win.webContents.focusCalls).toBe(1);

    service.stopPreviewStream({ tabId });
  });

  it("leaves a background window alone rather than raising it to return focus", async () => {
    // `WebContents.focus()` activates the owner window, so an unguarded call
    // would yank ADE to the front from behind whatever the user is using.
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
    await service.createTab({ url: "https://example.test", activate: true });
    await service.setBounds({ x: 12, y: 24, width: 480, height: 640, visible: true });
    const tabId = service.getStatus().activeTabId!;

    win.setFocused(false);
    service.startPreviewStream({ tabId });
    await service.setBounds({ x: 12, y: 24, width: 0, height: 0, visible: false });

    expect(win.webContents.focusCalls).toBe(0);
    service.stopPreviewStream({ tabId });
    service.dispose();
  });

  it("hands the keyboard back to the window's own renderer when the find bar opens", async () => {
    /*
      The reported ⌘F bug. Clicking the page moves the OS keyboard into the
      tab's `WebContentsView`; the renderer can move `document.activeElement`
      into the find field but not the OS focus, so every letter typed still went
      to the page. Only the browser process can move focus between two
      WebContents, which is why the bar asks for it here.
    */
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
    await service.createTab({ url: "https://example.test", activate: true });

    expect(service.focusHost(win as unknown as Parameters<typeof service.attachToWindow>[0]))
      .toEqual({ focused: true });
    expect(win.webContents.focusCalls).toBe(1);
    service.dispose();
  });

  it("refuses to focus a window that is not the one in front", async () => {
    // `WebContents.focus()` activates the owning window, so answering this for a
    // background window would raise ADE over whatever the user is actually in.
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
    win.setFocused(false);

    expect(service.focusHost(win as unknown as Parameters<typeof service.attachToWindow>[0]))
      .toEqual({ focused: false });
    expect(service.focusHost(null)).toEqual({ focused: false });
    expect(win.webContents.focusCalls).toBe(0);
    service.dispose();
  });

  it.each([
    // Parking never resizes the page: it keeps the size the pane stopped at,
    // however narrow, so closing and reopening the pane fires no `resize`.
    { name: "a wide pane", panel: { width: 1100, height: 700 }, unsettled: null, parked: { width: 1100, height: 700 } },
    { name: "a narrow pane", panel: { width: 480, height: 640 }, unsettled: null, parked: { width: 480, height: 640 } },
    // A closing pane passes through slivers; the last one must not stick.
    { name: "a pane that closed through a sliver", panel: { width: 1100, height: 700 }, unsettled: { width: 57, height: 696 }, parked: { width: 1100, height: 700 } },
    // No rect to reuse, and a zero-sized view captures nothing.
    { name: "a tab the pane never showed", panel: null, unsettled: null, parked: { width: 960, height: 600 } },
  ])("parks $name at the size the pane settled at", async ({ panel, unsettled, parked }) => {
    fakes.fakeScreen.setDisplays([{ bounds: { x: 0, y: 0, width: 1280, height: 720 } }]);
    const { service, view, tabId } = await parkedTabFixture(collector, panel, unsettled);
    expect(view.boundsCalls.at(-1)).toMatchObject({
      x: 1280 + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN,
      y: 720 + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN,
      ...parked,
    });
    service.stopPreviewStream({ tabId });
    service.dispose();
  });

  it("does not sweep every view for an unpaired preview stop", async () => {
    // `stop` reports zero subscribers both when the last watcher leaves and
    // when there was no stream at all; only the first is a state change.
    const { service, view, tabId } = await parkedTabFixture(collector, { width: 640, height: 360 });
    service.stopPreviewStream({ tabId });
    const afterUnpark = view.visibleCalls.length;

    service.stopPreviewStream({ tabId });
    service.stopPreviewStream({ tabId });

    expect(view.visibleCalls).toHaveLength(afterUnpark);
  });

  it("releases preview subscriptions when the host renderer goes away", async () => {
    // The preload's `pagehide` hook covers reloads and navigations but not a
    // crash, and a leaked subscriber now pins a composited page off-screen.
    const { win, view } = await parkedTabFixture(collector, { width: 640, height: 360 });
    expect(win.contentView.children).toHaveLength(1);

    win.webContents.emit("render-process-gone");

    expect(win.contentView.children).toHaveLength(0);
    expect(view.visibleCalls.at(-1)).toBe(false);
  });

  it("keeps a visible browser view attached to its owner window when another ADE window focuses", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const winA = fakeBrowserWindow();
    const winB = fakeBrowserWindow();
    const browserWinA = winA as unknown as Parameters<typeof service.attachToWindow>[0];
    const browserWinB = winB as unknown as Parameters<typeof service.attachToWindow>[0];

    service.attachToWindow(browserWinA);
    await service.createTab({ url: "https://a.example.test", activate: true }, browserWinA);
    await service.setBounds({ x: 12, y: 24, width: 640, height: 360, visible: true }, browserWinA);

    expect(winA.contentView.children).toHaveLength(1);
    expect(winB.contentView.children).toHaveLength(0);
    expect(service.getStatus(browserWinA).visible).toBe(true);

    service.attachToWindow(browserWinB);

    expect(winA.contentView.children).toHaveLength(1);
    expect(winB.contentView.children).toHaveLength(0);
    expect(service.getStatus(browserWinA).visible).toBe(true);
    expect(service.getStatus(browserWinB).visible).toBe(false);
    expect(service.getStatus(browserWinB).tabs).toEqual([]);
  });

  it("scopes browser tabs and commands to the sender window", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const winA = fakeBrowserWindow();
    const winB = fakeBrowserWindow();
    const browserWinA = winA as unknown as Parameters<typeof service.attachToWindow>[0];
    const browserWinB = winB as unknown as Parameters<typeof service.attachToWindow>[0];

    service.attachToWindow(browserWinA);
    await service.createTab({ url: "https://a.example.test", activate: true }, browserWinA);
    service.attachToWindow(browserWinB);
    await service.createTab({ url: "https://b.example.test", activate: true }, browserWinB);

    expect(service.getStatus(browserWinA).tabs).toHaveLength(1);
    expect(service.getStatus(browserWinA).url).toBe("https://a.example.test/");
    expect(service.getStatus(browserWinB).tabs).toHaveLength(1);
    expect(service.getStatus(browserWinB).url).toBe("https://b.example.test/");

    await service.navigate({ url: "https://b-2.example.test" }, browserWinB);

    expect(service.getStatus(browserWinA).url).toBe("https://a.example.test/");
    expect(service.getStatus(browserWinB).url).toBe("https://b-2.example.test/");
  });

  it("uses one global persistent profile while keeping project and window tab collections independent", async () => {
    const projectRootByWindow = new Map<number, string>();
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
    });
    const winA = fakeBrowserWindow();
    const winB = fakeBrowserWindow();
    const winC = fakeBrowserWindow();
    projectRootByWindow.set(winA.id, "/Users/ade/project-alpha");
    projectRootByWindow.set(winB.id, "/Users/ade/project-alpha");
    projectRootByWindow.set(winC.id, "/Users/ade/project-beta");
    const browserWinA = winA as unknown as Parameters<typeof service.attachToWindow>[0];
    const browserWinB = winB as unknown as Parameters<typeof service.attachToWindow>[0];
    const browserWinC = winC as unknown as Parameters<typeof service.attachToWindow>[0];

    await service.createTab({ url: "https://example.test", activate: true }, browserWinA);
    await service.createTab({ url: "https://example.test", activate: true }, browserWinB);
    await service.createTab({ url: "https://example.test", activate: true }, browserWinC);

    const partitionA = service.getStatus(browserWinA).partition;
    const partitionB = service.getStatus(browserWinB).partition;
    const partitionC = service.getStatus(browserWinC).partition;
    expect(partitionA).toBe("persist:ade-browser");
    expect(partitionB).toBe(partitionA);
    expect(partitionC).toBe(partitionA);
    expect(service.getStatus(browserWinA).collectionProjectRoot).toBe("/Users/ade/project-alpha");
    expect(service.getStatus(browserWinC).collectionProjectRoot).toBe("/Users/ade/project-beta");
    expect(service.getStatus(browserWinA).collectionKey).toBe(service.getStatus(browserWinB).collectionKey);
    expect(service.getStatus(browserWinC).collectionKey).not.toBe(service.getStatus(browserWinA).collectionKey);
    expect(service.getStatus(browserWinA).persistentProfile).toBe(true);

    const viewPartitions = fakes.webContentsViewInstances.map((view) => (
      view.webPreferences as { partition?: string } | undefined
    )?.partition);
    expect(viewPartitions).toEqual([partitionA, partitionA, partitionC]);
    expect(fakes.partitionCalls).toEqual([partitionA, partitionA, partitionC]);
  });

  it("keeps personal tabs separate from project tabs without partitioning authentication storage", async () => {
    const projectRootByWindow = new Map<number, string>();
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
    });
    const win = fakeBrowserWindow();
    projectRootByWindow.set(win.id, "/Users/ade/project-alpha");
    const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];

    service.attachToWindow(browserWin);
    await service.createTab({ url: "https://project.example.test", activate: true }, browserWin);
    await service.createTab({
      tabCollection: "personal",
      url: "https://personal.example.test",
      activate: true,
    }, browserWin);

    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" }, browserWin)).toMatchObject({
      partition: "persist:ade-browser",
      collectionProjectRoot: "/Users/ade/project-alpha",
      url: "https://project.example.test/",
    });
    expect(service.getStatus({ tabCollection: "personal" }, browserWin)).toMatchObject({
      partition: "persist:ade-browser",
      storageProfileKey: "global",
      collectionKey: "personal",
      collectionProjectRoot: null,
      url: "https://personal.example.test/",
    });
    expect(service.getStatus({ tabCollection: "personal" }, browserWin).partition)
      .toBe(service.getStatus({ projectRoot: "/Users/ade/project-alpha" }, browserWin).partition);
    expect(service.getStatus({ tabCollection: "personal" }, browserWin).collectionKey)
      .not.toBe(service.getStatus({ projectRoot: "/Users/ade/project-alpha" }, browserWin).collectionKey);
  });

  it("restores the user's tabs with their ids, and drops an agent's tabs nobody kept", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-restore-"));
    const stateFilePath = path.join(tempDir, "browser-state.json");
    try {
      fakes.permissionPrompt.mockResolvedValue({ response: 0, checkboxChecked: false });
      const projectRootByWindow = new Map<number, string>();
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, "/Users/ade/project-alpha");
      const browserWin = win as unknown as Parameters<ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]>[0];
      const firstService = createBuiltInBrowserService({
        stateFilePath,
        getProjectRootForWindow: (candidate) => projectRootByWindow.get(candidate.id) ?? null,
      });
      // An agent's tab for one task: it does not come back after a restart.
      await firstService.createTab({
        url: "https://github.com/login",
        activate: true,
        laneId: "lane-1",
        chatSessionId: "chat-1",
      }, browserWin);
      // An agent's tab the user then navigated by hand: theirs now, it comes back.
      const kept = await firstService.createTab({
        url: "https://github.com/agent-start",
        activate: true,
        laneId: "lane-1",
        chatSessionId: "chat-1",
      }, browserWin);
      const keptTabId = kept.targetTabId ?? "";
      await firstService.navigate({ url: "https://github.com/kept", tabId: keptTabId }, browserWin);
      const human = await firstService.createTab({ url: "https://console.aws.amazon.com/", activate: true }, browserWin);
      const humanTabId = human.targetTabId ?? "";
      expect(keptTabId).not.toBe("");
      expect(humanTabId).not.toBe("");
      // An isolated sign-in lives only in memory; restoring its URL would
      // reopen it in the user's own profile, so it is never saved.
      await firstService.createTab({
        url: "https://app.test/login",
        activate: false,
        profile: "viewer",
        laneId: "lane-1",
        chatSessionId: "chat-1",
      }, browserWin);
      await firstService.flushStorage();
      firstService.dispose();

      const restoredWin = fakeBrowserWindow();
      projectRootByWindow.set(restoredWin.id, "/Users/ade/project-alpha");
      const restoredBrowserWin = restoredWin as unknown as Parameters<ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]>[0];
      const restoredService = createBuiltInBrowserService({
        stateFilePath,
        getProjectRootForWindow: (candidate) => projectRootByWindow.get(candidate.id) ?? null,
      });
      restoredService.attachToWindow(restoredBrowserWin);
      await vi.waitFor(() => {
        expect(restoredService.getStatus(restoredBrowserWin).tabs.map((tab) => tab.url)).toEqual([
          "https://github.com/kept",
          "https://console.aws.amazon.com/",
        ]);
      });
      const status = restoredService.getStatus(restoredBrowserWin);
      expect(status.url).toBe("https://console.aws.amazon.com/");
      // The same ids, so an id saved before the restart still names the tab.
      expect(status.tabs.map((tab) => tab.id)).toEqual([keptTabId, humanTabId]);
      expect(status.tabs.map((tab) => tab.openedBy)).toEqual(["chat", "human"]);
      expect(status.tabs.every((tab) => (
        tab.ownerLaneId === null
        && tab.ownerChatSessionId === null
        && tab.ownerLeaseExpiresAt === null
      ))).toBe(true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("waits for tab restoration before visible bounds can create a browser view", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-restore-bounds-"));
    const stateFilePath = path.join(tempDir, "browser-state.json");
    try {
      fakes.appIsReady.mockReturnValue(true);
      fakes.appGetPath.mockImplementation((name: string) => (
        name === "downloads" ? "/Users/test/Downloads" : tempDir
      ));
      const projectRootByWindow = new Map<number, string>();
      const firstWin = fakeBrowserWindow();
      projectRootByWindow.set(firstWin.id, "/Users/ade/project-alpha");
      const firstBrowserWin = firstWin as unknown as Parameters<ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]>[0];
      const firstService = createBuiltInBrowserService({
        stateFilePath,
        getProjectRootForWindow: (candidate) => projectRootByWindow.get(candidate.id) ?? null,
      });
      await firstService.createTab({ url: "https://restore-race.test", activate: true }, firstBrowserWin);
      await firstService.flushStorage();
      firstService.dispose();

      fakes.clearWebContentsInstances();
      fakes.getCookies.mockClear();
      const migrationCookies = createDeferred<Array<{ domain?: string; expirationDate?: number }>>();
      fakes.getCookies.mockReturnValue(migrationCookies.promise);
      // An old per-project profile is what makes this launch's profile
      // migration read the shared cookie store; with none, the shared session
      // is not opened at all and there is nothing to wait for.
      fs.mkdirSync(path.join(tempDir, "Partitions", "ade-browser-project-0123456789abcdef"), { recursive: true });
      const restoredWin = fakeBrowserWindow();
      projectRootByWindow.set(restoredWin.id, "/Users/ade/project-alpha");
      const restoredBrowserWin = restoredWin as unknown as Parameters<ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]>[0];
      const restoredService = createBuiltInBrowserService({
        stateFilePath,
        getProjectRootForWindow: (candidate) => projectRootByWindow.get(candidate.id) ?? null,
      });
      restoredService.attachToWindow(restoredBrowserWin);
      let boundsSettled = false;
      const boundsPromise = restoredService.setBounds({
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        visible: true,
      }, restoredBrowserWin).then((status) => {
        boundsSettled = true;
        return status;
      });

      await vi.waitFor(() => expect(fakes.getCookies).toHaveBeenCalled());
      expect(boundsSettled).toBe(false);
      expect(fakes.webContentsViewInstances).toHaveLength(0);

      migrationCookies.resolve([]);
      const status = await boundsPromise;
      expect(status.tabs.map((tab) => tab.url)).toEqual(["https://restore-race.test/"]);
      expect(fakes.webContentsViewInstances).toHaveLength(1);
      restoredService.dispose();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps a restored tab's saved URL persisted when initial load pauses on HTTP sign-in", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-restore-auth-"));
    const stateFilePath = path.join(tempDir, "browser-state.json");
    try {
      fakes.appIsReady.mockReturnValue(true);
      fakes.appGetPath.mockImplementation((name: string) => (
        name === "downloads" ? "/Users/test/Downloads" : tempDir
      ));
      const projectRootByWindow = new Map<number, string>();
      const firstWin = fakeBrowserWindow();
      projectRootByWindow.set(firstWin.id, "/Users/ade/project-alpha");
      const firstBrowserWin = firstWin as unknown as Parameters<ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]>[0];
      const firstService = createBuiltInBrowserService({
        stateFilePath,
        getProjectRootForWindow: (candidate) => projectRootByWindow.get(candidate.id) ?? null,
      });
      await firstService.createTab({ url: "https://auth-restore.test/protected", activate: true }, firstBrowserWin);
      await firstService.flushStorage();
      firstService.dispose();

      fakes.clearWebContentsInstances();
      const restoredWin = fakeBrowserWindow();
      projectRootByWindow.set(restoredWin.id, "/Users/ade/project-alpha");
      const restoredBrowserWin = restoredWin as unknown as Parameters<ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]>[0];
      // Simulate a restored page that pauses on HTTP Basic Auth before committing a URL.
      fakes.onWebContentsCreated.mockImplementation((wc) => {
        wc.loadURL = vi.fn().mockImplementation((url: string) => {
          wc.emit(
            "login",
            { preventDefault: vi.fn() },
            { url },
            { isProxy: false, scheme: "basic", host: "auth-restore.test", port: 443, realm: "Protected" },
            vi.fn(),
          );
          return new Promise<void>(() => undefined);
        });
      });
      const restoredService = createBuiltInBrowserService({
        stateFilePath,
        getProjectRootForWindow: (candidate) => projectRootByWindow.get(candidate.id) ?? null,
      });
      restoredService.attachToWindow(restoredBrowserWin);
      const status = await restoredService.setBounds({
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        visible: false,
      }, restoredBrowserWin);

      expect(status.tabs.map((tab) => tab.url)).toEqual(["https://auth-restore.test/protected"]);
      expect(status.tabs[0]?.pendingHttpAuth?.host).toBe("auth-restore.test");
      await restoredService.flushStorage();
      const persisted = JSON.parse(fs.readFileSync(stateFilePath, "utf8")) as {
        collections: Record<string, { tabs: Array<{ url: string }> }>;
      };
      const savedUrls = Object.values(persisted.collections).flatMap((col) => col.tabs.map((t) => t.url));
      expect(savedUrls).toEqual(["https://auth-restore.test/protected"]);
      restoredService.dispose();
    } finally {
      fakes.onWebContentsCreated.mockReset();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not resurrect restored browser views after the service is disposed", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-disposed-restore-"));
    const stateFilePath = path.join(tempDir, "browser-state.json");
    try {
      fakes.appIsReady.mockReturnValue(true);
      fakes.appGetPath.mockImplementation((name: string) => (
        name === "downloads" ? "/Users/test/Downloads" : tempDir
      ));
      const projectRootByWindow = new Map<number, string>();
      const firstWin = fakeBrowserWindow();
      projectRootByWindow.set(firstWin.id, "/Users/ade/project-alpha");
      const firstBrowserWin = firstWin as unknown as Parameters<ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]>[0];
      const firstService = createBuiltInBrowserService({
        stateFilePath,
        getProjectRootForWindow: (candidate) => projectRootByWindow.get(candidate.id) ?? null,
      });
      await firstService.createTab({ url: "https://disposed-restore.test", activate: true }, firstBrowserWin);
      await firstService.flushStorage();
      firstService.dispose();

      fakes.clearWebContentsInstances();
      fakes.getCookies.mockClear();
      const migrationCookies = createDeferred<Array<{ domain?: string; expirationDate?: number }>>();
      fakes.getCookies.mockReturnValue(migrationCookies.promise);
      // An old per-project profile is what makes this launch's profile
      // migration read the shared cookie store; with none, the shared session
      // is not opened at all and there is nothing to wait for.
      fs.mkdirSync(path.join(tempDir, "Partitions", "ade-browser-project-0123456789abcdef"), { recursive: true });
      const restoredWin = fakeBrowserWindow();
      projectRootByWindow.set(restoredWin.id, "/Users/ade/project-alpha");
      const restoredBrowserWin = restoredWin as unknown as Parameters<ReturnType<typeof createBuiltInBrowserService>["attachToWindow"]>[0];
      const restoredService = createBuiltInBrowserService({
        stateFilePath,
        getProjectRootForWindow: (candidate) => projectRootByWindow.get(candidate.id) ?? null,
      });
      restoredService.attachToWindow(restoredBrowserWin);
      const boundsPromise = restoredService.setBounds({
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        visible: true,
      }, restoredBrowserWin);

      await vi.waitFor(() => expect(fakes.getCookies).toHaveBeenCalled());
      restoredService.dispose();
      migrationCookies.resolve([]);

      await expect(boundsPromise).resolves.toMatchObject({ tabs: [], activeTabId: null });
      expect(fakes.webContentsViewInstances).toHaveLength(0);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("sends agent presence to each window scoped to that window's projects", async () => {
    // A broadcast of the whole set lit a globe beside a chat in project A for an
    // agent browsing in project B — and disagreed with the `getStatus` seed,
    // which has always been scoped to the collection it describes.
    const seen: Array<{ windowId: number | null; payload: BuiltInBrowserEventPayload }> = [];
    const scoped = projectScopedService((payload, targetWindow) => {
      seen.push({ windowId: targetWindow?.id ?? null, payload });
    });
    const service = scoped.service;
    const { win: alphaWin, browserWin: alphaBrowserWin } = scoped.openWindow("/Users/ade/project-alpha");
    const { win: betaWin, browserWin: betaBrowserWin } = scoped.openWindow("/Users/ade/project-beta");
    service.attachToWindow(alphaBrowserWin);
    await service.createTab({ url: "https://alpha.example.test", activate: true }, alphaBrowserWin);
    service.attachToWindow(betaBrowserWin);
    await service.createTab({ url: "https://beta.example.test", activate: true }, betaBrowserWin);

    const presenceFor = (windowId: number): string[] => {
      const event = [...seen].reverse().find(
        (entry) => entry.windowId === windowId && entry.payload.type === "agent-presence",
      );
      if (!event || event.payload.type !== "agent-presence") return [];
      return event.payload.presence.map((entry) => entry.chatSessionId);
    };

    try {
      seen.length = 0;
      builtInBrowserAgentPresence.touch({
        chatSessionId: "chat-alpha",
        laneId: "lane-alpha",
        projectRoot: "/Users/ade/project-alpha",
        tabId: "tab-alpha",
      });
      const targets = seen
        .filter((entry) => entry.payload.type === "agent-presence")
        .map((entry) => entry.windowId);
      // Both windows hear, and neither hears the other's agent.
      expect([...targets].sort()).toEqual([alphaWin.id, betaWin.id].sort());
      expect(presenceFor(alphaWin.id)).toEqual(["chat-alpha"]);
      expect(presenceFor(betaWin.id)).toEqual([]);

      // A personal-collection chat belongs to no project and is visible to both.
      seen.length = 0;
      builtInBrowserAgentPresence.touch({ chatSessionId: "chat-personal", tabId: "tab-personal" });
      expect([...presenceFor(alphaWin.id)].sort()).toEqual(["chat-alpha", "chat-personal"]);
      expect(presenceFor(betaWin.id)).toEqual(["chat-personal"]);
    } finally {
      builtInBrowserAgentPresence.clearForChatSession("chat-alpha");
      builtInBrowserAgentPresence.clearForChatSession("chat-personal");
    }
  });

  it("holds agent presence while a preview subscription is watching a tab", async () => {
    // The skill tells agents that an active preview/observe subscription keeps
    // presence alive. It is the other thing that runs for minutes with no
    // command behind it, so it takes the same hold a recording does.
    vi.useFakeTimers();
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const win = fakeBrowserWindow();
    service.attachToWindow(win as unknown as Parameters<typeof service.attachToWindow>[0]);
    await service.createTab({ url: "https://example.test", activate: true });
    const tabId = service.getStatus().activeTabId as string;

    try {
      builtInBrowserAgentPresence.touch({ chatSessionId: "chat-preview", tabId });
      service.startPreviewStream({ tabId });

      // Well past the 20s expiry, and still present: something is watching.
      vi.advanceTimersByTime(60_000);
      expect(builtInBrowserAgentPresence.list().map((entry) => entry.chatSessionId))
        .toEqual(["chat-preview"]);

      // The last subscriber leaves and the ordinary expiry resumes.
      service.stopPreviewStream({ tabId });
      vi.advanceTimersByTime(60_000);
      expect(builtInBrowserAgentPresence.list()).toHaveLength(0);
    } finally {
      builtInBrowserAgentPresence.clearForChatSession("chat-preview");
      vi.useRealTimers();
    }
  });

  it("reads agent presence without constructing a window service", async () => {
    // The badge is mounted by every session card and the chat header. Seeding it
    // through `getStatus` — a CREATING resolver whose factory restores and
    // `loadURL`s every persisted tab — background-loaded the whole browser for a
    // user who never opened the Browser pane.
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin: alphaWin } = scoped.openWindow("/Users/ade/project-alpha");
    const { browserWin: betaWin } = scoped.openWindow("/Users/ade/project-beta");
    const viewsBefore = fakes.webContentsViewInstances.length;

    try {
      builtInBrowserAgentPresence.touch({
        chatSessionId: "chat-alpha",
        laneId: "lane-alpha",
        projectRoot: "/Users/ade/project-alpha",
        tabId: "tab-alpha",
      });

      expect(service.getAgentPresence(alphaWin).map((entry) => entry.chatSessionId))
        .toEqual(["chat-alpha"]);
      // Scoped the same way the pushed event is: beta hears nothing.
      expect(service.getAgentPresence(betaWin)).toEqual([]);
      // Nothing was built, attached or restored to answer either read.
      expect(fakes.webContentsViewInstances).toHaveLength(viewsBefore);
      expect(service.getStatusForProjectScope("/Users/ade/project-alpha")).toBeNull();
    } finally {
      builtInBrowserAgentPresence.clearForChatSession("chat-alpha");
    }
  });

  it("keeps pushing presence to a window that only ever seeded it", async () => {
    // Presence events are routed per window, and the routing list is the set of
    // windows that opened the browser pane. A window whose Work tab never
    // activated the browser tool — offline, browser unavailable, a chat living
    // outside Work — seeds the badge through `getAgentPresence` and nothing
    // else, so without registering here it would take one seed and then never
    // hear another word: a globe frozen at whatever it was when it mounted.
    const seen: Array<{ windowId: number | null; payload: BuiltInBrowserEventPayload }> = [];
    const scoped = projectScopedService((payload, targetWindow) => {
      seen.push({ windowId: targetWindow?.id ?? null, payload });
    });
    const service = scoped.service;
    const { win, browserWin } = scoped.openWindow("/Users/ade/project-alpha");
    const viewsBefore = fakes.webContentsViewInstances.length;

    try {
      // The seed, and only the seed: no tab, no attach, nothing constructed.
      expect(service.getAgentPresence(browserWin)).toEqual([]);
      expect(fakes.webContentsViewInstances).toHaveLength(viewsBefore);

      seen.length = 0;
      builtInBrowserAgentPresence.touch({
        chatSessionId: "chat-alpha",
        projectRoot: "/Users/ade/project-alpha",
        tabId: "tab-alpha",
      });

      const event = seen.find(
        (entry) => entry.windowId === win.id && entry.payload.type === "agent-presence",
      );
      expect(event?.payload.type === "agent-presence"
        ? event.payload.presence.map((entry) => entry.chatSessionId)
        : null).toEqual(["chat-alpha"]);
    } finally {
      builtInBrowserAgentPresence.clearForChatSession("chat-alpha");
    }
  });

  it("clears agent presence for every tab of a window that closes", async () => {
    // Closing the window destroys its tabs without a `closeTab` call and without
    // the `recording:false` that would release a capture's hold, so nothing else
    // in the process ever says the agent's turn at those tabs ended.
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { win, browserWin } = scoped.openWindow("/Users/ade/project-alpha");
    service.attachToWindow(browserWin);
    const status = await service.createTab({ url: "https://alpha.example.test", activate: true }, browserWin);
    const tabId = status.activeTabId;
    expect(tabId).toBeTruthy();

    try {
      builtInBrowserAgentPresence.touch({
        chatSessionId: "chat-alpha",
        projectRoot: "/Users/ade/project-alpha",
        tabId,
      });
      builtInBrowserAgentPresence.holdForTab(tabId as string);
      expect(builtInBrowserAgentPresence.list()).toHaveLength(1);

      win.emit("closed");
      expect(builtInBrowserAgentPresence.list()).toHaveLength(0);
    } finally {
      builtInBrowserAgentPresence.clearForChatSession("chat-alpha");
    }
  });

  it("clears a two-collection window's tabs in one event", async () => {
    // A window holds one service per collection — its project and, once the
    // user opens it, the personal one. Clearing per service put the six-events
    // problem back a level up: two broadcasts on the way out, the first of them
    // describing a window that was already half torn down.
    const seen: Array<{ windowId: number | null; payload: BuiltInBrowserEventPayload }> = [];
    const scoped = projectScopedService((payload, targetWindow) => {
      seen.push({ windowId: targetWindow?.id ?? null, payload });
    });
    const service = scoped.service;
    const { win, browserWin } = scoped.openWindow("/Users/ade/project-alpha");
    // A second window that stays open, so the broadcast has somewhere to land
    // and the count is the number of clears rather than a race with teardown.
    const { win: betaWin, browserWin: betaBrowserWin } = scoped.openWindow("/Users/ade/project-beta");
    service.attachToWindow(betaBrowserWin);
    await service.createTab({ url: "https://beta.example.test", activate: true }, betaBrowserWin);
    service.attachToWindow(browserWin);
    const projectStatus = await service.createTab(
      { url: "https://alpha.example.test", activate: true },
      browserWin,
    );
    const personalStatus = await service.createTab(
      { tabCollection: "personal", url: "https://personal.example.test", activate: true },
      browserWin,
    );
    const projectTabId = projectStatus.activeTabId as string;
    const personalTabId = personalStatus.activeTabId as string;
    expect(projectTabId).toBeTruthy();
    expect(personalTabId).toBeTruthy();
    expect(personalTabId).not.toBe(projectTabId);

    try {
      builtInBrowserAgentPresence.touch({
        chatSessionId: "chat-alpha",
        projectRoot: "/Users/ade/project-alpha",
        tabId: projectTabId,
      });
      builtInBrowserAgentPresence.touch({
        chatSessionId: "chat-personal",
        tabId: personalTabId,
      });
      expect(builtInBrowserAgentPresence.list()).toHaveLength(2);

      seen.length = 0;
      win.emit("closed");
      expect(builtInBrowserAgentPresence.list()).toHaveLength(0);
      // One clear, so one presence broadcast to the window still listening.
      const presenceEvents = seen.filter(
        (entry) => entry.payload.type === "agent-presence" && entry.windowId === betaWin.id,
      );
      expect(presenceEvents).toHaveLength(1);
    } finally {
      builtInBrowserAgentPresence.clearForChatSession("chat-alpha");
      builtInBrowserAgentPresence.clearForChatSession("chat-personal");
    }
  });

  it("routes project-scoped bridge calls to the matching project window", async () => {
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin: browserWinA } = scoped.openWindow("/Users/ade/project-alpha");
    const { browserWin: browserWinB } = scoped.openWindow("/Users/ade/project-beta");

    service.attachToWindow(browserWinA);
    await service.createTab({ url: "https://alpha.example.test", activate: true }, browserWinA);
    service.attachToWindow(browserWinB);
    await service.createTab({ url: "https://beta.example.test", activate: true }, browserWinB);

    await service.navigate({
      projectRoot: "/Users/ade/project-alpha",
      url: "https://alpha-two.example.test",
      newTab: true,
    });

    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" }).tabs).toHaveLength(2);
    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" }).url).toBe("https://alpha-two.example.test/");
    expect(service.getStatus({ projectRoot: "/Users/ade/project-beta" }).tabs).toHaveLength(1);
    expect(service.getStatus({ projectRoot: "/Users/ade/project-beta" }).url).toBe("https://beta.example.test/");
  });

  it("answers getStatusForProjectScope from the asking project, not the frontmost window", async () => {
    // The runtime daemon is project-scoped and the desktop bridge socket is
    // machine-wide, so an unscoped answer here showed project B's phone the
    // tabs of whichever window happened to be frontmost — hiding its own and
    // leaking another project's titles and URLs.
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin: browserWinA } = scoped.openWindow("/Users/ade/project-alpha");
    const { browserWin: browserWinB } = scoped.openWindow("/Users/ade/project-beta");

    service.attachToWindow(browserWinB);
    await service.createTab({ url: "https://beta.example.test", activate: true }, browserWinB);
    // Alpha is the frontmost window from here on.
    service.attachToWindow(browserWinA);
    await service.createTab({ url: "https://alpha.example.test", activate: true }, browserWinA);

    const beta = service.getStatusForProjectScope("/Users/ade/project-beta");
    expect(beta?.tabs.map((tab) => tab.url)).toEqual(["https://beta.example.test/"]);
    const alpha = service.getStatusForProjectScope("/Users/ade/project-alpha");
    expect(alpha?.tabs.map((tab) => tab.url)).toEqual(["https://alpha.example.test/"]);
    // Alpha is still the active window: a background status poll must not have
    // moved the pane the human is looking at.
    expect(service.getStatus().tabs.map((tab) => tab.url)).toEqual(["https://alpha.example.test/"]);
  });

  it("returns null from getStatusForProjectScope when no window serves the project", async () => {
    const projectRootByWindow = new Map<number, string>();
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
    });
    const win = fakeBrowserWindow();
    projectRootByWindow.set(win.id, "/Users/ade/project-beta");
    const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
    service.attachToWindow(browserWin);
    await service.createTab({ url: "https://beta.example.test", activate: true }, browserWin);

    // `null`, not beta's tabs: the daemon renders its own "not open here" state
    // rather than another project's browsing.
    expect(service.getStatusForProjectScope("/Users/ade/project-alpha")).toBeNull();
    // A project-less daemon keeps the frontmost-window behaviour.
    expect(service.getStatusForProjectScope(null)?.tabs).toHaveLength(1);
  });

  it("hosts an unbound project in the caller window without claiming it is already attached", async () => {
    const projectRootByWindow = new Map<number, string>();
    const fallback = vi.fn(() => null);
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      getWindowForProjectRoot: () => null,
      getFallbackWindowForProjectRoot: fallback,
    });
    const win = fakeBrowserWindow();
    const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
    projectRootByWindow.set(win.id, "/Users/ade/project-current-tab");

    expect(service.hasWindowForProjectScope("/Users/ade/project-unbound")).toBe(false);
    await service.createTab({
      projectRoot: "/Users/ade/project-unbound",
      url: "https://unbound.example.test",
      activate: true,
    }, browserWin);
    await service.setBounds({
      projectRoot: "/Users/ade/project-unbound",
      x: 12,
      y: 24,
      width: 640,
      height: 360,
      visible: true,
    }, browserWin);

    expect(win.contentView.children).toHaveLength(1);
    expect(service.getStatus({ projectRoot: "/Users/ade/project-unbound" }, browserWin)).toMatchObject({
      attached: true,
      collectionProjectRoot: "/Users/ade/project-unbound",
      url: "https://unbound.example.test/",
    });
    expect(service.hasWindowForProjectScope("/Users/ade/project-unbound")).toBe(true);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("does not materialize a project's browser collection to answer a status poll", async () => {
    // The Work-tools mirror polls this on a timer, once per project, for a phone
    // that may not be looking. Constructing the collection here would restore
    // and `loadURL` every persisted tab of a background project in the shared
    // authenticated profile — for a pane nobody opened.
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin } = scoped.openWindow("/Users/ade/project-alpha");
    const { win: betaWin } = scoped.openWindow("/Users/ade/project-beta");

    service.attachToWindow(browserWin);
    await service.createTab({ url: "https://alpha.example.test", activate: true }, browserWin);
    const viewsBefore = fakes.webContentsViewInstances.length;

    // Beta has a window open for it, but its Browser pane has never been used.
    expect(betaWin.contentView.children).toHaveLength(0);
    expect(service.getStatusForProjectScope("/Users/ade/project-beta")).toBeNull();
    // No collection was built, so no persisted tab was restored or loaded.
    expect(fakes.webContentsViewInstances).toHaveLength(viewsBefore);
    // And the frontmost project is untouched.
    expect(service.getStatus().collectionProjectRoot).toBe("/Users/ade/project-alpha");
  });

  it("tells a project with no window apart from one whose Browser pane was never opened", async () => {
    // Both read as a null status, and they are NOT the same state: the phone
    // words them differently (`desktop_not_attached_for_project` vs
    // `browser_pane_not_opened`), because "ADE Desktop doesn't have this
    // project open" sends a user whose project IS open — one click from the
    // tabs — to look for something already in front of them.
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin } = scoped.openWindow("/Users/ade/project-alpha");
    scoped.openWindow("/Users/ade/project-beta");

    service.attachToWindow(browserWin);
    await service.createTab({ url: "https://alpha.example.test", activate: true }, browserWin);

    // Beta: a window serves it, its pane has just never been used.
    expect(service.getStatusForProjectScope("/Users/ade/project-beta")).toBeNull();
    expect(service.hasWindowForProjectScope("/Users/ade/project-beta")).toBe(true);
    // Gamma: no window on this machine has it open at all.
    expect(service.getStatusForProjectScope("/Users/ade/project-gamma")).toBeNull();
    expect(service.hasWindowForProjectScope("/Users/ade/project-gamma")).toBe(false);
    // Asking never materialized anything, in either branch.
    expect(service.getStatus().collectionProjectRoot).toBe("/Users/ade/project-alpha");
  });

  it("stamps the dev-server chip with the lane's own collection, not the frontmost one", async () => {
    // Every surface filters `dev-server-detected` on `status.collectionProjectRoot`,
    // so a chip stamped with whichever collection happens to be frontmost is
    // dropped by the lane's own panel and merged into another project's launchpad.
    const registry = createDevServerRegistry();
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin: browserWinBeta } = scoped.openWindow("/Users/ade/project-beta");
    const { browserWin: browserWinAlpha } = scoped.openWindow("/Users/ade/project-alpha");
    service.stopDevServerWatch();
    const watched = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      stateFilePath: null,
      permissionFilePath: null,
      devServers: registry,
      getProjectRootForWindow: (win) => scoped.projectRootByWindow.get(win.id) ?? null,
    });
    watched.attachToWindow(browserWinBeta);
    await watched.createTab({ url: "https://beta.example.test", activate: true, laneId: "lane-1" }, browserWinBeta);
    // Alpha is the frontmost collection from here on, and it is NOT the lane's.
    watched.attachToWindow(browserWinAlpha);
    await watched.createTab({ url: "https://alpha.example.test", activate: true }, browserWinAlpha);

    collector.events.length = 0;
    registry.record({ port: 5199, url: "http://localhost:5199/", laneId: "lane-1", sessionId: "sess-1" });
    await vi.waitFor(() =>
      expect(collector.events.some((entry) => entry.type === "dev-server-detected")).toBe(true));

    const chip = collector.events.find((entry) => entry.type === "dev-server-detected");
    expect(chip).toMatchObject({ autoOpened: false, tabId: null });
    expect(chip && "status" in chip ? chip.status.collectionProjectRoot : null)
      .toBe("/Users/ade/project-beta");
    watched.dispose();
  });

  it("stamps the chip with the detecting project's collection when the lane holds no tab", async () => {
    // The lane owns no browser tab, so there is nothing to resolve the chip's
    // collection from except the record's own project — and the frontmost
    // window is another project's, with tabs in it. Stamped with that one, the
    // lane's panel drops the chip and the other project's launchpad shows a
    // `localhost` URL that has nothing to do with it.
    const registry = createDevServerRegistry();
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin: browserWinAlpha } = scoped.openWindow("/Users/ade/project-alpha");
    const { browserWin: browserWinBeta } = scoped.openWindow("/Users/ade/project-beta");
    service.stopDevServerWatch();
    const watched = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      stateFilePath: null,
      permissionFilePath: null,
      devServers: registry,
      getProjectRootForWindow: (win) => scoped.projectRootByWindow.get(win.id) ?? null,
      getWindowForProjectRoot: (projectRoot) =>
        projectRoot === "/Users/ade/project-alpha" ? browserWinAlpha : browserWinBeta,
    });
    // Alpha's pane exists (a human opened it) but holds no tab of this lane's.
    watched.attachToWindow(browserWinAlpha);
    await watched.createTab({ url: "https://alpha.example.test", activate: true }, browserWinAlpha);
    // Beta is frontmost and has tabs, so it is not an auto-open target either.
    watched.attachToWindow(browserWinBeta);
    await watched.createTab({ url: "https://beta.example.test", activate: true }, browserWinBeta);

    collector.events.length = 0;
    registry.record({
      port: 5288,
      url: "http://localhost:5288/",
      laneId: "lane-alpha",
      sessionId: "sess-alpha",
      projectRoot: "/Users/ade/project-alpha",
    });
    await vi.waitFor(() =>
      expect(collector.events.some((entry) => entry.type === "dev-server-detected")).toBe(true));

    const chip = collector.events.find((entry) => entry.type === "dev-server-detected");
    expect(chip).toMatchObject({ autoOpened: false, tabId: null });
    expect(chip && "status" in chip ? chip.status.collectionProjectRoot : null)
      .toBe("/Users/ade/project-alpha");
    watched.dispose();
  });

  it("emits no chip at all rather than filing it under another project's collection", async () => {
    // The lane's project has no Browser collection on this machine, and
    // building one to answer a chip would restore and load a background
    // project's persisted tabs for a pane nobody opened. The registry still
    // holds the record, so the pane lists the server the moment it is opened.
    const registry = createDevServerRegistry();
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin: browserWinBeta } = scoped.openWindow("/Users/ade/project-beta");
    scoped.openWindow("/Users/ade/project-alpha");
    service.stopDevServerWatch();
    const watched = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      stateFilePath: null,
      permissionFilePath: null,
      devServers: registry,
      getProjectRootForWindow: (win) => scoped.projectRootByWindow.get(win.id) ?? null,
    });
    watched.attachToWindow(browserWinBeta);
    await watched.createTab({ url: "https://beta.example.test", activate: true }, browserWinBeta);

    collector.events.length = 0;
    const viewsBefore = fakes.webContentsViewInstances.length;
    registry.record({
      port: 5299,
      url: "http://localhost:5299/",
      laneId: "lane-alpha",
      sessionId: "sess-alpha",
      projectRoot: "/Users/ade/project-alpha",
    });
    await vi.waitFor(() => expect(registry.list({ laneId: "lane-alpha" })).toHaveLength(1));

    expect(collector.events.some((entry) => entry.type === "dev-server-detected")).toBe(false);
    expect(fakes.webContentsViewInstances).toHaveLength(viewsBefore);
    watched.dispose();
  });

  it("does not fall back to the active project for unmatched project-scoped bridge calls", async () => {
    const projectRootByWindow = new Map<number, string>();
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
    });
    const win = fakeBrowserWindow();
    projectRootByWindow.set(win.id, "/Users/ade/project-beta");
    const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];

    service.attachToWindow(browserWin);
    await service.createTab({ url: "https://beta.example.test", activate: true }, browserWin);

    expect(() => service.navigate({
      projectRoot: "/Users/ade/project-alpha",
      url: "https://alpha.example.test",
    })).toThrow(/No DAEX browser window is open for project: \/Users\/ade\/project-alpha/);
    expect(service.getStatus(browserWin).tabs).toHaveLength(1);
    expect(service.getStatus(browserWin).url).toBe("https://beta.example.test/");
  });

  it("routes project-scoped calls to an inactive project tab without activating the window project", async () => {
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { win, browserWin } = scoped.openWindow("/Users/ade/project-beta");
    // The window has alpha open as a tab too, without alpha being its current project.
    scoped.serveProjectFromWindow("/Users/ade/project-alpha", win);

    service.attachToWindow(browserWin);
    await service.createTab({ url: "https://beta.example.test", activate: true }, browserWin);
    await service.navigate({
      projectRoot: "/Users/ade/project-alpha",
      url: "https://alpha.example.test",
      newTab: true,
    });

    expect(scoped.projectRootByWindow.get(win.id)).toBe("/Users/ade/project-beta");
    expect(service.getStatus(browserWin).collectionProjectRoot).toBe("/Users/ade/project-beta");
    expect(service.getStatus(browserWin).url).toBe("https://beta.example.test/");
    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" }).collectionProjectRoot).toBe("/Users/ade/project-alpha");
    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" }).url).toBe("https://alpha.example.test/");
  });

  it("attaches project-scoped browser views without waiting for a window focus event", async () => {
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { win, browserWin } = scoped.openWindow();
    scoped.serveProjectFromWindow("/Users/ade/project-alpha", win);
    scoped.serveProjectFromWindow("/Users/ade/project-beta", win);

    service.attachToWindow(browserWin);
    scoped.setWindowProject(win, "/Users/ade/project-alpha");
    // Showing the pane no longer conjures a tab, so each collection opens one
    // explicitly; what is under test is which window the view attaches to.
    await service.createTab({ projectRoot: "/Users/ade/project-alpha", url: "https://alpha.test" });
    await service.setBounds({
      projectRoot: "/Users/ade/project-alpha",
      x: 12,
      y: 24,
      width: 640,
      height: 360,
      visible: true,
    });

    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" })).toMatchObject({
      attached: true,
      collectionProjectRoot: "/Users/ade/project-alpha",
      visible: true,
    });
    expect(win.contentView.children).toHaveLength(1);

    scoped.setWindowProject(win, "/Users/ade/project-beta");
    await service.createTab({ projectRoot: "/Users/ade/project-beta", url: "https://beta.test" });
    await service.setBounds({
      projectRoot: "/Users/ade/project-beta",
      x: 12,
      y: 24,
      width: 640,
      height: 360,
      visible: true,
    });

    expect(service.getStatus({ projectRoot: "/Users/ade/project-beta" })).toMatchObject({
      attached: true,
      collectionProjectRoot: "/Users/ade/project-beta",
      visible: true,
    });
    expect(win.contentView.children).toHaveLength(1);
    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" })).toMatchObject({
      attached: false,
      visible: false,
    });
  });

  it("keeps a background project status read from detaching the visible collection", async () => {
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { browserWin } = scoped.openWindow("/Users/ade/project-alpha");

    service.attachToWindow(browserWin);
    await service.createTab({ url: "https://alpha.example.test", activate: true }, browserWin);
    await service.setBounds({ x: 12, y: 24, width: 640, height: 360, visible: true }, browserWin);

    const beta = service.getStatus({ projectRoot: "/Users/ade/project-beta" }, browserWin);
    const alpha = service.getStatus(browserWin);

    expect(beta.collectionProjectRoot).toBe("/Users/ade/project-beta");
    expect(alpha).toMatchObject({
      collectionProjectRoot: "/Users/ade/project-alpha",
      url: "https://alpha.example.test/",
      attached: true,
      visible: true,
    });
  });

  it("keeps same-project view attachment stable across repeated project-scoped calls", async () => {
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { win, browserWin } = scoped.openWindow("/Users/ade/project-alpha");

    service.attachToWindow(browserWin);
    await service.createTab({ projectRoot: "/Users/ade/project-alpha", url: "https://alpha.test" });
    await service.setBounds({
      projectRoot: "/Users/ade/project-alpha",
      x: 12,
      y: 24,
      width: 640,
      height: 360,
      visible: true,
    });

    expect(win.contentView.children).toHaveLength(1);
    const attachedView = win.contentView.children[0];
    const addCalls = win.addChildViewCalls.length;
    const removeCalls = win.removeChildViewCalls.length;

    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" })).toMatchObject({
      attached: true,
      visible: true,
    });
    await service.setBounds({
      projectRoot: "/Users/ade/project-alpha",
      x: 12,
      y: 24,
      width: 640,
      height: 360,
      visible: true,
    });

    expect(win.contentView.children).toEqual([attachedView]);
    expect(win.addChildViewCalls).toHaveLength(addCalls);
    expect(win.removeChildViewCalls).toHaveLength(removeCalls);
  });

  it("keeps project browser views attached independently in separate ADE windows", async () => {
    const scoped = projectScopedService(collector.onEvent);
    const service = scoped.service;
    const { win: winA } = scoped.openWindow("/Users/ade/project-alpha");
    const { win: winB } = scoped.openWindow("/Users/ade/project-beta");

    await service.createTab({ projectRoot: "/Users/ade/project-alpha", url: "https://alpha.test" });
    await service.createTab({ projectRoot: "/Users/ade/project-beta", url: "https://beta.test" });
    await service.setBounds({
      projectRoot: "/Users/ade/project-alpha",
      x: 12,
      y: 24,
      width: 640,
      height: 360,
      visible: true,
    });
    await service.setBounds({
      projectRoot: "/Users/ade/project-beta",
      x: 20,
      y: 32,
      width: 800,
      height: 420,
      visible: true,
    });

    expect(service.getStatus({ projectRoot: "/Users/ade/project-alpha" })).toMatchObject({
      attached: true,
      collectionProjectRoot: "/Users/ade/project-alpha",
      visible: true,
    });
    expect(service.getStatus({ projectRoot: "/Users/ade/project-beta" })).toMatchObject({
      attached: true,
      collectionProjectRoot: "/Users/ade/project-beta",
      visible: true,
    });
    expect(winA.contentView.children).toHaveLength(1);
    expect(winB.contentView.children).toHaveLength(1);
    expect(winA.contentView.children[0]).not.toBe(winB.contentView.children[0]);
  });

  it("re-resolves the active window tab collection for bridge-style calls after project switches", async () => {
    const projectRootByWindow = new Map<number, string>();
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
    });
    const win = fakeBrowserWindow();
    const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];

    service.attachToWindow(browserWin);
    expect(service.getStatus().collectionKey).toBe("window");

    projectRootByWindow.set(win.id, "/Users/ade/project-after-startup");
    await service.createTab({ url: "https://example.test", activate: true });

    const status = service.getStatus();
    expect(status.collectionProjectRoot).toBe("/Users/ade/project-after-startup");
    expect(status.partition).toBe("persist:ade-browser");
    expect(status.tabs).toHaveLength(1);
    expect(fakes.webContentsViewInstances.at(-1)?.webPreferences).toMatchObject({
      partition: status.partition,
    });
    expect(fakes.webContentsViewInstances.at(-1)?.backgroundColor).toBe("#ffffff");
  });

  it("targets browser events to the owning ADE window", async () => {
    const targetedEvents: Array<{ payload: BuiltInBrowserEventPayload; targetWindow: unknown }> = [];
    const service = createBuiltInBrowserService({
      onEvent: (payload, targetWindow) => targetedEvents.push({ payload, targetWindow }),
    });
    const winA = fakeBrowserWindow();
    const winB = fakeBrowserWindow();
    const browserWinA = winA as unknown as Parameters<typeof service.attachToWindow>[0];
    const browserWinB = winB as unknown as Parameters<typeof service.attachToWindow>[0];

    service.attachToWindow(browserWinA);
    targetedEvents.length = 0;
    await service.createTab({ url: "https://a.example.test", activate: true }, browserWinA);

    expect(targetedEvents.length).toBeGreaterThan(0);
    expect(targetedEvents.every((event) => event.targetWindow === browserWinA)).toBe(true);

    service.attachToWindow(browserWinB);
    targetedEvents.length = 0;
    await service.createTab({ url: "https://b.example.test", activate: true }, browserWinB);

    expect(targetedEvents.length).toBeGreaterThan(0);
    expect(targetedEvents.every((event) => event.targetWindow === browserWinB)).toBe(true);
  });

  it("keeps Google account sign-in inside ADE browser tabs", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const googleAuthUrl = "https://accounts.google.com/o/oauth2/v2/auth?client_id=test";

    await service.navigate({ url: googleAuthUrl, newTab: true });

    expect(fakes.openExternal).not.toHaveBeenCalled();
    expect(service.getStatus().tabs).toHaveLength(1);
    expect(service.getStatus().url).toBe(googleAuthUrl);
  });

  it("allows in-page Google sign-in navigations", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    service.attachToWindow(fakeBrowserWindow() as unknown as Parameters<typeof service.attachToWindow>[0]);
    await service.createTab({ url: "https://example.test", activate: true });
    fakes.openExternal.mockClear();

    const googleSignInUrl = "https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fexample.test";
    const event = { preventDefault: vi.fn() };
    const wc = fakes.webContentsInstances[0];
    wc?.emit("will-navigate", event, googleSignInUrl);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(fakes.openExternal).not.toHaveBeenCalled();
  });

  it("recovers crashed browser renderers to a blank tab with an error event", async () => {
    const logger = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };
    let resolveRecovery: () => void = () => undefined;
    const recovered = new Promise<void>((resolve) => {
      resolveRecovery = resolve;
    });
    const service = createBuiltInBrowserService({
      getLogger: () => logger,
      onEvent: (event) => {
        collector.onEvent(event);
        if (
          event.type === "error"
          && event.message.includes("renderer exited (crashed, exit code 133)")
          && event.message.includes("Recovered the tab to a blank page")
        ) {
          resolveRecovery();
        }
      },
    });
    service.attachToWindow(fakeBrowserWindow() as unknown as Parameters<typeof service.attachToWindow>[0]);
    await service.createTab({ url: "https://linear.app/integrations/agents?code=secret", activate: true });
    collector.events.length = 0;

    const wc = fakes.webContentsInstances[0];
    expect(wc, "browser tab webContents exists").toBeTruthy();
    const originalLoadURL = wc.loadURL;
    wc.loadURL = vi.fn(async (url: string) => {
      await originalLoadURL(url);
    });

    wc.emit("render-process-gone", {}, {
      reason: "crashed",
      exitCode: 133,
    });
    await recovered;

    expect(service.getStatus().url).toBe("about:blank");
    expect(service.getStatus().tabs[0]).toMatchObject({
      url: "about:blank",
      isLoading: false,
    });
    expect(collector.events.some((event) => (
      event.type === "error"
      && event.message.includes("renderer exited (crashed, exit code 133)")
      && event.message.includes("Recovered the tab to a blank page")
    ))).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith("built_in_browser.render_process_gone", expect.objectContaining({
      reason: "crashed",
      exitCode: 133,
      url: "https://linear.app",
    }));
  });

  it("introduces every tab request as Chrome: no Electron or app token, Chrome's client hints", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });

    const [identity] = fakes.filteredBeforeSendHeaders;
    expect(identity?.urls).toEqual(["<all_urls>"]);
    const send = (url: string, requestHeaders: Record<string, string>) => {
      let response: { requestHeaders?: Record<string, string> } | undefined;
      identity?.listener({ url, requestHeaders } as never, (next) => { response = next; });
      return response?.requestHeaders;
    };

    const secure = send("https://accounts.google.com/", {
      "User-Agent": "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) ade-desktop/1.2.3 Chrome/152.0.7977.169 Electron/44.10.1 Safari/537.36",
    });
    // Chrome's reduced UA; the full build goes only in the full-version hint.
    expect(secure?.["User-Agent"]).toBe("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36");
    expect(secure?.["sec-ch-ua"]).toContain("\"Google Chrome\"");
    expect(secure?.["sec-ch-ua-mobile"]).toBe("?0");

    // A hint the page already sends gains the brand rather than a second header.
    const hinted = send("https://example.test/", { "Sec-CH-UA": "\"Chromium\";v=\"152\", \"Not?A_Brand\";v=\"24\"" });
    expect(Object.keys(hinted ?? {}).filter((key) => key.toLowerCase() === "sec-ch-ua")).toEqual(["Sec-CH-UA"]);
    expect(hinted?.["Sec-CH-UA"]).toContain("\"Google Chrome\"");

    // Hints only go to secure contexts, as in Chrome; a clean request passes through untouched.
    expect(send("http://example.test/", { "User-Agent": "Mozilla/5.0 Chrome/152.0 Safari/537.36" })).toBeUndefined();
    // A UA set on purpose (a device preset or a custom one) is what the page reads from script too: kept as it is.
    const preset = "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.101 Mobile Safari/537.36";
    expect(send("http://example.test/", { "User-Agent": preset })).toBeUndefined();
  });

  it("allows only narrow Google account auth permissions", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });

    expect(fakes.dispatchPermissionCheck("storage-access", "https://accounts.google.com")).toBe(true);
    expect(fakes.dispatchPermissionCheck("top-level-storage-access", "https://accounts.google.com")).toBe(true);
    expect(fakes.dispatchPermissionCheck("hid", "https://accounts.google.com")).toBe(false);
    expect(fakes.dispatchPermissionCheck("usb", "https://accounts.google.com")).toBe(false);
    expect(fakes.dispatchPermissionCheck("serial", "https://accounts.google.com")).toBe(false);

    expect(fakes.dispatchPermissionCheck("storage-access", "https://example.test")).toBe(false);
    expect(fakes.dispatchPermissionCheck("media", "https://accounts.google.com")).toBe(false);

    await expect(fakes.dispatchPermissionRequest("storage-access", {
      requestingUrl: "https://accounts.google.com/v3/signin/identifier",
    })).resolves.toBe(true);
    await expect(fakes.dispatchPermissionRequest("top-level-storage-access", {
      requestingUrl: "https://accounts.google.com/v3/signin/identifier",
    })).resolves.toBe(true);
    fakes.permissionPrompt.mockResolvedValue({ response: 1, checkboxChecked: false });
    await expect(fakes.dispatchPermissionRequest("media", {
      requestingUrl: "https://accounts.google.com/v3/signin/identifier",
    })).resolves.toBe(false);
    await expect(fakes.dispatchPermissionRequest("storage-access", {
      requestingUrl: "https://example.test/login",
    })).resolves.toBe(false);
  });

  it("lists and clears remembered browser permissions through the service", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-permissions-service-"));
    const permissionFilePath = path.join(tempDir, "permissions.json");
    try {
      fakes.permissionPrompt.mockResolvedValue({ response: 0, checkboxChecked: true });
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        permissionFilePath,
      });
      await service.createTab({ url: "https://example.test", activate: true });
      await expect(fakes.dispatchPermissionRequest("geolocation", {
        requestingUrl: "https://example.test/maps",
      })).resolves.toBe(true);

      expect(service.listPermissions()).toMatchObject({
        permissions: [{
          permission: "geolocation",
          origin: "https://example.test",
          decision: "allow",
        }],
      });
      await expect(service.clearPermissions({ origin: "https://example.test" })).resolves.toEqual({
        removed: 1,
        permissions: [],
      });
      await expect(service.clearPermissions({ origin: "not a URL" })).rejects.toThrow(/Invalid permission origin/);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("revokes managed permission status when a browser tab closes", async () => {
    fakes.permissionPrompt.mockResolvedValue({ response: 0, checkboxChecked: true });
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });
    const tabId = service.getStatus().activeTabId;
    await service.closeTab({ tabId: tabId ?? "" });

    await expect(fakes.dispatchPermissionRequest("notifications", {
      requestingUrl: "https://example.test/alerts",
    })).resolves.toBe(false);
    expect(fakes.permissionPrompt).not.toHaveBeenCalled();
  });

  it("closes exactly the tabs asked for when closes run at the same time", async () => {
    // The cleanup sweep and a chat group's "Close tabs" start several closes
    // at once. Each one awaits before it removes its tab, so a close that
    // remembered a position from before the await removed whichever tab had
    // shifted into it: a tab nobody asked to close.
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://a.example.test", activate: true });
    await service.createTab({ url: "https://b.example.test", activate: true });
    await service.createTab({ url: "https://c.example.test", activate: true });
    const byHost = (host: string) => service.getStatus().tabs.find((tab) => tab.url?.includes(host))?.id ?? "";
    const [a, b, c] = [byHost("a.example"), byHost("b.example"), byHost("c.example")];
    expect([a, b, c].every(Boolean), "three tabs open").toBe(true);

    await Promise.all([service.closeTab({ tabId: a }), service.closeTab({ tabId: b })]);

    const left = service.getStatus().tabs.map((tab) => tab.id);
    expect(left).toContain(c);
    expect(left).not.toContain(a);
    expect(left).not.toContain(b);
  });

  it("stops a chat's close pass when the chat goes back to work mid-pass", async () => {
    // A close pass awaits each close before the next. A newer lifecycle word
    // for the chat (a turn starting) must stop it there, or the rest of the
    // chat's tabs close in the middle of that turn.
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const first = await service.createTab({ url: "https://one.example.test", activate: false, laneId: "lane-1", chatSessionId: "chat-1" });
    const second = await service.createTab({ url: "https://two.example.test", activate: false, laneId: "lane-1", chatSessionId: "chat-1" });
    const firstId = first.targetTabId ?? "";
    const secondId = second.targetTabId ?? "";
    expect(firstId && secondId, "two agent tabs open").toBeTruthy();

    expect(service.chatBrowserLifecycle({ chatSessionId: "chat-1", state: "ended" }).tabs).toBe(2);
    // Same tick: the pass is awaiting its first close.
    service.chatBrowserLifecycle({ chatSessionId: "chat-1", state: "running" });

    await vi.waitFor(() => expect(service.getStatus().tabs.map((tab) => tab.id)).not.toContain(firstId));
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
    const left = service.getStatus().tabs.map((tab) => tab.id);
    expect(left).toContain(secondId);
    expect(left).not.toContain(firstId);
  });

  it("intercepts popup requests as real ADE browser tabs", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({
      url: "http://localhost:5173",
      activate: true,
    });
    const firstTabId = service.getStatus().activeTabId;
    const firstWc = fakes.webContentsInstances[0];
    const postData = [{ bytes: Buffer.from("token=abc"), type: "rawData" }];
    await service.startInspect();
    expect(service.getStatus().isInspecting).toBe(true);

    const response = firstWc?.openWindow("https://accounts.google.com/gsi/select", {
      referrer: { url: "https://example.test/sign-in", policy: "strict-origin-when-cross-origin" },
      postBody: {
        contentType: "application/x-www-form-urlencoded",
        data: postData,
      },
    });

    expect(response?.action).toBe("allow");
    expect(response?.createWindow).toEqual(expect.any(Function));
    const electronPopupWc = new fakes.WebContents();
    electronPopupWc.session = fakes.sessionForPartition(service.getStatus().partition);
    const popupWc = response?.createWindow?.({
      webContents: electronPopupWc,
      webPreferences: {
        additionalArguments: ["--popup"],
        javascript: false,
        nodeIntegration: true,
        partition: "persist:other",
        webviewTag: true,
      },
    });
    expect(popupWc).toBe(electronPopupWc);
    expect(fakes.webContentsViewInstances.at(-1)?.webContents).toBe(electronPopupWc);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.getStatus().isInspecting).toBe(false);
    expect(firstWc?.debugger.isAttached()).toBe(false);
    await popupWc?.loadURL("https://accounts.google.com/gsi/select");

    expect(service.getStatus().tabs).toHaveLength(2);
    expect(service.getStatus().activeTabId).not.toBe(firstTabId);
    expect(service.getStatus().tabs.at(-1)).toMatchObject({
      url: "https://accounts.google.com/gsi/select",
      ownerLaneId: null,
      ownerChatSessionId: null,
    });
    expect(fakes.webContentsViewInstances.at(-1)?.webPreferences).toBeUndefined();
    expect(fakes.webContentsViewInstances.at(-1)?.backgroundColor).toBe("#ffffff");

    const openEvent = collector.events.findLast((event) => event.type === "open-request");
    expect(openEvent).toMatchObject({
      type: "open-request",
      url: "https://accounts.google.com/gsi/select",
      tabId: service.getStatus().activeTabId,
    });
  });

  it("loads deferred background popups without stealing focus", async () => {
    fakes.setSendCommand(async (method) => {
      switch (method) {
        case "DOM.getNodeForLocation":
          return { backendNodeId: 42 };
        case "DOM.resolveNode":
          return { object: { objectId: "background-popup-selection" } };
        case "Runtime.callFunctionOn":
          return {
            result: {
              value: {
                tagName: "button",
                selector: "button#keep-selected",
                testId: null,
                frame: { x: 0, y: 0, width: 10, height: 10 },
                pixelRatio: 1,
                url: "https://example.test/",
                title: "test",
                metadata: { viewport: { width: 100, height: 100 } },
              },
            },
          };
        default:
          return {};
      }
    });
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({
      url: "https://example.test",
      activate: true,
    });
    const firstTabId = service.getStatus().activeTabId;
    const firstWc = fakes.webContentsInstances[0];
    await service.selectPoint({ x: 5, y: 5, includeScreenshot: false });
    expect(service.getStatus().hasSelection).toBe(true);
    collector.events.length = 0;

    const response = firstWc?.openWindow("https://example.test/background", {
      disposition: "background-tab",
    });
    const popupWc = response?.createWindow?.({});

    expect(response?.action).toBe("allow");
    expect(popupWc).toBe(fakes.webContentsInstances.at(-1));
    expect(popupWc?.loadURLCalls).toEqual([{
      url: "https://example.test/background",
      options: undefined,
    }]);
    expect(service.getStatus()).toMatchObject({
      activeTabId: firstTabId,
      url: "https://example.test/",
      hasSelection: true,
    });
    expect(service.getStatus().tabs).toHaveLength(2);
    expect(service.getStatus().tabs.at(-1)?.url).toBe("https://example.test/background");
    expect(collector.events.some((event) => event.type === "open-request")).toBe(false);
    expect(collector.events.some((event) => event.type === "selection-cleared")).toBe(false);
    expect(fakes.webContentsViewInstances.at(-1)?.webPreferences).toMatchObject({
      partition: service.getStatus().partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    });
  });

  /**
   * A service in "Chats I approve" whose open prompts are answered with
   * whatever `answer.next` holds when they appear.
   */
  function createChatApprovingService() {
    const answer: { next: "chat" | "block" } = { next: "chat" };
    const asked: string[] = [];
    let service: ReturnType<typeof createBuiltInBrowserService> | null = null;
    service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      agentAccessInitialMode: "chats",
      onAgentAccessChange: (snapshot) => {
        for (const prompt of snapshot.prompts) {
          if (asked.includes(prompt.id)) continue;
          asked.push(prompt.id);
          const reply = answer.next;
          queueMicrotask(() => service?.answerAgentAccessPrompt(prompt.id, reply));
        }
      },
    });
    return { service, answer, asked };
  }

  it("blocks agent-triggered popups once the chat is no longer allowed", async () => {
    const { service } = createChatApprovingService();
    await service.createTab({
      url: "https://example.test",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    service.revokeAgentAccess({ kind: "chat", chatSessionId: "chat-1" });

    const response = fakes.webContentsInstances[0]?.openWindow(
      "https://accounts.google.com/gsi/select",
    );

    expect(response?.action).toBe("deny");
    expect(collector.events.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringContaining("has not allowed this agent to use the DAEX browser"),
    });
  });

  it("asks once per chat before an agent navigates, and keeps the tab leased to it", async () => {
    const { service, asked } = createChatApprovingService();

    await service.navigate({
      url: "https://github.com/settings/tokens",
      newTab: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const tabId = service.getStatus().activeTabId ?? "";
    expect(asked).toHaveLength(1);
    expect(service.getStatus({ tabId, laneId: "lane-1", chatSessionId: "chat-1" }).url)
      .toBe("https://github.com/settings/tokens");
    expect(() => service.getStatus({ tabId, laneId: "lane-2", chatSessionId: "chat-2" }))
      .toThrow(/held by chat chat-1/);
  });

  it("moves a tab lease to the receiving chat or drops it for a new chat", async () => {
    const { service } = createChatApprovingService();
    await service.navigate({
      url: "https://attach.test",
      activate: true,
      newTab: true,
      laneId: "lane-1",
      chatSessionId: "chat-old",
    });
    const tabId = service.getStatus().activeTabId ?? "";

    service.handTabToChat({ tabId, laneId: "lane-2", chatSessionId: "chat-new" });
    expect(service.getStatus()).toMatchObject({
      activeTabId: tabId,
      ownerLaneId: "lane-2",
      ownerChatSessionId: "chat-new",
    });

    service.handTabToChat({ tabId, chatSessionId: null });
    expect(service.getStatus().ownerChatSessionId).toBeNull();
  });

  it("holds and then blocks an agent-triggered redirect once the chat is no longer allowed", async () => {
    const { service, answer, asked } = createChatApprovingService();
    await service.createTab({
      url: "http://localhost:5173",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const tabId = service.getStatus().activeTabId ?? "";
    await service.click({
      tabId,
      x: 10,
      y: 20,
      laneId: "lane-1",
      chatSessionId: "chat-1",
      observe: false,
    });
    service.revokeAgentAccess({ kind: "chat", chatSessionId: "chat-1" });
    answer.next = "block";

    const wc = fakes.webContentsInstances[0];
    const loadCountBeforeRedirect = wc?.loadURLCalls.length ?? 0;
    const redirectEvent = { preventDefault: vi.fn() };
    wc?.emit("will-redirect", redirectEvent, "https://console.aws.amazon.com/");
    expect(redirectEvent.preventDefault).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(wc?.getURL()).toBe("http://localhost:5173/");
    expect(wc?.loadURLCalls).toHaveLength(loadCountBeforeRedirect);
    await vi.waitFor(() => expect(collector.events.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringContaining("Blocked agent-triggered redirect"),
    }));
  });

  it("keeps delayed agent redirects and popups behind the approval boundary", async () => {
    const realDateNow = Date.now.bind(Date);
    let dateNow: { mockRestore(): void } | null = null;
    try {
      const { service, answer, asked } = createChatApprovingService();
      await service.createTab({
        url: "http://localhost:5173",
        activate: true,
        laneId: "lane-1",
        chatSessionId: "chat-1",
      });
      const tabId = service.getStatus().activeTabId ?? "";
      await service.click({
        tabId,
        x: 10,
        y: 20,
        laneId: "lane-1",
        chatSessionId: "chat-1",
        observe: false,
      });
      service.revokeAgentAccess({ kind: "chat", chatSessionId: "chat-1" });
      answer.next = "block";
      dateNow = vi.spyOn(Date, "now").mockImplementation(() => realDateNow() + 60_000);

      expect(fakes.webContentsInstances[0]?.openWindow("https://accounts.google.com/gsi/select")?.action)
        .toBe("deny");
      const redirectEvent = { preventDefault: vi.fn() };
      fakes.webContentsInstances[0]?.emit(
        "will-redirect",
        redirectEvent,
        "https://console.aws.amazon.com/",
      );

      expect(redirectEvent.preventDefault).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(asked).toHaveLength(2));
    } finally {
      dateNow?.mockRestore();
    }
  });

  it("clears the persistent agent navigation guard on explicit human navigation", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const agentStatus = await service.createTab({
      url: "http://localhost:5173",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const tabId = agentStatus.activeTabId ?? "";
    await service.click({
      tabId,
      x: 10,
      y: 20,
      laneId: "lane-1",
      chatSessionId: "chat-1",
      observe: false,
    });

    await service.navigate({ tabId, url: "http://localhost:5174/human" });

    expect(service.getStatus()).toMatchObject({
      ownerLaneId: null,
      ownerChatSessionId: null,
      ownerLeaseExpiresAt: null,
    });
    expect(service.getStatus().tabs.find((tab) => tab.id === tabId)?.groupLaneId).toBe("lane-1");
    const popup = fakes.webContentsInstances[0]?.openWindow("https://example.test/human-popup");
    expect(popup?.action).toBe("allow");
  });

  it("assigns ADE browser downloads to the user's Downloads folder", async () => {
    const logger = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const service = createBuiltInBrowserService({ getLogger: () => logger, onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });
    const doneHandlers: Array<(_event: unknown, state: "completed" | "cancelled" | "interrupted") => void> = [];
    const item = {
      getFilename: vi.fn(() => "report?:final.zip"),
      getURL: vi.fn(() => "https://example.test/report.zip?token=secret"),
      setSavePath: vi.fn(),
      once: vi.fn((event: "done", handler: (_event: unknown, state: "completed" | "cancelled" | "interrupted") => void) => {
        if (event === "done") doneHandlers.push(handler);
      }),
    };

    const event = fakes.dispatchWillDownload(item);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(item.setSavePath).toHaveBeenCalledWith(path.join("/Users/test/Downloads", "report__final.zip"));
    expect(item.once).toHaveBeenCalledWith("done", expect.any(Function));

    doneHandlers[0]?.({}, "completed");

    const tab = service.getStatus().tabs[0];
    expect(tab?.id).toEqual(expect.any(String));
    expect(collector.events.at(-1)).toMatchObject({ type: "status" });
    expect(logger.info).toHaveBeenCalledWith("built_in_browser.download_started", expect.objectContaining({
      fileName: "report__final.zip",
      tabId: tab?.id,
      urlOrigin: "https://example.test",
    }));
    const logPayload = JSON.stringify(logger.info.mock.calls);
    expect(logPayload).not.toContain("token=secret");
    expect(logPayload).not.toContain("/Users/test/Downloads");
  });

  it("uses a unique filename when a browser download would overwrite an existing file", async () => {
    const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-download-"));
    try {
      fs.writeFileSync(path.join(downloadDir, "report.zip"), "");
      fs.writeFileSync(path.join(downloadDir, "report (1).zip"), "");
      fakes.appGetPath.mockImplementationOnce(() => downloadDir);
      const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
      await service.createTab({ url: "https://example.test", activate: true });
      const doneHandlers: Array<(_event: unknown, state: "completed" | "cancelled" | "interrupted") => void> = [];
      const item = {
        getFilename: vi.fn(() => "report.zip"),
        getURL: vi.fn(() => "https://example.test/report.zip"),
        setSavePath: vi.fn(),
        once: vi.fn((event: "done", handler: (_event: unknown, state: "completed" | "cancelled" | "interrupted") => void) => {
          if (event === "done") doneHandlers.push(handler);
        }),
      };

      fakes.dispatchWillDownload(item);

      expect(item.setSavePath).toHaveBeenCalledWith(path.join(downloadDir, "report (2).zip"));
      doneHandlers[0]?.({}, "completed");
    } finally {
      fs.rmSync(downloadDir, { recursive: true, force: true });
    }
  });

  it("reserves in-flight browser download filenames until the download completes", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });
    const doneHandlers: Array<Array<(_event: unknown, state: "completed" | "cancelled" | "interrupted") => void>> = [];
    const itemFor = (index: number) => {
      doneHandlers[index] = [];
      return {
        getFilename: vi.fn(() => "report.zip"),
        getURL: vi.fn(() => "https://example.test/report.zip"),
        setSavePath: vi.fn(),
        once: vi.fn((event: "done", handler: (_event: unknown, state: "completed" | "cancelled" | "interrupted") => void) => {
          if (event === "done") doneHandlers[index]?.push(handler);
        }),
      };
    };

    const first = itemFor(0);
    const second = itemFor(1);
    const third = itemFor(2);

    fakes.dispatchWillDownload(first);
    fakes.dispatchWillDownload(second);

    expect(first.setSavePath).toHaveBeenCalledWith(path.join("/Users/test/Downloads", "report.zip"));
    expect(second.setSavePath).toHaveBeenCalledWith(path.join("/Users/test/Downloads", "report (1).zip"));

    doneHandlers[0]?.[0]?.({}, "completed");
    fakes.dispatchWillDownload(third);

    expect(third.setSavePath).toHaveBeenCalledWith(path.join("/Users/test/Downloads", "report.zip"));
    doneHandlers[1]?.[0]?.({}, "completed");
    doneHandlers[2]?.[0]?.({}, "completed");
  });

  it("reserves in-flight browser download filenames across project tab collections", async () => {
    const projectRootByWindow = new Map<number, string>();
    const service = createBuiltInBrowserService({
      getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      onEvent: collector.onEvent,
    });
    const winA = fakeBrowserWindow();
    const winB = fakeBrowserWindow();
    projectRootByWindow.set(winA.id, "/Users/ade/project-alpha");
    projectRootByWindow.set(winB.id, "/Users/ade/project-beta");
    const browserWinA = winA as unknown as Parameters<typeof service.attachToWindow>[0];
    const browserWinB = winB as unknown as Parameters<typeof service.attachToWindow>[0];
    service.attachToWindow(browserWinA);
    service.attachToWindow(browserWinB);
    await service.createTab({ url: "https://alpha.example.test", activate: true }, browserWinA);
    await service.createTab({ url: "https://beta.example.test", activate: true }, browserWinB);
    const doneHandlers: Array<Array<(_event: unknown, state: "completed" | "cancelled" | "interrupted") => void>> = [];
    const itemFor = (index: number) => {
      doneHandlers[index] = [];
      return {
        getFilename: vi.fn(() => "report.zip"),
        getURL: vi.fn(() => "https://example.test/report.zip"),
        setSavePath: vi.fn(),
        once: vi.fn((event: "done", handler: (_event: unknown, state: "completed" | "cancelled" | "interrupted") => void) => {
          if (event === "done") doneHandlers[index]?.push(handler);
        }),
      };
    };
    const first = itemFor(0);
    const second = itemFor(1);

    fakes.dispatchWillDownload(first, fakes.webContentsInstances[0] ?? null);
    fakes.dispatchWillDownload(second, fakes.webContentsInstances[1] ?? null);

    expect(first.setSavePath).toHaveBeenCalledWith(path.join("/Users/test/Downloads", "report.zip"));
    expect(second.setSavePath).toHaveBeenCalledWith(path.join("/Users/test/Downloads", "report (1).zip"));

    doneHandlers[0]?.[0]?.({}, "completed");
    doneHandlers[1]?.[0]?.({}, "completed");
  });

  it("treats in-flight download reservations as case-insensitive on case-insensitive platforms", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });
    const doneHandlers: Array<Array<(_event: unknown, state: "completed" | "cancelled" | "interrupted") => void>> = [];
    const itemFor = (index: number, filename: string) => {
      doneHandlers[index] = [];
      return {
        getFilename: vi.fn(() => filename),
        getURL: vi.fn(() => `https://example.test/${filename}`),
        setSavePath: vi.fn(),
        once: vi.fn((event: "done", handler: (_event: unknown, state: "completed" | "cancelled" | "interrupted") => void) => {
          if (event === "done") doneHandlers[index]?.push(handler);
        }),
      };
    };
    const first = itemFor(0, "Report.zip");
    const second = itemFor(1, "report.zip");

    fakes.dispatchWillDownload(first);
    fakes.dispatchWillDownload(second);

    expect(first.setSavePath).toHaveBeenCalledWith(path.join("/Users/test/Downloads", "Report.zip"));
    const expectedSecondPath = process.platform === "darwin" || process.platform === "win32"
      ? path.join("/Users/test/Downloads", "report (1).zip")
      : path.join("/Users/test/Downloads", "report.zip");
    expect(second.setSavePath).toHaveBeenCalledWith(expectedSecondPath);

    doneHandlers[0]?.[0]?.({}, "completed");
    doneHandlers[1]?.[0]?.({}, "completed");
  });

  it("blocks a download that cannot be mapped to a managed browser tab", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });
    const managedWebContents = fakes.webContentsInstances[0];
    const unmanagedWebContents = { session: managedWebContents?.session ?? null } as typeof managedWebContents;
    const item = {
      getFilename: vi.fn(() => "report.zip"),
      getURL: vi.fn(() => "https://example.test/report.zip"),
      setSavePath: vi.fn(),
      once: vi.fn(),
    };

    const event = fakes.dispatchWillDownload(item, unmanagedWebContents);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(item.setSavePath).not.toHaveBeenCalled();
    expect(collector.events.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringContaining("unmanaged webContents"),
    });
  });

  it("cancels a download when no unique filename is available", async () => {
    const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-download-full-"));
    try {
      fs.writeFileSync(path.join(downloadDir, "report.zip"), "");
      for (let index = 1; index < 1_000; index += 1) {
        fs.writeFileSync(path.join(downloadDir, `report (${index}).zip`), "");
      }
      fakes.appGetPath.mockImplementationOnce(() => downloadDir);
      const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
      await service.createTab({ url: "https://example.test", activate: true });
      const item = {
        getFilename: vi.fn(() => "report.zip"),
        getURL: vi.fn(() => "https://example.test/report.zip"),
        setSavePath: vi.fn(),
        once: vi.fn(),
      };

      const event = fakes.dispatchWillDownload(item);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(item.setSavePath).not.toHaveBeenCalled();
      expect(collector.events.at(-1)).toMatchObject({
        type: "error",
        message: expect.stringContaining("Could not find an unused download filename"),
      });
    } finally {
      fs.rmSync(downloadDir, { recursive: true, force: true });
    }
  });

  it("cancels a download instead of letting setup errors escape the session handler", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });
    fakes.appGetPath.mockImplementationOnce(() => {
      throw new Error("Downloads folder unavailable");
    });
    const item = {
      getFilename: vi.fn(() => "report.zip"),
      getURL: vi.fn(() => "https://example.test/report.zip"),
      setSavePath: vi.fn(),
      once: vi.fn(),
    };

    const event = fakes.dispatchWillDownload(item);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(item.setSavePath).not.toHaveBeenCalled();
    expect(collector.events.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringContaining("Could not start DAEX browser download"),
    });
  });

  it("removes the browser download listener when the window service is disposed", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true });
    expect(fakes.sessionEventHandlers.some((entry) => entry.event === "will-download")).toBe(true);

    service.dispose();

    expect(fakes.sessionEventHandlers.some((entry) => entry.event === "will-download")).toBe(false);
  });

  it("emits an open request so the Work sidebar can reveal the browser panel", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://example.test", activate: true, openPanel: true });

    const openEvent = collector.events.find((event) => event.type === "open-request");
    expect(openEvent).toMatchObject({
      type: "open-request",
      url: "https://example.test/",
      tabId: service.getStatus().activeTabId,
    });
  });

  it("tracks explicit lane claims instead of inferring Browser ownership from the visible sidebar", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    expect(service.getStatus()).toMatchObject({
      ownerLaneId: null,
      ownerChatSessionId: null,
      ownerClaimedAt: null,
    });

    await service.createTab({
      url: "https://example.test",
      activate: true,
      openPanel: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });

    const status = service.getStatus();
    expect(status.ownerLaneId).toBe("lane-1");
    expect(status.ownerChatSessionId).toBe("chat-1");
    expect(status.ownerClaimedAt).toEqual(expect.any(String));
    expect(status.tabs[0]).toMatchObject({
      ownerLaneId: "lane-1",
      ownerChatSessionId: "chat-1",
      ownerClaimedAt: expect.any(String),
    });
    const openEvent = collector.events.findLast((event) => event.type === "open-request");
    expect(openEvent).toMatchObject({
      type: "open-request",
      status: {
        ownerLaneId: "lane-1",
        ownerChatSessionId: "chat-1",
      },
    });
  });

  it("tracks browser ownership per tab and keeps the active owner as a compatibility alias", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.createTab({
      url: "http://localhost:4201/first",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const firstTabId = service.getStatus().activeTabId;

    await service.createTab({
      url: "http://localhost:4202/second",
      activate: true,
      laneId: "lane-2",
      chatSessionId: "chat-2",
    });
    const secondTabId = service.getStatus().activeTabId;

    expect(firstTabId).toEqual(expect.any(String));
    expect(secondTabId).toEqual(expect.any(String));
    expect(secondTabId).not.toBe(firstTabId);

    let status = service.getStatus();
    expect(status.ownerLaneId).toBe("lane-2");
    expect(status.tabs.find((tab) => tab.id === firstTabId)).toMatchObject({
      ownerLaneId: "lane-1",
      ownerChatSessionId: "chat-1",
    });
    expect(status.tabs.find((tab) => tab.id === secondTabId)).toMatchObject({
      ownerLaneId: "lane-2",
      ownerChatSessionId: "chat-2",
    });

    service.claim({ tabId: firstTabId, laneId: "lane-3", chatSessionId: "chat-3", force: true });
    status = service.getStatus();
    expect(status.activeTabId).toBe(secondTabId);
    expect(status.ownerLaneId).toBe("lane-2");
    expect(status.tabs.find((tab) => tab.id === firstTabId)).toMatchObject({
      ownerLaneId: "lane-3",
      ownerChatSessionId: "chat-3",
    });

    await service.switchTab({ tabId: firstTabId ?? "" });
    status = service.getStatus();
    expect(status.activeTabId).toBe(firstTabId);
    expect(status.ownerLaneId).toBe("lane-3");
    expect(status.ownerChatSessionId).toBe("chat-3");
  });

  describe("isolated sign-ins", () => {
    /** The partition the most recently created tab view was given. */
    const newestPartition = (): string | undefined => (
      fakes.webContentsViewInstances.at(-1)?.webPreferences as { partition?: string } | undefined
    )?.partition;
    const chat = (chatSessionId: string) => ({ laneId: "lane-1", chatSessionId });

    it("gives each chat and profile its own in-memory sign-in, apart from the user's", async () => {
      const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
      const open = async (input: Record<string, unknown>) => {
        const status = await service.navigate({ url: "https://app.test/login", newTab: true, ...input });
        return { tabId: status.targetTabId, partition: newestPartition() };
      };

      const shared = await open({});
      const viewer = await open({ profile: "viewer", ...chat("chat-1") });
      const viewerAgain = await open({ profile: "viewer", ...chat("chat-1") });
      const owner = await open({ profile: "owner", ...chat("chat-1") });
      const otherChatViewer = await open({ profile: "viewer", ...chat("chat-2") });
      const unnamed = await open({ isolated: true, ...chat("chat-1") });

      expect(shared.partition).toBe("persist:ade-browser");
      const isolated = [viewer, owner, otherChatViewer, unnamed].map((entry) => entry.partition);
      expect(isolated.every((partition) => partition && !partition.startsWith("persist:"))).toBe(true);
      expect(new Set(isolated).size).toBe(4);
      expect(viewerAgain.partition).toBe(viewer.partition);
      const profileOf = (tabId: string | null | undefined) => (
        service.getStatus().tabs.find((tab) => tab.id === tabId)?.isolatedProfile ?? null
      );
      expect([shared, viewer, owner, otherChatViewer, unnamed].map((entry) => profileOf(entry.tabId)))
        .toEqual([null, "viewer", "owner", "viewer", "default"]);
    });

    it("reuses only a tab in the sign-in the open asked for", async () => {
      const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
      const reuse = (input: Record<string, unknown>) => service.navigate({
        url: "https://app.test/",
        reuseOwnedTab: true,
        ...chat("chat-1"),
        ...input,
      });

      const viewer = await reuse({ profile: "viewer" });
      const shared = await reuse({});
      expect(shared.targetTabCreated).toBe(true);
      expect(shared.targetTabId).not.toBe(viewer.targetTabId);

      const viewerAgain = await reuse({ profile: "viewer" });
      expect(viewerAgain).toMatchObject({ targetTabId: viewer.targetTabId, targetTabCreated: false });
      const sharedAgain = await reuse({});
      expect(sharedAgain).toMatchObject({ targetTabId: shared.targetTabId, targetTabCreated: false });

      await expect(service.navigate({
        url: "https://app.test/",
        tabId: shared.targetTabId,
        profile: "viewer",
        ...chat("chat-1"),
      })).rejects.toThrow(/not in the isolated profile "viewer"/);
      expect(service.getStatus().tabs).toHaveLength(2);
    });

    it.each([
      ["a space", "bad name"],
      ["a path", "../viewer"],
      ["41 characters", "a".repeat(41)],
      ["punctuation", "viewer!"],
    ])("refuses a profile name with %s before opening anything", async (_label, profile) => {
      const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
      await expect(service.createTab({ url: "https://app.test/", profile, ...chat("chat-1") }))
        .rejects.toThrow(/profile name/);
      await expect(service.navigate({ url: "https://app.test/", profile, ...chat("chat-1") }))
        .rejects.toThrow(/profile name/);
      expect(service.getStatus().tabs).toHaveLength(0);
      expect(fakes.webContentsViewInstances).toHaveLength(0);
    });

    it("wipes a sign-in when its last tab closes, and a new tab waits for the wipe", async () => {
      const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
      const first = await service.navigate({ url: "https://app.test/", newTab: true, profile: "viewer", ...chat("chat-1") });
      const partition = newestPartition();
      const second = await service.navigate({ url: "https://app.test/", newTab: true, profile: "viewer", ...chat("chat-1") });

      await service.closeTab({ tabId: first.targetTabId ?? "" });
      expect(fakes.clearStorageData).not.toHaveBeenCalled();

      const wipe = createDeferred<void>();
      fakes.clearStorageData.mockReturnValueOnce(wipe.promise);
      await service.closeTab({ tabId: second.targetTabId ?? "" });
      expect(fakes.clearStorageData).toHaveBeenCalledWith(partition);

      const viewsBefore = fakes.webContentsViewInstances.length;
      let reopened = false;
      const reopen = service
        .navigate({ url: "https://app.test/", newTab: true, profile: "viewer", ...chat("chat-1") })
        .then((status) => { reopened = true; return status; });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(reopened).toBe(false);
      expect(fakes.webContentsViewInstances).toHaveLength(viewsBefore);

      wipe.resolve();
      await reopen;
      expect(newestPartition()).toBe(partition);
    });

    it("opens a popup in its opener's sign-in", async () => {
      const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
      await service.navigate({ url: "https://app.test/", newTab: true, profile: "viewer", ...chat("chat-1") });
      const partition = newestPartition();
      const opener = fakes.webContentsInstances.at(-1);

      const response = opener?.openWindow("https://app.test/share");
      expect(response?.action).toBe("allow");
      response?.createWindow?.({});

      expect(newestPartition()).toBe(partition);
      expect(service.getStatus().tabs.at(-1)?.isolatedProfile).toBe("viewer");
    });
  });

  it("reuses the current chat's owned tab for agent browser opens", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.createTab({
      url: "https://first.test",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const firstTabId = service.getStatus().activeTabId;

    await service.createTab({
      url: "https://second.test",
      activate: true,
      laneId: "lane-2",
      chatSessionId: "chat-2",
    });
    const secondTabId = service.getStatus().activeTabId;

    let status = await service.navigate({
      url: "https://reused.test",
      laneId: "lane-1",
      chatSessionId: "chat-1",
      reuseOwnedTab: true,
      openPanel: true,
    });

    expect(status.tabs).toHaveLength(2);
    expect(status.activeTabId).toBe(firstTabId);
    expect(status.url).toBe("https://reused.test/");
    expect(status.tabs.find((tab) => tab.id === firstTabId)).toMatchObject({
      url: "https://reused.test/",
      ownerLaneId: "lane-1",
      ownerChatSessionId: "chat-1",
    });
    // The other chat's tab is listed, marked as held, and was not reused.
    expect(status.tabs.find((tab) => tab.id === secondTabId)).toMatchObject({
      url: "https://second.test/",
      heldByOtherChat: true,
    });

    status = await service.navigate({
      url: "https://fresh.test",
      laneId: "lane-3",
      chatSessionId: "chat-3",
      reuseOwnedTab: true,
    });

    expect(status.tabs).toHaveLength(3);
    expect(status.url).toBe("https://fresh.test/");
    expect(status.tabs.at(-1)).toMatchObject({
      url: "https://fresh.test/",
      ownerLaneId: "lane-3",
      ownerChatSessionId: "chat-3",
    });
    expect(service.getStatus().tabs).toHaveLength(3);
  });

  // An agent with no tab of its own must name one. Falling back to the tab in
  // front ran its reads and clicks in the user's page and claimed it.
  it("refuses a chat's command with no tab named when the chat owns no tab", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://mail.example", activate: true });
    const usersTabId = service.getStatus().activeTabId ?? "";
    const agent = { laneId: "lane-1", chatSessionId: "chat-1" };

    await expect(service.reload(agent)).rejects.toThrow(/This chat has no browser tab here/);
    expect(() => service.getTrace(agent)).toThrow(/This chat has no browser tab here/);
    // Asking to use the browser does not claim the tab in front either.
    await service.requestOriginAccess(agent);
    expect(service.getStatus().tabs.find((tab) => tab.id === usersTabId)).toMatchObject({
      ownerChatSessionId: null,
      ownerLaneId: null,
    });

    // With a tab of its own, the same command runs there, not in the user's.
    const own = await service.createTab({ url: "https://own.example", activate: false, ...agent });
    await service.reload(agent);
    expect(service.getTrace(agent).tabId).toBe(own.targetTabId);
    expect(service.getStatus().activeTabId).toBe(usersTabId);
  });

  it("does not reuse a same-lane tab owned by another chat when chat identity is missing", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.createTab({
      url: "https://chat-owned.test",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const firstTabId = service.getStatus().activeTabId;

    const status = await service.navigate({
      url: "https://lane-only.test",
      laneId: "lane-1",
      reuseOwnedTab: true,
    });

    // A lane-only caller sees its lane's chat-owned tab (so it can tell why the
    // browser is full) but must not reuse it: the open landed in a new tab.
    expect(status.tabs).toHaveLength(2);
    expect(status.activeTabId).not.toBe(firstTabId);
    expect(status.tabs.find((tab) => tab.id === firstTabId)).toMatchObject({
      url: "https://chat-owned.test/",
      ownerChatSessionId: "chat-1",
    });
    expect(service.getStatus().tabs.find((tab) => tab.id === firstTabId)).toMatchObject({
      url: "https://chat-owned.test/",
      ownerChatSessionId: "chat-1",
    });
    expect(status.tabs.at(-1)).toMatchObject({
      url: "https://lane-only.test/",
      ownerLaneId: "lane-1",
      ownerChatSessionId: null,
    });
  });

  it("navigates and drives an owned browser tab in the background", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.createTab({
      url: "https://owned.test",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const ownedTabId = service.getStatus().activeTabId;

    await service.createTab({
      url: "https://visible.test",
      activate: true,
      laneId: "lane-2",
      chatSessionId: "chat-2",
    });
    const visibleTabId = service.getStatus().activeTabId;

    let status = await service.navigate({
      url: "https://background.test",
      laneId: "lane-1",
      chatSessionId: "chat-1",
      reuseOwnedTab: true,
      activate: false,
      openPanel: false,
    });

    expect(status.tabs).toHaveLength(2);
    expect(status.activeTabId).toBeNull();
    expect(status.tabs.find((tab) => tab.id === ownedTabId)).toMatchObject({
      url: "https://background.test/",
      ownerLaneId: "lane-1",
      ownerChatSessionId: "chat-1",
    });

    const clickResult = await service.click({
      x: 10,
      y: 20,
      laneId: "lane-1",
      chatSessionId: "chat-1",
      observe: false,
    });
    const screenshot = await service.captureScreenshot({
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });

    status = service.getStatus();
    expect(status.activeTabId).toBe(visibleTabId);
    expect(clickResult.trace).toMatchObject({
      tabId: ownedTabId,
      status: "ok",
    });
    expect(screenshot).toMatchObject({
      width: 320,
      height: 180,
    });
  });

  it("captures a non-active tab by id without switching the visible tab", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.createTab({ url: "https://first.test", activate: true, laneId: "lane-1" });
    const firstTabId = service.getStatus().activeTabId;
    await service.createTab({ url: "https://second.test", activate: true, laneId: "lane-2" });
    const activeBeforeCapture = service.getStatus().activeTabId;

    const screenshot = await service.captureScreenshot({ tabId: firstTabId });

    expect(screenshot).toMatchObject({
      width: 320,
      height: 180,
      dataUrl: "data:image/png;base64,dGVzdA==",
    });
    expect(service.getStatus().activeTabId).toBe(activeBeforeCapture);
  });

  it("starts, lists, ends, and cleans up browser sessions", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.createTab({ url: "https://session.test", activate: true, laneId: "lane-1", chatSessionId: "chat-1" });
    const tabId = service.getStatus().activeTabId ?? "";

    const started = service.startSession({ tabId, laneId: "lane-1", chatSessionId: "chat-1" });
    expect(started.session).toMatchObject({
      id: expect.stringMatching(/^bs-/),
      tabId,
      ownerLaneId: "lane-1",
      ownerChatSessionId: "chat-1",
      endedAt: null,
      lastObservationId: null,
      lastTraceEntryId: null,
    });
    expect(service.listSessions().sessions.map((entry) => entry.id)).toEqual([started.session.id]);

    const ended = service.endSession({ sessionId: started.session.id });
    expect(ended.session.endedAt).toEqual(expect.any(String));
    expect(service.listSessions().sessions).toEqual([]);
    expect(service.listSessions({ includeEnded: true }).sessions.map((entry) => entry.id)).toEqual([started.session.id]);

    const restarted = service.startSession({ tabId, laneId: "lane-1", chatSessionId: "chat-1" });
    await service.closeTab({ tabId, laneId: "lane-1", chatSessionId: "chat-1" });
    expect(service.listSessions({ includeEnded: true }).sessions.find((entry) => entry.id === restarted.session.id)?.endedAt).toEqual(expect.any(String));
  });

  it("writes scratch observations and prunes them to the requested keep count", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-observe-"));
    try {
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, projectRoot);
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://observe.test", activate: true, laneId: "lane-1" }, browserWin);

      let observation = await service.observe({ keepCount: 3 }, browserWin);
      for (let index = 0; index < 4; index += 1) {
        observation = await service.observe({ keepCount: 3 }, browserWin);
      }

      expect(fs.existsSync(observation.filePath!)).toBe(true);
      expect(observation.relativePath).toMatch(/^\.daex\/cache\/browser-observations\//);
      expect(observation.cleanup.keepCount).toBe(3);
      expect(observation.cleanup.keptCount).toBe(3);
      expect(observation.cleanup.deletedCount).toBe(1);
      const observationDir = path.dirname(observation.filePath!);
      expect(fs.readdirSync(observationDir).filter((entry) => entry.endsWith(".png"))).toHaveLength(3);
      expect(fs.readdirSync(observationDir).filter((entry) => entry.endsWith(".json"))).toHaveLength(3);
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("stores default action observations for personal tabs in machine-local scratch space", async () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-personal-observe-"));
    try {
      fakes.appIsReady.mockReturnValue(true);
      fakes.appGetPath.mockImplementation((name: string) => (
        name === "downloads" ? "/Users/test/Downloads" : userDataPath
      ));
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, "/Users/ade/project-alpha");
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({
        tabCollection: "personal",
        url: "http://localhost:5173/personal",
        activate: true,
        chatSessionId: "chat-personal",
      }, browserWin);

      const result = await service.click({
        tabCollection: "personal",
        x: 10,
        y: 20,
        waitAfterMs: 0,
        chatSessionId: "chat-personal",
      }, browserWin);

      const observation = result.observation;
      expect(observation).not.toBeNull();
      expect(observation?.filePath?.startsWith(path.join(userDataPath, "browser-observations", "personal")))
        .toBe(true);
      expect(observation?.relativePath).toMatch(/^personal\//);
      expect(fs.existsSync(observation?.filePath ?? "")).toBe(true);
      service.dispose();
    } finally {
      fs.rmSync(userDataPath, { recursive: true, force: true });
    }
  });

  it("targets a non-active tab through a browser session id", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-session-"));
    try {
      const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
      fakes.setSendCommand(async (method, params) => {
        commands.push({ method, params });
        return {};
      });
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, projectRoot);
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://first-session.test", activate: true, laneId: "lane-1" }, browserWin);
      const firstTabId = service.getStatus(browserWin).activeTabId ?? "";
      const started = service.startSession({ tabId: firstTabId, laneId: "lane-1" }, browserWin);
      await service.createTab({ url: "https://second-session.test", activate: true, laneId: "lane-2" }, browserWin);
      const activeBeforeAction = service.getStatus(browserWin).activeTabId;

      const clickResult = await service.click({ sessionId: started.session.id, x: 10, y: 20, laneId: "lane-1", observe: false }, browserWin);
      const observation = await service.observe({ sessionId: started.session.id, includeDom: false }, browserWin);
      const session = service.listSessions().sessions.find((entry) => entry.id === started.session.id);

      expect(service.getStatus(browserWin).activeTabId).toBe(activeBeforeAction);
      expect(clickResult).toMatchObject({
        ok: true,
        session: {
          id: started.session.id,
          tabId: firstTabId,
          lastTraceEntryId: clickResult.trace?.id,
        },
        trace: {
          tabId: firstTabId,
          sessionId: started.session.id,
        },
      });
      expect(observation).toMatchObject({
        tabId: firstTabId,
        sessionId: started.session.id,
      });
      expect(session).toMatchObject({
        id: started.session.id,
        lastObservationId: observation.id,
        lastTraceEntryId: clickResult.trace?.id,
      });
      expect(service.getTrace({ sessionId: started.session.id })).toMatchObject({
        sessionId: started.session.id,
        entries: [
          expect.objectContaining({
            id: clickResult.trace?.id,
            sessionId: started.session.id,
          }),
        ],
      });
      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          method: "Input.dispatchMouseEvent",
          params: expect.objectContaining({ type: "mousePressed", x: 10, y: 20 }),
        }),
      ]));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("adds a DOM element snapshot to observations and can click a located element", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-dom-"));
    try {
      const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
      fakes.setSendCommand(async (method, params) => {
        commands.push({ method, params });
        if (method === "Runtime.evaluate") {
          return {
            result: {
              value: {
                snapshot: {
                  url: "https://dom.test",
                  title: "DOM test",
                  capturedAt: "2026-01-01T00:00:00.000Z",
                  viewport: { x: 0, y: 0, width: 320, height: 180 },
                  scroll: { x: 0, y: 0 },
                  elementCount: 1,
                  elements: [
                    {
                      index: 1,
                      tagName: "button",
                      role: null,
                      label: "Save",
                      text: "Save",
                      value: null,
                      placeholder: null,
                      selector: "button#save",
                      testId: "save-button",
                      href: null,
                      disabled: false,
                      frame: { x: 40, y: 50, width: 80, height: 30 },
                      center: { x: 80, y: 65 },
                    },
                  ],
                },
                target: {
                  index: 0,
                  tagName: "button",
                  role: null,
                  label: "Save",
                  text: "Save",
                  value: null,
                  placeholder: null,
                  selector: "button#save",
                  testId: "save-button",
                  href: null,
                  disabled: false,
                  frame: { x: 40, y: 50, width: 80, height: 30 },
                  center: { x: 80, y: 65 },
                },
              },
            },
          };
        }
        return {};
      });
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, projectRoot);
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://dom.test", activate: true }, browserWin);
      const tabId = service.getStatus(browserWin).activeTabId ?? "";

      const observation = await service.observe({ tabId, maxElements: 5, includeElementMap: true }, browserWin);
      await service.click({ tabId, selector: "button#save", observe: false }, browserWin);
      const byHandle = await service.click(
        { tabId, handle: observation.dom?.elements[0]?.handle ?? "", observe: false },
        browserWin,
      );
      // The answer names the element the locate found, under the caller's handle.
      expect(byHandle.resolved).toMatchObject({
        selector: "button#save",
        label: "Save",
        handle: observation.dom?.elements[0]?.handle,
      });
      expect(byHandle.effect.status).toBe("not_checked");
      // With an observation after the click, the locate's snapshot is the
      // "before"; this fake page never changes, so the click is unconfirmed.
      const observed = await service.click({ tabId, selector: "button#save", waitAfterMs: 0 }, browserWin);
      expect(observed.effect).toEqual({ status: "unconfirmed", reason: "nothing on screen changed" });
      await expect(service.click({
        tabId,
        handle: "obs-x/../../outside:e:1",
        observe: false,
      }, browserWin)).rejects.toThrow(/Browser element handle/);

      expect(observation.dom?.elements[0]).toMatchObject({
        index: 1,
        handle: expect.stringMatching(/^obs-.+:e:1$/),
        selector: "button#save",
        label: "Save",
        center: { x: 80, y: 65 },
      });
      expect(observation.diagnostics).toMatchObject({
        pendingRequestCount: 0,
        console: [],
        network: [],
      });
      expect(observation.elementMap?.filePath).toMatch(/\.map\.png$/);
      expect(fs.existsSync(observation.elementMap?.filePath ?? "")).toBe(true);
      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          method: "Runtime.evaluate",
          params: expect.objectContaining({
            expression: expect.stringContaining("\"selector\":\"button#save\""),
          }),
        }),
        expect.objectContaining({
          method: "Input.dispatchMouseEvent",
          params: expect.objectContaining({ type: "mousePressed", x: 80, y: 65 }),
        }),
      ]));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("adds console and network diagnostics to observations", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-diagnostics-"));
    try {
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, projectRoot);
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://diagnostics.test", activate: true }, browserWin);
      const tabId = service.getStatus(browserWin).activeTabId ?? "";
      const wc = fakes.webContentsInstances[0];
      if (!wc) throw new Error("Expected browser web contents.");

      wc.emit("console-message", {}, 3, "Boom", 42, "app.js");
      fakes.dispatchBeforeRequest({
        id: "pending",
        webContentsId: wc.id,
        url: "https://diagnostics.test/pending",
        method: "GET",
        resourceType: "xhr",
      });
      fakes.dispatchBeforeRequest({
        id: "failed",
        webContentsId: wc.id,
        url: "https://diagnostics.test/api",
        method: "POST",
        resourceType: "xhr",
      });
      fakes.dispatchRequestError({
        id: "failed",
        webContentsId: wc.id,
        url: "https://diagnostics.test/api",
        method: "POST",
        resourceType: "xhr",
        error: "net::ERR_FAILED",
      });
      fakes.dispatchBeforeRequest({
        id: "server-error",
        webContentsId: wc.id,
        url: "https://diagnostics.test/500",
        method: "GET",
        resourceType: "xhr",
      });
      fakes.dispatchRequestCompleted({
        id: "server-error",
        webContentsId: wc.id,
        url: "https://diagnostics.test/500",
        method: "GET",
        resourceType: "xhr",
        statusCode: 500,
      });
      fakes.dispatchBeforeRequest({
        id: 42,
        webContentsId: wc.id,
        url: "https://diagnostics.test/ok",
        method: "GET",
        resourceType: "xhr",
      });
      fakes.dispatchRequestCompleted({
        id: 42,
        webContentsId: wc.id,
        url: "https://diagnostics.test/ok",
        method: "GET",
        resourceType: "xhr",
        statusCode: 200,
      });

      const observation = await service.observe({ tabId, includeDom: false }, browserWin);

      expect(observation.diagnostics).toMatchObject({
        pendingRequestCount: 1,
        console: [
          expect.objectContaining({
            level: "error",
            message: "Boom",
            sourceId: "app.js",
            line: 42,
          }),
        ],
        network: [
          expect.objectContaining({
            url: "https://diagnostics.test/api",
            method: "POST",
            error: "net::ERR_FAILED",
          }),
          expect.objectContaining({
            url: "https://diagnostics.test/500",
            statusCode: 500,
            error: null,
          }),
        ],
      });

      // The tally is coalesced: three error signals above, one `diagnostics`
      // event once the window closes. A page in an error loop used to emit one
      // IPC event per error to every window, all moving the same red dot.
      const diagnosticsEvents = () =>
        collector.events.filter((event) => event.type === "diagnostics" && event.tabId === tabId);
      expect(diagnosticsEvents()).toHaveLength(0);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(diagnosticsEvents()).toHaveLength(1);
      expect(diagnosticsEvents().at(-1)).toMatchObject({
        consoleErrorCount: 1,
        failedRequestCount: 2,
      });
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("routes global-session network diagnostics to the owning window collection", async () => {
    const projectA = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-network-a-"));
    const projectB = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-network-b-"));
    try {
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const winA = fakeBrowserWindow();
      const winB = fakeBrowserWindow();
      projectRootByWindow.set(winA.id, projectA);
      projectRootByWindow.set(winB.id, projectB);
      const browserWinA = winA as unknown as Parameters<typeof service.attachToWindow>[0];
      const browserWinB = winB as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://a.example.test", activate: true }, browserWinA);
      await service.createTab({ url: "https://b.example.test", activate: true }, browserWinB);
      const wcA = fakes.webContentsInstances[0];
      const wcB = fakes.webContentsInstances[1];
      if (!wcA || !wcB) throw new Error("Expected two browser web contents.");

      for (const [id, wc, url] of [
        ["a-failed", wcA, "https://a.example.test/api"],
        ["b-failed", wcB, "https://b.example.test/api"],
      ] as const) {
        fakes.dispatchBeforeRequest({ id, webContentsId: wc.id, url, method: "GET", resourceType: "xhr" });
        fakes.dispatchRequestError({ id, webContentsId: wc.id, url, method: "GET", resourceType: "xhr", error: "net::ERR_FAILED" });
      }

      const observedA = await service.observe({ includeDom: false }, browserWinA);
      const observedB = await service.observe({ includeDom: false }, browserWinB);
      expect(observedA.diagnostics?.network.map((entry) => entry.url)).toEqual(["https://a.example.test/api"]);
      expect(observedB.diagnostics?.network.map((entry) => entry.url)).toEqual(["https://b.example.test/api"]);
      expect(fakes.beforeRequestHandlers).toHaveLength(1);
      expect(fakes.requestErrorHandlers).toHaveLength(1);
    } finally {
      fs.rmSync(projectA, { recursive: true, force: true });
      fs.rmSync(projectB, { recursive: true, force: true });
    }
  });

  it("waits for pending requests before resolving network-idle", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-network-idle-"));
    try {
      fakes.setSendCommand(async (method) => {
        if (method === "Runtime.evaluate") {
          return { result: { value: { readyState: "complete" } } };
        }
        return {};
      });
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, projectRoot);
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://network-idle.test", activate: true }, browserWin);
      const tabId = service.getStatus(browserWin).activeTabId ?? "";
      const wc = fakes.webContentsInstances[0];
      if (!wc) throw new Error("Expected browser web contents.");

      fakes.dispatchBeforeRequest({
        id: "pending",
        webContentsId: wc.id,
        url: "https://network-idle.test/api",
        method: "GET",
        resourceType: "xhr",
      });

      let resolved = false;
      const waitPromise = service
        .wait({ tabId, loadState: "network-idle", networkIdleMs: 0, timeoutMs: 1_000, observe: false }, browserWin)
        .then((result) => {
          resolved = true;
          return result;
        });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(resolved).toBe(false);

      fakes.dispatchRequestCompleted({
        id: "pending",
        webContentsId: wc.id,
        url: "https://network-idle.test/api",
        method: "GET",
        resourceType: "xhr",
        statusCode: 200,
      });

      await expect(waitPromise).resolves.toMatchObject({
        ok: true,
        trace: {
          action: "wait",
          status: "ok",
          target: {
            loadState: "network-idle",
            networkIdleMs: 0,
          },
        },
      });
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("dispatches browser agent input through the tab debugger without requiring visible focus", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-input-"));
    try {
      const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
      fakes.setSendCommand(async (method, params) => {
        commands.push({ method, params });
        return {};
      });
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, projectRoot);
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://input.test", activate: true }, browserWin);
      const tabId = service.getStatus(browserWin).activeTabId ?? "";

      const clickResult = await service.click({ tabId, x: 10, y: 20, observe: false }, browserWin);
      const typeResult = await service.typeText({ tabId, text: "hello", observe: false }, browserWin);
      await service.dispatchKey({ tabId, key: "Enter", observe: false }, browserWin);
      await service.scroll({ tabId, deltaY: 480, observe: false }, browserWin);

      expect(clickResult.trace).toMatchObject({
        action: "click",
        status: "ok",
        target: { x: 10, y: 20 },
      });
      expect(typeResult.trace).toMatchObject({
        action: "typeText",
        status: "ok",
        target: { textLength: 5 },
      });
      expect(typeResult.trace?.target).not.toHaveProperty("text");
      expect(service.getTrace({ tabId }).entries.map((entry) => entry.action)).toEqual([
        "click",
        "typeText",
        "dispatchKey",
        "scroll",
      ]);
      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          method: "Input.dispatchMouseEvent",
          params: expect.objectContaining({ type: "mousePressed", x: 10, y: 20, button: "left" }),
        }),
        expect.objectContaining({
          method: "Input.insertText",
          params: { text: "hello" },
        }),
        expect.objectContaining({
          method: "Input.dispatchKeyEvent",
          params: expect.objectContaining({ type: "keyDown", key: "Enter" }),
        }),
        expect.objectContaining({
          method: "Input.dispatchMouseEvent",
          params: expect.objectContaining({ type: "mouseWheel", deltaY: 480 }),
        }),
      ]));
      expect(service.getStatus(browserWin).activeTabId).toBe(tabId);
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("types into the cross-site frame that holds an unfocused tab's focus", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-frame-input-"));
    try {
      const commands: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
      fakes.setSendCommand(async (method, params, sessionId) => {
        commands.push({ method, params, sessionId });
        const expression = typeof params?.expression === "string" ? params.expression : "";
        // The top document's focus is a cross-site card frame; inside it, a field.
        if (method === "Runtime.evaluate" && expression.includes("contentDocument") && expression.startsWith("(() =>")) {
          return sessionId ? { result: { type: "object" } } : { result: { objectId: "focused-iframe" } };
        }
        if (method === "DOM.describeNode") return { node: { frameId: "CARD-FRAME" } };
        if (method === "Target.attachToTarget") return { sessionId: "CARD-SESSION" };
        if (method === "Runtime.evaluate" && expression.includes("\"focus\":true")) {
          return {
            result: {
              value: {
                target: {
                  index: 0, tagName: "iframe", role: null, label: "Card", text: null, value: "",
                  placeholder: null, selector: "iframe#card", testId: null, href: null, disabled: false,
                  frame: { x: 0, y: 0, width: 300, height: 40 }, center: { x: 150, y: 20 },
                },
              },
            },
          };
        }
        return {};
      });
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, projectRoot);
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://checkout.test", activate: true }, browserWin);
      const tabId = service.getStatus(browserWin).activeTabId ?? "";

      await service.typeText({ tabId, text: "4242", observe: false }, browserWin);
      await service.dispatchKey({ tabId, key: "Tab", observe: false }, browserWin);
      await service.fill({ tabId, selector: "iframe#card", text: "12/34", observe: false }, browserWin);

      const input = commands.filter((command) => command.method.startsWith("Input."));
      expect(input.map((command) => [command.method, command.sessionId])).toEqual([
        ["Input.insertText", "CARD-SESSION"],
        ["Input.dispatchKeyEvent", "CARD-SESSION"],
        ["Input.dispatchKeyEvent", "CARD-SESSION"],
        ["Input.insertText", "CARD-SESSION"],
      ]);
      expect(commands.filter((command) => command.method === "Target.detachFromTarget")).toHaveLength(3);
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("keeps a personal tab attached while dispatching input without a source window", async () => {
    const win = fakeBrowserWindow();
    const browserWin = win as unknown as ServiceBrowserWindow;
    const inputSurfaceCounts: number[] = [];
    fakes.setSendCommand(async (method) => {
      if (method === "Input.dispatchMouseEvent") inputSurfaceCounts.push(win.contentView.children.length);
      return {};
    });
    const service = createBuiltInBrowserService({
      onEvent: collector.onEvent,
      getFallbackWindowForPersonalCollection: () => browserWin,
    });
    try {
      await service.createTab({
        tabCollection: "personal",
        url: "https://personal-input.test",
        activate: true,
      });
      const tabId = service.getStatus({ tabCollection: "personal" }).activeTabId ?? "";
      expect(win.contentView.children).toHaveLength(0);

      const result = await service.scroll({
        tabCollection: "personal",
        tabId,
        deltaY: 400,
        observe: false,
      });

      expect(result.trace).toMatchObject({ action: "scroll", status: "ok" });
      expect(inputSurfaceCounts).toEqual([1]);
      expect(win.contentView.children).toHaveLength(0);
    } finally {
      service.dispose();
    }
  });

  it("a remote viewer answers a tab's HTTP sign-in by its id, and a stale id is refused", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    try {
      await service.createTab({ url: "https://intranet.test/", activate: true });
      const tabId = service.getStatus().activeTabId!;
      const wc = fakes.webContentsInstances.at(-1)!;
      const callback = vi.fn();
      wc.emit(
        "login",
        { preventDefault: vi.fn() },
        { url: "https://intranet.test/", pid: 1, isRequestForNavigation: true, firstAuthAttempt: true },
        { isProxy: false, scheme: "basic", host: "intranet.test", port: 443, realm: "Staff" },
        callback,
      );
      const pending = service.getStatus().tabs[0]!.pendingHttpAuth!;
      expect(pending).toMatchObject({ origin: "https://intranet.test", realm: "Staff", isProxy: false });
      expect(service.captureTabFrameForRuntime({ tabId })?.pendingHttpAuth).toMatchObject({ id: pending.id });

      await expect(service.sendTabInputForRuntime({
        tabId,
        event: { type: "httpAuth", challengeId: "stale", username: "a", password: "b" },
      })).resolves.toEqual({ ok: false });
      expect(callback).not.toHaveBeenCalled();

      await expect(service.sendTabInputForRuntime({
        tabId,
        event: { type: "httpAuth", challengeId: pending.id, username: "alice", password: "pw" },
      })).resolves.toEqual({ ok: true });
      expect(callback).toHaveBeenCalledWith("alice", "pw");
      expect(service.getStatus().tabs[0]!.pendingHttpAuth).toBeNull();
    } finally {
      service.dispose();
    }
  });

  it("an agent's navigation and actions stop waiting when the page asks for an HTTP sign-in", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    try {
      await service.createTab({ url: "https://start.test/", activate: true });
      const tabId = service.getStatus().activeTabId!;
      const wc = fakes.webContentsInstances.at(-1)!;
      const challenge = (host: string, callback: ReturnType<typeof vi.fn>) => wc.emit(
        "login",
        { preventDefault: vi.fn() },
        { url: `https://${host}/`, pid: 1, isRequestForNavigation: true, firstAuthAttempt: true },
        { isProxy: false, scheme: "basic", host, port: 443, realm: "Private" },
        callback,
      );
      // Chromium holds the load until someone answers the sign-in.
      const pageCallback = vi.fn();
      wc.loadURL = vi.fn(() => {
        challenge("private.test", pageCallback);
        return new Promise<void>(() => {});
      });

      const status = await service.navigate({ url: "https://private.test/", tabId });
      expect(status.tabs.find((tab) => tab.id === tabId)?.pendingHttpAuth).toMatchObject({ host: "private.test" });

      // Moving the tab on cancels it.
      wc.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false, url: "https://elsewhere.test/" });
      expect(pageCallback).toHaveBeenCalledWith();
      expect(service.getStatus().tabs[0]!.pendingHttpAuth).toBeNull();

      // A click whose page then asks for a sign-in fails with what to do, not a hang.
      fakes.setSendCommand(async (method) => {
        if (method === "Input.dispatchMouseEvent") {
          challenge("click.test", vi.fn());
          return new Promise(() => {});
        }
        return {};
      });
      await expect(service.click({ tabId, x: 5, y: 5, observe: false })).rejects.toThrow(
        /https:\/\/click\.test \(realm "Private"\) asks for an HTTP sign-in .*Only a person can sign in/,
      );
      expect(service.getStatus().tabs[0]!.pendingHttpAuth).toMatchObject({ host: "click.test" });
    } finally {
      service.dispose();
    }
  });

  it("a remote viewer's typing reaches the cross-site frame that holds an unfocused tab's focus", async () => {
    const commands: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
    fakes.setSendCommand(async (method, params, sessionId) => {
      commands.push({ method, params, sessionId });
      const expression = typeof params?.expression === "string" ? params.expression : "";
      if (method === "Runtime.evaluate" && expression.includes("contentDocument") && expression.startsWith("(() =>")) {
        return sessionId ? { result: { type: "object" } } : { result: { objectId: "focused-iframe" } };
      }
      if (method === "DOM.describeNode") return { node: { frameId: "SSO-FRAME" } };
      if (method === "Target.attachToTarget") return { sessionId: "SSO-SESSION" };
      return {};
    });
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    try {
      await service.createTab({ url: "https://checkout.test/", activate: true });
      const tabId = service.getStatus().activeTabId!;
      const wc = fakes.webContentsInstances.at(-1)! as unknown as { insertText: ReturnType<typeof vi.fn>; sendInputEvent: ReturnType<typeof vi.fn> };
      wc.insertText = vi.fn();
      wc.sendInputEvent = vi.fn();

      await expect(service.sendTabInputForRuntime({ tabId, event: { type: "text", text: "4242" } })).resolves.toEqual({ ok: true });
      await expect(service.sendTabInputForRuntime({ tabId, event: { type: "key", key: "Up" } })).resolves.toEqual({ ok: true });

      expect(commands.filter((command) => command.method.startsWith("Input.")).map((command) => [
        command.method,
        command.sessionId,
        command.params?.text ?? command.params?.key,
      ])).toEqual([
        ["Input.insertText", "SSO-SESSION", "4242"],
        ["Input.dispatchKeyEvent", "SSO-SESSION", "ArrowUp"],
        ["Input.dispatchKeyEvent", "SSO-SESSION", "ArrowUp"],
      ]);
      expect(wc.insertText).not.toHaveBeenCalled();
      expect(wc.sendInputEvent).not.toHaveBeenCalled();
    } finally {
      service.dispose();
    }
  });

  it("an agent's and a remote viewer's clicks over a cross-site frame of an unfocused tab go to that frame, at its own pixels", async () => {
    const commands: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
    fakes.setSendCommand(async (method, params, sessionId) => {
      commands.push({ method, params, sessionId });
      // The top document's point lands on a card <iframe> drawn at (40, 80); inside it, a field.
      if (method === "DOM.getNodeForLocation") return { backendNodeId: 9 };
      if (method === "DOM.describeNode") {
        return sessionId ? { node: { nodeName: "INPUT" } } : { node: { nodeName: "IFRAME", frameId: "CARD-FRAME" } };
      }
      if (method === "DOM.getBoxModel") return { model: { content: [40, 80, 440, 80, 440, 240, 40, 240], width: 400, height: 160 } };
      if (method === "Target.attachToTarget") return { sessionId: "CARD-SESSION" };
      return {};
    });
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    try {
      await service.createTab({ url: "https://checkout.test/", activate: true });
      const tabId = service.getStatus().activeTabId!;
      const wc = fakes.webContentsInstances.at(-1)! as unknown as {
        sendInputEvent: ReturnType<typeof vi.fn>;
        executeJavaScript: (code: string) => Promise<unknown>;
      };
      wc.sendInputEvent = vi.fn();
      wc.executeJavaScript = async () => [1000, 500];
      const frameClicks = () => commands
        .filter((command) => command.method === "Input.dispatchMouseEvent")
        .map((command) => [command.sessionId, command.params?.type, command.params?.x, command.params?.y]);

      await service.click({ tabId, x: 100, y: 120, observe: false });
      expect(frameClicks()).toEqual([
        ["CARD-SESSION", "mouseMoved", 60, 40],
        ["CARD-SESSION", "mousePressed", 60, 40],
        ["CARD-SESSION", "mouseReleased", 60, 40],
      ]);

      commands.length = 0;
      // A tenth across and a quarter down a 1000x500 page: (100, 125).
      await expect(service.sendTabInputForRuntime({ tabId, event: { type: "click", x: 0.1, y: 0.25 } })).resolves.toEqual({ ok: true });
      expect(frameClicks()).toEqual([
        ["CARD-SESSION", "mouseMoved", 60, 45],
        ["CARD-SESSION", "mousePressed", 60, 45],
        ["CARD-SESSION", "mouseReleased", 60, 45],
      ]);
      // Nothing reached the outer page.
      expect(wc.sendInputEvent).not.toHaveBeenCalled();
      expect(commands.filter((command) => command.method === "Target.detachFromTarget")).toHaveLength(1);
    } finally {
      service.dispose();
    }
  });

  it("a remote viewer's fast typing into a cross-site frame lands in order, with the debugger attached throughout", async () => {
    let wc: { debugger: { isAttached: () => boolean } } | null = null;
    const steps: string[] = [];
    let releaseFirst: () => void = () => {};
    fakes.setSendCommand(async (method, params, sessionId) => {
      const expression = typeof params?.expression === "string" ? params.expression : "";
      if (method === "Runtime.evaluate" && expression.includes("contentDocument") && expression.startsWith("(() =>")) {
        return sessionId ? { result: { type: "object" } } : { result: { objectId: "focused-iframe" } };
      }
      if (method === "DOM.describeNode") return { node: { frameId: "CARD-FRAME" } };
      if (method === "Target.attachToTarget") return { sessionId: "CARD-SESSION" };
      if (method === "Input.insertText") {
        steps.push(`send ${String(params?.text)}${wc?.debugger.isAttached() ? "" : " (detached)"}`);
        // The first keystroke is slow to land; the second arrives meanwhile.
        if (params?.text === "4") {
          return new Promise((resolve) => {
            releaseFirst = () => {
              steps.push("landed 4");
              resolve({});
            };
          });
        }
      }
      return {};
    });
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    try {
      await service.createTab({ url: "https://checkout.test/", activate: true });
      const tabId = service.getStatus().activeTabId!;
      wc = fakes.webContentsInstances.at(-1)! as unknown as { debugger: { isAttached: () => boolean } };

      const first = service.sendTabInputForRuntime({ tabId, event: { type: "text", text: "4" } });
      const second = service.sendTabInputForRuntime({ tabId, event: { type: "text", text: "2" } });
      await vi.waitFor(() => expect(steps).toContain("send 4"));
      // A turn of the event loop: room for the second keystroke to overtake, if it could.
      await new Promise((resolve) => setImmediate(resolve));
      releaseFirst();

      await expect(Promise.all([first, second])).resolves.toEqual([{ ok: true }, { ok: true }]);
      expect(steps).toEqual(["send 4", "landed 4", "send 2"]);
      // The last borrow let the debugger go.
      expect(wc.debugger.isAttached()).toBe(false);
    } finally {
      service.dispose();
    }
  });

  it("fills, clears, presses, and waits through a located browser element", async () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-browser-actionable-"));
    try {
      const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
      fakes.setSendCommand(async (method, params) => {
        commands.push({ method, params });
        if (method === "Runtime.evaluate") {
          return {
            result: {
              value: {
                readyState: "complete",
                snapshot: {
                  url: "https://actionable.test",
                  title: "Actionable",
                  capturedAt: "2026-01-01T00:00:00.000Z",
                  viewport: { x: 0, y: 0, width: 320, height: 180 },
                  scroll: { x: 0, y: 0 },
                  elementCount: 1,
                  elements: [],
                },
                target: {
                  index: 0,
                  tagName: "input",
                  role: null,
                  label: "Email",
                  text: null,
                  value: "",
                  placeholder: "Email",
                  selector: "input[name=email]",
                  testId: null,
                  href: null,
                  disabled: false,
                  frame: { x: 20, y: 30, width: 200, height: 28 },
                  center: { x: 120, y: 44 },
                },
              },
            },
          };
        }
        return {};
      });
      const projectRootByWindow = new Map<number, string>();
      const service = createBuiltInBrowserService({
        onEvent: collector.onEvent,
        getProjectRootForWindow: (win) => projectRootByWindow.get(win.id) ?? null,
      });
      const win = fakeBrowserWindow();
      projectRootByWindow.set(win.id, projectRoot);
      const browserWin = win as unknown as Parameters<typeof service.attachToWindow>[0];
      await service.createTab({ url: "https://actionable.test", activate: true, laneId: "lane-1" }, browserWin);
      const tabId = service.getStatus(browserWin).activeTabId ?? "";

      await service.fill({ tabId, selector: "input[name=email]", text: "me@example.com", laneId: "lane-1", observe: false }, browserWin);
      await service.clear({ tabId, selector: "input[name=email]", laneId: "lane-1", observe: false }, browserWin);
      await service.dispatchKey({ tabId, selector: "input[name=email]", key: "Enter", laneId: "lane-1", observe: false }, browserWin);
      await service.wait({ tabId, selector: "input[name=email]", loadState: "load", laneId: "lane-1", observe: false }, browserWin);

      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          method: "Runtime.evaluate",
          params: expect.objectContaining({
            expression: expect.stringContaining("\"focus\":true"),
          }),
        }),
        expect.objectContaining({
          method: "Runtime.evaluate",
          params: expect.objectContaining({
            expression: expect.stringContaining("\"clear\":true"),
          }),
        }),
        expect.objectContaining({
          method: "Input.insertText",
          params: { text: "me@example.com" },
        }),
        expect.objectContaining({
          method: "Input.dispatchKeyEvent",
          params: expect.objectContaining({ type: "keyDown", key: "Enter" }),
        }),
      ]));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("keeps the active tab's page details to its owner in a scoped status", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    const first = await service.createTab({
      url: "http://localhost:4101/private-one",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const firstTabId = first.activeTabId ?? "";
    const second = await service.createTab({
      url: "http://localhost:4102/private-two",
      activate: true,
      laneId: "lane-2",
      chatSessionId: "chat-2",
    });
    const secondTabId = second.activeTabId ?? "";

    const scoped = service.getStatus({
      tabId: firstTabId,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    // The active tab is chat-2's: its page details stay out of chat-1's status.
    expect(scoped.activeTabId).toBeNull();
    expect(scoped.url).toBeNull();
    expect(scoped.ownerChatSessionId).toBeNull();
    expect(scoped.tabs.map((tab) => tab.id)).toEqual([firstTabId, secondTabId]);

    const implicitScoped = service.getStatus({
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    expect(implicitScoped.tabs.map((tab) => tab.id)).toEqual([firstTabId, secondTabId]);
    expect(implicitScoped.activeTabId).toBeNull();

    const actionStatus = await service.reload({
      tabId: firstTabId,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    expect(actionStatus.tabs).toHaveLength(2);
    expect(actionStatus.url).toBeNull();
  });

  it("blocks another lane from driving a leased tab unless forced", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://lease.test", activate: true, laneId: "lane-1" });
    const tabId = service.getStatus().activeTabId ?? "";
    expect(service.getStatus().ownerLeaseExpiresAt).toEqual(expect.any(String));

    expect(() => service.startSession({ tabId, laneId: "lane-2" })).toThrow(/held by lane lane-1/);

    await expect(
      service.click({ tabId, x: 10, y: 20, laneId: "lane-2", observe: false }),
    ).rejects.toThrow(/held by lane lane-1/);
    expect(service.getTrace({ tabId }).entries.at(-1)).toMatchObject({
      action: "click",
      status: "error",
      error: expect.stringContaining("held by lane lane-1"),
    });

    await expect(
      service.click({ tabId, x: 10, y: 20, laneId: "lane-2", force: true, observe: false }),
    ).resolves.toMatchObject({ ok: true });
    expect(service.getStatus().ownerLaneId).toBe("lane-2");
  });

  it("blocks another chat in the same lane from driving a leased tab unless forced", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({
      url: "https://chat-lease.test",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const tabId = service.getStatus().activeTabId ?? "";

    expect(() => service.startSession({ tabId, laneId: "lane-1", chatSessionId: "chat-2" }))
      .toThrow(/held by chat chat-1 in lane lane-1/);

    await expect(
      service.click({ tabId, x: 10, y: 20, laneId: "lane-1", chatSessionId: "chat-2", observe: false }),
    ).rejects.toThrow(/held by chat chat-1 in lane lane-1/);
    expect(service.getTrace({ tabId }).entries.at(-1)).toMatchObject({
      action: "click",
      status: "error",
      error: expect.stringContaining("held by chat chat-1 in lane lane-1"),
    });

    await expect(
      service.click({ tabId, x: 10, y: 20, laneId: "lane-1", chatSessionId: "chat-2", force: true, observe: false }),
    ).resolves.toMatchObject({ ok: true });
    expect(service.getStatus()).toMatchObject({
      ownerLaneId: "lane-1",
      ownerChatSessionId: "chat-2",
    });
  });

  it("enforces tab leases for browser reads, screenshots, traces, and navigation controls", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({
      url: "https://sensitive-session.test",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const tabId = service.getStatus().activeTabId ?? "";
    const otherOwner = { tabId, laneId: "lane-1", chatSessionId: "chat-2" };
    const ownedSession = service.startSession({ tabId, laneId: "lane-1", chatSessionId: "chat-1" }).session;

    expect(() => service.getStatus(otherOwner)).toThrow(/held by chat chat-1/);
    await expect(service.captureScreenshot(otherOwner)).rejects.toThrow(/held by chat chat-1/);
    await expect(service.observe({ ...otherOwner, includeDom: false })).rejects.toThrow(/held by chat chat-1/);
    expect(() => service.getTrace(otherOwner)).toThrow(/held by chat chat-1/);
    await expect(service.reload(otherOwner)).rejects.toThrow(/held by chat chat-1/);
    await expect(service.selectPoint({ ...otherOwner, x: 10, y: 20 })).rejects.toThrow(/held by chat chat-1/);
    expect(service.listSessions({ laneId: "lane-1", chatSessionId: "chat-2" }).sessions).toEqual([]);
    expect(() => service.endSession({
      sessionId: ownedSession.id,
      laneId: "lane-1",
      chatSessionId: "chat-2",
    })).toThrow(/held by chat chat-1/);

    await expect(service.captureScreenshot({ ...otherOwner, force: true })).resolves.toMatchObject({
      width: 320,
      height: 180,
    });
    expect(service.getStatus()).toMatchObject({
      ownerLaneId: "lane-1",
      ownerChatSessionId: "chat-2",
    });
  });

  it("authorizes selected browser context against the tab that created it", async () => {
    fakes.setSendCommand(async (method) => {
      switch (method) {
        case "DOM.getNodeForLocation":
          return { backendNodeId: 42 };
        case "DOM.resolveNode":
          return { object: { objectId: "selection-owner" } };
        case "Runtime.callFunctionOn":
          return {
            result: {
              value: {
                tagName: "button",
                selector: "button#private",
                testId: null,
                frame: { x: 0, y: 0, width: 10, height: 10 },
                pixelRatio: 1,
                url: "http://localhost/private",
                title: "private",
                metadata: { viewport: { width: 100, height: 100 } },
              },
            },
          };
        default:
          return {};
      }
    });

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({
      url: "http://localhost/first",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    const selectionTabId = service.getStatus().activeTabId ?? "";
    await service.createTab({
      url: "http://localhost/second",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-2",
    });
    const activeTabId = service.getStatus().activeTabId ?? "";
    await service.selectPoint({
      tabId: selectionTabId,
      x: 10,
      y: 20,
      includeScreenshot: false,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });

    await expect(service.selectCurrent({
      tabId: activeTabId,
      laneId: "lane-1",
      chatSessionId: "chat-2",
    })).rejects.toThrow(/held by chat chat-1/);
    await expect(service.clearSelection({
      tabId: activeTabId,
      laneId: "lane-1",
      chatSessionId: "chat-2",
    })).rejects.toThrow(/held by chat chat-1/);
    expect(service.getStatus().hasSelection).toBe(true);

    await expect(service.selectCurrent({
      tabId: selectionTabId,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    })).resolves.toMatchObject({ item: { componentId: "button#private" } });
    await service.clearSelection({
      tabId: selectionTabId,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });
    expect(service.getStatus().hasSelection).toBe(false);
  });

  it("rejects leased tab switching before mutating the active tab", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://first-lease.test", activate: true, laneId: "lane-1" });
    const firstTabId = service.getStatus().activeTabId ?? "";
    await service.createTab({ url: "https://second-lease.test", activate: true, laneId: "lane-2" });
    const activeBefore = service.getStatus().activeTabId;

    await expect(
      service.switchTab({ tabId: firstTabId, laneId: "lane-2" }),
    ).rejects.toThrow(/held by lane lane-1/);

    expect(service.getStatus().activeTabId).toBe(activeBefore);
  });

  it("showPanel can navigate to a URL before opening the panel", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });

    await service.showPanel({ url: "localhost:5173" });

    expect(service.getStatus().tabs).toHaveLength(1);
    expect(service.getStatus().url).toBe("http://localhost:5173/");
    const openEvent = collector.events.findLast((event) => event.type === "open-request");
    expect(openEvent).toMatchObject({
      type: "open-request",
      url: "http://localhost:5173/",
      tabId: service.getStatus().activeTabId,
    });
  });

  it("showPanel can switch to a requested tab before opening the panel", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://first.test", activate: true });
    const firstTabId = service.getStatus().activeTabId;
    await service.createTab({ url: "https://second.test", activate: true });
    expect(service.getStatus().activeTabId).not.toBe(firstTabId);

    await service.showPanel({ tabId: firstTabId });

    expect(service.getStatus().activeTabId).toBe(firstTabId);
    const openEvent = collector.events.findLast((event) => event.type === "open-request");
    expect(openEvent).toMatchObject({
      type: "open-request",
      tabId: firstTabId,
    });
  });

  it("showPanel without a target does not claim another lane's active tab", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({
      url: "https://owned-tab.test",
      activate: true,
      laneId: "lane-1",
      chatSessionId: "chat-1",
    });

    await service.showPanel({ laneId: "lane-2", chatSessionId: "chat-2" });

    const activeTab = service.getStatus().tabs.find((tab) => tab.id === service.getStatus().activeTabId);
    expect(activeTab).toMatchObject({
      ownerLaneId: "lane-1",
      ownerChatSessionId: "chat-1",
    });
    const openEvent = collector.events.findLast((event) => event.type === "open-request");
    expect(openEvent).toMatchObject({
      type: "open-request",
      tabId: service.getStatus().activeTabId,
    });
  });

  it("answers a navigation whose page never finishes loading after 20 seconds, well inside the IPC timeout", async () => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://first.test", activate: true });
    const wc = fakes.webContentsInstances[0];
    expect(wc, "browser tab webContents exists").toBeTruthy();
    // A dev server that accepts the connection and never answers.
    wc.loadURL = vi.fn(() => new Promise<void>(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false;
      const navigation = service.navigate({ url: "https://hangs.test" }).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(19_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(navigation).resolves.toMatchObject({ activeTabId: service.getStatus().activeTabId });
      expect(wc.loadURL).toHaveBeenCalledWith("https://hangs.test/");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["a load superseded by a redirect or a newer navigation", "ERR_ABORTED (-3) loading 'https://x.test/'", true],
    ["a load that failed (the tab records the error)", "ERR_NAME_NOT_RESOLVED (-105) loading 'https://x.test/'", true],
    ["a broken call such as a destroyed tab", "Object has been destroyed", false],
  ])("navigate answers instead of throwing for %s", async (_label, message, resolves) => {
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.createTab({ url: "https://first.test", activate: true });
    const wc = fakes.webContentsInstances[0];
    expect(wc, "browser tab webContents exists").toBeTruthy();
    wc.loadURL = vi.fn(async () => {
      throw new Error(message);
    });

    const navigation = service.navigate({ url: "https://x.test" });
    if (resolves) await expect(navigation).resolves.toMatchObject({ activeTabId: service.getStatus().activeTabId });
    else await expect(navigation).rejects.toThrow(message);
    expect(wc.loadURL).toHaveBeenCalledWith("https://x.test/");
  });
});

describe("createBuiltInBrowserService — switchTab and navigate inspect/selection invariants", () => {
  let collector: ReturnType<typeof captureStatusEvents>;

  beforeEach(() => {
    collector = captureStatusEvents();
    fakes.resetSendCommand();
    fakes.clearDebuggerInstances();
    fakes.clearWebContentsInstances();
    fakes.clearBeforeSendHeadersHandlers();
    fakes.clearSessionEventHandlers();
    fakes.clearPermissionHandlers();
    fakes.openExternal.mockClear();
    fakes.appGetPath.mockClear();
    fakes.appGetPath.mockImplementation((name: string) => name === "downloads" ? "/Users/test/Downloads" : "/tmp");
  });

  it("switchTab to the currently active tab does not clear an existing selection", async () => {
    fakes.setSendCommand(async (method) => {
      switch (method) {
        case "DOM.getNodeForLocation":
          return { backendNodeId: 42 };
        case "DOM.resolveNode":
          return { object: { objectId: "obj-1" } };
        case "Runtime.callFunctionOn":
          return {
            result: {
              value: {
                tagName: "div",
                selector: "div#root",
                testId: null,
                frame: { x: 0, y: 0, width: 10, height: 10 },
                pixelRatio: 1,
                url: "http://example.test/",
                title: "test",
                metadata: { viewport: { width: 100, height: 100 } },
              },
            },
          };
        default:
          return {};
      }
    });

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.navigate({ url: "https://example.test", newTab: true });
    const activeTabId = service.getStatus().activeTabId;
    expect(activeTabId).toBeTruthy();

    const result = await service.selectPoint({ x: 5, y: 5, includeScreenshot: false });
    expect(result.item).not.toBeNull();
    expect(service.getStatus().hasSelection).toBe(true);

    const eventsBefore = collector.events.length;
    if (!activeTabId) throw new Error("missing activeTabId");
    await service.switchTab({ tabId: activeTabId });

    expect(service.getStatus().hasSelection).toBe(true);
    const newClearEvents = collector.events
      .slice(eventsBefore)
      .filter((e) => e.type === "selection-cleared");
    expect(newClearEvents).toHaveLength(0);
  });

  it("starts inspect with the ADE outline overlay instead of Chromium's DevTools inspect UI", async () => {
    const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
    fakes.setSendCommand(async (method, params) => {
      commands.push({ method, params });
      return {};
    });

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.navigate({ url: "https://example.test", newTab: true });

    await service.startInspect();

    expect(service.getStatus().isInspecting).toBe(true);
    expect(commands.some((command) => command.method === "Overlay.setInspectMode")).toBe(false);
    expect(commands.some((command) => command.method === "Overlay.enable")).toBe(false);
    expect(commands).toEqual(expect.arrayContaining([
      expect.objectContaining({
        method: "Runtime.addBinding",
        params: { name: "__adeBuiltInBrowserInspectSelect" },
      }),
      expect.objectContaining({
        method: "Runtime.evaluate",
        params: expect.objectContaining({
          expression: expect.stringContaining("document.documentElement || document.body"),
        }),
      }),
      expect.objectContaining({
        method: "Runtime.evaluate",
        params: expect.objectContaining({
          expression: expect.stringContaining("data-ade-browser-inspector"),
        }),
      }),
    ]));
  });

  it("keeps a new popup inspect session intact while the opener finishes inspect cleanup", async () => {
    fakes.setSendCommand(async () => ({}));
    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.navigate({ url: "https://example.test", newTab: true });
    await service.startInspect();

    const openerWc = fakes.webContentsInstances[0];
    const cleanupDeferred = createDeferred<unknown>();
    let delayedCleanup = false;
    fakes.setSendCommand(async (method, params) => {
      const expression = typeof params?.expression === "string" ? params.expression : "";
      if (
        !delayedCleanup
        && method === "Runtime.evaluate"
        && expression.includes("const current = window.__adeBuiltInBrowserInspector")
      ) {
        delayedCleanup = true;
        return cleanupDeferred.promise;
      }
      return {};
    });

    const response = openerWc?.openWindow("https://accounts.google.com/signin", {
      disposition: "foreground-tab",
    });
    const popupWc = new fakes.WebContents();
    popupWc.session = fakes.sessionForPartition(service.getStatus().partition);
    response?.createWindow?.({ webContents: popupWc });

    await service.startInspect();
    expect(service.getStatus().isInspecting).toBe(true);
    expect(popupWc.debugger.isAttached()).toBe(true);

    cleanupDeferred.resolve({});
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(service.getStatus().isInspecting).toBe(true);
    expect(openerWc?.debugger.isAttached()).toBe(false);
    expect(popupWc.debugger.isAttached()).toBe(true);

    await service.stopInspect();
    expect(service.getStatus().isInspecting).toBe(false);
    expect(popupWc.debugger.isAttached()).toBe(false);
  });

  it("selects inspect clicks from the ADE overlay binding on a scrolled page", async () => {
    const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
    // Chromium's hit test takes document pixels: on a page scrolled 1500px, the
    // viewport point (84, 61) is the document point (84, 1561), and a point
    // above the scrolled-off top finds nothing.
    const scrollY = 1500;
    fakes.setSendCommand(async (method, params) => {
      commands.push({ method, params });
      switch (method) {
        case "Page.getLayoutMetrics":
          return { cssLayoutViewport: { pageX: 0, pageY: scrollY, clientWidth: 400, clientHeight: 300 } };
        case "DOM.getNodeForLocation":
          if (Number(params?.y) < scrollY) throw new Error("No node found at given location");
          return { backendNodeId: 42 };
        case "DOM.resolveNode":
          return { object: { objectId: "parent-object" } };
        case "Runtime.callFunctionOn":
          return {
            result: {
              value: {
                tagName: "button",
                selector: "section.card > button:nth-of-type(1)",
                testId: null,
                frame: { x: 40, y: 50, width: 90, height: 28 },
                pixelRatio: 1,
                url: "http://example.test/",
                title: "test",
                metadata: {
                  viewport: { width: 400, height: 300 },
                  hitTest: {
                    x: 84,
                    y: 61,
                    strategy: "smallest-visible-descendant",
                    originalTagName: "section",
                    selectedTagName: "button",
                  },
                },
              },
            },
          };
        default:
          return {};
      }
    });

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.navigate({ url: "https://example.test", newTab: true });
    await service.startInspect();

    const wc = fakes.webContentsInstances[0];
    if (!wc) throw new Error("missing web contents");
    wc.debugger.emit("message", {}, "Runtime.bindingCalled", {
      name: "__adeBuiltInBrowserInspectSelect",
      payload: JSON.stringify({ type: "select", x: 84, y: 61 }),
    }, "");
    await vi.waitFor(() => expect(service.getStatus()).toMatchObject({
      hasSelection: true,
      isInspecting: false,
    }));

    const selection = collector.events.find((event) => event.type === "selection");
    expect(selection?.item).toMatchObject({ frame: { x: 40, y: 50, width: 90, height: 28 } });
    expect(commands).toEqual(expect.arrayContaining([
      expect.objectContaining({
        method: "DOM.getNodeForLocation",
        params: expect.objectContaining({ x: 84, y: 61 + scrollY }),
      }),
      expect.objectContaining({
        method: "Runtime.callFunctionOn",
        params: expect.objectContaining({
          arguments: [{ value: { x: 84, y: 61 } }],
        }),
      }),
      expect.objectContaining({
        method: "Runtime.evaluate",
        params: expect.objectContaining({
          expression: expect.stringContaining("__adeBuiltInBrowserInspector"),
        }),
      }),
    ]));
  });

  it("drops an iframe picker click whose inspect run stopped while the click was being placed", async () => {
    const commands: string[] = [];
    let releaseFrameOwner: (value: unknown) => void = () => {};
    const frameOwner = new Promise((resolve) => { releaseFrameOwner = resolve; });
    let ownerRequested = false;
    fakes.setSendCommand(async (method) => {
      commands.push(method);
      switch (method) {
        case "Page.getFrameTree":
          return { frameTree: { frame: { id: "main-frame" }, childFrames: [{ frame: { id: "child-frame" } }] } };
        case "Page.createIsolatedWorld":
          return { executionContextId: 7 };
        case "DOM.getFrameOwner":
          ownerRequested = true;
          return frameOwner;
        case "DOM.getBoxModel":
          return { model: { content: [10, 20, 110, 20, 110, 70, 10, 70], width: 100, height: 50 } };
        default:
          return {};
      }
    });

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.navigate({ url: "https://example.test", newTab: true });
    await service.startInspect();
    expect(commands).toContain("Page.createIsolatedWorld");

    const wc = fakes.webContentsInstances[0];
    if (!wc) throw new Error("missing web contents");
    wc.debugger.emit("message", {}, "Runtime.bindingCalled", {
      name: "__adeBuiltInBrowserInspectFrameSelect",
      payload: JSON.stringify({ type: "select", x: 5, y: 5 }),
      executionContextId: 7,
    }, "");
    await vi.waitFor(() => expect(ownerRequested).toBe(true));

    await service.stopInspect();
    releaseFrameOwner({ backendNodeId: 99 });
    await vi.waitFor(() => expect(commands).toContain("DOM.getBoxModel"));
    await new Promise((resolve) => setImmediate(resolve));

    expect(commands).not.toContain("DOM.getNodeForLocation");
    expect(collector.events.some((event) => event.type === "selection")).toBe(false);
    expect(service.getStatus()).toMatchObject({ hasSelection: false, isInspecting: false });
  });

  it("passes inspect coordinates into page metadata resolution so smaller descendants can win", async () => {
    const metadataCalls: Record<string, unknown>[] = [];
    fakes.setSendCommand(async (method, params) => {
      switch (method) {
        case "DOM.getNodeForLocation":
          return { backendNodeId: 42 };
        case "DOM.resolveNode":
          return { object: { objectId: "parent-object" } };
        case "Runtime.callFunctionOn":
          metadataCalls.push(params ?? {});
          return {
            result: {
              value: {
                tagName: "button",
                selector: "section.card > button:nth-of-type(1)",
                testId: null,
                frame: { x: 40, y: 50, width: 90, height: 28 },
                pixelRatio: 1,
                url: "http://example.test/",
                title: "test",
                metadata: {
                  viewport: { width: 400, height: 300 },
                  hitTest: {
                    x: 84,
                    y: 61,
                    strategy: "smallest-visible-descendant",
                    originalTagName: "section",
                    selectedTagName: "button",
                  },
                },
              },
            },
          };
        default:
          return {};
      }
    });

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.navigate({ url: "https://example.test", newTab: true });

    const result = await service.selectPoint({ x: 84, y: 61, includeScreenshot: false });

    expect(metadataCalls[0]).toMatchObject({
      objectId: "parent-object",
      arguments: [{ value: { x: 84, y: 61 } }],
    });
    expect(result.item?.componentId).toBe("section.card > button:nth-of-type(1)");
    expect(result.item?.metadata.hitTest).toMatchObject({
      strategy: "smallest-visible-descendant",
      originalTagName: "section",
      selectedTagName: "button",
    });
  });

  it("runs the inspect page script so field values and secret attributes never reach the agent, and React dev source fills the item", async () => {
    const dom = new JSDOM(`<!doctype html><body>
      <form id="login" data-auth-token="tok-123" class="card">
        <input type="hidden" name="csrf" value="csrf-secret">
        <input id="email" type="email" value="me@example.com">
        <input type="submit" value="Sign in">
        <textarea>private note</textarea>
        <script>window.__SECRET = "s3";</script>
      </form></body>`, { runScripts: "outside-only", url: "https://example.test/login" });
    const form = dom.window.document.getElementById("login");
    expect(form, "fixture form").toBeTruthy();
    // React dev builds hang the fiber on the DOM node; _debugSource is where the JSX was written.
    Object.assign(form as object, {
      __reactFiber$test: {
        type: "form",
        _debugSource: { fileName: "/repo/src/auth/LoginForm.tsx", lineNumber: 42, columnNumber: 7 },
        return: { type: function LoginForm() {}, return: null },
      },
    });
    fakes.setSendCommand(async (method, params) => {
      switch (method) {
        case "DOM.getNodeForLocation":
          return { backendNodeId: 7 };
        case "DOM.resolveNode":
          return { object: { objectId: "login-form" } };
        case "Runtime.callFunctionOn": {
          // Run the exact script the service sends over CDP, in a real DOM.
          const pageFunction = dom.window.eval(`(${String(params?.functionDeclaration)})`) as (this: Element) => unknown;
          return { result: { value: pageFunction.call(form as Element) } };
        }
        default:
          return {};
      }
    });

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.navigate({ url: "https://example.test/login", newTab: true });
    const result = await service.selectPoint({ x: 10, y: 10, includeScreenshot: false });
    const item = result.item;
    expect(item, "selection item").toBeTruthy();
    const metadata = item?.metadata as Record<string, unknown>;
    const html = String(metadata.html);
    const prompt = JSON.stringify(item);

    for (const secret of ["tok-123", "csrf-secret", "me@example.com", "private note", "__SECRET"]) {
      expect(prompt).not.toContain(secret);
    }
    expect(html).toContain("<form");
    expect(html).toContain('value="Sign in"');
    expect(metadata.attributes).toMatchObject({ "data-auth-token": "[redacted]", class: "card" });
    expect(item).toMatchObject({ sourceFile: "/repo/src/auth/LoginForm.tsx", sourceLine: 42 });
    expect(metadata.frameworkSource).toMatchObject({ framework: "react", confidence: "exact", componentStack: ["LoginForm"] });
  });

  it("navigate to a URL on the active tab stops inspect mode (CDP overlay desync fix)", async () => {
    fakes.setSendCommand(async () => ({}));

    const service = createBuiltInBrowserService({ onEvent: collector.onEvent });
    await service.navigate({ url: "https://example.test", newTab: true });

    await service.startInspect();
    expect(service.getStatus().isInspecting).toBe(true);

    const activeTabId = service.getStatus().activeTabId;
    if (!activeTabId) throw new Error("missing activeTabId");

    await service.navigate({ url: "https://example.test/two", tabId: activeTabId });

    expect(service.getStatus().isInspecting).toBe(false);
  });

});

/**
 * The soft "no tab" result the IPC boundary returns instead of an error.
 *
 * `registerIpc` narrows with `isBuiltInBrowserNoTabError` and then reads
 * `error.tabId` for its debug line, so the predicate has to prove the field is
 * there — not just that the name matches. A name-only match would hand those
 * two readers `undefined` under a type that says `string | null`, which is the
 * shape a second copy of this module (or an error rehydrated across a process
 * boundary) actually produces.
 */
describe("BuiltInBrowserNoTabError", () => {
  it("keeps the named tab in the message so a raw log still says which one lost", () => {
    const named = new BuiltInBrowserNoTabError("No browser tab is open", "tab-7");
    expect(named.tabId).toBe("tab-7");
    expect(named.message).toBe("No browser tab is open: tab-7");
    expect(named.reason).toBe("no_tab");

    const anonymous = new BuiltInBrowserNoTabError("No browser tab is open");
    expect(anonymous.tabId).toBeNull();
    // Nothing to append, so the message is not decorated with an empty suffix.
    expect(anonymous.message).toBe("No browser tab is open");
  });

  it("accepts a foreign copy only when it can actually answer `tabId`", () => {
    expect(isBuiltInBrowserNoTabError(new BuiltInBrowserNoTabError("x", "tab-1"))).toBe(true);

    // A second module copy: not `instanceof`, but it carries the field the
    // readers dereference.
    const foreign = Object.assign(new Error("x"), { name: "BuiltInBrowserNoTabError", tabId: null });
    expect(isBuiltInBrowserNoTabError(foreign)).toBe(true);

    // Same name, no field — narrowing this would be the unsound branch.
    const nameOnly = Object.assign(new Error("x"), { name: "BuiltInBrowserNoTabError" });
    expect(isBuiltInBrowserNoTabError(nameOnly)).toBe(false);
    expect(isBuiltInBrowserNoTabError(new Error("No browser tab is open"))).toBe(false);
    expect(isBuiltInBrowserNoTabError({ name: "BuiltInBrowserNoTabError", tabId: "t" })).toBe(false);
    expect(isBuiltInBrowserNoTabError(null)).toBe(false);
  });

  describe("narrow page note for agents", () => {
    const shownAt = (width: number) => ({ x: 0, y: 0, width, height: 696 });
    const tab = (over: Record<string, unknown> = {}) => ({
      id: "tab-7",
      emulation: null,
      devToolsMode: null,
      handoff: null,
      recording: null,
      lastPanelRect: shownAt(385),
      ...over,
    }) as unknown as Parameters<typeof narrowPageHint>[0];

    it.each([
      { name: "a page at least 640 px wide", over: {}, pageWidth: 640 },
      { name: "a device preset the agent chose", over: { emulation: { width: 390, height: 844 } }, pageWidth: 390 },
      { name: "a recording on the fixed viewport", over: { recording: { startedAt: "now" } }, pageWidth: 385 },
      { name: "a tab no pane ever showed", over: { lastPanelRect: null }, pageWidth: 385 },
    ])("adds no note for $name", ({ over, pageWidth }) => {
      expect(narrowPageHint(tab(over), pageWidth)).toBeNull();
    });

    it("falls back to the pane's settled width when the page width is unknown", () => {
      expect(narrowPageHint(tab({ lastPanelRect: shownAt(500) }), null)).toContain("500");
      expect(narrowPageHint(tab({ lastPanelRect: shownAt(900) }), null)).toBeNull();
    });
  });
});
