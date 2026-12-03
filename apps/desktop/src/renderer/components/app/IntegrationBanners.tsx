import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { issueWriteSourceLabel } from "../../../shared/githubOperationCredential";
import { setBounded } from "../../../shared/boundedMap";
import { CloudSlash, Gift, GithubLogo, Robot, WifiSlash } from "@phosphor-icons/react";
import type { NavigateFunction } from "react-router-dom";
import type {
  GitHubAppInstallationStatus,
  GitHubAppUserAuthStatus,
  GitHubStatus,
  PrEventPayload,
} from "../../../shared/types";
import {
  deriveRelayOutageState,
  deriveThisComputerOffline,
  THIS_COMPUTER_OFFLINE_HINT,
  useRelayGraceRerender,
  type RelayRouteHealth,
} from "../../lib/thisComputerOffline";
import { openConnectionsPanel } from "../../lib/connectionsPanel";
import { useTourOpen } from "../../onboarding/useTourOpen";
import { isFreshSince } from "../../lib/parkedFreshness";
import {
  deriveGithubRealtimeBlock,
  deriveGithubRepoConnectionState,
  describeGithubCliBanner,
  describeGithubOutage,
  describeGitTransportFailure,
  GH_AUTH_LOGIN_COMMAND,
  githubStatusHasWriteCredential,
  githubAccountIssueCopy,
  githubRepoIssueCopy,
  isGithubAppUserAuthSupported,
  resolveGithubAppAccountAxis,
} from "../../lib/githubIntegrationStatus";
import { subscribeGithubAppInstallationStatus } from "../../lib/githubAppInstallSync";
import { refreshGithubAccountApp, refreshGithubAccountAppIfStale, useGithubAccountApp } from "../../lib/useGithubAccountApp";
import { useGitHubIssueWriteAccess, useProjectGitHubRepo } from "../issues/githubIssueStore";
import { useGithubConnectMode } from "../../lib/githubConnectMode";
import { isWebClientMode } from "../../lib/webClientMode";
import { isAdeCloudTargetId } from "../../../shared/adeCloud/binding";
import { settingsRouteFor } from "../settings/settingsManifest";
import { showToast } from "./toast/toastStore";
import { useActiveRepositoryReader } from "../../state/repositoryScope";
import { accountScopedKey, onAccountScopeChange, useAccountScope } from "../../state/accountScopedStorage";
import { githubReminderKey, clearGithubAlarms, migrateGithubReminder, githubAccessWasWorking, rememberGithubWorkingAccess, useBannerDismissals } from "../../lib/bannerDismiss";
import {
  APP_BANNER_PRIORITY,
  useAppBanners,
  type AppBannerOptions,
  type BannerModel,
  type NoticeAction,
} from "../ui/notice";
import { BRAND } from "../../../shared/brand";

/**
 * Computes ADE's connection/health banners and registers them with the app
 * banner host (`AppBannerHost`), which owns order, cap and dismissal.
 *
 * Renders nothing itself. It owns the data: the GitHub App signals (account
 * authorization + per-repo installation) fetched here directly, the gh-CLI/token
 * and missing-AI-provider state passed down from AppShell, and the relay leg of
 * this machine's sync health. It stays mounted only inside an open project, so
 * every banner it raises is project scoped and leaves with the project.
 */


export type IntegrationBannersProps = {
  machineId: string;
  currentProjectRoot: string | null;
  githubStatus: GitHubStatus | null;
  hasAnyAiProvider: boolean;
  /**
   * Nothing is signed in on this machine and its free models are ready
   * (`shared/freeModels.ts`): the free-models banner replaces the missing
   * provider warning.
   */
  freeModelsReady: boolean;
  aiStatusLoaded: boolean;
  /**
   * Relay leg of this machine's sync route health, pushed down from AppShell's
   * `sync-status` subscription. `null` until the first snapshot lands — the
   * relay banner stays silent in that window rather than guessing.
   */
  relayHealth: RelayRouteHealth | null;
  /**
   * This machine's account-directory publish is getting no reply at all (a
   * timeout or transport error). With the relay also down past its grace, the
   * computer is offline (`deriveThisComputerOffline`).
   */
  accountDirectoryNoReply: boolean;
  navigate: NavigateFunction;
};

// Derived from the settings manifest, never hand-written: these CTAs must land
// on the card that actually owns the setting, wherever the manifest has moved it.
const GITHUB_CONNECTION_SETTINGS_ROUTE = settingsRouteFor("integrations.github");
const AI_SETTINGS_ROUTE = settingsRouteFor("agents.providers");

