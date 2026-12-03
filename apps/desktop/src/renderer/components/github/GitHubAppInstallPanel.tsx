import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type {
  GitHubAccountAppStatus,
  GitHubAppDeviceAuthPollResult,
  GitHubAppDeviceAuthStartResult,
  GitHubAppInstallationStatus,
  GitHubAppUserAuthStatus,
  OpenProjectBinding,
} from "../../../shared/types";
import { ArrowClockwise, ArrowSquareOut, Check, CheckCircle, Copy, WarningCircle, WebhooksLogo } from "@phosphor-icons/react";
import { openExternalUrl } from "../../lib/openExternal";
import { IntegrationCard } from "../settings/integrations/IntegrationChrome";
import { Banner } from "../ui/notice";
import { confirmDialog } from "../ui/dialog";
import { COLORS, MONO_FONT, SANS_FONT, inlineBadge, outlineButton, primaryButton, fgTint } from "../lanes/laneDesignTokens";
import {
  deriveGithubAccountAuthState,
  deriveGithubRepoConnectionState,
  describeGithubAccountAxis,
  deviceAuthErrorCopy,
  deviceAuthMessageCopy,
  githubRepoIssueCopy,
  isGithubRateLimitMessage,
  isGithubAppUserAuthSupported,
  isGithubRepoAccessPending,
  resolveGithubAppAccountAxis,
  type GithubAccountAuthState,
  type GithubAccountAxisTone,
} from "../../lib/githubIntegrationStatus";
import { publishGithubAppInstallationStatus } from "../../lib/githubAppInstallSync";
import { accountReadStamp, isAccountReadCurrent } from "../../state/accountScopedStorage";
import { useGithubAppUserAuth } from "../../lib/useGithubAppUserAuth";
import {
  githubSignInFailureDetail,
  cancelGithubAccountAppSignIn,
  refreshGithubAccountApp,
  signOutGithubAccountApp,
  startGithubAccountAppSignIn,
  useGithubAccountApp,
  type GithubAccountAppSignInPhase,
} from "../../lib/useGithubAccountApp";
import { isGithubServiceUnavailable } from "../../../shared/githubServiceHealth";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";
import { GITHUB_APP_INSTALL_URL, GITHUB_APP_SLUG } from "../../../shared/github/githubAppIdentity";

const ADE_GITHUB_APP_NAME = BRAND.NAME;
const GITHUB_APP_INSTALLATIONS_URL = "https://github.com/settings/installations";
const POST_AUTH_STATUS_RETRY_DELAYS_MS = [1_500, 3_000, 6_000] as const;

type GitHubAppInstallPanelProps = {
  variant?: "settings" | "onboarding";
  /**
   * The machine whose GitHub App credential this panel shows and changes.
   * Null reads through the tab's own binding (onboarding, This computer).
   * Mount it with a `key` per machine (Settings keys the whole GitHub section)
   * so a pending device code cannot carry over to another machine.
   */
  pin?: OpenProjectBinding | null;
  /**
   * The ADE account's GitHub App sign-in as this machine sees it (from the
   * machine's GitHub status): the login mismatch with this machine's own
   * sign-in lives here. Absent on onboarding and from older runtimes.
   */
  accountApp?: GitHubAccountAppStatus | null;
  /** True when the pinned remote machine is an older runtime that cannot use the account App sign-in. */
  machineCannotUseAccountApp?: boolean;
  /** The account's sign-in changed: re-read the machine's GitHub status. */
  onAccountAppChanged?: () => void;
};

