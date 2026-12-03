/* @vitest-environment jsdom */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GitHubAppInstallationStatus,
  GitHubStatus,
  SyncRouteHealth,
} from "../../../shared/types";
import { IntegrationBanners, type IntegrationBannersProps } from "./IntegrationBanners";
import { AppBannerHost } from "../ui/notice";
import { resetAppBannersForTests } from "../ui/notice/appBannerStore";
import { useAppStore } from "../../state/appStore";
import { resetGithubAccountAppForTests } from "../../lib/useGithubAccountApp";
import {
  publishGithubAppInstallationStatus,
  resetGithubAppInstallationSyncForTests,
} from "../../lib/githubAppInstallSync";

/** The registrar plus the one host that draws what it registers. */
function Harness(props: IntegrationBannersProps) {
  return (
    <>
      <IntegrationBanners {...props} />
      <AppBannerHost />
    </>
  );
}
import { deriveGitHubServiceHealth } from "../../../shared/githubServiceHealth";
import { makeAppAuth } from "../../lib/githubIntegrationStatus.testFixtures";

// Built through the real parser rather than hand-written, so the fixture stays
// honest against deriveGitHubServiceHealth's own rules.
const OUTAGE_HEALTH = deriveGitHubServiceHealth({
  status: { indicator: "major", description: "Partial System Outage" },
  components: [
    { id: "brv1bkgrwx7q", name: "API Requests", status: "major_outage" },
    { id: "hhtssxt0f5v2", name: "Pull Requests", status: "major_outage" },
  ],
  incidents: [{ name: "Incident with GitHub.com", shortlink: "https://stspg.io/live", resolved_at: null }],
})!;

/**
 * The real broken state from the reported bug: a stored gh credential that
 * GitHub refused to validate because GitHub itself was returning 503.
 */
function makeOutageStatus(overrides: Partial<GitHubStatus> = {}): GitHubStatus {
  return makeGithubStatus({
    tokenStored: true,
    authSource: "gh",
    tokenType: "oauth",
    writeAuthSource: "none",
    authFailure: {
      kind: "service_unavailable",
      message: "No server is currently available to service your request.",
      retryAt: null,
    },
    ...overrides,
  });
}

function makeInstall(overrides: Partial<GitHubAppInstallationStatus> = {}): GitHubAppInstallationStatus {
  return {
    repo: { owner: "o", name: "r" },
    appName: "ADE",
    appSlug: "daex-for-github",
    installUrl: "https://github.com/apps/daex-for-github/installations/new",
    manageUrl: "https://github.com/settings/installations",
    relayConfigured: false,
    installed: false,
    state: "not_installed",
    installationId: null,
    repositorySelection: null,
    lastSeenAt: null,
    webhookEvents: [],
    missingWebhookEvents: [],
    webhookState: "unknown",
    webhookLastSeenAt: null,
    checkedAt: "2026-07-01T00:00:00.000Z",
    error: null,
    appUserAuthFailure: null,
    ...overrides,
  };
}

function makeGithubStatus(overrides: Partial<GitHubStatus> = {}): GitHubStatus {
  return {
    tokenStored: false,
    patTokenStored: false,
    tokenDecryptionFailed: false,
    storageScope: "app",
    authSource: "none",
    repo: { owner: "o", name: "r" },
    hasOrigin: true,
    userLogin: null,
    scopes: [],
    ghCliPath: null,
    ghAuthError: null,
    checkedAt: null,
    repoAccessOk: null,
    repoAccessError: null,
    connected: false,
    ...overrides,
  };
}

function setAdeMock(github: Record<string, unknown> | undefined): void {
  Object.defineProperty(window, "ade", {
    configurable: true,
    value: {
      github,
      prs: { onEvent: vi.fn(() => () => {}) },
      app: { openExternal: vi.fn(async () => {}) },
    },
  });
}

