import { useCallback, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CaretRight, GithubLogo, Key } from "@phosphor-icons/react";
import { isProviderLoginProvider, type ProviderLoginProvider } from "../../../../shared/types/providerLogins";
import { settingsRouteFor } from "../../../../shared/settingsManifest";
import { ipcErrorMessage } from "../../../lib/format";
import { useGithubAccountApp } from "../../../lib/useGithubAccountApp";
import { showToast } from "../../app/toast/toastStore";
import { Banner } from "../../ui/notice";
import { availableProviderDescriptors } from "../providers/descriptors";
import type { ProviderDescriptor } from "../providers/types";
import { providerListMark } from "../providers/ProviderTileView";
import { accountPassUse, accountUnreadable, adeCloudTile, cloudSignInsOn } from "../providers/cloud/adeCloudSignInModel";
import { useAdeCloudSignIns } from "../providers/cloud/useAdeCloudSignIns";
import { SettingsToggle } from "../primitives/SettingsControls";
import { adeCloudSettingsSearch } from "../SettingsMachineScope";
import { BRAND } from "../../../../shared/brand";

export type CloudGithubSignInSummary = {
  ready: boolean;
  tone: "ok" | "warn" | "neutral";
  detail: string;
  dotLabel: string;
};

/**
 * Plain-word summary of the GitHub sign-ins DAEX Cloud can use (the account's
 * DAEX for GitHub App, plus any account-backed `gh` CLI login or saved PAT).
 * GitHub is managed in Settings › Integrations › GitHub and is independent of
 * the AI-provider sharing switch.
 */
export function describeCloudGithubSignIn(args: {
  appLoaded: boolean;
  appConnected: boolean;
  appNeedsReauth: boolean;
  appLogin: string | null;
  /** True when the account server could not be read for GitHub App status. */
  appUnreadable?: boolean;
  vaultLoaded: boolean;
  /** False on surfaces with no vault read (standalone web / direct phone) or when the vault read failed. */
  vaultAvailable?: boolean;
  ghCli: boolean;
  pat: boolean;
}): CloudGithubSignInSummary {
  const extras: string[] = [];
  if (args.ghCli) extras.push("GitHub CLI");
  if (args.pat) extras.push("token");
  const extrasText = extras.join(" and ");

  if (args.appConnected) {
    const who = args.appLogin ? `@${args.appLogin}` : `${BRAND.NAME} for GitHub`;
    const via = extrasText ? `${who} and ${extrasText}` : who;
    return {
      ready: true,
      tone: "ok",
      detail: `Connected (${via}). Manage in Settings › Integrations › GitHub.`,
      dotLabel: "Ready",
    };
  }
  if (args.appNeedsReauth) {
    return {
      ready: Boolean(extrasText),
      tone: "warn",
      detail: extrasText
        ? `GitHub App needs reconnect; using shared ${extrasText}. Manage in Settings › Integrations › GitHub.`
        : "Your GitHub connection ended. Reconnect in Settings › Integrations › GitHub.",
      dotLabel: "Reconnect needed",
    };
  }
  if (extrasText) {
    return {
      ready: true,
      tone: "ok",
      detail: `Using shared ${extrasText} from your account. Manage in Settings › Integrations › GitHub.`,
      dotLabel: "Ready",
    };
  }
  if (!args.appLoaded || !args.vaultLoaded) {
    return {
      ready: false,
      tone: "neutral",
      detail: "Checking GitHub…",
      dotLabel: "Checking",
    };
  }
  if (args.appUnreadable) {
    return {
      ready: false,
      tone: "neutral",
      detail: "Couldn't check GitHub right now. Open Settings › Integrations › GitHub.",
      dotLabel: "Couldn't check GitHub",
    };
  }
  if (args.vaultAvailable === false) {
    return {
      ready: false,
      tone: "neutral",
      detail: "GitHub App not connected. Connect in Settings › Integrations › GitHub.",
      dotLabel: "GitHub App not connected",
    };
  }
  return {
    ready: false,
    tone: "warn",
    detail: "Not connected. Connect in Settings › Integrations › GitHub.",
    dotLabel: "Not connected",
  };
}

/** Claude's row: how Claude gets on ADE Cloud, then what its pass needs (none yet, ended, off). */
function claudePassLine(tile: { row: string; facts: readonly { text: string }[] }): string {
  const lead = `Uses a Claude pass on ${BRAND.CLOUD_NAME}, not a sign-in.`;
  // C1: no pass yet. The tile's own words ("Approve a Claude pass…") would say "Claude pass" twice.
  const next = tile.row === "C1" ? "Approve one to use Claude there." : tile.facts[0]?.text ? `${tile.facts[0].text}.` : "";
  return next ? `${lead} ${next}` : lead;
}

