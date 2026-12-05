import React, { useEffect, useState } from "react";
import type { DeeplinkTarget } from "../../../shared/deeplinks";
import { BRAND } from "../../../shared/brand";
import { WEB_CLIENT_SIGN_IN_PATH, WEB_CLIENT_SIGN_IN_RETURN_PATH } from "../../../shared/webClientPaths";
import { WebClientEnvStore } from "../sync/envStore";
import {
  BrowserAccountClient,
  browserAccountIsSignedIn,
  type BrowserAccountSnapshot,
} from "../account/client";
import type { ClerkSignInSetup } from "../account/useClerkSignIn";
import { createAccountNamespace } from "../adapter/account";
import { captureWebClientOpened, captureWebPreConnectStep, webSignupEntry, webSignupSource } from "../preConnectAnalytics";
import { cloudLinkFromSearch, peekCloudLink, stashCloudLink, stripCloudLinkParams } from "./cloudPlanLink";
import { readPendingTarget, stashPendingTarget } from "./pendingTarget";
import { ProgressScreen, ScreenShell } from "./ScreenShell";
import { primaryButton } from "./shellTokens";

const WELCOME_PATH = "/work";
const LEGACY_PATHS = new Set(["/pair", "/hub"]);
const APP_ROUTE_ROOTS = [
  "/work",
  "/activity",
  "/attention",
  "/lanes",
  "/files",
  "/prs",
  "/history",
  "/automations",
  "/cto",
  "/settings",
  "/chats",
  "/shared",
  "/bots",
];

function isAppRoute(pathname: string): boolean {
  return APP_ROUTE_ROOTS.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}

function handoffSignupSurface(search: string): "desktop" | "cli" | null {
  const surface = new URLSearchParams(search).get("surface");
  return surface === "desktop" || surface === "cli" ? surface : null;
}

function webClerkSignInSetup(accountClient: BrowserAccountClient, resumeOAuth: boolean, landingUrl: string): ClerkSignInSetup | undefined {
  const fapiBase = accountClient.clerkFrontendApiBase();
  if (!fapiBase) return undefined;
  return {
    fapiBase,
    fresh: accountClient.signedOutByUser(),
    oauthReturnUrl: `${window.location.origin}${WEB_CLIENT_SIGN_IN_RETURN_PATH}`,
    resumeOAuth,
    landingUrl,
    signupOrigin: { surface: "web_client", source: webSignupSource(), entry: webSignupEntry() },
    finish: async (decorate) => {
      await accountClient.startSignIn({ clerkSessionReady: true, decorateAuthorizeUrl: decorate });
    },
  };
}

/**
 * Starts downloading the signed-in shell and workspace in parallel with
 * `accountClient.bootstrap()` whenever IndexedDB already holds a session.
 * A signed-out visitor never triggers this and skips downloading the sync
 * client, machine session manager, deeplink parser, and workspace bundle.
 */
function preloadSignedInWorkspace(): void {
  void Promise.all([
    import("./WebClientRoot"),
    import("../sync"),
    import("../../index.css"),
    import("./webTargetPaths"),
    import("../adapter/federated"),
    import("../../components/app/App"),
    import("../../components/app/RendererErrorBoundary"),
    import("../../state/appStore"),
  ]).catch(() => undefined);
}

type BootPhase =
  | { kind: "signing-in" }
  | { kind: "booting"; message: string }
  | { kind: "signed-out"; SignIn: React.ComponentType }
  | { kind: "signed-in"; SignedIn: React.ComponentType }
  | { kind: "error"; message: string };

/**
 * Lightweight entry router for DAEX Web.
 *
 * Keeps the signed-out startup bundle minimal: only account bootstrap, the
 * IndexedDB privacy prune, and the lazy sign-in card download until a session
 * exists. Returning signed-in visitors preload the full `WebClientRoot`, sync
 * client, and workspace in parallel with session restore.
 */
