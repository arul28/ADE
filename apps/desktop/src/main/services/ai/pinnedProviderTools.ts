/**
 * What every provider runtime, probe and status row says when ADE's pinned copy
 * of the provider's tool is not on this machine.
 *
 * ADE never runs a provider CLI the user installed: each provider resolves only
 * ADE's own copy (resolvers in this directory), and when there is none the
 * reason is one of the tools cache's states (`getPinnedToolStatus`). This
 * module turns those states into the one sentence every surface shows, and
 * gives runtime starts one way to wait for a download and fail clearly.
 *
 *   await awaitPinnedToolDownload("qwen");                // start or join the download
 *   const resolved = resolveAcpExecutable("qwen");        // then resolve
 *   if (resolved.source === "fallback-command") throw pinnedToolNotReadyError("qwen");
 *
 * Everything acts on the tools cache of the process it runs in, so it must run
 * in the brain that owns the chat or lane: a remote chat downloads on its own
 * machine.
 */
import {
  pinnedToolDownload,
  pinnedToolFetchAllowed,
  registerDeletedPinFallback,
  retryPinnedToolDownload,
  warnPinnedToolFetch,
} from "../../../../../ade-cli/src/services/tools/onDemand";
import { MUSE_TOOL_NAME } from "../../../../../ade-cli/src/services/tools/muse";
import {
  getPinnedToolStatus,
  resolvePinnedTool,
  type PinnedToolState,
  type PinnedToolStatus,
} from "../../../../../ade-cli/src/services/tools/pinnedTool";
import type { ToolErrorKind } from "../../../../../ade-cli/src/services/tools/errors";
import { markExpected } from "../../../shared/expectedError";
import { ACP_PROVIDER_IDS, ACP_PROVIDER_METADATA, type AcpProviderId } from "../../../shared/acpProviderMetadata";
import type { MuseBinaryStatus } from "../../../shared/museBinary";
import type { PinnedProviderToolStatus } from "../../../shared/types/config";
import { PINNED_PROVIDER_TOOLS } from "../../../shared/pinnedToolSpawnEnv";
import { reportedClaudeCodeVersion } from "./claudeCodeInit";
import { claudeFallForwardStatusLine } from "./claudeFallForward";
import { codexFallForwardStatusLine } from "./codexFallForward";
import { museFallForwardStatusLine } from "./museFallForward";
import { getMuseBinaryStatus, startMuseBinaryFetch } from "./museExecutable";
import { devinDeletedPinFallback } from "./devinFallForward";
import { BRAND } from "../../../shared/brand";

// Every tracked download of Devin (a chat, a CLI, a launch's prefetch, a
// Retry) reaches this; when Devin's host no longer has the pinned build, its
// current build stands in (devinFallForward.ts).
registerDeletedPinFallback("devin", (failure, context) => devinDeletedPinFallback(failure, context));

/** The pinned tool behind a provider id, or null for a provider ADE pins nothing for. */
export function pinnedToolForProvider(provider: string): { tool: string; label: string } | null {
  const fixed = PINNED_PROVIDER_TOOLS[provider];
  if (fixed) return fixed;
  if ((ACP_PROVIDER_IDS as readonly string[]).includes(provider)) {
    // ACP tools are named after the provider; Antigravity and later ACP
    // providers get a row here the moment they join ACP_PROVIDER_IDS.
    return { tool: provider, label: ACP_PROVIDER_METADATA[provider as AcpProviderId].label };
  }
  return null;
}

/**
 * The pinned tools a chat or a CLI of `provider` runs on this machine: a
 * chat's runtime (`pinnedToolForProvider`; Copilot's is `copilot`), a CLI's
 * terminal tools (`copilot-cli`; Pi's CLI also needs `node`). A Cursor chat
 * runs the Cursor SDK that ships with ADE, so it needs none; only Cursor's
 * terminal runs `cursor-cli`. For a CLI, `provider` is the launch profile,
 * which is the provider id (a shell needs none).
 */
