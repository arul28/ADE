import path from "node:path";
import type {
  MachineMemoryHogs,
  MachineMemoryPressure,
  MemoryHogCategory,
  MemoryHogGroup,
  StopProcessGroupArgs,
  StopProcessGroupResult,
} from "../../../shared/types/machineStats";
import { memoryHogBytes } from "../../../shared/types/machineStats";
import { BRAND } from "../../../shared/brand";
import { resolveTrustedWindowsTool } from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import { windowsPowerShellCommand } from "../shared/processExecution";
import { runHostTool } from "./hostMemorySignals";
import { classifyProcessCommand } from "./processGroups";

/*
 * What is using this machine's memory, by app, and a Close for the ones a
 * person may close (`machine_stats.listMemoryHogs`, `stopProcessGroup`).
 *
 * The rule this module keeps: DAEX never closes anything on its own, and
 * never offers to close the operating system, security software, remote
 * access (the way back into a machine its owner is away from), WSL, Docker,
 * another user's processes, or DAEX itself with the chats and terminals it
 * runs. Every stop lists the processes again and checks the group here, on
 * the machine: a renderer's word that a group can stop is not enough.
 *
 * Privacy: process names and command lines are read here to sort and name
 * groups, and leave only in the answer to the machine's owner over the
 * authenticated `machine_stats.*` actions. Logs carry counts and categories,
 * never a name: a warn or info line can reach Sentry (`logBridge.ts`).
 *
 * Cost: one listing per call (two `ps` on macOS and Linux, one PowerShell CIM
 * read on Windows), only when a person opens the list or presses Close.
 */

export type ListedProcess = {
  pid: number;
  ppid: number;
  /** POSIX uid; null on Windows. */
  uid: number | null;
  /** Windows session; null elsewhere. */
  sessionId: number | null;
  /**
   * The executable's path where known (macOS `comm`, Windows `ExecutablePath`,
   * Linux the command's first word when it names the same program), else its name.
   */
  exePath: string;
  /** The whole command line ("" when unreadable). */
  command: string;
  memoryBytes: number;
  /** Windows: the private commit. */
  commitBytes: number | null;
};

type Classified = { category: MemoryHogCategory; appKey: string; displayName: string; cannotStopReason: string | null };

export type ProcessHogGroup = MemoryHogGroup & { pids: number[]; processes: ListedProcess[] };

export type ProcessContext = {
  platform: NodeJS.Platform;
  selfPid: number;
  /** POSIX: the brain's uid. */
  selfUid: number | null;
};

const REASON = {
  system: "Part of the operating system.",
  otherUser: "Runs as the system or another user, not you.",
  security: "Security software. Closing it is not offered.",
  remoteAccess: "Remote access to this computer may depend on it.",
  daex: `${BRAND.NAME} and the chats and terminals it runs here. Stop those from their own chat or terminal.`,
  wsl: "WSL and its Linux processes. Run `wsl --shutdown` when nothing needs them.",
  docker: "Quit Docker from its own menu, so its containers stop cleanly.",
  emulator: `Android emulators. Stop them from ${BRAND.NAME}'s device panel.`,
  simulator: "iOS simulators. Shut them down from Simulator or the device panel.",
} as const;

/* ---------- names (lowercase, without `.exe`) ---------- */