/**
 * The last GitHub App answer per scope (folder + reader copy), kept by the
 * mounted banners for a switch back to an open tab: shown at once, read again
 * only once both the read and the scope's leaving are older than the fresh
 * window (`isFreshSince`). Keyed by the signed-in account too, so after a
 * sign-out or another account nothing of the last one is shown.
 */
const APP_STATUS_KEPT_SCOPES = 16;
type KnownAppStatus = {
  install: GitHubAppInstallationStatus | null;
  auth: GitHubAppUserAuthStatus | null;
  /** When it was read. */
  at: number;
};

/** Keeps an answer under the memo key it was read for (null: the account was not known, nothing is kept). */
function rememberAppStatusIn(
  kept: Map<string, KnownAppStatus>,
  key: string | null,
  install: GitHubAppInstallationStatus | null,
  auth: GitHubAppUserAuthStatus | null,
): void {
  if (key == null) return;
  setBounded(kept, key, { install, auth, at: Date.now() }, APP_STATUS_KEPT_SCOPES);
}

const GITHUB_ICON = <GithubLogo size={13} weight="fill" />;
const RELAY_ICON = <CloudSlash size={13} weight="fill" />;
const AI_ICON = <Robot size={13} weight="fill" />;
const FREE_MODELS_ICON = <Gift size={13} weight="fill" />;
const OFFLINE_ICON = <WifiSlash size={13} weight="bold" />;

