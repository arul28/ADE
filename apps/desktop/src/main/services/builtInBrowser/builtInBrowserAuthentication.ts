import { randomUUID } from "node:crypto";
import { BrowserWindow, dialog } from "electron";
import type {
  AuthInfo,
  BrowserWindowConstructorOptions,
  Certificate,
  AuthenticationResponseDetails,
  WebContents,
} from "electron";
import type { Logger } from "../logging/logger";
import { BRAND } from "../../../shared/brand";
import type { BuiltInBrowserHttpAuthChallenge } from "../../../shared/types/builtInBrowser";

type AgentIdentity = {
  laneId?: string | null;
  chatSessionId?: string | null;
};

export type HttpAuthCredentials = {
  username: string;
  password: string;
};

type HttpAuthPrompt = (input: {
  parent: BrowserWindow | null;
  details: AuthenticationResponseDetails;
  authInfo: AuthInfo;
  /** Aborted when the challenge was answered elsewhere: the prompt closes itself. */
  signal: AbortSignal;
}) => Promise<HttpAuthCredentials | null>;

type ClientCertificatePrompt = (input: {
  parent: BrowserWindow | null;
  url: string;
  certificates: Certificate[];
}) => Promise<Certificate | null>;

/** Who answered or ended a challenge, for the log line. */
export type HttpAuthSettledBy = "desktop" | "remote" | "navigation" | "closed";

/** The result of an answer from a viewer: refused when the id is not the pending challenge's. */
export type HttpAuthAnswerResult = { ok: true } | { ok: false; reason: "stale" };

/**
 * One tab's HTTP sign-ins (`login` events). The page waits on the first one
 * (`pending`), and the rest wait in order behind it.
 *
 * Each challenge settles exactly once, by whichever comes first: the
 * desktop's sign-in window, a viewer on another machine (`answer`), a new
 * main-frame navigation, or the tab closing. The others then see it gone: the
 * desktop's window closes itself, and viewers read `pending` again.
 */
export type BuiltInBrowserHttpAuthController = {
  pending: () => BuiltInBrowserHttpAuthChallenge | null;
  /** Sign in (credentials) or cancel (null), for the challenge with this id only. */
  answer: (challengeId: string, credentials: HttpAuthCredentials | null) => HttpAuthAnswerResult;
  /** Open the desktop's sign-in window for the pending challenge, if it has none open. */
  promptLocally: () => void;
  /** Called with the new pending challenge (or null) each time it changes. */
  subscribe: (listener: (challenge: BuiltInBrowserHttpAuthChallenge | null) => void) => () => void;
};

type ChallengeEntry = {
  challenge: BuiltInBrowserHttpAuthChallenge;
  details: AuthenticationResponseDetails;
  authInfo: AuthInfo;
  identity: AgentIdentity | null;
  /** Chromium's answers for every request this challenge covers (same host, realm and scheme). */
  callbacks: Array<(username?: string, password?: string) => void>;
  /** Closes the desktop's sign-in window; null while none is open. */
  closePrompt: AbortController | null;
  settled: boolean;
};