const SYSTEM_NAMES = new Set([
  // Windows
  "system", "registry", "idle", "system idle process", "memory compression", "secure system", "smss", "csrss", "wininit",
  "winlogon", "services", "lsass", "lsaiso", "svchost", "dwm", "explorer", "fontdrvhost", "sihost", "ctfmon", "spoolsv",
  "audiodg", "conhost", "taskhostw", "runtimebroker", "startmenuexperiencehost", "shellexperiencehost", "textinputhost",
  "searchhost", "searchindexer", "searchapp", "lockapp", "wudfhost", "dllhost", "wmiprvse", "dashost", "applicationframehost",
  "sgrmbroker", "unsecapp", "wlanext", "taskmgr", "securityhealthservice", "securityhealthsystray", "smartscreen",
  // macOS
  "kernel_task", "launchd", "windowserver", "loginwindow", "logd", "notifyd", "configd", "opendirectoryd", "securityd",
  "trustd", "syspolicyd", "distnoted", "cfprefsd", "coreservicesd", "coreaudiod", "hidd", "powerd", "mds", "mds_stores",
  "mdworker", "mdworker_shared", "fseventsd", "diskarbitrationd", "systemstats", "finder", "dock", "systemuiserver",
  "controlcenter", "notificationcenter", "usernoted", "sharingd", "bluetoothd", "airportd", "watchdogd", "softwareupdated",
  "backupd", "kextd", "amfid", "endpointsecurityd", "spotlight",
  // Linux
  "init", "systemd", "kthreadd", "systemd-journald", "systemd-logind", "systemd-udevd", "systemd-resolved", "systemd-networkd",
  "systemd-oomd", "systemd-timesyncd", "dbus-daemon", "dbus-broker", "polkitd", "networkmanager", "wpa_supplicant", "xorg",
  "xwayland", "gnome-shell", "gnome-session-binary", "kwin_x11", "kwin_wayland", "plasmashell", "ksmserver", "gdm",
  "gdm-session-worker", "sddm", "lightdm", "pulseaudio", "pipewire", "pipewire-pulse", "wireplumber", "rsyslogd", "cron",
  "crond", "atd", "auditd", "snapd", "udisksd", "upowerd", "accounts-daemon", "agetty", "login",
]);

const REMOTE_ACCESS_NAMES = new Set([
  "sshd", "ssh-agent", "screensharingd", "remotedesktopagent", "rdpclip", "remoting_host", "cloudflared",
  // NoMachine's daemon and AnyConnect's agent: too short to match by prefix.
  "nxd", "vpnagentd", "krfb",
]);

/**
 * Remote access and VPN families, by name prefix: each vendor ships several
 * daemons, helpers and a tray app, and any of them can be the way back in.
 */
const REMOTE_ACCESS_PREFIXES = [
  "tailscale", "anydesk", "teamviewer", "rustdesk", "parsec", "zerotier", "chrome remote desktop", "chrome-remote-desktop",
  // VNC and RDP servers.
  "vncserver", "vncagent", "realvnc", "x11vnc", "wayvnc", "xrdp", "gnome-remote-desktop", "vino-server",
  // NoMachine, Jump Desktop, Splashtop, ScreenConnect / ConnectWise, LogMeIn, Sunshine.
  "nxserver", "nxnode", "nomachine", "jumpdesktop", "jump desktop", "jumpconnect", "jump connect", "srstreamer",
  "splashtop", "screenconnect", "connectwise", "logmein", "lmiguardian", "sunshine",
  // VPNs and tunnels.
  "wireguard", "openvpn", "vpnagent", "cisco anyconnect", "cisco secure client", "ngrok",
];

/**
 * Linux desktop-session daemons a person never started and cannot do
 * without (settings, keyring, portals, audio, the session bus), by name
 * prefix. `ps` cuts names at 15 characters, so prefixes, not whole names.
 */
const LINUX_SESSION_PREFIXES = [
  "gsd-", "gnome-keyring", "xdg-desktop-portal", "xdg-document-portal", "xdg-permission-store", "gvfsd", "gvfs-",
  "at-spi", "ibus-", "evolution-", "tracker-miner-", "kded", "baloo_file", "pipewire", "wireplumber", "pulseaudio",
  "dbus-daemon", "dbus-broker",
];

/**
 * Firefox names its child processes on Linux (`comm`), so each kind would be
 * a row of its own. Lowercase, as `ps` cuts them.
 */
const FIREFOX_CHILD_NAMES = new Set([
  "isolated web co", "web content", "privileged cont", "webextensions", "rdd process", "socket process", "utility process",
  "isolated servic", "file:// content", "gpu process", "forked child",
]);

