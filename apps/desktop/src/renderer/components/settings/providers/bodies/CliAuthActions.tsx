/**
 * Auth for the CLI providers ADE only observes: Claude, Codex, Droid, Copilot.
 *
 * Claude and Codex sign in through the same guided sheet the Accounts panel
 * uses, run on the Settings page's own machine: the provider's login command
 * for the default account, with its link and code shown in the sheet. Droid
 * and Copilot sign in through the agent CLI sheet (`ProviderSignInSheet`),
 * the same flow without accounts; an older host shows the command to run.
 *
 * None of these offers an install: ADE runs its own pinned copy, and the
 * page's pinned-tool row downloads it. A login run before that download lands
 * waits for it on that machine.
 */
import React from "react";
import { ArrowSquareOut, SignIn } from "@phosphor-icons/react";
import { openExternalUrl } from "../../../../lib/openExternal";
import { COLORS, SANS_FONT, outlineButton } from "../../../lanes/laneDesignTokens";
import { CopyableCommand } from "../providerUi";
import { useAccountSignInSheet } from "../AccountSignInSheet";
import { SettingsAgentCliSignIn } from "../CliSignInSheet";
import { useDefaultProviderInstance } from "../accounts/useProviderInstances";
import type { ProviderInstanceProvider } from "../../../../../shared/types/providerInstances";
import { cliTool } from "../cliTools";
import type { ProvidersViewContext } from "../types";

/** The login command for a host with no account bridge. */
const FALLBACK_LOGIN_COMMAND: Record<ProviderInstanceProvider, string> = {
  claude: "claude auth login",
  codex: "codex login",
};

/** Signs the provider's default account in through the guided sheet. */
function DefaultAccountSignIn({
  ctx,
  provider,
  providerLabel,
}: {
  ctx: ProvidersViewContext;
  provider: ProviderInstanceProvider;
  providerLabel: string;
}) {
  const { instance, bridgeMissing, reload } = useDefaultProviderInstance(provider);
  const sheet = useAccountSignInSheet({
    provider,
    providerLabel,
    // The card's own "Sign in" state comes from the AI status, not the
    // account list, so both are read again.
    onChanged: (signedIn) => {
      void reload();
      // A sign-in that worked gets the CLI's own check, which reads the
      // status again after it.
      void (signedIn ? ctx.actions.verifySignIn(provider) : ctx.actions.refreshStatus({ force: true, silent: true }));
    },
  });
  // An older host has no account bridge; the command still works there.
  if (bridgeMissing || !instance) return <CopyableCommand command={FALLBACK_LOGIN_COMMAND[provider]} />;
  return (
    <>
      <button
        type="button"
        onClick={() => sheet.open({ existing: instance })}
        style={outlineButton({ height: 28, padding: "0 12px", fontSize: 12 })}
      >
        <SignIn size={13} /> Sign in to {providerLabel}
      </button>
      {sheet.element}
    </>
  );
}

export function ClaudeAuthActions({ ctx }: { ctx: ProvidersViewContext }) {
  const availability = ctx.status?.availableProviders?.claude ?? null;
  if (ctx.isInitialCheckInFlight) return null;
  if (!availability?.auth.ready) {
    return <DefaultAccountSignIn ctx={ctx} provider="claude" providerLabel="Claude Code" />;
  }
  return null;
}

function CliAuthActions({ ctx, cli }: { ctx: ProvidersViewContext; cli: "codex" | "droid" | "copilot" }) {
  const tool = cliTool(cli);
  const connection = ctx.status?.providerConnections?.[cli] ?? null;
  if (ctx.isInitialCheckInFlight) return null;
  // Signed in only when the host says so (`signInState`). A runtime on the
  // machine is no sign-in: a signed-out Droid's binary is there too. A host
  // from before that field: a usable runtime or a saved login, as before.
  const signInState = connection?.signInState ?? null;
  const signedIn = signInState
    ? signInState === "signed-in"
    : Boolean(connection?.runtimeAvailable || connection?.authAvailable);
  // Signed in already: what is left is the download, which the pinned-tool
  // row above shows.
  if (signedIn) {
    // Copilot can sign in again (switch accounts, renew). Droid cannot: signed
    // in, its CLI opens a normal session instead of a login, so only the host
    // of a sheet still showing its result stays. Codex has accounts.
    if (cli === "copilot") return <SettingsAgentCliSignIn ctx={ctx} provider="copilot" providerLabel={tool.label} fallback={null} again />;
    // A Re-check that found the saved login dead offers it again: the sign-in
    // then moves that login aside instead of calling it signed in.
    if (cli === "droid") {
      const refused = ctx.signInChecks.droid?.state === "signed-out";
      return <SettingsAgentCliSignIn ctx={ctx} provider="droid" providerLabel={tool.label} fallback={null} offered={refused} again={refused} />;
    }
    return null;
  }
  if (cli === "codex") return <DefaultAccountSignIn ctx={ctx} provider="codex" providerLabel="Codex" />;
  const commandToRun = (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
        Sign in from a terminal, then refresh:
      </div>
      <CopyableCommand command={tool.loginCmd} />
    </div>
  );
  return (
    <SettingsAgentCliSignIn
      ctx={ctx}
      provider={cli}
      providerLabel={tool.label}
      fallback={commandToRun}
      // Not known either way: the sign-in finds a working login and stops,
      // so the button says both.
      uncertain={signInState === "unknown"}
    />
  );
}

export function CodexAuthActions({ ctx }: { ctx: ProvidersViewContext }) {
  return <CliAuthActions ctx={ctx} cli="codex" />;
}

/**
 * Factory's own settings page (what `droid`'s `/account` opens). Droid 1.23.0
 * sends a person there to connect a plan: "Connect {{provider}} in the
 * Factory app under Settings → General". Factory keeps the connection with
 * the Factory account, so it holds on every machine signed in to it; there is
 * no SDK or CLI call that connects one.
 */
const FACTORY_SETTINGS_URL = "https://app.factory.ai/settings";

/** Signed in to Factory: where a free account links the plan its models run on, and a Re-check after. */
function DroidModelPlan({ ctx }: { ctx: ProvidersViewContext }) {
  const connection = ctx.status?.providerConnections?.droid ?? null;
  // Only once Factory's sign-in is known: a plan connects to a signed-in account.
  const signedIn = connection?.signInState
    ? connection.signInState === "signed-in"
    : connection?.authAvailable === true;
  if (ctx.isInitialCheckInFlight || !signedIn) return null;
  const checking = ctx.signInCheckBusy === "droid";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
        Factory's free plan uses a ChatGPT or Copilot plan you connect on Factory's site.
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          onClick={() => openExternalUrl(FACTORY_SETTINGS_URL)}
          style={outlineButton({ height: 28, padding: "0 12px", fontSize: 12 })}
        >
          <ArrowSquareOut size={13} /> Connect a model plan
        </button>
        <button
          type="button"
          disabled={checking}
          onClick={() => void ctx.actions.verifySignIn("droid")}
          style={outlineButton({ height: 28, padding: "0 12px", fontSize: 12 })}
        >
          {checking ? "Checking…" : "Re-check"}
        </button>
      </div>
    </div>
  );
}

export function DroidAuthActions({ ctx }: { ctx: ProvidersViewContext }) {
  return (
    <>
      <CliAuthActions ctx={ctx} cli="droid" />
      <DroidModelPlan ctx={ctx} />
    </>
  );
}

export function CopilotAuthActions({ ctx }: { ctx: ProvidersViewContext }) {
  return <CliAuthActions ctx={ctx} cli="copilot" />;
}
