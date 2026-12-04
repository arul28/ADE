import { githubReminderKey, resetGithubReminders, migrateGithubReminder, useBannerDismissals } from "../../lib/bannerDismiss";
import { showToast } from "../app/toast/toastStore";
import { selectActiveProjectRoot, useAppStore } from "../../state/appStore";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { issueWriteSourceLabel } from "../../../shared/githubOperationCredential";
import type { GitHubCredentialState, GitHubStatus } from "../../../shared/types";
import {
  Bell,
  CheckCircle,
  Warning,
  ArrowClockwise,
  Key,
  ArrowSquareOut,
  TerminalWindow,
  CaretDown,
  WebhooksLogo,
} from "@phosphor-icons/react";
import { getGitHubTokenAccessState, REQUIRED_GITHUB_CLASSIC_SCOPES } from "../../../shared/githubScopes";
import { GitHubAppInstallPanel } from "../github/GitHubAppInstallPanel";
import { GitHubAppRepoDiagnostics } from "../github/GitHubAppRepoDiagnostics";
import {
  describeGithubPatVerification,
  describeGithubAuthFailure,
  deriveGithubAccountAuthState,
  formatGithubShortTime,
  githubCredentialPresentation,
  describeGithubOutage,
  describeGitTransportFailure,
  gitTransportPushesWithLabel,
  resolveGithubAppAccountAxis,
  GH_AUTH_LOGIN_COMMAND,
} from "../../lib/githubIntegrationStatus";
import {
  accountLine,
  authSourceLabel,
  credentialSourceDetail,
  credentialSourceIcon,
  credentialSourceLabel,
  credentialStateBadge,
  GH_AUTH_REFRESH_COMMAND,
  selectGithubSignInRows,
  type StatusTone,
} from "./githubCredentialPresentation";
import { useGithubAppUserAuth } from "../../lib/useGithubAppUserAuth";
import { refreshGithubAccountApp, useGithubAccountApp } from "../../lib/useGithubAccountApp";
import { GITHUB_CREDENTIAL_STORE_UNREADABLE_COPY } from "../../../shared/types";
import { openConnectionsPanel } from "../../lib/connectionsPanel";
import { SettingsSegmented, SettingsTextField } from "./primitives";
import { refreshGithubConnectMode, setGithubConnectMode, useGithubConnectMode, visibleGithubSignInRows, type GithubConnectMode } from "../../lib/githubConnectMode";
import {
  IntegrationCard,
  IntegrationColumns,
  IntegrationHero,
  IntegrationPage,
  type IntegrationFact,
} from "./integrations/IntegrationChrome";
import { setIssueTopBarVisible, useIssueTopBarPreferences } from "../issues/issueTopBarPreferences";
import { useGitHubIssueWriteAccess, useProjectGitHubRepo } from "../issues/githubIssueStore";
import type { GitHubIssueWriteAccess } from "../../../shared/types";

/** One line on which credential edits issues here, and what would change it. */
function issueAccessHint(access: GitHubIssueWriteAccess): string {
  const via = issueWriteSourceLabel(access.writeSource);
  if (access.app?.needsApproval) {
    return via
      ? `Edits go through ${via}. Approve the Issues permission for ${BRAND.NAME} for GitHub to edit with the app.`
      : `Approve the Issues permission for ${BRAND.NAME} for GitHub on GitHub before ${BRAND.NAME} can edit issues.`;
  }
  return via ? `Edits go through ${via}.` : "Sign in with the GitHub CLI or a token to edit issues.";
}
import { useSettingsMachineScope } from "./SettingsMachineScope";
import "./IntegrationsSettings.css";
import { Banner } from "../ui/notice";
import { confirmDialog } from "../ui/dialog";
import { plainErrorText } from "../../lib/plainError";
import { isUnsupportedAdeActionError } from "../../../shared/codedError";
import { requirePin } from "../../state/repositoryScope";
import { onAccountScopeChange } from "../../state/accountScopedStorage";
import { BRAND } from "../../../shared/brand";

type TokenType = "classic" | "fine-grained" | "unknown";

const GH_AUTH_LOGIN_WITH_GIST_COMMAND = "gh auth login -h github.com -s repo -s workflow -s gist";
const GH_AUTH_REFRESH_WITH_GIST_COMMAND = "gh auth refresh -h github.com -s repo -s workflow -s gist";
const GITHUB_CLASSIC_TOKEN_NEW_URL = `https://github.com/settings/tokens/new?description=${BRAND.NAME}%20desktop%20PR%20workflows&scopes=repo,workflow`;
const GITHUB_CLASSIC_TOKEN_WITH_GIST_NEW_URL = `https://github.com/settings/tokens/new?description=${BRAND.NAME}%20desktop%20PR%20workflows&scopes=repo,workflow,gist`;
const GITHUB_FINE_GRAINED_TOKEN_NEW_URL = `https://github.com/settings/personal-access-tokens/new?name=${BRAND.NAME}&description=${BRAND.NAME}%20desktop%20PR%20workflows&contents=write&pull_requests=write&metadata=read&actions=write&checks=write&statuses=read&workflows=write`;

const REQUIRED_GITHUB_REPOSITORY_PERMISSIONS = [
  "Contents: Read and write",
  "Pull requests: Read and write",
  "Metadata: Read",
  "Actions: Read and write",
  "Checks: Read and write",
  "Commit statuses: Read",
  "Workflows: Write",
] as const;