const SECURITY_PREFIXES = [
  "msmpeng", "mssense", "nissrv", "mpdefender", "csfalcon", "falcon", "sentinel", "sophos", "cbdefense", "carbonblack",
  "cylance", "mcafee", "norton", "avast", "kaspersky", "bitdefender", "bdservicehost", "ekrn", "malwarebytes", "mbam",
  "xprotect", "jamf", "santa", "little snitch", "littlesnitch", "lulu", "osquery", "wazuh", "elastic-agent", "crowdstrike",
  "zscaler", "netskope", "pangps", "globalprotect",
];

const WSL_NAMES = new Set(["vmmem", "vmmemwsl", "vmwp", "vmcompute", "wslservice", "wsl", "wslhost", "wslrelay", "hvhost", "vmms"]);

const DOCKER_NAMES = new Set([
  "docker", "dockerd", "containerd", "com.docker.backend", "com.docker.build", "com.docker.vpnkit", "com.docker.virtualization",
  "docker desktop", "vpnkit", "orbstack", "orbstack helper", "colima", "limactl", "podman", "com.apple.virtualization.virtualmachine",
]);

/** DAEX's own executables by name, beside `classifyProcessCommand`'s brain and desktop matches. */
const DAEX_NAMES = new Set(["ade", "daex", "ade-alpha", "daex-alpha", "tini", "agent37", "ade-desktop-driver", "daex-desktop-driver"]);
const DAEX_APP = /[/\\](?:ADE|DAEX)(?: Alpha)?\.app[/\\]|[/\\](?:ADE|DAEX)(?: Alpha)?\.exe\b/i;

const DEV_TOOL_KEYS = new Set([
  "node", "bun", "deno", "python", "java", "ruby", "go", "gopls", "cargo", "rustc", "rust-analyzer", "vscode", "cursor",
  "windsurf", "zed", "idea", "webstorm", "pycharm", "android studio", "xcode", "sourcekit-lsp", "sourcekitservice", "clangd",
  "esbuild", "msbuild", "devenv", "dotnet", "php", "perl", "postgres", "mysqld", "redis-server", "mongod", "beam.smp", "gradle",
]);

const KEY_ALIASES: Record<string, string> = {
  "google chrome": "chrome",
  "google-chrome": "chrome",
  "google-chrome-stable": "chrome",
  "chromium-browser": "chromium",
  msedge: "edge",
  "microsoft edge": "edge",
  "firefox-bin": "firefox",
  "firefox-esr": "firefox",
  "brave browser": "brave",
  "brave-browser": "brave",
  code: "vscode",
  "visual studio code": "vscode",
  "code - insiders": "vscode",
  "ms-teams": "teams",
  "microsoft teams": "teams",
  idea64: "idea",
  webstorm64: "webstorm",
  pycharm64: "pycharm",
  studio: "android studio",
  studio64: "android studio",
  nodejs: "node",
};

const DISPLAY_NAMES: Record<string, string> = {
  chrome: "Chrome",
  chromium: "Chromium",
  edge: "Microsoft Edge",
  firefox: "Firefox",
  brave: "Brave",
  safari: "Safari",
  arc: "Arc",
  node: "Node.js",
  bun: "Bun",
  deno: "Deno",
  python: "Python",
  java: "Java",
  vscode: "VS Code",
  cursor: "Cursor",
  slack: "Slack",
  discord: "Discord",
  teams: "Microsoft Teams",
  "android studio": "Android Studio",
};

const MAC_SYSTEM_PATH = /^\/(?:System\/Library|usr\/libexec|usr\/sbin|sbin|Library\/Apple)\//;
const LINUX_SYSTEM_PATH = /^\/(?:usr\/lib\/systemd|lib\/systemd|usr\/libexec|usr\/sbin|sbin)\//;

function baseName(file: string): string {
  return path.posix.basename(file.replace(/\\/g, "/")).replace(/\.exe$/i, "");
}

