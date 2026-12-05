import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SyncCommandPayload, SyncPairingConnectInfo, SyncWebPairingInfo } from "../../../../desktop/src/shared/types";
import { parsePairingQrText } from "../../../../desktop/src/shared/pairingQr";
import { MOBILE_SYNC_OPTIONAL_REMOTE_COMMAND_ACTIONS } from "../../../../desktop/src/shared/syncMobileCompatibility";
import { CURSOR_CLOUD_ARTIFACT_MAX_BYTES } from "../../../../desktop/src/shared/cursorCloudArtifactLimits";
import {
  LEGACY_MAX_CHAT_ATTACHMENT_BYTES,
  legacyAttachmentCapMessage,
} from "../../../../desktop/src/shared/chatAttachmentLimits";
import {
  createSyncRemoteCommandService,
  evaluateRemoteCommandPolicy,
  SyncRemoteCommandResultTooLargeError,
} from "./syncRemoteCommandService";
import { isLaneShareGuestCommand, LANE_SHARE_GUEST_COMMANDS } from "./laneShareGuestPolicy";
import {
  ATTACHMENT_UPLOAD_PATH,
  createAttachmentUploadRegistry,
  type AttachmentUploadRegistry,
} from "./attachmentUploadService";
import { resetSharedProviderInstanceStoresForTests } from "../providerInstances/providerInstanceStore";
import { freezeCloudComputerForIdleSleep, liftCloudDeleteFreeze } from "../power/cloudDeleteFreeze";

function makePayload(
  action: string,
  args: Record<string, unknown> = {},
): SyncCommandPayload {
  return { commandId: "cmd-1", action, args };
}

function createService(options?: {
  agentChatService?: Record<string, unknown>;
  chatLaunchService?: Record<string, unknown>;
  aiIntegrationService?: Record<string, unknown>;
  ctoStateService?: Record<string, unknown>;
  cursorCloudFleetService?: Record<string, unknown>;
  conflictService?: Record<string, unknown>;
  diffService?: Record<string, unknown>;
  externalSessionsService?: Record<string, unknown>;
  gitService?: Record<string, unknown>;
  githubService?: Record<string, unknown>;
  laneService?: Record<string, unknown>;
  operationService?: Record<string, unknown>;
  prService?: Record<string, unknown>;
  projectRoot?: string;
  ptyService?: Record<string, unknown>;
  sessionActivityReportingEnabled?: boolean;
  sessionDeltaService?: Record<string, unknown>;
  sessionService?: Record<string, unknown>;
  projectConfigService?: Record<string, unknown>;
  db?: Record<string, unknown>;
  syncPinStore?: Record<string, unknown>;
  getPairingConnectInfo?: () => SyncPairingConnectInfo | null;
  issueRuntimeHostPairingGrant?: () => string;
  isCloudRelayEnabled?: () => boolean;
  linearCredentialService?: Record<string, unknown>;
  linearOAuthService?: Record<string, unknown>;
  laneEnvironmentService?: Record<string, unknown>;
  portAllocationService?: Record<string, unknown>;
  getLinearIssueTracker?: () => Record<string, unknown> | null;
  usageTrackingService?: Record<string, unknown>;
  productAnalyticsService?: Record<string, unknown>;
  accountSettingsStore?: Record<string, unknown>;
  getProxyService?: () => { status: ReturnType<typeof vi.fn> } | null;
  pushPublisherService?: Record<string, unknown>;
  attachmentUploads?: AttachmentUploadRegistry | null;
  personalChatScope?: {
    call: ReturnType<typeof vi.fn>;
    streamEvents?: ReturnType<typeof vi.fn>;
  };
  remoteCommandResultMaxBytes?: number;
  workToolsStateService?: Record<string, unknown>;
  builtInBrowserService?: Record<string, unknown>;
}) {
  const ptyService = {
    resumeSession: vi.fn().mockResolvedValue({
      sessionId: "session-1",
      ptyId: "pty-1",
      session: { id: "session-1", status: "running" },
    }),
    ensureResumeTargets: vi.fn().mockResolvedValue(undefined),
    enrichSessions: vi.fn((sessions: unknown[]) => sessions),
    getRuntimeState: vi.fn(() => "idle"),
    setSessionRuntimeState: vi.fn(),
    listTerminals: vi.fn().mockReturnValue([]),
    activeForChat: vi.fn().mockReturnValue(null),
    ...options?.ptyService,
  };
  const sessionService = {
    list: vi.fn().mockReturnValue([]),
    get: vi.fn().mockReturnValue(null),
    updateMeta: vi.fn(),
    ...options?.sessionService,
  };
  const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() };
  const service = createSyncRemoteCommandService({
    ...(options?.db ? { db: options.db } : {}),
    ...(options?.projectRoot ? { projectRoot: options.projectRoot } : {}),
    laneService: options?.laneService ?? {},
    prService: options?.prService ?? {},
    ptyService,
    sessionActivityReportingEnabled: options?.sessionActivityReportingEnabled,
    sessionService,
    ...(options?.sessionDeltaService ? { sessionDeltaService: options.sessionDeltaService } : {}),
    fileService: {},
    ...(options?.gitService ? { gitService: options.gitService } : {}),
    ...(options?.githubService ? { githubService: options.githubService } : {}),
    ...(options?.diffService ? { diffService: options.diffService } : {}),
    ...(options?.conflictService ? { conflictService: options.conflictService } : {}),
    ...(options?.operationService ? { operationService: options.operationService } : {}),
    ...(options?.projectConfigService ? { projectConfigService: options.projectConfigService } : {}),
    ...(options?.agentChatService ? { agentChatService: options.agentChatService } : {}),
    ...(options?.chatLaunchService ? { chatLaunchService: options.chatLaunchService } : {}),
    ...(options?.aiIntegrationService ? { aiIntegrationService: options.aiIntegrationService } : {}),
    ...(options?.ctoStateService ? { ctoStateService: options.ctoStateService } : {}),
    ...(options?.cursorCloudFleetService ? { cursorCloudFleetService: options.cursorCloudFleetService } : {}),
    ...(options?.externalSessionsService ? { externalSessionsService: options.externalSessionsService } : {}),
    ...(options?.syncPinStore ? { syncPinStore: options.syncPinStore } : {}),
    ...(options?.getPairingConnectInfo ? { getPairingConnectInfo: options.getPairingConnectInfo } : {}),
    ...(options?.issueRuntimeHostPairingGrant
      ? { issueRuntimeHostPairingGrant: options.issueRuntimeHostPairingGrant }
      : {}),
    ...(options?.isCloudRelayEnabled ? { isCloudRelayEnabled: options.isCloudRelayEnabled } : {}),
    ...(options?.linearCredentialService ? { linearCredentialService: options.linearCredentialService } : {}),
    ...(options?.linearOAuthService ? { linearOAuthService: options.linearOAuthService } : {}),
    ...(options?.laneEnvironmentService ? { laneEnvironmentService: options.laneEnvironmentService } : {}),
    ...(options?.portAllocationService ? { portAllocationService: options.portAllocationService } : {}),
    ...(options?.getLinearIssueTracker ? { getLinearIssueTracker: options.getLinearIssueTracker } : {}),
    ...(options?.usageTrackingService ? { usageTrackingService: options.usageTrackingService } : {}),
    ...(options?.productAnalyticsService ? { productAnalyticsService: options.productAnalyticsService } : {}),
    ...(options?.accountSettingsStore ? { accountSettingsStore: options.accountSettingsStore } : {}),
    ...(options?.getProxyService ? { getProxyService: options.getProxyService } : {}),
    ...(options?.pushPublisherService ? { pushPublisherService: options.pushPublisherService } : {}),
    ...(options?.personalChatScope ? { personalChatScope: options.personalChatScope } : {}),
    ...(options?.attachmentUploads ? { attachmentUploads: options.attachmentUploads } : {}),
    ...(options?.workToolsStateService ? { workToolsStateService: options.workToolsStateService } : {}),
    ...(options?.builtInBrowserService ? { builtInBrowserService: options.builtInBrowserService } : {}),
    ...(options?.remoteCommandResultMaxBytes != null
      ? { remoteCommandResultMaxBytes: options.remoteCommandResultMaxBytes }
      : {}),
    logger,
  } as any);
  return { service, ptyService, sessionService, externalSessionsService: options?.externalSessionsService, logger };
}

function makePairingConnectInfo(
  addressCandidates: SyncPairingConnectInfo["addressCandidates"] = [{ host: "10.0.0.2", kind: "lan" }],
): SyncPairingConnectInfo {
  return {
    hostIdentity: {
      deviceId: "host-device",
      siteId: "host-site",
      name: "Arul's Mac Studio",
      platform: "macOS",
      deviceType: "desktop",
    },
    port: 8787,
    addressCandidates,
  };
}

