/**
 * Pi's own page, reparented.
 *
 * `PiProvidersPanel` is Pi's provider catalog and in-app login flow; it is not
 * rewritten here, only given a home: `PiSignIn`, first on the page, since it is
 * Pi's sign-in. `PiBody` keeps Pi's files. The nested `ProviderDetailDialog` it opens
 * for one of Pi's ~40 sub-providers stays a dialog — that is a provider inside
 * a provider, not a peer of Claude.
 */
import React from "react";
import { COLORS, MONO_FONT, SANS_FONT, outlineButton } from "../../../lanes/laneDesignTokens";
import { openExternalUrl } from "../../../../lib/openExternal";
import { PiProvidersPanel } from "../../PiProvidersPanel";
import type { ProvidersViewContext } from "../types";
import { SubsectionTitle } from "../providerUi";
import { useSettingsMachineScope } from "../../SettingsMachineScope";
import { plainErrorText } from "../../../../lib/plainError";
import { BRAND } from "../../../../../shared/brand";

function piStatusLoadFailed(ctx: ProvidersViewContext): boolean {
  return ctx.isInitialCheckInFlight && !ctx.loading && ctx.statusLoadError !== null;
}

/** Pi's sign-in: the model providers inside Pi, each with its own sign-in. First on the page. */
export function PiSignIn({ ctx }: { ctx: ProvidersViewContext }) {
  const piInstallation = ctx.status?.piInstallation ?? null;

  if (piStatusLoadFailed(ctx)) {
    return (
      <button type="button" style={{ ...outlineButton({ height: 28 }), alignSelf: "flex-start" }} onClick={() => void ctx.actions.refreshStatus({ force: true })}>
        Retry Pi status
      </button>
    );
  }

  if (!piInstallation) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {piInstallation.error ? (
        <div style={{ fontSize: 11, fontFamily: SANS_FONT, lineHeight: 1.5, color: COLORS.warning }}>
          Inventory fallback: {piInstallation.error}
        </div>
      ) : null}

      <PiProvidersPanel
        installation={piInstallation}
        runtimeConnections={ctx.status?.runtimeConnections ?? {}}
        onSignedIn={() => void ctx.actions.verifySignIn("pi")}
        onRefreshStatus={() => void ctx.actions.refreshStatus({ force: true })}
      />
    </div>
  );
}

/** Pi's own files on the page's machine. Its sign-in is `PiSignIn`. */
export function PiBody({ ctx }: { ctx: ProvidersViewContext }) {
  // Opening a file is an OS action on the computer in front of you. These
  // paths are on the machine the page shows, so only This computer can open them.
  const { isThisMachine, machineName } = useSettingsMachineScope();
  const openDisabledTitle = isThisMachine ? undefined : `These files are on ${machineName}. Open them there.`;
  const piInstallation = ctx.status?.piInstallation ?? null;

  if (piStatusLoadFailed(ctx) || !piInstallation) return null;

  const openPath = (path: string) => {
    void window.ade.app.openPath(path).catch((reason: unknown) => {
      ctx.actions.setError(plainErrorText(reason, `${BRAND.NAME} couldn't open that folder.`));
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <SubsectionTitle>Pi's files</SubsectionTitle>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {!piInstallation.sdkAvailable ? (
          <button type="button" style={outlineButton({ height: 28 })} onClick={() => openExternalUrl("https://github.com/earendil-works/pi")}>Pi docs</button>
        ) : null}
        {piInstallation.settingsFileDetected ? (
          <button type="button" style={outlineButton({ height: 28 })} disabled={!isThisMachine} title={openDisabledTitle} onClick={() => openPath(piInstallation.settingsPath)}>
            Open settings.json
          </button>
        ) : (
          <span style={{ fontSize: 10, fontFamily: MONO_FONT, color: COLORS.textDim }}>settings.json not found</span>
        )}
        {piInstallation.authFileDetected ? (
          <button type="button" style={outlineButton({ height: 28 })} disabled={!isThisMachine} title={openDisabledTitle} onClick={() => openPath(piInstallation.authPath)}>
            Open auth.json
          </button>
        ) : (
          <span style={{ fontSize: 10, fontFamily: MONO_FONT, color: COLORS.textDim }}>auth.json not found</span>
        )}
        {piInstallation.modelsFileDetected ? (
          <button type="button" style={outlineButton({ height: 28 })} disabled={!isThisMachine} title={openDisabledTitle} onClick={() => openPath(piInstallation.modelsPath)}>
            Open models.json
          </button>
        ) : (
          <span style={{ fontSize: 10, fontFamily: MONO_FONT, color: COLORS.textDim }}>models.json not found</span>
        )}
      </div>
    </div>
  );
}