/** The app a process belongs to, by the name a person knows it by. */
export function appNameOf(proc: Pick<ListedProcess, "exePath" | "command">, platform: NodeJS.Platform): string {
  if (platform === "darwin") {
    // Helpers live inside the app's own bundle: the outermost `.app` names it.
    const bundle = /\/([^/]+)\.app\//.exec(proc.exePath) ?? /\/([^/]+)\.app\//.exec(proc.command);
    if (bundle) return bundle[1]!;
  }
  let name = baseName(proc.exePath);
  // Firefox's named children belong to Firefox, not a row each.
  if (platform === "linux" && FIREFOX_CHILD_NAMES.has(name.toLowerCase()) && /firefox/i.test(proc.command)) return "firefox";
  if (platform === "linux" && name.length === 15) {
    // `comm` is cut at 15 characters; the command's own first word is whole.
    const first = baseName(proc.command.trim().split(/\s+/)[0] ?? "");
    if (first.toLowerCase().startsWith(name.toLowerCase())) name = first;
  }
  return name;
}

/** The group key part for an app name: lowercase, with known aliases folded together. Pure. */
export function appKeyOf(name: string): string {
  const lower = name.trim().toLowerCase().replace(/\.exe$/, "");
  if (/^python[\d.]*w?$/.test(lower)) return "python";
  return KEY_ALIASES[lower] ?? lower;
}