/**
 * The accounts cloud computers sign in with, one row per provider, in plain
 * words: which account, where the sign-in came from, and whether it's ready.
 * Providers with no sign-in yet are one line of logos that open their page.
 * The one switch (share my sign-ins) sits at the bottom. Each provider is
 * managed in Settings › Providers › ADE Cloud.
 *
 * Reads and writes go through This computer's pin (`useAdeCloudSignIns`), the
 * same as the Providers page. Nothing here wakes a cloud computer.
 */
export function CloudSignIns() {
  const signIns = useAdeCloudSignIns();
  const { account, cloud, saved, signInStatus, keyringIsThisComputer, accountPin } = signIns;
  const accountApp = useGithubAccountApp();
  const navigate = useNavigate();
  const location = useLocation();
  const passUse = useMemo(() => accountPassUse(signInStatus?.passes), [signInStatus?.passes]);
  const descriptors = useMemo(
    () => availableProviderDescriptors().filter((descriptor): descriptor is ProviderDescriptor & { id: ProviderLoginProvider } => isProviderLoginProvider(descriptor.id)),
    [],
  );
  const rows = useMemo(() => {
    const now = Date.now();
    return descriptors.map((descriptor) => ({
      descriptor,
      tile: adeCloudTile({ provider: descriptor.id, account, cloud, saved, keyringIsThisComputer, passUse, now }),
    }));
  }, [account, cloud, descriptors, keyringIsThisComputer, passUse, saved]);
  const ready = rows.filter((row) => row.tile.state === "connected");
  // Claude reaches ADE Cloud through a Claude pass, not a shared sign-in. Until
  // one is on it gets its own row saying so, not a chip under "Not signed in".
  const pass = rows.find((row) => row.descriptor.id === "claude" && (row.tile.state === "sign-in" || row.tile.state === "unknown")) ?? null;
  const rest = rows.filter((row) => row.tile.state !== "connected" && row !== pass);
  const on = cloudSignInsOn(account);
  const githubSummary = useMemo(() => {
    const vaultStatus = account.state === "ok" ? account.status : null;
    const ghCli = vaultStatus?.gitHub?.ghCli
      ?? Boolean(vaultStatus?.providers.find((entry) => entry.provider === "copilot")?.gitHubLogin);
    const pat = vaultStatus?.gitHub?.pat ?? false;
    return describeCloudGithubSignIn({
      appLoaded: accountApp.loaded,
      appConnected: accountApp.connected,
      appNeedsReauth: accountApp.needsReauth,
      appLogin: accountApp.status?.githubLogin ?? null,
      appUnreadable: accountApp.loaded && (accountApp.status === null || (!accountApp.status.available && accountApp.status.error === "unavailable")),
      vaultLoaded: account.state !== "loading",
      vaultAvailable: !accountUnreadable(account),
      ghCli,
      pat,
    });
  }, [account, accountApp.connected, accountApp.loaded, accountApp.needsReauth, accountApp.status]);
  const [pending, setPending] = useState<boolean | null>(null);
  const pinRef = useRef(accountPin);
  pinRef.current = accountPin;

  const open = useCallback((provider?: string) => {
    navigate({ pathname: location.pathname, search: adeCloudSettingsSearch(provider ? { provider } : {}) });
  }, [location.pathname, navigate]);
  const openGithub = useCallback(() => {
    navigate(settingsRouteFor("integrations.github"));
  }, [navigate]);

  const setAll = useCallback(async (next: boolean) => {
    setPending(next);
    try {
      const status = await window.ade?.providerLogins?.setCloudAll?.({ on: next }, pinRef.current);
      if (status) signIns.applyAccountStatus(status);
    } catch (error) {
      showToast({ tone: "error", title: `${BRAND.NAME} couldn't change that`, message: ipcErrorMessage(error) || "Try again." });
    } finally {
      setPending(null);
    }
  }, [signIns]);

  const loading = account.state === "loading";
  const failed = account.state === "failed";
  const githubRow = (
    <li key="github">
      <button type="button" className="adecd-signin" onClick={openGithub}>
        <span className="adecd-signin-logo" aria-hidden="true"><GithubLogo size={20} weight="duotone" /></span>
        <span className="adecd-signin-text">
          <b>GitHub</b>
          <span className="adecd-signin-wrap">{githubSummary.detail}</span>
        </span>
        <span
          className="kit-dot"
          data-state={githubSummary.tone === "neutral" ? undefined : githubSummary.tone}
          aria-label={githubSummary.dotLabel}
        />
      </button>
    </li>
  );
  const readyCount = ready.length + (githubSummary.ready ? 1 : 0);
  return (
    <section id="cloud-sign-ins" className="kit-card adecd-card" aria-label={`Sign-ins on ${BRAND.CLOUD_NAME}`}>
      <header className="kit-card-head">
        <Key size={14} />
        Sign-ins on {BRAND.CLOUD_NAME}
        {readyCount ? <span className="kit-card-head-count">{readyCount}</span> : null}
        <button type="button" className="kit-card-head-action" onClick={() => open()}>
          Manage <CaretRight size={10} />
        </button>
      </header>
      <div className="kit-card-body adecd-signins">
        {failed ? (
          <>
            <ul className="kit-panel adecd-signin-list">{githubRow}</ul>
            {/* A read of this computer's account status: Try again reads it again and wakes no cloud computer. */}
            <Banner
              layout="inline"
              model={{
                id: "cloud-sign-ins-read-failed",
                tone: "error",
                title: `${BRAND.NAME} couldn't read your sign-ins`,
                detail: "Try again. Your cloud computers keep the sign-ins they have.",
                actions: [{ label: "Try again", onClick: signIns.refreshAccount }],
                report: { surface: "cloud_dashboard_sign_ins", code: "cloud_sign_ins_read_failed" },
              }}
            />
          </>
        ) : loading ? (
          <>
            <ul className="kit-panel adecd-signin-list">{githubRow}</ul>
            <p className="adecd-empty">Reading your sign-ins…</p>
          </>
        ) : !on ? (
          <>
            <ul className="kit-panel adecd-signin-list">{githubRow}</ul>
            <p className="adecd-empty">Your AI provider sign-ins aren't shared with {BRAND.CLOUD_NAME}. Each cloud computer asks you to sign in on it.</p>
          </>
        ) : (
          <>
            <p className="adecd-lead">
              {ready.length
                ? "Your cloud computers sign in with these accounts. A sign-in on any of your computers reaches them in about a minute."
                : `No AI provider sign-in reaches ${BRAND.CLOUD_NAME} yet. Sign in to a provider on any of your computers and it reaches your cloud computers.`}
            </p>
            <ul className="kit-panel adecd-signin-list">
              {githubRow}
              {ready.map(({ descriptor, tile }) => (
                <li key={descriptor.id}>
                  <button type="button" className="adecd-signin" onClick={() => open(descriptor.id)}>
                    <span className="adecd-signin-logo" aria-hidden="true">{providerListMark(descriptor, 22)}</span>
                    <span className="adecd-signin-text">
                      <b>{descriptor.label}</b>
                      <span>{tile.facts.map((fact) => fact.text).filter(Boolean).join(". ") || "Signed in"}</span>
                    </span>
                    <span className="kit-dot" data-state="ok" aria-label="Ready" />
                  </button>
                </li>
              ))}
              {pass ? (
                <li key={pass.descriptor.id}>
                  <button type="button" className="adecd-signin" onClick={() => open(pass.descriptor.id)}>
                    <span className="adecd-signin-logo" aria-hidden="true">{providerListMark(pass.descriptor, 22)}</span>
                    <span className="adecd-signin-text">
                      <b>{pass.descriptor.label}</b>
                      <span className="adecd-signin-wrap">{claudePassLine(pass.tile)}</span>
                    </span>
                    <span
                      className="kit-dot"
                      data-state={pass.tile.facts[0]?.tone === "crit" ? "crit" : "warn"}
                      aria-label={pass.tile.state === "unknown" ? "Not known" : "Not set up"}
                    />
                  </button>
                </li>
              ) : null}
            </ul>
            {rest.length ? (
              <div className="adecd-signin-rest">
                <span>Not signed in</span>
                <div className="adecd-signin-chips">
                  {rest.map(({ descriptor, tile }) => (
                    <button key={descriptor.id} type="button" className="adecd-signin-chip" title={tile.facts[0]?.text ?? tile.chipLabel} onClick={() => open(descriptor.id)}>
                      {providerListMark(descriptor, 14)}
                      {descriptor.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
        <div className="adecd-signin-switch">
          <div>
            <b>Share my sign-ins with {BRAND.CLOUD_NAME}</b>
            <small>{on ? "Cloud computers use the AI provider accounts you're signed in to on your computers. GitHub is managed in Settings › Integrations › GitHub." : "Off: you sign in to AI providers on each cloud computer yourself. GitHub is managed in Settings › Integrations › GitHub."}</small>
          </div>
          <SettingsToggle
            checked={pending ?? on}
            disabled={loading || failed || pending !== null}
            label={`Share my sign-ins with ${BRAND.CLOUD_NAME}`}
            onChange={(next) => void setAll(next)}
          />
        </div>
      </div>
    </section>
  );
}
