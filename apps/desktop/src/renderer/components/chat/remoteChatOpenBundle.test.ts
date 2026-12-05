import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentChatEventHistorySnapshot,
  AgentChatOpenBundleResult,
  AiSettingsStatus,
  OpenProjectBinding,
} from "../../../shared/types";
import { adeCloudBinding } from "../../../shared/adeCloud/binding";
import {
  readChatHistoryWithRemoteOpenBundle,
  resetOpenBundleUnsupportedPinsForTests,
} from "./remoteChatOpenBundle";
import { getAiStatusCached, invalidateAiDiscoveryCache } from "../../lib/aiDiscoveryCache";
import { getProjectConfigCached, invalidateProjectConfigCache } from "../../lib/projectConfigCache";
import {
  getAgentChatSlashCommandsCached,
  invalidateAgentChatSlashCommandsCache,
} from "../../lib/agentChatSlashCommandsCache";

const REMOTE_PIN: OpenProjectBinding = {
  kind: "remote",
  key: "remote:target-1:project-1",
  targetId: "target-1",
  projectId: "project-1",
  runtimeName: "Mac Studio",
  rootPath: "/repo",
  displayName: "Repo",
};

const RESTING_CLOUD_PIN: OpenProjectBinding = adeCloudBinding({
  accountProjectId: "ap_1",
  displayName: "Repo",
});

const HISTORY: AgentChatEventHistorySnapshot = {
  sessionId: "sess-1",
  events: [],
  truncated: false,
  sessionFound: true,
};

describe("readChatHistoryWithRemoteOpenBundle", () => {
  beforeEach(() => {
    resetOpenBundleUnsupportedPinsForTests();
    invalidateAiDiscoveryCache();
    invalidateProjectConfigCache();
    invalidateAgentChatSlashCommandsCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetOpenBundleUnsupportedPinsForTests();
    invalidateAiDiscoveryCache();
    invalidateProjectConfigCache();
    invalidateAgentChatSlashCommandsCache();
  });

  it("coordinates in-flight openBundle so racing cache reads issue zero duplicate RPCs", async () => {
    const aiGetStatus = vi.fn();
    const projectConfigGet = vi.fn();
    const slashCommands = vi.fn();
    (globalThis as unknown as { window?: unknown }).window = {
      ade: {
        ai: { getStatus: aiGetStatus },
        projectConfig: { get: projectConfigGet },
        agentChat: { slashCommands },
      },
    };

    let releaseBundle!: (result: AgentChatOpenBundleResult) => void;
    const openBundle = vi.fn(() => new Promise<AgentChatOpenBundleResult>((resolve) => {
      releaseBundle = resolve;
    }));
    const getEventHistory = vi.fn(async () => HISTORY);

    const bundleCall = readChatHistoryWithRemoteOpenBundle({
      api: { openBundle, getEventHistory },
      chatPin: REMOTE_PIN,
      sessionId: "sess-1",
      projectRoot: "/repo",
      maxEvents: 200,
      maxBytes: 128_000,
      resumeFrom: null,
    });

    // Sibling hooks race while openBundle is still in flight.
    const racingAi = getAiStatusCached({ projectRoot: "/repo", pin: REMOTE_PIN });
    const racingConfig = getProjectConfigCached({ projectRoot: "/repo", pin: REMOTE_PIN });
    const racingSlash = getAgentChatSlashCommandsCached(
      { projectRoot: "/repo", sessionId: "sess-1" },
      { pin: REMOTE_PIN },
    );

    const seededStatus = { providers: {} } as unknown as AiSettingsStatus;
    const seededConfig = { baseRef: "main" } as unknown as Awaited<ReturnType<typeof window.ade.projectConfig.get>>;
    const seededSlash = [{ name: "plan", description: "Plan", source: "sdk" as const }];

    releaseBundle({
      history: HISTORY,
      aiStatus: seededStatus,
      projectConfig: seededConfig,
      slashCommands: seededSlash,
    });

    const [history, ai, cfg, slash] = await Promise.all([
      bundleCall,
      racingAi,
      racingConfig,
      racingSlash,
    ]);

    expect(history).toEqual(HISTORY);
    expect(ai).toBe(seededStatus);
    expect(cfg).toBe(seededConfig);
    expect(slash).toEqual(seededSlash);
    expect(openBundle).toHaveBeenCalledTimes(1);
    expect(getEventHistory).not.toHaveBeenCalled();
    expect(aiGetStatus).not.toHaveBeenCalled();
    expect(projectConfigGet).not.toHaveBeenCalled();
    expect(slashCommands).not.toHaveBeenCalled();
  });

  it("falls through to standalone RPCs when openBundle fails or omits a field", async () => {
    const fallbackStatus = { providers: { codex: { installed: true } } } as unknown as AiSettingsStatus;
    const aiGetStatus = vi.fn(async () => fallbackStatus);
    (globalThis as unknown as { window?: unknown }).window = {
      ade: {
        ai: { getStatus: aiGetStatus },
      },
    };

    const unsupportedError = Object.assign(
      new Error("Action 'chat.openBundle' is unavailable on the connected DAEX host."),
      { code: "unsupported_action" },
    );
    const openBundle = vi.fn(async () => {
      throw unsupportedError;
    });
    const getEventHistory = vi.fn(async () => HISTORY);

    const historyPromise = readChatHistoryWithRemoteOpenBundle({
      api: { openBundle, getEventHistory },
      chatPin: REMOTE_PIN,
      sessionId: "sess-1",
      projectRoot: "/repo",
      maxEvents: 200,
      maxBytes: 128_000,
      resumeFrom: null,
    });
    const aiPromise = getAiStatusCached({ projectRoot: "/repo", pin: REMOTE_PIN });

    const [history, status] = await Promise.all([historyPromise, aiPromise]);
    expect(history).toEqual(HISTORY);
    expect(status).toBe(fallbackStatus);
    expect(aiGetStatus).toHaveBeenCalledTimes(1);
    expect(getEventHistory).toHaveBeenCalledTimes(1);

    // Unsupported pin is now cached: second open goes straight to getEventHistory.
    await readChatHistoryWithRemoteOpenBundle({
      api: { openBundle, getEventHistory },
      chatPin: REMOTE_PIN,
      sessionId: "sess-1",
      projectRoot: "/repo",
      maxEvents: 200,
      maxBytes: 128_000,
      resumeFrom: null,
    });
    expect(openBundle).toHaveBeenCalledTimes(1);
    expect(getEventHistory).toHaveBeenCalledTimes(2);
  });

  it("never calls openBundle on a resting DAEX Cloud pin", async () => {
    const openBundle = vi.fn();
    const getEventHistory = vi.fn(async () => HISTORY);

    const history = await readChatHistoryWithRemoteOpenBundle({
      api: { openBundle, getEventHistory },
      chatPin: RESTING_CLOUD_PIN,
      sessionId: "sess-1",
      projectRoot: "/repo",
      maxEvents: 200,
      maxBytes: 128_000,
      resumeFrom: null,
    });

    expect(history).toEqual(HISTORY);
    expect(openBundle).not.toHaveBeenCalled();
    expect(getEventHistory).toHaveBeenCalledTimes(1);
  });
});