function displayNameOf(key: string, raw: string): string {
  const known = DISPLAY_NAMES[key];
  if (known) return known;
  const trimmed = raw.trim() || key;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/**
 * A DAEX process: `brain` for the runtime (whose children are the chats and
 * terminals it runs), `app` for the desktop app. The app's children are not
 * DAEX's: on Windows a browser a link opened is the app's child.
 */
function daexKindOf(proc: ListedProcess, exe: string): "brain" | "app" | null {
  const group = classifyProcessCommand(proc.command || proc.exePath);
  if (group === "installed_brain" || group === "dev_brain" || DAEX_NAMES.has(exe)) return "brain";
  if (group === "desktop" || DAEX_APP.test(proc.exePath) || DAEX_APP.test(proc.command)) return "app";
  return null;
}

/**
 * The processes DAEX must never close: the brain, its parents, every DAEX
 * process, and everything a brain started (the chats and terminals it runs).
 * Pure over a listing.
 */
export function daexProcessSet(processes: readonly ListedProcess[], selfPid: number): Set<number> {
  const byPid = new Map(processes.map((proc) => [proc.pid, proc]));
  const protectedPids = new Set<number>([selfPid]);
  // The brain's parent chain.
  let cursor = byPid.get(selfPid);
  const seen = new Set<number>();
  while (cursor && cursor.ppid > 1 && !seen.has(cursor.ppid)) {
    seen.add(cursor.ppid);
    protectedPids.add(cursor.ppid);
    cursor = byPid.get(cursor.ppid);
  }
  const roots = new Set<number>([selfPid]);
  for (const proc of processes) {
    const kind = daexKindOf(proc, baseName(proc.exePath).toLowerCase());
    if (kind === "brain") roots.add(proc.pid);
    else if (kind === "app") protectedPids.add(proc.pid);
  }
  // Every descendant of the brain: the chats and terminals it runs.
  const verdict = new Map<number, boolean>();
  const descends = (pid: number): boolean => {
    const known = verdict.get(pid);
    if (known !== undefined) return known;
    const chain: number[] = [];
    let current: number | undefined = pid;
    let result = false;
    const guard = new Set<number>();
    while (current !== undefined && current > 1 && !guard.has(current)) {
      guard.add(current);
      if (roots.has(current)) {
        result = true;
        break;
      }
      const cached = verdict.get(current);
      if (cached !== undefined) {
        result = cached;
        break;
      }
      chain.push(current);
      current = byPid.get(current)?.ppid;
    }
    for (const entry of chain) verdict.set(entry, result);
    return result;
  };
  for (const proc of processes) {
    if (roots.has(proc.pid) || descends(proc.pid)) protectedPids.add(proc.pid);
  }
  return protectedPids;
}

/** Which group one process belongs to and whether a person may close it. Pure. */
export function classifyHogProcess(
  proc: ListedProcess,
  context: ProcessContext & { daexPids: ReadonlySet<number>; selfSessionId: number | null },
): Classified {
  const appName = appNameOf(proc, context.platform);
  const exe = baseName(proc.exePath).toLowerCase();
  const key = appKeyOf(appName);
  const display = displayNameOf(key, appName);
  const lowerName = appName.toLowerCase();
  const names = [exe, lowerName, key];
  const system = (reason: string, appKey = key): Classified => ({ category: "system", appKey, displayName: display, cannotStopReason: reason });

  if (context.daexPids.has(proc.pid)) {
    return { category: "daex", appKey: "daex", displayName: BRAND.NAME, cannotStopReason: REASON.daex };
  }
  if (proc.pid <= 4) return system(REASON.system);
  // Linux kernel threads: no command line of their own, shown in brackets.
  if (context.platform === "linux" && /^\[.*\]$/.test(proc.command.trim())) return system(REASON.system, "kernel");
  if (context.platform === "win32") {
    const own = context.selfSessionId !== null && context.selfSessionId !== 0
      ? proc.sessionId === context.selfSessionId
      : proc.sessionId !== null && proc.sessionId !== 0;
    if (!own) return system(REASON.otherUser);
  } else if (context.selfUid !== null && proc.uid !== null && proc.uid !== context.selfUid) {
    return system(REASON.otherUser);
  }
  if (names.some((name) => REMOTE_ACCESS_NAMES.has(name) || REMOTE_ACCESS_PREFIXES.some((prefix) => name.startsWith(prefix)))) {
    return system(REASON.remoteAccess);
  }
  if (names.some((name) => SECURITY_PREFIXES.some((prefix) => name.startsWith(prefix)))) return system(REASON.security);
  if (names.some((name) => SYSTEM_NAMES.has(name))) return system(REASON.system);
  if (context.platform === "darwin" && MAC_SYSTEM_PATH.test(proc.exePath)) return system(REASON.system);
  if (context.platform === "linux") {
    // The command's own first word too: a daemon that renamed itself still runs from its system path.
    if (LINUX_SYSTEM_PATH.test(proc.exePath) || LINUX_SYSTEM_PATH.test(proc.command.trim())) return system(REASON.system);
    if (names.some((name) => LINUX_SESSION_PREFIXES.some((prefix) => name.startsWith(prefix)))) return system(REASON.system);
  }
  if (context.platform === "win32" && /^[a-z]:\\windows\\/i.test(proc.exePath)) return system(REASON.system);
  if (names.some((name) => WSL_NAMES.has(name))) {
    return { category: "dev_tool", appKey: "wsl", displayName: "WSL", cannotStopReason: REASON.wsl };
  }
  if (names.some((name) => DOCKER_NAMES.has(name) || name.startsWith("containerd-shim") || name.startsWith("com.docker."))) {
    return { category: "dev_tool", appKey: "docker", displayName: "Docker", cannotStopReason: REASON.docker };
  }
  const deviceGroup = classifyProcessCommand(proc.command || proc.exePath);
  if (deviceGroup === "android_emulator") {
    return { category: "dev_tool", appKey: "android emulator", displayName: "Android emulators", cannotStopReason: REASON.emulator };
  }
  if (deviceGroup === "ios_simulator") {
    return { category: "dev_tool", appKey: "ios simulator", displayName: "iOS simulators", cannotStopReason: REASON.simulator };
  }
  return { category: DEV_TOOL_KEYS.has(key) ? "dev_tool" : "user_app", appKey: key, displayName: display, cannotStopReason: null };
}

/** Group key: one per category and app, so another user's copy of an app never joins yours. */
function groupKeyOf(classified: Classified): string {
  return classified.category === "daex" ? "daex" : `${classified.category}:${classified.appKey}`;
}

/** A listing grouped by app, biggest first. Pure. */
export function groupHogs(processes: readonly ListedProcess[], context: ProcessContext): ProcessHogGroup[] {
  const daexPids = daexProcessSet(processes, context.selfPid);
  const selfSessionId = processes.find((proc) => proc.pid === context.selfPid)?.sessionId ?? null;
  const groups = new Map<string, ProcessHogGroup>();
  for (const proc of processes) {
    const classified = classifyHogProcess(proc, { ...context, daexPids, selfSessionId });
    const key = groupKeyOf(classified);
    let group = groups.get(key);
    if (!group) {
      group = {
        groupKey: key,
        displayName: classified.displayName,
        processCount: 0,
        memoryBytes: 0,
        commitBytes: context.platform === "win32" ? 0 : null,
        category: classified.category,
        canStop: classified.cannotStopReason === null,
        cannotStopReason: classified.cannotStopReason,
        pids: [],
        processes: [],
      };
      groups.set(key, group);
    }
    group.processCount += 1;
    group.memoryBytes += proc.memoryBytes;
    if (group.commitBytes !== null) group.commitBytes += proc.commitBytes ?? 0;
    group.pids.push(proc.pid);
    group.processes.push(proc);
  }
  return [...groups.values()].sort((a, b) => memoryHogBytes(b) - memoryHogBytes(a) || a.groupKey.localeCompare(b.groupKey));
}

/* ---------- listing (the edge) ---------- */

/**
 * Linux `comm` is a bare name cut at 15 characters, so a system path test
 * never sees a path. The command's leading words name the executable when
 * they spell the same program: whole words are joined until the base name
 * matches `comm`, so a path with spaces in it still resolves. A process that
 * renamed itself (Firefox's children, `postgres: writer`) keeps its name.
 */
function executablePathOf(comm: string, command: string): string {
  if (comm.startsWith("/") || !command.startsWith("/")) return comm;
  const want = comm.toLowerCase();
  const words = command.split(" ");
  let candidate = "";
  for (let index = 0; index < Math.min(words.length, 8); index += 1) {
    candidate = index === 0 ? words[0]! : `${candidate} ${words[index]}`;
    const base = path.posix.basename(candidate).toLowerCase();
    if (base === want || (want.length === 15 && base.startsWith(want))) return candidate;
  }
  return comm;
}

/** `ps -axo pid=,ppid=,uid=,rss=,comm=` joined with `ps -axww -o pid=,args=` by pid. Pure. */
export function parsePosixProcessListing(statText: string, argsText: string): ListedProcess[] {
  const args = new Map<number, string>();
  for (const line of argsText.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s(.*)$/u.exec(line);
    if (match) args.set(Number(match[1]), match[2]!.trim());
  }
  const rows: ListedProcess[] = [];
  for (const line of statText.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/u.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = args.get(pid) ?? "";
    rows.push({
      pid,
      ppid: Number(match[2]),
      uid: Number(match[3]),
      sessionId: null,
      exePath: executablePathOf(match[5]!, command),
      command,
      memoryBytes: Number(match[4]) * 1024,
      commitBytes: null,
    });
  }
  return rows;
}

/** The Windows script's rows: pid, ppid, session, name, working set, private bytes, path, command line (tabs). Pure. */
export function parseWindowsProcessListing(text: string): ListedProcess[] {
  const rows: ListedProcess[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const [pid, ppid, session, name, workingSet, privateBytes, exePath, ...command] = line.split("\t");
    if (!pid || !/^\d+$/u.test(pid.trim())) continue;
    rows.push({
      pid: Number(pid),
      ppid: Number(ppid) || 0,
      uid: null,
      sessionId: /^\d+$/u.test((session ?? "").trim()) ? Number(session) : null,
      exePath: exePath?.trim() || name?.trim() || "",
      command: command.join("\t").trim(),
      memoryBytes: Number(workingSet) || 0,
      commitBytes: Number(privateBytes) || 0,
    });
  }
  return rows;
}

const WINDOWS_LISTING_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,SessionId,Name,WorkingSetSize,PrivatePageCount,ExecutablePath,CommandLine"
    + " | ForEach-Object { $c = \"$($_.CommandLine)\" -replace \"[`t`r`n]\", ' ';"
    + " \"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.SessionId)`t$($_.Name)`t$($_.WorkingSetSize)`t$($_.PrivatePageCount)`t$($_.ExecutablePath)`t$c\" }",
].join("; ");

