/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentChatFileRef } from "../../../shared/types";

type HeldModule = typeof import("./heldChatAttachments");

/** A fresh copy of the module: what a window reload leaves (memory gone; no stored copy here). */
async function freshHeldModule(): Promise<HeldModule> {
  vi.resetModules();
  return import("./heldChatAttachments");
}

/**
 * A minimal IndexedDB that outlives a module reload (the stored copy). A
 * `get` reads its value when asked, as IndexedDB does, and answers only when
 * the test lets it, so a release can land while the read is out.
 */
function fakeIndexedDb() {
  const stores: Record<string, Map<string, { path: string }>> = { bytes: new Map(), meta: new Map() };
  const heldGets: Array<() => void> = [];
  let holdGets = false;
  const answer = <T>(value: T, hold = false) => {
    const request: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
    const fire = () => {
      request.result = value;
      request.onsuccess?.();
    };
    if (hold) heldGets.push(fire);
    else setTimeout(fire, 0);
    return request;
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    close: () => undefined,
    onversionchange: null as null | (() => void),
    transaction: () => {
      const transaction: { oncomplete?: () => void; objectStore: (name: string) => unknown } = {
        objectStore: (name: string) => ({
          get: (key: string) => answer(stores[name]!.get(key), holdGets && name === "bytes"),
          getAll: () => answer([...stores[name]!.values()]),
          put: (value: { path: string }) => void stores[name]!.set(value.path, value),
          delete: (key: string) => void stores[name]!.delete(key),
          clear: () => stores[name]!.clear(),
        }),
      };
      setTimeout(() => transaction.oncomplete?.(), 0);
      return transaction;
    },
  };
  const indexedDB = {
    open: () => {
      const request: { result: typeof db; onsuccess?: () => void; onupgradeneeded?: () => void } = { result: db };
      setTimeout(() => request.onsuccess?.(), 0);
      return request;
    },
  };
  return {
    indexedDB,
    stores,
    heldGets,
    holdGets: (hold: boolean) => {
      holdGets = hold;
    },
  };
}

describe("files held on this device for a resting DAEX Cloud chat", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("a held file released while its stored copy is read back after a reload never comes back into memory", async () => {
    const fake = fakeIndexedDb();
    vi.stubGlobal("indexedDB", fake.indexedDB);
    const before = await freshHeldModule();
    const path = before.holdAttachmentBytes({ data: "UElDVFVSRQ==", filename: "screen.png", mimeType: "image/png" })!;
    await vi.waitFor(() => expect(fake.stores.bytes.has(path)).toBe(true));

    const afterReload = await freshHeldModule();
    fake.holdGets(true);
    const preview = afterReload.heldAttachmentImageDataUrl(path);
    await vi.waitFor(() => expect(fake.heldGets).toHaveLength(1));
    // Removed from the box while the read was out; then the read answers with the old bytes.
    afterReload.releaseHeldAttachments([path]);
    fake.holdGets(false);
    fake.heldGets.splice(0).forEach((fire) => fire());

    const gone = /"screen\.png" was kept on this device until you sent/;
    await expect(preview).rejects.toThrow(gone);
    await vi.waitFor(() => expect(fake.stores.bytes.has(path)).toBe(false));
    await expect(afterReload.heldAttachmentImageDataUrl(path)).rejects.toThrow(gone);
  });

  it("previews the held bytes, copies each to the chat's machine once per machine, and sends the machine path in its place", async () => {
    const held = await freshHeldModule();
    const path = held.holdAttachmentBytes({ data: "UElDVFVSRQ==", filename: "C:\\shots\\screen.png", mimeType: "image/png" });
    expect(path).not.toBeNull();
    expect(held.isHeldAttachmentPath(path!)).toBe(true);
    // The stand-in ends in the file's own name, so its chip reads as the file.
    expect(path!.endsWith("/screen.png")).toBe(true);

    await expect(held.heldAttachmentImageDataUrl(path!)).resolves.toEqual({ dataUrl: "data:image/png;base64,UElDVFVSRQ==" });

    const attachments: AgentChatFileRef[] = [
      { path: "/repo/notes.md", type: "file" },
      { path: path!, type: "image" },
    ];
    const save = vi.fn(async (file: { data: string; filename: string }) => ({ path: `/cloud/.ade/attachments/${file.filename}` }));

    const first = await held.stageHeldAttachments(attachments, { machineKey: "cloud-a", save });
    expect(first.attachments).toEqual([
      { path: "/repo/notes.md", type: "file" },
      { path: "/cloud/.ade/attachments/screen.png", type: "image" },
    ]);
    expect(first.stagedHeldPaths).toEqual([path]);
    expect(save).toHaveBeenCalledWith({ data: "UElDVFVSRQ==", filename: "screen.png" });
    // The box still holds the stand-in until the bubble stops showing it.
    expect(attachments[1]!.path).toBe(path);

    // A retry of the same send reuses the copy; another machine gets its own.
    await held.stageHeldAttachments(attachments, { machineKey: "cloud-a", save });
    expect(save).toHaveBeenCalledTimes(1);
    await held.stageHeldAttachments(attachments, { machineKey: "cloud-b", save });
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("a held file whose bytes are gone after a reload stops the send with a plain fix and is never dropped or replaced", async () => {
    const before = await freshHeldModule();
    const path = before.holdAttachmentBytes({ data: "UElDVFVSRQ==", filename: "screen.png", mimeType: "image/png" })!;
    const attachments: AgentChatFileRef[] = [
      { path: "/repo/notes.md", type: "file" },
      { path, type: "image" },
    ];
    const snapshot = structuredClone(attachments);

    const afterReload = await freshHeldModule();
    const gone = /"screen\.png" was kept on this device until you sent, and its file isn't here anymore\. Remove it and attach it again\./;
    await expect(afterReload.heldAttachmentImageDataUrl(path)).rejects.toThrow(gone);

    const save = vi.fn(async () => ({ path: "/cloud/.ade/attachments/screen.png" }));
    await expect(afterReload.stageHeldAttachments(attachments, { machineKey: "cloud-a", save })).rejects.toThrow(gone);
    // Nothing was copied, and the draft's list is exactly what it was.
    expect(save).not.toHaveBeenCalled();
    expect(attachments).toEqual(snapshot);
  });

  it("a copy that comes back without a path is not sent or kept: the next try copies again and the bytes stay held", async () => {
    const held = await freshHeldModule();
    const path = held.holdAttachmentBytes({ data: "UElDVFVSRQ==", filename: "screen.png", mimeType: "image/png" })!;
    const attachments: AgentChatFileRef[] = [{ path, type: "image" }];
    const save = vi.fn()
      .mockResolvedValueOnce({ path: "  " })
      .mockResolvedValueOnce({ path: "/cloud/.ade/attachments/screen.png" });

    await expect(held.stageHeldAttachments(attachments, { machineKey: "cloud-a", save })).rejects.toThrow("did not return a path");
    const staged = await held.stageHeldAttachments(attachments, { machineKey: "cloud-a", save });

    expect(staged.attachments).toEqual([{ path: "/cloud/.ade/attachments/screen.png", type: "image" }]);
    expect(save).toHaveBeenCalledTimes(2);
    await expect(held.heldAttachmentImageDataUrl(path)).resolves.toEqual({ dataUrl: "data:image/png;base64,UElDVFVSRQ==" });
  });
});
