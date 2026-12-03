import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const requestMock = vi.fn();
const disposeMock = vi.fn();
const waitForExitMock = vi.fn(async () => {});
let updateHandler: ((notification: any) => void) | null = null;
const initializeMock = vi.fn();

vi.mock("./acpConnection", async () => {
  const actual = await vi.importActual<typeof import("./acpConnection")>("./acpConnection");
  return {
    ...actual,
    createAcpConnection: () => ({
      onRequest: vi.fn(),
      onSessionUpdate: (handler: (notification: any) => void) => {
        updateHandler = handler;
      },
      request: (...args: unknown[]) => requestMock(...args),
      dispose: (...args: unknown[]) => disposeMock(...args),
      waitForExit: () => waitForExitMock(),
    }),
    initializeAcpConnection: (...args: unknown[]) => initializeMock(...args),
  };
});

import { runAcpOneShotPrompt } from "./acpOneShotPrompt";
import { ACP_METHOD } from "./acpProtocolTypes";

// Minimal 1x1 PNG header + body so sniffImageMimeType recognizes image/png.
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

describe("runAcpOneShotPrompt", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    requestMock.mockReset();
    disposeMock.mockReset();
    initializeMock.mockReset();
    updateHandler = null;
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("switches model, picks the lowest advertised thought_level on the active model, and sends inline images", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-acp-oneshot-"));
    tempDirs.push(dir);
    const imgPath = path.join(dir, "shot.png");
    fs.writeFileSync(imgPath, TINY_PNG);

    initializeMock.mockResolvedValueOnce({
      protocolVersion: 1,
      agentCapabilities: { promptCapabilities: { image: true } },
    });

    requestMock.mockImplementation(async (method: string, params: any) => {
      if (method === ACP_METHOD.sessionNew) {
        return {
          sessionId: "sess-1",
          configOptions: [
            { id: "mode", name: "Mode", currentValue: "default", options: [{ value: "default", name: "Default" }, { value: "auto", name: "Auto" }] },
            {
              id: "model",
              name: "Model",
              currentValue: "gemini-4-neon",
              options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }, { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
            },
            {
              id: "thought_level",
              name: "Thought Level",
              currentValue: "high",
              options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }],
            },
          ],
        };
      }
      if (method === ACP_METHOD.sessionSetConfigOption && params.configId === "model") {
        // Switching to gemini-4-hydrogen advertises its own thought_level tiers.
        return {
          configOptions: [
            { id: "mode", name: "Mode", currentValue: "default", options: [{ value: "default", name: "Default" }, { value: "auto", name: "Auto" }] },
            {
              id: "model",
              name: "Model",
              currentValue: "gemini-4-hydrogen",
              options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }, { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
            },
            {
              id: "thought_level",
              name: "Thought Level",
              currentValue: "medium",
              options: [{ value: "minimal" }, { value: "low" }, { value: "medium" }],
            },
          ],
        };
      }
      if (method === ACP_METHOD.sessionSetConfigOption && params.configId === "thought_level") {
        return {};
      }
      if (method === ACP_METHOD.sessionPrompt) {
        updateHandler?.({
          sessionId: "sess-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: '{"laneTitle":"Grok Bot MCP UI","branchFragment":"grok-bot-mcp-ui"}' },
          },
        });
        return { stopReason: "end_turn" };
      }
      throw new Error(`Unexpected method ${method}`);
    });

    const result = await runAcpOneShotPrompt({
      provider: "antigravity",
      executable: { path: "/tools/antigravity/agy", source: "tools-cache" },
      cwd: dir,
      baseEnv: {},
      modelToken: "gemini-4-hydrogen",
      prompt: "Opening request:\n[Image #1] check this out",
      imagePaths: [imgPath],
      reasoningEffort: "low",
      lowestReasoningEffort: true,
      timeoutMs: 10_000,
    });

    expect(result).toEqual({
      text: '{"laneTitle":"Grok Bot MCP UI","branchFragment":"grok-bot-mcp-ui"}',
      sessionId: "sess-1",
      imagesSent: true,
    });

    // Model switched to hydrogen, then thought_level stepped down to the active model's lowest tier ("minimal").
    expect(requestMock).toHaveBeenCalledWith(ACP_METHOD.sessionSetConfigOption, {
      sessionId: "sess-1",
      configId: "model",
      value: "gemini-4-hydrogen",
    });
    expect(requestMock).toHaveBeenCalledWith(ACP_METHOD.sessionSetConfigOption, {
      sessionId: "sess-1",
      configId: "thought_level",
      value: "minimal",
    });

    // Prompt included the inline image block right after its [Image #1] label.
    const promptCall = requestMock.mock.calls.find(([method]) => method === ACP_METHOD.sessionPrompt);
    const blocks = promptCall?.[1]?.prompt as Array<Record<string, unknown>>;
    expect(blocks).toEqual([
      { type: "text", text: "Opening request:\n[Image #1] check this out" },
      { type: "text", text: "\n[Image #1]" },
      expect.objectContaining({ type: "image", mimeType: "image/png" }),
    ]);
    expect(disposeMock).toHaveBeenCalledTimes(1);
  });

  it("drops stale thought_level after a model switch without refreshed configOptions and survives a rejected effort call", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-acp-oneshot-"));
    tempDirs.push(dir);

    initializeMock.mockResolvedValueOnce({
      protocolVersion: 1,
      agentCapabilities: { promptCapabilities: { image: false } },
    });
    requestMock.mockImplementation(async (method: string, params: any) => {
      if (method === ACP_METHOD.sessionNew) {
        return {
          sessionId: "sess-2",
          configOptions: [
            { id: "model", name: "Model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }, { value: "claude-sonnet-5-5" }] },
            { id: "thought_level", name: "Thought Level", currentValue: "high", options: [{ value: "low" }, { value: "high" }] },
          ],
        };
      }
      if (method === ACP_METHOD.sessionSetConfigOption && params.configId === "model") {
        // Model switch omits configOptions; stale thought_level must not be sent.
        return {};
      }
      if (method === ACP_METHOD.sessionPrompt) {
        updateHandler?.({
          sessionId: "sess-2",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Clean Title" } },
        });
        return { stopReason: "end_turn" };
      }
      throw new Error(`Unexpected method ${method} (${JSON.stringify(params)})`);
    });

    const result = await runAcpOneShotPrompt({
      provider: "antigravity",
      executable: { path: "/tools/antigravity/agy", source: "tools-cache" },
      cwd: dir,
      baseEnv: {},
      modelToken: "claude-sonnet-5-5",
      prompt: "Name this chat",
      imagePaths: [path.join(dir, "missing.png")],
      lowestReasoningEffort: true,
      timeoutMs: 10_000,
    });

    expect(result).toEqual({ text: "Clean Title", sessionId: "sess-2", imagesSent: false });
    const promptCall = requestMock.mock.calls.find(([method]) => method === ACP_METHOD.sessionPrompt);
    expect(promptCall?.[1]?.prompt).toEqual([{ type: "text", text: "Name this chat" }]);
  });

  it("rejects before opening a session when requireImages is set and the peer does not advertise image support", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-acp-oneshot-"));
    tempDirs.push(dir);

    initializeMock.mockResolvedValueOnce({
      protocolVersion: 1,
      agentCapabilities: { promptCapabilities: { image: false } },
    });

    await expect(runAcpOneShotPrompt({
      provider: "antigravity",
      executable: { path: "/tools/antigravity/agy", source: "tools-cache" },
      cwd: dir,
      baseEnv: {},
      modelToken: "gemini-4-hydrogen",
      prompt: "Inspect screenshot",
      imagePaths: [path.join(dir, "screen.png")],
      requireImages: true,
      timeoutMs: 10_000,
    })).rejects.toThrow(/Image input is not supported/i);
    expect(requestMock).not.toHaveBeenCalled();
  });
});
