/* @vitest-environment jsdom */

import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalAde = globalThis.window.ade;
const chatMessages = vi.fn();
const listMachines = vi.fn();
const MACHINE = "mk-mac";
const CHAT = "chat-1";

function message(state: string) {
  return {
    messageId: "m-1", machineKey: MACHINE, chatId: CHAT, seq: 1, state, text: "hi", attachments: [],
    provider: null, modelId: null, signIn: null, error: null, launchId: null, createdAt: 0, updatedAt: 0,
  };
}

/** A chat pane open on a chat whose message the queue took for its sleeping computer. */
async function openChatWithQueuedSend() {
  vi.resetModules();
  const queue = await import("./adeCloudChatQueue");
  queue.noteAdeCloudQueuedSend(
    { machineKey: MACHINE, chatId: CHAT },
    { state: "sent", messageId: "m-1", wake: { state: "waking", launchId: null } } as never,
    { text: "hi" },
  );
  const view = renderHook(() => queue.useAdeCloudChatQueue({ pin: null, sessionId: CHAT }));
  await vi.advanceTimersByTimeAsync(0);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  chatMessages.mockReset();
  listMachines.mockReset();
  listMachines.mockResolvedValue({ state: "ok", machines: [] });
  globalThis.window.ade = {
    adeCloud: { chatMessages },
    cloud: { listMachines, onStatusChanged: () => () => undefined },
  } as unknown as typeof window.ade;
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.window.ade = originalAde;
});

describe("useAdeCloudChatQueue re-reads while a message waits for its computer", () => {
  it("reads again after 5, 10 and 20 s, then every 30 s, and stops at 5 minutes", async () => {
    chatMessages.mockResolvedValue([message("queued")]);
    const view = await openChatWithQueuedSend();
    // The send's own read and the pane's open read.
    const base = chatMessages.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(chatMessages.mock.calls.length).toBe(base);
    await vi.advanceTimersByTimeAsync(1);
    expect(chatMessages.mock.calls.length).toBe(base + 1);
    // The gap grows: none 9 s later, one at 10 s.
    await vi.advanceTimersByTimeAsync(9_000);
    expect(chatMessages.mock.calls.length).toBe(base + 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(chatMessages.mock.calls.length).toBe(base + 2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(chatMessages.mock.calls.length).toBe(base + 3);
    // Reads at 5, 15, 35, 65, 95 … 275 s: eleven in the 5 minutes, then none.
    await vi.advanceTimersByTimeAsync(300_000 - 35_000);
    expect(chatMessages.mock.calls.length).toBe(base + 11);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(chatMessages.mock.calls.length).toBe(base + 11);
    view.unmount();
  });

  it("reads the account's computer list with them until it shows the computer on", async () => {
    chatMessages.mockResolvedValue([message("queued")]);
    const list = (mac: string, status: string) => ({
      state: "ok",
      account: { plan: "pro" },
      machines: [{ instanceId: "i-1", machineKey: MACHINE, status, state: status === "running" ? "running" : "stopped", mac: { state: mac } }],
    });
    // The send's own read saw the Mac before the wake moved it.
    listMachines.mockResolvedValue(list("queued", "stopped"));
    const view = await openChatWithQueuedSend();
    const base = listMachines.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(listMachines.mock.calls.length).toBe(base + 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listMachines.mock.calls.length).toBe(base + 2);
    listMachines.mockResolvedValue(list("running", "running"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(listMachines.mock.calls.length).toBe(base + 3);
    // On now: the queue still reads while its message waits, the list no more.
    const queueReads = chatMessages.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(chatMessages.mock.calls.length).toBeGreaterThan(queueReads);
    expect(listMachines.mock.calls.length).toBe(base + 3);
    view.unmount();
  });

  it("reads nothing more once the message left the queue", async () => {
    chatMessages.mockResolvedValue([message("sent")]);
    const view = await openChatWithQueuedSend();
    const base = chatMessages.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(chatMessages.mock.calls.length).toBe(base);
    view.unmount();
  });
});
