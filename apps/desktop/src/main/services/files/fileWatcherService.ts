import path from "node:path";
import type { FileChangeEvent } from "../../../shared/types";
import { watchTree, type TreeWatcher, type TreeWatcherOptions } from "../shared/treeWatcher";
import { normalizeRelative } from "../shared/utils";
import { isUnderAdeDirRelative, withCurrentAdeDirName } from "../../../shared/adeDirNames";

type WatchCallback = (event: FileChangeEvent) => void;

type WatchSubscription = {
  watcher: ManagedWatcher | null;
  workspaceId: string;
  senderId: number;
  rootPath: string;
  callback: WatchCallback;
  includeIgnored: boolean;
  defaultRefCount: number;
  includeIgnoredRefCount: number;
};

type ManagedWatcher = {
  watcher: TreeWatcher;
  active: boolean;
  ready: boolean;
  closeAfterReady: boolean;
  closing: boolean;
};

const EVENT_DEBOUNCE_MS = 140;
const IDLE_WATCHER_CLOSE_MS = 15_000;
// Written for `.daex/`; paths through `.ade` (the link, or an unmoved folder)
// are matched after `withCurrentAdeDirName`.
const VOLATILE_ADE_PREFIXES = [
  ".daex/artifacts/",
  ".daex/cache/",
  ".daex/agent-configs/",
  ".daex/secrets/",
  ".daex/transcripts/",
  ".daex/logs/",
  ".daex/tmp/",
  ".daex/runtime/",
  ".daex/worktrees/",
] as const;
const VOLATILE_ADE_EXACT_PATHS = new Set([
  ".daex/ade.db",
  ".daex/ade.sock",
]);

function isVolatileAdePath(rawRelPath: string): boolean {
  const relPath = withCurrentAdeDirName(rawRelPath);
  if (VOLATILE_ADE_EXACT_PATHS.has(relPath)) return true;
  if (relPath.startsWith(".daex/ade.db-")) return true;
  return VOLATILE_ADE_PREFIXES.some((prefix) => relPath === prefix.slice(0, -1) || relPath.startsWith(prefix));
}

function isVolatileAdePathAtAnyDepth(rawRelPath: string): boolean {
  const relPath = withCurrentAdeDirName(rawRelPath);
  if (isVolatileAdePath(relPath)) return true;
  const marker = "/.daex/";
  let index = relPath.indexOf(marker);
  while (index >= 0) {
    const nestedRelPath = relPath.slice(index + 1);
    if (isVolatileAdePath(nestedRelPath)) return true;
    index = relPath.indexOf(marker, index + marker.length);
  }
  return false;
}

function mapEventType(kind: "add" | "change" | "unlink" | "addDir" | "unlinkDir"): FileChangeEvent["type"] {
  if (kind === "add" || kind === "addDir") return "created";
  if (kind === "unlink" || kind === "unlinkDir") return "deleted";
  return "modified";
}

