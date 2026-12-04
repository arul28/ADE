/**
 * The six providers ADE ships today, as descriptors.
 *
 * Everything provider-specific lives here or in `bodies/`. The grid, the tile,
 * and the detail page below read nothing but this table, which is what lets a
 * seventh provider be an entry rather than another four hundred lines of JSX.
 */
import React from "react";
import { ClaudeLogo, CodexLogo, CursorAgentLogo, OpenCodeLogo } from "../../terminals/ToolLogos";
import { MuseLogo, PiLogo, ProviderLogo } from "../../shared/ProviderLogos";
import { cursorProviderAvailable } from "../../../lib/platform";
import { buildPiMessage } from "../PiProvidersPanel";
import {
  buildClaudeAvailabilityMessage,
  buildCliMessage,
  cliTool,
  describeProviderCredentialLine,
  shortCredentialSource,
} from "./cliTools";
import { ClaudeAuthActions, CodexAuthActions, DroidAuthActions, CopilotAuthActions } from "./bodies/CliAuthActions";
import { CodexBody } from "./bodies/CodexBody";
import { CursorAuthActions, cursorOauthSignedIn } from "./bodies/CursorBody";
import { PiBody, PiSignIn } from "./bodies/PiBody";
import { MuseAuthActions } from "./bodies/MuseAuthActions";
import { MuseBody } from "./bodies/MuseBody";
import { MUSE_DEFAULT_MODEL_ID, listCuratedModelDescriptors } from "../../../../shared/modelRegistry";
import { PROVIDER_DISPLAY_NAME } from "../../../../shared/providers";
import { isProviderLoginProvider, type ProviderLoginProvider } from "../../../../shared/types/providerLogins";
import { OpenCodeBody, OpenCodeSignIn } from "./bodies/OpenCodeBody";
import { ACP_PROVIDER_DESCRIPTORS } from "./acpProviders";
import type {
  ProviderDescriptor,
  ProviderFact,
  ProviderModelRow,
  ProviderStatusView,
  ProvidersViewContext,
  SettingsProviderId,
} from "./types";
import { statusProbeFailed } from "./types";
import { providerSignedIn, providerStatusConnected } from "./providerConnected";
import { SIGNED_IN_LABEL, signInStatusView } from "./providerSignInView";
import { BRAND } from "../../../../shared/brand";
import { THIS_MACHINE_NAME } from "../../../../shared/machineIdentity";

// The words a tile is allowed to say — sentence case. The sign-in ones come
// from `signInStatusView`; the rest are "Checking…", "Needs attention", "Not
// downloaded" and "Disabled".
const CHECKING: ProviderStatusView = {
  state: "checking",
  label: "Checking…",
  message: "Checking availability and login status.",
};

function pathFacts(path: string | null | undefined, label = "Path"): ProviderFact[] {
  return path ? [{ label, value: path, mono: true }] : [];
}

function credentialFacts(ctx: ProvidersViewContext, cli: "claude" | "codex" | "cursor" | "droid"): ProviderFact[] {
  const connection = ctx.status?.providerConnections?.[cli] ?? null;
  const description = describeProviderCredentialLine(connection);
  if (!description || connection?.runtimeAvailable || ctx.isInitialCheckInFlight) return [];
  return [{ label: "Credentials", value: description }];
}

/** The tile's one-line credential, read from the same source as the fact row. */
function credentialLine(ctx: ProvidersViewContext, cli: "claude" | "codex" | "cursor" | "droid" | "pi" | "muse"): string | null {
  if (ctx.isInitialCheckInFlight) return null;
  return shortCredentialSource(ctx.status?.providerConnections?.[cli] ?? null);
}

function descriptorModels(rows: Array<{ id: string; label: string; description?: string; default?: boolean }>): ProviderModelRow[] {
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    description: row.description,
    isDefault: row.default === true,
  }));
}

/** Muse's curated models from the registry, shown while none are usable yet. */
function museCuratedModels(): ProviderModelRow[] {
  return listCuratedModelDescriptors("muse")
    .map((model) => ({ id: model.id, label: model.displayName, isDefault: model.id === MUSE_DEFAULT_MODEL_ID }));
}