export type MemoryHogDeps = {
  platform?: NodeJS.Platform;
  run?: (command: string, args: string[], timeoutMs: number) => Promise<string | null>;
  selfPid?: number;
  selfUid?: number | null;
  now?: () => number;
};

function contextOf(deps: MemoryHogDeps): ProcessContext & { run: NonNullable<MemoryHogDeps["run"]> } {
  return {
    platform: deps.platform ?? process.platform,
    selfPid: deps.selfPid ?? process.pid,
    selfUid: deps.selfUid !== undefined ? deps.selfUid : typeof process.getuid === "function" ? process.getuid() : null,
    run: deps.run ?? runHostTool,
  };
}

/** Every process on this machine, or null when the listing could not be read. Never throws. */
export async function listMachineProcesses(deps: MemoryHogDeps = {}): Promise<ListedProcess[] | null> {
  const { platform, run } = contextOf(deps);
  try {
    if (platform === "win32") {
      const text = await run(windowsPowerShellCommand(platform), ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LISTING_SCRIPT], 12_000);
      const rows = text ? parseWindowsProcessListing(text) : [];
      return rows.length ? rows : null;
    }
    const ps = platform === "darwin" ? "/bin/ps" : "ps";
    const [stat, args] = await Promise.all([
      run(ps, ["-axo", "pid=,ppid=,uid=,rss=,comm="], 5_000),
      run(ps, ["-axww", "-o", "pid=,args="], 5_000),
    ]);
    const rows = stat ? parsePosixProcessListing(stat, args ?? "") : [];
    return rows.length ? rows : null;
  } catch {
    return null;
  }
}

