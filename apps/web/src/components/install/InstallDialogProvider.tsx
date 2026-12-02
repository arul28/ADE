import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence } from "framer-motion";
import { INSTALL_TARGETS, type InstallPlatform } from "../../lib/installTargets";
import { MARKETING_FEATURES, normalizeMarketingScreen } from "../../lib/marketingAnalytics";
import { captureMarketingFeature } from "../../lib/marketingAnalyticsBrowser";
import { InstallDialog } from "./InstallDialog";
import { PhoneDialog, type PhoneKind } from "./PhoneDialog";

type InstallDialogApi = {
  openInstall: (platform: InstallPlatform) => void;
  /** A phone's Download button: the iPhone app or the web app, not an installer. */
  openPhone: (kind: PhoneKind) => void;
  closeInstall: () => void;
  openPlatform: InstallPlatform | null;
};

const InstallDialogContext = createContext<InstallDialogApi | null>(null);

/**
 * Owns the single install dialog instance for the whole site. Every
 * "Download for Mac"/"Download for Windows" CTA — hero, back cover, header,
 * footer — calls openInstall() instead of linking straight at GitHub.
 */
export function InstallDialogProvider({ children }: { children: ReactNode }) {
  const [openPlatform, setOpenPlatform] = useState<InstallPlatform | null>(null);
  const [openPhoneKind, setOpenPhoneKind] = useState<PhoneKind | null>(null);

  const openInstall = useCallback((platform: InstallPlatform) => {
    setOpenPhoneKind(null);
    setOpenPlatform(platform);
    // Captured here rather than on each trigger so the open event is identical
    // wherever it came from; triggers keep their own cta_label/position.
    // The page it was opened on rides along as `screen`.
    captureMarketingFeature(
      INSTALL_TARGETS[platform].openAnalyticsFeature,
      normalizeMarketingScreen(window.location.pathname) ?? undefined,
    );
  }, []);

  const openPhone = useCallback((kind: PhoneKind) => {
    setOpenPlatform(null);
    setOpenPhoneKind(kind);
    captureMarketingFeature(
      kind === "ios" ? MARKETING_FEATURES.PHONE_DIALOG_IOS : MARKETING_FEATURES.PHONE_DIALOG_ANDROID,
      normalizeMarketingScreen(window.location.pathname) ?? undefined,
    );
  }, []);

  const closeInstall = useCallback(() => {
    setOpenPlatform(null);
    setOpenPhoneKind(null);
  }, []);

  const api = useMemo<InstallDialogApi>(
    () => ({ openInstall, openPhone, closeInstall, openPlatform }),
    [openInstall, openPhone, closeInstall, openPlatform],
  );

  return (
    <InstallDialogContext.Provider value={api}>
      {children}
      {typeof document === "undefined"
        ? null
        : createPortal(
            <AnimatePresence>
              {openPlatform ? (
                <InstallDialog
                  key={openPlatform}
                  target={INSTALL_TARGETS[openPlatform]}
                  onClose={closeInstall}
                />
              ) : openPhoneKind ? (
                <PhoneDialog key={`phone-${openPhoneKind}`} kind={openPhoneKind} onClose={closeInstall} />
              ) : null}
            </AnimatePresence>,
            document.body,
          )}
    </InstallDialogContext.Provider>
  );
}

export function useInstallDialog(): InstallDialogApi {
  const api = useContext(InstallDialogContext);
  if (!api) throw new Error("useInstallDialog must be used inside <InstallDialogProvider>");
  return api;
}
