import { useRef } from "react";
import { motion, useReducedMotion, useScroll, useTransform } from "framer-motion";
import { Link } from "react-router-dom";
import { ArrowRight, ArrowUpRight, BookOpen, Download, Github, Smartphone } from "lucide-react";
import { LINKS } from "../../lib/links";
import { CLOUD_SIGNUP_ENTRY } from "../../lib/signupSource";
import { LINUX_INSTALL_COMMAND, MAC_INSTALL_COMMAND, WINDOWS_INSTALL_COMMAND } from "../../lib/installTargets";
import {
  MARKETING_CTA_LABELS,
  MARKETING_CTA_POSITIONS,
  MARKETING_FEATURES,
} from "../../lib/marketingAnalytics";
import { CopyButton } from "../CopyButton";
import { cn } from "../../lib/cn";
import { usePricingView } from "../../lib/pricingView";
import { useInstallDialog } from "../install/InstallDialogProvider";
import { AppleMark, LinuxMark, WindowsMark } from "./marks";
import { guessPhone, guessPlatform } from "./SiteNav";
import { LiveDemo } from "./LiveDemo";
import { CloudMark } from "../cloud/CloudMark";
import { CloudBank, HeroSky } from "../cloud/HeroSky";
import { BRAND } from "../../../../desktop/src/shared/brand";

const secondaryButton =
  "inline-flex h-11 items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-5 text-[14px] font-medium text-white/85 transition-all hover:-translate-y-px hover:border-white/35 hover:bg-white/[0.08] hover:text-white";

const primaryButton =
  "focus-ring inline-flex min-h-[52px] max-w-full items-center justify-center gap-2.5 rounded-full bg-white px-6 py-3 text-center text-[15px] font-semibold leading-[1.25] text-black shadow-[0_10px_48px_rgba(167,139,250,0.45)] transition-all hover:-translate-y-px hover:bg-white/90 sm:px-7 sm:text-[16px]";

/** The web app, signed out: its sign-in card makes the account, and the free plan's cloud computer comes with it. */
const CLOUD_SIGNUP_HREF = `${LINKS.webClient}/?daex_entry=${CLOUD_SIGNUP_ENTRY}`;

const quietLink =
  "inline-flex items-center gap-1 text-white/55 underline decoration-white/15 underline-offset-4 transition-colors hover:text-white";

export function Hero() {
  return (
    <section className="relative overflow-x-clip">
      <HeroSky />

      <div className="relative z-[1] mx-auto flex max-w-[1240px] flex-col items-center px-5 pt-[clamp(28px,4vw,52px)] text-center sm:px-8">
        <div className="ade-rise max-w-full">
          <Link
            to="/#ade-cloud"
            data-ade-analytics-feature={MARKETING_FEATURES.VIEW_ADE_CLOUD}
            className="ade-cloud-pill focus-ring group inline-flex max-w-full items-center gap-3 rounded-full py-1.5 pl-2 pr-4 text-[13.5px] transition-transform hover:-translate-y-px"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.07] ring-1 ring-white/10">
              <CloudMark className="h-[17px]" />
            </span>
            <span className="font-semibold leading-[1.2] text-[color:var(--color-lamp)]">
              Free, unlimited cloud computers
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-white/70 transition-transform group-hover:translate-x-0.5 group-hover:text-white" />
          </Link>
        </div>

        <h1
          className="ade-rise mt-[clamp(18px,2vw,26px)] font-serif font-normal text-white"
          style={{
            animationDelay: "60ms",
            fontSize: "clamp(40px, 5vw, 74px)",
            lineHeight: 1.0,
            letterSpacing: "-0.02em",
          }}
        >
          <em className="italic text-[color:var(--color-violet-bright)]">Every</em> AI coding tool.
          <br />
          <em className="italic text-[color:var(--color-violet-bright)]">One</em> app that runs{" "}
          <span className="ade-rainbow-text">everywhere</span>.
        </h1>

        <p
          className="ade-rise mt-4 max-w-[600px] text-[clamp(15px,1.2vw,17px)] leading-[1.55] text-white/65"
          style={{ animationDelay: "120ms" }}
        >
          One workspace across your machines and free cloud VMs. Desktop, web, and iPhone. Bring
          your own models.
        </p>

        <InstallBlock position={MARKETING_CTA_POSITIONS.HERO} animated compact />
      </div>

      <div className="relative h-0">
        <CloudBank className="absolute inset-x-0 top-[clamp(-150px,-9vw,-60px)] h-[clamp(190px,24vw,390px)]" />
      </div>
      <HeroDevices />
    </section>
  );
}

