/**
 * Muse Code's left-rail actions: download ADE's pinned `muse`, then sign in.
 *
 * ADE never runs a user's own `muse`. It fetches one pinned build into the
 * machine's agent-tools cache, so "Install" here is a download button, not a
 * command to copy. Both the download and the sign-in go to the machine the
 * Settings page is showing (`useSettingsMachineScope().pin`): that machine's
 * cache and that machine's `~/.config/muse`.
 *
 * Sign-in runs the pinned `muse login` headlessly in the shared sign-in sheet
 * (`ProviderSignInSheet`); a machine whose ADE is too old for that gets the
 * same sheet with the login in a terminal. An API key is the other path; it
 * is saved through the key panel below and handed to Muse as `META_API_KEY`,
 * never on argv.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { DownloadSimple, SignIn } from "@phosphor-icons/react";
import { COLORS, SANS_FONT, outlineButton } from "../../../lanes/laneDesignTokens";
import { Banner } from "../../../ui/notice";
import { MUSE_LOGIN_COMMAND } from "../../../../../shared/providers";
import { useSettingsMachineScope } from "../../SettingsMachineScope";
import { useSettingsAction } from "../../useSettingsAction";
import { usePolling } from "../../../../hooks/usePolling";
import type { MuseBinaryStatus } from "../../../../../shared/museBinary";
import { SettingsAgentCliSignIn } from "../CliSignInSheet";
import type { ProvidersViewContext } from "../types";
import { BRAND } from "../../../../../shared/brand";

/** How often the download's progress is re-read while it runs. */
const DOWNLOAD_POLL_MS = 1_000;

function formatMegabytes(bytes: number | null): string | null {
  if (bytes == null) return null;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function downloadLine(status: MuseBinaryStatus): string {
  const received = formatMegabytes(status.receivedBytes);
  const total = formatMegabytes(status.totalBytes);
  if (received && total && status.totalBytes) {
    const percent = Math.min(100, Math.floor(((status.receivedBytes ?? 0) / status.totalBytes) * 100));
    return `Downloading Muse ${status.pinnedVersion ?? ""} — ${received} of ${total} (${percent}%)`;
  }
  return `Downloading Muse ${status.pinnedVersion ?? ""}…`;
}

function MuseDownload({ ctx }: { ctx: ProvidersViewContext }) {
  const { pin } = useSettingsMachineScope();
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const pinKey = pin?.key ?? null;
  const [status, setStatus] = useState<MuseBinaryStatus | null>(null);
  const action = useSettingsAction();
  const refreshStatus = ctx.actions.refreshStatus;

  // Read where the download stands on this machine; one read per machine.
  useEffect(() => {
    let cancelled = false;
    const read = window.ade?.ai?.museBinaryStatus;
    if (!read) return undefined;
    void read(pinRef.current)
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pinKey]);

  // While a download runs, poll its progress; when it lands, refresh the page.
  const downloading = status?.state === "downloading";
  usePolling(async () => {
    const read = window.ade?.ai?.museBinaryStatus;
    if (!read) return;
    const next = await read(pinRef.current).catch(() => null);
    if (!next) return;
    setStatus(next);
    if (next.state === "installed") void refreshStatus({ force: true, silent: true });
  }, DOWNLOAD_POLL_MS, downloading);

  const start = useCallback(() => action.run("download", async () => {
    const ensure = window.ade?.ai?.ensureMuseBinary;
    if (!ensure) {
      throw new Error(`This ${BRAND.NAME} build cannot download Muse on that machine. Update ${BRAND.NAME} there and try again.`);
    }
    const next = await ensure(pinRef.current);
    setStatus(next);
    if (next.state === "installed") void refreshStatus({ force: true, silent: true });
  }), [action.run, refreshStatus]);

  if (status?.state === "unsupported") {
    return (
      <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
        {BRAND.NAME} has no Muse build for this platform.
      </div>
    );
  }

  const failure = action.error ?? (status?.state === "failed" ? status.error : null);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
        {downloading && status
          ? downloadLine(status)
          : `${BRAND.NAME} runs its own pinned Muse${status?.pinnedVersion ? ` ${status.pinnedVersion}` : ""} (about 350–470 MB). It does not use a copy you installed yourself.`}
      </div>
      {downloading ? null : (
        <button
          type="button"
          onClick={() => void start()}
          style={outlineButton({ height: 28, padding: "0 12px", fontSize: 12, alignSelf: "flex-start" })}
        >
          <DownloadSimple size={13} /> {status?.state === "failed" ? "Retry download" : "Download Muse"}
        </button>
      )}
      {failure ? <Banner layout="inline" model={{ id: "muse-download-error", tone: "error", title: failure }} /> : null}
    </div>
  );
}

export function MuseAuthActions({ ctx }: { ctx: ProvidersViewContext }) {
  const connection = ctx.status?.providerConnections?.muse ?? null;
  if (ctx.isInitialCheckInFlight) return null;
  if (!connection?.runtimeDetected) return <MuseDownload ctx={ctx} />;
  if (connection.authAvailable) {
    return <SettingsAgentCliSignIn ctx={ctx} provider="muse" providerLabel="Muse" fallback={null} again="switch" />;
  }
  const terminalSignIn = (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <button
        type="button"
        onClick={() => ctx.actions.openSignIn("muse")}
        style={outlineButton({ height: 28, padding: "0 12px", fontSize: 12, alignSelf: "flex-start" })}
      >
        <SignIn size={13} /> Sign in to Muse
      </button>
      <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
        Opens <code>{MUSE_LOGIN_COMMAND}</code> in a terminal for your Meta account. Or add a Meta API key below.
      </div>
    </div>
  );
  return <SettingsAgentCliSignIn ctx={ctx} provider="muse" providerLabel="Muse" fallback={terminalSignIn} />;
}
