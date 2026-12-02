import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import type { SyncCommandPayload } from "../../../../desktop/src/shared/types";
import { createBrainRoutedCommandHandler, type BrainProjectCommandRouter, type BrainRoutedCommandPeer } from "./brainRoutedCommands";

type Sent = { type: string; payload: Record<string, unknown>; requestId: string | null | undefined };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** One brain process: its handler, the envelopes it sent, and its router's calls. */
function startBrain(ledgerPath: string, answer: (payload: SyncCommandPayload) => unknown) {
  const sent: Sent[] = [];
  const execute = vi.fn(async (payload: SyncCommandPayload & { projectId: string }) => answer(payload));
  const router: BrainProjectCommandRouter = {
    resolveProjectId: ({ projectId }) => projectId ?? null,
    listDescriptors: async () => [],
    getDescriptor: async (_projectId, action) => ({ action, scope: "project", policy: { viewerAllowed: true } }),
    execute,
  };
  const handler = createBrainRoutedCommandHandler<BrainRoutedCommandPeer>({
    router,
    send: (_ws, type, payload, requestId) => {
      sent.push({ type, payload: payload as Record<string, unknown>, requestId });
      return true;
    },
    onRosterDirty: () => {},
    ledgerPath,
  });
  const peer: BrainRoutedCommandPeer = {
    ws: {} as WebSocket,
    metadata: { deviceId: "phone-1" } as BrainRoutedCommandPeer["metadata"],
    pairingRecord: null,
  };
  const run = async (requestId: string, payload: SyncCommandPayload) => {
    await handler.handle(peer, requestId, payload, null, () => true);
    return sent.find((envelope) => envelope.type === "command_result" && envelope.requestId === requestId)?.payload;
  };
  return { run, execute };
}

describe("brain routed command descriptors", () => {
  // A roster socket's hello_ok joins these with the ingress's own machine-wide
  // descriptors (`machine.*`, `machine_stats.*`). Advertising one again here
  // would list it twice, once as a project command the phone or browser would
  // then send to a project instead of the machine.
  it("advertises each routable project command once, never the ingress's own or a local-only one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-ledger-"));
    dirs.push(dir);
    const handler = createBrainRoutedCommandHandler<BrainRoutedCommandPeer>({
      router: {
        resolveProjectId: ({ projectId }) => projectId ?? null,
        listDescriptors: async () => [
          { action: "lanes.list", scope: "project", policy: { viewerAllowed: true } },
          { action: "lanes.list", scope: "project", policy: { viewerAllowed: true } },
          { action: "chat.send", scope: "project", policy: { viewerAllowed: false, controllerAllowed: true } },
          { action: "machine_stats.getMemoryPressure", scope: "runtime", policy: { viewerAllowed: true } },
          { action: "machine_stats.stopProcessGroup", scope: "runtime", policy: { viewerAllowed: false, controllerAllowed: true } },
          { action: "machine.updateAndRestart", scope: "runtime", policy: { viewerAllowed: false } },
          { action: "personalChats.list", scope: "runtime", policy: { viewerAllowed: true } },
          { action: "lanes.presence.announce", scope: "project", policy: { viewerAllowed: true } },
          { action: "files.writeText", scope: "project", policy: { viewerAllowed: false, localOnly: true } },
          { action: "git.push", scope: "project", policy: { viewerAllowed: false, requiresApproval: true } },
        ],
        getDescriptor: async () => null,
        execute: vi.fn(),
      },
      send: () => true,
      onRosterDirty: () => {},
      ledgerPath: path.join(dir, "sync-brain-command-ledger.json"),
    });
    const advertised = await handler.advertisedDescriptors();
    expect(advertised.map((descriptor) => descriptor.action)).toEqual(["lanes.list", "chat.send"]);
    expect(advertised.some((descriptor) => descriptor.action.startsWith("machine_stats."))).toBe(false);
    expect(advertised.some((descriptor) => descriptor.action.startsWith("machine."))).toBe(false);
  });
});

describe("brain routed command ledger", () => {
  // A phone that lost a create's answer repeats it under the same id; the
  // brain may have restarted in between. The kept answer must come back
  // whole (the phone decodes the lane or chat from it) and the create must
  // not run twice.
  it.each([
    { action: "lanes.create", args: { name: "fix-login", autoNamedBranch: true }, answer: { id: "lane-1", name: "fix-login", branchRef: "ade/fix-login" }, replay: { id: "lane-1", name: "fix-login", branchRef: "ade/fix-login" } },
    { action: "chat.create", args: { laneId: "lane-1", provider: "claude" }, answer: { sessionId: "chat-1", laneId: "lane-1", provider: "claude" }, replay: { sessionId: "chat-1", laneId: "lane-1", provider: "claude" } },
    { action: "chat.send", args: { sessionId: "chat-1", text: "hi" }, answer: { delivered: true, echo: "hi" }, replay: { ok: true } },
  ])("$action: a repeat after a restart replays the kept answer and runs nothing", async ({ action, args, answer, replay }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-ledger-"));
    dirs.push(dir);
    const ledgerPath = path.join(dir, "sync-brain-command-ledger.json");
    const payload: SyncCommandPayload = { commandId: "cmd-1", projectId: "project-1", action, args };

    const first = startBrain(ledgerPath, () => answer);
    expect(await first.run("req-1", payload)).toMatchObject({ commandId: "cmd-1", ok: true, result: answer });

    const second = startBrain(ledgerPath, () => ({ id: "second-run" }));
    expect(await second.run("req-2", payload)).toEqual({ commandId: "cmd-1", ok: true, result: replay });
    expect(second.execute).not.toHaveBeenCalled();

    // Other args under the same id are still a mismatch after the restart.
    const other = await second.run("req-3", { ...payload, args: { ...args, extra: 1 } });
    expect(other).toMatchObject({ ok: false, error: { code: "duplicate_command_mismatch" } });
  });
});