/**
 * The primary button (a free cloud computer, through sign-up in the web app,
 * which works on a phone too), the download buttons under it, the install
 * command, and the quiet links under them. `compact` (the hero): no install
 * command, so the app shows above the fold. A phone gets one Download button
 * that opens the phone dialog instead of the computer installers.
 */
export function InstallBlock({ position, animated, compact }: { position: string; animated?: boolean; compact?: boolean }) {
  const { openInstall, openPhone } = useInstallDialog();
  const view = usePricingView();
  const platform = guessPlatform();
  const windows = platform === "windows";
  const linux = platform === "linux";
  const phone = guessPhone();
  const installCommand = windows ? WINDOWS_INSTALL_COMMAND : linux ? LINUX_INSTALL_COMMAND : MAC_INSTALL_COMMAND;
  return (
    <>
        <div
          className={cn(animated && "ade-rise", compact ? "mt-6" : "mt-8", "flex justify-center")}
          style={animated ? { animationDelay: "160ms" } : undefined}
        >
          <a
            href={CLOUD_SIGNUP_HREF}
            data-ade-analytics-cta={MARKETING_CTA_LABELS.CLOUD_SIGNUP}
            data-ade-analytics-position={position}
            className={primaryButton}
          >
            <CloudMark className="h-[18px] shrink-0" />
            <span>{view.mac ? "Get free Mac VMs, Linux VMs, or iOS cloud simulators" : "Get free Linux VMs or iOS cloud simulators"}</span>
            <ArrowRight className="h-4 w-4 shrink-0" strokeWidth={2.4} />
          </a>
        </div>
        <div
          className={cn(animated && "ade-rise", "mt-3 flex flex-wrap items-center justify-center gap-2.5 sm:gap-3")}
          style={animated ? { animationDelay: "200ms" } : undefined}
        >
          {phone ? (
            <button
              type="button"
              onClick={() => openPhone(phone)}
              data-ade-analytics-cta={phone === "ios" ? MARKETING_CTA_LABELS.DOWNLOAD_ON_IPHONE : MARKETING_CTA_LABELS.DOWNLOAD_ON_ANDROID}
              data-ade-analytics-position={position}
              className={secondaryButton}
            >
              <Download className="h-4 w-4" /> Download
            </button>
          ) : (
          <>
          <button
            type="button"
            onClick={() => openInstall("mac")}
            data-ade-analytics-cta={MARKETING_CTA_LABELS.DOWNLOAD_MAC}
            data-ade-analytics-position={position}
            className={secondaryButton}
          >
            <AppleMark className="h-4 w-4" /> Download for Mac
          </button>
          <button
            type="button"
            onClick={() => openInstall("windows")}
            data-ade-analytics-cta={MARKETING_CTA_LABELS.DOWNLOAD_WINDOWS}
            data-ade-analytics-position={position}
            title="Windows 10/11 x64. Per-user installer, no administrator rights."
            className={secondaryButton}
          >
            <WindowsMark className="h-[14px] w-[14px]" /> Windows
          </button>
          <button
            type="button"
            onClick={() => openInstall("linux")}
            data-ade-analytics-cta={MARKETING_CTA_LABELS.DOWNLOAD_LINUX}
            data-ade-analytics-position={position}
            title="Linux desktop app (.deb and AppImage) and headless server."
            className={secondaryButton}
          >
            <LinuxMark className="h-4 w-4" /> Linux
          </button>
          <a
            href={LINKS.testflight}
            target="_blank"
            rel="noreferrer"
            data-ade-analytics-feature={MARKETING_FEATURES.DOWNLOAD_IOS}
            data-ade-analytics-cta={MARKETING_CTA_LABELS.DOWNLOAD_IOS}
            data-ade-analytics-position={position}
            className={secondaryButton}
          >
            <Smartphone className="h-4 w-4" /> iPhone
          </a>
          </>
          )}
        </div>

        {!compact && <div
          className={cn(animated && "ade-rise", "mx-auto mt-5 flex w-fit max-w-full items-center gap-1 rounded-full border border-white/10 bg-black/40 py-1 pl-4 pr-1 font-mono text-[12.5px] text-white/70 backdrop-blur")}
          style={animated ? { animationDelay: "220ms" } : undefined}
        >
          <span className="select-none text-[color:var(--color-violet-bright)]">{windows ? ">" : "$"}</span>
          <code className="truncate px-1.5">{installCommand}</code>
          <CopyButton
            value={installCommand}
            compact
            label="Copy the install command"
            analyticsFeature={
              windows
                ? MARKETING_FEATURES.COPY_INSTALL_COMMAND_WINDOWS
                : linux
                  ? MARKETING_FEATURES.COPY_INSTALL_COMMAND_LINUX
                  : MARKETING_FEATURES.COPY_INSTALL_COMMAND_MAC
            }
            className="h-7 w-7 justify-center rounded-full border-0 bg-transparent px-0 text-white/50 hover:bg-white/10 hover:text-white [&_svg]:h-3.5 [&_svg]:w-3.5"
          />
        </div>}

        <p
          className={cn(animated && "ade-rise", "mt-4 flex flex-wrap items-center justify-center gap-x-2.5 text-[13px] text-white/30")}
          style={animated ? { animationDelay: "260ms" } : undefined}
        >
          <a
            href={LINKS.github}
            target="_blank"
            rel="noreferrer"
            data-ade-analytics-feature={MARKETING_FEATURES.VIEW_GITHUB}
            className={quietLink}
          >
            <Github className="h-3.5 w-3.5" /> GitHub
          </a>
          <span aria-hidden>·</span>
          <a
            href={LINKS.docs}
            target="_blank"
            rel="noreferrer"
            data-ade-analytics-feature={MARKETING_FEATURES.VIEW_DOCS}
            className={quietLink}
          >
            <BookOpen className="h-3.5 w-3.5" /> Docs <ArrowUpRight className="h-3 w-3" />
          </a>
        </p>
    </>
  );
}

