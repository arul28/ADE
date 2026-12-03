/* @vitest-environment jsdom */

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GitHubAccountAppAccountStatus,
  GitHubAppInstallationStatus,
  GitHubAppUserAuthStatus,
  GitHubStatus,
} from "../../../shared/types";
import { GitHubSection } from "./GitHubSection";
import { resetGithubAppUserAuthForTests } from "../../lib/useGithubAppUserAuth";
import { resetGithubAccountAppForTests } from "../../lib/useGithubAccountApp";
import { resetGithubAppInstallationSyncForTests } from "../../lib/githubAppInstallSync";
import { makeAppAuth } from "../../lib/githubIntegrationStatus.testFixtures";

function makeInstall(): GitHubAppInstallationStatus {
  return {
    repo: { owner: "arul28", name: "DAEX" },
    appName: "DAEX",
    appSlug: "daex-for-github",
    installUrl: "https://github.com/apps/daex-for-github/installations/new",
    manageUrl: "https://github.com/settings/installations",
    relayConfigured: true,
    installed: true,
    state: "configured",
    installationId: 1,
    repositorySelection: "all",
    lastSeenAt: null,
    webhookEvents: ["pull_request"],
    missingWebhookEvents: [],
    webhookState: "active",
    webhookLastSeenAt: null,
    checkedAt: "2026-12-03T08:00:00.000Z",
    error: null,
    appUserAuthFailure: null,
  };
}