function publicGroup(group: ProcessHogGroup): MemoryHogGroup {
  const { pids: _pids, processes: _processes, ...rest } = group;
  return rest;
}

/** The biggest memory users on this machine, by app. Throws when the listing could not be read. */
export async function readMemoryHogs(options: { limit?: number } & MemoryHogDeps = {}): Promise<MachineMemoryHogs> {
  const context = contextOf(options);
  const processes = await listMachineProcesses(options);
  if (!processes) throw new Error("Couldn't list this machine's processes.");
  const limit = Math.max(1, Math.min(20, Math.floor(options.limit ?? 6)));
  return {
    at: (options.now ?? Date.now)(),
    platform: context.platform,
    groups: groupHogs(processes, context).slice(0, limit).map(publicGroup),
  };
}

/* ---------- Close ---------- */

export type StopProcessGroupDeps = MemoryHogDeps & {
  readPressure?: (options: { fresh?: boolean }) => Promise<MachineMemoryPressure>;
  /** POSIX signal (or signal 0 to test); throws as `process.kill` does. */
  kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  wait?: (ms: number) => Promise<void>;
  logger?: { info?: (event: string, data?: Record<string, unknown>) => void; warn?: (event: string, data?: Record<string, unknown>) => void };
  /** How long to wait for the processes to exit. */
  exitWaitMs?: number;
};

const EXIT_WAIT_MS = 2_000;
const EXIT_POLL_MS = 250;
/** PIDs per `taskkill` call, well inside the command-line limit. */
const TASKKILL_BATCH = 40;

function isAlive(pid: number, kill: NonNullable<StopProcessGroupDeps["kill"]>): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is just not ours to signal.
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export function parseStopProcessGroupArgs(args: unknown): StopProcessGroupArgs {
  const record = args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
  const groupKey = typeof record.groupKey === "string" ? record.groupKey.trim() : "";
  if (!groupKey || groupKey.length > 200) throw new Error("machine_stats.stopProcessGroup requires groupKey.");
  if (record.force !== undefined && typeof record.force !== "boolean") throw new Error("machine_stats.stopProcessGroup: force must be true or false.");
  return { groupKey, force: record.force === true };
}

/**
 * Closes one app's processes, after checking on this machine that the group
 * exists and may be closed. Graceful first: Windows `taskkill` without `/F`
 * (a close request to each window), SIGTERM to the group's top processes
 * elsewhere. `force` kills each listed process of the group (`taskkill /F
 * /PID`, SIGKILL), never its children outside the group. Waits about two
 * seconds, then answers what exited and the memory now.
 */
