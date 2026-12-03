import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionSummary } from "../../../shared/types/sessions";
import { createCliSessionLifecycle, type CliSessionLifecycleDeps } from "./cliSessionLifecycle";

function harness(midTurn: (sessionId: string) => boolean) {
  const rows = new Map<string, TerminalSessionSummary>();
  rows.set("cli-1", {
    id: "cli-1",
    laneId: "lane-1",
    status: "running",
    ptyId: "pty-1",
    tracked: true,
    toolType: "cursor",
    archivedAt: null,
  } as unknown as TerminalSessionSummary);
  const dispose = vi.fn((args: { ptyId: string; sessionId?: string }) => {
    const row = rows.get(args.sessionId ?? "");
    if (row) rows.set(row.id, { ...row, status: "disposed", ptyId: null });
    return {} as never;
  });
  const sessionService = {
    get: (id: string) => rows.get(id) ?? null,
    archiveSession: (id: string) => {
      const row = rows.get(id);
      if (row) rows.set(id, { ...row, archivedAt: new Date().toISOString() });
      return Boolean(row);
    },
    unarchiveSession: (id: string) => {
      const row = rows.get(id);
      if (row) rows.set(id, { ...row, archivedAt: null });
      return Boolean(row);
    },
  } as unknown as CliSessionLifecycleDeps["sessionService"];
  const lifecycle = createCliSessionLifecycle({
    sessionService,
    ptyService: { create: vi.fn(), enrichSessions: (list) => list, dispose },
    getLane: () => null,
    rememberCli: () => false,
    midTurn,
    logger: { warn: () => {} },
  });
  return { lifecycle, dispose, row: () => rows.get("cli-1")! };
}

describe("archiving a tracked agent CLI", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops a CLI that is not mid-turn by its own signal at once", () => {
    const { lifecycle, dispose, row } = harness(() => false);
    expect(lifecycle.archiveCli(row())).toEqual({ stopped: true });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("lets a reported turn finish, then stops it once the turn no longer runs even with no turn end", () => {
    let working = true;
    const { lifecycle, dispose, row } = harness(() => working);
    expect(lifecycle.archiveCli(row())).toEqual({ stopped: false });
    vi.advanceTimersByTime(10 * 60_000);
    expect(dispose).not.toHaveBeenCalled();
    working = false;
    vi.advanceTimersByTime(2 * 60_000);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("never leaves an archived CLI running for good: a turn that never ends is stopped at the cap", () => {
    const { lifecycle, dispose, row } = harness(() => true);
    lifecycle.archiveCli(row());
    vi.advanceTimersByTime(2 * 60 * 60_000 - 1);
    expect(dispose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * 60_000);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("leaves a CLI the person unarchived while its turn ran", () => {
    let working = true;
    const { lifecycle, dispose, row } = harness(() => working);
    lifecycle.archiveCli(row());
    lifecycle.unarchiveCli(row());
    working = false;
    vi.advanceTimersByTime(4 * 60_000);
    expect(dispose).not.toHaveBeenCalled();
  });
});
