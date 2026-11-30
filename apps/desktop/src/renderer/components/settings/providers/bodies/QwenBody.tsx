/**
 * Qwen's subscription sign-in.
 *
 * "Qwen Account with Subscription" (Qwen OAuth, Plus or Pro) exists only in
 * the Qwen TUI's `/auth` menu: Qwen offers no ACP method or flag that runs it
 * without the TUI, and "OAuth can't be configured with env vars alone" (Qwen's
 * auth docs). So DAEX opens a terminal on the page's machine running that
 * machine's pinned `qwen` with `/auth`, and the person picks the option there.
 * When the sheet closes, the provider's own check runs again.
 */
import React, { useCallback, useRef, useState } from "react";
import { COLORS, SANS_FONT, outlineButton } from "../../../lanes/laneDesignTokens";
import { SubsectionTitle } from "../providerUi";
import { TerminalSignInSheet } from "../TerminalSignInSheet";
import { useSettingsMachineScope } from "../../SettingsMachineScope";
import type { ProvidersViewContext } from "../types";
import { BRAND } from "../../../../../shared/brand";

/**
 * `-i` submits `/auth` once Qwen is up, which opens its sign-in menu. A Qwen
 * with no sign-in opens that menu on its own first; `/auth` then waits for it.
 */
export const QWEN_SUBSCRIPTION_SIGN_IN_COMMAND = "qwen -i /auth";

export function QwenBody({ ctx }: { ctx: ProvidersViewContext }) {
  const { pin, isThisMachine, machineName } = useSettingsMachineScope();
  const [open, setOpen] = useState(false);
  /** Signed in when the sheet opened: then only the person's close ends it, since a new login can't be told apart. */
  const signedInAtOpenRef = useRef(false);
  const verifySignIn = ctx.actions.verifySignIn;
  const refreshStatus = ctx.actions.refreshStatus;

  const start = () => {
    signedInAtOpenRef.current = ctx.status?.providerConnections?.qwen?.authAvailable === true;
    setOpen(true);
  };

  const checkSignedIn = useCallback(async () => {
    if (signedInAtOpenRef.current) return false;
    const next = await window.ade.ai.getStatus({ force: true }, pin).catch(() => null);
    return next?.providerConnections?.qwen?.authAvailable === true;
  }, [pin]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <SubsectionTitle>Qwen subscription</SubsectionTitle>
      <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.5 }}>
        A Qwen Plus or Pro subscription signs in only in Qwen's own menu. {BRAND.NAME} opens Qwen in a terminal
        {isThisMachine ? " here" : ` on ${machineName}`}; choose Qwen Account with Subscription and finish in the browser.
      </div>
      <button
        type="button"
        style={{ ...outlineButton({ height: 28 }), alignSelf: "flex-start" }}
        onClick={start}
      >
        Sign in with a Qwen subscription
      </button>
      {open ? (
        <TerminalSignInSheet
          pin={pin}
          isThisMachine={isThisMachine}
          machineName={machineName}
          providerId="qwen"
          providerLabel="Qwen Code"
          command={QWEN_SUBSCRIPTION_SIGN_IN_COMMAND}
          checkSignedIn={checkSignedIn}
          onClose={() => {
            setOpen(false);
            // The provider's own check, on the sheet's machine: it also
            // catches a switch from a key to the subscription.
            void verifySignIn("qwen").catch(() => refreshStatus({ force: true, silent: true }));
          }}
        />
      ) : null}
    </div>
  );
}