function baseProps(overrides: Partial<IntegrationBannersProps> = {}): IntegrationBannersProps {
  return {
    machineId: "local",
    currentProjectRoot: "/project/a",
    githubStatus: null,
    hasAnyAiProvider: true,
    freeModelsReady: false,
    aiStatusLoaded: true,
    relayHealth: null,
    accountDirectoryNoReply: false,
    navigate: vi.fn() as unknown as IntegrationBannersProps["navigate"],
    ...overrides,
  };
}

function makeRelayHealth(
  overrides: Partial<SyncRouteHealth["relay"]> = {},
): SyncRouteHealth["relay"] {
  return {
    enabled: true,
    relayControlConnected: false,
    relayBridgeValidated: false,
    lastFailureAt: null,
    skipReason: null,
    lastControlError: null,
    lastControlOpenAt: null,
    lastBridgeValidationAt: null,
    relayControlSuppressed: false,
    relayControlSuppressedReason: null,
    relayControlFailingSinceMs: null,
    ...overrides,
  };
}

describe("IntegrationBanners", () => {
  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    // The tab's copy: the GitHub App status is read there.
    useAppStore.setState({
      projectBinding: { kind: "local", key: "local:/project/a", rootPath: "/project/a", displayName: "a" },
    });
  });

  afterEach(() => {
    cleanup();
    resetAppBannersForTests();
    resetGithubAccountAppForTests();
    resetGithubAppInstallationSyncForTests();
    useAppStore.setState({ projectBinding: null });
  });

  it("caps at two banners and collapses the rest behind an expandable row", async () => {
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall()),
      getAppUserAuthStatus: vi.fn(async () => makeAppAuth()),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(
        <Harness
          {...baseProps({
            githubStatus: makeGithubStatus(),
            hasAnyAiProvider: false,
            aiStatusLoaded: true,
            relayHealth: makeRelayHealth({ relayControlSuppressed: true }),
          })}
        />,
      );
    });
    // Flush the async GitHub App status read so the App repo block appears.
    await act(async () => {});

    // Four banners are active; only the first two render, the rest collapse.
    expect(screen.getAllByRole("status")).toHaveLength(2);
    expect(screen.getByText("o/r isn't connected to the DAEX GitHub App")).toBeTruthy();
    expect(screen.getByText("GitHub CLI or token not connected")).toBeTruthy();
    expect(screen.queryByText("No AI provider configured")).toBeNull();

    const toggle = screen.getByRole("button", { name: /2 more notices/i });

    await act(async () => {
      toggle.click();
    });

    expect(screen.getAllByRole("status")).toHaveLength(4);
    expect(screen.getByText("No AI provider configured")).toBeTruthy();
    expect(screen.getByText("Another DAEX process owns this machine's relay connection")).toBeTruthy();
  });

  it("dismisses a banner and persists the dismissal to storage", async () => {
    // No GitHub App API → no App block; only the missing-AI banner is active.
    setAdeMock(undefined);

    await act(async () => {
      render(
        <Harness
          {...baseProps({ hasAnyAiProvider: false, aiStatusLoaded: true })}
        />,
      );
    });

    expect(screen.getByText("No AI provider configured")).toBeTruthy();

    await act(async () => {
      screen.getByRole("button", { name: "Dismiss: No AI provider configured" }).click();
    });

    expect(screen.queryByText("No AI provider configured")).toBeNull();
    const stored = window.localStorage.getItem("ade.bannerDismiss.v1");
    expect(stored).toContain("ai-provider:/project/a");
  });

  it.each([null, { owner: "o", name: "r" }])(
    "keeps a dismissed credential alarm on its machine until that machine recovers (repo %j)",
    async (repo) => {
      setAdeMock(undefined);
      const broken = makeGithubStatus({ repo, credentialStoreUnreadable: true });
      const healthy = makeGithubStatus({ repo, connected: true, tokenStored: true, authSource: "gh", writeAuthSource: "gh" });
      const props = (machineId: string, githubStatus: GitHubStatus) => baseProps({ machineId, githubStatus });
      const view = render(<Harness {...props("machine-a", broken)} />);
      const warning = () => screen.queryByRole("button", { name: /^Dismiss:/ });
      expect(warning()).not.toBeNull();
      await act(async () => { warning()!.click(); });
      expect(warning()).toBeNull();

      // Recovery elsewhere must not clear A's dismissal.
      await act(async () => { view.rerender(<Harness {...props("machine-b", healthy)} />); });
      await act(async () => { view.rerender(<Harness {...props("machine-a", broken)} />); });
      expect(warning()).toBeNull();

      // A recovers; a recurrence on A is actionable new information.
      await act(async () => { view.rerender(<Harness {...props("machine-a", healthy)} />); });
      await act(async () => { view.rerender(<Harness {...props("machine-a", broken)} />); });
      expect(warning()).not.toBeNull();
    },
  );

  it("shows the write-access banner for a connected read-only GitHub App", async () => {
    setAdeMock(undefined);

    await act(async () => {
      render(<Harness {...baseProps({
        githubStatus: makeGithubStatus({
          tokenStored: true,
          authSource: "app",
          writeAuthSource: "none",
          userLogin: "octocat",
          connected: true,
        }),
      })} />);
    });

    expect(screen.getByText("GitHub write access isn't connected")).toBeTruthy();
  });

  /**
   * `loadAppStatus` sets `appStatusLoaded` even when the auth read throws or the
   * host does not implement the call, so "loaded" alone does not mean an auth
   * DTO arrived. A null one is a failed read, not a report of "not authorized" —
   * and acting on it painted a banner the user could do nothing about.
   */
  it("stays quiet when the account read fails but the install check succeeds", async () => {
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall()),
      getAppUserAuthStatus: vi.fn(async () => {
        throw new Error("the host refused the account read");
      }),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(<Harness {...baseProps()} />);
    });
    await act(async () => {});

    expect(screen.queryByText("GitHub App not authorized")).toBeNull();
    expect(screen.queryAllByRole("status")).toHaveLength(0);
  });

  // The same install DTO WITH an account read that landed still raises it, so
  // the check above is about the missing read and not about the install state.
  it("still raises the account banner when the read lands and says missing", async () => {
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall()),
      getAppUserAuthStatus: vi.fn(async () => makeAppAuth({ tokenStored: false, credentialState: "missing" })),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(<Harness {...baseProps()} />);
    });
    await act(async () => {});

    expect(screen.getByText("GitHub App not authorized")).toBeTruthy();
  });

  it("does not raise 'GitHub App not authorized' when the DAEX account GitHub App is connected", async () => {
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall({
        relayConfigured: true,
        installed: false,
        state: "error",
        error: "Transient network error",
      })),
      getAppUserAuthStatus: vi.fn(async () => makeAppAuth({ tokenStored: false, credentialState: "missing" })),
      getAccountAppStatus: vi.fn(async () => ({
        available: true,
        error: null,
        connected: true,
        state: "active",
        stateReason: null,
        githubLogin: "arul28",
        connectedAt: 1,
        origin: "web_flow",
      })),
      startAccountAppSignIn: vi.fn(),
      readAccountAppSignIn: vi.fn(),
      signOutAccountApp: vi.fn(),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(<Harness {...baseProps()} />);
    });
    await act(async () => {});

    expect(screen.queryByText("GitHub App not authorized")).toBeNull();
    expect(screen.queryAllByRole("status")).toHaveLength(0);
  });

  it("shows the repo install banner (and clears it when Settings publishes an installed status) while account App is connected", async () => {
    const binding = { kind: "local" as const, key: "local:/project/a", rootPath: "/project/a", displayName: "a" };
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall({
        relayConfigured: true,
        installed: false,
        state: "not_installed",
      })),
      getAppUserAuthStatus: vi.fn(async () => makeAppAuth({ tokenStored: false, credentialState: "missing" })),
      getAccountAppStatus: vi.fn(async () => ({
        available: true,
        error: null,
        connected: true,
        state: "active",
        stateReason: null,
        githubLogin: "arul28",
        connectedAt: 1,
        origin: "web_flow",
      })),
      startAccountAppSignIn: vi.fn(),
      readAccountAppSignIn: vi.fn(),
      signOutAccountApp: vi.fn(),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(<Harness {...baseProps()} />);
    });
    await act(async () => {});

    expect(screen.queryByText("GitHub App not authorized")).toBeNull();
    expect(screen.getByText("o/r isn't connected to the DAEX GitHub App")).toBeTruthy();

    await act(async () => {
      publishGithubAppInstallationStatus(binding, makeInstall({
        relayConfigured: true,
        installed: true,
        state: "configured",
        webhookState: "active",
      }));
    });

    expect(screen.queryByText("o/r isn't connected to the DAEX GitHub App")).toBeNull();
  });

  it("shows 'GitHub App authorization expired' when the account App needs re-authorization", async () => {
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall({
        relayConfigured: true,
        installed: false,
        state: "error",
        error: "Auth expired",
      })),
      getAppUserAuthStatus: vi.fn(async () => makeAppAuth({ tokenStored: false, credentialState: "missing" })),
      getAccountAppStatus: vi.fn(async () => ({
        available: true,
        error: null,
        connected: true,
        state: "needs_reauth",
        stateReason: "revoked",
        githubLogin: "arul28",
        connectedAt: 1,
        origin: "web_flow",
      })),
      startAccountAppSignIn: vi.fn(),
      readAccountAppSignIn: vi.fn(),
      signOutAccountApp: vi.fn(),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(<Harness {...baseProps()} />);
    });
    await act(async () => {});

    expect(screen.getByText("GitHub App authorization expired")).toBeTruthy();
  });
});

