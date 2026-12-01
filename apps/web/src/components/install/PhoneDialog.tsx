import { useCallback, useEffect, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowUpRight, Smartphone, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { CopyButton } from "../CopyButton";
import { LINKS } from "../../lib/links";
import {
  ANALYTICS_CTA_ATTRIBUTE,
  ANALYTICS_CTA_POSITION_ATTRIBUTE,
  ANALYTICS_FEATURE_ATTRIBUTE,
  MARKETING_CTA_LABELS,
  MARKETING_CTA_POSITIONS,
  MARKETING_FEATURES,
} from "../../lib/marketingAnalytics";
import { BRAND } from "../../../../desktop/src/shared/brand";

export type PhoneKind = "ios" | "android";

const FOCUSABLE =
  'a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])';

const choiceClass =
  "focus-ring group inline-flex items-center justify-between gap-3 rounded-[2px] border border-[color:var(--color-hairline-strong)] px-4 py-3 text-left transition-colors hover:border-[color:var(--color-cream)] hover:bg-white/[0.05]";

function Choice({
  href,
  title,
  detail,
  cta,
  feature,
  icon,
}: {
  href: string;
  title: string;
  detail: string;
  cta: string;
  feature: string;
  icon: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      {...{
        [ANALYTICS_CTA_ATTRIBUTE]: cta,
        [ANALYTICS_CTA_POSITION_ATTRIBUTE]: MARKETING_CTA_POSITIONS.PHONE_DIALOG,
        [ANALYTICS_FEATURE_ATTRIBUTE]: feature,
      }}
      className={choiceClass}
    >
      <span className="flex flex-col">
        <span className="text-[14px] font-medium text-[color:var(--color-cream)]">{title}</span>
        <span className="text-[12px] text-[color:var(--color-cream-faint)]">{detail}</span>
      </span>
      {icon}
    </a>
  );
}

/**
 * What a phone's Download button opens. DAEX itself runs on a computer, so the
 * Mac dialog is no use here: an iPhone gets the iPhone app and the web app; an
 * Android phone gets the web app and this page's link to open on a computer.
 * Same shell as the install dialog (`InstallDialog.tsx`).
 */
export function PhoneDialog({ kind, onClose }: { kind: PhoneKind; onClose: () => void }) {
  const reduceMotion = useReducedMotion() ?? true;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = `phone-dialog-${kind}`;

  const openerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    return () => openerRef.current?.focus?.();
  }, []);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (element) => element.offsetParent !== null || element === panel,
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [onClose],
  );

  // The page to open on a computer: this site's address, never a query or fragment.
  const pageLink = typeof window === "undefined" ? "https://ade-app.dev" : `${window.location.origin}/`;
  const webApp = (
    <Choice
      href={LINKS.webClient}
      title="Open the web app"
      detail={`Use ${BRAND.NAME} in this browser, on ${BRAND.CLOUD_NAME} or your own computer.`}
      cta={MARKETING_CTA_LABELS.OPEN_WEB_CLIENT}
      feature={MARKETING_FEATURES.OPEN_WEB_CLIENT}
      icon={<ArrowUpRight aria-hidden className="h-4 w-4 shrink-0 text-[color:var(--color-cream-faint)] transition-colors group-hover:text-[color:var(--color-cream)]" />}
    />
  );

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6" onKeyDown={onKeyDown}>
      <motion.button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-[#05050a]/80 backdrop-blur-[3px]"
        initial={reduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={reduceMotion ? undefined : { opacity: 0 }}
        transition={{ duration: 0.18 }}
      />

      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        initial={reduceMotion ? false : { opacity: 0, y: 12, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reduceMotion ? undefined : { opacity: 0, y: 8, scale: 0.99 }}
        transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
        className={cn(
          "relative w-full max-w-[460px] max-h-[calc(100dvh-2rem)] overflow-y-auto outline-none",
          "rounded-[2px] border border-[color:var(--color-hairline-strong)] bg-[color:var(--color-bg)]",
          "text-[color:var(--color-cream)] shadow-[0_28px_80px_rgba(0,0,0,0.65)]",
        )}
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ background: "radial-gradient(ellipse 70% 60% at 50% 0%, rgba(124,58,237,0.16) 0%, transparent 70%)" }}
        />

        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="focus-ring absolute right-3 top-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-[2px] text-[color:var(--color-cream-faint)] transition-colors hover:bg-white/[0.06] hover:text-[color:var(--color-cream)]"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>

        <div className="relative px-[clamp(20px,3.5vw,34px)] pb-[clamp(20px,3vw,28px)] pt-[clamp(24px,3.5vw,32px)]">
          <p className="m-0 inline-flex items-center gap-3 text-[10px] uppercase tracking-[0.3em] text-[color:var(--color-violet-bright)]">
            <span aria-hidden className="inline-block h-px w-6 bg-[color:var(--color-hairline-strong)]" />
            On your phone
          </p>
          <h2
            id={titleId}
            className="mt-3 font-display tracking-[-0.04em] text-[color:var(--color-cream)]"
            style={{ fontSize: "clamp(26px,3.2vw,34px)", lineHeight: 1.1, margin: "12px 0 0" }}
          >
            {kind === "ios" ? `${BRAND.NAME} on your iPhone` : `${BRAND.NAME} runs on your computer`}
          </h2>
          <p className="mt-2 max-w-[42ch] text-[15px] leading-[1.45] text-[color:var(--color-cream-muted)]">
            {kind === "ios"
              ? `The ${BRAND.NAME} app runs on Mac, Windows and Linux. From your iPhone, drive it with the iPhone app or the web app.`
              : `${BRAND.NAME} runs on Mac, Windows and Linux. Open this page on your computer to download it, or use the web app here.`}
          </p>

          <div className="mt-6 flex flex-col gap-2">
            {kind === "ios" ? (
              <Choice
                href={LINKS.testflight}
                title="Get the iPhone app"
                detail="Free on TestFlight."
                cta={MARKETING_CTA_LABELS.DOWNLOAD_IOS}
                feature={MARKETING_FEATURES.DOWNLOAD_IOS}
                icon={<Smartphone aria-hidden className="h-4 w-4 shrink-0 text-[color:var(--color-cream-faint)] transition-colors group-hover:text-[color:var(--color-cream)]" />}
              />
            ) : null}
            {webApp}
          </div>

          {kind === "android" ? (
            <section className="mt-6 border-t border-[color:var(--color-hairline)] pt-4">
              <h3 className="m-0 text-[13px] font-semibold uppercase tracking-[0.12em] text-[color:var(--color-cream)]">
                Open on your computer
              </h3>
              <div className="mt-3 flex items-center gap-2 rounded-[2px] border border-[color:var(--color-hairline-strong)] bg-black/30 py-2 pl-3 pr-2">
                <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-[color:var(--color-cream)]">{pageLink}</code>
                <CopyButton
                  value={pageLink}
                  variant="editorial"
                  label="Copy this page's link"
                  analyticsFeature={MARKETING_FEATURES.COPY_SITE_LINK}
                />
              </div>
            </section>
          ) : null}
        </div>
      </motion.div>
    </div>
  );
}
