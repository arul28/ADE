import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { writeFileAtomic } from "../state/durableFile";
import type {
  RemoteRuntimeTarget,
  RemoteRuntimeTargetInput,
  RemoteRuntimePairedMachineReference,
  RemoteRuntimeTargetRoute,
  RemoteRuntimeTargetRouteSource,
} from "../../../shared/types/remoteRuntime";

type RegistryFile = {
  version: 1;
  targets: RemoteRuntimeTarget[];
};

function registryPath(): string {
  return path.join(resolveMachineAdeLayout().secretsDir, "remote-machines.json");
}

function normalizePort(port: number | null | undefined): number | null {
  if (!port || !Number.isFinite(port)) return null;
  return Math.max(1, Math.min(65_535, Math.floor(port)));
}

function normalizeRouteSource(value: unknown): RemoteRuntimeTargetRouteSource {
  return value === "bonjour" || value === "tailscale" ? value : "manual";
}

function normalizeRouteKey(hostname: string, port: number | null): string {
  return `${hostname.toLowerCase().replace(/\.$/, "")}:${port ?? ""}`;
}

export function normalizeRemoteTargetRoutes(args: {
  hostname: string;
  port: number | null | undefined;
  routes?: unknown;
  includePrimary?: boolean;
}): RemoteRuntimeTargetRoute[] {
  const primaryHostname = args.hostname.trim();
  if (!primaryHostname) return [];
  const primaryPort = normalizePort(args.port);
  const normalized: RemoteRuntimeTargetRoute[] = [];
  const seen = new Set<string>();
  const addRoute = (
    value: unknown,
    fallbackSource: RemoteRuntimeTargetRouteSource,
  ): void => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;
    const hostname =
      typeof record.hostname === "string" ? record.hostname.trim() : "";
    if (!hostname) return;
    const port = normalizePort(
      typeof record.port === "number" ? record.port : primaryPort,
    );
    const key = normalizeRouteKey(hostname, port);
    const source =
      record.source == null
        ? fallbackSource
        : normalizeRouteSource(record.source);
    const lastSucceededAt =
      typeof record.lastSucceededAt === "number" &&
      Number.isFinite(record.lastSucceededAt)
        ? record.lastSucceededAt
        : null;
    if (seen.has(key)) {
      const existing = normalized.find(
        (route) => normalizeRouteKey(route.hostname, route.port) === key,
      );
      if (existing) {
        if (existing.source === "manual" && source !== "manual") {
          existing.source = source;
        }
        if (
          lastSucceededAt != null &&
          (existing.lastSucceededAt == null ||
            lastSucceededAt > existing.lastSucceededAt)
        ) {
          existing.lastSucceededAt = lastSucceededAt;
        }
      }
      return;
    }
    seen.add(key);
    normalized.push({
      hostname,
      port,
      source,
      lastSucceededAt,
    });
  };

  if (args.includePrimary !== false) {
    addRoute(
      {
        hostname: primaryHostname,
        port: primaryPort,
        source: "manual",
        lastSucceededAt: null,
      },
      "manual",
    );
  }
  if (Array.isArray(args.routes)) {
    for (const route of args.routes) addRoute(route, "manual");
  }
  return normalized;
}

function defaultName(input: RemoteRuntimeTargetInput): string {
  return input.name?.trim() || input.hostname.trim();
}

function normalizePairedMachineReference(
  value: unknown,
): RemoteRuntimePairedMachineReference | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const hostIdentity = typeof record.hostIdentity === "string"
    ? record.hostIdentity.trim()
    : "";
  if (!hostIdentity) return null;
  const machineKey = typeof record.machineKey === "string" && record.machineKey.trim()
    ? record.machineKey.trim()
    : null;
  return { hostIdentity, machineKey };
}

function normalizeAccountOwnerUserId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stableTargetId(input: RemoteRuntimeTargetInput): string {
  const pairedMachine = normalizePairedMachineReference(input.pairedMachine);
  if (input.transport === "paired" && pairedMachine) {
    return createHash("sha256")
      .update(`paired:${pairedMachine.hostIdentity}`)
      .digest("hex")
      .slice(0, 24);
  }
  const sshUser = input.sshUser?.trim() ?? "";
  const port = normalizePort(input.port) ?? "";
  return createHash("sha256")
    .update(`${sshUser}@${input.hostname.trim()}:${port}`)
    .digest("hex")
    .slice(0, 24);
}