export async function stopProcessGroup(rawArgs: unknown, deps: StopProcessGroupDeps = {}): Promise<StopProcessGroupResult> {
  const { groupKey, force = false } = parseStopProcessGroupArgs(rawArgs);
  const context = contextOf(deps);
  const kill = deps.kill ?? ((pid: number, signal: NodeJS.Signals | 0) => { process.kill(pid, signal); });
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const readPressure = async (options: { fresh?: boolean }): Promise<MachineMemoryPressure | null> => {
    if (!deps.readPressure) return null;
    try {
      return await deps.readPressure(options);
    } catch (error) {
      // The reading only; never the app's name (this line can reach Sentry).
      deps.logger?.warn?.("machine_stats.memory_pressure_read_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };
  // Read before the listing, so the listing and its checks come right before
  // the signals: Windows reuses PIDs quickly, and a slow read in between
  // would leave room for one of the group's PIDs to name another process.
  const memoryBefore = await readPressure({});
  const processes = await listMachineProcesses(deps);
  if (!processes) throw new Error("Couldn't list this machine's processes.");
  const group = groupHogs(processes, context).find((entry) => entry.groupKey === groupKey);
  if (!group) {
    return {
      groupKey, displayName: "", force, notFound: true, stoppedCount: 0, remainingCount: 0, stillRunning: false,
      freedBytesEstimate: 0, memoryBefore, memoryAfter: memoryBefore,
    };
  }
  if (!group.canStop) throw new Error(group.cannotStopReason ?? `${BRAND.NAME} doesn't close this.`);
  // Belt and braces: never the brain, its parents, or DAEX's own, whatever the group says.
  const daexPids = daexProcessSet(processes, context.selfPid);
  const targets = group.processes.filter((proc) => proc.pid > 4 && proc.pid !== context.selfPid && !daexPids.has(proc.pid));
  const targetPids = new Set(targets.map((proc) => proc.pid));

  if (context.platform === "win32") {
    // By its System32 path, so a poisoned PATH cannot stand in for it (windows-quirks §3).
    let taskkill: string;
    try {
      taskkill = resolveTrustedWindowsTool("taskkill");
    } catch {
      throw new Error("Couldn't find Windows' own taskkill, so nothing was closed.");
    }
    const pids = [...targetPids];
    for (let index = 0; index < pids.length; index += TASKKILL_BATCH) {
      const batch = pids.slice(index, index + TASKKILL_BATCH).flatMap((pid) => ["/PID", String(pid)]);
      // A process with no window refuses a close without /F; what is left is counted below.
      await context.run(taskkill, force ? ["/F", ...batch] : batch, 10_000).catch(() => null);
    }
  } else {
    // Graceful: the group's top processes (a browser's main process takes its helpers with it).
    const signalled = force ? targets : targets.filter((proc) => !targetPids.has(proc.ppid));
    for (const proc of signalled) {
      try {
        kill(proc.pid, force ? "SIGKILL" : "SIGTERM");
      } catch {
        // Gone already, or not ours: counted below.
      }
    }
  }

  const deadline = deps.exitWaitMs ?? EXIT_WAIT_MS;
  let waited = 0;
  let alive = targets.filter((proc) => isAlive(proc.pid, kill));
  while (alive.length > 0 && waited < deadline) {
    await wait(EXIT_POLL_MS);
    waited += EXIT_POLL_MS;
    alive = alive.filter((proc) => isAlive(proc.pid, kill));
  }
  const aliveSet = new Set(alive.map((proc) => proc.pid));
  const freedBytesEstimate = targets
    .filter((proc) => !aliveSet.has(proc.pid))
    .reduce((sum, proc) => sum + memoryHogBytes(proc), 0);
  const memoryAfter = await readPressure({ fresh: true });
  // Counts and the category only: never the app's name (this line can reach Sentry).
  deps.logger?.info?.("machine_stats.process_group_stopped", {
    category: group.category,
    force,
    stopped: targets.length - alive.length,
    remaining: alive.length,
  });
  return {
    groupKey,
    displayName: group.displayName,
    force,
    notFound: false,
    stoppedCount: targets.length - alive.length,
    remainingCount: alive.length,
    stillRunning: alive.length > 0,
    freedBytesEstimate,
    memoryBefore,
    memoryAfter,
  };
}