export function WebClientBoot() {
  const [accountClient] = useState(() => new BrowserAccountClient());
  const [phase, setPhase] = useState<BootPhase>(() => (
    window.location.pathname === "/account/callback"
      ? { kind: "signing-in" }
      : { kind: "booting", message: "Restoring your workspace…" }
  ));

  useEffect(() => {
    let disposed = false;

    void (async () => {
      const cloudLinkInUrl = cloudLinkFromSearch(window.location.search);
      if (cloudLinkInUrl) stashCloudLink(cloudLinkInUrl);
      stripCloudLinkParams();
      if (LEGACY_PATHS.has(window.location.pathname)) {
        window.history.replaceState(null, "", "/");
      }
      const path = window.location.pathname;
      const landingUrl = window.location.href;
      const signInRoute = path === WEB_CLIENT_SIGN_IN_PATH || path === WEB_CLIENT_SIGN_IN_RETURN_PATH;
      const handoff = signInRoute ? accountClient.signInHandoff(window.location.search) : null;
      const handoffFapiBase = handoff ? accountClient.clerkFrontendApiBase() : null;
      if (handoff && handoffFapiBase) {
        const { WebSignInScreen } = await import("../../components/onboarding/WebSignInGate");
        if (disposed) return;
        const account = createAccountNamespace(accountClient);
        Object.assign(window.ade, {
          account: {
            ...account,
            startLogin: async () => {
              window.location.assign(handoff.hostedUrl);
              return {
                sessionId: "browser-redirect",
                authorizeUrl: handoff.hostedUrl,
                expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
              };
            },
          },
        });
        const handoffSurface = handoffSignupSurface(window.location.search);
        const setup: ClerkSignInSetup = {
          fapiBase: handoffFapiBase,
          fresh: handoff.fresh,
          oauthReturnUrl: `${window.location.origin}${WEB_CLIENT_SIGN_IN_RETURN_PATH}?continue=${encodeURIComponent(handoff.continueUrl)}${handoffSurface ? `&surface=${handoffSurface}` : ""}`,
          resumeOAuth: path === WEB_CLIENT_SIGN_IN_RETURN_PATH,
          ...(handoffSurface ? { signupOrigin: { surface: handoffSurface, source: webSignupSource(), entry: webSignupEntry() } } : {}),
          finish: (decorate) => {
            window.location.assign(decorate(handoff.continueUrl));
          },
        };
        setPhase({
          kind: "signed-out",
          SignIn: function ComputerSignIn() {
            return <WebSignInScreen clerk={setup} subtitle={`Sign in to finish setting up ${BRAND.NAME} on your computer.`} />;
          },
        });
        return;
      }

      const resumeOAuth = path === WEB_CLIENT_SIGN_IN_RETURN_PATH;
      if (signInRoute) window.history.replaceState(null, "", WELCOME_PATH);
      const linkInUrl = path === "/open" || isAppRoute(path);
      let pendingTarget: DeeplinkTarget | null = null;
      if (linkInUrl) {
        const { parseOpenTarget, parseWebPath } = await import("./webRoutes");
        if (disposed) return;
        pendingTarget = path === "/open"
          ? parseOpenTarget(window.location.search)
          : parseWebPath(`${path}${window.location.search}`);
        stashPendingTarget(pendingTarget);
      } else {
        pendingTarget = readPendingTarget();
      }

      const wasCallback = path === "/account/callback";
      let signInGatePreload: Promise<typeof import("../../components/onboarding/WebSignInGate")> | null = null;
      if (!wasCallback) {
        void accountClient.hasPersistedSession().then((restorable) => {
          if (disposed) return;
          if (restorable) {
            preloadSignedInWorkspace();
          } else {
            // Start fetching the lightweight sign-in card chunk immediately so it
            // overlaps with bootstrap completion and the privacy prune.
            signInGatePreload ??= import("../../components/onboarding/WebSignInGate");
            void signInGatePreload.catch(() => undefined);
          }
        });
      }

      const snapshot: BrowserAccountSnapshot = await accountClient.bootstrap();
      if (disposed) return;

      if (!browserAccountIsSignedIn(snapshot.state)) {
        captureWebClientOpened(null);
        // Prune any previous account's cached catalogs and account-owned
        // environments in parallel with loading the sign-in screen, without
        // loading the full sync client.
        const envStore = new WebClientEnvStore();
        const [{ WebSignInScreen }] = await Promise.all([
          signInGatePreload ?? import("../../components/onboarding/WebSignInGate"),
          envStore.pruneMachineCatalogs(null).catch(() => undefined),
          envStore.pruneAccountOwnedEnvironments(null).catch(() => undefined),
        ]);
        if (disposed) return;
        Object.assign(window.ade, { account: createAccountNamespace(accountClient) });
        window.history.replaceState(null, "", WELCOME_PATH);
        const linkWaiting = (pendingTarget ?? readPendingTarget()) != null || peekCloudLink() != null;
        const clerk = webClerkSignInSetup(accountClient, resumeOAuth, landingUrl);
        captureWebPreConnectStep("gate_viewed", null);
        setPhase({
          kind: "signed-out",
          SignIn: function SignIn() {
            return <WebSignInScreen linkWaiting={linkWaiting} clerk={clerk} />;
          },
        });
        return;
      }

      setPhase({ kind: "booting", message: "Opening your projects…" });
      const [{ WebClientRoot }, { AdeSyncClient, bindProjectHostRecoveryClient }] = await Promise.all([
        import("./WebClientRoot"),
        import("../sync"),
      ]);
      if (disposed) return;
      const client = new AdeSyncClient();
      bindProjectHostRecoveryClient(client);
      setPhase({
        kind: "signed-in",
        SignedIn: function SignedInShell() {
          return (
            <WebClientRoot
              client={client}
              accountClient={accountClient}
              initialAccount={snapshot}
              initialWasCallback={wasCallback}
              initialPendingTarget={pendingTarget}
            />
          );
        },
      });
    })().catch((error) => {
      if (disposed) return;
      setPhase({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    });

    return () => {
      disposed = true;
    };
  }, [accountClient]);

  switch (phase.kind) {
    case "signing-in":
      return <ProgressScreen title="Signing in…" message="Completing secure sign-in…" />;
    case "booting":
      return <ProgressScreen title={`Starting ${BRAND.NAME}`} message={phase.message} />;
    case "error":
      return (
        <ScreenShell title={`${BRAND.NAME} Web couldn't start`} subtitle={phase.message}>
          <button
            type="button"
            style={primaryButton({ height: 36 })}
            onClick={() => window.location.reload()}
          >
            Retry
          </button>
        </ScreenShell>
      );
    case "signed-out": {
      const SignIn = phase.SignIn;
      return <SignIn />;
    }
    case "signed-in": {
      const SignedIn = phase.SignedIn;
      return <SignedIn />;
    }
  }
}