function detectTokenType(token: string): TokenType {
  if (token.startsWith("github_pat_")) return "fine-grained";
  if (token.startsWith("ghp_")) return "classic";
  return "unknown";
}

function tokenTypeDetectionLabel(type: TokenType): string {
  switch (type) {
    case "classic":
      return "Looks like a classic token";
    case "fine-grained":
      return "Looks like a fine-grained token";
    default:
      return `Not a format ${BRAND.NAME} recognizes; it will still try it`;
  }
}

export function GitHubSection() {
  const dismissals = useBannerDismissals();
  const projectRoot = useAppStore(selectActiveProjectRoot);
  const issueTopBar = useIssueTopBarPreferences();
  const { repo: issueRepo } = useProjectGitHubRepo();
  const issueAccess = useGitHubIssueWriteAccess(issueRepo);
  const [githubStatus, setGithubStatus] = useState<GitHubStatus | null>(null);
  // A failed status read left every row on "…" and the credential ladder
  // offering sign-in to a person who is already signed in. Say it failed.
  const [statusError, setStatusError] = useState<string | null>(null);
  const [githubTokenDraft, setGithubTokenDraft] = useState("");
  const [githubBusy, setGithubBusy] = useState(false);
  const [diagnosticsRefreshNonce, setDiagnosticsRefreshNonce] = useState(0);
  const [showPatSetup, setShowPatSetup] = useState(false);
  const [transcriptGistsEnabled, setTranscriptGistsEnabled] = useState(false);
  // Every read and write below goes to this page's machine: its credential
  // store, its gh login, its App authorization.
  const { pin, machineId, isThisMachine, machineName } = useSettingsMachineScope();
  // The App row in the ladder below reports why the App credential is idle, and
  // only this status can tell a paused renewal from a dead authorization. Shared
  // with the install panel on this same page, which is where it is disconnected.
  const { appAuth, loaded: appAuthLoaded } = useGithubAppUserAuth(pin);
  const accountAppUi = useGithubAccountApp();
  // The account's choice: with "GitHub CLI only" the page offers neither the
  // app nor a token (an organisation that blocks both).
  const connectMode = useGithubConnectMode();
  const cliOnly = connectMode.mode === "cli_only";
  const [savingConnectMode, setSavingConnectMode] = useState(false);
  const handleConnectMode = (mode: GithubConnectMode) => {
    setSavingConnectMode(true);
    if (mode === "cli_only") setShowPatSetup(false);
    void setGithubConnectMode(mode)
      .then((error) => {
        if (error) showToast({ tone: "error", title: "Couldn't change how GitHub connects", message: error });
      })
      .finally(() => setSavingConnectMode(false));
  };

  const pinRef = useRef(pin);
  pinRef.current = pin;
  const statusRequestRef = useRef(0);
  const readStatus = useCallback((force = false): Promise<void> => {
    // Switching machines while a read is in flight must not land the old
    // machine's answer (or clear the new machine's real error). A person's
    // retry forces past the credential/status caches.
    const request = ++statusRequestRef.current;
    return window.ade.github
      .getStatus(force ? { forceRefresh: true } : undefined, pinRef.current)
      .then((status) => {
        if (statusRequestRef.current !== request) return;
        setGithubStatus(status);
        setStatusError(null);
      })
      .catch((error: unknown) => {
        if (statusRequestRef.current !== request) return;
        setStatusError(plainErrorText(error, `${BRAND.NAME} couldn't check GitHub on this computer.`));
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    readStatus();
    Promise.resolve()
      .then(() => window.ade.projectConfig.get(requirePin(pin)))
      .then((snapshot) => {
        if (cancelled) return;
        setTranscriptGistsEnabled(snapshot.effective.github?.prTranscriptGists?.enabled === true);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [pin, readStatus]);

  useEffect(() => {
    if (connectMode.loaded) void readStatus();
  }, [connectMode.mode, connectMode.loaded, readStatus]);

  // A credential can change while this page stays open (gh logs out, a token
  // is saved elsewhere), so read the status again when ADE comes back to the
  // front and when any surface reports a change. The reads are cached in the
  // main process for 30 seconds, so this costs little.
  useEffect(() => {
    const reload = () => { void readStatus(); };
    const onVisibility = () => {
      if (document.visibilityState === "visible") reload();
    };
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange", onVisibility);
    const offStatus = window.ade.github.onStatusChanged?.(() => reload(), pinRef.current) ?? (() => {});
    const offAccount = onAccountScopeChange(() => { void readStatus(true); });
    return () => {
      window.removeEventListener("focus", reload);
      document.removeEventListener("visibilitychange", onVisibility);
      offStatus();
      offAccount();
    };
  }, [pin?.key, readStatus]);

  const handleSaveToken = () => {
    const token = githubTokenDraft.trim();
    if (!token) {
      showToast({ tone: "error", title: "Paste a token first", report: false });
      return;
    }
    setGithubBusy(true);
    window.ade.github
      .setToken(token, pin)
      .then((status) => {
        setGithubStatus(status);
        setGithubTokenDraft("");
        const verification = describeGithubPatVerification(status);
        if (verification.verified) {
          setShowPatSetup(false);
          showToast({ tone: "success", title: verification.message });
          return;
        }
        // Only a token GitHub refused is "not accepted"; a paused or failed check is not the token's fault.
        const failureKind = status.credentialVerification.failure?.kind;
        const rejected = failureKind === "invalid_token" || failureKind === "permission_denied";
        showToast({
          tone: rejected ? "error" : "warning",
          title: rejected ? "GitHub token not accepted" : "Token saved, not verified yet",
          message: verification.message,
        });
      })
      .catch((err) => showToast({ tone: "error", title: "GitHub action failed", message: plainErrorText(err, "Try again in a moment.") }))
      .finally(() => setGithubBusy(false));
  };

  const handleClearToken = () => {
    setGithubBusy(true);
    window.ade.github
      .clearToken(pin)
      .then((status) => {
        setGithubStatus(status);
        setShowPatSetup(false);
        showToast({ tone: "success", title: "Token removed", message: status.authSource === "gh" ? `${BRAND.NAME} is using your GitHub CLI sign-in.` : undefined });
      })
      .catch((err) => showToast({ tone: "error", title: "GitHub action failed", message: plainErrorText(err, "Try again in a moment.") }))
      .finally(() => setGithubBusy(false));
  };

  // Takes the gh login off the ADE account (every computer drops its copy), or
  // shares this computer's gh login with it again. This computer's own gh
  // login is never touched.
  const setGhAccountSharing = window.ade.github.setGhAccountSharing;
  const handleGhAccountSharing = async (enabled: boolean) => {
    if (!setGhAccountSharing) return;
    if (!enabled) {
      const confirmed = await confirmDialog({
        title: `Remove the GitHub CLI sign-in from your ${BRAND.NAME} account?`,
        message: `Every computer that uses it through your account stops, ${BRAND.CLOUD_NAME} computers too. A gh sign-in made on a computer stays on that computer.`,
        confirmLabel: "Remove from my account",
        destructive: true,
      });
      if (!confirmed) return;
    }
    setGithubBusy(true);
    setGhAccountSharing({ enabled }, pin)
      .then((status) => {
        setGithubStatus(status);
        showToast({ tone: "success", title: enabled ? `Shared with your ${BRAND.NAME} account` : `Removed from your ${BRAND.NAME} account` });
      })
      .catch((err) => showToast({ tone: "error", title: "GitHub action failed", message: plainErrorText(err, "Try again in a moment.") }))
      .finally(() => setGithubBusy(false));
  };

  const setAccountCredentialOnComputer = window.ade.github.setAccountCredentialOnComputer;
  const handleAccountCredentialOnComputer = async (kind: "gh" | "pat", enabled: boolean) => {
    if (!setAccountCredentialOnComputer) return;
    const where = isThisMachine ? "this computer" : (machineName?.trim() || "this computer");
    const label = kind === "gh" ? "GitHub CLI sign-in" : "GitHub token";
    setGithubBusy(true);
    setAccountCredentialOnComputer({ kind, enabled }, pin)
      .then((status) => {
        setGithubStatus(status);
        showToast({
          tone: "success",
          title: enabled ? `Using your account's ${label} on ${where}` : `Turned off on ${where}`,
          message: enabled ? undefined : `Your other computers and ${BRAND.CLOUD_NAME} keep using it.`,
        });
      })
      .catch((err) => showToast({
        tone: "error",
        title: "GitHub action failed",
        message: isUnsupportedAdeActionError(err)
          ? `Update ${BRAND.NAME} there to change this.`
          : plainErrorText(err, "Try again in a moment."),
      }))
      .finally(() => setGithubBusy(false));
  };

  const handleRemovePatFromAccount = async () => {
    const confirmed = await confirmDialog({
      title: `Remove the token from your ${BRAND.NAME} account?`,
      message: `Every computer that uses it through your account stops, ${BRAND.CLOUD_NAME} computers too. A token pasted on another computer stays there.`,
      confirmLabel: "Remove from my account",
      destructive: true,
    });
    if (confirmed) handleClearToken();
  };

  const handleRefreshStatus = () => {
    setGithubBusy(true);
    setDiagnosticsRefreshNonce((value) => value + 1);
    void Promise.all([readStatus(true), refreshGithubConnectMode(), refreshGithubAccountApp()]).finally(() => setGithubBusy(false));
  };

  const tokenAuthenticated = Boolean(githubStatus?.tokenStored && githubStatus?.userLogin);
  const isConnected = Boolean(githubStatus?.connected);
  const credentialPresentation = githubCredentialPresentation(githubStatus);
  const permissionMode = credentialPresentation.permissionMode;
  const isFineGrainedToken = githubStatus?.tokenType === "fine-grained";
  const authFailure = githubStatus?.authFailure ?? null;
  const authFailurePresentation = githubStatus ? describeGithubAuthFailure(githubStatus) : null;
  const credentialFallback = githubStatus?.credentialFallback ?? null;
  const resolvedAccountAxis = resolveGithubAppAccountAxis({
    appAuth,
    appAuthLoaded,
    accountAppStatus: accountAppUi.status,
    accountAppLoaded: accountAppUi.loaded,
    machineAccountApp: githubStatus?.accountApp ?? null,
    machineCannotUseAccountApp: !isThisMachine && pin != null && githubStatus != null && githubStatus.accountApp == null,
  });
  const effectiveAccountApp = resolvedAccountAxis.accountAppSummary;
  const accountFlowActive = resolvedAccountAxis.source === "account" && resolvedAccountAxis.state !== "checking";
  const accountCredentials = githubStatus?.accountCredentials ?? null;
  const credentialStates = selectGithubSignInRows(githubStatus?.credentialStates ?? [], accountFlowActive, accountCredentials);
  // An older remote runtime reports no credential chain. The token row still
  // has to be there, since it is where a token is added, replaced or removed.
  const rowsWithPat: GitHubCredentialState[] = githubStatus && !credentialStates.some((credential) => credential.source === "pat")
    ? [...credentialStates, {
      source: "pat",
      available: githubStatus.tokenStored === true,
      capabilities: ["read", "write"],
      activeFor: [],
      state: githubStatus.tokenStored ? "ready" : "unavailable",
      failure: null,
      rateLimit: null,
    }]
    : credentialStates;
  // When this computer opted out of the account's shared `gh` login, keep a row
  // visible so the person can turn it back on (never a one-way door).
  const allSignInRows: GitHubCredentialState[] = githubStatus
    && accountCredentials?.ghOffHere
    && accountCredentials.ghAvailableInAccount
    && !accountCredentials.isCloudComputer
    && !rowsWithPat.some((credential) => credential.source === "account_gh")
    ? [...rowsWithPat, {
      source: "account_gh",
      available: false,
      capabilities: ["read", "write"],
      activeFor: [],
      state: "unavailable",
      failure: null,
      rateLimit: null,
    }]
    : rowsWithPat;
  const signInRows = visibleGithubSignInRows(allSignInRows, connectMode.mode, githubStatus?.patTokenStored === true);
  const activeReadCredential = credentialStates.find((credential) => credential.activeFor.includes("read")) ?? null;
  const effectiveWriteAuthSource = githubStatus?.writeAuthSource
    ?? (githubStatus?.authSource && githubStatus.authSource !== "app" ? githubStatus.authSource : "none");
  const backgroundPausedUntil = formatGithubShortTime(githubStatus?.backgroundRefreshPausedUntil);
  const appAccount = appAuth
    ? { state: deriveGithubAccountAuthState(appAuth), blockedUntil: appAuth.refreshBlockedUntil ?? null }
    : null;
  // The ladder's own retryAt is often absent for the App, because the pause
  // lives in the credential's refresh ledger rather than in the request budget.
  // Show that deadline instead of leaving the sentence open-ended.
  const credentialFallbackRetryAt = formatGithubShortTime(
    credentialFallback?.retryAt
      ?? (credentialFallback?.fromSource === "app" ? appAccount?.blockedUntil : null),
  );
  const hasInspectableScopes = credentialPresentation.hasInspectableScopes;
  const accessState = getGitHubTokenAccessState(githubStatus?.scopes ?? []);
  const repoProbeFailed = tokenAuthenticated && githubStatus?.repoAccessOk === false;
  const hasMissingScopes = permissionMode === "scopes"
    && tokenAuthenticated
    && hasInspectableScopes
    && !accessState.hasRequiredAccess;
  let readsWithLabel = authSourceLabel(githubStatus);
  if (authFailure?.kind === "rate_limited") readsWithLabel = "Paused";
  if (activeReadCredential) readsWithLabel = credentialSourceLabel(activeReadCredential.source);
  // An unreadable credential store empties every stored-credential signal below
  // it, so "Not connected" here would be a guess drawn from credentials ADE
  // could not read. Say what is actually true instead.
  const credentialStoreUnreadable = githubStatus?.credentialStoreUnreadable === true;
  // A corroborated GitHub outage explains every red state on this card. While
  // one is active the card stops reading as "your setup is broken": the chip
  // goes neutral, the ladder's failure badges are held back, and the gh-auth
  // instructions are hidden so nobody re-runs `gh auth login` and replaces a
  // credential that was working fine.
  const outage = describeGithubOutage(githubStatus);
  let statusTone: StatusTone;
  let statusLabel: string;
  // Unreadable store first, ahead of the outage: it is a LOCAL fact with a
  // repair control two clicks away, and it stays true after GitHub recovers.
  // An outage is transient and has no action; letting it mask the one state
  // the user can actually fix would hide the fix for the duration of someone
  // else's incident.
  if (credentialStoreUnreadable) {
    statusTone = "warn";
    statusLabel = GITHUB_CREDENTIAL_STORE_UNREADABLE_COPY.statusLabel;
  } else if (outage) {
    statusTone = "neutral";
    statusLabel = outage.statusLabel;
  } else if (isConnected && describeGitTransportFailure(githubStatus)) {
    // Pull requests load, but nothing can be pushed: green "Connected" would
    // be the half-truth this card used to tell.
    statusTone = "warn";
    statusLabel = "Connected · can't push";
  } else if (isConnected && credentialFallback) {
    statusTone = "warn";
    statusLabel = "Connected · fallback";
  } else if (isConnected) {
    statusTone = "ok";
    statusLabel = "Connected";
  } else if (authFailurePresentation) {
    statusTone = "warn";
    statusLabel = authFailurePresentation.statusLabel;
  } else if (tokenAuthenticated) {
    statusTone = "warn";
    statusLabel = "Needs permission";
  } else {
    statusTone = "neutral";
    statusLabel = "Not connected";
  }
  const ghAuthAlreadyConfigured =
    githubStatus?.tokenStored === true
    && githubStatus.authSource === "gh"
    && authFailure?.kind !== "invalid_token";
  const ghCommand = transcriptGistsEnabled
    ? ghAuthAlreadyConfigured ? GH_AUTH_REFRESH_WITH_GIST_COMMAND : GH_AUTH_LOGIN_WITH_GIST_COMMAND
    : ghAuthAlreadyConfigured ? GH_AUTH_REFRESH_COMMAND : GH_AUTH_LOGIN_COMMAND;
  const shouldShowGhAuthInstructions =
    githubStatus != null
    && !isConnected
    && githubStatus.authSource !== "pat"
    // Nothing here is worth reading while the store is unreadable: the setup
    // steps would be answering a question ADE has not actually asked.
    && !credentialStoreUnreadable
    && (
      // A missing token is a local fact that an outage cannot explain away, so
      // that one instruction still stands. The other two are inferred from
      // GitHub's answers and are unreliable while GitHub is failing.
      !githubStatus.tokenStored
      || (!outage && (authFailure?.kind === "invalid_token" || hasMissingScopes))
    );
  const classicTokenUrl = transcriptGistsEnabled ? GITHUB_CLASSIC_TOKEN_WITH_GIST_NEW_URL : GITHUB_CLASSIC_TOKEN_NEW_URL;
  const openExternal = (url: string) => {
    void window.ade.app.openExternal(url);
  };

  const tag = (tone: StatusTone, label: string) => (
    <span className="kit-tag" data-tone={tone === "neutral" ? undefined : tone}>{label}</span>
  );
  const repoName = githubStatus?.repo ? `${githubStatus.repo.owner}/${githubStatus.repo.name}` : null;
  const readsWith = outage && !activeReadCredential ? "Unknown" : readsWithLabel;
  // While GitHub is down ADE can't resolve which credential would win, so it
  // reports the honest "Unknown" rather than the false-negative "Not connected".
  // Name the writer only when its credential is really there: a gh login that
  // lost its token must not read as "GitHub CLI".
  useEffect(() => {
    if (repoName && projectRoot) migrateGithubReminder(repoName, projectRoot, machineId);
  }, [repoName, projectRoot, machineId]);
  const remindersDismissed = repoName ? dismissals.isDismissed(githubReminderKey(repoName), "setup") : false;
  const writeCredentialState = credentialStates.find((credential) => credential.source === effectiveWriteAuthSource) ?? null;
  const writeCredentialMissing = writeCredentialState != null && !writeCredentialState.available;
  const writesWith = outage && effectiveWriteAuthSource === "none"
    ? "Unknown"
    : writeCredentialMissing
      ? `${credentialSourceLabel(effectiveWriteAuthSource)} · signed out`
      : credentialSourceLabel(effectiveWriteAuthSource);
  const pushesWith = gitTransportPushesWithLabel(githubStatus, credentialSourceLabel(effectiveWriteAuthSource));
  const gitTransportFailure = outage ? null : describeGitTransportFailure(githubStatus);

  const issueAccessLabel = !issueAccess
    ? null
    : issueAccess.app?.needsApproval && !issueAccess.writeSource
      ? "Needs approval"
      : issueAccess.writeSource ? "Can edit" : "Read-only";
  const heroFacts: IntegrationFact[] = [
    { label: "Repository", value: repoName ?? (githubStatus ? "None found" : "…"), mono: Boolean(repoName) },
    { label: "Reads with", value: githubStatus ? readsWith : "…" },
    { label: "Changes with", value: githubStatus ? writesWith : "…", tone: writeCredentialMissing ? "warn" : undefined },
    ...(gitTransportFailure && pushesWith
      ? [{
          label: "Pushes with",
          value: pushesWith,
          tone: "warn" as const,
          title: `Git signs in on its own for push, pull and fetch. When this computer has no git sign-in, ${BRAND.NAME} lends git its GitHub credential.`,
        }]
      : []),
    ...(issueAccessLabel
      ? [{ label: "Issues", value: issueAccessLabel, tone: issueAccessLabel === "Needs approval" ? "warn" as const : undefined, title: issueAccess ? issueAccessHint(issueAccess) : undefined }]
      : []),
  ];
  const login = githubStatus?.userLogin ?? null;
  const activeWriteSource = credentialStates.find((credential) => credential.activeFor.includes("write"))?.source ?? null;

  const tokenForm = (
    <div className="ade-ig-method-extra">
      <div className="ade-ig-choice">
        <div className="ade-ig-choice-head">
          <b>1. Create a token on GitHub</b>
        </div>
        <p>
          Classic tokens need {REQUIRED_GITHUB_CLASSIC_SCOPES.map((scope, index) => (
            <React.Fragment key={scope}>{index ? " and " : ""}<code className="ade-ig-mono">{scope}</code></React.Fragment>
          ))}. Fine-grained tokens must include this repository; both links fill in the permissions for you.
        </p>
        <div className="ade-ig-step-actions" style={{ marginTop: 0 }}>
          <button type="button" className="ade-modern-btn" data-tone="primary" onClick={() => openExternal(classicTokenUrl)}>
            <ArrowSquareOut size={12} weight="bold" /> Classic token
          </button>
          <button type="button" className="ade-modern-btn" onClick={() => openExternal(GITHUB_FINE_GRAINED_TOKEN_NEW_URL)}>
            <ArrowSquareOut size={12} weight="bold" /> Fine-grained token
          </button>
        </div>
        <details className="ade-linear-link">
          <summary className="ade-ig-note">
            All fine-grained permissions <CaretDown size={11} className="ade-linear-links-caret" />
          </summary>
          <div className="ade-ig-chips" style={{ marginTop: 8 }}>
            {REQUIRED_GITHUB_REPOSITORY_PERMISSIONS.map((perm) => (
              <span key={perm} className="kit-tag">{perm}</span>
            ))}
          </div>
        </details>
      </div>
      <div className="ade-ig-choice">
        <div className="ade-ig-choice-head"><b>2. Paste it here</b></div>
        <div className="ade-ig-form-row">
          <SettingsTextField
            type="password"
            value={githubTokenDraft}
            onChange={setGithubTokenDraft}
            placeholder="ghp_… or github_pat_…"
            ariaLabel="GitHub personal access token"
            mono
          />
          <button type="button" className="ade-modern-btn" data-tone="primary" disabled={githubBusy || !githubTokenDraft.trim()} onClick={handleSaveToken}>
            {githubBusy ? "Saving…" : "Save"}
          </button>
        </div>
        {githubTokenDraft.trim() ? (
          <span className="ade-ig-note">{tokenTypeDetectionLabel(detectTokenType(githubTokenDraft.trim()))}</span>
        ) : null}
      </div>
    </div>
  );

  // The scopes a classic token or the CLI login grants, under the row that has them.
  const scopeChips = permissionMode === "scopes" && tokenAuthenticated ? (
    <div className="ade-ig-method-extra">
      <div className="ade-ig-chips">
        {REQUIRED_GITHUB_CLASSIC_SCOPES.map((scope) => {
          const present = accessState.requirements[scope].present;
          return (
            <span key={scope} className="kit-tag" data-tone={present ? "ok" : "warn"}>
              {present ? <CheckCircle size={11} weight="fill" /> : <Warning size={11} weight="fill" />} {scope}
            </span>
          );
        })}
      </div>
    </div>
  ) : permissionMode === "fine-grained" && tokenAuthenticated ? (
    <div className="ade-ig-method-extra">
      <span className="ade-ig-note">GitHub doesn&rsquo;t list a fine-grained token&rsquo;s permissions, so {BRAND.NAME} checks the repository directly.</span>
    </div>
  ) : null;

  return (
    <IntegrationPage id="github">
      <IntegrationHero
        id="github"
        status={githubStatus ? { tone: statusTone, label: statusLabel } : { tone: "checking", label: "Checking…" }}
        account={login ? {
          avatar: login.charAt(0).toUpperCase(),
          title: `@${login}`,
          detail: `with ${credentialSourceLabel(effectiveWriteAuthSource === "none" ? githubStatus?.authSource : effectiveWriteAuthSource)}`,
        } : null}
        actions={(
          <button type="button" className="ade-modern-btn" data-size="sm" disabled={githubBusy} onClick={handleRefreshStatus}>
            <ArrowClockwise size={12} className={githubBusy ? "ade-icon-spin" : undefined} /> Check again
          </button>
        )}
        facts={heroFacts}
        topBar={{
          label: "GitHub issues",
          checked: issueTopBar.github,
          onChange: (next) => setIssueTopBarVisible("github", next),
          anchor: "github-issues-top-bar",
        }}
      />

      <div className="ade-ig-alerts">
        {statusError ? (
          <Banner
            layout="inline"
            model={{
              id: "github-status-error",
              tone: "warning",
              title: `${BRAND.NAME} couldn't read GitHub's status on this computer`,
              detail: statusError,
              actions: [{
                label: "Retry",
                onClick: () => {
                  setStatusError(null);
                  void readStatus(true);
                },
              }],
            }}
          />
        ) : null}
        {credentialStoreUnreadable ? (
          <Banner
            layout="inline"
            model={{
              id: "github-credential-store-unreadable",
              tone: "warning",
              title: GITHUB_CREDENTIAL_STORE_UNREADABLE_COPY.title,
              detail: GITHUB_CREDENTIAL_STORE_UNREADABLE_COPY.detail,
              actions: [{ label: GITHUB_CREDENTIAL_STORE_UNREADABLE_COPY.action, onClick: () => openConnectionsPanel("machines") }],
            }}
          />
        ) : null}
        {credentialFallback ? (
          <Banner
            layout="inline"
            model={{
              id: "github-credential-fallback",
              tone: "warning",
              title: (
                <span style={{ fontWeight: 500 }}>
                  <strong>{credentialSourceLabel(credentialFallback.fromSource)}</strong> isn&rsquo;t answering, so {BRAND.NAME} is using{" "}
                  <strong>{credentialSourceLabel(credentialFallback.toSource)}</strong> for now. It switches back on its own
                  {credentialFallbackRetryAt ? ` after ${credentialFallbackRetryAt}` : ""}.
                </span>
              ),
            }}
          />
        ) : null}
        {!credentialFallback && backgroundPausedUntil && authFailure?.kind !== "rate_limited" ? (
          <Banner
            layout="inline"
            model={{
              id: "github-background-paused",
              tone: "warning",
              title: (
                <span style={{ fontWeight: 500 }}>
                  Live updates are still on. Background refreshes are paused until {backgroundPausedUntil}, so GitHub keeps answering your own actions.
                </span>
              ),
            }}
          />
        ) : null}
        {gitTransportFailure && !shouldShowGhAuthInstructions ? (
          <Banner
            layout="inline"
            model={{
              id: "github-git-transport",
              tone: "warning",
              icon: <TerminalWindow size={15} weight="duotone" />,
              title: gitTransportFailure.title,
              detail: gitTransportFailure.settingsDetail,
              extra: gitTransportFailure.signInFixes ? <code className="ade-int-command">{GH_AUTH_LOGIN_COMMAND}</code> : undefined,
              actions: [{ label: "Check again", variant: "primary", onClick: handleRefreshStatus, busy: githubBusy }],
            }}
          />
        ) : null}
        {permissionMode === "auth-failure" && authFailurePresentation ? (
          <Banner
            layout="inline"
            model={{
              id: "github-auth-failure",
              // Neutral during an outage: a warning tone implies the user has
              // something to fix, and they don't.
              tone: outage ? "neutral" : "warning",
              title: authFailurePresentation.title,
              detail: authFailurePresentation.settingsDetail,
              actions: outage
                ? [{ label: "GitHub status", icon: <ArrowSquareOut size={12} />, onClick: () => openExternal(outage.actionUrl) }]
                : undefined,
            }}
          />
        ) : null}
        {hasMissingScopes ? (
          <Banner
            layout="inline"
            model={{
              id: "github-missing-scopes",
              tone: "error",
              // The token's scopes are the person's to fix, not a failure to report.
              report: false,
              title: <>Missing {accessState.usesFineGrainedPermissions ? "permissions" : "scopes"}: {accessState.missingDescriptions.join(", ")}.</>,
            }}
          />
        ) : null}
        {repoProbeFailed ? (
          <Banner
            layout="inline"
            model={{
              id: "github-repo-probe",
              tone: "error",
              title: (
                <span style={{ fontWeight: 500 }}>
                  Signed in as <strong>{githubStatus?.userLogin}</strong>, but that account can&rsquo;t reach{" "}
                  <strong>{repoName ?? "this repository"}</strong>
                  {githubStatus?.repoAccessError ? ` (${githubStatus.repoAccessError})` : ""}.
                  {isFineGrainedToken ? <> Add the repository to the token.</> : <> Check that the token can see this repository.</>}
                </span>
              ),
            }}
          />
        ) : null}
        {!cliOnly && issueAccess?.app?.needsApproval && issueAccess.app.manageUrl ? (
          <Banner
            layout="inline"
            model={{
              id: "github-issues-approval",
              tone: "neutral",
              title: `Approve the Issues permission for ${BRAND.NAME} for GitHub`,
              detail: issueAccessHint(issueAccess),
              actions: [{
                label: "Approve on GitHub",
                icon: <ArrowSquareOut size={12} />,
                onClick: () => {
                  const url = issueAccess.app?.manageUrl;
                  if (url) void window.ade?.app?.openExternal?.(url);
                },
              }],
            }}
          />
        ) : null}
      </div>

      <IntegrationCard
        anchor="github-connect-mode"
        icon={<TerminalWindow size={16} weight="duotone" />}
        title="How GitHub connects"
        hint={connectMode.error ?? (cliOnly
          ? `Uses your GitHub CLI and git sign-ins on the computers on your ${BRAND.NAME} account.`
          : "Pick GitHub CLI only if your organization blocks the App and personal access tokens.")}
        actions={(
          <SettingsSegmented<GithubConnectMode>
            ariaLabel="How GitHub connects"
            value={connectMode.mode}
            disabled={!connectMode.loaded || savingConnectMode || connectMode.error != null}
            onChange={handleConnectMode}
            options={[
              { value: "app_or_token", label: "App, token or CLI" },
              { value: "cli_only", label: "GitHub CLI only" },
            ]}
          />
        )}
      />

      {repoName ? (
        <IntegrationCard anchor="github-reminders" icon={<Bell size={16} weight="duotone" />} title="Reminders"
          hint={remindersDismissed
            ? `Setup reminders are dismissed for ${repoName}, across its worktrees.`
            : `Setup reminders are enabled for ${repoName}. Credential and Git transport failures are reported separately.`}
          actions={(
            <button type="button" className="ade-modern-btn" onClick={() => {
              if (remindersDismissed) resetGithubReminders(repoName, projectRoot);
              else dismissals.dismiss(githubReminderKey(repoName), "setup");
            }}>{remindersDismissed ? "Show reminders again" : "Dismiss setup reminders"}</button>
          )}
        />
      ) : null}

      <IntegrationColumns>
        <IntegrationCard
          anchor="github-connection"
          icon={<Key size={16} weight="duotone" />}
          title="Your sign-in"
          hint={`${BRAND.NAME} uses the first of these that works. Changes to GitHub go through one that can write.`}
        >
          {shouldShowGhAuthInstructions ? (
            <div className="ade-ig-choice" data-primary="true">
              <div className="ade-ig-choice-head">
                <TerminalWindow size={16} weight="duotone" />
                <b>Sign in with the GitHub CLI</b>
                <span className="kit-tag">Recommended</span>
              </div>
              <p>{githubStatus?.ghAuthError ? githubStatus.ghAuthError : "Run this in a terminal, then press Check again."}</p>
              <code className="ade-int-command" style={{ marginTop: 0 }}>{ghCommand}</code>
            </div>
          ) : null}
          <div className="ade-ig-rows" style={{ marginBottom: -18 }}>
            {signInRows.length === 0 ? (
              <div className="ade-ig-row"><span className="ade-ig-note">Checking sign-ins…</span></div>
            ) : signInRows.map((credential) => {
              const isPat = credential.source === "pat";
              const active = credential.activeFor.length > 0;
              const badge = isPat && cliOnly && !active
                ? { label: "Saved · unused", tone: "neutral" as const }
                : credentialStateBadge(credential, outage != null, appAccount, effectiveAccountApp, accountCredentials);
              const account = accountLine(credential, accountCredentials, githubStatus?.patTokenStored === true, hasMissingScopes, { isThisMachine, machineName });
              // An older runtime has no gh sharing action; its account line has no button.
              const accountAction = account?.action && (account.action === "remove-pat" || setGhAccountSharing) ? account.action : null;
              const computerAction = account?.computerAction && setAccountCredentialOnComputer ? account.computerAction : null;
              return (
                <div key={credential.source} className="ade-ig-method" data-active={active ? "true" : undefined}>
                  <span className="ade-ig-method-icon" aria-hidden>{credentialSourceIcon(credential.source)}</span>
                  <span className="ade-ig-method-name">
                    <b>{credentialSourceLabel(credential.source)}</b>
                    <small>
                      {credentialSourceDetail(credential.source, accountCredentials, effectiveAccountApp, cliOnly, credential.available)}
                    </small>
                  </span>
                  <span className="ade-ig-method-side">
                    {isPat && githubStatus?.patTokenStored && !accountCredentials?.patFromAccount ? (
                      <button type="button" className="ade-modern-btn" data-variant="ghost" data-size="sm" disabled={githubBusy} onClick={handleClearToken}>
                        Remove
                      </button>
                    ) : null}
                    {isPat && !cliOnly ? (
                      <button type="button" className="ade-modern-btn" data-size="sm" disabled={githubBusy} onClick={() => setShowPatSetup((value) => !value)}>
                        {showPatSetup ? "Cancel" : githubStatus?.patTokenStored ? "Replace" : "Add token"}
                      </button>
                    ) : null}
                    {tag(badge.tone, badge.label)}
                  </span>
                  {account ? (
                    <div className="ade-ig-method-extra">
                      <p className="ade-ig-note ade-ig-account-line">
                        <span className="ade-ig-account-copy">{account.note}{account.updateNotice ? ` ${account.updateNotice}` : ""}</span>
                        {(computerAction || accountAction) ? (
                          <span className="ade-ig-account-actions">
                            {computerAction ? (
                              <button
                                type="button"
                                className="ade-modern-btn"
                                data-variant={computerAction.enabled ? undefined : "ghost"}
                                data-size="sm"
                                disabled={githubBusy}
                                onClick={() => void handleAccountCredentialOnComputer(computerAction.kind, computerAction.enabled)}
                              >
                                {computerAction.label}
                              </button>
                            ) : null}
                            {accountAction ? (
                              <button
                                type="button"
                                className="ade-modern-btn"
                                data-variant={accountAction === "share-gh" ? undefined : "ghost"}
                                data-size="sm"
                                disabled={githubBusy}
                                onClick={() => {
                                  if (accountAction === "remove-pat") void handleRemovePatFromAccount();
                                  else void handleGhAccountSharing(accountAction === "share-gh");
                                }}
                              >
                                {accountAction === "share-gh" ? "Share with my account" : "Remove from my account"}
                              </button>
                            ) : null}
                          </span>
                        ) : null}
                      </p>
                      {account.command ? <code className="ade-int-command" style={{ marginTop: 0 }}>{account.command}</code> : null}
                    </div>
                  ) : null}
                  {isPat && showPatSetup && !cliOnly ? tokenForm : null}
                  {credential.source === activeWriteSource && !(isPat && showPatSetup && !cliOnly) ? scopeChips : null}
                </div>
              );
            })}
          </div>
        </IntegrationCard>

        {cliOnly ? (
          <IntegrationCard
            anchor="github-cli-only"
            icon={<WebhooksLogo size={16} weight="duotone" />}
            title={`What needs ${BRAND.NAME} for GitHub`}
            hint="Pull requests, checks and issues use your GitHub CLI sign-in. Pushes and pulls use git."
          >
            <div className="ade-ig-choice" data-github-app-only-features="">
              <p><b>Live pull request updates.</b> GitHub sends review and check updates to {BRAND.NAME} immediately through the App. In CLI-only mode, {BRAND.NAME} checks for changes periodically.</p>
              <p><b>GitHub on {BRAND.CLOUD_NAME} computers.</b> Share your GitHub CLI sign-in with your {BRAND.NAME} account instead (on the GitHub CLI row).</p>
            </div>
          </IntegrationCard>
        ) : (
          <GitHubAppInstallPanel
            pin={pin}
            accountApp={githubStatus?.accountApp ?? null}
            machineCannotUseAccountApp={!isThisMachine && pin != null && githubStatus != null && githubStatus.accountApp == null}
            onAccountAppChanged={handleRefreshStatus}
          />
        )}
      </IntegrationColumns>

      {!cliOnly ? (
        <GitHubAppRepoDiagnostics
          appConnected={accountAppUi.connected}
          activeRepo={githubStatus?.repo ?? null}
          activeRepoProbeFailed={repoProbeFailed}
          fallbackSignIn={(() => {
            const healthy = (source: "gh" | "account_gh" | "pat" | "environment") =>
              (githubStatus?.credentialStates ?? []).some((c) => c.source === source && c.available && c.state !== "cooldown");
            if (effectiveWriteAuthSource === "gh" || effectiveWriteAuthSource === "account_gh" || healthy("gh") || healthy("account_gh")) {
              return "gh";
            }
            if (effectiveWriteAuthSource === "pat" || effectiveWriteAuthSource === "environment" || healthy("pat") || healthy("environment")) {
              return "token";
            }
            return null;
          })()}
          refreshNonce={diagnosticsRefreshNonce}
        />
      ) : null}
    </IntegrationPage>
  );
}
