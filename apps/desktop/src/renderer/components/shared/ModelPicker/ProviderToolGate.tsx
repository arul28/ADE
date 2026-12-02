import { useEffect, useRef, type ReactNode } from "react";
import { DownloadSimple } from "@phosphor-icons/react";
import type { ProviderFamily } from "../../../../shared/modelRegistry";
import type { OpenProjectBinding } from "../../../../shared/types";
import { toolNotice, usePinnedToolStatus } from "../../../hooks/usePinnedToolStatus";
import { Banner } from "../../ui/notice";
import { ProviderLogo } from "../ProviderLogos";
import { PickerEmptyMessage } from "./PickerEmptyMessage";
import { refreshProviderForFamily } from "./runtimeCatalogCache";
import { PINNED_PROVIDER_TOOLS } from "../../../../shared/pinnedToolSpawnEnv";

/**
 * The provider whose downloaded agent a picker family runs on, beyond the
 * families whose catalog refresh provider already names it: Claude and Codex
 * have no runtime catalog, and the local runtimes' models run in OpenCode.
 */
const FAMILY_TOOL_PROVIDER_OVERRIDES: Partial<Record<ProviderFamily, string>> = {
  anthropic: "claude",
  openai: "codex",
  ollama: "opencode",
  lmstudio: "opencode",
};

/**
 * The downloaded agent a picker family runs on, or null for one that ships
 * with DAEX. A Cursor chat runs the Cursor SDK that ships with DAEX; only its
 * terminal (`cli`) runs a download.
 */
export function familyToolProvider(
  family: ProviderFamily,
  options: { cli?: boolean } = {},
): { provider: string; label: string } | null {
  if (family === "cursor" && !options.cli) return null;
  const provider = FAMILY_TOOL_PROVIDER_OVERRIDES[family] ?? refreshProviderForFamily(family);
  const spec = provider ? PINNED_PROVIDER_TOOLS[provider] : undefined;
  if (!provider || !spec) return null;
  return { provider, label: options.cli ? spec.terminal?.label ?? spec.label : spec.label };
}

/** "this computer", or the other machine's name when the picker is for one. */
function toolMachineName(pin: OpenProjectBinding | null | undefined): string {
  return pin?.kind === "remote" && pin.runtimeName.trim() ? pin.runtimeName.trim() : "this computer";
}

/** A thin bar for a download that reports its size. */
export function ToolDownloadProgress({ percent }: { percent: number }) {
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="mt-1 block h-1 w-40 overflow-hidden rounded-full bg-fg/[0.08]"
    >
      <span className="block h-full rounded-full bg-sky-300/80 transition-[width] duration-300" style={{ width: `${percent}%` }} />
    </span>
  );
}

/**
 * A provider page of the model picker whose agent is not downloaded on the
 * picker's machine: shows the download (progress, or a Download/Retry button
 * that runs `ai.pinnedToolDownload` on that machine) instead of `children`
 * (the sign-in banner or the provider's empty page). Once a download it
 * watched lands, `onReady` re-reads the machine's models.
 *
 * Mount only for a provider that is not ready: it reads the tool's status
 * once on mount, and every second only while a download runs. That first
 * read is an ask (`open`): the machine starts a missing agent it shows signs
 * of using (its sign-in landed there), so a signed-in provider's page says
 * "Getting <agent> on <machine>…" and lists its models when it lands, with no
 * button to press. A signed-out provider still offers the Download.
 */
export function ProviderToolGate({
  family,
  cli = false,
  runtimePin,
  variant,
  onReady,
  children,
}: {
  family: ProviderFamily;
  /** The picker is for a terminal (Cursor's CLI is a download; its chat is not). */
  cli?: boolean;
  /** The machine the picker is for (its chat's, the CTO's); null = the tab's. */
  runtimePin: OpenProjectBinding | null;
  /**
   * `banner` sits over the model rows, `page` fills an empty provider page,
   * `card` is the same banner in a page's own flow (the CTO's welcome).
   */
  variant: "banner" | "page" | "card";
  onReady?: () => void;
  children?: ReactNode;
}) {
  const target = familyToolProvider(family, { cli });
  const handle = usePinnedToolStatus(target?.provider ?? null, runtimePin, {
    ...(onReady ? { onReady } : {}),
    enabled: Boolean(target),
    open: true,
  });
  // The CTO's card is mounted only for a provider signed in whose agent was
  // missing. When its first read finds the agent there (the download landed
  // before this read), the models it stands in for are stale: read them
  // again, once. A picker page is mounted for any provider that is not ready,
  // mostly one not signed in, where a ready agent says nothing new.
  // A landing this gate watched is reported by the hook itself, so only a
  // status that was never anything but ready counts here.
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const sawNotReadyRef = useRef(false);
  if (handle.status && (handle.status.state !== "ready" || handle.status.downloading)) sawNotReadyRef.current = true;
  const landedBeforeRead = variant === "card"
    && handle.settled
    && handle.status?.state === "ready"
    && !sawNotReadyRef.current;
  const reportedLandingRef = useRef(false);
  useEffect(() => {
    if (!landedBeforeRead || reportedLandingRef.current) return;
    reportedLandingRef.current = true;
    onReadyRef.current?.();
  }, [landedBeforeRead]);
  if (!target) return <>{children}</>;
  // Still asking the machine: no sign-in prompt that the answer may replace.
  if (!handle.settled && !handle.status) return null;
  const notice = toolNotice(handle, target.label, toolMachineName(runtimePin));
  if (!notice) return <>{children}</>;

  if (variant === "page") {
    return (
      <PickerEmptyMessage
        dataAttributes={{ "data-model-picker-empty-state": "tool-download", "data-provider-family": family }}
        icon={<ProviderLogo family={family} size={22} />}
        title={notice.title}
        body={notice.detail}
        {...(notice.action ? { primary: { label: notice.action.label, onClick: notice.action.run } } : {})}
        live={notice.busy}
      >
        {notice.progress != null ? <ToolDownloadProgress percent={notice.progress} /> : null}
        {handle.error ? (
          <div className="w-full max-w-[300px] text-left">
            <Banner layout="inline" model={{ id: `tool-download-error:${family}`, tone: "error", title: handle.error }} />
          </div>
        ) : null}
      </PickerEmptyMessage>
    );
  }

  return (
    <div
      data-model-picker-tool-banner={family}
      className={variant === "banner" ? "sticky top-0 z-[6] mb-1 bg-(color:--work-popover-bg)" : "w-full text-left"}
    >
      <Banner
        layout="inline"
        model={{
          id: `model-picker-tool:${family}`,
          tone: notice.tone,
          icon: <ProviderLogo family={family} size={13} />,
          title: notice.title,
          detail: notice.detail,
          busy: notice.busy,
          ...(notice.action
            ? { actions: [{ label: notice.action.label, onClick: notice.action.run, icon: <DownloadSimple size={12} /> }] }
            : {}),
          ...(notice.progress != null ? { extra: <ToolDownloadProgress percent={notice.progress} /> } : {}),
          ...(handle.error ? { error: handle.error } : {}),
          // The download's own failure is the person's to retry, not a DAEX bug to report.
          report: false,
        }}
        {...(variant === "banner" ? { style: { margin: "0 2px" } } : {})}
      />
      {/* A card whose notice offers nothing to press (not available there)
          keeps its fallback below it, so the page is never a dead end. */}
      {variant === "card" && !notice.action && children ? <div className="mt-2">{children}</div> : null}
    </div>
  );
}