export function pinnedToolsForLaunch(kind: "chat" | "cli", provider: string): string[] {
  if (kind === "cli") return PINNED_PROVIDER_TOOLS[provider]?.terminal?.tools.map(({ tool }) => tool) ?? [];
  if (provider === "cursor") return [];
  const pinned = pinnedToolForProvider(provider);
  return pinned ? [pinned.tool] : [];
}

/**
 * Starts (or joins) the downloads of what a chat or a CLI of `provider` is
 * about to run here, and returns at once with the tools now downloading. For
 * a launch that knows its agent before the lane exists (an ADE Cloud
 * computer's server launch, `cloudBootLaunch.ts`), so the download runs while
 * the repository clones and the lane sets up instead of inside the first
 * turn. The chat's own start then joins it (`pinnedToolDownload`, and
 * `ensureMuseBinary` for Muse). `pinnedToolDownload` records the use, as
 * that start would. Nothing when the tool is on disk or downloads are off
 * here. Never throws.
 */
export function startPinnedToolsForLaunch(kind: "chat" | "cli", provider: string): string[] {
  const started: string[] = [];
  for (const tool of pinnedToolsForLaunch(kind, provider)) {
    try {
      if (tool === MUSE_TOOL_NAME) {
        // Muse's chat and CLI wait on Muse's own fetch, so the download goes there.
        if (pinnedToolFetchAllowed(tool) && startMuseBinaryFetch().state === "downloading") started.push(tool);
        continue;
      }
      // Never awaited: onDemand.ts logs the outcome and keeps a failure for the status.
      if (pinnedToolDownload(tool)) started.push(tool);
    } catch (error) {
      // A broken manifest or cache read: the chat's start downloads it, or says why not.
      warnPinnedToolFetch("tools.launch_prefetch_failed", {
        tool,
        kind,
        provider,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return started;
}

function hostTarget(): string {
  return `${process.platform}-${process.arch}`;
}

function capitalized(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const ERROR_KIND_WORDS: Readonly<Partial<Record<ToolErrorKind, string>>> = {
  network: "the download failed",
  integrity: `the download did not match ${BRAND.NAME}'s checksum`,
  "disk-space": "not enough free disk space",
  extract: "the download could not be unpacked",
  "lock-timeout": "the install lock was never released",
  filesystem: "it could not be written to disk",
};

/**
 * The step after a failed download, on every surface: the phone, the web, a
 * terminal and Settings all have a way to try again, and the on-demand
 * download holds back a retry for two minutes after a failure. Never a
 * Settings page: the machine can be one the person cannot open (a DAEX Cloud
 * computer seen from the phone).
 */
const FAILED_DOWNLOAD_HINT = "Try again in a couple of minutes.";
/** The same step on a chat's card, which carries Download/Retry for the chat's machine. */
const FAILED_DOWNLOAD_CHAT_HINT = "Use Retry on this card, or send your message again in a couple of minutes.";

/** `message` with a failed download's step worded for a chat card; any other text unchanged. */
export function pinnedToolChatErrorMessage(message: string): string {
  return /\bCouldn't download .+?: /.test(message) && message.endsWith(FAILED_DOWNLOAD_HINT)
    ? `${message.slice(0, -FAILED_DOWNLOAD_HINT.length)}${FAILED_DOWNLOAD_CHAT_HINT}`
    : message;
}

function failureReason(errorKind: string | null): string {
  return (errorKind && ERROR_KIND_WORDS[errorKind as ToolErrorKind]) ?? errorKind ?? "unknown error";
}

/** A wait on the install lock that timed out while a live process on this machine still held it. */
export function isLiveLockTimeout(status: PinnedToolStatus): boolean {
  return status.errorKind === "lock-timeout" && status.lockHolderLive === true;
}

/**
 * The sentence for a tool that is not ready, or null when it is. Downloading,
 * failed (with the typed kind and a retry hint), not available for this
 * machine's platform, or not downloaded yet.
 */
export function pinnedToolBlocker(label: string, status: PinnedToolStatus): string | null {
  switch (status.state) {
    case "ready":
      return null;
    case "downloading":
      return `${BRAND.NAME} is downloading ${label} for this machine. Chats with it start when it finishes.`;
    case "failed":
      // The install lock outlived this process's wait and names a process on
      // this machine that is still running: another ADE is still installing
      // the same copy, and its result is what this process uses once it
      // lands. Nothing here failed. A lock with no live holder is a real
      // failure and keeps the generic message.
      if (isLiveLockTimeout(status)) {
        return `Another ${BRAND.NAME} on this machine is still installing ${label}. Try again when it finishes.`;
      }
      return `Couldn't download ${label}: ${failureReason(status.errorKind)}. ${FAILED_DOWNLOAD_HINT}`;
    case "unavailable":
      return status.errorKind === "unsupported-target"
        ? `${capitalized(label)} is not available on this machine (${hostTarget()}).`
        : `This ${BRAND.NAME} build has no pinned ${label}.`;
    case "missing":
      return status.fetchAllowed
        ? `${BRAND.NAME} has not downloaded ${label} for this machine yet. It downloads the first time this machine uses it.`
        : `${BRAND.NAME} has not downloaded ${label} for this machine, and downloads are turned off in this ${BRAND.NAME} process.`;
  }
}

/** Where `tool` stands, as a state and the sentence for it. Never throws. */
export function pinnedToolState(tool: string, label: string): { state: PinnedToolState; status: PinnedToolStatus; blocker: string | null } {
  const status = getPinnedToolStatus(tool);
  return { state: status.state, status, blocker: pinnedToolBlocker(label, status) };
}

/**
 * Presence of a provider's runtime for a status row: installed when its
 * resolver found ADE's copy (`resolvedPath`), else the tools cache's reason.
 * The resolver is the authority because it also knows the dev/test override
 * and a source checkout's `node_modules` copy, which the cache does not.
 */
export function pinnedToolPresence(
  tool: string,
  label: string,
  resolvedPath: string | null,
): { installed: boolean; path: string | null; state: PinnedToolState; blocker: string | null; fetchAllowed: boolean } {
  if (resolvedPath) return { installed: true, path: resolvedPath, state: "ready", blocker: null, fetchAllowed: true };
  const { state, blocker, status } = pinnedToolState(tool, label);
  // The cache can hold a copy the resolver refused (e.g. not executable);
  // that is not a ready runtime.
  return { installed: false, path: null, state: state === "ready" ? "missing" : state, blocker, fetchAllowed: status.fetchAllowed };
}

/** How to run ADE's pinned Cursor CLI: an entry plus the arguments before the CLI's own. */
export type PinnedCursorAgentCli = { command: string; leadingArgs: string[]; env: Record<string, string> };

/**
 * ADE's pinned Cursor CLI (`cursor-cli`): Cursor's own bundled Node running
 * `index.js`, exactly as its `cursor-agent` launcher does (`--use-system-ca`
 * on POSIX, `CURSOR_INVOKED_AS`), with its self-update off. Null when it is
 * not on this machine. Never a `cursor-agent` from the PATH, never a download.
 */
export function resolvePinnedCursorAgentCli(platform: NodeJS.Platform = process.platform): PinnedCursorAgentCli | null {
  const pinned = resolvePinnedTool(PINNED_PROVIDER_TOOLS.cursor.tool, { platform });
  const script = pinned?.files.script;
  if (!pinned || !script) return null;
  return {
    command: pinned.entryPath,
    leadingArgs: [...(platform === "win32" ? [] : ["--use-system-ca"]), script, "--disable-auto-update"],
    env: { CURSOR_INVOKED_AS: "cursor-agent" },
  };
}

/** Thrown by a runtime start whose pinned tool is not on this machine. */
export class PinnedToolNotReadyError extends Error {
  readonly tool: string;
  readonly state: PinnedToolState;
  readonly errorKind: ToolErrorKind | null;
  /** A failed download's HTTP status, when the server answered one. */
  readonly httpStatus: number | null;

  constructor(tool: string, label: string, status: PinnedToolStatus) {
    // The download's own error goes along as the cause, so a report shows
    // what failed (an HTTP status, a DNS miss), not only "the download failed".
    super(
      pinnedToolBlocker(label, status) ?? `${BRAND.NAME} could not start ${label} on this machine.`,
      status.state === "failed" && status.error ? { cause: new Error(status.error) } : undefined,
    );
    this.name = "PinnedToolNotReadyError";
    this.tool = tool;
    this.state = status.state;
    this.errorKind = status.errorKind;
    const httpStatus = /\bHTTP (\d{3})\b/.exec(status.error ?? "")?.[1];
    this.httpStatus = httpStatus ? Number(httpStatus) : null;
    // Not downloaded yet, still downloading (here, or by another ADE holding
    // the install lock), or not built for this machine's platform: the
    // machine's state, which the message names. A failed
    // download, a build with no pin for the tool (a broken manifest) and a
    // "ready" tool that could not start stay issues: those are ADE's.
    const machineState = status.state === "missing"
      || status.state === "downloading"
      || (status.state === "failed" && isLiveLockTimeout(status))
      || (status.state === "unavailable" && status.errorKind === "unsupported-target");
    if (machineState) {
      markExpected(this, "environment");
    } else if (status.state === "failed" && status.errorKind === "network" && this.httpStatus === null) {
      // No answer from the download server (offline, DNS, a cut or slow
      // connection): this machine's network, a log and not an issue. A server
      // that answered with a status (a missing file) stays an issue.
      markExpected(this, "network");
    }
  }
}

/** The error for a runtime start that found no copy of `tool`. */
export function pinnedToolNotReadyError(tool: string, label: string): PinnedToolNotReadyError {
  return new PinnedToolNotReadyError(tool, label, getPinnedToolStatus(tool));
}

/**
 * ADE's pinned copy of a provider's tool, for a process that is about to run
 * it: waits for its download when this machine has not fetched it yet, and
 * throws the download state (downloading, failed, not available here) when
 * there is still none. Never a CLI the user installed.
 */
export async function requirePinnedProviderExecutable<T extends { path: string; source: string }>(
  provider: string,
  resolve: () => T,
): Promise<T> {
  const tool = pinnedToolForProvider(provider);
  if (tool) await awaitPinnedToolDownload(tool.tool);
  return requireInstalledPinnedProviderExecutable(provider, resolve);
}

/**
 * The same, for a read that only reports (a usage or limits poll): runs ADE's
 * copy when it is already here and never downloads it. A miss throws the
 * download state, which the read reports as "not downloaded yet".
 */
export function requireInstalledPinnedProviderExecutable<T extends { path: string; source: string }>(
  provider: string,
  resolve: () => T,
): T {
  const resolved = resolve();
  if (resolved.source === "fallback-command" || !resolved.path) {
    const tool = pinnedToolForProvider(provider);
    throw tool ? pinnedToolNotReadyError(tool.tool, tool.label) : new Error(`${BRAND.NAME} has no ${provider} runtime on this machine.`);
  }
  return resolved;
}

/**
 * Wait for the download of `tool` when this machine has not fetched it yet.
 * Resolves at once (no await) when it is on disk or nothing would download;
 * `onStart` runs only when a download is actually awaited. Never rejects: the
 * caller resolves afterwards and reports a miss with {@link pinnedToolNotReadyError}.
 */
async function awaitPinnedToolDownload(tool: string, onStart?: () => void): Promise<void> {
  const pending = pinnedToolDownload(tool);
  if (!pending) return;
  onStart?.();
  await pending;
}

/**
 * Muse keeps its own fetch tracker (`ensureMuseBinary`, older than the tools
 * cache's on-demand downloads), so its row reads that tracker, not the cache's.
 */
function museToolStatus(status: MuseBinaryStatus): PinnedProviderToolStatus {
  const state: PinnedProviderToolStatus["state"] = status.state === "installed"
    ? "ready"
    : status.state === "unsupported"
      ? "unavailable"
      : status.state;
  const label = "Muse";
  const message = state === "ready"
    ? null
    : state === "downloading"
      ? `${BRAND.NAME} is downloading ${label} for this machine. Chats with it start when it finishes.`
      : state === "failed"
        ? `Couldn't download ${label}: ${failureReason(status.errorKind)}. ${FAILED_DOWNLOAD_HINT}`
        : state === "unavailable"
          ? `${label} is not available on this machine (${hostTarget()}).`
          : `${BRAND.NAME} has not downloaded ${label} for this machine yet. It downloads the first time this machine uses it.`;
  return {
    provider: "muse",
    tool: "muse",
    label,
    state,
    version: status.pinnedVersion,
    runningVersion: state === "ready" ? status.pinnedVersion : null,
    downloading: state === "downloading",
    receivedBytes: status.receivedBytes,
    totalBytes: status.totalBytes,
    errorKind: status.errorKind,
    failureReason: state === "failed" ? failureReason(status.errorKind) : null,
    message,
    fetchAllowed: state !== "unavailable",
    // An untested build ADE moved to, or Meta's floor this ADE cannot meet.
    notice: museFallForwardStatusLine(),
  };
}

/**
 * The version the Copilot runtime last reported when its SDK worker started
 * (`getStatus`). The `copilot` pin is the version of the SDK platform package
 * that ships the runtime (2.0.4), not of the runtime (1.0.117), so a status row
 * names this one, as Claude's names the Claude Code version its init reports.
 */
let reportedCopilotRuntimeVersion: string | null = null;

export function noteCopilotRuntimeStatus(status: unknown): void {
  const version = status && typeof status === "object" ? (status as { version?: unknown }).version : null;
  if (typeof version === "string" && version.trim()) reportedCopilotRuntimeVersion = version.trim();
}

export function copilotRuntimeVersion(): string | null {
  return reportedCopilotRuntimeVersion;
}

/** Tools whose pin is their SDK platform package's version, and the version their runtime reports. */
const SDK_PAIRED_RUNTIME_VERSION: Record<string, () => string | null> = {
  "claude-code": reportedClaudeCodeVersion,
  copilot: copilotRuntimeVersion,
};

function requireProviderTool(provider: string): { tool: string; label: string } {
  const pinned = pinnedToolForProvider(provider);
  if (!pinned) throw new Error(`${BRAND.NAME} pins no tool for provider '${provider}'.`);
  return pinned;
}

/**
 * Where ADE's copy of a provider's tool stands on THIS machine, for a
 * Settings row or a chat card (the `ai.pinnedToolStatus` action). No spawn,
 * no network. Throws for a provider ADE pins nothing for.
 */
export function getPinnedProviderToolStatus(provider: string): PinnedProviderToolStatus {
  if (provider === "muse") return museToolStatus(getMuseBinaryStatus());
  const pinned = requireProviderTool(provider);
  const status = getPinnedToolStatus(pinned.tool);
  const runtimeVersion = SDK_PAIRED_RUNTIME_VERSION[pinned.tool];
  return {
    provider,
    tool: pinned.tool,
    label: pinned.label,
    state: status.state,
    version: status.version,
    runningVersion: status.runningVersion,
    ...(runtimeVersion ? { pinIsSdk: true, runtimeVersion: runtimeVersion() } : {}),
    downloading: status.downloading,
    receivedBytes: status.receivedBytes,
    totalBytes: status.totalBytes,
    errorKind: status.errorKind,
    failureReason: status.state === "failed" ? failureReason(status.errorKind) : null,
    message: pinnedToolBlocker(pinned.label, status),
    fetchAllowed: status.fetchAllowed,
    // Claude Code and Codex are the tools ADE may move past their pin on its own (Muse: museToolStatus).
    ...(pinned.tool === "claude-code" ? { notice: claudeFallForwardStatusLine() } : {}),
    ...(pinned.tool === "codex" ? { notice: codexFallForwardStatusLine() } : {}),
  };
}

/**
 * The user's Download/Retry for a provider's tool on THIS machine (the
 * `ai.pinnedToolDownload` action): starts or joins the download, ignoring the
 * automatic retry backoff, and returns at once with the new status. A
 * download is hundreds of MB, so a remote caller must not hold its action
 * open for it; callers poll `ai.pinnedToolStatus` while `downloading`.
 */
export function startPinnedProviderToolDownload(provider: string): PinnedProviderToolStatus {
  if (provider === "muse") return museToolStatus(startMuseBinaryFetch());
  const pinned = requireProviderTool(provider);
  // Resolves to the ToolError (recorded for the status) or null; never rejects.
  void retryPinnedToolDownload(pinned.tool);
  return getPinnedProviderToolStatus(provider);
}