function makeStatus(overrides: Partial<GitHubStatus> = {}): GitHubStatus {
  return {
    tokenStored: true,
    patTokenStored: false,
    tokenDecryptionFailed: false,
    credentialStoreUnreadable: false,
    storageScope: "app",
    authSource: "gh",
    writeAuthSource: "gh",
    writeUserLogin: "arul28",
    tokenType: "oauth",
    repo: { owner: "arul28", name: "DAEX" },
    hasOrigin: true,
    originUnknown: false,
    userLogin: "arul28",
    scopes: ["repo", "workflow"],
    ghCliPath: "/opt/homebrew/bin/gh",
    ghAuthError: null,
    checkedAt: "2026-12-03T08:00:00.000Z",
    authFailure: null,
    rateLimit: null,
    credentialStates: [
      { source: "environment", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
      { source: "app", available: false, capabilities: ["read"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
      { source: "gh", available: true, capabilities: ["read", "write"], activeFor: ["read", "write"], state: "active", failure: null, rateLimit: null },
      { source: "pat", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
      { source: "account_app", available: true, capabilities: ["read", "write"], activeFor: [], state: "ready", failure: null, rateLimit: null },
      { source: "account_gh", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
    ],
    credentialFallback: null,
    backgroundRefreshPausedUntil: null,
    repoAccessOk: true,
    repoAccessError: null,
    connected: true,
    gitTransport: { state: "ok", via: "system", adeCredentialTried: false, checkedAt: "2026-12-03T08:00:00.000Z" },
    accountCredentials: { patFromAccount: false, ghFromAccount: false, ghSharedFromHere: false, ghRemovedFromAccount: false },
    accountApp: {
      connected: true,
      githubLogin: "arul28",
      state: "connected",
      stateReason: null,
      localLogin: null,
      loginMismatch: false,
      repoGrant: {
        owner: "arul28",
        installed: true,
        accountType: "User",
        missingPermissions: [],
        manageUrl: "https://github.com/settings/installations/1",
        canWrite: true,
        canEditIssues: true,
        canPush: true,
      },
    },
    ...overrides,
  };
}

function setupAde(args: {
  status: GitHubStatus;
  appAuth: GitHubAppUserAuthStatus;
  accountAppStatus?: GitHubAccountAppAccountStatus;
}) {
  Object.defineProperty(window, "ade", {
    configurable: true,
    writable: true,
    value: {
      github: {
        getStatus: vi.fn(async () => args.status),
        getAppInstallationStatus: vi.fn(async () => makeInstall()),
        getAppUserAuthStatus: vi.fn(async () => args.appAuth),
        onStatusChanged: vi.fn(() => () => {}),
        ...(args.accountAppStatus
          ? {
            getAccountAppStatus: vi.fn(async () => args.accountAppStatus),
            startAccountAppSignIn: vi.fn(),
            readAccountAppSignIn: vi.fn(),
            signOutAccountApp: vi.fn(),
          }
          : {}),
      },
      accountSettings: {
        get: vi.fn(async () => ({ ok: true, value: "app_or_token" })),
        set: vi.fn(async () => ({ ok: true })),
        sync: vi.fn(async () => ({ ok: true })),
        onChanged: vi.fn(() => () => {}),
      },
      projectConfig: {
        get: vi.fn(async () => ({ effective: { github: { prTranscriptGists: { enabled: false } } } })),
      },
      app: {
        openExternal: vi.fn(async () => {}),
      },
    },
  });
}

describe("GitHubSection sign-in ladder", () => {
  const originalAde = window.ade;

  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    resetGithubAppUserAuthForTests();
    resetGithubAccountAppForTests();
    resetGithubAppInstallationSyncForTests();
    Object.defineProperty(window, "ade", { configurable: true, writable: true, value: originalAde });
  });

  it("hides the obsolete unavailable legacy app row when using the DAEX account GitHub App", async () => {
    setupAde({
      status: makeStatus(),
      appAuth: makeAppAuth({ tokenStored: false, credentialState: "missing" }),
      accountAppStatus: {
        available: true,
        error: null,
        connected: true,
        state: "active",
        stateReason: null,
        githubLogin: "arul28",
        connectedAt: 1,
        origin: "web_flow",
      },
    });

    await act(async () => {
      render(<GitHubSection />);
    });
    await act(async () => {});

    expect(screen.queryByText("Reads only · set up on the right")).toBeNull();
    expect(screen.getByText("DAEX for GitHub, from your DAEX account")).toBeTruthy();
    expect(screen.getByText("Connected to your DAEX account as @arul28")).toBeTruthy();
  });

  it("shows 'Set up on the right' on the account_app row when the account App flow is available but not connected yet", async () => {
    setupAde({
      status: makeStatus({
        accountApp: {
          connected: false,
          githubLogin: null,
          state: "not_connected",
          stateReason: null,
          localLogin: null,
          loginMismatch: false,
          repoGrant: null,
        },
        credentialStates: [
          { source: "environment", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
          { source: "app", available: false, capabilities: ["read"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
          { source: "gh", available: true, capabilities: ["read", "write"], activeFor: ["read", "write"], state: "active", failure: null, rateLimit: null },
          { source: "pat", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
          { source: "account_app", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
        ],
      }),
      appAuth: makeAppAuth({ tokenStored: false, credentialState: "missing" }),
      accountAppStatus: {
        available: true,
        error: null,
        connected: false,
        state: null,
        stateReason: null,
        githubLogin: null,
        connectedAt: null,
        origin: null,
      },
    });

    await act(async () => {
      render(<GitHubSection />);
    });
    await act(async () => {});

    expect(screen.queryByText("Reads only · set up on the right")).toBeNull();
    expect(screen.getByText("DAEX for GitHub, from your DAEX account")).toBeTruthy();
    expect(screen.getByText("Set up on the right")).toBeTruthy();
  });

  it("keeps the legacy app row when this machine still holds a local device-flow credential", async () => {
    setupAde({
      status: makeStatus({
        credentialStates: [
          { source: "environment", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
          { source: "app", available: true, capabilities: ["read"], activeFor: ["read"], state: "active", failure: null, rateLimit: null },
          { source: "gh", available: true, capabilities: ["read", "write"], activeFor: ["write"], state: "active", failure: null, rateLimit: null },
          { source: "pat", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
          { source: "account_app", available: false, capabilities: ["read", "write"], activeFor: [], state: "unavailable", failure: null, rateLimit: null },
        ],
      }),
      appAuth: makeAppAuth({ tokenStored: true, credentialState: "authorized", userLogin: "arul28" }),
      accountAppStatus: {
        available: true,
        error: null,
        connected: false,
        state: null,
        stateReason: null,
        githubLogin: null,
        connectedAt: null,
        origin: null,
      },
    });

    await act(async () => {
      render(<GitHubSection />);
    });
    await act(async () => {});

    expect(screen.getByText("Reads only · set up on the right")).toBeTruthy();
  });
});
