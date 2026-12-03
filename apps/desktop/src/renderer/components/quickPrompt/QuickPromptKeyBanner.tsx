import { Keyboard } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import { QUICK_PROMPT_COPY } from "../../../shared/quickPrompt";
import { settingsRouteFor } from "../../../shared/settingsManifest";
import { isWebClientMode } from "../../lib/webClientMode";
import { acceleratorLabel } from "../../lib/keybindings";
import { APP_BANNER_PRIORITY, useAppBanner } from "../ui/notice";
import { useQuickPromptStatus } from "./useQuickPromptStatus";

/** "⌥ Space is taken by another app": a state, so a docked banner, while the OS refuses the key. */
export function QuickPromptKeyBanner(): null {
  const navigate = useNavigate();
  // Asks nothing: main pushes the status only while the quick prompt is on.
  const [status] = useQuickPromptStatus({ ask: false });
  const taken = !isWebClientMode() && status?.keyState === "taken" && status.settings.enabled ? status.refusedAccelerator : null;
  const label = taken && status ? acceleratorLabel(taken, status.platform) : null;
  const active = status?.activeAccelerator ? acceleratorLabel(status.activeAccelerator, status.platform) : null;
  useAppBanner(
    taken && label
      ? {
          id: "quick-prompt-key-taken",
          tone: "warning",
          icon: <Keyboard size={16} weight="duotone" />,
          title: QUICK_PROMPT_COPY.bannerTitle(label),
          detail: active ? QUICK_PROMPT_COPY.bannerStillOpensWith(active) : QUICK_PROMPT_COPY.bannerCantOpen,
          actions: [{ label: "Choose a key", onClick: () => navigate(settingsRouteFor("keyboard.quick-prompt")) }],
          dismiss: { key: "quick-prompt-key-taken", fingerprint: taken },
        }
      : null,
    { priority: APP_BANNER_PRIORITY.app },
  );
  return null;
}