export function GitHubAppInstallPanel({
  variant = "settings",
  pin = null,
  accountApp = null,
  machineCannotUseAccountApp = false,
  onAccountAppChanged,
}: GitHubAppInstallPanelProps) {
  const compact = variant === "onboarding";
  const [status, setStatus] = useState<GitHubAppInstallationStatus | null>(null);
  // Shared with the Settings connection ladder, so disconnecting here updates
  // the badge there instead of leaving it reporting a removed authorization.
  const {
    appAuth,
    loaded: appAuthLoaded,
    refresh: refreshAppAuth,
    set: setAppAuth,
  } = useGithubAppUserAuth(pin);
  const [deviceSession, setDeviceSession] = useState<GitHubAppDeviceAuthStartResult | null>(null);
  const [deviceMessage, setDeviceMessage] = useState<string | null>(null);
  // A failed sign-in step; shown as an error, apart from progress messages.
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [deviceCodeCopied, setDeviceCodeCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [disconnectArmed, setDisconnectArmed] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const autoRenewCountRef = useRef(0);
  const copyFeedbackTimeoutRef = useRef<number | null>(null);
  const appAuthRef = useRef<GitHubAppUserAuthStatus | null>(null);
  const statusRequestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  appAuthRef.current = appAuth;

  /**
   * `userRequested`: a person pressed Check again. The first request then asks
   * the ADE account once even when its last answer was a refusal; the waits
   * after an authorization stay ordinary reads.
   */
  const loadStatus = useCallback(async (
    forceRefresh = false,
    opts: { retryAfterAuthorization?: boolean; userRequested?: boolean } = {},
  ) => {
    if (!window.ade?.github?.getAppInstallationStatus) return;
    const requestSeq = statusRequestSeqRef.current + 1;
    statusRequestSeqRef.current = requestSeq;
    const readStamp = accountReadStamp();
    setLoading(true);
    let latestStatus: GitHubAppInstallationStatus | null = null;
    try {
      const attemptCount = opts.retryAfterAuthorization
        ? POST_AUTH_STATUS_RETRY_DELAYS_MS.length + 1
        : 1;
      // A press also reads the account's sign-in again: another computer
      // may have connected a different GitHub user since the last read.
      if (opts.userRequested) void refreshGithubAccountApp();
      for (let attempt = 0; attempt < attemptCount; attempt += 1) {
        latestStatus = await window.ade.github.getAppInstallationStatus({
          forceRefresh: forceRefresh || attempt > 0,
          ...(opts.userRequested && attempt === 0 ? { userRequested: true } : {}),
        }, pin);
        if (!mountedRef.current || statusRequestSeqRef.current !== requestSeq) return;
        setStatus(latestStatus);
        if (isAccountReadCurrent(readStamp)) {
          publishGithubAppInstallationStatus(pin, latestStatus);
        }
        if (!opts.retryAfterAuthorization || !isGithubRepoAccessPending(latestStatus)) break;
        const retryDelay = POST_AUTH_STATUS_RETRY_DELAYS_MS[attempt];
        if (retryDelay == null) break;
        setDeviceMessage("GitHub authorization is complete. Waiting for repository access to appear...");
        await sleepMs(retryDelay);
        if (!mountedRef.current || statusRequestSeqRef.current !== requestSeq) return;
      }
    } catch (error) {
      if (!mountedRef.current || statusRequestSeqRef.current !== requestSeq) return;
      setStatus({
        repo: null,
        appName: ADE_GITHUB_APP_NAME,
        appSlug: GITHUB_APP_SLUG,
        installUrl: GITHUB_APP_INSTALL_URL,
        manageUrl: GITHUB_APP_INSTALLATIONS_URL,
        relayConfigured: false,
        installed: false,
        state: "error",
        installationId: null,
        repositorySelection: null,
        lastSeenAt: null,
        webhookEvents: [],
        missingWebhookEvents: [],
        webhookState: "unknown",
        webhookLastSeenAt: null,
        checkedAt: new Date().toISOString(),
        error: plainErrorText(error, `${BRAND.NAME} couldn't check the GitHub app.`),
        // The call itself failed, so nothing was learned about the account.
        appUserAuthFailure: null,
      });
    } finally {
      const isCurrentRequest = () => mountedRef.current && statusRequestSeqRef.current === requestSeq;
      // Read auth state AFTER the status call (success or failure): an
      // expired stored token can be cleared during the status check, and the
      // panel must reflect that immediately.
      if (isCurrentRequest()) {
        // Forced: this read has to have started after the status call, or it
        // joins one from before it and reports the credential that check
        // replaced.
        await refreshAppAuth({ force: true });
        if (isCurrentRequest()) {
          if (opts.retryAfterAuthorization) {
            setDeviceMessage(
              latestStatus && isGithubRepoAccessPending(latestStatus)
                ? "GitHub authorization is complete. Repository access is still warming up; use Check again in a moment."
                : null,
            );
          }
          setLoading(false);
        }
      }
    }
  }, [pin, refreshAppAuth]);

  const startAppAuthorization = useCallback(async () => {
    autoRenewCountRef.current = 0;
    if (!window.ade?.github?.startAppUserDeviceAuth) return;
    setAuthLoading(true);
    setDeviceMessage(null);
    setDeviceError(null);
    setDeviceCodeCopied(false);
    try {
      const session = await window.ade.github.startAppUserDeviceAuth(pin);
      setDeviceSession(session);
      // The code is approved in a browser, which is always This computer's.
      openExternalUrl(session.verificationUriComplete ?? session.verificationUri);
    } catch (error) {
      setDeviceError(deviceAuthErrorCopy(error));
    } finally {
      setAuthLoading(false);
    }
  }, [pin]);

  const disconnectAppAuthorization = useCallback(async () => {
    if (!window.ade?.github?.clearAppUserAuth) return;
    setDisconnecting(true);
    try {
      const next = await window.ade.github.clearAppUserAuth(pin);
      setAppAuth(next ?? null);
      setDeviceSession(null);
      setDeviceError(null);
      setDeviceMessage(`${BRAND.NAME}'s GitHub authorization was removed on this machine.`);
    } catch (error) {
      setDeviceError(deviceAuthErrorCopy(error));
    } finally {
      setDisconnecting(false);
      setDisconnectArmed(false);
    }
  }, [pin, setAppAuth]);

  const disconnectAppAuthorizationRef = useRef<(() => Promise<void>) | null>(null);
  disconnectAppAuthorizationRef.current = disconnectAppAuthorization;

  const copyDeviceCode = useCallback(async () => {
    if (!deviceSession) return;
    try {
      await navigator.clipboard.writeText(deviceSession.userCode);
      setDeviceCodeCopied(true);
      if (copyFeedbackTimeoutRef.current != null) {
        window.clearTimeout(copyFeedbackTimeoutRef.current);
      }
      copyFeedbackTimeoutRef.current = window.setTimeout(() => {
        setDeviceCodeCopied(false);
        copyFeedbackTimeoutRef.current = null;
      }, 1500);
    } catch (error) {
      setDeviceMessage(plainErrorText(error, `${BRAND.NAME} couldn't copy the code.`));
    }
  }, [deviceSession]);

  useEffect(() => {
    if (!deviceSession || !window.ade?.github?.pollAppUserDeviceAuth) return;
    let cancelled = false;
    const timeout = window.setTimeout(async () => {
      let result: GitHubAppDeviceAuthPollResult | null = null;
      try {
        result = await window.ade.github.pollAppUserDeviceAuth({ sessionId: deviceSession.sessionId }, pin);
      } catch (error) {
        result = {
          status: "error",
          intervalSec: null,
          message: deviceAuthErrorCopy(error),
          authStatus: appAuthRef.current,
        };
      }
      if (cancelled || !result) return;
      setAppAuth(result.authStatus);
      if (result.status === "pending" || result.status === "slow_down") {
        setDeviceMessage(deviceAuthMessageCopy(result.message));
        setDeviceSession({ ...deviceSession, intervalSec: result.intervalSec ?? deviceSession.intervalSec });
        return;
      }
      if (result.status === "expired") {
        if (autoRenewCountRef.current >= 3 || !window.ade?.github?.startAppUserDeviceAuth) {
          setDeviceSession(null);
          setDeviceMessage(`Code expired. Click Authorize ${BRAND.NAME} to get a new code.`);
          return;
        }
        try {
          const nextSession = await window.ade.github.startAppUserDeviceAuth(pin);
          if (cancelled) return;
          autoRenewCountRef.current += 1;
          setDeviceSession(nextSession);
          setDeviceMessage("Previous code expired — use this new code.");
        } catch (error) {
          if (cancelled) return;
          setDeviceSession(null);
          setDeviceError(deviceAuthErrorCopy(error));
        }
        return;
      }
      setDeviceSession(null);
      if (result.status !== "authorized") {
        setDeviceMessage(null);
        setDeviceError(deviceAuthMessageCopy(result.message));
        return;
      }
      autoRenewCountRef.current = 0;
      setDeviceError(null);
      setDeviceMessage("GitHub authorization is complete. Checking repository access...");
      await loadStatus(true, { retryAfterAuthorization: true });
      // Post-fix auto-heal: now that the App is authorized, kick a one-shot
      // reconcile so this project's PR badges light up without a manual refresh.
      // Swallow rejections (e.g. a project transition tearing down the runtime)
      // so this fire-and-forget can never surface as an unhandled rejection.
      if (pin) void window.ade?.prs?.reconcileNow?.(pin).catch(() => {});
    }, Math.max(1, deviceSession.intervalSec) * 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [deviceSession, loadStatus, pin, setAppAuth]);

  useEffect(() => {
    setDeviceCodeCopied(false);
  }, [deviceSession?.sessionId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      statusRequestSeqRef.current += 1;
      if (copyFeedbackTimeoutRef.current != null) {
        window.clearTimeout(copyFeedbackTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  // This machine's own (device-code) App sign-in.
  const ownAccountState = deriveGithubAccountAuthState(appAuth);
  // The ADE account's App sign-in replaces the device code once this machine
  // has no sign-in of its own and the account directory offers it. With an
  // own sign-in, the device-code rows stay as they were (it moves to the
  // account in the background).
  const accountAppUi = useGithubAccountApp();
  const resolvedAccount = resolveGithubAppAccountAxis({
    appAuth,
    appAuthLoaded,
    accountAppStatus: accountAppUi.status,
    accountAppLoaded: accountAppUi.loaded,
    machineAccountApp: accountApp,
    machineCannotUseAccountApp,
  });
  const accountChecking = resolvedAccount.state === "checking";
  const useAccountFlow = resolvedAccount.source === "account" && !accountChecking;
  // Two independent axes, derived by the shared helper so Settings and the
  // banner can never disagree. When the account server is temporarily
  // unavailable, treat the repo axis as blocked (not missing) so it never
  // blames the user's setup.
  const accountState: GithubAccountAuthState =
    resolvedAccount.state === "checking" || resolvedAccount.state === "unavailable"
      ? "blocked"
      : resolvedAccount.state;
  const repoState = deriveGithubRepoConnectionState(status, accountState);
  const appAuthorized = resolvedAccount.state === "valid";
  const repoLabel = status?.repo ? `${status.repo.owner}/${status.repo.name}` : null;

  const accountSignInDone = useCallback(() => {
    setDeviceError(null);
    setDeviceMessage(`GitHub is connected to your ${BRAND.NAME} account. Checking repository access...`);
    onAccountAppChanged?.();
    void loadStatus(true, { retryAfterAuthorization: true });
    if (pin) void window.ade?.prs?.reconcileNow?.(pin).catch(() => {});
  }, [loadStatus, onAccountAppChanged, pin]);

  const startAccountSignIn = useCallback(() => {
    setDeviceMessage(null);
    setDeviceError(null);
    void startGithubAccountAppSignIn(accountSignInDone);
  }, [accountSignInDone]);

  const disconnectAccountApp = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: `Disconnect GitHub from your ${BRAND.NAME} account?`,
      message: `Every computer on your ${BRAND.NAME} account stops using this sign-in. Live pull request updates stop until you connect again.`,
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!confirmed) return;
    setDisconnecting(true);
    try {
      const result = await signOutGithubAccountApp();
      if (result.superseded) return;
      if (!result.ok) {
        setDeviceError(`${BRAND.NAME} couldn't disconnect GitHub. Check your connection and try again.`);
        return;
      }
      setDeviceError(null);
      setDeviceMessage(result.deletedAtGitHub
        ? `GitHub is disconnected from your ${BRAND.NAME} account.`
        : `GitHub is disconnected from your ${BRAND.NAME} account. GitHub didn't answer, so also remove ${BRAND.NAME} from your authorized GitHub apps.`);
      onAccountAppChanged?.();
      void loadStatus(true);
    } finally {
      setDisconnecting(false);
    }
  }, [loadStatus, onAccountAppChanged]);

  // "Use @y here": drop this machine's own sign-in (ADE deletes it at GitHub)
  // so the machine uses the account's.
  const switchToAccountSignIn = useCallback(async () => {
    await disconnectAppAuthorizationRef.current?.();
    setDeviceMessage(null);
    onAccountAppChanged?.();
    void loadStatus(true, { retryAfterAuthorization: true });
  }, [loadStatus, onAccountAppChanged]);

  // Settings draws its buttons with the modern settings classes; onboarding
  // keeps the compact inline styles it was designed with.
  const secondaryBtnStyle = compact ? outlineButton(compactSecondaryButtonStyle) : undefined;
  const primaryBtnStyle = compact ? primaryButton(compactPrimaryButtonStyle) : undefined;
  const secondaryBtnProps = compact ? {} : { className: "ade-modern-btn" };
  const primaryBtnProps = compact ? {} : { className: "ade-modern-btn", "data-tone": "primary" };

  const accountPhase = accountAppUi.phase;
  const accountFlowBusy = accountPhase.kind === "starting" || accountPhase.kind === "waiting";
  const authBusy = authLoading || Boolean(deviceSession) || (useAccountFlow && accountFlowBusy);
  const account = useAccountFlow
    ? accountFlowAxis(
      resolvedAccount.state === "checking" ? "missing" : resolvedAccount.state,
      resolvedAccount.accountAppSummary?.githubLogin ?? accountAppUi.status?.githubLogin ?? null,
      accountAppUi.supported,
    )
    : describeGithubAccountAxis(accountChecking ? "checking" : accountState, appAuth);
  // No button in the states ADE recovers from on its own. Offering one while
  // GitHub has the account paused is what sent users back through the device
  // flow against the very endpoint that was refusing them.
  const accountCta = account.cta ? (
    <button
      type="button"
      style={account.cta === "authorize" ? primaryBtnStyle : secondaryBtnStyle}
      {...(account.cta === "authorize" ? primaryBtnProps : secondaryBtnProps)}
      onClick={() => (useAccountFlow ? startAccountSignIn() : void startAppAuthorization())}
      disabled={authBusy}
    >
      <ArrowSquareOut size={12} weight="bold" />
      {useAccountFlow
        ? (accountFlowBusy ? "Waiting for GitHub" : account.cta === "authorize" ? "Connect GitHub" : "Connect again")
        : authBusy ? "Authorizing" : account.cta === "authorize" ? `Authorize ${BRAND.NAME}` : "Re-authorize"}
    </button>
  ) : null;

  // Unobtrusive by design: a plain muted control, and only where there is
  // something to disconnect. Two clicks, because clearing the credential stops
  // real-time updates until the user goes through the device flow again.
  const showDisconnect = ownAccountState !== "missing"
    && !accountChecking
    && !deviceSession
    // Hosts without the clear action (older brains) must not show a control
    // that silently does nothing — and neither must the web client, whose stub
    // implements the call but has no credential to clear. Both are judged by
    // one mechanism, so a new stub cannot pass half of the check.
    && typeof window.ade?.github?.clearAppUserAuth === "function"
    && isGithubAppUserAuthSupported(appAuth);
  const legacyDisconnectControl = showDisconnect ? (
    disconnectArmed ? (
      <>
        <button
          type="button"
          // Arming unmounts the button that was focused, which drops keyboard
          // focus to the document body mid-way through a destructive action.
          // Focus lands on Cancel, never on Confirm: the key that armed this is
          // still down, and a repeat of it must not clear the credential.
          autoFocus
          style={quietButtonStyle}
          onClick={() => setDisconnectArmed(false)}
          disabled={disconnecting}
        >
          Cancel
        </button>
        <button
          type="button"
          style={secondaryBtnStyle}
          {...secondaryBtnProps}
          onClick={() => void disconnectAppAuthorization()}
          disabled={disconnecting}
        >
          {disconnecting ? "Disconnecting" : "Confirm disconnect"}
        </button>
      </>
    ) : (
      // In Settings it is an outlined danger button in the same action column
      // as the repo row's buttons; onboarding keeps the quiet inline control.
      <button
        type="button"
        style={compact ? quietButtonStyle : undefined}
        {...(compact ? {} : { className: "ade-modern-btn", "data-variant": "link" })}
        onClick={() => setDisconnectArmed(true)}
      >
        Disconnect
      </button>
    )
  ) : null;
  // The account's sign-in: one control, behind a confirm (it stops every computer of the account).
  const accountDisconnectControl = useAccountFlow && accountAppUi.connected ? (
    <button
      type="button"
      style={compact ? quietButtonStyle : undefined}
      {...(compact ? {} : { className: "ade-modern-btn", "data-variant": "link" })}
      onClick={() => void disconnectAccountApp()}
      disabled={disconnecting}
    >
      {disconnecting ? "Disconnecting" : "Disconnect"}
    </button>
  ) : null;
  const disconnectControl = useAccountFlow ? accountDisconnectControl : legacyDisconnectControl;
  const accountFlowNotes = useAccountFlow ? accountFlowPhaseNote(accountPhase, compact) : null;
  // This machine's own sign-in is a different GitHub user than the account's:
  // ADE keeps this machine's and asks (decision C4).
  const loginMismatchNotice = !compact && accountApp?.loginMismatch && ownAccountState !== "missing" && accountApp.githubLogin ? (
    <Banner
      layout="inline"
      model={{
        id: "github-account-app-login-mismatch",
        tone: "info",
        title: `This computer uses GitHub @${accountApp.localLogin ?? appAuth?.userLogin ?? "unknown"}. Your ${BRAND.NAME} account uses @${accountApp.githubLogin}.`,
        detail: `${BRAND.NAME} keeps using this computer's sign-in until you choose.`,
        actions: [{ label: `Use @${accountApp.githubLogin} here`, onClick: () => void switchToAccountSignIn() }],
      }}
    />
  ) : null;

  const recheckButton = (primaryStyle: boolean) => (
    <button
      type="button"
      style={primaryStyle ? primaryBtnStyle : secondaryBtnStyle}
      {...(primaryStyle ? primaryBtnProps : secondaryBtnProps)}
      onClick={() => void loadStatus(true, { retryAfterAuthorization: appAuthorized, userRequested: true })}
      disabled={loading}
    >
      <ArrowClockwise size={12} weight="bold" className={loading ? "ade-icon-spin" : undefined} />
      {loading ? "Checking" : "Check again"}
    </button>
  );
  const installButton = (
    <button type="button" style={primaryBtnStyle} {...primaryBtnProps} onClick={() => openExternalUrl(status?.installUrl ?? GITHUB_APP_INSTALL_URL)}>
      <ArrowSquareOut size={12} weight="bold" />
      Install
    </button>
  );
  const manageButton = (
    <button type="button" style={secondaryBtnStyle} {...secondaryBtnProps} onClick={() => openExternalUrl(status?.manageUrl ?? GITHUB_APP_INSTALLATIONS_URL)}>
      Manage
    </button>
  );

  const repo = repoView(repoState, repoLabel, loading, status?.error ?? null, accountState);
  const repoActions: ReactNode[] = (() => {
    switch (repoState) {
      case "connected":
        return [manageButton, recheckButton(false)];
      case "webhook_off":
        return [manageButton, recheckButton(false)];
      case "not_installed":
        return [installButton, manageButton, recheckButton(false)];
      case "access_pending":
        return [recheckButton(true)];
      // Install and Manage would both be guesses while the account axis is
      // unresolved: ADE has not been able to check the installation at all.
      case "waiting_on_account":
        return [recheckButton(false)];
      case "no_repo":
        return [recheckButton(false)];
      default:
        return [manageButton, recheckButton(false)];
    }
  })();

  // `webhookEvents` is required and always normalized, so the `?.` guards only
  // a host or adapter that answers with some other shape, where reading
  // `.length` would throw.
  const showWebhookEvents = repoState === "connected" && (status?.webhookEvents?.length ?? 0) > 0;

  const blocks = (
  <div style={compact ? blocksWrapStyle(compact) : undefined} className={compact ? undefined : "ade-ig-rows"}>
    <section style={axisBlockStyle}>
      <div style={axisTopRowStyle}>
        <span style={axisHeadingStyle}>{compact ? `Account · ${BRAND.NAME} for GitHub` : "Your authorization"}</span>
        {renderPill(accountPill(account.tone, account.label), !compact)}
      </div>
      <div style={axisBodyRowStyle}>
        <p style={axisSubtextStyle}>{account.subtext}</p>
        {!accountChecking && (accountCta || disconnectControl) ? (
          <div style={axisActionsStyle}>
            {disconnectControl}
            {accountCta}
          </div>
        ) : null}
      </div>
      {account.note ? <p style={authMessageStyle}>{account.note}</p> : null}
      {disconnectArmed ? (
        <p style={authMessageStyle}>
          Disconnecting removes {BRAND.NAME}'s GitHub authorization on this machine. Real-time pull request updates stop until you authorize again.
        </p>
      ) : null}

      {deviceSession ? (
        <div style={deviceAuthBlockStyle}>
          <p style={deviceInstructionStyle}>
            Enter this code at{" "}
            <button type="button" style={deviceLinkButtonStyle} onClick={() => openExternalUrl(deviceSession.verificationUri)}>
              github.com/login/device
            </button>
          </p>
          <button type="button" style={deviceCodeStyle} onClick={() => void copyDeviceCode()} aria-label={`Copy GitHub code ${deviceSession.userCode}`}>
            {compact ? <span style={deviceLabelStyle}>GitHub code</span> : null}
            {compact ? (
              <span style={deviceValueStyle}>{deviceSession.userCode}</span>
            ) : (
              <span className="ade-ig-code" aria-hidden="true">
                {[...deviceSession.userCode].map((char, index) => (char === "-" ? <i key={index} /> : <span key={index}>{char}</span>))}
              </span>
            )}
            <span style={deviceCopyIconStyle} aria-hidden="true">
              {deviceCodeCopied ? <Check size={12} weight="bold" /> : <Copy size={12} weight="bold" />}
            </span>
          </button>
          {deviceMessage ? null : <p style={authMessageStyle}>Waiting for GitHub authorization…</p>}
        </div>
      ) : null}
      {deviceMessage ? <p style={authMessageStyle}>{deviceMessage}</p> : null}
      {deviceError ? <p style={{ ...authMessageStyle, color: COLORS.danger }}>{deviceError}</p> : null}
      {accountFlowNotes}
      {!useAccountFlow && accountState === "missing" && !deviceSession && !accountChecking ? (
        <p style={authMessageStyle}>Authorize once so {BRAND.NAME} can check which repositories the app is installed on.</p>
      ) : null}
    </section>

    {compact ? <div style={axisDividerStyle} /> : null}

    <section style={axisBlockStyle}>
      <div style={axisTopRowStyle}>
        <span style={axisHeadingStyle}>{compact ? (repoLabel ? `This repo · ${repoLabel}` : "This repo") : "This repository"}</span>
        {renderPill(repo.pill, !compact)}
      </div>
      <div style={axisBodyRowStyle}>
        <p style={axisSubtextStyle}>{repo.subtext}</p>
        <div style={axisActionsStyle}>
          {repoActions.map((action, index) => (
            <span key={index} style={{ display: "inline-flex" }}>
              {action}
            </span>
          ))}
        </div>
      </div>

      {showWebhookEvents ? (
        <div style={eventChipRowStyle}>
          {status!.webhookEvents.map((event) => (
            <span key={event} style={eventChipStyle}>
              {event}
            </span>
          ))}
        </div>
      ) : null}
    </section>
  </div>
  );

  // In Settings the panel is two steps on the GitHub page, each with what
  // it is waiting on and the one button that moves it forward.
  if (!compact) {
    // Check again lives in the card's head here, so a step only shows it
    // when it is the one thing to do (access still warming up).
    const settingsRepoActions: ReactNode[] = repoState === "not_installed"
      ? [installButton, manageButton]
      : repoState === "access_pending"
        ? [recheckButton(true)]
        : repoState === "waiting_on_account" || repoState === "no_repo"
          ? []
          : [manageButton];
    const authorizedDone = accountState === "valid";
    const repoDone = repoState === "connected";
    const deviceBlock = deviceSession ? (
      <div className="ade-ig-device">
        <p className="ade-ig-note">
          Enter this code on{" "}
          <button type="button" className="ade-ig-link" onClick={() => openExternalUrl(deviceSession.verificationUri)}>
            github.com/login/device <ArrowSquareOut size={11} />
          </button>
        </p>
        <button
          type="button"
          className="ade-ig-code-btn"
          onClick={() => void copyDeviceCode()}
          aria-label={`Copy GitHub code ${deviceSession.userCode}`}
          title="Copy code"
        >
          <span className="ade-ig-code" aria-hidden="true">
            {[...deviceSession.userCode].map((char, index) => (char === "-" ? <i key={index} /> : <span key={index}>{char}</span>))}
          </span>
          {deviceCodeCopied ? <Check size={13} weight="bold" /> : <Copy size={13} weight="bold" />}
        </button>
        {deviceMessage ? null : <p className="ade-ig-note"><span className="ade-ig-dot" data-tone="checking" /> Waiting for you to approve on GitHub…</p>}
      </div>
    ) : null;
    return (
      <IntegrationCard
        icon={<WebhooksLogo size={16} weight="duotone" />}
        title={`${BRAND.NAME} for GitHub app`}
        hint={`A read-only GitHub app that tells ${BRAND.NAME} the moment a pull request, review or check changes.`}
        badge={repoDone && authorizedDone ? renderPill({ tone: "ok", color: "", label: "Live updates on" }, true) : null}
        tone={deviceSession ? "focus" : undefined}
        actions={(
          <button
            type="button"
            className="ade-modern-btn"
            data-variant="ghost"
            data-icon="true"
            aria-label="Check again"
            title="Check again"
            onClick={() => void loadStatus(true, { retryAfterAuthorization: appAuthorized, userRequested: true })}
            disabled={loading}
          >
            <ArrowClockwise size={13} className={loading ? "ade-icon-spin" : undefined} />
          </button>
        )}
      >
        <ol className="ade-ig-steps">
          <li className="ade-ig-step" data-done={authorizedDone ? "true" : undefined}>
            <span className="ade-ig-step-num" aria-hidden>{authorizedDone ? <Check size={11} weight="bold" /> : 1}</span>
            <div className="ade-ig-step-main">
              <div className="ade-ig-step-head">
                <b>{useAccountFlow ? "Connect GitHub" : `Authorize ${BRAND.NAME}`}</b>
                {accountChecking ? null : renderPill(accountPill(account.tone, account.label), true)}
              </div>
              <p className="ade-ig-note">
                {!useAccountFlow && accountState === "missing" && !accountChecking
                  ? `Sign in once on GitHub so ${BRAND.NAME} can see where the app is installed.`
                  : account.subtext}
              </p>
              {account.note ? <p className="ade-ig-note">{account.note}</p> : null}
              {disconnectArmed ? (
                <p className="ade-ig-note">Live updates stop on this machine until you authorize again.</p>
              ) : null}
              {loginMismatchNotice}
              {deviceBlock}
              {accountFlowNotes}
              {deviceMessage ? <p className="ade-ig-note">{deviceMessage}</p> : null}
              {deviceError ? (
                <Banner layout="inline" model={{ id: "github-app-auth-error", tone: "error", title: "GitHub authorization didn't finish", detail: deviceError }} />
              ) : null}
              {!accountChecking && (accountCta || disconnectControl) ? (
                <div className="ade-ig-step-actions">
                  {accountCta}
                  {disconnectControl}
                </div>
              ) : null}
            </div>
          </li>
          <li className="ade-ig-step" data-done={repoDone ? "true" : undefined} data-waiting={!authorizedDone ? "true" : undefined}>
            <span className="ade-ig-step-num" aria-hidden>{repoDone ? <Check size={11} weight="bold" /> : 2}</span>
            <div className="ade-ig-step-main">
              <div className="ade-ig-step-head">
                <b>{repoLabel ? <>Install on <span className="ade-ig-mono">{repoLabel}</span></> : "Install on this repository"}</b>
                {renderPill(repo.pill, true)}
              </div>
              <p className="ade-ig-note">{repo.subtext}</p>
              <div className="ade-ig-step-actions">
                {settingsRepoActions.map((action, index) => (
                  <span key={index} style={{ display: "inline-flex" }}>{action}</span>
                ))}
              </div>
            </div>
          </li>
        </ol>
      </IntegrationCard>
    );
  }

  return (
    <div style={onboardingRootStyle}>
      <div style={compactHeaderStyle}>
        <div style={iconStyle(compact)}>
          <WebhooksLogo size={15} weight="duotone" />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <span style={titleStyle}>{BRAND.NAME} for GitHub</span>
          <p style={descriptionStyle}>Webhook-backed, real-time pull request updates — independent of your account token.</p>
        </div>
      </div>
      {blocks}
    </div>
  );
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

// --- Presentational derivations for the two axis blocks ---

type PillTone = "ok" | "warn" | "pending" | "neutral";
type PillSpec = { tone: PillTone; color: string; label: string };

/** The account row when the ADE account's sign-in is the one this machine uses. */
function accountFlowAxis(
  state: GithubAccountAuthState | "unavailable",
  login: string | null,
  directoryAvailable: boolean,
) {
  if (state === "valid") {
    return {
      tone: "ok" as const,
      label: "Connected",
      subtext: login
        ? `Connected to your ${BRAND.NAME} account as @${login}. Your other computers use it too.`
        : `Connected to your ${BRAND.NAME} account. Your other computers use it too.`,
      cta: null,
      note: null,
    };
  }
  if (state === "unavailable") {
    return {
      tone: "neutral" as const,
      label: "Unavailable",
      subtext: `${BRAND.NAME} can't reach your account right now. Check again in a moment.`,
      cta: null,
      note: null,
    };
  }
  if (state === "needs_reauth") {
    return {
      tone: "warn" as const,
      label: "Connect again",
      subtext: "Your GitHub connection ended. Connect GitHub again to keep live updates.",
      cta: directoryAvailable ? ("reauthorize" as const) : null,
      note: directoryAvailable ? null : `${BRAND.NAME} can't reach your account right now. Check again in a moment.`,
    };
  }
  return {
    tone: "neutral" as const,
    label: "Not connected",
    subtext: `Sign in once on GitHub. Every computer on your ${BRAND.NAME} account uses this sign-in.`,
    cta: directoryAvailable ? ("authorize" as const) : null,
    note: directoryAvailable ? null : `${BRAND.NAME} can't reach your account right now. Check again in a moment.`,
  };
}

/** Where a connect through the browser stands, under the account row. */
function accountFlowPhaseNote(phase: GithubAccountAppSignInPhase, compact: boolean): ReactNode {
  if (phase.kind === "waiting") {
    return (
      <p className={compact ? undefined : "ade-ig-note"} style={compact ? authMessageStyle : undefined}>
        {compact ? null : <span className="ade-ig-dot" data-tone="checking" />} Finish signing in on GitHub in your browser.{" "}
        <button
          type="button"
          className={compact ? undefined : "ade-ig-link"}
          style={compact ? deviceLinkButtonStyle : undefined}
          onClick={() => cancelGithubAccountAppSignIn()}
        >
          Cancel
        </button>
      </p>
    );
  }
  if (phase.kind !== "failed") return null;
  const detail = githubSignInFailureDetail(phase);
  if (compact) return <p style={{ ...authMessageStyle, color: COLORS.danger }}>{detail}</p>;
  return <Banner layout="inline" model={{ id: "github-account-app-sign-in-error", tone: "error", title: "GitHub sign-in didn't finish", detail }} />;
}

function renderPill({ tone, color, label }: PillSpec, modern = false): ReactNode {
  // Settings: a status tag in the shared surface kit, coloured only when the
  // state asks something of the user (warn) or is healthy (ok).
  if (modern) {
    return (
      <span className="kit-tag" data-tone={tone === "ok" ? "ok" : tone === "warn" ? "warn" : undefined} style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
        {label}
      </span>
    );
  }
  const icon =
    tone === "ok" ? (
      <CheckCircle size={11} weight="fill" />
    ) : tone === "warn" ? (
      <WarningCircle size={11} weight="fill" />
    ) : tone === "pending" ? (
      <ArrowClockwise size={11} weight="bold" className="ade-icon-spin" />
    ) : (
      <span style={neutralDotStyle} />
    );
  return (
    <span style={inlineBadge(color, { fontSize: 10.5, padding: "3px 8px", gap: 5, flexShrink: 0, whiteSpace: "nowrap" })}>
      {icon}
      {label}
    </span>
  );
}

/** One color per tone, shared with the Settings ladder so the two agree. */
export const PILL_TONE_COLORS: Record<GithubAccountAxisTone, string> = {
  ok: COLORS.success,
  warn: COLORS.warning,
  pending: COLORS.textMuted,
  neutral: COLORS.textMuted,
};

function accountPill(tone: GithubAccountAxisTone, label: string): PillSpec {
  return { tone, color: PILL_TONE_COLORS[tone], label };
}

function repoView(
  state: ReturnType<typeof deriveGithubRepoConnectionState>,
  repoLabel: string | null,
  loading: boolean,
  error: string | null,
  account: GithubAccountAuthState,
): { pill: PillSpec; subtext: string } {
  switch (state) {
    case "waiting_on_account":
      return {
        pill: { tone: "neutral", color: COLORS.textMuted, label: "Waiting on authorization" },
        subtext: githubRepoIssueCopy("waiting_on_account", repoLabel, account).detail,
      };
    case "connected":
      return {
        pill: { tone: "ok", color: COLORS.success, label: "Connected" },
        subtext: "Real-time PR updates are on.",
      };
    case "webhook_off":
      return {
        pill: { tone: "warn", color: COLORS.warning, label: "Webhook off" },
        subtext: githubRepoIssueCopy("webhook_off", repoLabel).detail,
      };
    case "not_installed":
      return {
        pill: { tone: "warn", color: COLORS.warning, label: "Not connected" },
        subtext: githubRepoIssueCopy("not_installed", repoLabel).detail,
      };
    case "access_pending":
      return {
        pill: { tone: "pending", color: COLORS.warning, label: "Finishing setup" },
        subtext: githubRepoIssueCopy("access_pending", repoLabel).detail,
      };
    case "no_repo":
      return {
        pill: { tone: "neutral", color: COLORS.textMuted, label: "No GitHub repo detected" },
        subtext: "Add a GitHub remote to this project to turn on real-time PR updates.",
      };
    default:
      if (loading) {
        return {
          pill: { tone: "pending", color: COLORS.textMuted, label: "Checking…" },
          subtext: `Checking whether ${BRAND.NAME} for GitHub is installed on this repo…`,
        };
      }
      if (isGithubRateLimitMessage(error)) {
        return {
          pill: { tone: "warn", color: COLORS.warning, label: "Rate limited" },
          subtext: "GitHub temporarily paused automatic App checks. Wait for the cooldown, then recheck.",
        };
      }
      // GitHub answered with a server error, so the install state is unknown
      // rather than broken. Say so instead of implying ADE's setup failed.
      if (isGithubServiceUnavailable({ message: error })) {
        return {
          pill: { tone: "neutral", color: COLORS.textMuted, label: "Waiting on GitHub" },
          subtext: `GitHub returned a server error, so ${BRAND.NAME} couldn't check this repo. Nothing to fix here — it will recheck once GitHub recovers.`,
        };
      }
      return {
        pill: { tone: "neutral", color: COLORS.textMuted, label: "Couldn't verify" },
        subtext: error?.trim()
          ? error
          : `${BRAND.NAME} couldn't confirm the app status for this repo. Check again in a moment.`,
      };
  }
}

const onboardingRootStyle: CSSProperties = {
  marginTop: 14,
  paddingTop: 14,
  borderTop: `1px solid ${COLORS.borderMuted}`,
};

const headerStyle: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 12,
};

const compactHeaderStyle: CSSProperties = {
  ...headerStyle,
  gap: 10,
};

function iconStyle(compact: boolean): CSSProperties {
  return {
    width: compact ? 28 : 34,
    height: compact ? 28 : 34,
    borderRadius: 8,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    color: "#3FB950",
    background: "color-mix(in srgb, #3FB950 16%, transparent)",
    border: "1px solid color-mix(in srgb, #3FB950 32%, transparent)",
  };
}

const titleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  fontFamily: SANS_FONT,
  color: COLORS.textPrimary,
};

const descriptionStyle: CSSProperties = {
  margin: "4px 0 0",
  fontSize: 11.5,
  fontFamily: SANS_FONT,
  color: COLORS.textMuted,
  lineHeight: 1.45,
};

function blocksWrapStyle(compact: boolean): CSSProperties {
  return {
    marginTop: compact ? 12 : 14,
    border: `1px solid ${COLORS.borderMuted}`,
    borderRadius: 10,
    background: fgTint(2.5),
    overflow: "hidden",
  };
}

const axisBlockStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  padding: 14,
};

const axisDividerStyle: CSSProperties = {
  height: 1,
  background: COLORS.borderMuted,
};

const axisTopRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 10,
};

const axisHeadingStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  fontFamily: SANS_FONT,
  color: COLORS.textPrimary,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const axisBodyRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: 12,
  marginTop: 6,
};

