/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenProjectBinding } from "../../../shared/types";
import type { AgentChatApi } from "./agentChatApi";
import { prepareDeviceHeldForSend } from "./deviceHeldSend";
import { rememberAttachmentMachine, rememberDraftAttachmentSource } from "./draftAttachmentSources";
import { holdAttachmentBytes, releaseHeldAttachments } from "./heldChatAttachments";
import { SAVED_CHATS_MACHINE_PREFIX, type CloudSavedChatRow } from "../../../shared/cloudSavedChats";
import { replaceCloudConnectionTargets, replaceSavedChatLocations, withSavedChatReads } from "../../state/cloudSavedChats";
import { deleteHeldThreadComment } from "./threadCommentsHeldOnDevice";
import { holdThreadCommentOnDevice } from "./threadCommentsStore";

const PIN: OpenProjectBinding = { kind: "local", key: "machine-a", rootPath: "/work/widgets", displayName: "Studio" };

describe("prepareDeviceHeldForSend", () => {
  const heldPaths: string[] = [];
  afterEach(() => releaseHeldAttachments(heldPaths.splice(0)));

  const hold = (data: string, filename: string): string => {
    const path = holdAttachmentBytes({ data, filename, mimeType: "text/plain" });
    if (!path) throw new Error("no room to hold the file");
    heldPaths.push(path);
    return path;
  };

  it("a send whose second file fails sends nothing; its retry copies only that file and sends both machine paths in order", async () => {
    const first = hold("Zmlyc3Q=", "notes.txt");
    const second = hold("c2Vjb25k", "log.txt");
    let secondTries = 0;
    // The IPC boundary: the copy to the chat's machine. The second file fails the first time.
    const saveTempAttachment = vi.fn(async (file: { data: string; filename: string }, _pin: OpenProjectBinding) => {
      if (file.filename === "log.txt" && secondTries++ === 0) throw new Error("Error invoking remote method 'ade.agentChat.saveTempAttachment': Error: disk full");
      return { path: `/home/node/.ade/attachments/${file.filename}` };
    });
    const send = () => prepareDeviceHeldForSend({
      api: { saveTempAttachment } as unknown as AgentChatApi,
      sessionId: "chat-1",
      pin: PIN,
      attachments: [
        { path: first, type: "file" },
        { path: second, type: "file" },
      ],
      carriesComments: false,
      machineRests: true,
    });

    // Nothing went: the send refuses, and the sentence names no transport detail.
    const refused = await send().then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).not.toContain("disk full");

    await expect(send()).resolves.toEqual({
      attachments: [
        { path: "/home/node/.ade/attachments/notes.txt", type: "file" },
        { path: "/home/node/.ade/attachments/log.txt", type: "file" },
      ],
      stagedHeldPaths: [first, second],
      pin: PIN,
    });
    // Each file went to the chat's machine once, by its pin; the retry copied only the one that failed.
    expect(saveTempAttachment.mock.calls).toEqual([
      [{ data: "Zmlyc3Q=", filename: "notes.txt" }, PIN],
      [{ data: "c2Vjb25k", filename: "log.txt" }, PIN],
      [{ data: "c2Vjb25k", filename: "log.txt" }, PIN],
    ]);
  });

  it("a chat's files saved on the tab's machine go to the chat's machine before the send; a copy that fails sends nothing, and its retry copies only that file", async () => {
    // The chat runs on another computer. The composer saved the paste and the
    // long text on the tab's machine while the chat's machine was not known
    // yet (a new DAEX Cloud lane still being set up).
    const TAB: OpenProjectBinding = { kind: "local", key: "local:/work/widgets", rootPath: "/work/widgets", displayName: "This Mac" };
    const CHAT: OpenProjectBinding = {
      kind: "remote",
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Studio",
      projectId: "project-a",
      rootPath: "/home/node/widgets",
      displayName: "widgets",
    };
    const pasted = "/work/widgets/.ade/attachments/shot.png";
    const longText = "/work/widgets/.ade/attachments/pasted-1.txt";
    const there = "/home/node/widgets/.ade/attachments/notes.txt";
    rememberAttachmentMachine(pasted, TAB);
    rememberAttachmentMachine(longText, TAB);
    rememberDraftAttachmentSource(longText, { kind: "bytes", data: "bG9uZw==", filename: "pasted-1.txt" });
    rememberAttachmentMachine(there, CHAT);
    const url = { path: "https://example.com/a.png", type: "image-url" as const, url: "https://example.com/a.png" };
    // The IPC boundary: reading the image where it was saved, and saving each file on the chat's machine.
    const getImageDataUrl = vi.fn(async (_path: string, _pin: OpenProjectBinding) => ({ dataUrl: "data:image/png;base64,aW1n" }));
    window.ade = { agentChat: { getImageDataUrl } } as unknown as typeof window.ade;
    let textTries = 0;
    const saveTempAttachment = vi.fn(async (file: { data: string; filename: string }, _pin: OpenProjectBinding) => {
      if (file.filename === "pasted-1.txt" && textTries++ === 0) {
        throw new Error("Error invoking remote method 'ade.agentChat.saveTempAttachment': Error: relay closed");
      }
      return { path: `/home/node/widgets/.ade/attachments/copy-${file.filename}` };
    });
    const send = (attachments: Parameters<typeof prepareDeviceHeldForSend>[0]["attachments"]) => prepareDeviceHeldForSend({
      api: { saveTempAttachment } as unknown as AgentChatApi,
      sessionId: "chat-1",
      pin: CHAT,
      attachments,
      carriesComments: false,
      machineRests: false,
      machineName: "Studio",
    });
    const box = [{ path: pasted, type: "image" as const }, { path: longText, type: "file" as const }, { path: there, type: "file" as const }, url];

    // One copy fails: the send refuses in plain words, naming the machine, before any message goes.
    const refused = await send(box).then(() => null, (error: unknown) => error);
    expect((refused as Error).message).toMatch(/^Not sent\..*Studio/);
    expect((refused as Error).message).not.toContain("relay closed");

    // Send again: both files go by their paths on the chat's machine; the rest pass as they are.
    const ready = await send(box);
    expect(ready.attachments).toEqual([
      { path: "/home/node/widgets/.ade/attachments/copy-shot.png", type: "image" },
      { path: "/home/node/widgets/.ade/attachments/copy-pasted-1.txt", type: "file" },
      { path: there, type: "file" },
      url,
    ]);
    expect(getImageDataUrl).toHaveBeenCalledWith(pasted, TAB);
    // Each file reached the chat's machine once: the image that went on the first try was not copied again.
    const savesOf = (filename: string) => saveTempAttachment.mock.calls.filter(([file]) => file.filename === filename);
    expect(savesOf("shot.png")).toEqual([[{ data: "aW1n", filename: "shot.png" }, CHAT]]);
    expect(savesOf("pasted-1.txt")).toHaveLength(2);

    // A send of the copies (the put-back after a later failure) copies nothing again.
    saveTempAttachment.mockClear();
    await expect(send(ready.attachments)).resolves.toMatchObject({ attachments: ready.attachments });
    expect(saveTempAttachment).not.toHaveBeenCalled();
  });

  it("routes held thread comments on a synthetic cloud-saved pin through chatSendReach and reuses the woken pin across comments", async () => {
    const sessionId = "chat-sleep-comments";
    const syntheticId = `${SAVED_CHATS_MACHINE_PREFIX}mk-synth-1`;
    const syntheticPin: OpenProjectBinding = {
      kind: "remote",
      key: `${syntheticId}:proj-1`,
      targetId: syntheticId,
      runtimeName: "DAEX Cloud",
      transport: "paired",
      projectId: "proj-1",
      rootPath: "/repo",
      displayName: "DAEX",
    };
    const wokePin: OpenProjectBinding = {
      kind: "remote",
      key: "remote-woke-1:proj-1",
      targetId: "remote-woke-1",
      runtimeName: "DAEX Cloud",
      transport: "paired",
      projectId: "proj-1",
      rootPath: "/repo",
      displayName: "DAEX",
    };
    replaceCloudConnectionTargets([]);
    replaceSavedChatLocations([{
      pinKey: syntheticPin.key,
      location: {
        machineKey: "mk-synth-1",
        readMachineKey: "mk-synth-1",
        chatId: sessionId,
        machineId: syntheticId,
        computerGone: false,
        row: { provider: "claude", model: null, title: "Chat", updatedAt: 1, lastActivityAt: null, laneId: "lane-1" } as unknown as CloudSavedChatRow,
      },
    }]);
    const anchor = { kind: "text" as const, quote: "line", prefix: "", suffix: "" };
    const held1 = holdThreadCommentOnDevice(sessionId, { messageKey: "m1", messageExcerpt: "line", anchor, body: "First comment" });
    const held2 = holdThreadCommentOnDevice(sessionId, { messageKey: "m1", messageExcerpt: "line", anchor, body: "Second comment" });

    const pinFor = vi.fn(async () => wokePin);
    let seq = 0;
    const create = vi.fn(async (args: { body: string; clientId?: string }, _pin?: OpenProjectBinding | null) => ({
      id: `host-${++seq}`,
      sessionId,
      messageKey: "m1",
      messageExcerpt: "line",
      anchor,
      body: args.body,
      includeInNextSend: true,
      clientId: args.clientId,
      createdAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
    }));
    const api = withSavedChatReads(
      { threadComments: { create, update: vi.fn(), delete: vi.fn(), list: vi.fn() } } as unknown as AgentChatApi,
      {} as never,
      (id) => id === wokePin.targetId,
      { pinFor, reached: vi.fn() },
    );

    try {
      // Even when machineRests is briefly false, the synthetic cloud-saved pin must still route via chatSendReach.
      const prepared = await prepareDeviceHeldForSend({
        api,
        sessionId,
        pin: syntheticPin,
        attachments: [],
        carriesComments: true,
        machineRests: false,
        machineName: "DAEX Cloud",
      });
      expect(prepared.pin).toBe(wokePin);
      expect(pinFor).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(2);
      expect(create.mock.calls.every(([, callPin]) => callPin === wokePin)).toBe(true);
    } finally {
      deleteHeldThreadComment(sessionId, held1.id);
      deleteHeldThreadComment(sessionId, held2.id);
      replaceCloudConnectionTargets([]);
      replaceSavedChatLocations([]);
    }
  });
});
