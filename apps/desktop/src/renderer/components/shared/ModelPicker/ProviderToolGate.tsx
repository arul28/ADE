import type { ReactNode } from "react";
import { DownloadSimple } from "@phosphor-icons/react";
import type { ProviderFamily } from "../../../../shared/modelRegistry";
import type { OpenProjectBinding } from "../../../../shared/types";
import type { PinnedProviderToolStatus } from "../../../../shared/types/config";
import { usePinnedToolStatus, type PinnedToolStatusHandle } from "../../../hooks/usePinnedToolStatus";
import { Banner } from "../../ui/notice";
import { ProviderLogo } from "../ProviderLogos";
import { PickerEmptyMessage } from "./PickerEmptyMessage";
import { BRAND } from "../../../../shared/brand";

/**
 * A provider's agent that DAEX downloads (not bundled), by picker family. A
 * Cursor chat runs the Cursor SDK that ships with DAEX; only its terminal
 * (`cli`) runs a download. OpenCode also runs the local runtimes' models.
 */
const FAMILY_TOOL_PROVIDERS: Partial<Record<ProviderFamily, { provider: string; label: string }>> = {
  anthropic: { provider: "claude", label: "Claude Code" },
  openai: { provider: "codex", label: "Codex" },
  factory: { provider: "droid", label: "Droid" },
  muse: { provider: "muse", label: "Muse Code" },
  pi: { provider: "pi", label: "Pi" },
  qwen: { provider: "qwen", label: "Qwen Code" },
  moonshot: { provider: "kimi", label: "Kimi" },
  xai: { provider: "grok", label: "Grok" },
  "github-copilot": { provider: "copilot", label: "Copilot" },
  devin: { provider: "devin", label: "Devin" },
  antigravity: { provider: "antigravity", label: "Antigravity" },
  opencode: { provider: "opencode", label: "OpenCode" },
  ollama: { provider: "opencode", label: "OpenCode" },
  lmstudio: { provider: "opencode", label: "OpenCode" },
};

/** The downloaded agent a picker family runs on, or null for one that ships with DAEX. */
export function familyToolProvider(
  family: ProviderFamily,
  options: { cli?: boolean } = {},
): { provider: string; label: string } | null {
  if (family === "cursor") return options.cli ? { provider: "cursor", label: "the Cursor CLI" } : null;
  return FAMILY_TOOL_PROVIDERS[family] ?? null;
}

/** "this machine", or the other machine's name when the picker is for one. */
export function toolMachineName(pin: OpenProjectBinding | null | undefined): string {
  return pin?.kind === "remote" && pin.runtimeName.trim() ? pin.runtimeName.trim() : "this machine";
}

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Percent of a download that reports its size, else null. */
function downloadPercent(status: PinnedProviderToolStatus | null): number | null {
  const total = status?.totalBytes ?? null;
  const received = status?.receivedBytes ?? null;
  return total && received != null ? Math.min(100, Math.floor((received / total) * 100)) : null;
}

export type ToolNotice = {
  tone: "info" | "error" | "neutral";
  title: string;
  detail: string;
  /** 0-100 for a download that reports its size. */
  progress: number | null;
  busy: boolean;
  action: { label: string; run: () => void } | null;
};

/**
 * What a model surface says about a provider whose agent is not on the
 * machine yet, or null when there is nothing to say (it is there, the read
 * has not answered, or this DAEX process does not download it, as in a source
 * checkout where it comes from `node_modules`).
 */
export function toolNotice(
  handle: PinnedToolStatusHandle,
  label: string,
  where: string,
): ToolNotice | null {
  const { status, starting, download } = handle;
  const run = () => void download();
  if (starting) {
    return { tone: "info", title: `Downloading ${label}…`, detail: `Starting the download for ${where}.`, progress: null, busy: true, action: null };
  }
  if (!status || status.state === "ready") return null;
  switch (status.state) {
    case "downloading": {
      const percent = downloadPercent(status);
      const detail = percent != null && status.totalBytes && status.receivedBytes != null
        ? `${percent}% · ${megabytes(status.receivedBytes)} of ${megabytes(status.totalBytes)}. Its models show here when it finishes.`
        : `For ${where}. Its models show here when it finishes.`;
      return { tone: "info", title: `Downloading ${label}…`, detail, progress: percent, busy: true, action: null };
    }
    case "failed":
      return {
        tone: "error",
        title: `Couldn't download ${label}`,
        detail: status.failureReason ? `${capitalized(status.failureReason)}.` : status.message ?? "The download stopped.",
        progress: null,
        busy: false,
        action: { label: "Retry", run },
      };
    case "unavailable":
      return { tone: "neutral", title: `${capitalized(label)} is not available on ${where}`, detail: status.message ?? "", progress: null, busy: false, action: null };
    case "missing":
      if (!status.fetchAllowed) return null;
      return {
        tone: "info",
        title: `${capitalized(label)} isn't downloaded on ${where} yet`,
        detail: `${BRAND.NAME} downloads it once, then lists its models here.`,
        progress: null,
        busy: false,
        action: { label: `Download ${label}`, run },
      };
  }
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
 * once on mount, and every second only while a download runs.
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
  });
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
    </div>
  );
}