/** The status read failed: the sign-in is not known, not missing. */
function probeFailedView(ctx: ProvidersViewContext, who: string): ProviderStatusView {
  return {
    state: "unknown",
    label: "Unknown",
    message: `Could not load ${who} status.`,
    errorLine: ctx.statusLoadError,
  };
}

/** Status for the CLI-backed providers ADE runs from its own pinned copy. */
function cliStatus(ctx: ProvidersViewContext, cli: "codex" | "droid" | "cursor" | "copilot"): ProviderStatusView {
  if (statusProbeFailed(ctx)) return probeFailedView(ctx, cliTool(cli).label);
  if (ctx.isInitialCheckInFlight) return CHECKING;
  const tool = cliTool(cli);
  const connection = ctx.status?.providerConnections?.[cli] ?? null;
  const message = buildCliMessage(tool, connection);
  return signInStatusView({
    connected: providerStatusConnected(cli, ctx.status),
    connection,
    runtimeDetected: connection?.runtimeDetected === true,
    message,
  });
}

/** Where ADE's OpenCode binary came from, in words (the host reports a token). */
const OPENCODE_BINARY_SOURCE_LABELS: Record<string, string> = {
  "tools-cache": `${BRAND.NAME}'s pinned copy`,
  bundled: `Bundled with ${BRAND.NAME}`,
  missing: "Not downloaded",
};

