/** "Sign out" of a provider that holds one account, on the page's computer. Its other computers stay signed in. */
import { useState } from "react";
import { SignOut } from "@phosphor-icons/react";
import type { ProviderLoginProvider } from "../../../../../shared/types/providerLogins";
import { BRAND } from "../../../../../shared/brand";
import { isUnsupportedAdeActionError } from "../../../../../shared/codedError";
import { ipcErrorMessage } from "../../../../lib/format";
import { showToast } from "../../../app/toast/toastStore";
import { outlineButton } from "../../../lanes/laneDesignTokens";
import { useSettingsMachineScope } from "../../SettingsMachineScope";
import { signInMachineWords } from "../signInSheetParts";
import { answerChange } from "./useAccountComputers";

export function SignOutHere({ provider, slot = null, label, onDone }: {
  provider: ProviderLoginProvider;
  /** Pi: the model provider. */
  slot?: string | null;
  label: string;
  onDone: () => void;
}) {
  const { pin, isThisMachine, machineName } = useSettingsMachineScope();
  const [busy, setBusy] = useState(false);
  const where = signInMachineWords(isThisMachine, machineName);
  if (!window.ade?.providerLogins?.setOnComputer) return null;
  const signOut = async () => {
    setBusy(true);
    try {
      const done = await answerChange({ title: `Sign out of ${label} on ${where}?`, providerLabel: label, where, Who: "This account" }, (more) =>
        window.ade.providerLogins!.setOnComputer!({ provider, ...(slot ? { slot } : {}), on: false, ...more }, pin));
      if (!done) return;
      if (done.result !== "done" && done.result !== "finishing") throw new Error(done.message);
      showToast({ tone: "success", title: done.message.replace(/this computer/g, where) });
      onDone();
    } catch (error) {
      showToast({
        tone: "error",
        title: `${label} is still signed in`,
        message: isUnsupportedAdeActionError(error) ? `Update ${BRAND.NAME} on ${where} to sign out here.` : (ipcErrorMessage(error) || "Try again.").replace(/this computer/g, where),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void signOut()} style={outlineButton({ height: 28, padding: "0 12px", fontSize: 12 })}>
      <SignOut size={13} /> {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}