export function createFileWatcherService() {
  const subscriptions = new Map<string, WatchSubscription>();
  const pendingBySub = new Map<string, Map<string, NodeJS.Timeout>>();
  const pendingCloseBySub = new Map<string, NodeJS.Timeout>();

  const clearPending = (key: string): void => {
    const pending = pendingBySub.get(key);
    if (pending) {
      for (const timeout of pending.values()) {
        clearTimeout(timeout);
      }
      pendingBySub.delete(key);
    }
  };

  const clearPendingClose = (key: string): void => {
    const timeout = pendingCloseBySub.get(key);
    if (!timeout) return;
    clearTimeout(timeout);
    pendingCloseBySub.delete(key);
  };

  const closeManagedWatcher = (managed: ManagedWatcher | null): void => {
    if (!managed || managed.closing) return;
    managed.active = false;

    if (!managed.ready) {
      // Close once the first scan is done, so a close never races the scan.
      managed.closeAfterReady = true;
      return;
    }

    managed.closing = true;
    void managed.watcher.close().catch(() => {
      // ignore close errors
    });
  };

  const closeWatcher = (subscription: WatchSubscription | undefined): void => {
    if (!subscription?.watcher) return;
    const managed = subscription.watcher;
    subscription.watcher = null;
    closeManagedWatcher(managed);
  };

  const scheduleIdleClose = (key: string, subscription: WatchSubscription): void => {
    clearPendingClose(key);
    const timeout = setTimeout(() => {
      pendingCloseBySub.delete(key);
      const current = subscriptions.get(key);
      if (!current) return;
      if (current.defaultRefCount > 0 || current.includeIgnoredRefCount > 0) return;
      clearPending(key);
      subscriptions.delete(key);
      closeWatcher(subscription);
    }, IDLE_WATCHER_CLOSE_MS);
    pendingCloseBySub.set(key, timeout);
  };

  const ALWAYS_IGNORED_PATTERNS: RegExp[] = [
    /(^|[/\\])\.git($|[/\\])/,
    /(^|[/\\])node_modules($|[/\\])/,
  ];
  const VOLATILE_ADE_IGNORED_PATTERNS: RegExp[] = [
    /(^|[/\\])\.(?:daex|ade)[/\\](artifacts|cache|agent-configs|secrets|transcripts|logs|tmp|runtime|worktrees)($|[/\\])/,
    /(^|[/\\])\.(?:daex|ade)[/\\]ade\.db($|-)/,
    /(^|[/\\])\.(?:daex|ade)[/\\]ade\.sock$/,
  ];
  const DEFAULT_IGNORED_PATTERNS: RegExp[] = [
    ...ALWAYS_IGNORED_PATTERNS,
    /(^|[/\\])\.(?:daex|ade)($|[/\\])/,
  ];

  const ignoredPatternsFor = (rootPath: string, includeIgnored: boolean): TreeWatcherOptions["ignored"] => [
    ...(includeIgnored ? ALWAYS_IGNORED_PATTERNS : DEFAULT_IGNORED_PATTERNS),
    (candidatePath: string) => {
      const relPath = normalizeRelative(path.relative(rootPath, candidatePath));
      if (!relPath || relPath.startsWith("../") || path.isAbsolute(relPath)) return false;
      return isVolatileAdePathAtAnyDepth(relPath);
    },
  ];

  const startWatcher = (key: string, subscription: WatchSubscription): void => {
    closeWatcher(subscription);

    const watcher = watchTree(subscription.rootPath, {
      awaitWriteFinish: {
        stabilityThreshold: 120,
        pollInterval: 50,
      },
      ignored: ignoredPatternsFor(subscription.rootPath, subscription.includeIgnored),
    });
    const managed: ManagedWatcher = {
      watcher,
      active: true,
      ready: false,
      closeAfterReady: false,
      closing: false,
    };

    watcher.once("ready", () => {
      managed.ready = true;
      if (!managed.closeAfterReady) return;
      setImmediate(() => closeManagedWatcher(managed));
    });

    const forward = (kind: "add" | "change" | "unlink" | "addDir" | "unlinkDir", absPath: string) => {
      if (!managed.active || subscription.watcher !== managed) return;
      const relRaw = path.relative(subscription.rootPath, absPath);
      const relPath = normalizeRelative(relRaw);
      if (!relPath || relPath.startsWith(".git/") || relPath === ".git") return;
      if (!subscription.includeIgnored && isUnderAdeDirRelative(relPath)) return;
      if (isVolatileAdePath(relPath)) return;
      const fileKey = `${kind}:${relPath}`;
      emitDebounced(key, fileKey, () => {
        subscription.callback({
          workspaceId: subscription.workspaceId,
          type: mapEventType(kind),
          path: relPath,
          ts: new Date().toISOString(),
        });
      });
    };

    watcher.on("error", (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EMFILE" || code === "ENFILE") {
        clearPending(key);
        subscriptions.delete(key);
        closeWatcher(subscription);
      }
      // Other errors are non-fatal for the watcher; ignore silently
    });

    watcher.on("add", (absPath) => forward("add", absPath));
    watcher.on("change", (absPath) => forward("change", absPath));
    watcher.on("unlink", (absPath) => forward("unlink", absPath));
    watcher.on("addDir", (absPath) => forward("addDir", absPath));
    watcher.on("unlinkDir", (absPath) => forward("unlinkDir", absPath));

    subscription.watcher = managed;
  };

  const stop = (workspaceId: string, senderId: number, includeIgnored = false): void => {
    const key = `${workspaceId}:${senderId}`;
    const current = subscriptions.get(key);
    if (!current) return;

    if (includeIgnored) {
      if (current.includeIgnoredRefCount <= 0) return;
      current.includeIgnoredRefCount -= 1;
    } else {
      if (current.defaultRefCount <= 0) return;
      current.defaultRefCount -= 1;
    }

    if (current.defaultRefCount === 0 && current.includeIgnoredRefCount === 0) {
      // Keep an idle watcher alive briefly so rapid route changes do not
      // thrash watcher setup/teardown on large repos.
      scheduleIdleClose(key, current);
      return;
    }

    clearPendingClose(key);
    const nextIncludeIgnored = current.includeIgnoredRefCount > 0;
    if (nextIncludeIgnored !== current.includeIgnored) {
      current.includeIgnored = nextIncludeIgnored;
      startWatcher(key, current);
    }
  };

  const stopAllForSender = (senderId: number): void => {
    const toRemove: string[] = [];
    for (const [key, sub] of subscriptions) {
      if (sub.senderId !== senderId) continue;
      clearPendingClose(key);
      clearPending(key);
      closeWatcher(sub);
      toRemove.push(key);
    }
    for (const key of toRemove) {
      subscriptions.delete(key);
    }
  };

  const stopAllForWorkspace = (workspaceId: string): number => {
    const toRemove: string[] = [];
    for (const [key, sub] of subscriptions) {
      if (sub.workspaceId !== workspaceId) continue;
      clearPendingClose(key);
      clearPending(key);
      closeWatcher(sub);
      toRemove.push(key);
    }
    for (const key of toRemove) {
      subscriptions.delete(key);
    }
    return toRemove.length;
  };

  const countActiveForWorkspace = (workspaceId: string): number => {
    let count = 0;
    for (const sub of subscriptions.values()) {
      if (sub.workspaceId !== workspaceId) continue;
      if (sub.watcher) count += 1;
    }
    return count;
  };

  const emitDebounced = (subKey: string, fileKey: string, emit: () => void) => {
    let queue = pendingBySub.get(subKey);
    if (!queue) {
      queue = new Map();
      pendingBySub.set(subKey, queue);
    }
    const prev = queue.get(fileKey);
    if (prev) clearTimeout(prev);
    const timeout = setTimeout(() => {
      queue?.delete(fileKey);
      if (queue && queue.size === 0) pendingBySub.delete(subKey);
      emit();
    }, EVENT_DEBOUNCE_MS);
    queue.set(fileKey, timeout);
  };

  return {
    watch(
      args: { workspaceId: string; rootPath: string; senderId: number; includeIgnored?: boolean },
      callback: WatchCallback
    ): void {
      const key = `${args.workspaceId}:${args.senderId}`;
      const requestedIncludeIgnored = Boolean(args.includeIgnored);
      const current = subscriptions.get(key);
      if (current) {
        clearPendingClose(key);
        const rootPathChanged = current.rootPath !== args.rootPath;
        current.callback = callback;
        current.rootPath = args.rootPath;
        if (requestedIncludeIgnored) {
          current.includeIgnoredRefCount += 1;
        } else {
          current.defaultRefCount += 1;
        }
        const nextIncludeIgnored = current.includeIgnoredRefCount > 0;
        if (rootPathChanged || current.includeIgnored !== nextIncludeIgnored || !current.watcher) {
          current.includeIgnored = nextIncludeIgnored;
          startWatcher(key, current);
        }
        return;
      }

      const subscription: WatchSubscription = {
        watcher: null,
        workspaceId: args.workspaceId,
        senderId: args.senderId,
        rootPath: args.rootPath,
        callback,
        includeIgnored: requestedIncludeIgnored,
        defaultRefCount: requestedIncludeIgnored ? 0 : 1,
        includeIgnoredRefCount: requestedIncludeIgnored ? 1 : 0
      };
      subscriptions.set(key, subscription);
      startWatcher(key, subscription);
    },

    stop,

    stopAllForSender,

    stopAllForWorkspace,

    countActiveForWorkspace,

    disposeAll(): void {
      for (const key of pendingCloseBySub.keys()) {
        clearPendingClose(key);
      }
      for (const entry of subscriptions.values()) {
        closeWatcher(entry);
      }
      subscriptions.clear();

      for (const pending of pendingBySub.values()) {
        for (const timeout of pending.values()) {
          clearTimeout(timeout);
        }
      }
      pendingBySub.clear();
    }
  };
}