export const PROVIDER_DESCRIPTORS: ProviderDescriptor[] = [
  {
    id: "claude",
    label: "Claude Code",
    tagline: cliTool("claude").authStory,
    logo: (size) => <ClaudeLogo size={size} />,
    permissions: { family: "anthropic", isCliWrapped: true, key: "claude" },
    status: (ctx) => {
      if (statusProbeFailed(ctx)) return probeFailedView(ctx, "Claude Code");
      if (ctx.isInitialCheckInFlight) {
        return { ...CHECKING, message: "Checking Claude SDK binary and login status." };
      }
      const availability = ctx.status?.availableProviders?.claude ?? null;
      const connection = ctx.status?.providerConnections?.claude ?? null;
      const present = availability?.binary.present === true;
      // Not on this machine yet: the status payload says why (downloading,
      // failed, not available here) in the pinned tool's own words.
      const blocker = connection?.blocker ?? buildClaudeAvailabilityMessage(availability);
      return signInStatusView({
        connected: providerStatusConnected("claude", ctx.status),
        connection,
        runtimeDetected: present,
        message: present ? buildClaudeAvailabilityMessage(availability) : blocker,
        ...(present ? {} : { errorLine: blocker }),
      });
    },
    models: (ctx) => descriptorModels(ctx.status?.models?.claude ?? []),
    // What the runtime reported at its last start, so it fills in after the
    // first chat or settings check on this machine.
    version: (ctx) => ctx.status?.availableProviders?.claude?.binary.version ?? null,
    facts: (ctx) => [
      ...pathFacts(ctx.status?.availableProviders?.claude?.binary.path ?? ctx.status?.providerConnections?.claude?.path, "Binary"),
      ...credentialFacts(ctx, "claude"),
    ],
    credentialLine: (ctx) => credentialLine(ctx, "claude"),
    AuthActions: ClaudeAuthActions,
  },
  {
    id: "codex",
    label: "Codex CLI",
    tagline: cliTool("codex").authStory,
    logo: (size) => <CodexLogo size={size} className="text-zinc-100" />,
    permissions: { family: "openai", isCliWrapped: true, key: "codex" },
    status: (ctx) => cliStatus(ctx, "codex"),
    models: (ctx) => descriptorModels(ctx.status?.models?.codex ?? []),
    facts: (ctx) => [
      ...pathFacts(ctx.status?.providerConnections?.codex?.path, "Binary"),
      ...credentialFacts(ctx, "codex"),
    ],
    credentialLine: (ctx) => credentialLine(ctx, "codex"),
    AuthActions: CodexAuthActions,
    Body: CodexBody,
  },
  {
    id: "cursor",
    label: "Cursor",
    tagline: cliTool("cursor").authStory,
    logo: (size) => <CursorAgentLogo size={size} />,
    // Hidden entirely on Windows on ARM: @cursor/sdk has no win32-arm64 build,
    // so the card could only ever offer a provider that cannot start.
    // See shared/providerPlatformSupport.ts.
    isAvailable: () => cursorProviderAvailable(),
    permissions: { family: "cursor", isCliWrapped: true, key: "cursor" },
    status: (ctx) => {
      if (statusProbeFailed(ctx)) return probeFailedView(ctx, "Cursor");
      const verification = ctx.verificationByProvider.cursor;
      if (ctx.verifyingProvider === "cursor") {
        return { state: "checking", label: "Checking…", message: "Verifying Cursor API key with the Cursor SDK." };
      }
      if (verification?.ok) {
        return {
          state: "connected",
          label: SIGNED_IN_LABEL,
          message: `Signed in. ${BRAND.NAME} uses this key for Cursor chat and Cursor Cloud agents.`,
          account: (ctx.cursorAuth?.email ?? ctx.status?.providerConnections?.cursor?.accountEmail)?.trim() || null,
        };
      }
      if (verification && !verification.ok) {
        return {
          state: "attention",
          label: "Needs attention",
          message: verification.message,
          errorLine: verification.message,
        };
      }
      if (ctx.isInitialCheckInFlight) {
        return { ...CHECKING, message: "Checking Cursor SDK API key." };
      }
      const base = cliStatus(ctx, "cursor");
      const message = ctx.status?.providerConnections?.cursor?.blocker
        ?? (base.state === "connected" ? base.message : "Sign in with Cursor or enter a Cursor API key.");
      // OAuth can show an email on the detail page while ADE still needs a
      // verified Cursor API key for chat. Do not label that "Not signed in".
      if (base.state === "sign-in" && cursorOauthSignedIn(ctx)) {
        return { state: "attention", label: "Needs attention", message };
      }
      return { ...base, message };
    },
    models: (ctx) => descriptorModels(ctx.status?.models?.cursor ?? []),
    facts: (ctx) => [
      ...pathFacts(ctx.status?.providerConnections?.cursor?.path, "SDK"),
      ...credentialFacts(ctx, "cursor"),
    ],
    credentialLine: (ctx) => credentialLine(ctx, "cursor"),
    AuthActions: CursorAuthActions,
  },
  {
    id: "droid",
    label: "Droid",
    tagline: cliTool("droid").authStory,
    logo: (size) => <ProviderLogo family="factory" size={size} />,
    permissions: { family: "factory", isCliWrapped: true, key: "droid" },
    status: (ctx) => cliStatus(ctx, "droid"),
    models: (ctx) => descriptorModels(ctx.status?.models?.droid ?? []),
    facts: (ctx) => [
      ...pathFacts(ctx.status?.providerConnections?.droid?.path, "Binary"),
      ...credentialFacts(ctx, "droid"),
    ],
    credentialLine: (ctx) => credentialLine(ctx, "droid"),
    AuthActions: DroidAuthActions,
  },
  {
    id: "copilot",
    label: "GitHub Copilot",
    tagline: "Uses your GitHub Copilot sign-in through the Copilot SDK.",
    logo: (size) => <ProviderLogo family="github-copilot" size={size} />,
    permissions: { family: "github-copilot", isCliWrapped: true, key: "copilot" },
    status: (ctx) => cliStatus(ctx, "copilot"),
    models: (ctx) => descriptorModels(ctx.status?.models?.copilot ?? []),
    facts: (ctx) => {
      const login = ctx.status?.detectedAuth?.find((entry) => entry.cli === "copilot")?.login;
      return [
        ...pathFacts(ctx.status?.providerConnections?.copilot?.path, "Binary"),
        ...(login ? [{ label: "Signed in", value: login }] : []),
      ];
    },
    credentialLine: (ctx) => shortCredentialSource(ctx.status?.providerConnections?.copilot ?? null),
    AuthActions: CopilotAuthActions,
  },
  {
    id: "muse",
    label: PROVIDER_DISPLAY_NAME.muse,
    tagline: `Meta's coding agent. ${BRAND.NAME} runs its own pinned build with your Meta sign-in or a Meta API key.`,
    logo: (size) => <MuseLogo size={size} />,
    permissions: { family: "muse", isCliWrapped: true, key: "muse" },
    status: (ctx) => {
      if (statusProbeFailed(ctx)) return probeFailedView(ctx, PROVIDER_DISPLAY_NAME.muse);
      if (ctx.isInitialCheckInFlight) {
        return { ...CHECKING, message: `Checking ${BRAND.NAME}'s Muse build and sign-in.` };
      }
      const connection = ctx.status?.providerConnections?.muse ?? null;
      const message = connection?.blocker ?? "Ready.";
      // Detected but no sign-in on disk: on macOS the login may be in the
      // Keychain, which the host reports as "unknown", not "not signed in".
      const view = signInStatusView({
        connected: providerStatusConnected("muse", ctx.status),
        connection,
        runtimeDetected: connection?.runtimeDetected === true,
        message,
      });
      return view.state === "unknown" ? { ...view, label: "No sign-in found" } : view;
    },
    models: (ctx) => {
      const live = descriptorModels(ctx.status?.models?.muse ?? []);
      return live.length ? live : museCuratedModels();
    },
    // The curated list stands in while nothing is signed in, so the page says
    // which models Muse offers instead of "0 models"; this line says why they
    // cannot be picked yet.
    modelsNote: (ctx) => {
      if (ctx.isInitialCheckInFlight || (ctx.status?.models?.muse ?? []).length) return null;
      const connection = ctx.status?.providerConnections?.muse ?? null;
      if (!connection?.runtimeDetected) return "Muse's models. Download Muse and sign in to use them.";
      return "Muse's models. Sign in to use them.";
    },
    facts: (ctx) => {
      const connection = ctx.status?.providerConnections?.muse ?? null;
      const description = describeProviderCredentialLine(connection);
      return [
        ...pathFacts(connection?.path, "Binary"),
        ...(description && !ctx.isInitialCheckInFlight ? [{ label: "Credentials", value: description }] : []),
      ];
    },
    credentialLine: (ctx) => credentialLine(ctx, "muse"),
    AuthActions: MuseAuthActions,
    Body: MuseBody,
  },
  {
    id: "pi",
    label: "Pi",
    tagline: `Runs ${BRAND.NAME}’s pinned Pi SDK with your Pi profile’s sign-in (shown redacted).`,
    logo: (size) => <PiLogo size={size} />,
    permissions: { family: "pi", isCliWrapped: false, key: "pi" },
    status: (ctx) => {
      const installation = ctx.status?.piInstallation ?? null;
      const connection = ctx.status?.providerConnections?.pi ?? null;
      const loadFailed = ctx.isInitialCheckInFlight && !ctx.loading && ctx.statusLoadError !== null;
      if (loadFailed) {
        return {
          state: "unknown",
          label: "Unknown",
          message: `Could not load Pi status: ${ctx.statusLoadError}`,
          errorLine: ctx.statusLoadError,
        };
      }
      if (ctx.isInitialCheckInFlight) {
        return { ...CHECKING, message: "Checking Pi installation and provider inventory." };
      }
      const message = buildPiMessage(connection, installation);
      const errorLine = installation?.error ? `Inventory fallback: ${installation.error}` : null;
      if (installation?.installed && !installation.sdkAvailable && !providerStatusConnected("pi", ctx.status)) {
        return { state: "attention", label: "Needs attention", message, errorLine: errorLine ?? message };
      }
      return signInStatusView({
        connected: providerStatusConnected("pi", ctx.status),
        connection,
        runtimeDetected: Boolean(installation?.installed || connection?.runtimeDetected),
        message,
        errorLine,
      });
    },
    models: (ctx) => (ctx.status?.piInstallation?.availableModelIds ?? []).map((id) => ({ id, label: id })),
    version: (ctx) => {
      const installation = ctx.status?.piInstallation ?? null;
      if (!installation?.version) return null;
      return installation.stale ? `${installation.version} · cached` : installation.version;
    },
    facts: (ctx) => pathFacts(ctx.status?.providerConnections?.pi?.path, "Path"),
    credentialLine: (ctx) => credentialLine(ctx, "pi"),
    SignIn: PiSignIn,
    signInTitle: "Sign in to a model provider",
    Body: PiBody,
  },
  {
    id: "opencode",
    label: "OpenCode",
    tagline: "SuperGrok OAuth, ChatGPT, Copilot, or API keys — the same providers OpenCode connects.",
    logo: (size) => <OpenCodeLogo size={size} />,
    permissions: { family: "opencode", isCliWrapped: true, key: "opencode" },
    status: (ctx) => {
      const known = ctx.status !== null;
      if (!known) {
        const loadFailed = !ctx.loading && ctx.statusLoadError !== null;
        if (loadFailed) {
          return {
            state: "unknown",
            label: "Unknown",
            message: "Could not load OpenCode status.",
            errorLine: ctx.statusLoadError,
          };
        }
        return { ...CHECKING, message: "Checking OpenCode and its provider catalog…" };
      }
      if (ctx.status?.opencodeBinaryInstalled === false) {
        return {
          state: "not-installed",
          label: "Not downloaded",
          message: `OpenCode powers every subscription, API key, and local model. ${BRAND.NAME} downloads it for this machine the first time it is used.`,
        };
      }
      if (ctx.status?.opencodeInventoryError) {
        return {
          state: "attention",
          label: "Needs attention",
          message: "OpenCode is ready, but its provider catalog could not be read.",
          errorLine: ctx.status.opencodeInventoryError,
        };
      }
      const connected = ctx.connectedOpenCodeProviders.length;
      // OpenCode holds no login of its own; it is signed in when one of its
      // providers is. With none, it still runs (free models), so "Ready".
      // The same rule as `daex providers status`: a login, or a key OpenCode
      // reads from its config or the environment.
      const signedIn = providerSignedIn("opencode", ctx.status)?.signedIn === true;
      return {
        state: "connected",
        label: signedIn ? SIGNED_IN_LABEL : "Ready",
        message: connected === 0
          ? "OpenCode is ready. No model providers are connected yet."
          : `OpenCode is ready with ${connected} connected provider${connected === 1 ? "" : "s"}.`,
      };
    },
    models: (ctx) => (ctx.status?.availableModelIds ?? []).map((id) => ({ id, label: String(id) })),
    facts: (ctx) => {
      const source = ctx.status?.opencodeBinarySource;
      return source ? [{ label: "Binary", value: OPENCODE_BINARY_SOURCE_LABELS[source] ?? source }] : [];
    },
    // OpenCode holds no credential of its own — every one belongs to a
    // sub-provider inside it, and naming one of forty on the tile would be
    // arbitrary. The count of connected providers is already in the message.
    credentialLine: () => null,
    SignIn: OpenCodeSignIn,
    signInTitle: "Sign in to a model provider",
    Body: OpenCodeBody,
  },
  // The four ACP providers. They are built from one shared table rather than
  // written out here, because everything that differs between them is data.
  ...ACP_PROVIDER_DESCRIPTORS,
];