export function IntegrationBanners({
  machineId,
  currentProjectRoot,
  githubStatus,
  hasAnyAiProvider,
  freeModelsReady,
  aiStatusLoaded,
  relayHealth,
  accountDirectoryNoReply,
  navigate,
}: IntegrationBannersProps): null {
  const dismissals = useBannerDismissals();
  const tourOpen = useTourOpen();
  const { repo: issueRepo } = useProjectGitHubRepo();
  const issueAccess = useGitHubIssueWriteAccess(currentProjectRoot ? issueRepo : null);

  // "GitHub CLI only" (Settings › GitHub, account-wide): no app prompts.
  const githubCliOnly = useGithubConnectMode().mode === "cli_only";
  // The DAEX account's GitHub App sign-in: shared with GitHubAppInstallPanel so
  // Settings and banners derive the exact same account axis.
  const accountAppUi = useGithubAccountApp();
  const [appInstall, setAppInstall] = useState<GitHubAppInstallationStatus | null>(null);
  const [appAuth, setAppAuth] = useState<GitHubAppUserAuthStatus | null>(null);
  const [appStatusLoaded, setAppStatusLoaded] = useState(false);
  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const installRevRef = useRef(0);
  const lastPublishedInstallAtRef = useRef(0);
  // The GitHub App state is the repository's: read it from the reader copy.
  // No copy online: nothing is read and the App block stays hidden.
  const readerPin = useActiveRepositoryReader();
  const readerPinRef = useRef(readerPin);
  readerPinRef.current = readerPin;
  const readerPinKey = readerPin?.key ?? null;
  // Bind a completed App-status read to the scope it was for: the project
  // folder and the copy that read it, so two copies of one folder path (here
  // and on another machine) never share an answer. The banners stay mounted
  // across tab switches; on a switch the reset effect runs after React has
  // already painted with the new scope but the previous one's
  // appInstall/appAuth, and gating on loadedScope === appStatusScope prevents
  // that stale one-frame flash.
  const appStatusScope = `${currentProjectRoot ?? ""}\n${readerPinKey ?? ""}`;
  const currentScopeRef = useRef<string>(appStatusScope);
  currentScopeRef.current = appStatusScope;
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const knownAppStatusRef = useRef(new Map<string, KnownAppStatus>());
  /** When each scope last went to the back, by memo key, until it is shown again. */
  const scopeLeftAtRef = useRef(new Map<string, number>());
  // A sign-out or another account: the last account's answers are never read
  // again (their keys name it); they leave memory too.
  useEffect(() => onAccountScopeChange(() => {
    knownAppStatusRef.current.clear();
    scopeLeftAtRef.current.clear();
  }), []);
  // The account is part of the scope's identity: a change reads the App
  // status again instead of showing the last account's.
  const accountScopeNow = useAccountScope();

  // Fetch the two independent GitHub App axes (per-repo install + account token).
  // Mirrors GitHubAppInstallPanel.loadStatus: read auth AFTER the install check,
  // since an expired token can be cleared during that check.
  const loadAppStatus = useCallback(async (forceRefresh = false) => {
    const api = window.ade?.github;
    const pin = readerPinRef.current;
    if (!api?.getAppInstallationStatus || !pin) return;
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    const installRev = installRevRef.current + 1;
    installRevRef.current = installRev;
    if (forceRefresh) void refreshGithubAccountAppIfStale();
    const requestedScope = currentScopeRef.current;
    // The account that started the read is part of what it answers for: a
    // change of account while it runs drops the answer, and it is kept under
    // the key it was read for, never one built after.
    const requestedKey = accountScopedKey(requestedScope);
    const isCurrent = () => mountedRef.current
      && seqRef.current === seq
      && currentScopeRef.current === requestedScope
      && accountScopedKey(currentScopeRef.current) === requestedKey;
    let install: GitHubAppInstallationStatus | null = null;
    let auth: GitHubAppUserAuthStatus | null = null;
    try {
      install = await api.getAppInstallationStatus({ forceRefresh }, pin);
      if (!isCurrent()) return;
      if (installRevRef.current === installRev) {
        setAppInstall(install);
      }
    } catch {
      if (!isCurrent()) return;
      if (installRevRef.current === installRev) {
        setAppInstall(null);
      }
    }
    try {
      auth = (await api.getAppUserAuthStatus?.(pin)) ?? null;
      if (!isCurrent()) return;
      setAppAuth(auth);
    } catch {
      if (!isCurrent()) return;
      setAppAuth(null);
    }
    if (isCurrent()) {
      if (installRevRef.current === installRev) {
        rememberAppStatusIn(knownAppStatusRef.current, requestedKey, install, auth);
      }
      setLoadedScope(currentScopeRef.current);
      setAppStatusLoaded(true);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  // Reload when the scope changes. A scope read before shows what it had at
  // once (a switch back to an open tab), and reads again only once that is a
  // few seconds old; a new scope hides the App block until its read lands, so
  // a previous repo's state can't leak across a switch.
  // "GitHub CLI only": the app's state is never shown, so it is not read.
  useEffect(() => {
    if (githubCliOnly) {
      setAppStatusLoaded(false);
      return;
    }
    // Null while the account is not known: nothing remembered is shown, and
    // the scope reads as a first visit.
    const memoKey = accountScopedKey(appStatusScope);
    const known = memoKey != null ? knownAppStatusRef.current.get(memoKey) ?? null : null;
    // When this scope goes to the back (a tab switch), note it: a return
    // within the fresh window of leaving reads nothing again.
    const leftAtByKey = scopeLeftAtRef.current;
    const leftAt = memoKey != null ? leftAtByKey.get(memoKey) : undefined;
    if (memoKey != null) leftAtByKey.delete(memoKey);
    const noteLeft = () => {
      if (memoKey != null) setBounded(leftAtByKey, memoKey, Date.now(), APP_STATUS_KEPT_SCOPES);
    };
    if (known) {
      setAppInstall(known.install);
      setAppAuth(known.auth);
      setLoadedScope(appStatusScope);
      setAppStatusLoaded(true);
      const now = Date.now();
      // Keep error/null entries visible on tab switch back (no flicker), but
      // always revalidate them in the background rather than treating them as fresh.
      const fresh = known.install != null
        && known.install.state !== "error"
        && (isFreshSince(known.at, now) || isFreshSince(leftAt, now));
      if (fresh) return noteLeft;
    } else {
      setAppStatusLoaded(false);
    }
    void loadAppStatus(false);
    return noteLeft;
    // accountScopeNow: `accountScopedKey` reads the account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountScopeNow, appStatusScope, githubCliOnly, loadAppStatus]);

  // Coalesced refresh on PR/GitHub activity — cheap, and seq-guarded against stale
  // responses. Both subscriptions are optional (browser-mock / tests may omit them).
  //
  // PR events barely ever change App install/auth status, and each focus reconcile
  // emits a running+idle `pr-reconcile` pair (plus prs-updated bursts), so a forced
  // refetch per event hammered the relay. We now ignore `pr-reconcile` entirely and
  // debounce the rest into a single NON-forced (cache-served) read. `onStatusChanged`
  // stays an immediate forced refresh — that's the real GitHub-state trigger.
  const prRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const disposers: Array<() => void> = [];
    const pin = readerPinRef.current;
    if (!pin || githubCliOnly) return undefined;
    const onPrEvent = (event: PrEventPayload) => {
      // Reconcile progress pings never carry App install/auth changes — skip them
      // so a focus reconcile doesn't trigger two forced status calls.
      // Issue webhooks carry no App install or auth change either.
      if (event?.type === "pr-reconcile" || event?.type === "github-issue-changed") return;
      if (prRefreshTimerRef.current != null) clearTimeout(prRefreshTimerRef.current);
      prRefreshTimerRef.current = setTimeout(() => {
        prRefreshTimerRef.current = null;
        void loadAppStatus(false);
      }, 1_500);
    };
    const offPrs = window.ade?.prs?.onEvent?.(onPrEvent, pin);
    if (offPrs) disposers.push(offPrs);
    const offGithub = window.ade?.github?.onStatusChanged?.(() => void loadAppStatus(true), pin);
    if (offGithub) disposers.push(offGithub);
    const offInstallSync = subscribeGithubAppInstallationStatus(pin, (nextInstall) => {
      if (!mountedRef.current || readerPinRef.current?.key !== pin.key) return;
      installRevRef.current += 1;
      lastPublishedInstallAtRef.current = Date.now();
      setAppInstall(nextInstall);
      // Only update a memo entry that already belongs to this exact scope and
      // account — never fabricate one with an unrelated project's auth.
      const memoKey = accountScopedKey(currentScopeRef.current);
      const existing = memoKey != null ? knownAppStatusRef.current.get(memoKey) : undefined;
      if (memoKey != null && existing) {
        rememberAppStatusIn(knownAppStatusRef.current, memoKey, nextInstall, existing.auth);
      }
    });
    disposers.push(offInstallSync);
    return () => {
      if (prRefreshTimerRef.current != null) {
        clearTimeout(prRefreshTimerRef.current);
        prRefreshTimerRef.current = null;
      }
      for (const dispose of disposers) dispose();
    };
  }, [githubCliOnly, loadAppStatus, readerPinKey]);

  // Re-check installation status whenever the account-wide GitHub App sign-in
  // connects, disconnects, or enters needs_reauth (skipping transient directory
  // unavailability, and skipping a duplicate check right after Settings published).
  const accountAppSignal = accountAppUi.connected
    ? "connected"
    : accountAppUi.needsReauth
      ? "needs_reauth"
      : accountAppUi.supported
        ? "disconnected"
        : null;
  const previousAccountAppSignalRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousAccountAppSignalRef.current;
    previousAccountAppSignalRef.current = accountAppSignal;
    if (previous === null || accountAppSignal === null || previous === accountAppSignal) return;
    if (githubCliOnly || !readerPinRef.current) return;
    if (Date.now() - lastPublishedInstallAtRef.current < 1_000) return;
    void loadAppStatus(true);
  }, [accountAppSignal, githubCliOnly, loadAppStatus]);

  // If the machine's GitHub status reports that the account grant expired while
  // the cached directory answer still says connected, refresh the directory once
  // so the reconnect notice is not hidden behind a stale cache.
  const machineAccountAppNeedsReauth = githubStatus?.accountApp?.state === "needs_reauth";
  useEffect(() => {
    if (machineAccountAppNeedsReauth && accountAppUi.connected) {
      void refreshGithubAccountApp();
    }
  }, [accountAppUi.connected, machineAccountAppNeedsReauth]);

  const resolvedAccountAxis = resolveGithubAppAccountAxis({
    appAuth,
    appAuthLoaded: appStatusLoaded && loadedScope === appStatusScope,
    accountAppStatus: accountAppUi.status,
    accountAppLoaded: accountAppUi.loaded,
    machineAccountApp: githubStatus?.accountApp ?? null,
    machineCannotUseAccountApp: readerPin?.kind === "remote" && githubStatus != null && githubStatus.accountApp == null,
  });
  const effectiveAccountState =
    resolvedAccountAxis.state === "checking" || resolvedAccountAxis.state === "unavailable"
      ? null
      : resolvedAccountAxis.state;

  // The relay outage crosses its grace on wall-clock time, not on an event;
  // this re-renders once at that moment (a single timer, no polling).
  useRelayGraceRerender(relayHealth);

  // Not a memo: the input is the wall clock. Both results are a string or a
  // boolean, so downstream dep lists stay stable.
  const relayOutage = deriveRelayOutageState(relayHealth, Date.now());
  const offline = deriveThisComputerOffline(relayHealth, accountDirectoryNoReply, Date.now());

  // Clear-on-recovery: when a banner's underlying condition is HEALTHY, drop any
  // dismissal recorded for it so a later regression to the SAME state resurfaces a
  // fresh banner instead of staying suppressed under the stale fingerprint for the
  // rest of the grace window. Only ever touches keys for the CURRENT context.
  const { clear: clearDismissal } = dismissals;
  useEffect(() => {
    if (!currentProjectRoot) return;
    const repo = githubStatus?.repo ?? (loadedScope === appStatusScope ? appInstall?.repo : null);
    const repoName = repo ? `${repo.owner}/${repo.name}`.toLowerCase() : null;
    if (repoName) migrateGithubReminder(repoName, currentProjectRoot, machineId);
    const alarmScopes = (repoName ? [repoName, currentProjectRoot] : [currentProjectRoot])
      .map((scope) => `${machineId}:${scope}`);
    // API, App authorization and Git transport recover independently.
    if (githubStatus?.connected && githubStatusHasWriteCredential(githubStatus)
      && !githubStatus.credentialStoreUnreadable && !githubStatus.authFailure && !githubStatus.tokenDecryptionFailed) {
      if (repoName) rememberGithubWorkingAccess(`${machineId}:${repoName}`);
      for (const scope of alarmScopes) clearGithubAlarms(scope, "github-cli");
    }
    if (appStatusLoaded && loadedScope === appStatusScope && effectiveAccountState === "valid") {
      for (const scope of alarmScopes) clearGithubAlarms(scope, "github-app-account");
    }
    if (githubStatus?.gitTransport?.state === "ok") {
      for (const scope of alarmScopes) clearGithubAlarms(scope, "github-git-transport");
    }
    if (issueAccess?.writeSource) {
      for (const scope of alarmScopes) clearGithubAlarms(scope, "github-app-issues-permission");
    }
    if (hasAnyAiProvider) clearDismissal(`ai-provider:${currentProjectRoot}`);
    if (relayOutage == null) clearDismissal("relay-offline");
    if (!offline) clearDismissal("this-computer-offline");
    if (!describeGithubOutage(githubStatus)) clearDismissal("github-outage");
  }, [
    machineId,
    currentProjectRoot,
    relayOutage,
    offline,
    appStatusLoaded,
    effectiveAccountState,
    appInstall,
    githubStatus,
    hasAnyAiProvider,
    clearDismissal,
    loadedScope,
    appStatusScope,
    issueAccess,
  ]);

  const models = useMemo<BannerModel[]>(() => {
    const list: BannerModel[] = [];

    // This computer is offline. The relay banner and "GitHub status is
    // unavailable" are then symptoms of one cause, and three banners read
    // like three broken services. Say it once; everything reconnects on its
    // own, so there is nothing to press but the panel that shows the detail.
    if (offline) {
      list.push({
        id: "this-computer-offline",
        tone: "warning",
        icon: OFFLINE_ICON,
        title: "This computer is offline",
        detail: `Your other computers, your phone and GitHub reconnect on their own when the internet is back. ${THIS_COMPUTER_OFFLINE_HINT}`,
        actions: [
          {
            label: "Open connections",
            variant: "primary",
            onClick: () => openConnectionsPanel("machines"),
          },
        ],
        dismiss: { key: "this-computer-offline", fingerprint: "offline" },
      });
    }

    // 0) GitHub outage (NEW). When GitHub's own status page confirms an
    // incident on a surface ADE uses, every GitHub banner below is a symptom of
    // the SAME cause and would read as three separate accusations against the
    // user's setup. Collapse them into one honest notice and stop offering
    // fixes that cannot work — re-authorizing during a GitHub outage is how a
    // user destroys a credential that was never broken.
    const outage = describeGithubOutage(githubStatus);
    if (currentProjectRoot && outage) {
      list.push({
        id: "github-outage",
        // Informational: nothing here is the user's to fix, and it clears on
        // its own. An error/warning tone would imply an action they don't have.
        tone: "info",
        icon: GITHUB_ICON,
        title: outage.title,
        detail: outage.detail,
        actions: [
          {
            label: outage.action,
            variant: "primary",
            href: outage.actionUrl,
          },
        ],
        // Outages are machine-wide, not per-project. Fingerprinted on the
        // affected surfaces so a widening incident resurfaces a dismissed banner.
        dismiss: { key: "github-outage", fingerprint: outage.fingerprint },
      });
    }
    // Suppresses ONLY the GitHub-derived banners below. The AI-provider, mock-
    // provider, and relay banners have nothing to do with GitHub and stay.
    // Gated on the same condition that renders the outage banner, so the GitHub
    // family can never be silenced without its replacement being shown.
    const githubSuppressed = currentProjectRoot != null && outage != null;

    // 1) GitHub App real-time block (NEW). Only once a real read has landed FOR
    // the current project (loadedScope === appStatusScope), so an unloaded/
    // absent API never masquerades as "not authorized" and a project switch
    // can't paint the previous repo's state. Also require the runtime App-status
    // DTOs: the standalone web-client adapter returns stubs, and treating a stub
    // as loaded would flash a false "not authorized" banner on every hosted-web
    // project. The auth stub says so itself (`isGithubAppUserAuthSupported`);
    // the install stub is still detected by the fields it omits.
    const rawInstall = appInstall as Record<string, unknown> | null;
    // A real status from a host that implements the call. `null` is neither.
    const authDtoIsReal = appAuth != null && isGithubAppUserAuthSupported(appAuth);
    const githubAppStatusSupported =
      !!rawInstall
      && typeof rawInstall.appName === "string"
      && typeof rawInstall.relayConfigured === "boolean"
      && authDtoIsReal;
    // "GitHub CLI only" (Settings › GitHub): the person can't use the app, so
    // nothing asks them to install or authorize it. Also stay quiet while this
    // computer is offline or the account directory is checking / unreachable.
    if (!githubSuppressed && !offline && !githubCliOnly && appStatusLoaded && effectiveAccountState != null && currentProjectRoot && loadedScope === appStatusScope && githubAppStatusSupported) {
      const account = effectiveAccountState;
      const repo = deriveGithubRepoConnectionState(appInstall, account);
      const block = deriveGithubRealtimeBlock(account, repo);
      if (block?.kind === "account") {
        const copy = githubAccountIssueCopy(block.account);
        list.push({
          id: "github-app-account",
          tone: "warning",
          icon: GITHUB_ICON,
          title: copy.title,
          detail: copy.detail,
          actions: [
            {
              label: copy.action,
              variant: "primary",
              onClick: () => navigate(GITHUB_CONNECTION_SETTINGS_ROUTE),
            },
          ],
          // Repository setup snoozes and credential alarms are separated below.
          dismiss: { key: "github-app-account", fingerprint: block.account },
        });
      } else if (block?.kind === "repo") {
        const repoLabel = appInstall?.repo ? `${appInstall.repo.owner}/${appInstall.repo.name}` : null;
        const copy = githubRepoIssueCopy(block.repo, repoLabel);
        const actions: NoticeAction[] = [];
        if (block.repo === "access_pending") {
          // Matches the Settings panel: access is still propagating from GitHub,
          // so the action is to re-check status, not Install/Manage.
          actions.push({ label: copy.action, variant: "primary", onClick: () => void loadAppStatus(true) });
        } else if (block.repo === "webhook_off") {
          // App is installed but webhook delivery isn't wired — send the user to
          // Manage (to reconnect the webhook) and let them Recheck afterward.
          const manageUrl = appInstall?.manageUrl;
          if (manageUrl) {
            actions.push({ label: "Manage", variant: "primary", href: manageUrl });
          }
          actions.push({ label: "Recheck", variant: "secondary", onClick: () => void loadAppStatus(true) });
        } else {
          const installUrl = appInstall?.installUrl;
          const manageUrl = appInstall?.manageUrl;
          if (installUrl) {
            actions.push({ label: "Install", variant: "primary", href: installUrl });
          }
          if (manageUrl) {
            actions.push({ label: "Manage", variant: "secondary", href: manageUrl });
          }
        }
        const repoKey = repoLabel ?? currentProjectRoot;
        list.push({
          id: "github-app-repo",
          tone: "warning",
          icon: GITHUB_ICON,
          title: copy.title,
          detail: copy.detail,
          actions,
          dismiss: { key: `github-app-repo:${repoKey}`, fingerprint: block.repo },
        });
      }
    }

    let githubCliShown = false;
    // 2) gh CLI / PAT not connected (MIGRATED). A DISTINCT concern from the App
    // block: this is the token ADE uses for git & PR operations, not webhooks.
    // An unreadable credential store pierces the outage suppression: it is a
    // local, repairable fact that outlives any GitHub incident, and this banner
    // is the discovery surface for the Repair path — an outage must not hide
    // the one thing the user can actually fix.
    if (
      (!githubSuppressed || githubStatus?.credentialStoreUnreadable === true)
      && currentProjectRoot
      && githubStatus
      && (!githubStatus.connected || !githubStatusHasWriteCredential(githubStatus))
      // Offline: "could not reach GitHub" is the offline banner's to say. An
      // unreadable credential store is a local repair, so it still shows.
      && !(offline && githubStatus.authFailure?.kind === "network" && githubStatus.credentialStoreUnreadable !== true)
    ) {
      githubCliShown = true;
      const described = describeGithubCliBanner(githubStatus, githubCliOnly);
      // ADE Web can't run `gh auth login` on the project's computer: the account's GitHub sign-in reaches it.
      const cli = !githubCliOnly && isWebClientMode() && described.subState === "no-token"
        ? {
          ...described,
          title: "GitHub isn't connected",
          detail: `Connect GitHub to your ${BRAND.NAME} account so ${BRAND.NAME} can push and open pull requests from this project.`,
        }
        : described;
      list.push({
        id: "github-cli",
        tone: "warning",
        icon: GITHUB_ICON,
        title: cli.title,
        detail: cli.detail,
        actions: [
          {
            label: cli.action,
            variant: "primary",
            // The banner states its own destination: an unreadable credential
            // store is not fixed on the GitHub card, and its Repair control
            // lives in the Connections panel — the same one the relay banner
            // opens.
            onClick: cli.target === "connections"
              ? () => openConnectionsPanel("machines")
              : () => navigate(GITHUB_CONNECTION_SETTINGS_ROUTE),
          },
        ],
        dismiss: { key: `github-cli:${currentProjectRoot}`, fingerprint: cli.subState },
      });
    }

    // 2b) Git itself can't sign in to push (NEW). ADE's API credential can be
    // fine while git, which signs in on its own, has nothing: pull requests
    // load, but every push, pull and new PR fails. ADE already lends git its
    // token when it has one, so this shows only when that did not help. Not
    // stacked under the banner above, whose fix (sign in, add a token) is the
    // same one.
    const gitTransportFailure = describeGitTransportFailure(githubStatus);
    if (!githubSuppressed && !githubCliShown && currentProjectRoot && gitTransportFailure) {
      list.push({
        id: "github-git-transport",
        tone: "warning",
        icon: GITHUB_ICON,
        title: gitTransportFailure.title,
        detail: gitTransportFailure.detail,
        actions: [
          { label: "Open GitHub settings", variant: "primary", onClick: () => navigate(GITHUB_CONNECTION_SETTINGS_ROUTE) },
          ...(!gitTransportFailure.signInFixes
            ? []
            : [{
                label: "Copy sign-in command",
                variant: "secondary" as const,
                title: GH_AUTH_LOGIN_COMMAND,
                onClick: () => {
                  void window.ade.app.writeClipboardText(GH_AUTH_LOGIN_COMMAND).then(
                    () => showToast({ tone: "success", title: "Command copied", message: "Run it in a terminal on the computer this project is on, then check again in GitHub settings." }),
                    () => showToast({ tone: "error", title: "Couldn't copy the command", message: GH_AUTH_LOGIN_COMMAND }),
                  );
                },
              }]),
        ],
        dismiss: { key: `github-git-transport:${currentProjectRoot}`, fingerprint: gitTransportFailure.fingerprint },
      });
    }

    // 3) No AI provider configured (MIGRATED). Not on an ADE Cloud tab: ADE
    // Cloud has no AI status of its own, and its computers use the account's
    // sign-ins and keys (Settings > ADE Cloud says what is missing).
    //
    // Nothing signed in, but the free models work: say that instead, and name
    // no provider (there are many). Not during the guided tour: its first-chat
    // step says the same.
    const aiBannerApplies = Boolean(currentProjectRoot) && !tourOpen && aiStatusLoaded && !isAdeCloudTargetId(machineId);
    if (aiBannerApplies && freeModelsReady) {
      list.push({
        id: "free-models",
        tone: "accent",
        icon: FREE_MODELS_ICON,
        title: "Free models are ready",
        detail: "Chat with a free model now, or sign in to an AI provider for more models.",
        actions: [{ label: "Sign in", variant: "primary", onClick: () => navigate(AI_SETTINGS_ROUTE) }],
        dismiss: { key: `free-models:${currentProjectRoot}`, fingerprint: "ready" },
      });
    } else if (aiBannerApplies && !hasAnyAiProvider) {
      list.push({
        id: "ai-provider",
        tone: "warning",
        icon: AI_ICON,
        title: "No AI provider configured",
        detail: `Set up an AI provider so ${BRAND.NAME} can run agents in this project.`,
        actions: [{ label: "Set up AI", variant: "primary", onClick: () => navigate(AI_SETTINGS_ROUTE) }],
        dismiss: { key: `ai-provider:${currentProjectRoot}`, fingerprint: "missing" },
      });
    }

    // 4) ADE Relay control is down (NEW). Total relay failure used to be visible
    // only to `ade doctor`: phones and remote clients silently lost their
    // off-LAN path while the UI looked fine. Relay identity is machine-wide, so
    // the dismiss key is global (like github-app-account) rather than
    // project-scoped, and the fingerprint separates the two states so dismissing
    // a plain outage can't hide a later process-conflict.
    if (relayOutage && !offline) {
      const reason =
        relayHealth?.relayControlSuppressedReason
        ?? relayHealth?.skipReason
        ?? relayHealth?.lastControlError
        ?? null;
      const suppressed = relayOutage === "suppressed";
      list.push({
        id: "relay-offline",
        tone: "warning",
        icon: RELAY_ICON,
        title: suppressed
          ? `Another ${BRAND.NAME} process owns this machine's relay connection`
          : `${BRAND.NAME} Relay is not connected`,
        detail: suppressed
          ? `${BRAND.NAME} stopped reconnecting so the two processes don't evict each other. Quit the other ${BRAND.NAME} app or brain on this machine to get the relay back.`
          : (reason
            ?? "Phones and remote machines can't reach this computer over the relay. Local network connections still work."),
        actions: [
          {
            label: "Open connections",
            variant: "primary",
            onClick: () => openConnectionsPanel("machines"),
          },
        ],
        dismiss: { key: "relay-offline", fingerprint: relayOutage },
      });
    }

    // 9) The ADE GitHub App is installed but has not been granted
    // `Issues: write` (an owner approves new permissions on GitHub). Issue
    // edits fall back to GitHub CLI or a token meanwhile, so this is a nudge,
    // not a blocker, and it says which of the two applies.
    const issueApp = issueAccess?.app ?? null;
    if (
      !githubSuppressed
      && !githubCliOnly
      && currentProjectRoot
      && issueAccess
      && issueApp?.needsApproval
    ) {
      const fallback = issueAccess.writeSource && issueAccess.writeSource !== "app" ? issueWriteSourceLabel(issueAccess.writeSource) : null;
      list.push({
        id: "github-app-issues-permission",
        tone: fallback ? "info" : "warning",
        icon: GITHUB_ICON,
        title: `Update GitHub permissions to edit issues in ${BRAND.NAME}`,
        detail: fallback
          ? `${BRAND.NAME}'s GitHub App on ${issueAccess.owner} can't change issues yet, so edits use ${fallback} for now. An owner approves the new permission on GitHub.`
          : `${BRAND.NAME}'s GitHub App on ${issueAccess.owner} can't change issues yet. An owner approves the new permission on GitHub.`,
        actions: issueApp.manageUrl
          ? [{ label: "Review on GitHub", variant: "primary", href: issueApp.manageUrl }]
          : [{ label: "GitHub settings", onClick: () => navigate(GITHUB_CONNECTION_SETTINGS_ROUTE) }],
        dismiss: {
          key: "github-app-issues-permission",
          fingerprint: `${issueAccess.owner}/${issueAccess.name}:${issueApp.issuesPermission ?? "unknown"}`,
        },
      });
    }

    const repository = githubStatus?.repo ?? (loadedScope === appStatusScope ? appInstall?.repo : null);
    const repoName = repository ? `${repository.owner}/${repository.name}`.toLowerCase() : null;
    return list.flatMap((model) => {
      if (!model.id.startsWith("github-") || model.id === "github-outage") return [model];
      if (!model.dismiss || !("fingerprint" in model.dismiss)) return [model];
      const fingerprint = model.dismiss.fingerprint ?? "setup";
      const alarm = model.id === "github-git-transport"
        || (model.id === "github-cli" && (
          githubStatus?.credentialStoreUnreadable || githubStatus?.authFailure || githubStatus?.tokenDecryptionFailed
          || (repoName && githubAccessWasWorking(`${machineId}:${repoName}`)) || !["no-token", "no-write-credential"].includes(fingerprint)
        ))
        || (model.id === "github-app-account" && fingerprint === "needs_reauth")
        || (model.id === "github-app-issues-permission" && !issueAccess?.writeSource);
      // Optional reminders need a repository identity, never a worktree path.
      if (!repoName && !alarm) return [];
      return [{ ...model, dismiss: alarm
        ? { key: `github-alarm:${machineId}:${repoName ?? currentProjectRoot}:${model.id}:${fingerprint}`, fingerprint }
        : { key: githubReminderKey(repoName!), fingerprint: "setup" } }];
    });
  }, [
    machineId,
    issueAccess,
    githubCliOnly,
    relayOutage,
    offline,
    relayHealth,
    appStatusLoaded,
    effectiveAccountState,
    appAuth,
    appInstall,
    currentProjectRoot,
    githubStatus,
    aiStatusLoaded,
    hasAnyAiProvider,
    freeModelsReady,
    tourOpen,
    navigate,
    loadAppStatus,
    loadedScope,
    appStatusScope,
  ]);

  // The outage notice is deliberately `info` (nothing here is the user's to
  // fix), so tone ordering alone would rank it last and the host's two-slot cap
  // could push it into overflow — while it is still suppressing the GitHub
  // banners, whose complaints would vanish with their explanation hidden behind
  // a toggle. The outage band sorts it ahead of every integration banner. The
  // rest keep the order they are built in: a hair of priority per position
  // stays inside the integration band.
  const registrations = useMemo(
    () =>
      models.map((model, index): { model: BannerModel; options: AppBannerOptions } => ({
        model,
        options: {
          placement: "docked",
          priority: model.id === "github-outage" || model.id === "this-computer-offline"
            ? APP_BANNER_PRIORITY.outage
            : APP_BANNER_PRIORITY.integration + index / 100,
        },
      })),
    [models],
  );
  useAppBanners(registrations);

  return null;
}