const axisSubtextStyle: CSSProperties = {
  margin: 0,
  flex: 1,
  minWidth: 0,
  fontSize: 11.5,
  fontFamily: SANS_FONT,
  color: COLORS.textMuted,
  lineHeight: 1.45,
};

const axisActionsStyle: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  flexShrink: 0,
  justifyContent: "flex-end",
};

// Deliberately quieter than the outline buttons beside it: disconnecting is a
// rare, destructive action and must not compete with the primary control.
const quietButtonStyle: CSSProperties = {
  height: 28,
  padding: "0 8px",
  border: "none",
  background: "transparent",
  color: COLORS.textMuted,
  fontFamily: SANS_FONT,
  fontSize: 11,
  cursor: "pointer",
};

const neutralDotStyle: CSSProperties = {
  width: 6,
  height: 6,
  borderRadius: "50%",
  background: "currentColor",
  display: "inline-block",
};

const eventChipRowStyle: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 6,
  marginTop: 10,
};

const eventChipStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  padding: "2px 7px",
  borderRadius: 6,
  fontSize: 10,
  fontFamily: SANS_FONT,
  color: COLORS.textSecondary,
  background: fgTint(5),
  border: `1px solid ${COLORS.borderMuted}`,
};

const deviceAuthBlockStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
};