function coerceTarget(value: unknown): RemoteRuntimeTarget | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const hostname = typeof record.hostname === "string" ? record.hostname.trim() : "";
  const sshUser = typeof record.sshUser === "string" && record.sshUser.trim() ? record.sshUser.trim() : null;
  if (!hostname) return null;
  const transport = record.transport === "paired" ? "paired" : "ssh";
  const pairedMachine = normalizePairedMachineReference(record.pairedMachine);
  const fallbackInput: RemoteRuntimeTargetInput = {
    hostname,
    transport,
    pairedMachine,
    sshUser,
    port: normalizePort(typeof record.port === "number" ? record.port : null),
  };
  return {
    id: typeof record.id === "string" && record.id.trim() ? record.id.trim() : stableTargetId(fallbackInput),
    name: typeof record.name === "string" && record.name.trim() ? record.name.trim() : hostname,
    hostname,
    transport,
    pairedMachine: transport === "paired" ? pairedMachine : null,
    accountOwnerUserId: normalizeAccountOwnerUserId(record.accountOwnerUserId),
    sshUser,
    port: normalizePort(typeof record.port === "number" ? record.port : null),
    sshKeyPath: typeof record.sshKeyPath === "string" && record.sshKeyPath.trim() ? record.sshKeyPath.trim() : null,
    routes: normalizeRemoteTargetRoutes({
      hostname,
      port: typeof record.port === "number" ? record.port : null,
      routes: record.routes,
      includePrimary:
        transport !== "paired"
        || (Array.isArray(record.routes) && record.routes.length > 0),
    }),
    lastSeenArch: typeof record.lastSeenArch === "string" && record.lastSeenArch.trim() ? record.lastSeenArch.trim() : null,
    runtimeBinaryVersion: typeof record.runtimeBinaryVersion === "string" && record.runtimeBinaryVersion.trim() ? record.runtimeBinaryVersion.trim() : null,
    lastConnectedAt: typeof record.lastConnectedAt === "number" && Number.isFinite(record.lastConnectedAt) ? record.lastConnectedAt : null,
    autoConnect: typeof record.autoConnect === "boolean"
      ? record.autoConnect
      : typeof record.lastConnectedAt === "number" && Number.isFinite(record.lastConnectedAt)
        && !(typeof record.manuallyDisconnectedAt === "number" && Number.isFinite(record.manuallyDisconnectedAt)),
    manuallyDisconnectedAt: typeof record.manuallyDisconnectedAt === "number" && Number.isFinite(record.manuallyDisconnectedAt) ? record.manuallyDisconnectedAt : null,
    ...(record.slowLinkMode === "on" || record.slowLinkMode === "off" ? { slowLinkMode: record.slowLinkMode } : {}),
  };
}

export class RemoteTargetRegistry {
  readonly path: string;

  constructor(filePath?: string) {
    this.path = filePath ?? registryPath();
  }

  list(): RemoteRuntimeTarget[] {
    return this.read().targets;
  }

  get(id: string): RemoteRuntimeTarget | null {
    return this.list().find((target) => target.id === id) ?? null;
  }

  save(input: RemoteRuntimeTargetInput): RemoteRuntimeTarget {
    const hostname = input.hostname.trim();
    const transport = input.transport === "paired" ? "paired" : "ssh";
    const pairedMachine = normalizePairedMachineReference(input.pairedMachine);
    const sshUser = input.sshUser?.trim() || null;
    if (!hostname) throw new Error("Remote hostname is required.");
    if (transport === "paired" && !pairedMachine) {
      throw new Error("Paired remote targets require a paired-machine reference.");
    }
    const file = this.read();
    const id = stableTargetId(input);
    const existing = file.targets.find((target) => target.id === id) ?? null;
    const requestedAccountOwnerUserId = normalizeAccountOwnerUserId(
      input.accountOwnerUserId,
    );
    const hasRequestedAccountOwnerUserId = Object.prototype.hasOwnProperty.call(
      input,
      "accountOwnerUserId",
    );
    const accountOwnerUserId = !hasRequestedAccountOwnerUserId
      ? existing?.accountOwnerUserId ?? null
      : requestedAccountOwnerUserId == null
        ? null
        : existing && existing.accountOwnerUserId == null
          ? null
          : requestedAccountOwnerUserId;
    const next: RemoteRuntimeTarget = {
      id,
      name: defaultName(input),
      hostname,
      transport,
      pairedMachine: transport === "paired" ? pairedMachine : null,
      accountOwnerUserId,
      sshUser,
      port: normalizePort(input.port),
      sshKeyPath: input.sshKeyPath?.trim() || null,
      routes: normalizeRemoteTargetRoutes({
        hostname,
        port: input.port,
        routes: input.routes,
        includePrimary:
          transport !== "paired"
          || (Array.isArray(input.routes) && input.routes.length > 0),
      }),
      lastSeenArch: existing?.lastSeenArch ?? null,
      runtimeBinaryVersion: existing?.runtimeBinaryVersion ?? null,
      lastConnectedAt: existing?.lastConnectedAt ?? null,
      autoConnect: existing?.autoConnect ?? false,
      // The person's slow-connection setting belongs to this computer's record;
      // saving the address again keeps it.
      ...(existing?.slowLinkMode ? { slowLinkMode: existing.slowLinkMode } : {}),
      manuallyDisconnectedAt: existing?.manuallyDisconnectedAt ?? null,
    };
    file.targets = [next, ...file.targets.filter((target) => target.id !== id)];
    this.write(file);
    return next;
  }