/**
 * One chat, two screens: the Mac app and the iPhone app, captured at the
 * same moment. The group starts tilted back and settles flat as it scrolls
 * into view; the phone drifts in from the side, ends straight, and then
 * floats. Every size is a percentage of one container, so the overlap holds
 * at every width.
 */
function HeroDevices() {
  const reduceMotion = useReducedMotion() ?? false;
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "start 25%"] });
  const rotateX = useTransform(scrollYProgress, [0, 1], [reduceMotion ? 0 : 22, 0]);
  const scale = useTransform(scrollYProgress, [0, 1], [reduceMotion ? 1 : 0.9, 1]);
  const phoneX = useTransform(scrollYProgress, [0, 1], [reduceMotion ? "0%" : "14%", "0%"]);
  // The phone starts tilted and ends exactly straight once the group is in view.
  const phoneRotate = useTransform(scrollYProgress, [0, 1], [reduceMotion ? 0 : 7, 0]);

  return (
    <figure
      ref={ref}
      className="relative mx-auto mt-[clamp(24px,3vw,44px)] max-w-[1640px] px-4 sm:px-8"
      style={{ perspective: "1800px" }}
    >
      <motion.div className="relative pb-[8%]" style={{ rotateX, scale, transformOrigin: "50% 0%" }}>
        {/* Desktop: the real app, live. The Mac screenshot shows until it loads. */}
        <div className="relative mx-auto w-[86%]">
          <LiveDemo poster="/images/home/demo-poster.jpg" className="shadow-[0_40px_90px_rgba(124,58,237,0.35)]" />
        </div>

        {/* iPhone: the same chat. */}
        <motion.div className="pointer-events-none absolute bottom-0 right-[0%] z-30 w-[16.5%] origin-bottom-right" style={{ x: phoneX, rotate: phoneRotate }}>
          <div className="ade-float">
            <img
              src="/images/hero-v2/phone.webp"
              alt={`Your active lanes and chats in the ${BRAND.NAME} iPhone app`}
              width={588}
              height={1270}
              loading="eager"
              className="block h-auto w-full rounded-[clamp(14px,2.4vw,38px)] border border-white/[0.12] shadow-[0_30px_80px_rgba(0,0,0,0.8)]"
            />
          </div>
        </motion.div>
      </motion.div>
    </figure>
  );
}