const deviceInstructionStyle: CSSProperties = {
  margin: "12px 0 0",
  fontSize: 11,
  fontFamily: SANS_FONT,
  color: COLORS.textMuted,
  lineHeight: 1.35,
};

const deviceLinkButtonStyle: CSSProperties = {
  display: "inline",
  padding: 0,
  border: "none",
  background: "transparent",
  color: COLORS.accent,
  font: "inherit",
  cursor: "pointer",
  textDecoration: "underline",
  textUnderlineOffset: 2,
};

const deviceCodeStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
  marginTop: 6,
  padding: "6px 8px",
  borderRadius: 6,
  border: `1px solid ${COLORS.borderMuted}`,
  background: "color-mix(in srgb, var(--color-card) 86%, transparent)",
  cursor: "pointer",
};

const deviceLabelStyle: CSSProperties = {
  fontSize: 10,
  fontFamily: SANS_FONT,
  color: COLORS.textMuted,
};

const deviceValueStyle: CSSProperties = {
  fontSize: 12,
  fontFamily: MONO_FONT,
  color: COLORS.textPrimary,
  letterSpacing: 0,
  fontWeight: 700,
};

const deviceCopyIconStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  color: COLORS.textMuted,
};

const authMessageStyle: CSSProperties = {
  margin: "8px 0 0",
  fontSize: 11,
  fontFamily: SANS_FONT,
  color: COLORS.textMuted,
  lineHeight: 1.35,
};

const compactPrimaryButtonStyle: CSSProperties = {
  height: 28,
  padding: "0 10px",
  fontSize: 11,
};

const compactSecondaryButtonStyle: CSSProperties = {
  height: 28,
  padding: "0 10px",
  fontSize: 11,
};