  update(id: string, patch: Partial<RemoteRuntimeTarget>): RemoteRuntimeTarget {
    const file = this.read();
    const index = file.targets.findIndex((target) => target.id === id);
    if (index < 0) throw new Error(`Unknown remote target: ${id}`);
    const next = { ...file.targets[index]!, ...patch, id };
    file.targets[index] = next;
    this.write(file);
    return next;
  }

  remove(id: string): boolean {
    const file = this.read();
    const nextTargets = file.targets.filter((target) => target.id !== id);
    if (nextTargets.length === file.targets.length) return false;
    this.write({ version: 1, targets: nextTargets });
    return true;
  }

  removeAccountOwned(ownerUserIdValue: string): RemoteRuntimeTarget[] {
    const ownerUserId = ownerUserIdValue.trim();
    if (!ownerUserId) return [];
    const file = this.read();
    const removed = file.targets.filter(
      (target) => target.accountOwnerUserId === ownerUserId,
    );
    if (removed.length === 0) return [];
    this.write({
      version: 1,
      targets: file.targets.filter(
        (target) => target.accountOwnerUserId !== ownerUserId,
      ),
    });
    return removed;
  }

  /** Forgets every saved machine (a sign-out). Returns what was removed. */
  removeAll(): RemoteRuntimeTarget[] {
    const file = this.read();
    if (file.targets.length === 0) return [];
    this.write({ version: 1, targets: [] });
    return file.targets;
  }

  pruneAccountOwned(currentOwnerUserIdValue: string | null): RemoteRuntimeTarget[] {
    const currentOwnerUserId = currentOwnerUserIdValue?.trim() || null;
    const file = this.read();
    const removed = file.targets.filter((target) =>
      target.accountOwnerUserId != null
      && target.accountOwnerUserId !== currentOwnerUserId
    );
    if (removed.length === 0) return [];
    this.write({
      version: 1,
      targets: file.targets.filter((target) => !removed.some(
        (removedTarget) => removedTarget.id === target.id,
      )),
    });
    return removed;
  }

  /**
   * Last parsed registry keyed by the file identity it was parsed from.
   *
   * Every remote RPC reads this registry at least three times (target lookup,
   * implicit-reconnect check, and the status snapshot broadcast), and the event
   * pump polls at up to 20 Hz while a turn streams — so an uncached
   * `readFileSync` + `JSON.parse` per read lands on the Electron main thread
   * hundreds of times a second. The cache key is the file's own mtime/size/ino,
   * so an edit made by any process (another ADE window, the CLI) invalidates it
   * on the next read; `write()` clears it outright for this process.
   */
  private cache: { key: string; file: RegistryFile } | null = null;

  private cacheKey(): string | null {
    try {
      const stat = fs.statSync(this.path);
      return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch {
      return null;
    }
  }

  private read(): RegistryFile {
    const key = this.cacheKey();
    // Hand back a fresh envelope every time: `save`/`update` mutate the value
    // they get back, and the cached parse must stay the file's own contents.
    if (key && this.cache?.key === key) {
      return { version: this.cache.file.version, targets: [...this.cache.file.targets] };
    }
    try {
      const raw = fs.readFileSync(this.path, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      const targets = parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray((parsed as { targets?: unknown }).targets)
        ? (parsed as { targets: unknown[] }).targets.map(coerceTarget).filter((target): target is RemoteRuntimeTarget => target != null)
        : [];
      if (key) this.cache = { key, file: { version: 1, targets: [...targets] } };
      return { version: 1, targets };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.cache = null;
        return { version: 1, targets: [] };
      }
      this.cache = null;
      throw error;
    }
  }

  private write(file: RegistryFile): void {
    this.cache = null;
    fs.mkdirSync(path.dirname(this.path), { recursive: true, mode: 0o700 });
    // The shared writer waits out a Windows antivirus or indexer holding the file.
    writeFileAtomic(this.path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, renameOnly: true });
  }
}