describe("createSyncRemoteCommandService", () => {

  // From a DAEX Cloud computer's last save to its sleep, work from ADE Web or
  // the phone is refused before its handler, coded so the sender queues a send
  // on the account or wakes the computer for a launch; reads go on.
  describe("while the computer goes to sleep", () => {
    const calls: string[] = [];
    const recorder = (name: string) => new Proxy({}, {
      get: (_target, method) => (typeof method === "string" && method !== "then" ? (...args: unknown[]) => {
        calls.push(`${name}.${method}`);
        void args;
        return undefined;
      } : undefined),
    });
    const frozenService = () => createService({
      agentChatService: recorder("agentChat"),
      chatLaunchService: recorder("chatLaunch"),
      laneService: recorder("lane"),
      laneEnvironmentService: recorder("laneEnvironment"),
      gitService: recorder("git"),
      ptyService: recorder("pty") as Record<string, unknown>,
      personalChatScope: recorder("personalChats") as never,
    }).service;

    it.each([
      ["a chat turn", "chat.send", { sessionId: "chat-1", text: "hi" }],
      ["a steer", "chat.steer", { sessionId: "chat-1", text: "and this" }],
      ["a new chat", "chat.create", { laneId: "lane-1", provider: "codex" }],
      ["a new-lane launch", "chat.startLaunch", { launchId: "launch-1" }],
      ["a launch's retry", "chat.retryLaunch", { launchId: "launch-1" }],
      ["a lane", "lanes.create", { name: "new" }],
      ["a lane's setup", "lanes.initEnv", { laneId: "lane-1" }],
      ["a terminal", "work.startCliSession", { laneId: "lane-1" }],
      ["a quick command", "work.runQuickCommand", { laneId: "lane-1", command: "ls" }],
      ["text for a terminal", "work.sendToSession", { sessionId: "pty-1", text: "ls\n" }],
      ["a file written", "files.writeTextAtomic", { path: "a.txt", text: "x" }],
      ["a commit", "git.commit", { laneId: "lane-1", message: "m" }],
      ["a personal chat's turn", "personalChats.send", { sessionId: "personal-1", text: "hi" }],
      ["a personal chat's delete", "personalChats.delete", { sessionId: "personal-1" }],
      ["a personal chat's interrupt", "personalChats.interrupt", { sessionId: "personal-1" }],
    ])("refuses %s (%s) with computer_sleeping before it changes anything", async (_name, action, args) => {
      calls.length = 0;
      const service = frozenService();
      freezeCloudComputerForIdleSleep(Date.now(), 60_000);
      try {
        await expect(service.execute(makePayload(action, args))).rejects.toMatchObject({ code: "computer_sleeping" });
        expect(calls).toEqual([]);
      } finally {
        liftCloudDeleteFreeze();
      }
    });

    it("lets a read through", async () => {
      calls.length = 0;
      const service = frozenService();
      freezeCloudComputerForIdleSleep(Date.now(), 60_000);
      try {
        await service.execute(makePayload("lanes.list", {})).catch(() => undefined);
        expect(calls.some((call) => call.startsWith("lane."))).toBe(true);
      } finally {
        liftCloudDeleteFreeze();
      }
    });
  });
  it("requires an explicit batch approval decision instead of turning malformed input into a denial", async () => {
    const resolveCrossMachineBatchMoveApproval = vi.fn();
    const { service } = createService({ agentChatService: { resolveCrossMachineBatchMoveApproval } });

    for (const approve of [undefined, null, "yes"]) {
      await expect(service.execute(makePayload("chat.resolveCrossMachineBatchMoveApproval", {
        batchId: "batch-1",
        ...(approve === undefined ? {} : { approve }),
      }))).rejects.toThrow(/requires a boolean approve value/);
    }
    expect(resolveCrossMachineBatchMoveApproval).not.toHaveBeenCalled();

    await service.execute(makePayload("chat.resolveCrossMachineBatchMoveApproval", {
      batchId: "batch-1",
      approve: false,
    }));
    expect(resolveCrossMachineBatchMoveApproval).toHaveBeenCalledWith({ batchId: "batch-1", approve: false });
  });

  it("restricts credential-backed CLI launches to paired controllers", () => {
    const { service } = createService();

    expect(service.getDescriptor("work.startCliSession")?.policy).toEqual({
      viewerAllowed: false,
      controllerAllowed: true,
      queueable: true,
    });
  });

  it("reads only valid CTO home records from the repository account scope", async () => {
    const accountSettingsStore = {
      get: vi.fn().mockReturnValue({ version: 2, deviceId: "device-1", name: "Old shape" }),
    };
    const { service } = createService({ accountSettingsStore });

    await expect(service.execute(makePayload("cto.getHomeMachine", {
      gitOriginUrl: "git@github.com:Owner/Repo.git",
    }))).resolves.toEqual({ available: true, value: null });
    expect(accountSettingsStore.get).toHaveBeenCalledWith("repo:github.com/owner/repo", "cto.homeMachine");
    await expect(service.execute(makePayload("cto.getHomeMachine", { gitOriginUrl: null })))
      .resolves.toEqual({ available: false, value: null });
    expect(accountSettingsStore.get).toHaveBeenCalledTimes(1);
  });

  it("writes the shared CTO home record under the normalized repository scope", async () => {
    const homes = new Map<string, unknown>();
    const accountSettingsStore = {
      set: vi.fn((scope: string, _key: string, value: unknown) => homes.set(scope, value)),
      get: (scope: string) => homes.get(scope),
      list: () => [],
    };
    const { service } = createService({ accountSettingsStore });

    const result = await service.execute(makePayload("cto.setHomeMachine", {
      gitOriginUrl: "https://github.com/Owner/Repo.git",
      record: { deviceId: "device-2", name: "Build Mac", hostname: "build.local" },
    })) as { ok: boolean; value: { version: number; deviceId: string; name: string; hostname: string | null; chosenAt: string } };

    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({ version: 1, deviceId: "device-2", name: "Build Mac", hostname: "build.local" });
    expect(result.value.chosenAt).not.toBe("");
    expect(accountSettingsStore.set).toHaveBeenCalledWith("repo:github.com/owner/repo", "cto.homeMachine", result.value);
    await expect(service.execute(makePayload("cto.setHomeMachine", {
      gitOriginUrl: "https://github.com/Owner/Repo.git",
      record: { deviceId: "device-2", name: "  " },
    }))).rejects.toThrow(/record\.deviceId and record\.name/);
    expect(accountSettingsStore.set).toHaveBeenCalledTimes(1);
  });

  it("validates a phone's chat.startLaunch with the chat.create / chat.send parsers and hands it to the launch service", async () => {
    const start = vi.fn(async (args: unknown) => ({ launchId: (args as { launchId: string }).launchId, phase: "running" }));
    const { service } = createService({
      agentChatService: { getAvailableModels: vi.fn().mockResolvedValue([]) },
      chatLaunchService: { start, list: vi.fn(() => []) },
    });
    const launchId = "6f1c2a4e-1b2c-4d5e-8f90-123456789abc";
    await service.execute(makePayload("chat.startLaunch", {
      kind: "chat",
      mode: "foreground",
      launchId,
      laneId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      laneName: "fix-flaky-test",
      prompt: "fix the flaky test",
      chat: {
        create: { provider: "codex", model: "openai/gpt-5.6-sol", laneId: "ignored", sessionId: "ignored" },
        message: { text: "fix the flaky test", sessionId: "ignored" },
      },
    }));
    expect(start).toHaveBeenCalledTimes(1);
    const args = start.mock.calls[0]![0] as Record<string, any>;
    expect(args).toMatchObject({ kind: "chat", launchId, laneName: "fix-flaky-test" });
    expect(args.chat.create).toMatchObject({ provider: "codex", model: "openai/gpt-5.6-sol" });
    expect(args.chat.create.laneId).toBeUndefined();
    expect(args.chat.create.sessionId).toBeUndefined();
    expect(args.chat.message).toEqual({ text: "fix the flaky test" });

    await expect(service.execute(makePayload("chat.startLaunch", { kind: "chat", launchId, prompt: "x" })))
      .rejects.toThrow(/chat.create and chat.message/);
    await expect(service.execute(makePayload("chat.listLaunches"))).resolves.toEqual([]);
  });

  it("strips a client-sent runtimeActor from chat.create and chat.startLaunch before the chat service sees it", async () => {
    const createSession = vi.fn(async (_args: Record<string, unknown>) => ({ id: "chat-1", laneId: "lane-1", provider: "codex", model: "openai/gpt-5.5" }));
    const getSessionSummary = vi.fn().mockResolvedValue({ sessionId: "chat-1", laneId: "lane-1" });
    const start = vi.fn(async (args: unknown) => ({ launchId: (args as { launchId: string }).launchId, phase: "running" }));
    const { service } = createService({
      agentChatService: { createSession, getSessionSummary, getAvailableModels: vi.fn().mockResolvedValue([]) },
      chatLaunchService: { start, list: vi.fn(() => []) },
    });

    await service.execute(makePayload("chat.create", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      runtimeActor: { kind: "cto" },
    }));
    expect(createSession).toHaveBeenCalledTimes(1);
    const created = createSession.mock.calls[0]![0] as Record<string, unknown>;
    expect(created).toMatchObject({ laneId: "lane-1", provider: "codex", model: "openai/gpt-5.5" });
    expect(created).not.toHaveProperty("runtimeActor");

    await service.execute(makePayload("chat.startLaunch", {
      kind: "chat",
      mode: "foreground",
      launchId: "6f1c2a4e-1b2c-4d5e-8f90-123456789abc",
      laneId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      laneName: "fix-flaky-test",
      prompt: "fix the flaky test",
      runtimeActor: { kind: "cto" },
      chat: {
        create: { provider: "codex", model: "openai/gpt-5.5", runtimeActor: { kind: "cto" } },
        message: { text: "fix the flaky test" },
      },
    }));
    expect(start).toHaveBeenCalledTimes(1);
    const launch = start.mock.calls[0]![0] as Record<string, any>;
    expect(launch).not.toHaveProperty("runtimeActor");
    expect(launch.chat.create).toMatchObject({ provider: "codex", model: "openai/gpt-5.5" });
    expect(launch.chat.create).not.toHaveProperty("runtimeActor");
  });

  it("rejects an oversized Cursor Cloud artifact before returning it to a peer", async () => {
    const downloadCursorCloudArtifact = vi.fn().mockResolvedValue({
      path: "build.zip",
      contents: "",
      mimeType: null,
      sizeBytes: CURSOR_CLOUD_ARTIFACT_MAX_BYTES + 1,
    });
    const { service } = createService({
      aiIntegrationService: { downloadCursorCloudArtifact },
    });

    await expect(service.execute(makePayload("ai.downloadCursorCloudArtifact", {
      agentId: "agent-1",
      path: "build.zip",
    }))).rejects.toThrow(/too large to transfer/i);
    expect(downloadCursorCloudArtifact).toHaveBeenCalledWith({ agentId: "agent-1", path: "build.zip" });
  });

  it("advertises Cursor Cloud writes as controller-only and invalidates fleet reads", async () => {
    const invalidateCache = vi.fn();
    const createCursorCloudRun = vi.fn().mockResolvedValue({ agent: { agentId: "agent-1" }, run: { runId: "run-1" } });
    const cursorCloudFollowUp = vi.fn().mockResolvedValue({ runId: "run-2", status: "running" });
    const { service } = createService({
      aiIntegrationService: { createCursorCloudRun },
      agentChatService: { cursorCloudFollowUp },
      cursorCloudFleetService: { invalidateCache },
    });

    for (const action of [
      "ai.createCursorCloudRun",
      "ai.archiveCursorCloudAgent",
      "ai.unarchiveCursorCloudAgent",
      "ai.deleteCursorCloudAgent",
      "ai.cancelCursorCloudRun",
      "ai.cursorCloudFollowUp",
      "ai.cursorCloudResolveLane",
      "ai.cursorCloudPullIntoLane",
      "ai.cursorCloudStopRun",
    ]) {
      expect(service.getDescriptor(action)).toEqual(expect.objectContaining({
        policy: expect.objectContaining({ viewerAllowed: false, controllerAllowed: true }),
      }));
    }

    await service.execute(makePayload("ai.createCursorCloudRun", {
      promptText: "launch",
      repoUrl: "https://github.com/acme/project",
    }));
    await service.execute(makePayload("ai.cursorCloudFollowUp", {
      agentId: "agent-1",
      prompt: "continue",
    }));
    expect(invalidateCache).toHaveBeenCalledTimes(2);
  });

  it("rejects an invalid Cursor Cloud tier before invoking create", async () => {
    const createCursorCloudRun = vi.fn();
    const { service } = createService({ aiIntegrationService: { createCursorCloudRun } });

    await expect(service.execute(makePayload("ai.createCursorCloudRun", {
      promptText: "launch",
      repoUrl: "https://github.com/acme/project",
      modelId: "cursor/composer-cloud",
      serviceTier: "turbo",
    }))).rejects.toThrow("serviceTier must be 'fast', 'standard', null, or omitted");
    expect(createCursorCloudRun).not.toHaveBeenCalled();
  });

  it("serves machine Attention to paired viewers without project context", async () => {
    const snapshot = {
      contractVersion: 1,
      scope: "machine",
      streamId: "machine:host-1",
      revision: 7,
      generatedAt: "2026-07-29T12:00:00.000Z",
      items: [],
      tombstones: [],
    };
    const getMachineAttentionSnapshot = vi.fn().mockResolvedValue(snapshot);
    const acknowledgeMachineAttention = vi.fn().mockResolvedValue(undefined);
    const { service } = createService({
      pushPublisherService: {
        getMachineAttentionSnapshot,
        acknowledgeMachineAttention,
      },
    });

    expect(service.getDescriptor("attention.getMachineSnapshot")).toEqual({
      action: "attention.getMachineSnapshot",
      scope: "runtime",
      policy: { viewerAllowed: true },
    });
    await expect(
      service.execute(makePayload("attention.getMachineSnapshot")),
    ).resolves.toEqual(snapshot);
    expect(getMachineAttentionSnapshot).toHaveBeenCalledTimes(1);

    expect(service.getDescriptor("attention.acknowledgeMachine")).toEqual({
      action: "attention.acknowledgeMachine",
      scope: "runtime",
      policy: { viewerAllowed: true, queueable: false },
    });
    await expect(service.execute(makePayload("attention.acknowledgeMachine", {
      itemIds: [" item-1 ", "", 42],
      sourceRevisions: { "item-1": 7 },
      expectedAccountOwnerId: "account-a",
      seenAt: "2026-07-29T12:01:00.000Z",
    }))).resolves.toEqual({ ok: true });
    expect(acknowledgeMachineAttention).toHaveBeenCalledWith({
      itemIds: ["item-1"],
      sourceRevisions: { "item-1": 7 },
      expectedAccountOwnerId: "account-a",
      seenAt: "2026-07-29T12:01:00.000Z",
    });

    await expect(service.execute(makePayload("attention.acknowledgeMachine", {
      itemIds: ["item-1"],
      sourceRevisions: {},
      expectedAccountOwnerId: "account-a",
    }))).rejects.toThrow("requires the source revision for every item");
    await expect(service.execute(makePayload("attention.acknowledgeMachine", {
      itemIds: ["item-1"],
      sourceRevisions: { "item-1": 7 },
    }))).rejects.toThrow("requires the machine snapshot account owner");
    await expect(service.execute(makePayload("attention.acknowledgeMachine", {
      itemIds: ["item-1"],
      sourceRevisions: { "item-1": 7 },
      expectedAccountOwnerId: null,
      dismissedAt: "2026-07-29T12:02:00.000Z",
    }))).resolves.toEqual({ ok: true });
    expect(acknowledgeMachineAttention).toHaveBeenLastCalledWith({
      itemIds: ["item-1"],
      sourceRevisions: { "item-1": 7 },
      expectedAccountOwnerId: null,
      dismissedAt: "2026-07-29T12:02:00.000Z",
    });
  });

  it("forwards explicit push-to-start clears and rejects set-plus-clear conflicts", async () => {
    const handleDeviceRegistered = vi.fn().mockResolvedValue({ ok: true });
    const { service } = createService({
      pushPublisherService: { handleDeviceRegistered },
    });

    await service.execute(makePayload("push.registerDevice", {
      deviceId: "phone-1",
      bundleId: "com.ade.ios",
      apsEnvironment: "sandbox",
      clearPushToStartToken: true,
    }));
    expect(handleDeviceRegistered).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: "phone-1",
      pushToStartToken: null,
      clearPushToStartToken: true,
    }));

    await expect(service.execute(makePayload("push.registerDevice", {
      deviceId: "phone-1",
      bundleId: "com.ade.ios",
      apsEnvironment: "sandbox",
      pushToStartToken: "ab",
      clearPushToStartToken: true,
    }))).rejects.toThrow("cannot set and clear pushToStartToken together.");
  });

  it("routes Graph fan-out reads through batched sync and detail commands", async () => {
    const statuses = {
      "lane-1": { hasUpstream: true, upstreamState: "tracking" },
      "lane-2": null,
    };
    const detail = {
      status: { prId: "pr-1", isMergeable: true },
      checks: [{ id: "check-1" }],
      reviews: [{ id: "review-1" }],
      comments: [{ id: "comment-1" }],
    };
    const getSyncStatuses = vi.fn().mockResolvedValue(statuses);
    const getDetailBundle = vi.fn().mockResolvedValue(detail);
    const { service } = createService({
      gitService: { getSyncStatuses },
      prService: { getDetailBundle },
    });

    await expect(service.execute(makePayload("git.getSyncStatuses", {
      laneIds: [" lane-1 ", "", "lane-2"],
    }))).resolves.toEqual(statuses);
    await expect(service.execute(makePayload("prs.getDetailBundle", {
      prId: " pr-1 ",
    }))).resolves.toEqual(detail);

    expect(getSyncStatuses).toHaveBeenCalledWith({ laneIds: ["lane-1", "lane-2"] });
    expect(getDetailBundle).toHaveBeenCalledWith("pr-1");

    getSyncStatuses.mockResolvedValue({});
    await expect(service.execute(makePayload("git.getSyncStatuses", {
      laneIds: [],
    }))).resolves.toEqual({});
    expect(getSyncStatuses).toHaveBeenLastCalledWith({ laneIds: [] });
  });

  it("caps ai.getStatus probes at 30 seconds", async () => {
    vi.useFakeTimers();
    const getStatus = vi.fn(() => new Promise<never>(() => {}));
    const { service } = createService({
      aiIntegrationService: {
        getStatus,
        getDailyUsageBatch: vi.fn(() => new Map()),
        getFeatureFlag: vi.fn(() => false),
        getDailyBudgetLimit: vi.fn(() => null),
      },
    });
    try {
      const result = expect(
        service.execute(makePayload("ai.getStatus", { force: true })),
      ).rejects.toThrow("ai.getStatus timed out after 30000ms");
      await vi.advanceTimersByTimeAsync(30_000);
      await result;
      expect(getStatus).toHaveBeenCalledWith({
        force: true,
        refreshOpenCodeInventory: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting for transcript pulls when the execution signal aborts", async () => {
    const getChatTranscriptPage = vi.fn(() => new Promise<never>(() => {}));
    const { service } = createService({
      agentChatService: { getChatTranscriptPage },
    });
    const controller = new AbortController();
    const pending = service.execute(
      makePayload("chat.getTranscript", { sessionId: "chat-1", cursorKind: "byte" }),
      { signal: controller.signal },
    );
    controller.abort(new Error("peer closed"));
    await expect(pending).rejects.toThrow("peer closed");
    expect(getChatTranscriptPage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "chat-1",
      signal: controller.signal,
    }));
  });

  it("serializes stable byte cursors from bounded transcript pages", async () => {
    const getChatTranscriptPage = vi.fn().mockResolvedValue({
      sessionId: "chat-1",
      entries: [{ role: "user", text: "older", timestamp: "2026-07-24T10:00:00.000Z" }],
      truncated: true,
      totalEntries: 1,
      nextCursor: 320_000,
      cursorKind: "byte",
    });
    const { service } = createService({
      agentChatService: { getChatTranscriptPage },
    });

    await expect(service.execute(makePayload("chat.getTranscript", {
      sessionId: "chat-1",
      cursor: "400000",
      cursorKind: "byte",
      limit: 20,
      maxChars: 50_000,
    }))).resolves.toMatchObject({
      nextCursor: "320000",
      cursorKind: "byte",
    });
    expect(getChatTranscriptPage).toHaveBeenCalledWith({
      sessionId: "chat-1",
      beforeOffset: 400_000,
      limit: 20,
      maxChars: 50_000,
    });
  });

  it("keeps dense index cursors for clients that do not opt into byte paging", async () => {
    const getChatTranscript = vi.fn().mockResolvedValue({
      sessionId: "chat-1",
      entries: [{ role: "user", text: "tail", timestamp: "2026-07-24T10:00:00.000Z" }],
      truncated: true,
      totalEntries: 5,
    });
    const getChatTranscriptPage = vi.fn();
    const { service } = createService({
      agentChatService: { getChatTranscript, getChatTranscriptPage },
    });

    await expect(service.execute(makePayload("chat.getTranscript", {
      sessionId: "chat-1",
      limit: 20,
      maxChars: 50_000,
    }))).resolves.toMatchObject({
      totalEntries: 5,
      nextCursor: "4",
    });
    expect(getChatTranscriptPage).not.toHaveBeenCalled();
  });

  it("propagates abort signals into personal transcript history reads", async () => {
    const call = vi.fn(() => new Promise<never>(() => {}));
    const { service } = createService({
      personalChatScope: { call },
    });
    const controller = new AbortController();
    const pending = service.execute(
      makePayload("personalChats.getEventHistory", { sessionId: "personal-1" }),
      { signal: controller.signal },
    );
    controller.abort(new Error("viewer changed chats"));

    await expect(pending).rejects.toThrow("viewer changed chats");
    expect(call).toHaveBeenCalledWith(
      "getEventHistory",
      { sessionId: "personal-1" },
      controller.signal,
    );
  });

  it("forwards bounded GitHub history pagination for mobile PR lists", async () => {
    const getGithubSnapshot = vi.fn().mockResolvedValue({ repoPullRequests: [] });
    const { service } = createService({ prService: { getGithubSnapshot } });

    await service.execute(makePayload("prs.getGitHubSnapshot", {
      includeExternalClosed: true,
      historyPageLimit: 4.8,
      revalidate: false,
      includeStateCounts: true,
    }));

    expect(getGithubSnapshot).toHaveBeenCalledWith({
      force: false,
      automaticRefresh: false,
      includeExternalClosed: true,
      historyPageLimit: 4,
      revalidate: false,
      includeStateCounts: true,
    });
  });

  it("forwards the automatic-refresh opt-out for remote GitHub snapshot reads", async () => {
    const getGithubSnapshot = vi.fn().mockResolvedValue({ repoPullRequests: [] });
    const { service } = createService({ prService: { getGithubSnapshot } });

    // A remote poller asking for a forced snapshot must still respect the
    // host's GitHub failure ladder; a remote client that omits the field (an
    // older mobile build) keeps today's user-initiated bypass.
    await service.execute(makePayload("prs.getGitHubSnapshot", {
      force: true,
      automaticRefresh: true,
    }));
    expect(getGithubSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ force: true, automaticRefresh: true }),
    );

    await service.execute(makePayload("prs.getGitHubSnapshot", { force: true }));
    expect(getGithubSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ force: true, automaticRefresh: false }),
    );
  });

  it("routes GitHub stack reads and mutations with typed repository arguments", async () => {
    const listGithubStacks = vi.fn().mockReturnValue([]);
    const createGithubStack = vi.fn().mockResolvedValue({ number: 12 });
    const unstackGithubStack = vi.fn().mockResolvedValue(null);
    const { service } = createService({
      prService: {
        listGithubStacks,
        createGithubStack,
        unstackGithubStack,
      },
    });

    await service.execute(makePayload("prs.listGithubStacks", {
      repoOwner: "arul28",
      repoName: "ADE",
    }));
    await service.execute(makePayload("prs.createGithubStack", {
      repoOwner: "arul28",
      repoName: "ADE",
      pullRequests: [964, 965],
    }));
    await service.execute(makePayload("prs.unstackGithubStack", {
      stackNumber: 12,
    }));

    expect(listGithubStacks).toHaveBeenCalledWith({
      repo: { owner: "arul28", name: "ADE" },
    });
    expect(createGithubStack).toHaveBeenCalledWith({
      repo: { owner: "arul28", name: "ADE" },
      pullRequests: [964, 965],
    });
    expect(unstackGithubStack).toHaveBeenCalledWith({ stackNumber: 12 });
  });

  it("serves the cross-client usage snapshot to paired mobile and web clients", async () => {
    const getAdeUsageStats = vi.fn().mockResolvedValue({ generatedAt: "2026-07-09T12:00:00.000Z", daily: [] });
    const quotaSnapshot = { windows: [], lastPolledAt: "2026-07-09T12:00:00.000Z", errors: [] };
    const getUsageSnapshot = vi.fn(() => quotaSnapshot);
    const forceRefresh = vi.fn(async () => ({ ...quotaSnapshot, lastPolledAt: "2026-07-09T12:01:00.000Z" }));
    const { service } = createService({ usageTrackingService: { getAdeUsageStats, getUsageSnapshot, forceRefresh } });

    expect(service.getDescriptor("usage.getAdeStats")).toEqual({
      action: "usage.getAdeStats",
      scope: "project",
      policy: { viewerAllowed: true },
    });
    await expect(service.execute(makePayload("usage.getAdeStats", { preset: "year" }))).resolves.toEqual({
      generatedAt: "2026-07-09T12:00:00.000Z",
      daily: [],
    });
    expect(getAdeUsageStats).toHaveBeenCalledWith({ preset: "year" });
    await expect(service.execute(makePayload("usage.getAdeStats", { preset: "decade" }))).rejects.toThrow(
      "usage.getAdeStats preset must be today, 7d, 30d, year, or all.",
    );
    expect(service.getDescriptor("usage.getQuotaSnapshot")).toEqual({
      action: "usage.getQuotaSnapshot",
      scope: "runtime",
      policy: { viewerAllowed: true },
    });
    expect(service.getDescriptor("usage.refreshQuota")).toEqual({
      action: "usage.refreshQuota",
      scope: "runtime",
      policy: { viewerAllowed: true },
    });
    await expect(service.execute(makePayload("usage.getQuotaSnapshot"))).resolves.toEqual(quotaSnapshot);
    await expect(service.execute(makePayload("usage.refreshQuota"))).resolves.toMatchObject({
      lastPolledAt: "2026-07-09T12:01:00.000Z",
    });
    expect(getUsageSnapshot).toHaveBeenCalledTimes(1);
    expect(forceRefresh).toHaveBeenCalledWith({ allowInteractiveAuth: false });

    getAdeUsageStats.mockClear();
    await service.execute(makePayload("usage.getAdeStats", { preset: "7d", scope: "project" }));
    expect(getAdeUsageStats).toHaveBeenCalledWith({ preset: "7d", scope: "project" });
    await expect(service.execute(makePayload("usage.getAdeStats", { scope: "galaxy" }))).rejects.toThrow(
      "usage.getAdeStats scope must be account, machine, or project.",
    );
    // `account` is a real scope now, so it must reach the service rather than
    // being rejected alongside nonsense values.
    getAdeUsageStats.mockClear();
    await service.execute(makePayload("usage.getAdeStats", { preset: "7d", scope: "account" }));
    expect(getAdeUsageStats).toHaveBeenCalledWith({ preset: "7d", scope: "account" });
    getAdeUsageStats.mockClear();
    await service.execute(makePayload("usage.getAdeStats", {
      since: "2026-07-01T00:00:00.000Z",
      until: "2026-07-08T00:00:00.000Z",
    }));
    expect(getAdeUsageStats).toHaveBeenCalledWith({
      since: "2026-07-01T00:00:00.000Z",
      until: "2026-07-08T00:00:00.000Z",
    });
    await expect(service.execute(makePayload("usage.getAdeStats", { since: "not-a-date" }))).rejects.toThrow(
      "usage.getAdeStats since must be an ISO timestamp.",
    );
    await expect(service.execute(makePayload("usage.getAdeStats", { until: "not-a-date" }))).rejects.toThrow(
      "usage.getAdeStats until must be an ISO timestamp.",
    );
  });

  it("uses the typed reset-credit host contract", async () => {
    const consumeResetCredit = vi.fn(async ({ accountId }: { accountId: string }) => ({
      ok: true,
      accountId,
    }));
    const { service } = createService({ usageTrackingService: { consumeResetCredit } });

    // Spending a credit is a controller-only mutation: viewers must not reach
    // it, but a paired phone pressing "Use reset" is an interactive controller
    // and the host rejects every peer when `controllerAllowed` is missing.
    expect(service.getDescriptor("usage.consumeResetCredit")).toEqual({
      action: "usage.consumeResetCredit",
      scope: "runtime",
      policy: { viewerAllowed: false, controllerAllowed: true },
    });
    await expect(service.execute(makePayload("usage.consumeResetCredit", { accountId: "codex:work" })))
      .resolves.toEqual({ ok: true, accountId: "codex:work" });
    expect(consumeResetCredit).toHaveBeenCalledWith({ accountId: "codex:work" });
  });

  it("lets a paired phone set the folder for new lanes, answered by the publishing brain only", async () => {
    const { service } = createService();

    // The phone shows "Use for new lanes" only when this descriptor allows a
    // controller, and sends it to the computer that holds the folder.
    expect(service.getDescriptor("projects.setMainCheckout")).toEqual({
      action: "projects.setMainCheckout",
      scope: "runtime",
      policy: { viewerAllowed: false, controllerAllowed: true, queueable: false },
    });
    // A brain that does not publish this computer's projects says so.
    await expect(service.execute(makePayload("projects.setMainCheckout", { checkoutId: "project-1" })))
      .resolves.toMatchObject({ ok: false, code: "not_publishing" });
  });

  it("registers CTO-gated Linear credential commands and refreshes status after each mutation", async () => {
    let token: string | null = null;
    let authMode: "manual" | "oauth" | null = null;
    let tokenExpiresAt: string | null = null;
    const linearCredentialService = {
      getStatus: vi.fn(() => ({
        tokenStored: token != null,
        authMode,
        tokenExpiresAt,
        oauthConfigured: true,
      })),
      setToken: vi.fn((nextToken: string) => {
        token = nextToken;
        authMode = "manual";
        tokenExpiresAt = null;
      }),
      setOAuthToken: vi.fn((next: { accessToken: string; expiresAt?: string | null }) => {
        token = next.accessToken;
        authMode = "oauth";
        tokenExpiresAt = next.expiresAt ?? null;
      }),
      clearToken: vi.fn(() => {
        token = null;
        authMode = null;
        tokenExpiresAt = null;
      }),
    };
    const getConnectionStatus = vi.fn(async () => token === "invalid-token"
      ? {
          connected: false,
          viewerId: null,
          viewerName: null,
          organizationId: null,
          organizationName: null,
          organizationUrlKey: null,
          organizationLogoUrl: null,
          message: "Linear rejected the API key.",
        }
      : {
          connected: true,
          viewerId: "viewer-1",
          viewerName: "Ada",
          organizationId: "org-1",
          organizationName: "Acme",
          organizationUrlKey: "acme",
          organizationLogoUrl: "https://example.com/acme.png",
          message: null,
        });
    const startExternalSession = vi.fn(async () => ({
      sessionId: "linear-oauth-mobile-1",
      authorizeUrl: "https://linear.app/oauth/authorize?state=state-1",
      expiresAt: "2026-07-18T12:05:00.000Z",
    }));
    const completeExternalSession = vi.fn(async () => {
      linearCredentialService.setOAuthToken({
        accessToken: "oauth-access-token",
        expiresAt: "2026-07-18T14:00:00.000Z",
      });
      return { ok: true as const };
    });
    const { service } = createService({
      linearCredentialService,
      linearOAuthService: { startExternalSession, completeExternalSession },
      getLinearIssueTracker: () => ({ getConnectionStatus }),
    });
    // The interactive OAuth pair stays open to paired viewers; the two direct
    // credential-store writers are host-local only (C12-sec).
    const viewerMutationActions = [
      "cto.startLinearMobileOAuth",
      "cto.completeLinearMobileOAuth",
    ] as const;
    const credentialWriteActions = [
      "cto.setLinearToken",
      "cto.clearLinearToken",
    ] as const;

    for (const action of viewerMutationActions) {
      expect(service.getDescriptor(action)).toEqual({
        action,
        scope: "project",
        policy: { viewerAllowed: true },
      });
    }
    for (const action of credentialWriteActions) {
      expect(service.getDescriptor(action)).toEqual({
        action,
        scope: "project",
        policy: { viewerAllowed: false },
      });
    }

    await expect(service.execute(makePayload("cto.startLinearMobileOAuth"))).resolves.toEqual({
      sessionId: "linear-oauth-mobile-1",
      authorizeUrl: "https://linear.app/oauth/authorize?state=state-1",
      expiresAt: "2026-07-18T12:05:00.000Z",
    });
    expect(startExternalSession).toHaveBeenCalledWith({
      redirectUri: "https://ade-github-webhook-relay.arulsharma1028.workers.dev/linear/oauth/callback",
    });

    await expect(service.execute(makePayload("cto.completeLinearMobileOAuth", {
      sessionId: "linear-oauth-mobile-1",
      code: "authorization-code",
      state: "state-1",
    }))).resolves.toMatchObject({
      tokenStored: true,
      connected: true,
      authMode: "oauth",
      viewerName: "Ada",
      organizationName: "Acme",
    });
    expect(completeExternalSession).toHaveBeenCalledWith({
      sessionId: "linear-oauth-mobile-1",
      code: "authorization-code",
      state: "state-1",
    });

    await expect(service.execute(makePayload("cto.setLinearToken", {
      token: "manual-token",
    }))).resolves.toMatchObject({
      tokenStored: true,
      connected: true,
      authMode: "manual",
    });
    expect(linearCredentialService.setToken).toHaveBeenLastCalledWith("manual-token");

    await expect(service.execute(makePayload("cto.setLinearToken", {
      token: "invalid-token",
    }))).resolves.toMatchObject({
      tokenStored: true,
      connected: false,
      authMode: "manual",
      message: "Linear rejected the API key.",
    });

    await expect(service.execute(makePayload("cto.clearLinearToken"))).resolves.toMatchObject({
      tokenStored: false,
      connected: false,
      authMode: null,
      message: "Linear token not configured.",
    });
    expect(linearCredentialService.clearToken).toHaveBeenCalledTimes(1);
  });

  it("keeps the existing Linear connection when a mobile OAuth reconnect fails", async () => {
    // Regression for the /quality F4 finding: an already-connected user taps
    // Reconnect and the fresh exchange fails (state mismatch / transient). The
    // stored token is untouched, so the command must report the ACTUAL status
    // (still connected) with the failure reason attached — never a false
    // disconnected status that wipes the connected UI.
    const linearCredentialService = {
      getStatus: vi.fn(() => ({
        tokenStored: true,
        authMode: "oauth" as const,
        tokenExpiresAt: "2026-07-18T14:00:00.000Z",
        oauthConfigured: true,
      })),
      setToken: vi.fn(),
      setOAuthToken: vi.fn(),
      clearToken: vi.fn(),
    };
    const getConnectionStatus = vi.fn(async () => ({
      connected: true,
      viewerId: "viewer-1",
      viewerName: "Ada",
      organizationId: "org-1",
      organizationName: "Acme",
      organizationUrlKey: "acme",
      organizationLogoUrl: "https://example.com/acme.png",
      message: null,
    }));
    const startExternalSession = vi.fn(async () => ({
      sessionId: "linear-oauth-mobile-2",
      authorizeUrl: "https://linear.app/oauth/authorize?state=state-2",
      expiresAt: "2026-07-18T12:05:00.000Z",
    }));
    const completeExternalSession = vi.fn(async () => ({
      ok: false as const,
      message: "Linear OAuth state did not match the active sign-in. Start a new sign-in and try again.",
    }));
    const { service } = createService({
      linearCredentialService,
      linearOAuthService: { startExternalSession, completeExternalSession },
      getLinearIssueTracker: () => ({ getConnectionStatus }),
    });

    const result = await service.execute(makePayload("cto.completeLinearMobileOAuth", {
      sessionId: "linear-oauth-mobile-2",
      code: "authorization-code",
      state: "stale-state",
    }));

    expect(result).toMatchObject({
      tokenStored: true,
      connected: true,
      authMode: "oauth",
      viewerName: "Ada",
      organizationName: "Acme",
      message: "Linear OAuth state did not match the active sign-in. Start a new sign-in and try again.",
    });
    expect(linearCredentialService.clearToken).not.toHaveBeenCalled();
  });

  it("registers sync.getWebPairingInfo and returns the configured browser pairing info", async () => {
    const syncPinStore = {
      getPin: vi.fn(() => "428193"),
      hasPin: vi.fn(() => true),
    };
    const { service } = createService({
      syncPinStore,
      getPairingConnectInfo: () => makePairingConnectInfo([
        { host: "10.0.0.2", kind: "lan" },
        { host: "wss://relay.example/connect/machine", kind: "relay" },
      ]),
      isCloudRelayEnabled: () => true,
    });

    expect(service.getSupportedActions()).toContain("sync.getWebPairingInfo");
    // Host-local only: the payload carries the raw pairing PIN.
    expect(service.getDescriptor("sync.getWebPairingInfo")).toEqual({
      action: "sync.getWebPairingInfo",
      scope: "runtime",
      policy: { viewerAllowed: false },
    });

    const result = await service.execute(makePayload("sync.getWebPairingInfo")) as SyncWebPairingInfo;

    expect(result.pairingUrl).toContain("https://app.ade-app.dev/pair#");
    expect(result).toEqual({
      pairingUrl: result.pairingUrl,
      code: "428193",
      pinConfigured: true,
      machineName: "Arul's Mac Studio",
      relayEnabled: true,
      hasRelayCandidate: true,
    });
    expect(syncPinStore.hasPin).toHaveBeenCalled();
    expect(syncPinStore.getPin).toHaveBeenCalled();
  });

  it("returns null code and pinConfigured false when sync.getWebPairingInfo has no PIN", async () => {
    const { service } = createService({
      syncPinStore: {
        getPin: vi.fn(() => null),
        hasPin: vi.fn(() => false),
      },
      getPairingConnectInfo: () => makePairingConnectInfo(),
      isCloudRelayEnabled: () => false,
    });

    const result = await service.execute(makePayload("sync.getWebPairingInfo")) as SyncWebPairingInfo;

    expect(result.pairingUrl).toContain("https://app.ade-app.dev/pair#");
    expect(result).toEqual({
      pairingUrl: result.pairingUrl,
      code: null,
      pinConfigured: false,
      machineName: "Arul's Mac Studio",
      relayEnabled: false,
      hasRelayCandidate: false,
    });
  });

  it("issues a desktop-only server grant in sync.getDesktopPairingInfo", async () => {
    const issueRuntimeHostPairingGrant = vi.fn(() => "runtime-grant-1");
    const { service } = createService({
      syncPinStore: {
        getPin: vi.fn(() => "428193"),
        hasPin: vi.fn(() => true),
      },
      getPairingConnectInfo: () => makePairingConnectInfo(),
      issueRuntimeHostPairingGrant,
    });

    expect(service.getDescriptor("sync.getDesktopPairingInfo")).toEqual({
      action: "sync.getDesktopPairingInfo",
      scope: "runtime",
      policy: { viewerAllowed: false },
    });
    const result = await service.execute(
      makePayload("sync.getDesktopPairingInfo"),
    ) as SyncWebPairingInfo;

    expect(result.pairingUrl).toContain("https://app.ade-app.dev/pair#");
    expect(issueRuntimeHostPairingGrant).toHaveBeenCalledTimes(1);
    expect(parsePairingQrText(result.pairingUrl)?.runtimeHostGrant).toBe("runtime-grant-1");
  });

  it("returns configured hidden web pairing info when only the PIN hash is available", async () => {
    const syncPinStore = {
      getPin: vi.fn(() => null),
      hasPin: vi.fn(() => true),
    };
    const { service } = createService({
      syncPinStore,
      getPairingConnectInfo: () => makePairingConnectInfo(),
      isCloudRelayEnabled: () => false,
    });

    const result = await service.execute(makePayload("sync.getWebPairingInfo")) as SyncWebPairingInfo;

    expect(result.pairingUrl).toContain("https://app.ade-app.dev/pair#");
    expect(result).toEqual({
      pairingUrl: result.pairingUrl,
      code: null,
      pinConfigured: true,
      machineName: "Arul's Mac Studio",
      relayEnabled: false,
      hasRelayCandidate: false,
    });
    expect(syncPinStore.hasPin).toHaveBeenCalled();
    expect(syncPinStore.getPin).toHaveBeenCalled();
  });

  it("routes work.resumeCliSession through the durable PTY resume path", async () => {
    const { service, ptyService } = createService();

    expect(service.getDescriptor("work.resumeCliSession")).toEqual({
      action: "work.resumeCliSession",
      scope: "project",
      policy: { viewerAllowed: true, queueable: true },
    });

    const result = await service.execute(makePayload("work.resumeCliSession", {
      sessionId: "session-1",
      cols: 999,
      rows: 1,
    }));

    expect(ptyService.resumeSession).toHaveBeenCalledWith({
      sessionId: "session-1",
      cols: 400,
      rows: 4,
    });
    expect(result).toEqual({
      sessionId: "session-1",
      ptyId: "pty-1",
      session: { id: "session-1", status: "running" },
    });
  });

  it("rejects work.resumeCliSession without a session id", async () => {
    const { service, ptyService } = createService();

    await expect(service.execute(makePayload("work.resumeCliSession"))).rejects.toThrow(
      "work.resumeCliSession requires sessionId.",
    );
    expect(ptyService.resumeSession).not.toHaveBeenCalled();
  });

  it("routes queue-aware interruption and cancelled-queue recovery", async () => {
    const interrupt = vi.fn(async ({ mode = "stop_and_clear" }) => ({
      mode,
      cancelledQueuedCount: mode === "stop_and_clear" ? 2 : 0,
      ...(mode === "stop_and_clear"
        ? { recoveryId: "recovery-1", recoveryExpiresAt: "2026-07-27T12:00:08.000Z" }
        : {}),
    }));
    const restoreCancelledQueue = vi.fn(async () => ({
      restored: true,
      restoredCount: 2,
    }));
    const { service } = createService({
      agentChatService: { interrupt, restoreCancelledQueue },
    });

    await expect(service.execute(makePayload("chat.interruptWithQueueMode", {
      sessionId: "chat-1",
      mode: "stop_only",
    }))).resolves.toEqual({
      ok: true,
      mode: "stop_only",
      cancelledQueuedCount: 0,
    });
    expect(interrupt).toHaveBeenCalledWith({
      sessionId: "chat-1",
      mode: "stop_only",
    });

    await expect(service.execute(makePayload("chat.restoreCancelledQueue", {
      sessionId: "chat-1",
      recoveryId: "recovery-1",
    }))).resolves.toEqual({
      ok: true,
      restored: true,
      restoredCount: 2,
    });
    expect(restoreCancelledQueue).toHaveBeenCalledWith({
      sessionId: "chat-1",
      recoveryId: "recovery-1",
    });

    await expect(service.execute(makePayload("chat.interrupt", {
      sessionId: "chat-1",
      mode: "discard_everything",
    }))).rejects.toThrow(/known stop mode/);
    await expect(service.execute(makePayload("chat.restoreCancelledQueue", {
      sessionId: "chat-1",
    }))).rejects.toThrow(/requires recoveryId/);
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(restoreCancelledQueue).toHaveBeenCalledTimes(1);
  });

  it("forwards only a Cursor Cloud reasoning effort the caller actually sent", async () => {
    const openCursorCloudChat = vi.fn(async (_args: Record<string, unknown>) => (
      { sessionId: "chat-1", session: {} }
    ));
    const { service } = createService({ agentChatService: { openCursorCloudChat } });

    await service.execute(makePayload("ai.openCursorCloudChat", {
      cloudAgentId: "agt_1",
      laneId: "lane-1",
      reasoningEffort: "high",
    }));
    // An omitted control must leave the session default alone: forwarding it as
    // null clears the reasoning effort on every mobile, web, and relay call.
    await service.execute(makePayload("ai.openCursorCloudChat", {
      cloudAgentId: "agt_1",
      laneId: "lane-1",
    }));

    expect(openCursorCloudChat.mock.calls[0]?.[0]).toEqual({
      cloudAgentId: "agt_1",
      laneId: "lane-1",
      reasoningEffort: "high",
    });
    expect(openCursorCloudChat.mock.calls[1]?.[0]).toEqual({
      cloudAgentId: "agt_1",
      laneId: "lane-1",
    });
  });

  it("routes all Codex recovery actions through the mobile sync command", async () => {
    const recoverCodexTurn = vi.fn(async (args) => ({
      action: args.action,
      turnId: args.turnId,
      status: args.action === "wait" ? "waiting" : "retrying",
    }));
    const { service } = createService({ agentChatService: { recoverCodexTurn } });

    expect(service.getDescriptor("chat.recoverCodexTurn")).toEqual({
      action: "chat.recoverCodexTurn",
      scope: "project",
      policy: { viewerAllowed: true, queueable: false },
    });

    for (const action of [
      "wait",
      "steer",
      "interrupt_retry_same_thread",
      "restart_resume_thread",
    ]) {
      await service.execute(makePayload("chat.recoverCodexTurn", {
        sessionId: "chat-1",
        turnId: "turn-1",
        action,
      }));
    }

    expect(recoverCodexTurn.mock.calls.map(([args]) => args)).toEqual([
      { sessionId: "chat-1", turnId: "turn-1", action: "wait" },
      { sessionId: "chat-1", turnId: "turn-1", action: "steer" },
      { sessionId: "chat-1", turnId: "turn-1", action: "interrupt_retry_same_thread" },
      { sessionId: "chat-1", turnId: "turn-1", action: "restart_resume_thread" },
    ]);
  });

  it("routes provider-neutral recovery and durable unprocessed-message actions", async () => {
    const recoverTurn = vi.fn(async (args) => ({
      action: args.action,
      turnId: args.turnId,
      status: args.action === "nudge" ? "nudged" : "waiting",
    }));
    const resolveUnprocessedMessage = vi.fn(async (args) => ({
      steerId: args.steerId,
      action: args.action,
      status: "completed",
    }));
    const { service } = createService({
      agentChatService: { recoverTurn, resolveUnprocessedMessage },
    });

    expect(service.getDescriptor("chat.recoverTurn")).toEqual({
      action: "chat.recoverTurn",
      scope: "project",
      policy: { viewerAllowed: true, queueable: false },
    });
    expect(service.getDescriptor("chat.resolveUnprocessedMessage")).toEqual({
      action: "chat.resolveUnprocessedMessage",
      scope: "project",
      policy: { viewerAllowed: true, queueable: false },
    });

    await service.execute(makePayload("chat.recoverTurn", {
      sessionId: "chat-1",
      turnId: "turn-1",
      action: "nudge",
    }));
    await service.execute(makePayload("chat.resolveUnprocessedMessage", {
      sessionId: "chat-1",
      steerId: "steer-1",
      action: "run_next",
    }));

    expect(recoverTurn).toHaveBeenCalledWith({
      sessionId: "chat-1",
      turnId: "turn-1",
      action: "nudge",
    });
    expect(resolveUnprocessedMessage).toHaveBeenCalledWith({
      sessionId: "chat-1",
      steerId: "steer-1",
      action: "run_next",
    });
  });

  it("routes scheduled-work cancellation through the non-queueable mobile command", async () => {
    const cancelScheduledWork = vi.fn(async ({ sessionId, scheduleId }: {
      sessionId: string;
      scheduleId: string;
    }) => ({
      schedule: { id: scheduleId, sessionId, status: "cancelled" },
      providerCancellationRequested: true,
      providerCancellationConfirmed: true,
    }));
    const { service } = createService({ agentChatService: { cancelScheduledWork } });

    expect(service.getDescriptor("chat.cancelScheduledWork")).toEqual({
      action: "chat.cancelScheduledWork",
      scope: "project",
      policy: { viewerAllowed: true, queueable: false },
    });
    await expect(service.execute(makePayload("chat.cancelScheduledWork", {
      sessionId: "chat-1",
      scheduleId: "cron-1",
    }))).resolves.toMatchObject({
      schedule: { id: "cron-1", sessionId: "chat-1", status: "cancelled" },
      providerCancellationConfirmed: true,
    });
    expect(cancelScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      scheduleId: "cron-1",
    });

    await expect(service.execute(makePayload("chat.cancelScheduledWork", {
      sessionId: "chat-1",
    }))).rejects.toThrow("chat.cancelScheduledWork requires scheduleId.");
    expect(cancelScheduledWork).toHaveBeenCalledTimes(1);
  });

  it("registers chat.resumeUsageLimitNow as an owner-only session-bound command", async () => {
    const resumeUsageLimitNow = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      ok: true,
      turnId: `turn-for-${sessionId}`,
    }));
    const { service } = createService({ agentChatService: { resumeUsageLimitNow } });

    // Viewer-forbidden on purpose: cancelling a row costs nothing, but resuming
    // now spends a provider turn against the owner's quota.
    expect(service.getDescriptor("chat.resumeUsageLimitNow")).toEqual({
      action: "chat.resumeUsageLimitNow",
      scope: "project",
      policy: { viewerAllowed: false, queueable: false },
    });
    await expect(service.execute(makePayload("chat.resumeUsageLimitNow", {
      sessionId: "chat-1",
    }))).resolves.toMatchObject({ ok: true, turnId: "turn-for-chat-1" });
    expect(resumeUsageLimitNow).toHaveBeenCalledWith({ sessionId: "chat-1" });

    await expect(service.execute(makePayload("chat.resumeUsageLimitNow", {})))
      .rejects.toThrow("chat.resumeUsageLimitNow requires sessionId.");
    expect(resumeUsageLimitNow).toHaveBeenCalledTimes(1);
  });

  it("registers chat.continueUsageLimitOnAlternate as an owner-only session-bound command", async () => {
    const continueUsageLimitOnAlternate = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      ok: true,
      sessionId: `next-${sessionId}`,
    }));
    const { service } = createService({ agentChatService: { continueUsageLimitOnAlternate } });

    expect(service.getDescriptor("chat.continueUsageLimitOnAlternate")).toEqual({
      action: "chat.continueUsageLimitOnAlternate",
      scope: "project",
      policy: { viewerAllowed: false, queueable: false },
    });
    await expect(service.execute(makePayload("chat.continueUsageLimitOnAlternate", {
      sessionId: "chat-1",
    }))).resolves.toMatchObject({ ok: true, sessionId: "next-chat-1" });
    expect(continueUsageLimitOnAlternate).toHaveBeenCalledWith({ sessionId: "chat-1" });

    await expect(service.execute(makePayload("chat.continueUsageLimitOnAlternate", {})))
      .rejects.toThrow("chat.continueUsageLimitOnAlternate requires sessionId.");
    expect(continueUsageLimitOnAlternate).toHaveBeenCalledTimes(1);
  });

  it("keeps scheduled-work creation owner-only while allowing mobile pause control", async () => {
    const createScheduledWork = vi.fn(async (args: Record<string, unknown>) => ({ item: args }));
    const listScheduledWork = vi.fn(async (args: Record<string, unknown>) => [{ id: "cron-1", ...args }]);
    const setScheduledWorkPaused = vi.fn(async (args: { sessionId: string; paused: boolean }) => ({
      ...args,
      nextWakeAt: null,
    }));
    const { service } = createService({
      agentChatService: { createScheduledWork, listScheduledWork, setScheduledWorkPaused },
    });

    expect(service.getDescriptor("chat.createScheduledWork")).toEqual({
      action: "chat.createScheduledWork",
      scope: "project",
      policy: { viewerAllowed: false, queueable: false },
    });
    expect(service.getDescriptor("chat.listScheduledWork")).toEqual({
      action: "chat.listScheduledWork",
      scope: "project",
      policy: { viewerAllowed: true, queueable: false },
    });
    expect(service.getDescriptor("chat.setScheduledWorkPaused")).toEqual({
      action: "chat.setScheduledWorkPaused",
      scope: "project",
      policy: { viewerAllowed: true, queueable: false },
    });
    await service.execute(makePayload("chat.createScheduledWork", {
      sessionId: "chat-1",
      cron: "0 * * * *",
      prompt: "Check CI.",
      recurring: false,
      reason: "CI watcher",
    }));
    expect(createScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      cron: "0 * * * *",
      prompt: "Check CI.",
      recurring: false,
      reason: "CI watcher",
    });
    await service.execute(makePayload("chat.createScheduledWork", {
      sessionId: "chat-1",
      delaySeconds: 720,
      prompt: "Check CI again.",
    }));
    expect(createScheduledWork).toHaveBeenLastCalledWith({
      sessionId: "chat-1",
      delaySeconds: 720,
      prompt: "Check CI again.",
      recurring: false,
    });
    await service.execute(makePayload("chat.createScheduledWork", {
      sessionId: "chat-1",
      runAt: "2026-07-23T01:05:00-04:00",
      prompt: "Check CI at the requested time.",
    }));
    expect(createScheduledWork).toHaveBeenLastCalledWith({
      sessionId: "chat-1",
      runAt: "2026-07-23T01:05:00-04:00",
      prompt: "Check CI at the requested time.",
      recurring: false,
    });
    await expect(service.execute(makePayload("chat.createScheduledWork", {
      sessionId: "chat-1",
      runAt: "2026-07-23T01:05:00-04:00",
      prompt: "Invalid recurring run time.",
      recurring: true,
    }))).rejects.toThrow(/runAt schedules cannot recur/i);
    await expect(service.execute(makePayload("chat.createScheduledWork", {
      sessionId: "chat-1",
      delaySeconds: "720",
      prompt: "Invalid delay.",
    }))).rejects.toThrow(/delaySeconds must be a number/i);
    await expect(service.execute(makePayload("chat.createScheduledWork", {
      sessionId: "chat-1",
      cron: 15,
      delaySeconds: 720,
      prompt: "Invalid cron.",
    }))).rejects.toThrow(/cron must be a non-empty string/i);
    await expect(service.execute(makePayload("chat.createScheduledWork", {
      sessionId: "chat-1",
      runAt: { iso: "2026-07-23T01:00:00Z" },
      delaySeconds: 720,
      prompt: "Invalid run time.",
    }))).rejects.toThrow(/runAt must be a non-empty string/i);
    await expect(service.execute(makePayload("chat.createScheduledWork", {
      sessionId: "chat-1",
      cron: "   ",
      delaySeconds: 720,
      prompt: "Blank cron.",
    }))).rejects.toThrow(/cron must be a non-empty string/i);
    expect(createScheduledWork).toHaveBeenCalledTimes(3);
    await expect(service.execute(makePayload("chat.listScheduledWork", {
      sessionId: "chat-1",
    }))).resolves.toEqual([{ id: "cron-1", sessionId: "chat-1" }]);
    expect(listScheduledWork).toHaveBeenCalledWith({ sessionId: "chat-1" });
    await service.execute(makePayload("chat.setScheduledWorkPaused", {
      sessionId: "chat-1",
      paused: true,
    }));
    expect(setScheduledWorkPaused).toHaveBeenCalledWith({ sessionId: "chat-1", paused: true });
  });

  it("rejects unsupported Codex recovery actions before invoking chat", async () => {
    const recoverCodexTurn = vi.fn();
    const { service } = createService({ agentChatService: { recoverCodexTurn } });

    await expect(service.execute(makePayload("chat.recoverCodexTurn", {
      sessionId: "chat-1",
      turnId: "turn-1",
      action: "replace",
    }))).rejects.toThrow("unsupported action 'replace'");
    expect(recoverCodexTurn).not.toHaveBeenCalled();
  });

  it("rejects unsupported provider-neutral recovery and message-resolution actions", async () => {
    const recoverTurn = vi.fn();
    const resolveUnprocessedMessage = vi.fn();
    const { service } = createService({
      agentChatService: { recoverTurn, resolveUnprocessedMessage },
    });

    await expect(service.execute(makePayload("chat.recoverTurn", {
      sessionId: "chat-1",
      turnId: "turn-1",
      action: "replace",
    }))).rejects.toThrow("unsupported action 'replace'");
    await expect(service.execute(makePayload("chat.resolveUnprocessedMessage", {
      sessionId: "chat-1",
      steerId: "steer-1",
      action: "retry",
    }))).rejects.toThrow("unsupported action 'retry'");
    expect(recoverTurn).not.toHaveBeenCalled();
    expect(resolveUnprocessedMessage).not.toHaveBeenCalled();
  });

  it("preserves Claude priority steering and guarded queue cancellation", async () => {
    const steerUserMessage = vi.fn().mockResolvedValue({ steerId: "steer-1", queued: false });
    const cancelSteer = vi.fn().mockResolvedValue(undefined);
    const { service } = createService({ agentChatService: { steerUserMessage, cancelSteer } });

    await expect(service.execute(makePayload("chat.steer", {
      sessionId: "chat-1",
      text: "Redirect the active turn.",
      dispatchMode: "interrupt",
    }))).resolves.toEqual({ ok: true, steerId: "steer-1", queued: false });
    // A paired controller sends what its user typed.
    expect(steerUserMessage).toHaveBeenCalledWith({
      sessionId: "chat-1",
      text: "Redirect the active turn.",
      dispatchMode: "interrupt",
      sentByUser: true,
    });

    await expect(service.execute(makePayload("chat.cancelSteer", {
      sessionId: "chat-1",
      steerId: "steer-1",
      requireQueued: true,
    }))).resolves.toEqual({ ok: true });
    expect(cancelSteer).toHaveBeenCalledWith({
      sessionId: "chat-1",
      steerId: "steer-1",
      requireQueued: true,
    });

    await expect(service.execute(makePayload("chat.steer", {
      sessionId: "chat-1",
      text: "Invalid mode.",
      dispatchMode: "later",
    }))).rejects.toThrow("chat.steer dispatchMode must be 'inline' or 'interrupt'.");
    await expect(service.execute(makePayload("chat.cancelSteer", {
      sessionId: "chat-1",
      steerId: "steer-1",
      requireQueued: "yes",
    }))).rejects.toThrow("chat.cancelSteer requireQueued must be a boolean.");
  });

  it("omits non-finite work.resumeCliSession dimensions", async () => {
    const { service, ptyService } = createService();

    await service.execute(makePayload("work.resumeCliSession", {
      sessionId: "session-1",
      cols: Number.NaN,
      rows: Number.POSITIVE_INFINITY,
    }));

    expect(ptyService.resumeSession).toHaveBeenCalledWith({
      sessionId: "session-1",
    });
  });

  it("routes work.listExternalSessions to the external session service", async () => {
    const list = vi.fn().mockResolvedValue([{
      provider: "codex",
      id: "thread-1",
      cwd: "/repo",
      title: "Fix tests",
      preview: "Working on it",
      createdAt: 10,
      updatedAt: 20,
      messageCount: 3,
      alreadyImported: false,
      possiblyActive: true,
      cwdMatchesRequestedLane: true,
      capabilities: {
        resumeInPlace: true,
        resumeInDifferentCwd: true,
        fork: true,
        forkIntoDifferentCwd: true,
        importToChat: true,
      },
    }]);
    const { service } = createService({
      externalSessionsService: { list, importExternalSession: vi.fn() },
    });

    expect(service.getDescriptor("work.listExternalSessions")).toEqual({
      action: "work.listExternalSessions",
      scope: "project",
      policy: { viewerAllowed: true },
    });

    const result = await service.execute(makePayload("work.listExternalSessions", {
      providers: ["codex"],
      laneId: "lane-1",
      cwd: "/repo",
      scope: "all",
      limit: 999,
    }));

    expect(list).toHaveBeenCalledWith({
      providers: ["codex"],
      laneId: "lane-1",
      cwd: "/repo",
      scope: "all",
      limit: 100,
    });
    expect(result).toEqual([{
      provider: "codex",
      id: "thread-1",
      cwd: "/repo",
      title: "Fix tests",
      preview: "Working on it",
      createdAt: 10,
      updatedAt: 20,
      messageCount: 3,
      alreadyImported: false,
      possiblyActive: true,
      cwdMatchesRequestedLane: true,
      capabilities: {
        resumeInPlace: true,
        resumeInDifferentCwd: true,
        fork: true,
        forkIntoDifferentCwd: true,
        importToChat: true,
      },
    }]);
  });

  it("rejects invalid work.listExternalSessions filters", async () => {
    const list = vi.fn();
    const { service } = createService({
      externalSessionsService: { list, importExternalSession: vi.fn() },
    });

    await expect(service.execute(makePayload("work.listExternalSessions", {
      providers: ["bogus"],
    }))).rejects.toThrow("work.listExternalSessions requires a valid provider.");
    await expect(service.execute(makePayload("work.listExternalSessions", {
      scope: "workspace",
    }))).rejects.toThrow("work.listExternalSessions scope must be project or all.");
    await expect(service.execute(makePayload("work.listExternalSessions", {
      laneId: 42,
    }))).rejects.toThrow("work.listExternalSessions laneId must be a string.");
    await expect(service.execute(makePayload("work.listExternalSessions", {
      limit: Number.POSITIVE_INFINITY,
    }))).rejects.toThrow("work.listExternalSessions limit must be a finite number.");
    expect(list).not.toHaveBeenCalled();
  });

  it("routes work.getExternalSessionDetail through the external session service with a mobile page size", async () => {
    const detail = {
      provider: "claude",
      id: "session-1",
      cwd: "/repo",
      title: "Fix tests",
      model: "claude-sonnet",
      createdAt: 10,
      updatedAt: 20,
      messageCount: 2,
      messages: [{ role: "user", text: "hi", at: 10 }],
      sourcePath: "/home/.claude/projects/repo/session-1.jsonl",
      watchable: true,
      events: [
        {
          sessionId: "external-preview:claude:session-1",
          timestamp: "2026-09-23T00:00:00.000Z",
          event: { type: "user_message", text: "hi" },
        },
        {
          sessionId: "external-preview:claude:session-1",
          timestamp: "2026-09-23T00:00:01.000Z",
          event: { type: "tool_result", tool: "Read", result: "x".repeat(200_000), itemId: "tool-1" },
        },
      ],
      hasOlder: true,
      olderCursor: "cursor-older",
    };
    const getDetail = vi.fn().mockResolvedValue(detail);
    const { service } = createService({
      externalSessionsService: { list: vi.fn(), importExternalSession: vi.fn(), getDetail },
    });

    expect(service.getDescriptor("work.getExternalSessionDetail")).toEqual({
      action: "work.getExternalSessionDetail",
      scope: "project",
      policy: { viewerAllowed: true },
    });

    const result = await service.execute(makePayload("work.getExternalSessionDetail", {
      provider: " Claude ",
      sessionId: " session-1 ",
      before: " cursor-newer ",
    })) as typeof detail;

    expect(getDetail).toHaveBeenCalledWith(
      { provider: "claude", sessionId: "session-1", before: "cursor-newer" },
      { maxEvents: 120 },
    );
    // `events` carries the conversation, so the text tail is not sent twice.
    expect(result.messages).toEqual([]);
    expect(result.hasOlder).toBe(true);
    expect(result.olderCursor).toBe("cursor-older");
    expect(result.events[0]).toEqual(detail.events[0]);
    const toolResult = result.events[1]!.event as Record<string, unknown>;
    expect(toolResult.type).toBe("tool_result");
    // Compacted for the phone, but without the "Show full result" flag: a
    // preview has no stored transcript to fetch the rest from.
    expect(JSON.stringify(toolResult.result).length).toBeLessThan(200_000);
    expect(toolResult.resultOmittedBytes).toBeGreaterThan(0);
    expect(toolResult).not.toHaveProperty("resultTruncatedForMobile");
  });

  it("keeps the text tail when the host produced no events for work.getExternalSessionDetail", async () => {
    const detail = {
      provider: "codex",
      id: "thread-1",
      cwd: null,
      title: null,
      model: null,
      createdAt: null,
      updatedAt: null,
      messageCount: null,
      messages: [{ role: "assistant", text: "done", at: null }],
      sourcePath: null,
      watchable: false,
      events: null,
      hasOlder: false,
      olderCursor: null,
    };
    const getDetail = vi.fn().mockResolvedValue(detail);
    const { service } = createService({
      externalSessionsService: { list: vi.fn(), importExternalSession: vi.fn(), getDetail },
    });

    await expect(service.execute(makePayload("work.getExternalSessionDetail", {
      provider: "codex",
      sessionId: "thread-1",
    }))).resolves.toEqual(detail);
    expect(getDetail).toHaveBeenLastCalledWith(
      { provider: "codex", sessionId: "thread-1" },
      { maxEvents: 120 },
    );
  });

  it("rejects invalid work.getExternalSessionDetail payloads and runtimes without external sessions", async () => {
    const getDetail = vi.fn();
    const { service } = createService({
      externalSessionsService: { list: vi.fn(), importExternalSession: vi.fn(), getDetail },
    });

    await expect(service.execute(makePayload("work.getExternalSessionDetail", {
      provider: "bogus",
      sessionId: "session-1",
    }))).rejects.toThrow("work.getExternalSessionDetail requires a valid provider.");
    await expect(service.execute(makePayload("work.getExternalSessionDetail", {
      provider: "claude",
      sessionId: "  ",
    }))).rejects.toThrow("work.getExternalSessionDetail requires sessionId.");
    await expect(service.execute(makePayload("work.getExternalSessionDetail", {
      provider: "claude",
      sessionId: "session-1",
      before: 42,
    }))).rejects.toThrow("work.getExternalSessionDetail before must be a string.");

    const { service: bare } = createService();
    await expect(bare.execute(makePayload("work.getExternalSessionDetail", {
      provider: "claude",
      sessionId: "session-1",
    }))).rejects.toThrow("External sessions service not available.");
    expect(getDetail).not.toHaveBeenCalled();
  });

  it("routes work.importExternalSession to the external session service", async () => {
    const importExternalSession = vi.fn().mockResolvedValue({
      kind: "cli",
      sessionId: "session-1",
      ptyId: "pty-1",
      laneId: "lane-1",
      session: { id: "session-1", laneId: "lane-1", title: "Persisted CLI" },
    });
    const { service } = createService({
      externalSessionsService: { list: vi.fn(), importExternalSession },
    });

    expect(service.getDescriptor("work.importExternalSession")).toEqual({
      action: "work.importExternalSession",
      scope: "project",
      policy: { viewerAllowed: true, queueable: true },
    });

    const result = await service.execute(makePayload("work.importExternalSession", {
      provider: "codex",
      sessionId: "thread-1",
      laneId: "lane-1",
      target: "cli",
      mode: "resume",
      model: "gpt-5.3-codex",
      permissionMode: "default",
    }));

    expect(importExternalSession).toHaveBeenCalledWith({
      provider: "codex",
      sessionId: "thread-1",
      laneId: "lane-1",
      target: "cli",
      mode: "resume",
      model: "gpt-5.3-codex",
      permissionMode: "default",
    });
    expect(result).toEqual({
      kind: "cli",
      sessionId: "session-1",
      ptyId: "pty-1",
      laneId: "lane-1",
      session: { id: "session-1", laneId: "lane-1", title: "Persisted CLI" },
    });
  });

  it("rejects invalid work.importExternalSession payloads", async () => {
    const importExternalSession = vi.fn();
    const { service } = createService({
      externalSessionsService: { list: vi.fn(), importExternalSession },
    });

    await expect(service.execute(makePayload("work.importExternalSession", {
      provider: "bogus",
      sessionId: "thread-1",
      laneId: "lane-1",
      target: "cli",
      mode: "resume",
    }))).rejects.toThrow("work.importExternalSession requires a valid provider.");
    await expect(service.execute(makePayload("work.importExternalSession", {
      provider: "codex",
      laneId: "lane-1",
      target: "cli",
      mode: "resume",
    }))).rejects.toThrow("work.importExternalSession requires sessionId.");
    await expect(service.execute(makePayload("work.importExternalSession", {
      provider: "codex",
      sessionId: "thread-1",
      target: "cli",
      mode: "resume",
    }))).rejects.toThrow("work.importExternalSession requires laneId.");
    await expect(service.execute(makePayload("work.importExternalSession", {
      provider: "codex",
      sessionId: "thread-1",
      laneId: "lane-1",
      target: "browser",
      mode: "resume",
    }))).rejects.toThrow("work.importExternalSession target must be cli or chat.");
    await expect(service.execute(makePayload("work.importExternalSession", {
      provider: "codex",
      sessionId: "thread-1",
      laneId: "lane-1",
      target: "cli",
      mode: "clone",
    }))).rejects.toThrow("work.importExternalSession mode must be resume or fork.");
    expect(importExternalSession).not.toHaveBeenCalled();
  });

  it("forwards identity-aware chat roster reads to the chat service", async () => {
    const listSessions = vi.fn().mockResolvedValue([{ id: "chat-1", identityKey: "project-cto" }]);
    const { service } = createService({ agentChatService: { listSessions } });

    await expect(service.execute(makePayload("chat.listSessions", {
      laneId: " lane-1 ",
      includeAutomation: true,
      includeArchived: false,
      includeIdentity: true,
    }))).resolves.toEqual([{ id: "chat-1", identityKey: "project-cto" }]);

    expect(listSessions).toHaveBeenCalledWith("lane-1", {
      includeAutomation: true,
      includeArchived: false,
      includeIdentity: true,
    });
  });

  it("returns spawn lineage on finished chat rows, but no running-only runtime fields", async () => {
    const finishedChat = (id: string) => ({ id, laneId: "lane-1", status: "completed", runtimeState: "idle", toolType: "codex-chat" });
    const { service } = createService({
      sessionService: { list: vi.fn().mockReturnValue([finishedChat("helper"), finishedChat("subagent")]) },
      agentChatService: {
        listSessions: vi.fn().mockResolvedValue([
          { sessionId: "helper", laneId: "lane-1", launchedBySessionId: "launcher-1", currentTurnStartedAt: "2026-07-31T12:00:00.000Z" },
          { sessionId: "subagent", laneId: "lane-1", orchestrationParentSessionId: "parent-1", spawnKind: "subagent", currentTurnStartedAt: "2026-07-31T12:00:00.000Z" },
        ]),
      },
    });

    const rows = await service.execute(makePayload("work.listSessions", {})) as Array<Record<string, unknown>>;
    const byId = new Map(rows.map((row) => [row.id, row] as const));

    expect(byId.get("helper")).toMatchObject({ launchedBySessionId: "launcher-1" });
    expect(byId.get("helper")).not.toHaveProperty("orchestrationParentSessionId");
    expect(byId.get("subagent")).toMatchObject({ orchestrationParentSessionId: "parent-1", spawnKind: "subagent" });
    expect(byId.get("subagent")).not.toHaveProperty("launchedBySessionId");
    // The chat's turn clock is a running-row projection; a finished row keeps its own shape.
    expect(byId.get("helper")).not.toHaveProperty("currentTurnStartedAt");
    expect(byId.get("subagent")).not.toHaveProperty("currentTurnStartedAt");
  });

  it("routes work.getSession through session enrichment and chat state projection", async () => {
    const session = { id: "session-1", status: "running", toolType: "codex-chat", ptyId: "pty-1" };
    const enrichedSession = { ...session, runtimeState: "running" };
    const getSessionSummary = vi.fn().mockResolvedValue({
      sessionId: "session-1",
      status: "active",
      currentTurnStartedAt: "2026-07-31T12:00:00.000Z",
      awaitingInput: true,
      pendingInputItemId: "provider-question-1",
    });
    const { service, ptyService, sessionService } = createService({
      sessionService: { get: vi.fn().mockReturnValue(session) },
      ptyService: { enrichSessions: vi.fn().mockReturnValue([enrichedSession]) },
      agentChatService: { getSessionSummary },
    });

    expect(service.getDescriptor("work.getSession")).toEqual({
      action: "work.getSession",
      scope: "project",
      policy: { viewerAllowed: true },
    });

    const result = await service.execute(makePayload("work.getSession", { sessionId: "session-1" }));

    expect(sessionService.get).toHaveBeenCalledWith("session-1");
    expect(ptyService.enrichSessions).toHaveBeenCalledWith([session]);
    expect(getSessionSummary).toHaveBeenCalledWith("session-1");
    expect(result).toEqual(expect.objectContaining({
      id: "session-1",
      runtimeState: "waiting-input",
      chatIdleSinceAt: null,
      pendingInputItemId: "provider-question-1",
      attentionSource: "provider_structured",
      currentTurnStartedAt: "2026-07-31T12:00:00.000Z",
    }));

    getSessionSummary.mockResolvedValueOnce({
      sessionId: "session-1",
      status: "active",
      awaitingInput: false,
    });
    ptyService.enrichSessions.mockReturnValueOnce([{
      ...enrichedSession,
      pendingInputItemId: "provider-question-1",
      attentionSource: "provider_structured",
    }]);
    const resumed = await service.execute(makePayload("work.getSession", { sessionId: "session-1" }));
    expect(resumed).toEqual(expect.objectContaining({
      runtimeState: "running",
      pendingInputItemId: null,
      attentionSource: null,
    }));
  });

  it("rests failed chats when detail and list reads have no live summary", async () => {
    const failedAt = "2026-07-31T12:00:00.000Z";
    const failedSession = {
      id: "failed-chat",
      laneId: "lane-1",
      status: "running",
      toolType: "codex-chat",
      runtimeState: "running",
      lastTurnFailedAt: failedAt,
    };
    const { service } = createService({
      sessionService: {
        get: vi.fn().mockReturnValue(failedSession),
        list: vi.fn().mockReturnValue([failedSession]),
      },
      agentChatService: {
        getSessionSummary: vi.fn().mockResolvedValue(null),
        listSessions: vi.fn().mockResolvedValue([]),
      },
    });

    const detail = await service.execute(makePayload("work.getSession", { sessionId: "failed-chat" })) as Record<string, unknown>;
    const list = await service.execute(makePayload("work.listSessions", {})) as Array<Record<string, unknown>>;

    expect(detail).toMatchObject({ status: "running", runtimeState: "idle", lastTurnFailedAt: failedAt });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: "running", runtimeState: "idle", lastTurnFailedAt: failedAt });
  });

  it.each([
    { read: "succeeds", readFails: false },
    { read: "fails", readFails: true },
  ])("keeps the CTO thread and side chats out of work.listSessions when the chat read $read", async ({ readFails }) => {
    const row = (id: string, toolType = "claude-chat") => ({ id, laneId: "lane-1", status: "completed", runtimeState: "idle", toolType });
    const rows = [row("work-chat"), row("cto-thread"), row("side-chat"), row("unknown-chat"), row("shell", "shell")];
    const listSessions = readFails
      ? vi.fn().mockRejectedValue(new Error("chat folder unreadable"))
      : vi.fn().mockResolvedValue([
        { sessionId: "work-chat", laneId: "lane-1" },
        { sessionId: "cto-thread", laneId: "lane-1", identityKey: "cto" },
        { sessionId: "side-chat", laneId: "lane-1", sideChatParentSessionId: "work-chat" },
      ]);
    const getSessionIdentityKey = vi.fn(async (id: string) => {
      if (id === "unknown-chat") throw new Error("state unreadable");
      return id === "cto-thread" ? "cto" : null;
    });
    const getSessionSideChatParentId = vi.fn(async (id: string) => (id === "side-chat" ? "work-chat" : null));
    const { service, logger } = createService({
      sessionService: { list: vi.fn().mockReturnValue(rows) },
      agentChatService: { listSessions, getSessionIdentityKey, getSessionSideChatParentId },
    });

    const list = await service.execute(makePayload("work.listSessions", {})) as Array<Record<string, unknown>>;

    expect(list.map((session) => session.id)).toEqual(["work-chat", "unknown-chat", "shell"]);
    expect(listSessions).toHaveBeenCalledWith(undefined, { includeIdentity: true, includeSideChats: true });
    const warned = logger.warn.mock.calls.map(([event]) => event);
    expect(warned).toEqual(readFails ? ["sessions.chat_projection_failed", "sessions.chat_visibility_check_failed"] : []);
    expect(getSessionIdentityKey).toHaveBeenCalledTimes(readFails ? 4 : 0);
  });

  it("refuses work.updateSessionMeta title writes when Cursor owns the chat name", async () => {
    const updateMeta = vi.fn();
    const getSessionSummary = vi.fn().mockResolvedValue({
      sessionId: "cloud-session-1",
      cursorCloudAgentId: "cloud-agent-1",
    });
    const { service } = createService({
      sessionService: { updateMeta },
      agentChatService: { getSessionSummary },
    });

    await expect(service.execute(makePayload("work.updateSessionMeta", {
      sessionId: "cloud-session-1",
      title: "ADE-owned title",
      manuallyNamed: true,
    }))).rejects.toThrow("agent names are managed by Cursor");
    expect(updateMeta).not.toHaveBeenCalled();
  });

  it("still pins a Cursor Cloud chat through work.updateSessionMeta", async () => {
    const updateMeta = vi.fn();
    const getSessionSummary = vi.fn().mockResolvedValue({
      sessionId: "cloud-session-1",
      cursorCloudAgentId: "cloud-agent-1",
    });
    const { service } = createService({
      sessionService: { updateMeta },
      agentChatService: { getSessionSummary },
    });

    await expect(service.execute(makePayload("work.updateSessionMeta", {
      sessionId: "cloud-session-1",
      pinned: true,
    }))).resolves.toEqual({ ok: true });
    expect(updateMeta).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "cloud-session-1",
      pinned: true,
    }));
  });

  it("rejects missing required args for new remote-command parsers", async () => {
    const postReviewComment = vi.fn();
    const updateDescription = vi.fn();
    const activeForChat = vi.fn();
    const save = vi.fn();
    const { service } = createService({
      prService: { postReviewComment, updateDescription },
      ptyService: { activeForChat },
      projectConfigService: { save },
    });

    await expect(service.execute(makePayload("work.getSession"))).rejects.toThrow("work.getSession requires sessionId.");
    await expect(service.execute(makePayload("terminal.activeForChat"))).rejects.toThrow("chatSessionId is required");
    await expect(
      service.execute(makePayload("prs.postReviewComment", { prId: "pr-1", threadId: "thread-1" })),
    ).rejects.toThrow("prs.postReviewComment requires body.");
    // A call with no body must not reach GitHub as "clear the description".
    await expect(
      service.execute(makePayload("prs.updateDescription", { prId: "pr-1" })),
    ).rejects.toThrow("prs.updateDescription requires body.");
    expect(updateDescription).not.toHaveBeenCalled();
    await service.execute(makePayload("prs.updateDescription", { prId: "pr-1", body: "" }));
    expect(updateDescription).toHaveBeenCalledWith({ prId: "pr-1", body: "" });
    await expect(service.execute(makePayload("projectConfig.save"))).rejects.toThrow("projectConfig.save requires candidate.");
    await expect(service.execute(makePayload("chat.resolveSmartLinkPreview"))).rejects.toThrow(
      "chat.resolveSmartLinkPreview requires url.",
    );

    expect(activeForChat).not.toHaveBeenCalled();
    expect(postReviewComment).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps provider credentials out of remote projectConfig reads and writes", async () => {
    const onDisk = () => ({
      shared: { version: 1, providers: { legacy: { apiKey: "shared-secret" } } },
      local: { version: 1, ai: { defaultProvider: "openai", apiKeys: { openai: "sk-real" } } },
      effective: { version: 1, ai: { apiKeys: { openai: "sk-real" } }, providers: { legacy: {} } },
      trust: {},
      validation: {},
      paths: { sharedPath: "/p/.ade/config.yaml", localPath: "/p/.ade/config.local.yaml" },
    });
    const get = vi.fn(onDisk);
    const save = vi.fn(onDisk);
    const { service } = createService({ projectConfigService: { get, save } });

    const read = await service.execute(makePayload("projectConfig.get")) as Record<string, any>;
    expect(read.local.ai).toEqual({ defaultProvider: "openai" });
    expect(read.effective.ai).toEqual({});
    expect(read.shared.providers).toBeUndefined();
    expect(read.effective.providers).toBeUndefined();
    expect(read.paths).toEqual(onDisk().paths);

    // A viewer round-tripping that redacted read must neither erase the host's
    // keys nor smuggle its own in.
    await service.execute(makePayload("projectConfig.save", {
      candidate: {
        shared: { version: 1, providers: { legacy: { apiKey: "injected" } } },
        local: { version: 1, ai: { defaultProvider: "anthropic", apiKeys: { openai: "sk-attacker" } } },
      },
    }));

    expect(save).toHaveBeenCalledWith({
      shared: { version: 1, providers: { legacy: { apiKey: "shared-secret" } } },
      local: { version: 1, ai: { defaultProvider: "anthropic", apiKeys: { openai: "sk-real" } } },
    });
  });

  it("saves browser-provided temporary image attachments inside the project .ade directory", async () => {
    const projectRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-sync-remote-"));
    const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const { service } = createService({ projectRoot });

    try {
      const result = await service.execute(makePayload("chat.saveTempAttachment", {
        dataUrl: `data:image/png;base64,${png.toString("base64")}`,
        filename: "pasted.png",
      })) as { path: string; mimeType: string; previewDataUrl: string | null };

      expect(result.mimeType).toBe("image/png");
      expect(result.previewDataUrl).toBeNull();
      expect(result.path.startsWith(path.join(projectRoot, ".daex", "attachments"))).toBe(true);
      await expect(fs.promises.readFile(result.path)).resolves.toEqual(png);
    } finally {
      await fs.promises.rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("never lets a remote display name choose the staged temp attachment's extension", async () => {
    // `filename` is fully remote-controlled on this route. The bytes are a real
    // PNG (the MIME sniff is what gates the write), but the name claims `.cmd`
    // — and before this went through the shared staging helpers, `path.extname`
    // put that straight into the on-disk name.
    const projectRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-sync-remote-"));
    const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const { service } = createService({ projectRoot });

    try {
      const executable = await service.execute(makePayload("chat.saveTempAttachment", {
        base64: png.toString("base64"),
        mime: "image/png",
        filename: "run.cmd",
      })) as { path: string };
      // `.cmd` is a syntactically valid extension, so the guard that matters is
      // the MIME table: the sniffed type owns the name, not the caller's.
      expect(path.extname(executable.path)).toBe(".png");

      // A traversal-shaped name cannot escape the attachments directory or
      // smuggle a separator into the basename either.
      const traversal = await service.execute(makePayload("chat.saveTempAttachment", {
        base64: png.toString("base64"),
        mime: "image/png",
        filename: "../../escape.png",
      })) as { path: string };
      expect(path.dirname(traversal.path)).toBe(path.join(projectRoot, ".daex", "attachments"));

      // An extension the validator rejects outright falls back to the sniffed
      // MIME rather than reaching the destination raw.
      const overlong = await service.execute(makePayload("chat.saveTempAttachment", {
        base64: png.toString("base64"),
        mime: "image/png",
        filename: `weird.${"a".repeat(40)}`,
      })) as { path: string };
      expect(path.extname(overlong.path)).toBe(".png");
    } finally {
      await fs.promises.rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("rejects temporary attachments with mismatched MIME or oversized payloads", async () => {
    const projectRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-sync-remote-"));
    const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const maxEncodedLength = Math.ceil(LEGACY_MAX_CHAT_ATTACHMENT_BYTES / 3) * 4;
    const { service } = createService({ projectRoot });

    try {
      await expect(service.execute(makePayload("chat.saveTempAttachment", {
        dataUrl: `data:image/jpeg;base64,${png.toString("base64")}`,
        filename: "wrong.jpg",
      }))).rejects.toThrow("MIME type does not match");
      await expect(service.execute(makePayload("chat.saveTempAttachment", {
        base64: "A".repeat(maxEncodedLength + 4),
        mime: "image/png",
        filename: "too-large.png",
      }))).rejects.toThrow(legacyAttachmentCapMessage("Temporary attachments"));
      await expect(fs.promises.readdir(path.join(projectRoot, ".daex", "attachments"))).rejects.toThrow();
    } finally {
      await fs.promises.rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("mints a single-use upload ticket for the streamed attachment route", async () => {
    const projectRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-sync-remote-"));
    const attachmentUploads = createAttachmentUploadRegistry();
    const { service } = createService({ projectRoot, attachmentUploads });

    try {
      const ticket = await service.execute(makePayload("chat.createAttachmentUpload", {
        filename: "recording.mov",
      })) as { ticket: string; path: string; maxBytes: number; expiresAtMs: number };

      expect(ticket.path).toBe(ATTACHMENT_UPLOAD_PATH);
      expect(ticket.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(ticket.maxBytes).toBe(50 * 1024 * 1024);
      expect(ticket.expiresAtMs).toBeGreaterThan(Date.now());
      expect(attachmentUploads.pendingCount()).toBe(1);
    } finally {
      attachmentUploads.dispose();
      await fs.promises.rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("fails the upload-ticket command clearly when the host has no upload route", async () => {
    const projectRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-sync-remote-"));
    const { service } = createService({ projectRoot });

    try {
      await expect(service.execute(makePayload("chat.createAttachmentUpload", {
        filename: "a.png",
      }))).rejects.toThrow("Attachment upload is not available on this host.");
    } finally {
      await fs.promises.rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("does not expose the same-machine attachment copy as a remote command", async () => {
    // `chat.copyTempAttachment` takes an UNCONSTRAINED absolute source path and
    // copies it into `.ade/attachments`, which `chat.getImageDataUrl` will then
    // read back. Reachable over sync that is an arbitrary-file-read primitive
    // for any paired peer, so it lives only on the local ADE action registry.
    // Remote peers stage files via `chat.createAttachmentUpload` or base64.
    const { service } = createService();

    expect(service.getSupportedActions()).not.toContain("chat.copyTempAttachment");
    await expect(
      service.execute(makePayload("chat.copyTempAttachment" as never, { sourcePath: "/etc/passwd" })),
    ).rejects.toThrow(/Unsupported remote command/);
  });

  it("keeps destructive PR commands controller-only", () => {
    const { service } = createService();

    expect(service.getDescriptor("prs.delete")?.policy).toEqual({ viewerAllowed: false, queueable: true });
    expect(service.getDescriptor("prs.cleanupBranch")?.policy).toEqual({ viewerAllowed: false, queueable: true });
  });

  it("serves Sources favicons machine-wide and never resolves a local host", async () => {
    const { service } = createService();
    // Runtime scope: a personal (projectless) chat's Sources list can ask too.
    expect(service.getDescriptor("chat.resolveSourceFavicons")).toEqual({
      action: "chat.resolveSourceFavicons",
      scope: "runtime",
      policy: { viewerAllowed: true },
    });
    await expect(service.execute(makePayload("chat.resolveSourceFavicons", {
      domains: ["localhost", "10.0.0.1", "router"],
    }))).resolves.toEqual({ icons: { localhost: null, "10.0.0.1": null, router: null } });
  });

  it("routes per-project prompt stash create/list/delete through the project DB", async () => {
    const created = {
      id: "stash-1",
      text: "retry the composer",
      attachments: [{ path: "/tmp/shot.png", type: "image" }],
      attachmentCount: 1,
      attachmentsAvailable: true,
      provider: "codex",
      modelId: "gpt-5.6",
      createdAt: "2026-08-14T00:00:00.000Z",
    };
    const db = {
      get: vi.fn().mockReturnValue({ id: "stash-1" }),
      all: vi.fn().mockReturnValue([{
        id: created.id,
        text: created.text,
        attachments_json: JSON.stringify(created.attachments),
        attachment_origin_site_id: "abc",
        provider: created.provider,
        model_id: created.modelId,
        created_at: created.createdAt,
      }]),
      run: vi.fn(),
      sync: { getSiteId: () => "abc" },
    };
    const { service } = createService({ db });

    await expect(service.execute(makePayload("chat.createDraft", {
      text: created.text,
      attachments: created.attachments,
      provider: created.provider,
      modelId: created.modelId,
    }))).resolves.toMatchObject({
      text: created.text,
      attachments: created.attachments,
      provider: created.provider,
      modelId: created.modelId,
    });
    await expect(service.execute(makePayload("chat.listDrafts"))).resolves.toEqual([
      expect.objectContaining({ id: "stash-1", text: created.text, attachmentsAvailable: true }),
    ]);
    await expect(service.execute(makePayload("chat.deleteDraft", { id: "stash-1" }))).resolves.toBe(true);
  });

  // An update from another machine or the phone must keep Fast's tier: the
  // parser copies known fields only, so a dropped field is a silent no-op.
  it.each([
    { sent: "ultrafast", received: "ultrafast" },
    { sent: null, received: null },
    { sent: "turbo", received: undefined },
  ])("carries fastTier $sent on chat.updateSession as $received", async ({ sent, received }) => {
    const updateSession = vi.fn().mockResolvedValue({ id: "session-1" });
    const { service } = createService({ agentChatService: { updateSession } });

    await service.execute(makePayload("chat.updateSession", {
      sessionId: "session-1",
      fastMode: true,
      fastTier: sent,
    }));

    expect(updateSession).toHaveBeenCalledTimes(1);
    const args = updateSession.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args.fastMode).toBe(true);
    expect(args.fastTier).toBe(received);
  });

  it("routes chat.handoff with a trimmed handoff note", async () => {
    const handoffSession = vi.fn().mockResolvedValue({
      session: { id: "session-2" },
      usedFallbackSummary: false,
    });
    const { service } = createService({
      agentChatService: { handoffSession },
    });

    const result = await service.execute(makePayload("chat.handoff", {
      sourceSessionId: " session-1 ",
      targetModelId: " openai/gpt-5.5 ",
      handoffNote: "  Focus the first pass on the drawer regression.  ",
    }));

    expect(result).toEqual({
      session: { id: "session-2" },
      usedFallbackSummary: false,
    });
    expect(handoffSession).toHaveBeenCalledWith(expect.objectContaining({
      sourceSessionId: "session-1",
      targetModelId: "openai/gpt-5.5",
      handoffNote: "Focus the first pass on the drawer regression.",
    }));
  });

  it("routes chat.regenerateSessionMetadata and validates its field selection", async () => {
    const regenerateSessionMetadata = vi.fn().mockResolvedValue({
      sessionId: "session-1",
      applied: ["title", "statusLine"],
      skipped: [],
      modelId: "openai/gpt-5.5",
    });
    const { service } = createService({ agentChatService: { regenerateSessionMetadata } });

    expect(service.getDescriptor("chat.regenerateSessionMetadata")).toEqual({
      action: "chat.regenerateSessionMetadata",
      scope: "project",
      policy: { viewerAllowed: true, queueable: false },
    });
    await expect(service.execute(makePayload("chat.regenerateSessionMetadata", {
      sessionId: " session-1 ",
      fields: ["title", "statusLine", "title"],
    }))).resolves.toEqual(expect.objectContaining({ sessionId: "session-1" }));
    expect(regenerateSessionMetadata).toHaveBeenCalledWith({
      sessionId: "session-1",
      fields: ["title", "statusLine"],
    });

    await expect(service.execute(makePayload("chat.regenerateSessionMetadata", {
      sessionId: "session-1",
      fields: ["not-a-field"],
    }))).rejects.toThrow("fields must include title, laneName, or statusLine");
  });

  it("routes every cross-machine chat handoff phase through the remote command bridge", async () => {
    const capsule = {
      version: 1 as const,
      handoffId: "handoff-1",
      createdAt: "2026-07-10T12:00:00.000Z",
      source: {
        machineName: "Source Mac",
        sessionId: "session-1",
        provider: "codex" as const,
        model: "gpt-5.5",
        title: "Cross-machine work",
        laneName: "handoff lane",
        branchRef: "feature/handoff",
        headSha: "a".repeat(40),
        originUrl: "https://github.com/acme/ade.git",
      },
      target: { targetModelId: "openai/gpt-5.5" as const },
      brief: "Continue the verified implementation.",
      artifacts: { fileChanges: [], commands: [], errors: [] },
      linearIssues: [],
      continuationPrompt: "Continue working from this handoff.",
    };
    const prepareCrossMachineHandoff = vi.fn().mockResolvedValue({
      capsule,
      capsuleFingerprint: "fingerprint-1",
      usedFallbackSummary: false,
      sanitizedSensitiveContext: false,
    });
    const validateCrossMachineSource = vi.fn().mockResolvedValue({ valid: true });
    const preflightCrossMachineDestination = vi.fn().mockResolvedValue({
      providerAuthorized: true,
      modelAvailable: true,
      remoteBranchHeadSha: capsule.source.headSha,
      existingLaneId: null,
      blockingErrors: [],
      warnings: [],
    });
    const fastForwardCrossMachineHandoffLane = vi.fn().mockResolvedValue({
      ok: true,
      head: capsule.source.headSha,
    });
    const acceptCrossMachineHandoff = vi.fn().mockResolvedValue({
      handoffId: capsule.handoffId,
      laneId: "lane-2",
      session: { id: "session-2" },
      reusedLane: false,
      reusedSession: false,
    });
    const markCrossMachineHandoff = vi.fn().mockResolvedValue({ marked: true });
    const { service } = createService({
      agentChatService: {
        prepareCrossMachineHandoff,
        validateCrossMachineSource,
        preflightCrossMachineDestination,
        fastForwardCrossMachineHandoffLane,
        acceptCrossMachineHandoff,
        markCrossMachineHandoff,
      },
    });

    await expect(service.execute(makePayload("chat.prepareCrossMachineHandoff", {
      sourceSessionId: " session-1 ",
      handoffId: " handoff-1 ",
      targetModelId: " openai/gpt-5.5 ",
      continuationPrompt: capsule.continuationPrompt,
      reasoningEffort: " high ",
      fastMode: true,
      fastTier: "ultrafast",
      untrustedExtraField: "must-not-pass-through",
    }))).resolves.toMatchObject({ capsuleFingerprint: "fingerprint-1" });
    expect(prepareCrossMachineHandoff).toHaveBeenCalledWith({
      sourceSessionId: "session-1",
      handoffId: "handoff-1",
      targetModelId: "openai/gpt-5.5",
      continuationPrompt: capsule.continuationPrompt,
      reasoningEffort: "high",
      fastMode: true,
      fastTier: "ultrafast",
    });
    await expect(service.execute(makePayload("chat.prepareCrossMachineHandoff", {
      sourceSessionId: "session-1",
      handoffId: "handoff-1",
      targetModelId: "openai/gpt-5.5",
      codexSandbox: "invalid-sandbox",
    }))).rejects.toThrow("codexSandbox is invalid");

    await expect(service.execute(makePayload("chat.validateCrossMachineSource", {
      sourceSessionId: capsule.source.sessionId,
      capsule,
      capsuleFingerprint: "fingerprint-1",
    }))).resolves.toEqual({ valid: true });
    await expect(service.execute(makePayload("chat.preflightCrossMachineDestination", {
      targetModelId: capsule.target.targetModelId,
      sourceBranchRef: capsule.source.branchRef,
      sourceHeadSha: capsule.source.headSha,
    }))).resolves.toMatchObject({ providerAuthorized: true, modelAvailable: true });
    await expect(service.execute(makePayload("chat.fastForwardCrossMachineHandoffLane", {
      laneId: " lane-2 ",
      expectedHead: ` ${capsule.source.headSha} `,
    }))).resolves.toEqual({ ok: true, head: capsule.source.headSha });
    await expect(service.execute(makePayload("chat.acceptCrossMachineHandoff", {
      capsule,
      capsuleFingerprint: "fingerprint-1",
    }))).resolves.toMatchObject({ laneId: "lane-2", session: { id: "session-2" } });
    await expect(service.execute(makePayload("chat.markCrossMachineHandoff", {
      sourceSessionId: capsule.source.sessionId,
      handoffId: capsule.handoffId,
      targetMachineName: "Destination Mac",
      targetLaneId: "lane-2",
      targetSessionId: "session-2",
    }))).resolves.toEqual({ marked: true });

    expect(validateCrossMachineSource).toHaveBeenCalledWith(expect.objectContaining({ capsule }));
    expect(preflightCrossMachineDestination).toHaveBeenCalledWith({
      targetModelId: capsule.target.targetModelId,
      sourceBranchRef: capsule.source.branchRef,
      sourceHeadSha: capsule.source.headSha,
    });
    expect(fastForwardCrossMachineHandoffLane).toHaveBeenCalledWith({
      laneId: "lane-2",
      expectedHead: capsule.source.headSha,
    });
    expect(acceptCrossMachineHandoff).toHaveBeenCalledWith({
      capsule,
      capsuleFingerprint: "fingerprint-1",
    });
    expect(markCrossMachineHandoff).toHaveBeenCalledWith({
      sourceSessionId: capsule.source.sessionId,
      handoffId: capsule.handoffId,
      targetMachineName: "Destination Mac",
      targetLaneId: "lane-2",
      targetSessionId: "session-2",
    });
  });

  it("forwards fork mode and sourceProvider through the cross-machine handoff bridge", async () => {
    const prepareCrossMachineHandoff = vi.fn().mockResolvedValue({
      capsule: { handoffId: "handoff-1" },
      capsuleFingerprint: "fingerprint-1",
      usedFallbackSummary: false,
      sanitizedSensitiveContext: false,
    });
    const preflightCrossMachineDestination = vi.fn().mockResolvedValue({
      providerAuthorized: true,
      modelAvailable: true,
      remoteBranchHeadSha: "a".repeat(40),
      existingLaneId: null,
      blockingErrors: [],
      warnings: [],
      forkHandoffSupport: { supported: true },
    });
    const { service } = createService({
      agentChatService: { prepareCrossMachineHandoff, preflightCrossMachineDestination },
    });

    await service.execute(makePayload("chat.prepareCrossMachineHandoff", {
      sourceSessionId: "session-1",
      handoffId: "handoff-1",
      targetModelId: "openai/gpt-5.5",
      mode: "fork",
    }));
    expect(prepareCrossMachineHandoff).toHaveBeenCalledWith(expect.objectContaining({ mode: "fork" }));

    await service.execute(makePayload("chat.preflightCrossMachineDestination", {
      targetModelId: "openai/gpt-5.5",
      sourceBranchRef: "feature/handoff",
      sourceHeadSha: "a".repeat(40),
      mode: "fork",
      sourceProvider: "claude",
    }));
    expect(preflightCrossMachineDestination).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "fork", sourceProvider: "claude" }),
    );

    await expect(service.execute(makePayload("chat.preflightCrossMachineDestination", {
      targetModelId: "openai/gpt-5.5",
      sourceBranchRef: "feature/handoff",
      sourceHeadSha: "a".repeat(40),
      mode: "resume",
    }))).rejects.toThrow("mode must be brief or fork");
  });

  it("routes github.publishCurrentProject through the GitHub service with validated args", async () => {
    const publishCurrentProject = vi.fn().mockResolvedValue({
      state: "pushed",
      owner: "acme",
      name: "ade",
      fullName: "acme/ade",
      htmlUrl: "https://github.com/acme/ade",
    });
    const { service } = createService({
      githubService: { publishCurrentProject },
    });

    expect(service.getSupportedActions()).toContain("github.publishCurrentProject");
    expect(service.getDescriptor("github.publishCurrentProject")).toEqual({
      action: "github.publishCurrentProject",
      scope: "project",
      policy: { viewerAllowed: true },
    });

    await expect(service.execute(makePayload("github.publishCurrentProject", {
      owner: "acme",
    }))).rejects.toThrow("github.publishCurrentProject requires name.");
    expect(publishCurrentProject).not.toHaveBeenCalled();

    const result = await service.execute(makePayload("github.publishCurrentProject", {
      owner: " acme ",
      name: " ade ",
      description: " Local-first agent desk ",
    }));

    expect(result).toEqual({
      state: "pushed",
      owner: "acme",
      name: "ade",
      fullName: "acme/ade",
      htmlUrl: "https://github.com/acme/ade",
    });
    expect(publishCurrentProject).toHaveBeenCalledWith({
      owner: "acme",
      name: "ade",
      description: "Local-first agent desk",
      isPrivate: true,
    });
  });

  it("routes GitHub issue picker reads through the GitHub service", async () => {
    const detectRepo = vi.fn().mockResolvedValue({ owner: "acme", name: "ade" });
    const listRepoIssues = vi.fn().mockResolvedValue([{ number: 42, title: "Wire attach" }]);
    const getIssue = vi.fn().mockResolvedValue({ number: 42, title: "Wire attach" });
    const { service } = createService({
      githubService: { detectRepo, listRepoIssues, getIssue },
    });

    expect(service.getSupportedActions()).toEqual(expect.arrayContaining([
      "github.detectRepo",
      "github.listRepoIssues",
      "github.getIssue",
    ]));

    await expect(service.execute(makePayload("github.detectRepo"))).resolves.toEqual({
      owner: "acme",
      name: "ade",
    });
    expect(detectRepo).toHaveBeenCalledTimes(1);

    await expect(service.execute(makePayload("github.listRepoIssues", {
      owner: "acme",
    }))).rejects.toThrow("github.listRepoIssues requires name.");
    expect(listRepoIssues).not.toHaveBeenCalled();

    await expect(service.execute(makePayload("github.listRepoIssues", {
      owner: " acme ",
      name: " ade ",
      state: "closed",
    }))).resolves.toEqual([{ number: 42, title: "Wire attach" }]);
    expect(listRepoIssues).toHaveBeenCalledWith("acme", "ade", { state: "closed" });

    await expect(service.execute(makePayload("github.getIssue", {
      owner: "acme",
      name: "ade",
      number: 0,
    }))).rejects.toThrow("github.getIssue requires a positive integer number.");

    await expect(service.execute(makePayload("github.getIssue", {
      owner: "acme",
      name: "ade",
      number: 42,
    }))).resolves.toEqual({ number: 42, title: "Wire attach" });
    expect(getIssue).toHaveBeenCalledWith("acme", "ade", 42);
  });

  it("routes GitHub session attach through the lane service", async () => {
    const issue = {
      id: "acme/ade#42",
      owner: "acme",
      repo: "ade",
      number: 42,
      title: "Wire attach",
    };
    const attachGitHubIssueToSession = vi.fn().mockReturnValue([{ issue }]);
    const detachGitHubIssueFromSession = vi.fn().mockReturnValue(true);
    const listGitHubIssuesForSession = vi.fn().mockReturnValue([{ issue }]);
    const listGitHubIssuesForLaneSessions = vi.fn().mockReturnValue([{ issue }]);
    const { service } = createService({
      laneService: {
        attachGitHubIssueToSession,
        detachGitHubIssueFromSession,
        listGitHubIssuesForSession,
        listGitHubIssuesForLaneSessions,
      },
    });

    await expect(service.execute(makePayload("lanes.attachGitHubIssueToSession", {
      issues: [issue],
    }))).rejects.toThrow("lanes.attachGitHubIssueToSession requires chatSessionId.");
    expect(attachGitHubIssueToSession).not.toHaveBeenCalled();

    await expect(service.execute(makePayload("lanes.attachGitHubIssueToSession", {
      chatSessionId: " chat-1 ",
      issues: [issue],
    }))).resolves.toEqual([{ issue }]);
    expect(attachGitHubIssueToSession).toHaveBeenCalledWith({
      chatSessionId: "chat-1",
      issues: [issue],
    });

    await expect(service.execute(makePayload("lanes.detachGitHubIssueFromSession", {
      chatSessionId: "chat-1",
      issueId: " acme/ade#42 ",
    }))).resolves.toBe(true);
    expect(detachGitHubIssueFromSession).toHaveBeenCalledWith({
      chatSessionId: "chat-1",
      issueId: "acme/ade#42",
    });

    await expect(service.execute(makePayload("lanes.listGitHubIssuesForSession", {
      chatSessionId: "chat-1",
    }))).resolves.toEqual([{ issue }]);
    await expect(service.execute(makePayload("lanes.listGitHubIssuesForLaneSessions", {
      laneId: "lane-1",
    }))).resolves.toEqual([{ issue }]);
  });

  it("routes Linear session attach through the lane service", async () => {
    const issue = {
      id: "issue-1",
      identifier: "ENG-1",
      title: "Wire Linear attach",
      projectId: "project-1",
      projectSlug: "eng",
      teamId: "team-1",
      teamKey: "ENG",
      stateId: "state-1",
      stateName: "Todo",
      stateType: "unstarted",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    };
    const attachLinearIssueToSession = vi.fn().mockReturnValue([{ issue }]);
    const { service } = createService({
      laneService: { attachLinearIssueToSession },
    });

    await expect(service.execute(makePayload("lanes.attachLinearIssueToSession", {
      issues: [issue],
    }))).rejects.toThrow("lanes.attachLinearIssueToSession requires chatSessionId.");
    expect(attachLinearIssueToSession).not.toHaveBeenCalled();

    await expect(service.execute(makePayload("lanes.attachLinearIssueToSession", {
      chatSessionId: " chat-1 ",
      issues: [issue, { id: "missing-required-fields" }],
    }))).resolves.toEqual([{ issue }]);
    expect(attachLinearIssueToSession).toHaveBeenCalledWith({
      chatSessionId: "chat-1",
      issues: [expect.objectContaining({ id: "issue-1", identifier: "ENG-1" })],
    });
  });
});

describe("mobile CTO identity updates", () => {
  it("drops the desktop-only cross-machine access switch and preserves other identity fields", async () => {
    const updateIdentity = vi.fn(async (patch: Record<string, unknown>) => patch);
    const { service } = createService({ ctoStateService: { updateIdentity } });

    const result = await service.execute(makePayload("cto.updateIdentity", {
      patch: { name: "Operator", crossMachineEnabled: false },
    }));

    expect(updateIdentity).toHaveBeenCalledWith({ name: "Operator" });
    expect(result).toEqual({ name: "Operator" });
    expect(updateIdentity.mock.calls[0]?.[0]).not.toHaveProperty("crossMachineEnabled");
  });
});

describe("session lifecycle remote commands", () => {
  function createLifecycleService(options?: {
    pushPublisherService?: Record<string, unknown>;
    session?: Record<string, unknown>;
    agentChatService?: Record<string, unknown>;
  }) {
    const sessionService = {
      settleSession: vi.fn(() => true),
      settleSessionReportingAbort: vi.fn(() => ({ found: true, settled: true })),
      unsettleSession: vi.fn(() => true),
      settleSessions: vi.fn(() => ["session-1"]),
      unsettleSessions: vi.fn(),
      snoozeSession: vi.fn(() => true),
      snoozeSessions: vi.fn(() => ["session-1"]),
      wakeSession: vi.fn(() => true),
      wakeSessions: vi.fn(() => ["session-1"]),
      setSettleOverride: vi.fn(() => true),
      clearWokeMarker: vi.fn(() => true),
      get: vi.fn(() => options?.session ?? ({ id: "session-1", toolType: "codex-chat" })),
    };
    const { service } = createService({
      sessionService,
      ...(options?.pushPublisherService ? { pushPublisherService: options.pushPublisherService } : {}),
      ...(options?.agentChatService ? { agentChatService: options.agentChatService } : {}),
    });
    return { service, sessionService };
  }

  it("settles and unsettles a session for clients with no local DB", async () => {
    const { service, sessionService } = createLifecycleService();
    await expect(service.execute(makePayload("session.settleSession", {
      sessionId: "session-1",
      outcome: "PR #841 merged",
    }))).resolves.toEqual({ ok: true, sessionId: "session-1" });
    expect(sessionService.settleSessionReportingAbort).toHaveBeenCalledWith("session-1", { outcome: "PR #841 merged" });

    await expect(service.execute(makePayload("session.unsettleSession", { sessionId: "session-1" })))
      .resolves.toEqual({ ok: true, sessionId: "session-1" });
    expect(sessionService.unsettleSession).toHaveBeenCalledWith("session-1");
  });

  it("resolves push attention when dismissing an explicit CLI ask", async () => {
    const handleSessionSettled = vi.fn();
    const { service, sessionService } = createLifecycleService({
      pushPublisherService: { handleSessionSettled },
      session: {
        id: "session-1",
        toolType: "codex",
        attentionRequestedAt: "2026-07-29T21:00:00.000Z",
      },
    });

    await expect(service.execute(makePayload("session.settleSession", {
      sessionId: "session-1",
      dismissPendingInput: true,
    }))).resolves.toEqual({ ok: true, sessionId: "session-1" });

    expect(handleSessionSettled).not.toHaveBeenCalled();
    expect(sessionService.settleSessionReportingAbort).toHaveBeenCalledWith("session-1", {});
  });

  // `dismissPendingInputBeforeSettle` mutates and can then throw for a row with
  // nothing pending. Run over a batch, that clears the earlier rows' prompts and
  // then settles nothing — a half-applied write reported as a plain error. The
  // guard has to reject before the first mutation, not merely fail overall.
  it("rejects a multi-session settle that asks to dismiss, before mutating anything", async () => {
    const dismissPendingInputForSettlement = vi.fn(() => true);
    const { service, sessionService } = createLifecycleService({
      agentChatService: { dismissPendingInputForSettlement },
      session: { id: "session-1", toolType: "codex-chat" },
    });

    await expect(service.execute(makePayload("session.settleSessions", {
      sessionIds: ["session-1", "session-2"],
      dismissPendingInput: true,
    }))).rejects.toThrow(/single session only/);

    expect(dismissPendingInputForSettlement).not.toHaveBeenCalled();
    expect(sessionService.settleSessions).not.toHaveBeenCalled();
  });

  it("still dismisses and settles a single-session bulk settle", async () => {
    const dismissPendingInputForSettlement = vi.fn(() => true);
    const { service, sessionService } = createLifecycleService({
      agentChatService: { dismissPendingInputForSettlement },
      session: { id: "session-1", toolType: "codex-chat" },
    });

    await expect(service.execute(makePayload("session.settleSessions", {
      sessionIds: ["session-1"],
      dismissPendingInput: true,
    }))).resolves.toEqual(["session-1"]);

    expect(dismissPendingInputForSettlement).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(sessionService.settleSessions).toHaveBeenCalledWith(["session-1"]);
  });

  // The non-chat branch is the one iOS actually exercises for an escalated
  // `ade chat ask` on a CLI row: no chat service to ask, so the host clears the
  // explicit attention request by forcing the pty back to idle.
  it("dismisses a non-chat row through the pty runtime, not the chat service", async () => {
    const dismissPendingInputForSettlement = vi.fn(() => true);
    const { service, sessionService } = createLifecycleService({
      agentChatService: { dismissPendingInputForSettlement },
      session: {
        id: "session-1",
        toolType: "codex",
        attentionRequestedAt: "2026-07-29T21:00:00.000Z",
      },
    });

    await expect(service.execute(makePayload("session.settleSessions", {
      sessionIds: ["session-1"],
      dismissPendingInput: true,
    }))).resolves.toEqual(["session-1"]);

    expect(dismissPendingInputForSettlement).not.toHaveBeenCalled();
    expect(sessionService.settleSessions).toHaveBeenCalledWith(["session-1"]);
  });

  // A bare terminal prompt has nothing the host knows how to clear. iOS gates
  // this shape out of the menu, so reaching it means a race — it must surface as
  // an error rather than settling a session still blocked on a human.
  it("refuses to dismiss a non-chat row with nothing pending", async () => {
    const { service, sessionService } = createLifecycleService({
      session: { id: "session-1", toolType: "codex" },
    });

    await expect(service.execute(makePayload("session.settleSessions", {
      sessionIds: ["session-1"],
      dismissPendingInput: true,
    }))).rejects.toThrow(/Resolve the terminal input/);

    expect(sessionService.settleSessions).not.toHaveBeenCalled();
  });

  it("leaves a multi-session settle untouched when it does not ask to dismiss", async () => {
    const dismissPendingInputForSettlement = vi.fn(() => true);
    const { service, sessionService } = createLifecycleService({
      agentChatService: { dismissPendingInputForSettlement },
    });

    await expect(service.execute(makePayload("session.settleSessions", {
      sessionIds: ["session-1", "session-2"],
    }))).resolves.toEqual(["session-1"]);

    expect(dismissPendingInputForSettlement).not.toHaveBeenCalled();
    expect(sessionService.settleSessions).toHaveBeenCalledWith(["session-1", "session-2"]);
  });

  it("leaves settlement push projection to the central session listener", async () => {
    const handleSessionSettled = vi.fn();
    const { service } = createLifecycleService({
      pushPublisherService: { handleSessionSettled },
    });

    await service.execute(makePayload("session.settleSession", { sessionId: "session-1" }));
    await service.execute(makePayload("session.settleSessions", { sessionIds: ["session-1"] }));

    expect(handleSessionSettled).not.toHaveBeenCalled();
  });

  it("normalizes the snooze deadline and rejects unparseable ones", async () => {
    const { service, sessionService } = createLifecycleService();
    const futureIso = new Date(Date.now() + 60 * 60_000).toISOString();
    await expect(service.execute(makePayload("session.snoozeSession", {
      sessionId: "session-1",
      untilIso: futureIso,
    }))).resolves.toEqual({
      ok: true,
      sessionId: "session-1",
      snoozedUntil: futureIso,
    });
    expect(sessionService.snoozeSession).toHaveBeenCalledWith("session-1", futureIso);

    await expect(service.execute(makePayload("session.snoozeSession", { sessionId: "session-1" })))
      .rejects.toThrow(/untilIso/);
    await expect(service.execute(makePayload("session.snoozeSession", {
      sessionId: "session-1",
      untilIso: "tomorrow",
    }))).rejects.toThrow(/ISO-8601/);
    await expect(service.execute(makePayload("session.snoozeSessions", {
      sessionIds: [],
      untilIso: futureIso,
    }))).rejects.toThrow(/at least one session id/);
  });

  it("rejects snooze deadlines that are already in the past", async () => {
    // Snoozed-ness is derived (`snoozedUntil > now`), so accepting a past
    // deadline would write the row and change nothing — the client would report
    // "Snoozed" over a row that never left the list. Both the single and the
    // bulk action must refuse, and neither may reach sessionService.
    const { service, sessionService } = createLifecycleService();
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    await expect(service.execute(makePayload("session.snoozeSession", {
      sessionId: "session-1",
      untilIso: pastIso,
    }))).rejects.toThrow(/untilIso to be in the future/);
    await expect(service.execute(makePayload("session.snoozeSessions", {
      sessionIds: ["session-1"],
      snoozedUntil: pastIso,
    }))).rejects.toThrow(/untilIso to be in the future/);
    expect(sessionService.snoozeSession).not.toHaveBeenCalled();
    expect(sessionService.snoozeSessions).not.toHaveBeenCalled();
  });

  it("defaults the wake reason to manual and validates the union", async () => {
    const { service, sessionService } = createLifecycleService();
    await expect(service.execute(makePayload("session.wakeSession", { sessionId: "session-1" })))
      .resolves.toEqual({ ok: true, sessionId: "session-1", reason: "manual" });
    expect(sessionService.wakeSession).toHaveBeenCalledWith("session-1", "manual");

    await expect(service.execute(makePayload("session.wakeSessions", {
      sessionIds: ["session-1"],
      reason: "turn_complete",
    }))).resolves.toEqual(["session-1"]);
    expect(sessionService.wakeSessions).toHaveBeenCalledWith(["session-1"], "turn_complete");

    await expect(service.execute(makePayload("session.wakeSession", {
      sessionId: "session-1",
      reason: "vibes",
    }))).rejects.toThrow(/reason must be one of/);
  });

  it("guards the settle override union and clears the woke marker", async () => {
    const { service, sessionService } = createLifecycleService();
    await expect(service.execute(makePayload("session.setSettleOverride", {
      sessionId: "session-1",
      override: "active",
    }))).resolves.toEqual({ ok: true, sessionId: "session-1", settleOverride: "active" });
    expect(sessionService.setSettleOverride).toHaveBeenCalledWith("session-1", "active");

    await expect(service.execute(makePayload("session.setSettleOverride", {
      sessionId: "session-1",
      override: null,
    }))).resolves.toEqual({ ok: true, sessionId: "session-1", settleOverride: null });

    await expect(service.execute(makePayload("session.setSettleOverride", {
      sessionId: "session-1",
      override: "snoozed",
    }))).rejects.toThrow(/'settled', 'active', or null/);

    await expect(service.execute(makePayload("session.clearWokeMarker", { sessionId: "session-1" })))
      .resolves.toEqual({ ok: true, sessionId: "session-1" });
    expect(sessionService.clearWokeMarker).toHaveBeenCalledWith("session-1");
  });
});

describe("lanes branch drift remote commands", () => {
  it("reads and resolves branch drift over sync", async () => {
    const getBranchDrift = vi.fn(async () => ({
      expectedBranchRef: "ade/feature",
      headBranchRef: "hotfix-auth",
    }));
    const resolveBranchDrift = vi.fn(async () => ({ resolution: "keep-head" }));
    const { service: driftService } = createService({
      laneService: { getBranchDrift, resolveBranchDrift },
    });

    await expect(driftService.execute(makePayload("lanes.getBranchDrift", { laneId: "lane-1" })))
      .resolves.toEqual({ expectedBranchRef: "ade/feature", headBranchRef: "hotfix-auth" });
    await expect(driftService.execute(makePayload("lanes.getBranchDrift", {})))
      .rejects.toThrow(/laneId/);

    await expect(driftService.execute(makePayload("lanes.resolveBranchDrift", {
      laneId: "lane-1",
      resolution: "keep-head",
      expectedHeadBranchRef: "hotfix-auth",
    }))).resolves.toEqual({ resolution: "keep-head" });
    expect(resolveBranchDrift).toHaveBeenCalledWith({
      laneId: "lane-1",
      resolution: "keep-head",
      expectedHeadBranchRef: "hotfix-auth",
    });

    await expect(driftService.execute(makePayload("lanes.resolveBranchDrift", {
      laneId: "lane-1",
      resolution: "rebase",
    }))).rejects.toThrow(/'switch-back' or 'keep-head'/);
  });
});

describe("mobile lifecycle command contract", () => {
  it("advertises the phone's lifecycle actions and accepts its null-free clear sentinel", async () => {
    const setSettleOverride = vi.fn(() => true);
    const { service } = createService({
      sessionService: {
        settleSessions: vi.fn(() => ["session-1"]),
        unsettleSessions: vi.fn(),
        setSettleOverride,
        snoozeSession: vi.fn(() => true),
        wakeSession: vi.fn(() => true),
        clearWokeMarker: vi.fn(() => true),
      },
    });

    // A board move is reversible for five seconds and then final. Replaying one
    // off a reconnect queue would move a card the user stopped looking at
    // minutes ago, with its undo toast long gone — so this pair alone is not
    // queueable, and that is the contract, not an omission.
    const NON_QUEUEABLE_SESSION_ACTIONS = new Set(["session.moveOnBoard", "session.undoBoardMove"]);
    // iOS gates its lifecycle UI on these appearing in hello_ok's descriptor
    // list, so a missing registration silently hides the whole feature.
    for (const action of MOBILE_SYNC_OPTIONAL_REMOTE_COMMAND_ACTIONS) {
      if (!action.startsWith("session.")) continue;
      expect(service.getDescriptor(action)).toEqual({
        action,
        scope: "project",
        policy: { viewerAllowed: true, queueable: !NON_QUEUEABLE_SESSION_ACTIONS.has(action) },
      });
    }

    // The phone cannot put a JSON null in its [String: Any] arg dict, so it
    // sends the "clear" sentinel instead.
    await expect(service.execute(makePayload("session.setSettleOverride", {
      sessionId: "session-1",
      override: "clear",
    }))).resolves.toEqual({ ok: true, sessionId: "session-1", settleOverride: null });
    expect(setSettleOverride).toHaveBeenCalledWith("session-1", null);
  });
});

describe("machine_stats remote commands", () => {
  // ADE Web and the phone read a machine's memory stress and close an app on
  // it over sync. Reads are any paired device's; a Close is the person's own
  // act, so only their phone or browser may send it, and it is never queued.
  it("serves the reads to any paired device and a Close only to the person's phone or browser", async () => {
    const { service } = createService();
    const browser = { pairingRecord: { peerDeviceType: "browser" } as never };
    const iphone = { pairingRecord: { peerPlatform: "iOS", peerDeviceType: "phone" } as never };
    const desktop = { pairingRecord: { peerDeviceType: "desktop" } as never };
    const gate = (action: string, peer: { pairingRecord: never }, hostProjectId: string | null) => evaluateRemoteCommandPolicy({
      action,
      descriptor: service.getDescriptor(action),
      peer,
      requestedProjectId: null,
      hostProjectId,
    });
    for (const action of ["machine_stats.get", "machine_stats.getMemoryPressure", "machine_stats.listMemoryHogs"]) {
      expect(service.getDescriptor(action)?.scope, action).toBe("runtime");
      for (const peer of [browser, iphone, desktop]) expect(gate(action, peer, "project-1"), action).toBeNull();
    }
    expect(service.getDescriptor("machine_stats.stopProcessGroup")).toEqual({
      action: "machine_stats.stopProcessGroup",
      scope: "runtime",
      policy: { viewerAllowed: false, controllerAllowed: true, queueable: false },
    });
    // Machine-level: no project needs to be named, whatever the host has open.
    expect(gate("machine_stats.stopProcessGroup", browser, "project-1")).toBeNull();
    expect(gate("machine_stats.stopProcessGroup", iphone, null)).toBeNull();
    expect(gate("machine_stats.stopProcessGroup", desktop, "project-1")?.code).toBe("forbidden_command");
    // The brain checks the arguments before it lists or signals anything.
    await expect(service.execute(makePayload("machine_stats.stopProcessGroup", {}))).rejects.toThrow(/groupKey/);
    await expect(service.execute(makePayload("machine_stats.stopProcessGroup", { groupKey: "user_app:chrome", force: "yes" })))
      .rejects.toThrow(/force/);
  });
});

describe("lane share guest command policy", () => {
  // Default refuse: a guest may run only the listed reads, whatever a
  // command's descriptor allows a paired device, and every listed read must
  // be one this registry serves to a viewer with no approval.
  it("refuses every registered command a guest is not listed for", () => {
    const { service } = createService();
    const guest = { pairingRecord: null, laneShareGuest: { guest: true } };
    const actions = service.getSupportedActions();
    expect(actions.length).toBeGreaterThan(50);
    for (const action of actions) {
      const rejection = evaluateRemoteCommandPolicy({
        action,
        descriptor: service.getDescriptor(action),
        peer: guest,
        requestedProjectId: "project-1",
        hostProjectId: "project-1",
      });
      if (isLaneShareGuestCommand(action)) expect([action, rejection]).toEqual([action, null]);
      else expect([action, rejection?.code]).toEqual([action, "forbidden_command"]);
    }
    for (const action of Object.keys(LANE_SHARE_GUEST_COMMANDS)) {
      const policy = service.getDescriptor(action as never)?.policy;
      // A guest command is one a viewer or a paired controller may run; the
      // host's rights gate decides it for the guest.
      expect([action, Boolean(policy?.viewerAllowed || policy?.controllerAllowed)]).toEqual([action, true]);
      expect(policy).not.toMatchObject({ requiresApproval: true });
      expect(policy).not.toMatchObject({ localOnly: true });
    }
  });

  // The host sets the author of a guest's message and the commit note the
  // agent reads; the chat shows the guest's own text. An author in the args
  // is never the one that counts (the chat service strips it).
  it.each<[string, string, Record<string, unknown>, string]>([
    ["a sent message", "chat.send", { sessionId: "chat-1", text: "Fix the test." }, "sendMessage"],
    ["a steer", "chat.steer", { sessionId: "chat-1", text: "Fix the test." }, "steerUserMessage"],
  ])("gives %s the host's guest author and note", async (_label, action, args, method) => {
    const call = vi.fn().mockResolvedValue({ steerId: "steer-1", queued: true });
    const { service } = createService({ agentChatService: { [method]: call } });
    const author = { kind: "guest" as const, userId: "user_guest", name: "Guest Person" };
    await service.execute(makePayload(action, args), { author, agentNote: "\n\nCo-authored-by: Guest Person <guest-1@users.noreply.ade-app.dev>" });
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Fix the test.\n\nCo-authored-by: Guest Person <guest-1@users.noreply.ade-app.dev>",
        displayText: "Fix the test.",
      }),
      expect.objectContaining({ author }),
    );
    // The owner's own message: no author, no note.
    call.mockClear();
    await service.execute(makePayload(action, args));
    expect(call.mock.calls[0]![0]).toMatchObject({ text: "Fix the test." });
    expect(call.mock.calls[0]![0]).not.toHaveProperty("displayText");
    expect(call.mock.calls[0]![1]?.author).toBeUndefined();
  });

  it("serves chat.openBundle with redacted projectConfig and capped slashCommands", async () => {
    const getChatEventHistory = vi.fn().mockResolvedValue({
      sessionId: "chat-bundle-1",
      events: [],
      truncated: false,
      sessionFound: true,
    });
    const getSessionSummary = vi.fn().mockResolvedValue({
      sessionId: "chat-bundle-1",
      title: "Bundled Chat",
    });
    const getSlashCommands = vi.fn().mockResolvedValue(
      Array.from({ length: 205 }, (_, i) => ({ name: `/cmd-${i}`, source: "project" })),
    );
    const projectConfigGet = vi.fn().mockReturnValue({
      shared: { ai: { apiKeys: { anthropic: "sk-ant-secret-123" }, defaultProvider: "claude" } },
      local: { ai: { apiKeys: { openai: "sk-openai-secret-456" } } },
      effective: { ai: { apiKeys: { anthropic: "sk-ant-secret-123" }, defaultProvider: "claude" } },
    });
    const { service } = createService({
      agentChatService: { getChatEventHistory, getSessionSummary, getSlashCommands },
      projectConfigService: { get: projectConfigGet },
    });
    expect(service.getSupportedActions()).toContain("chat.openBundle");

    const result = await service.execute(makePayload("chat.openBundle", {
      sessionId: "chat-bundle-1",
      includeSummary: true,
      includeProjectConfig: true,
      includeSlashCommands: true,
    })) as {
      history: { sessionId: string };
      summary: { title: string } | null;
      projectConfig?: { effective?: { ai?: { defaultProvider?: string } } };
      slashCommands?: unknown[];
    };

    expect(result.history.sessionId).toBe("chat-bundle-1");
    expect(result.summary?.title).toBe("Bundled Chat");
    expect(result.slashCommands).toHaveLength(200);
    expect(result.projectConfig?.effective?.ai?.defaultProvider).toBe("claude");
    const serializedConfig = JSON.stringify(result.projectConfig);
    expect(serializedConfig).not.toContain("sk-ant-secret-123");
    expect(serializedConfig).not.toContain("sk-openai-secret-456");
  });

  // A guest's read must not write on the host: `work.getSession` hydrates a
  // closed CLI row's resume target (a session row write) only for the owner.
  it.each<[string, { readOnly?: boolean }, number]>([
    ["an owner's read", {}, 1],
    ["a read-only (guest) read", { readOnly: true }, 0],
  ])("writes resume targets on %s of work.getSession only when it may write", async (_label, context, writes) => {
    const session = { id: "session-1", tracked: true, status: "exited", toolType: "claude", resumeMetadata: null };
    const { service, ptyService } = createService({ sessionService: { get: vi.fn().mockReturnValue(session) } });
    await service.execute(makePayload("work.getSession", { sessionId: "session-1" }), context);
    expect(ptyService.ensureResumeTargets).toHaveBeenCalledTimes(writes);
  });
});

describe("prs.land", () => {
  it("omits optional fields that are absent or blank", async () => {
    const land = vi.fn().mockResolvedValue({ prId: "pr-1", success: true });
    const { service } = createService({ prService: { land } });

    await service.execute(makePayload("prs.land", {
      prId: "pr-1",
      method: "merge",
      commitTitle: "   ",
    }));

    expect(land).toHaveBeenCalledWith({ prId: "pr-1", method: "merge" });
  });

  it("rejects an invalid method", async () => {
    const land = vi.fn();
    const { service } = createService({ prService: { land } });

    await expect(
      service.execute(makePayload("prs.land", { prId: "pr-1", method: "fast-forward" })),
    ).rejects.toThrow("prs.land requires method to be merge, squash, or rebase.");
    expect(land).not.toHaveBeenCalled();
  });
});

describe("prs.updateBranch", () => {
  it("rejects an invalid strategy", async () => {
    const updateBranch = vi.fn();
    const { service } = createService({ prService: { updateBranch } });

    await expect(
      service.execute(makePayload("prs.updateBranch", { prId: "pr-1", strategy: "squash" })),
    ).rejects.toThrow("prs.updateBranch requires strategy to be merge or rebase.");
    expect(updateBranch).not.toHaveBeenCalled();
  });
});

describe("lanes.suggestName", () => {
  it("returns the model-suggested name on success", async () => {
    const suggestLaneNameFromPrompt = vi.fn().mockResolvedValue("refactor-auth-flow");
    const { service, logger } = createService({ agentChatService: { suggestLaneNameFromPrompt } });

    const result = await service.execute(makePayload("lanes.suggestName", {
      laneId: "lane-1",
      prompt: "please refactor the auth flow",
      modelId: "anthropic/claude-haiku-4-5",
      fallbackName: "fallback-auth-flow",
    }));

    expect(result).toEqual({ name: "refactor-auth-flow", hostApplied: false });
    expect(suggestLaneNameFromPrompt).toHaveBeenCalledWith({
      laneId: "lane-1",
      prompt: "please refactor the auth flow",
      modelId: "anthropic/claude-haiku-4-5",
      fallbackName: "fallback-auth-flow",
    });
    expect(logger.info).toHaveBeenCalledWith("sync.lanes_suggest_name_succeeded", {
      laneId: "lane-1",
      modelId: "anthropic/claude-haiku-4-5",
      name: "refactor-auth-flow",
    });
  });

  it("forwards the launched chat model alongside the naming model", async () => {
    const suggestLaneNameFromPrompt = vi.fn().mockResolvedValue("refactor-auth-flow");
    const { service } = createService({ agentChatService: { suggestLaneNameFromPrompt } });

    await service.execute(makePayload("lanes.suggestName", {
      laneId: "lane-1",
      prompt: "please refactor the auth flow",
      modelId: "anthropic/claude-haiku-4-5",
      chatModelId: "openai/gpt-5.6-sol",
    }));

    // The host naming fallback chain needs the launched model to escape a
    // naming provider that is broken at the provider level; dropping it here
    // would strand every remote client on the naming model alone.
    expect(suggestLaneNameFromPrompt).toHaveBeenCalledWith({
      laneId: "lane-1",
      prompt: "please refactor the auth flow",
      modelId: "anthropic/claude-haiku-4-5",
      chatModelId: "openai/gpt-5.6-sol",
    });
  });

  it("forwards temporary branch and attachments to the combined host identity generator", async () => {
    const generateAutoLaneIdentity = vi.fn().mockResolvedValue({
      laneTitle: "Claude OAuth Login",
      branchFragment: "claude-oauth-login",
      source: "ai",
      laneRenameOutcome: "renamed",
      branchRenameOutcome: "renamed",
      branchRef: "refs/heads/ade/claude-oauth-login",
    });
    const { service } = createService({ agentChatService: { generateAutoLaneIdentity } });

    const result = await service.execute(makePayload("lanes.suggestName", {
      laneId: "lane-1",
      prompt: "This login button hangs after OAuth redirects",
      modelId: "anthropic/claude-haiku-4-5",
      fallbackName: "Claude Auth Login",
      temporaryBranch: "ade/1a2b3c4d",
      attachments: [
        { path: "/tmp/login.png", type: "image" },
        { path: "/tmp/context.txt", type: "file" },
        { path: "", type: "image" },
        { path: "/tmp/ignored.bin", type: "unsupported" },
      ],
    }));

    expect(result).toEqual({ name: "Claude OAuth Login", hostApplied: true });
    expect(generateAutoLaneIdentity).toHaveBeenCalledWith({
      laneId: "lane-1",
      prompt: "This login button hangs after OAuth redirects",
      modelId: "anthropic/claude-haiku-4-5",
      fallbackName: "Claude Auth Login",
      temporaryBranch: "ade/1a2b3c4d",
      attachments: [
        { path: "/tmp/login.png", type: "image" },
        { path: "/tmp/context.txt", type: "file" },
      ],
    });
  });

  it("falls back to the client's deterministic name and logs when the naming service throws", async () => {
    const suggestLaneNameFromPrompt = vi.fn().mockRejectedValue(new Error("boom"));
    const { service, logger } = createService({ agentChatService: { suggestLaneNameFromPrompt } });

    const result = await service.execute(makePayload("lanes.suggestName", {
      laneId: "lane-1",
      prompt: "fix the flaky login test",
      modelId: "m",
      fallbackName: "fix the flaky login test",
    }));

    expect(result).toEqual({ name: "fix the flaky login test" });
    expect(logger.warn).toHaveBeenCalledWith(
      "sync.lanes_suggest_name_failed",
      expect.objectContaining({ laneId: "lane-1", modelId: "m" }),
    );
  });

  it("falls back when the naming service returns an empty string", async () => {
    const suggestLaneNameFromPrompt = vi.fn().mockResolvedValue("   ");
    const { service } = createService({ agentChatService: { suggestLaneNameFromPrompt } });

    const result = await service.execute(makePayload("lanes.suggestName", {
      laneId: "lane-1",
      prompt: "build the dashboard",
      modelId: "m",
      fallbackName: "build the dashboard",
    }));

    expect(result).toEqual({ name: "build the dashboard", hostApplied: false });
  });

  it("rejects when prompt is missing", async () => {
    const { service } = createService();

    await expect(
      service.execute(makePayload("lanes.suggestName", { laneId: "lane-1", modelId: "m" })),
    ).rejects.toThrow("lanes.suggestName requires prompt.");
  });
});

describe("lanes.unarchive", () => {
  it("recreates the lane environment while preserving the mobile response", async () => {
    const lane = {
      id: "lane-1",
      name: "Lane one",
      laneType: "worktree",
      worktreePath: "/repo/.ade/worktrees/lane-1",
    };
    const unarchive = vi.fn().mockResolvedValue({
      lane,
      worktreeRecreated: true,
    });
    const list = vi.fn().mockResolvedValue([lane]);
    const envInitConfig = { dependencies: ["npm install"] };
    const lease = {
      laneId: "lane-1",
      rangeStart: 4100,
      rangeEnd: 4199,
      status: "active",
    };
    // Allocator fake that behaves like the real one: nothing held until
    // `acquire`, the acquired lease afterwards — the overlay context reads the
    // lease back off the allocator rather than being handed one.
    let held: typeof lease | null = null;
    const getLease = vi.fn(() => held);
    const acquire = vi.fn(() => {
      held = lease;
      return lease;
    });
    const getEffective = vi.fn().mockReturnValue({
      laneEnvInit: null,
      laneOverlayPolicies: [],
    });
    const resolveEnvInitConfig = vi.fn().mockReturnValue(envInitConfig);
    const initLaneEnvironment = vi.fn().mockResolvedValue({ state: "ready" });
    const { service } = createService({
      laneService: { unarchive, list },
      projectConfigService: {
        getEffective,
      },
      laneEnvironmentService: {
        resolveEnvInitConfig,
        initLaneEnvironment,
      },
      portAllocationService: {
        getLease,
        acquire,
      },
    });

    await expect(
      service.execute(makePayload("lanes.unarchive", { laneId: "lane-1" })),
    ).resolves.toEqual({ ok: true });
    expect(unarchive).toHaveBeenCalledWith({ laneId: "lane-1" });
    expect(list).toHaveBeenCalledWith({ includeArchived: false, includeStatus: false });
    expect(acquire).toHaveBeenCalledWith("lane-1");
    expect(acquire.mock.invocationCallOrder[0]).toBeLessThan(getEffective.mock.invocationCallOrder[0]!);
    expect(acquire.mock.invocationCallOrder[0]).toBeLessThan(resolveEnvInitConfig.mock.invocationCallOrder[0]!);
    const overrides = { portRange: { start: 4100, end: 4199 } };
    expect(resolveEnvInitConfig).toHaveBeenCalledWith(null, overrides);
    expect(initLaneEnvironment).toHaveBeenCalledWith(lane, envInitConfig, overrides);
  });
});

describe("lanes.deleteIfUnused", () => {
  // A discarded phone start removes the lane it made with this. The check and
  // the delete are one step on the machine, and it is never queued: a delete
  // sent later must not remove a lane someone started a session in.
  const lane = { baseRef: "main", branchRef: "ade/fix", worktreePath: "/repo/.ade/worktrees/fix", laneType: "worktree", linearIssue: null };
  it.each([
    { name: "an empty lane goes", found: lane, sessions: [], deleted: true },
    { name: "a lane with a session (open, ended or archived) stays", found: lane, sessions: [{ id: "s1", laneId: "lane-1" }], deleted: false },
    { name: "a lane already gone is not an error", found: null, sessions: [], deleted: false },
    { name: "the main checkout stays", found: { ...lane, laneType: "primary" }, sessions: [], deleted: false },
  ])("$name", async ({ found, sessions, deleted }) => {
    const remove = vi.fn().mockResolvedValue({ savedWork: null });
    const getLaneBaseAndBranch = vi.fn(() => {
      if (!found) throw new Error("Lane not found: lane-1");
      return found;
    });
    const list = vi.fn().mockReturnValue(sessions);
    const { service } = createService({
      laneService: { delete: remove, getLaneBaseAndBranch, list: vi.fn().mockResolvedValue([]) },
      sessionService: { list },
    });

    expect(service.getDescriptor("lanes.deleteIfUnused")?.policy.queueable).toBeFalsy();
    await expect(service.execute(makePayload("lanes.deleteIfUnused", { laneId: "lane-1" }))).resolves.toEqual({ deleted });
    if (deleted) {
      expect(remove).toHaveBeenCalledWith({ laneId: "lane-1" }, expect.anything());
      expect(list.mock.invocationCallOrder.at(-1)!).toBeLessThan(remove.mock.invocationCallOrder[0]!);
    } else {
      expect(remove).not.toHaveBeenCalled();
    }
  });
});

describe("lanes.refreshSnapshots conditional responses", () => {
  function createLaneListService(options?: {
    sessions?: Record<string, unknown>[];
    chats?: Record<string, unknown>[];
  }) {
    const lanes = [{ id: "lane-1", name: "Lane one", status: { dirty: false, ahead: 0, behind: 0 } }];
    const laneService = {
      refreshSnapshots: vi.fn().mockResolvedValue({ refreshedCount: 1, lanes }),
      listStateSnapshots: vi.fn().mockReturnValue([]),
      getSummary: vi.fn().mockResolvedValue(lanes[0]),
      getStateSnapshot: vi.fn().mockResolvedValue(null),
    };
    const sessionService = { list: vi.fn().mockReturnValue(options?.sessions ?? []) };
    const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() };
    const service = createSyncRemoteCommandService({
      laneService,
      prService: {},
      ptyService: {},
      sessionService,
      ...(options?.chats
        ? { agentChatService: { listSessions: vi.fn().mockResolvedValue(options.chats) } }
        : {}),
      fileService: {},
      logger,
    } as any);
    return { service, laneService };
  }

  it("prioritizes provider-blocked chat attention over another running session", async () => {
    const { service } = createLaneListService({
      sessions: [
        {
          id: "cli-1",
          laneId: "lane-1",
          status: "running",
          runtimeState: "running",
          toolType: "codex",
          lastOutputPreview: "Working",
        },
        {
          id: "chat-1",
          laneId: "lane-1",
          status: "running",
          runtimeState: "idle",
          toolType: "codex-chat",
          lastOutputPreview: "Question restored",
        },
      ],
      chats: [{
        sessionId: "chat-1",
        laneId: "lane-1",
        status: "active",
        awaitingInput: true,
        pendingInputItemId: null,
      }],
    });

    const result = await service.execute(makePayload("lanes.refreshSnapshots")) as {
      snapshots: Array<{ runtime: { bucket: string; runningCount: number; awaitingInputCount: number } }>;
    };

    expect(result.snapshots[0]?.runtime).toMatchObject({
      bucket: "awaiting-input",
      runningCount: 1,
      awaitingInputCount: 1,
    });
  });

  it("counts unprojected failed chats as ended in lane list and detail snapshots", async () => {
    const failedAt = "2026-07-31T12:00:00.000Z";
    const { service } = createLaneListService({
      sessions: [{
        id: "failed-chat",
        laneId: "lane-1",
        status: "running",
        runtimeState: "running",
        toolType: "codex-chat",
        lastTurnFailedAt: failedAt,
        lastOutputPreview: "The turn failed",
      }],
      chats: [],
    });

    const list = await service.execute(makePayload("lanes.refreshSnapshots")) as {
      snapshots: Array<{ runtime: Record<string, unknown> }>;
    };
    const detail = await service.execute(makePayload("lanes.getDetail", { laneId: "lane-1" })) as {
      runtime: Record<string, unknown>;
    };

    expect(list.snapshots[0]?.runtime).toMatchObject({
      bucket: "ended",
      runningCount: 0,
      endedCount: 1,
      sessionCount: 1,
    });
    expect(detail.runtime).toMatchObject({
      bucket: "ended",
      runningCount: 0,
      endedCount: 1,
      sessionCount: 1,
    });
  });

  it("returns the full payload with a signature, then notModified for a matching ifNoneMatch", async () => {
    const { service } = createLaneListService();

    const first = (await service.execute(makePayload("lanes.refreshSnapshots"))) as {
      lanes: unknown[];
      snapshots: unknown[] | null;
      signature: string;
      notModified: boolean;
    };
    expect(first.notModified).toBe(false);
    expect(first.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(first.lanes).toHaveLength(1);
    expect(first.snapshots).toHaveLength(1);

    const second = (await service.execute(
      makePayload("lanes.refreshSnapshots", { ifNoneMatch: first.signature }),
    )) as { lanes: unknown[]; snapshots: unknown[] | null; signature: string; notModified: boolean };
    expect(second.notModified).toBe(true);
    expect(second.signature).toBe(first.signature);
    expect(second.lanes).toEqual([]);
    expect(second.snapshots).toBeNull();
  });

  it("returns the full payload again when ifNoneMatch is stale", async () => {
    const { service } = createLaneListService();

    const result = (await service.execute(
      makePayload("lanes.refreshSnapshots", { ifNoneMatch: "0".repeat(64) }),
    )) as { lanes: unknown[]; signature: string; notModified: boolean };
    expect(result.notModified).toBe(false);
    expect(result.lanes).toHaveLength(1);
    expect(result.signature).not.toBe("0".repeat(64));
  });
});

describe("web-reachable settings and lane-risk commands", () => {
  it("lets paired devices run the AI settings write and refreshes scheduled work", async () => {
    // `viewerAllowed: false` is refused for EVERY paired device, not just
    // viewers ("not available to paired controller devices" in syncHostService),
    // so registering these that way left AI settings silently unsaveable from
    // the web client — the bug this command exists to fix.
    const updateAiConfig = vi.fn();
    const refreshScheduledWork = vi.fn();
    const { service } = createService({
      projectConfigService: { updateAiConfig },
      agentChatService: { refreshScheduledWork },
    });

    expect(service.getPolicy("ai.updateConfig")?.viewerAllowed).toBe(true);
    expect(service.getPolicy("ai.deleteApiKey")?.viewerAllowed).toBe(true);

    await service.execute(makePayload("ai.updateConfig", { defaultProvider: "codex" }));

    // The write goes through the AI-config writer (local layer), never a
    // whole-snapshot save that would put `ai` back into the dropped shared layer.
    expect(updateAiConfig).toHaveBeenCalledTimes(1);
    expect(updateAiConfig).toHaveBeenCalledWith(expect.objectContaining({ defaultProvider: "codex" }));
    // The desktop IPC handler does this too; omitting it leaves scheduled runs
    // on the previous AI configuration.
    expect(refreshScheduledWork).toHaveBeenCalledTimes(1);
  });

  it("answers lane delete/reclaim risk from the brain instead of an all-clear default", async () => {
    // With no handler the web client fell back to dirty:false /
    // hasUnpushedCommits:false and under-reported what a delete would destroy.
    const getDeleteRisk = vi.fn().mockResolvedValue({
      laneId: "lane-1",
      dirty: true,
      hasUnpushedCommits: true,
      unpushedCommitCount: 3,
    });
    const getReclaimRisk = vi.fn().mockResolvedValue({ laneId: "lane-1", dirty: true });
    const { service } = createService({ laneService: { getDeleteRisk, getReclaimRisk } });

    const risk = await service.execute(makePayload("lanes.getDeleteRisk", { laneId: "lane-1" }));

    expect(getDeleteRisk).toHaveBeenCalledWith("lane-1");
    expect(risk).toEqual(expect.objectContaining({ dirty: true, unpushedCommitCount: 3 }));
    await expect(service.execute(makePayload("lanes.getReclaimRisk", { laneId: "lane-1" })))
      .resolves.toEqual(expect.objectContaining({ dirty: true }));
  });

  it("rejects a CLI launch whose payload is missing the fields the launcher needs", async () => {
    const { service } = createService({});

    await expect(service.execute(makePayload("chat.launchCli", { provider: "claude" })))
      .rejects.toThrow(/laneId/);
    await expect(service.execute(makePayload("chat.launchCli", { laneId: "lane-1", provider: "claude" })))
      .rejects.toThrow(/kickoffPrompt/);
  });

  it("forwards preset and credential identity through chat CLI launches", async () => {
    const create = vi.fn().mockResolvedValue({ sessionId: "session-chat-cli", ptyId: "pty-chat-cli", pid: 1 });
    const { service } = createService({
      laneService: {
        getLaneWorktreePath: vi.fn(() => "/repo/lane-1"),
        getLaneBaseAndBranch: vi.fn(() => undefined),
      },
      ptyService: { create },
    });

    await service.execute(makePayload("chat.launchCli", {
      laneId: "lane-1",
      provider: "opencode",
      kickoffPrompt: "Use the selected harness.",
      presetId: "preset-work",
      credentialId: "credential-work",
    }));

    const createArg = create.mock.calls[0]?.[0] as {
      resumeMetadata?: Record<string, unknown>;
    };
    expect(createArg.resumeMetadata).toEqual(expect.objectContaining({
      provider: "opencode",
      presetId: "preset-work",
      credentialId: "credential-work",
      launch: expect.objectContaining({
        presetId: "preset-work",
        credentialId: "credential-work",
      }),
    }));
  });

  it("omits activity guidance when the runtime cannot accept activity reports", async () => {
    const create = vi.fn().mockResolvedValue({ sessionId: "session-chat-cli", ptyId: "pty-chat-cli", pid: 1 });
    const { service } = createService({
      sessionActivityReportingEnabled: false,
      laneService: {
        getLaneWorktreePath: vi.fn(() => "/repo/lane-1"),
        getLaneBaseAndBranch: vi.fn(() => undefined),
      },
      ptyService: { create },
    });

    await service.execute(makePayload("chat.launchCli", {
      laneId: "lane-1",
      provider: "codex",
      kickoffPrompt: "Run the checks.",
    }));

    const createArg = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(JSON.stringify(createArg)).not.toContain("Activity detail for this tracked DAEX CLI session");
  });

  it("omits work-session activity guidance when the runtime cannot accept activity reports", async () => {
    const create = vi.fn().mockResolvedValue({ sessionId: "session-work-cli", ptyId: "pty-work-cli", pid: 1 });
    const { service } = createService({
      sessionActivityReportingEnabled: false,
      laneService: {
        getLaneBaseAndBranch: vi.fn(() => ({ worktreePath: "/repo/lane-1" })),
      },
      ptyService: { create },
    });

    await service.execute(makePayload("work.startCliSession", {
      laneId: "lane-1",
      provider: "codex",
      permissionMode: "edit",
      initialInput: "Run the checks.",
    }));

    const createArg = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(JSON.stringify(createArg)).not.toContain("Activity detail for this tracked DAEX CLI session");
  });

  it("persists the selected account and preset for remote CLI resume and reattach", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-sync-cli-identity-"));
    const adeHome = path.join(tempRoot, ".ade");
    const configHome = path.join(tempRoot, "provider-homes", "claude", "acct-work");
    fs.mkdirSync(adeHome, { recursive: true });
    fs.writeFileSync(path.join(adeHome, "provider-instances.json"), JSON.stringify({
      version: 1,
      instances: [{
        id: "acct-work",
        provider: "claude",
        label: "Work",
        configHome,
        createdAt: "2026-04-09T12:00:00.000Z",
      }],
      defaults: {},
      settings: {},
    }), "utf8");
    process.env.ADE_HOME = adeHome;
    resetSharedProviderInstanceStoresForTests();

    try {
      const create = vi.fn().mockResolvedValue({ sessionId: "session-sync-cli", ptyId: "pty-sync-cli", pid: 1 });
      const { service } = createService({
        laneService: {
          getLaneBaseAndBranch: vi.fn(() => ({ worktreePath: "/repo/lane-1" })),
        },
        ptyService: { create },
      });

      await service.execute(makePayload("work.startCliSession", {
        laneId: "lane-1",
        provider: "claude",
        initialInput: "Use the selected account.",
        instanceId: "acct-work",
        presetId: "preset-work",
        credentialId: "credential-work",
        model: "anthropic/claude-sonnet-4-5",
      }));

      const createArg = create.mock.calls[0]?.[0] as {
        env?: Record<string, string>;
        sessionId?: string;
        resumeMetadata?: Record<string, unknown>;
      };
      expect(createArg.env?.CLAUDE_CONFIG_DIR).toBe(configHome);
      expect(createArg.resumeMetadata).toEqual(expect.objectContaining({
        provider: "claude",
        targetId: createArg.sessionId,
        instanceId: "acct-work",
        presetId: "preset-work",
        credentialId: "credential-work",
        launch: expect.objectContaining({
          instanceId: "acct-work",
          presetId: "preset-work",
          credentialId: "credential-work",
          model: "anthropic/claude-sonnet-4-5",
        }),
      }));
    } finally {
      if (previousAdeHome === undefined) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
      resetSharedProviderInstanceStoresForTests();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("lets a remote client manage the host's provider accounts, with changes reserved for a controller", async () => {
    const previous = { ADE_HOME: process.env.ADE_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-sync-provider-accounts-"));
    process.env.ADE_HOME = path.join(tempRoot, ".ade");
    process.env.CLAUDE_CONFIG_DIR = path.join(tempRoot, ".claude");
    resetSharedProviderInstanceStoresForTests();

    try {
      const { service } = createService();
      const descriptor = (action: string) => service.getDescriptors().find((entry) => entry.action === action);
      // Reads open to any paired viewer; changes and a running sign-in's
      // status (its link and device code) only to a controller. All are
      // machine-wide, so none needs a project.
      for (const action of ["providerAccounts.list", "providerAccounts.getSettings"]) {
        expect(descriptor(action)).toMatchObject({ scope: "runtime", policy: { viewerAllowed: true } });
      }
      for (const action of [
        "providerAccounts.setDefault", "providerAccounts.loginStart", "providerAccounts.loginStatus",
        // An agent CLI's or Antigravity's sign-in from the phone: its status
        // carries the link and device code too.
        "ai.cliLoginStart", "ai.cliLoginStatus", "ai.cliLoginSubmitCode", "ai.cliLoginCancel",
        "ai.antigravitySignInStart", "ai.antigravitySignInStatus", "ai.antigravitySignInComplete", "ai.antigravitySignInCancel",
      ]) {
        expect(descriptor(action)).toMatchObject({
          scope: "runtime",
          policy: { viewerAllowed: false, controllerAllowed: true },
        });
      }
      expect(descriptor("providerAccounts.setAccent")).toBeUndefined();

      const run = (action: string, args: Record<string, unknown>) =>
        service.execute(makePayload(`providerAccounts.${action}`, args)) as Promise<any>;
      const created = await run("create", { provider: "claude", label: "Work" });
      await run("setDefault", { id: created.instance.id });
      await run("setSettings", { provider: "claude", settings: { smartBalance: true } });

      const listed = await run("list", { provider: "claude" });
      expect(listed.instances.find((instance: any) => instance.isDefault)?.id).toBe("work");
      await expect(run("getSettings", { provider: "claude" })).resolves.toMatchObject({ settings: { smartBalance: true } });

      // The default cannot be removed; the base login takes the default back first.
      await run("setDefault", { id: "claude" });
      await expect(run("remove", { id: created.instance.id })).resolves.toMatchObject({ removed: true });
      expect((await run("list", { provider: "claude" })).instances.map((instance: any) => instance.id)).toEqual(["claude"]);
      await expect(run("loginStatus", { loginId: "no-such-login" })).rejects.toThrow();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      resetSharedProviderInstanceStoresForTests();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("routes Cursor Cloud fleet reads and actions to the fleet service", async () => {
    const getFleet = vi.fn().mockResolvedValue({ items: [], relayState: "ready", lastEventAt: null, fetchedAt: "t" });
    const resolveLaneForAgent = vi.fn().mockResolvedValue({ laneId: "lane-1", laneName: "L", created: false });
    const pullIntoLane = vi.fn().mockResolvedValue({ status: "pulled", laneId: "lane-1", laneName: "L", sessionId: null, mergedBranch: "b" });
    const stopAgentRun = vi.fn().mockResolvedValue({ stopped: true });
    const { service } = createService({
      cursorCloudFleetService: { getFleet, resolveLaneForAgent, pullIntoLane, stopAgentRun },
    });

    const fleet = await service.execute(makePayload("ai.cursorCloudFleet", { includeArchived: false }));
    expect(getFleet).toHaveBeenCalledWith(expect.objectContaining({ includeArchived: false }));
    expect(fleet).toEqual(expect.objectContaining({ relayState: "ready" }));

    const runtimeActionFleet = await service.execute(makePayload("ai.getCursorCloudFleet", { includeArchived: false }));
    expect(runtimeActionFleet).toEqual(expect.objectContaining({ relayState: "ready" }));
    expect(getFleet).toHaveBeenLastCalledWith(expect.objectContaining({ includeArchived: false }));

    await expect(service.execute(makePayload("ai.cursorCloudResolveLane", { agentId: "bc-1" })))
      .resolves.toEqual({ laneId: "lane-1", laneName: "L", created: false });
    expect(resolveLaneForAgent).toHaveBeenCalledWith("bc-1");

    await service.execute(makePayload("ai.cursorCloudPullIntoLane", { agentId: "bc-2" }));
    expect(pullIntoLane).toHaveBeenCalledWith("bc-2");

    await service.execute(makePayload("ai.cursorCloudStopRun", { agentId: "bc-3" }));
    expect(stopAgentRun).toHaveBeenCalledWith("bc-3");
  });
});

describe("remote command reply bounds", () => {
  function pr(id: string, state: string, laneId: string) {
    return { id, state, laneId };
  }
  function snapshot(prId: string, filler = 0) {
    return { prId, detail: null, status: null, checks: [], reviews: [], comments: [], files: [{ patch: "x".repeat(filler) }], commits: [], updatedAt: null };
  }

  it("fails any command whose result is over the size limit with result_too_large", async () => {
    const { service, logger } = createService({
      remoteCommandResultMaxBytes: 1024,
      prService: { listAll: vi.fn().mockResolvedValue([{ id: "pr-1", title: "x".repeat(4096) }]) },
    });

    const failure = await service.execute(makePayload("prs.list")).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SyncRemoteCommandResultTooLargeError);
    const details = (failure as SyncRemoteCommandResultTooLargeError).details;
    expect(details).toMatchObject({ code: "result_too_large", limitBytes: 1024 });
    expect(details.bytes).toBeGreaterThan(4096);
    expect(details.message).toContain("prs.list");
    expect(logger.warn).toHaveBeenCalledWith("sync.remote_command.result_too_large", expect.objectContaining({ action: "prs.list" }));
  });

  it("prs.refresh without ids returns every PR but only snapshots for open PRs and live lanes", async () => {
    const listSnapshots = vi.fn((args: { prId?: string; prIds?: string[] } = {}) =>
      (args.prIds ?? ["open-1", "merged-live", "merged-archived"]).map((id) => snapshot(id)));
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { service } = createService({
      laneService: { list: vi.fn().mockResolvedValue([{ id: "lane-live" }]) },
      prService: {
        refresh,
        listAll: vi.fn().mockResolvedValue([
          pr("open-1", "open", "lane-gone"),
          pr("merged-live", "merged", "lane-live"),
          pr("merged-archived", "merged", "lane-archived"),
        ]),
        listSnapshots,
      },
    });

    const result = await service.execute(makePayload("prs.refresh")) as {
      prs: Array<{ id: string }>;
      snapshots: Array<{ prId: string }>;
      snapshotScope: string;
      omittedSnapshotPrIds: string[];
    };

    expect(refresh).toHaveBeenCalledWith({});
    expect(result.prs.map((entry) => entry.id)).toEqual(["open-1", "merged-live", "merged-archived"]);
    expect(listSnapshots).toHaveBeenCalledWith({ prIds: ["open-1", "merged-live"] });
    expect(result.snapshots.map((entry) => entry.prId).sort()).toEqual(["merged-live", "open-1"]);
    expect(result.snapshotScope).toBe("active");
    expect(result.omittedSnapshotPrIds).toEqual([]);

    const none = await service.execute(makePayload("prs.refresh", { includeSnapshots: "none" })) as { snapshots: unknown[] };
    expect(none.snapshots).toEqual([]);

    const all = await service.execute(makePayload("prs.refresh", { includeSnapshots: "all" })) as { snapshots: unknown[] };
    expect(all.snapshots).toHaveLength(3);
  });

  it("prs.refresh caps snapshot bytes and lists the PRs it left out, keeping open PRs first", async () => {
    const big = 4 * 1024 * 1024;
    const { service } = createService({
      laneService: { list: vi.fn().mockResolvedValue([{ id: "lane-a" }]) },
      prService: {
        refresh: vi.fn().mockResolvedValue(undefined),
        listAll: vi.fn().mockResolvedValue([
          pr("merged-1", "merged", "lane-a"),
          pr("merged-2", "merged", "lane-a"),
          pr("open-1", "open", "lane-a"),
        ]),
        listSnapshots: vi.fn(() => [snapshot("merged-1", big), snapshot("merged-2", big), snapshot("open-1", big)]),
      },
    });

    const result = await service.execute(makePayload("prs.refresh", { includeSnapshots: "all" })) as {
      snapshots: Array<{ prId: string }>;
      omittedSnapshotPrIds: string[];
    };

    expect(result.snapshots.map((entry) => entry.prId)).toEqual(["open-1"]);
    expect(result.omittedSnapshotPrIds).toEqual(["merged-1", "merged-2"]);
  });

  it("prs.refresh with a prId returns just that PR's snapshot", async () => {
    const listSnapshots = vi.fn(() => [snapshot("merged-1")]);
    const { service } = createService({
      laneService: { list: vi.fn().mockResolvedValue([]) },
      prService: {
        refresh: vi.fn().mockResolvedValue(undefined),
        listAll: vi.fn().mockResolvedValue([pr("merged-1", "merged", "lane-x"), pr("open-1", "open", "lane-y")]),
        listSnapshots,
      },
    });

    const result = await service.execute(makePayload("prs.refresh", { prId: "merged-1" })) as {
      refreshedCount: number;
      prs: Array<{ id: string }>;
      snapshots: Array<{ prId: string }>;
    };

    expect(listSnapshots).toHaveBeenCalledWith({ prId: "merged-1" });
    expect(result.refreshedCount).toBe(1);
    expect(result.prs.map((entry) => entry.id)).toEqual(["merged-1"]);
    expect(result.snapshots.map((entry) => entry.prId)).toEqual(["merged-1"]);
  });

  it("prs.refresh with a prId hydrates a missing or partial snapshot and prs.getCommits routes over sync", async () => {
    let hydrated = false;
    const listSnapshots = vi.fn(() => [
      hydrated
        ? {
            ...snapshot("open-1"),
            detail: { prId: "open-1", body: "Full description", author: { login: "ada", avatarUrl: null }, isDraft: false, labels: [], assignees: [], requestedReviewers: [] },
            status: { prId: "open-1", state: "open", checksStatus: "pending", reviewStatus: "none" },
          }
        : {
            ...snapshot("open-1"),
            detail: null,
            status: null,
          },
    ]);
    const refreshSnapshots = vi.fn(async () => {
      hydrated = true;
    });
    const getCommits = vi.fn().mockResolvedValue([
      { sha: "a1f2c3d9001", shortSha: "a1f2c3d", message: "feat: adapt", author: { login: "ada", name: "Ada", email: null, avatarUrl: null }, committedDate: "2026-12-04T00:00:00Z" },
    ]);
    const { service } = createService({
      laneService: { list: vi.fn().mockResolvedValue([]) },
      prService: {
        refresh: vi.fn().mockResolvedValue(undefined),
        refreshSnapshots,
        listAll: vi.fn().mockResolvedValue([pr("open-1", "open", "lane-1")]),
        listSnapshots,
        getCommits,
      },
    });

    const refreshed = await service.execute(makePayload("prs.refresh", { prId: "open-1" })) as {
      snapshots: Array<{ prId: string; detail: { body?: string } | null }>;
    };
    const commits = await service.execute(makePayload("prs.getCommits", { prId: "open-1" })) as Array<{ shortSha: string }>;

    expect(refreshSnapshots).toHaveBeenCalledWith({ prId: "open-1" });
    expect(refreshed.snapshots[0]?.detail?.body).toBe("Full description");
    expect(getCommits).toHaveBeenCalledWith("open-1");
    expect(commits.map((c) => c.shortSha)).toEqual(["a1f2c3d"]);
  });
});

describe("workTools.readBrowserTabFrame", () => {
  // Any paired peer may watch a tab, but only a controller's viewport may lay
  // the desktop's tab out at phone size: a viewer's read stays a read.
  it.each([
    { name: "a controller's viewport reaches the desktop", controller: true, forwards: true },
    { name: "a viewer's viewport is dropped", controller: undefined, forwards: false },
  ])("$name", async ({ controller, forwards }) => {
    const readBrowserTabFrame = vi.fn(async () => null);
    const { service } = createService({
      workToolsStateService: { getLaneState: vi.fn(), readObservationPreview: vi.fn(), readBrowserTabFrame },
    });
    const viewport = { width: 390, height: 700, deviceScaleFactor: 3 };
    await service.execute(
      makePayload("workTools.readBrowserTabFrame", { tabId: "tab-a", maxWidth: 800, viewport }),
      controller === undefined ? {} : { controller },
    );
    expect(readBrowserTabFrame).toHaveBeenCalledWith(
      forwards ? { tabId: "tab-a", maxWidth: 800, viewport } : { tabId: "tab-a", maxWidth: 800 },
    );
  });
});

describe("workTools.openBrowserTab", () => {
  // A phone may only point the person's desktop browser at one of the lane's
  // own dev servers on this machine's loopback; anything else is refused
  // before the browser is asked. A server the lane already shows is reused.
  it.each([
    { name: "opens a lane dev server", url: "http://localhost:5173/", opens: "http://localhost:5173/", result: { ok: true, tabId: "tab-new", reused: false } },
    { name: "opens it on the IPv6 loopback", url: "http://[::1]:5173/app", opens: "http://[::1]:5173/app", result: { ok: true, tabId: "tab-new", reused: false } },
    { name: "reuses the lane's tab on that port", url: "http://127.0.0.1:4180/", opens: null, result: { ok: true, tabId: "tab-a", reused: true } },
    { name: "refuses a public site", url: "https://example.com/", opens: null, result: /localhost/ },
    { name: "refuses a LAN address on a dev server's port", url: "http://192.168.1.20:5173/", opens: null, result: /localhost/ },
    { name: "refuses a port the lane does not serve", url: "http://localhost:6000/", opens: null, result: /port 6000/ },
    { name: "refuses a server the lane state still lists but that stopped", url: "http://localhost:7000/", opens: null, result: /port 7000/ },
    { name: "refuses a non-web scheme", url: "file:///etc/passwd", opens: null, result: /localhost/ },
    { name: "refuses an address with a sign-in", url: "http://user:pw@localhost:5173/", opens: null, result: /sign-in/ },
  ])("$name", async ({ url, opens, result }) => {
    const createTab = vi.fn().mockResolvedValue({ targetTabId: "tab-new", targetTabCreated: true });
    const listDevServers = vi.fn(async () => ({
      servers: [{ port: 5173, url: "http://localhost:5173/" }, { port: 4180, url: "http://localhost:4180/" }],
    }));
    const getLaneState = vi.fn(async ({ laneId }: { laneId: string }) => ({
      laneId,
      browser: { tabs: [{ id: "tab-a", url: "http://localhost:4180/settings" }] },
      // What the runtime knew earlier: the server on 7000 has since stopped.
      devServers: [{ port: 7000, url: "http://localhost:7000/" }],
    }));
    const { service } = createService({
      workToolsStateService: { getLaneState, listDevServers, readObservationPreview: vi.fn() },
      builtInBrowserService: { closeTab: vi.fn(), createTab },
    });
    const run = service.execute(makePayload("workTools.openBrowserTab", { laneId: "lane-1", url }));
    if (result instanceof RegExp) {
      await expect(run).rejects.toThrow(result);
    } else {
      await expect(run).resolves.toEqual(result);
    }
    if (opens) {
      expect(createTab).toHaveBeenCalledWith({
        url: opens,
        groupLaneId: "lane-1",
        activate: false,
        openPanel: false,
        revealWhenForwarded: true,
      });
    } else {
      expect(createTab).not.toHaveBeenCalled();
    }
  });
});

describe("workTools.closeBrowserTab", () => {
  // A phone closes a tab only in the lane it names, so it cannot close another
  // lane's tab by guessing its id, and a tab that is already gone is not an error.
  it.each([
    { name: "closes a tab the lane shows", tabId: "tab-a", browser: true, closed: true, result: { ok: true, alreadyClosed: false } },
    { name: "leaves another lane's tab alone", tabId: "tab-other-lane", browser: true, closed: false, result: { ok: true, alreadyClosed: true } },
    { name: "refuses when the desktop shows no browser", tabId: "tab-a", browser: false, closed: false, result: "error" as const },
  ])("$name", async ({ tabId, browser, closed, result }) => {
    const closeTab = vi.fn().mockResolvedValue(undefined);
    const getLaneState = vi.fn(async ({ laneId }: { laneId: string }) => ({
      laneId,
      browser: browser ? { tabs: [{ id: "tab-a" }, { id: "tab-b" }] } : null,
    }));
    const { service } = createService({
      workToolsStateService: { getLaneState, readObservationPreview: vi.fn() },
      builtInBrowserService: { closeTab },
    });
    const run = service.execute(makePayload("workTools.closeBrowserTab", { laneId: "lane-1", tabId }));
    if (result === "error") {
      await expect(run).rejects.toThrow(/browser/);
    } else {
      await expect(run).resolves.toEqual(result);
    }
    expect(getLaneState).toHaveBeenCalledWith({ laneId: "lane-1" });
    if (closed) {
      expect(closeTab).toHaveBeenCalledWith({ tabId });
    } else {
      expect(closeTab).not.toHaveBeenCalled();
    }
  });
});