const BY_ID = new Map(PROVIDER_DESCRIPTORS.map((descriptor) => [descriptor.id, descriptor] as const));

/**
 * The status a tile and a page should show.
 *
 * "Disabled" outranks everything a probe could say: whether the CLI is present
 * or signed in is not the question once the user has switched the provider off,
 * and reporting "Connected" for a provider that offers no models would be a
 * lie. Read through this rather than calling `descriptor.status` directly.
 */
export function providerStatusFor(
  descriptor: ProviderDescriptor,
  ctx: ProvidersViewContext,
): ProviderStatusView {
  if (ctx.disabledProviders.has(descriptor.id)) {
    return {
      state: "disabled",
      label: "Disabled",
      message: `${descriptor.label} is switched off on ${ctx.machineName === THIS_MACHINE_NAME ? "this computer" : ctx.machineName}. Its models don't show in any model list there.`,
    };
  }
  return descriptor.status(ctx);
}

/** The providers with sign-ins to show per computer, in the list's order: every one of them. */
export const SIGN_IN_PROVIDERS: ReadonlyArray<SettingsProviderId & ProviderLoginProvider> = PROVIDER_DESCRIPTORS
  .flatMap(({ id }) => (isProviderLoginProvider(id) ? [id] : []));

export function providerDescriptor(id: string): ProviderDescriptor | null {
  return BY_ID.get(id as SettingsProviderId) ?? null;
}

/** Descriptors this platform can actually run. */
export function availableProviderDescriptors(): ProviderDescriptor[] {
  return PROVIDER_DESCRIPTORS.filter((descriptor) => descriptor.isAvailable?.() !== false);
}