export function configureBuiltInBrowserAuthentication(args: {
  webContents: WebContents;
  resolveParentWindow: () => BrowserWindow | null;
  /**
   * The person at the desktop has this tab in front of them, so the sign-in
   * window may open now. Otherwise the challenge waits for a viewer on
   * another machine, or for the tab to come on screen (`promptLocally`).
   * Defaults to always.
   */
  isShownLocally?: () => boolean;
  getAgentIdentity: () => AgentIdentity | null;
  recordAuthenticatedOrigin: (url: string, identity: AgentIdentity | null) => void;
  getLogger?: () => Logger | null;
  promptHttpAuth?: HttpAuthPrompt;
  promptClientCertificate?: ClientCertificatePrompt;
}): BuiltInBrowserHttpAuthController {
  const logger = (): Logger | null => {
    try {
      return args.getLogger?.() ?? null;
    } catch {
      return null;
    }
  };

  const queue: ChallengeEntry[] = [];
  const listeners = new Set<(challenge: BuiltInBrowserHttpAuthChallenge | null) => void>();

  const notify = (): void => {
    const challenge = queue[0]?.challenge ?? null;
    for (const listener of [...listeners]) {
      try {
        listener(challenge);
      } catch (error) {
        logger()?.warn("built_in_browser.http_auth_listener_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  /** Ends one challenge once: Chromium gets the answer, the window closes, the next one comes up. */
  const settle = (entry: ChallengeEntry, credentials: HttpAuthCredentials | null, by: HttpAuthSettledBy): void => {
    if (entry.settled) return;
    entry.settled = true;
    const index = queue.indexOf(entry);
    const wasPending = index === 0;
    if (index >= 0) queue.splice(index, 1);
    entry.closePrompt?.abort();
    entry.closePrompt = null;
    const { origin, isProxy } = entry.challenge;
    if (credentials) {
      if (!isProxy) args.recordAuthenticatedOrigin(entry.details.url, entry.identity);
      logger()?.info("built_in_browser.http_auth_submitted", { origin, isProxy, by });
    } else {
      logger()?.info("built_in_browser.http_auth_cancelled", { origin, isProxy, by });
    }
    for (const callback of entry.callbacks) {
      try {
        if (credentials) callback(credentials.username, credentials.password);
        else callback();
      } catch (error) {
        // A request Chromium already dropped (a navigation replaced it).
        logger()?.warn("built_in_browser.http_auth_callback_failed", {
          origin,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (!wasPending) return;
    notify();
    if (queue[0]) promptLocally();
  };

  const settleAll = (by: HttpAuthSettledBy): void => {
    for (const entry of [...queue]) settle(entry, null, by);
  };

  function promptLocally(): void {
    const entry = queue[0];
    if (!entry || entry.settled || entry.closePrompt) return;
    if (args.webContents.isDestroyed?.()) return;
    if (args.isShownLocally && !args.isShownLocally()) return;
    const closePrompt = new AbortController();
    entry.closePrompt = closePrompt;
    void (args.promptHttpAuth ?? showHttpAuthPrompt)({
      parent: args.resolveParentWindow(),
      details: entry.details,
      authInfo: entry.authInfo,
      signal: closePrompt.signal,
    }).then((credentials) => {
      // Answered elsewhere first: the window closing is not a cancel.
      if (closePrompt.signal.aborted) return;
      settle(entry, credentials, "desktop");
    }).catch((error) => {
      if (closePrompt.signal.aborted) return;
      logger()?.warn("built_in_browser.http_auth_prompt_failed", {
        origin: entry.challenge.origin,
        isProxy: entry.challenge.isProxy,
        error: error instanceof Error ? error.message : String(error),
      });
      // The window failed to open; a viewer may still answer. Allow another try.
      if (entry.closePrompt === closePrompt) entry.closePrompt = null;
    });
  }

  args.webContents.on("login", (event, details, authInfo, callback) => {
    event.preventDefault();
    const identity = args.getAgentIdentity();
    const origin = safeOrigin(details.url);
    const realm = authInfo.realm?.trim() || null;
    logger()?.info("built_in_browser.http_auth_requested", {
      origin,
      isProxy: authInfo.isProxy,
      scheme: authInfo.scheme,
      realmPresent: Boolean(realm),
    });
    // Several requests for one protected area (a page and its images) take one answer.
    const same = queue.find((entry) => (
      entry.challenge.isProxy === authInfo.isProxy
      && entry.challenge.host === authInfo.host
      && entry.challenge.port === authInfo.port
      && entry.challenge.scheme === authInfo.scheme
      && entry.challenge.realm === realm
    ));
    if (same) {
      same.callbacks.push(callback);
      return;
    }
    const entry: ChallengeEntry = {
      challenge: {
        id: randomUUID(),
        url: details.url,
        origin,
        host: authInfo.host,
        port: authInfo.port,
        realm,
        scheme: authInfo.scheme,
        isProxy: authInfo.isProxy,
        requestedAt: new Date().toISOString(),
      },
      details,
      authInfo,
      identity,
      callbacks: [callback],
      closePrompt: null,
      settled: false,
    };
    queue.push(entry);
    if (queue[0] !== entry) return;
    notify();
    promptLocally();
  });

  // A new page replaces whatever the old one waited on, and Chromium drops
  // those requests. Same-document moves (a hash, pushState) keep it.
  args.webContents.on("did-start-navigation", (details: unknown) => {
    if (queue.length === 0) return;
    const record = (details && typeof details === "object" ? details : {}) as {
      isMainFrame?: boolean;
      isSameDocument?: boolean;
    };
    if (record.isMainFrame === false || record.isSameDocument === true) return;
    settleAll("navigation");
  });
  args.webContents.on("destroyed", () => settleAll("closed"));

  args.webContents.on("select-client-certificate", (event, url, certificates, callback) => {
    event.preventDefault();
    const identity = args.getAgentIdentity();
    const origin = safeOrigin(url);
    logger()?.info("built_in_browser.client_certificate_requested", {
      origin,
      certificateCount: certificates.length,
    });
    void (args.promptClientCertificate ?? showClientCertificatePrompt)({
      parent: args.resolveParentWindow(),
      url,
      certificates,
    }).then((certificate) => {
      if (!certificate || !certificates.includes(certificate)) {
        logger()?.info("built_in_browser.client_certificate_cancelled", { origin });
        (callback as (selected?: Certificate) => void)();
        return;
      }
      args.recordAuthenticatedOrigin(url, identity);
      logger()?.info("built_in_browser.client_certificate_selected", { origin });
      callback(certificate);
    }).catch((error) => {
      logger()?.warn("built_in_browser.client_certificate_prompt_failed", {
        origin,
        error: error instanceof Error ? error.message : String(error),
      });
      (callback as (selected?: Certificate) => void)();
    });
  });

  return {
    pending: () => queue[0]?.challenge ?? null,
    answer: (challengeId, credentials) => {
      const entry = queue[0];
      if (!entry || entry.settled || entry.challenge.id !== challengeId) return { ok: false, reason: "stale" };
      settle(entry, credentials, "remote");
      return { ok: true };
    },
    promptLocally,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

async function showHttpAuthPrompt(input: {
  parent: BrowserWindow | null;
  details: AuthenticationResponseDetails;
  authInfo: AuthInfo;
  signal: AbortSignal;
}): Promise<HttpAuthCredentials | null> {
  if (input.signal.aborted) return null;
  const origin = safeOrigin(input.details.url) ?? input.authInfo.host;
  const target = input.authInfo.isProxy ? `proxy ${input.authInfo.host}` : origin;
  const realm = input.authInfo.realm?.trim();
  const secure = input.authInfo.isProxy || isSecureUrl(input.details.url);
  const detail = [
    realm ? `Realm: ${realm}` : null,
    secure ? null : "Warning: this connection is not encrypted.",
    `${BRAND.NAME} passes these credentials directly to Chromium and does not store or log them.`,
  ].filter(Boolean).join("\n");
  const promptWindow = new BrowserWindow(httpAuthWindowOptions(input.parent));
  hardenPromptWindow(promptWindow);
  // Answered on another machine (or the page moved on) while this loads or waits.
  const closeWindow = (): void => {
    if (!promptWindow.isDestroyed()) promptWindow.close();
  };
  input.signal.addEventListener("abort", closeWindow, { once: true });
  try {
    await promptWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(httpAuthHtml(target, detail))}`);
  } catch (error) {
    input.signal.removeEventListener("abort", closeWindow);
    closeWindow();
    if (input.signal.aborted) return null;
    throw error;
  }
  if (input.signal.aborted || promptWindow.isDestroyed()) return null;

  return new Promise<HttpAuthCredentials | null>((resolve) => {
    let settled = false;
    const settle = (result: HttpAuthCredentials | null): void => {
      if (settled) return;
      settled = true;
      input.signal.removeEventListener("abort", closeWindow);
      resolve(result);
      closeWindow();
    };
    promptWindow.once("closed", () => settle(null));
    void promptWindow.webContents.executeJavaScript(`
      new Promise((resolve) => {
        const form = document.getElementById("auth-form");
        const cancel = document.getElementById("cancel");
        const username = document.getElementById("username");
        const password = document.getElementById("password");
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          resolve({ username: username.value, password: password.value });
        }, { once: true });
        cancel.addEventListener("click", () => resolve(null), { once: true });
      })
    `, true).then((result: unknown) => settle(normalizeCredentials(result)), () => settle(null));
    promptWindow.show();
    promptWindow.focus();
  });
}

async function showClientCertificatePrompt(input: {
  parent: BrowserWindow | null;
  url: string;
  certificates: Certificate[];
}): Promise<Certificate | null> {
  if (input.certificates.length === 0) return null;
  const buttons = input.certificates.map(formatCertificateLabel).concat("Cancel");
  const cancelId = buttons.length - 1;
  const options = {
    type: "question" as const,
    buttons,
    defaultId: cancelId,
    cancelId,
    noLink: true,
    message: `Choose a client certificate for ${safeOrigin(input.url) ?? "this site"}`,
    detail: "The selected certificate will be shared with this site for the current authentication request.",
  };
  const result = input.parent
    ? await dialog.showMessageBox(input.parent, options)
    : await dialog.showMessageBox(options);
  return input.certificates[result.response] ?? null;
}

function httpAuthWindowOptions(parent: BrowserWindow | null): BrowserWindowConstructorOptions {
  return {
    parent: parent ?? undefined,
    modal: Boolean(parent),
    show: false,
    width: 440,
    height: 330,
    minWidth: 400,
    minHeight: 300,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    title: "Sign in",
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
    },
  };
}

function hardenPromptWindow(promptWindow: BrowserWindow): void {
  promptWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  promptWindow.webContents.on("will-navigate", (event) => event.preventDefault());
}

function httpAuthHtml(target: string, detail: string): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; padding: 24px; background: Canvas; color: CanvasText; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 18px; color: GrayText; font-size: 13px; white-space: pre-line; }
    label { display: block; margin: 12px 0 5px; font-size: 13px; font-weight: 600; }
    input { box-sizing: border-box; width: 100%; padding: 8px 10px; border: 1px solid GrayText; border-radius: 6px; background: Field; color: FieldText; font: inherit; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
    button { padding: 7px 14px; border-radius: 6px; border: 1px solid GrayText; font: inherit; }
    button[type="submit"] { font-weight: 600; }
  </style>
</head>
<body>
  <h1>Sign in to ${escapeHtml(target)}</h1>
  <p>${escapeHtml(detail)}</p>
  <form id="auth-form">
    <label for="username">Username</label>
    <input id="username" name="username" autocomplete="username" autofocus>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password">
    <div class="actions">
      <button id="cancel" type="button">Cancel</button>
      <button type="submit">Sign in</button>
    </div>
  </form>
</body>
</html>`;
}

function normalizeCredentials(value: unknown): HttpAuthCredentials | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.username !== "string" || typeof record.password !== "string") return null;
  return { username: record.username, password: record.password };
}

function formatCertificateLabel(certificate: Certificate, index: number): string {
  const subject = certificate.subjectName?.trim() || `Certificate ${index + 1}`;
  const issuer = certificate.issuerName?.trim();
  return truncateLabel(issuer && issuer !== subject ? `${subject} — ${issuer}` : subject);
}

function truncateLabel(value: string): string {
  const maxLength = 90;
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 3)}...`;
}

function safeOrigin(value: string): string | null {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function isSecureUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}