describe("IntegrationBannerHost relay-offline banner", () => {
  const NOW = new Date("2026-07-20T12:00:00.000Z").getTime();

  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    // No GitHub App API → the relay banner is the only candidate in these cases.
    setAdeMock(undefined);
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    resetAppBannersForTests();
    vi.useRealTimers();
  });

  async function renderWithRelay(relay: SyncRouteHealth["relay"] | null): Promise<void> {
    await act(async () => {
      render(<Harness {...baseProps({ relayHealth: relay })} />);
    });
  }

  it("surfaces the process-conflict case immediately, with no grace period", async () => {
    await renderWithRelay(
      makeRelayHealth({
        relayControlSuppressed: true,
        relayControlSuppressedReason: "Another ADE process owns the relay connection for this machine.",
        relayControlFailingSinceMs: NOW - 1_000,
      }),
    );

    expect(screen.getByText("Another DAEX process owns this machine's relay connection")).toBeTruthy();
    expect(
      screen.getByText(/Quit the other DAEX app or brain on this machine/),
    ).toBeTruthy();
  });

  it("stays quiet while relay has only been down for 30 seconds", async () => {
    await renderWithRelay(makeRelayHealth({ relayControlFailingSinceMs: NOW - 30_000 }));

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the outage banner once relay has been down for five minutes", async () => {
    await renderWithRelay(
      makeRelayHealth({
        relayControlFailingSinceMs: NOW - 5 * 60_000,
        lastControlError: "relay handshake timed out",
      }),
    );

    expect(screen.getByText("DAEX Relay is not connected")).toBeTruthy();
    expect(screen.getByText("relay handshake timed out")).toBeTruthy();
  });

  it("says nothing while the relay control is connected", async () => {
    await renderWithRelay(
      makeRelayHealth({
        relayControlConnected: true,
        relayBridgeValidated: true,
        relayControlFailingSinceMs: null,
      }),
    );

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing when the relay is disabled, however long it has been down", async () => {
    await renderWithRelay(
      makeRelayHealth({ enabled: false, relayControlFailingSinceMs: NOW - 60 * 60_000 }),
    );

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing before the first sync snapshot lands", async () => {
    await renderWithRelay(null);

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("raises the banner on its own once the grace window elapses", async () => {
    await renderWithRelay(makeRelayHealth({ relayControlFailingSinceMs: NOW - 30_000 }));
    expect(screen.queryByRole("status")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(95_000);
    });

    expect(screen.getByText("DAEX Relay is not connected")).toBeTruthy();
  });

  it("keeps a dismissed outage from hiding a later process conflict", async () => {
    const { rerender } = render(
      <Harness
        {...baseProps({ relayHealth: makeRelayHealth({ relayControlFailingSinceMs: NOW - 5 * 60_000 }) })}
      />,
    );
    await act(async () => {});

    await act(async () => {
      screen.getByRole("button", { name: "Dismiss: DAEX Relay is not connected" }).click();
    });
    expect(screen.queryByRole("status")).toBeNull();

    await act(async () => {
      rerender(
        <Harness
          {...baseProps({
            relayHealth: makeRelayHealth({
              relayControlSuppressed: true,
              relayControlSuppressedReason: "Another ADE process owns the relay connection for this machine.",
              relayControlFailingSinceMs: NOW - 5 * 60_000,
            }),
          })}
        />,
      );
    });

    expect(screen.getByText("Another DAEX process owns this machine's relay connection")).toBeTruthy();
  });

  // The bug this feature exists for: GitHub's own 503 rendered as "GitHub
  // authentication check failed", blaming the user's credential and offering a
  // reconnect that risks replacing a token that was never broken.
  it("replaces every GitHub credential complaint with one neutral outage notice", async () => {
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall()),
      getAppUserAuthStatus: vi.fn(async () => makeAppAuth({ tokenStored: false })),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(
        <Harness
          {...baseProps({ githubStatus: makeOutageStatus({ serviceHealth: OUTAGE_HEALTH }) })}
        />,
      );
    });
    await act(async () => {});

    expect(screen.getByText("GitHub is down")).toBeTruthy();
    expect(screen.getByText(/GitHub reports problems with API Requests and Pull Requests/)).toBeTruthy();
    expect(screen.getByText(/isn't your setup/)).toBeTruthy();

    // The accusations, and the App-not-authorized sibling, are all gone.
    expect(screen.queryByText(/authentication check failed/i)).toBeNull();
    expect(screen.queryByText("GitHub CLI or token not connected")).toBeNull();
    expect(screen.queryByText("GitHub App not authorized")).toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(1);

    // No CTA that would push the user to replace a working credential. Scoped
    // to buttons: the body copy legitimately says ADE will "reconnect on its
    // own", which is the opposite of asking them to act.
    const labels = [...document.querySelectorAll("button")].map((node) => node.textContent ?? "");
    expect(labels.some((label) => /reconnect|connect github|fix github|set up/i.test(label))).toBe(false);
  });

  it("lets an unreadable credential store pierce the outage suppression", async () => {
    // The unreadable store is a local, repairable fact that outlives any GitHub
    // incident, and this banner is the discovery surface for the Repair path —
    // an outage must not hide the one thing the user can actually fix.
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall()),
      getAppUserAuthStatus: vi.fn(async () => makeAppAuth({ tokenStored: false })),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(
        <Harness
          {...baseProps({
            githubStatus: makeOutageStatus({
              serviceHealth: OUTAGE_HEALTH,
              credentialStoreUnreadable: true,
            }),
          })}
        />,
      );
    });
    await act(async () => {});

    // Both facts are on screen: the incident notice AND the repairable one.
    expect(screen.getByText("GitHub is down")).toBeTruthy();
    expect(screen.getByText(/can't read your saved sign-in/i)).toBeTruthy();
  });

  it("sends the outage action to the live incident, not ADE settings", async () => {
    const openExternal = vi.fn(async () => {});
    Object.defineProperty(window, "ade", {
      configurable: true,
      value: {
        github: { onStatusChanged: vi.fn(() => () => {}) },
        prs: { onEvent: vi.fn(() => () => {}) },
        app: { openExternal },
      },
    });
    const navigate = vi.fn();

    await act(async () => {
      render(
        <Harness
          {...baseProps({
            githubStatus: makeOutageStatus({ serviceHealth: OUTAGE_HEALTH }),
            navigate: navigate as unknown as IntegrationBannersProps["navigate"],
          })}
        />,
      );
    });
    await act(async () => {
      screen.getByRole("button", { name: /github status/i }).click();
    });

    expect(openExternal).toHaveBeenCalledWith("https://stspg.io/live");
    expect(navigate).not.toHaveBeenCalled();
  });

  // The notice is `info`, which severity-sorts LAST. With enough competing
  // banners the two-slot cap would push it into overflow while it is still
  // suppressing the GitHub banners — the complaints would vanish with their
  // explanation hidden behind a toggle.
  it("keeps the outage notice visible when higher-severity banners compete", async () => {
    setAdeMock({
      getAppInstallationStatus: vi.fn(async () => makeInstall()),
      getAppUserAuthStatus: vi.fn(async () => makeAppAuth()),
      onStatusChanged: vi.fn(() => () => {}),
    });

    await act(async () => {
      render(
        <Harness
          {...baseProps({
            githubStatus: makeOutageStatus({ serviceHealth: OUTAGE_HEALTH }),
            hasAnyAiProvider: false,
            relayHealth: makeRelayHealth({ relayControlSuppressed: true }),
          })}
        />,
      );
    });
    await act(async () => {});

    // Something must overflow — but not this.
    expect(screen.getByText(/more notice/)).toBeTruthy();
    expect(screen.getAllByRole("status")[0]?.textContent).toContain("GitHub is down");
    // Unrelated banners are NOT suppressed by a GitHub outage.
    expect(screen.getByText("No AI provider configured")).toBeTruthy();
  });

  // Without corroboration ADE keeps its existing copy: the status page lags
  // real incidents, so silence is not evidence the user is at fault.
  it("falls back to the credential banner when no outage is corroborated", async () => {
    setAdeMock({ onStatusChanged: vi.fn(() => () => {}) });

    await act(async () => {
      render(<Harness {...baseProps({ githubStatus: makeOutageStatus() })} />);
    });
    await act(async () => {});

    expect(screen.getByText("GitHub isn't responding")).toBeTruthy();
    expect(screen.queryByText("GitHub is down")).toBeNull();
  });

  // Fingerprint carries incident identity, so a NEW incident on the same
  // surfaces is not inheriting the previous incident's dismissal.
  it("resurfaces a dismissed outage when GitHub changes the incident for the same surfaces", async () => {
    setAdeMock({ onStatusChanged: vi.fn(() => () => {}) });
    const secondIncident = deriveGitHubServiceHealth({
      status: { indicator: "major", description: "Partial System Outage" },
      components: [
        { id: "brv1bkgrwx7q", name: "API Requests", status: "major_outage" },
        { id: "hhtssxt0f5v2", name: "Pull Requests", status: "major_outage" },
      ],
      incidents: [{ name: "A different incident", shortlink: "https://stspg.io/second", resolved_at: null }],
    })!;

    const { rerender } = render(
      <Harness
        {...baseProps({ githubStatus: makeOutageStatus({ serviceHealth: OUTAGE_HEALTH }) })}
      />,
    );
    await act(async () => {});
    await act(async () => {
      screen.getByRole("button", { name: /^Dismiss/ }).click();
    });
    expect(screen.queryByText("GitHub is down")).toBeNull();

    await act(async () => {
      rerender(
        <Harness
          {...baseProps({ githubStatus: makeOutageStatus({ serviceHealth: secondIncident }) })}
        />,
      );
    });
    expect(screen.getByText("GitHub is down")).toBeTruthy();
  });
});
