/* @vitest-environment jsdom */

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentChatFileRef,
  AppControlContextItem,
  BuiltInBrowserContextItem,
  IosElementContextItem,
  OpenProjectBinding,
} from "../../../shared/types";
import {
  collectDraftVisualAttachmentPaths,
  copyDraftAttachmentsToMachine,
  partitionDraftMachineAttachments,
  shouldTransferDraftAttachments,
  useDraftAttachmentTransfer,
} from "./draftAttachmentTransfer";
import { rememberAttachmentMachine, rememberDraftAttachmentSource } from "./draftAttachmentSources";

describe("draft attachment transfer", () => {
  const localBinding: OpenProjectBinding = {
    kind: "local",
    key: "local:/tmp/project-under-test",
    rootPath: "/tmp/project-under-test",
    displayName: "project-under-test",
  };
  const remoteBinding: OpenProjectBinding = {
    kind: "remote",
    key: "remote:target-studio:project-a",
    targetId: "target-studio",
    runtimeName: "Arul's Mac Studio",
    projectId: "project-a",
    rootPath: "/Volumes/work/project-under-test",
    displayName: "project-under-test",
  };

  beforeEach(() => {
    window.ade = {
      agentChat: {
        getImageDataUrl: vi.fn().mockResolvedValue({
          dataUrl: "data:image/png;base64,aW1hZ2U=",
        }),
        saveTempAttachment: vi.fn().mockResolvedValue({
          path: `${remoteBinding.rootPath}/.ade/attachments/clipboard.png`,
        }),
      },
    } as unknown as typeof window.ade;
  });

  it("copies pasted image bytes from the source machine into the target machine", async () => {
    const copied = await copyDraftAttachmentsToMachine({
      attachments: [{
        path: `${localBinding.rootPath}/.ade/attachments/clipboard.png`,
        type: "image",
      }],
      sourceBinding: localBinding,
      targetBinding: remoteBinding,
    });

    expect(window.ade.agentChat.getImageDataUrl).toHaveBeenCalledWith(
      `${localBinding.rootPath}/.ade/attachments/clipboard.png`,
      localBinding,
    );
    expect(window.ade.agentChat.saveTempAttachment).toHaveBeenCalledWith({
      data: "aW1hZ2U=",
      filename: "clipboard.png",
    }, remoteBinding);
    expect(copied).toEqual([{
      path: `${remoteBinding.rootPath}/.ade/attachments/clipboard.png`,
      type: "image",
    }]);
  });

  it("copies a restored image from the machine that owns its path after a scout handoff", async () => {
    const attachment = { path: "/Volumes/original/.ade/attachments/restored.png", type: "image" as const };
    const originalBinding = {
      ...remoteBinding,
      key: "remote:original:project-a",
      targetId: "original",
      rootPath: "/Volumes/original",
    };
    rememberAttachmentMachine(attachment.path, originalBinding);

    await copyDraftAttachmentsToMachine({
      attachments: [attachment],
      sourceBinding: remoteBinding,
      targetBinding: localBinding,
    });

    expect(window.ade.agentChat.getImageDataUrl).toHaveBeenCalledTimes(1);
    expect(window.ade.agentChat.getImageDataUrl).toHaveBeenCalledWith(attachment.path, originalBinding);
    expect(window.ade.agentChat.saveTempAttachment).toHaveBeenCalledWith({
      data: "aW1hZ2U=",
      filename: "restored.png",
    }, localBinding);
  });

  it("keeps portable URLs, pasted images and pasted text while excluding linked visual context", () => {
    rememberDraftAttachmentSource("/tmp/pasted.txt", { kind: "bytes", data: "aGk=", filename: "pasted.txt" });
    expect(partitionDraftMachineAttachments([
      { path: "https://example.com/image.png", type: "image-url", url: "https://example.com/image.png" },
      { path: "/tmp/clipboard.png", type: "image" },
      { path: "/tmp/ios.png", type: "image" },
      { path: "/tmp/pasted.txt", type: "file", intent: "user_prompt" },
      { path: "/tmp/spec.md", type: "file" },
      { path: "ade-held:upload/screenshot.png", type: "image" },
      { path: "src/checkout.ts", type: "file" },
      { path: "C:\\work\\release.md", type: "file" },
      { path: "\\\\host\\share\\release.md", type: "file" },
    ], new Set(["/tmp/ios.png"]))).toEqual({
      portableAttachments: [
        { path: "https://example.com/image.png", type: "image-url", url: "https://example.com/image.png" },
        { path: "ade-held:upload/screenshot.png", type: "image" },
        { path: "src/checkout.ts", type: "file" },
      ],
      movableAttachments: [
        { path: "/tmp/clipboard.png", type: "image" },
        { path: "/tmp/pasted.txt", type: "file", intent: "user_prompt" },
      ],
      removedAttachments: [
        { path: "/tmp/spec.md", type: "file" },
        { path: "C:\\work\\release.md", type: "file" },
        { path: "\\\\host\\share\\release.md", type: "file" },
      ],
      linkedAttachments: [{ path: "/tmp/ios.png", type: "image" }],
    });
  });

  it("classifies hydrated visual-context images from persisted attachment metadata", () => {
    const paths = collectDraftVisualAttachmentPaths({
      linkedAttachmentPaths: new Set(["/tmp/live-context.png"]),
      iosContextItems: [{
        metadata: { attachmentPath: "/tmp/ios-restored.png" },
      } as unknown as IosElementContextItem],
      appControlContextItems: [{
        metadata: { attachmentPath: "/tmp/app-control-restored.png" },
      } as unknown as AppControlContextItem],
      builtInBrowserContextItems: [{
        metadata: { attachmentPath: "/tmp/browser-restored.png" },
      } as unknown as BuiltInBrowserContextItem],
    });

    expect([...paths]).toEqual([
      "/tmp/live-context.png",
      "/tmp/ios-restored.png",
      "/tmp/app-control-restored.png",
      "/tmp/browser-restored.png",
    ]);
  });

  it("transfers only for machine changes inside the same composer scope", () => {
    const previous = {
      machineId: "this-mac",
      bindingKey: localBinding.key,
      scopeKey: "project-a:draft",
    };
    expect(shouldTransferDraftAttachments(previous, {
      machineId: remoteBinding.targetId,
      bindingKey: remoteBinding.key,
      scopeKey: "project-a:draft",
    })).toBe(true);
    expect(shouldTransferDraftAttachments(previous, {
      machineId: remoteBinding.targetId,
      bindingKey: remoteBinding.key,
      scopeKey: "project-b:draft",
    })).toBe(false);
  });

  it("keeps source images after a failed transfer and recovers when switching back", async () => {
    // Its own path: a successful image read is cached per owner and path.
    const imageAttachment: AgentChatFileRef = {
      path: `${localBinding.rootPath}/.ade/attachments/clipboard-failed-transfer.png`,
      type: "image",
    };
    vi.mocked(window.ade.agentChat.getImageDataUrl).mockRejectedValueOnce(
      new Error("remote unavailable"),
    );
    const setAttachments = vi.fn();
    const setError = vi.fn();
    const attachmentOwnerBindingRef = { current: localBinding };
    const clearVisualContext = vi.fn();

    const { result, rerender } = renderHook(
      ({ machine }) => useDraftAttachmentTransfer({
        enabled: true,
        machine,
        scopeKey: "project-a:draft",
        scopeReady: true,
        attachments: [imageAttachment],
        setAttachments,
        replaceAttachmentPaths: vi.fn(),
        attachmentOwnerBindingRef,
        getLinkedVisualAttachmentPaths: () => new Set(),
        visualContextCount: 0,
        clearVisualContext,
        setError,
      }),
      {
        initialProps: {
          machine: {
            id: "this-mac",
            name: "This Mac",
            binding: localBinding as OpenProjectBinding,
          },
        },
      },
    );

    rerender({
      machine: {
        id: remoteBinding.targetId,
        name: remoteBinding.runtimeName,
        binding: remoteBinding,
      },
    });

    await waitFor(() => expect(result.current.blockedReason).toContain("remote unavailable"));
    expect(setAttachments).toHaveBeenCalledWith([imageAttachment]);
    expect(attachmentOwnerBindingRef.current).toBe(localBinding);

    act(() => {
      rerender({
        machine: { id: "this-mac", name: "This Mac", binding: localBinding },
      });
    });

    await waitFor(() => expect(result.current.blockedReason).toBeNull());
    expect(result.current.pending).toBe(false);
    expect(setAttachments).not.toHaveBeenCalledWith([]);
  });

  it("moves a draft's attachments in their own order and puts each copy in place by its old path", async () => {
    // `[Image #k]` tokens are positional: a reordered list would point them at other pictures.
    const first: AgentChatFileRef = { path: `${localBinding.rootPath}/.ade/attachments/order-first.png`, type: "image" };
    const leftBehind: AgentChatFileRef = { path: `${localBinding.rootPath}/notes-no-source.txt`, type: "file" };
    const url: AgentChatFileRef = { path: "https://example.com/u.png", type: "image-url", url: "https://example.com/u.png" };
    const second: AgentChatFileRef = { path: `${localBinding.rootPath}/.ade/attachments/order-second.png`, type: "image" };
    vi.mocked(window.ade.agentChat.saveTempAttachment)
      .mockResolvedValueOnce({ path: `${remoteBinding.rootPath}/.ade/attachments/order-first.png` })
      .mockResolvedValueOnce({ path: `${remoteBinding.rootPath}/.ade/attachments/order-second.png` });
    const setAttachments = vi.fn();
    const replaceAttachmentPaths = vi.fn();

    const { rerender } = renderHook(
      ({ machine }) => useDraftAttachmentTransfer({
        enabled: true,
        machine,
        scopeKey: "project-a:order",
        scopeReady: true,
        attachments: [first, leftBehind, url, second],
        setAttachments,
        replaceAttachmentPaths,
        attachmentOwnerBindingRef: { current: localBinding },
        getLinkedVisualAttachmentPaths: () => new Set(),
        visualContextCount: 0,
        clearVisualContext: vi.fn(),
        setError: vi.fn(),
      }),
      { initialProps: { machine: { id: "this-mac", name: "This Mac", binding: localBinding as OpenProjectBinding } } },
    );
    rerender({ machine: { id: remoteBinding.targetId, name: remoteBinding.runtimeName, binding: remoteBinding } });

    expect(setAttachments).toHaveBeenCalledWith([first, url, second]);
    await waitFor(() => expect(replaceAttachmentPaths).toHaveBeenCalledTimes(1));
    const moved = replaceAttachmentPaths.mock.calls[0]![0] as ReadonlyMap<string, AgentChatFileRef>;
    expect(moved.get(first.path)?.path).toBe(`${remoteBinding.rootPath}/.ade/attachments/order-first.png`);
    expect(moved.get(second.path)?.path).toBe(`${remoteBinding.rootPath}/.ade/attachments/order-second.png`);
  });

  it("blocks restored source images when their source machine is disconnected", async () => {
    const imageAttachment: AgentChatFileRef = {
      path: `${remoteBinding.rootPath}/.ade/attachments/clipboard.png`,
      type: "image",
    };
    const attachmentOwnerBindingRef = { current: null as OpenProjectBinding | null };
    const setAttachments = vi.fn();

    const { result, rerender } = renderHook(
      ({ machine }) => useDraftAttachmentTransfer({
        enabled: true,
        machine,
        scopeKey: "project-a:draft",
        scopeReady: true,
        attachments: [imageAttachment],
        setAttachments,
        replaceAttachmentPaths: vi.fn(),
        attachmentOwnerBindingRef,
        getLinkedVisualAttachmentPaths: () => new Set(),
        visualContextCount: 0,
        clearVisualContext: vi.fn(),
        setError: vi.fn(),
      }),
      {
        initialProps: {
          machine: {
            id: remoteBinding.targetId,
            name: remoteBinding.runtimeName,
            binding: null as OpenProjectBinding | null,
          },
        },
      },
    );

    rerender({
      machine: { id: "this-mac", name: "This Mac", binding: localBinding },
    });

    await waitFor(() => expect(result.current.blockedReason).toContain("source machine is disconnected"));
    expect(setAttachments).toHaveBeenCalledWith([imageAttachment]);
    expect(window.ade.agentChat.getImageDataUrl).not.toHaveBeenCalled();
    expect(attachmentOwnerBindingRef.current).toBeNull();

    rerender({
      machine: {
        id: remoteBinding.targetId,
        name: remoteBinding.runtimeName,
        binding: remoteBinding,
      },
    });

    await waitFor(() => expect(result.current.blockedReason).toBeNull());
    expect(attachmentOwnerBindingRef.current).toBe(remoteBinding);
    expect(window.ade.agentChat.saveTempAttachment).not.toHaveBeenCalled();
  });

  it("transfers restored images from their persisted owner instead of the selected machine", async () => {
    const imageAttachment: AgentChatFileRef = {
      path: `${localBinding.rootPath}/.ade/attachments/clipboard-restored-owner.png`,
      type: "image",
    };
    const attachmentOwnerBindingRef = { current: localBinding as OpenProjectBinding | null };
    const setAttachments = vi.fn();

    const { result, rerender } = renderHook(
      ({ machine, scopeKey, scopeReady, attachments }) => useDraftAttachmentTransfer({
        enabled: true,
        machine,
        scopeKey,
        scopeReady,
        attachments,
        setAttachments,
        replaceAttachmentPaths: vi.fn(),
        attachmentOwnerBindingRef,
        getLinkedVisualAttachmentPaths: () => new Set(),
        visualContextCount: 0,
        clearVisualContext: vi.fn(),
        setError: vi.fn(),
      }),
      {
        initialProps: {
          machine: {
            id: "this-mac",
            name: "This Mac",
            binding: localBinding as OpenProjectBinding,
          },
          scopeKey: "local-project:draft",
          scopeReady: true,
          attachments: [] as AgentChatFileRef[],
        },
      },
    );

    // Draft hydration restores the incoming scope's owner before routing
    // catches up to that scope.
    attachmentOwnerBindingRef.current = localBinding;
    rerender({
      machine: { id: "this-mac", name: "This Mac", binding: localBinding },
      scopeKey: "remote-project:draft",
      scopeReady: false,
      attachments: [imageAttachment],
    });
    expect(attachmentOwnerBindingRef.current).toBe(localBinding);

    rerender({
      machine: {
        id: remoteBinding.targetId,
        name: remoteBinding.runtimeName,
        binding: remoteBinding,
      },
      scopeKey: "remote-project:draft",
      scopeReady: true,
      attachments: [imageAttachment],
    });

    await waitFor(() => {
      expect(window.ade.agentChat.getImageDataUrl).toHaveBeenCalled();
    });
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(window.ade.agentChat.getImageDataUrl).toHaveBeenCalledWith(
      imageAttachment.path,
      localBinding,
    );
    expect(window.ade.agentChat.saveTempAttachment).toHaveBeenCalledWith(
      expect.any(Object),
      remoteBinding,
    );
    expect(attachmentOwnerBindingRef.current).toBe(remoteBinding);
  });

  it("does not destructively partition a draft while its current binding is transiently absent", () => {
    const imageAttachment: AgentChatFileRef = {
      path: `${localBinding.rootPath}/.ade/attachments/clipboard.png`,
      type: "image",
    };
    const fileAttachment: AgentChatFileRef = {
      path: `${localBinding.rootPath}/spec.md`,
      type: "file",
    };
    const setAttachments = vi.fn();
    const clearVisualContext = vi.fn();
    const attachmentOwnerBindingRef = { current: localBinding as OpenProjectBinding | null };

    const { rerender } = renderHook(
      ({ binding }) => useDraftAttachmentTransfer({
        enabled: true,
        machine: { id: "this-mac", name: "This Mac", binding },
        scopeKey: "project-a:draft",
        scopeReady: true,
        attachments: [imageAttachment, fileAttachment],
        setAttachments,
        replaceAttachmentPaths: vi.fn(),
        attachmentOwnerBindingRef,
        getLinkedVisualAttachmentPaths: () => new Set(),
        visualContextCount: 1,
        clearVisualContext,
        setError: vi.fn(),
      }),
      { initialProps: { binding: localBinding as OpenProjectBinding | null } },
    );

    rerender({ binding: null });
    rerender({ binding: localBinding });

    expect(setAttachments).not.toHaveBeenCalled();
    expect(clearVisualContext).not.toHaveBeenCalled();
    expect(attachmentOwnerBindingRef.current).toBe(localBinding);
  });

  it("fails closed when a restored image has no durable owner", async () => {
    const remoteImage: AgentChatFileRef = {
      path: `${remoteBinding.rootPath}/.ade/attachments/clipboard.png`,
      type: "image",
    };
    const attachmentOwnerBindingRef = { current: localBinding as OpenProjectBinding | null };
    const setAttachments = vi.fn();

    const { result, rerender } = renderHook(
      ({ machine, scopeKey, scopeReady, attachments }) => useDraftAttachmentTransfer({
        enabled: true,
        machine,
        scopeKey,
        scopeReady,
        attachments,
        setAttachments,
        replaceAttachmentPaths: vi.fn(),
        attachmentOwnerBindingRef,
        getLinkedVisualAttachmentPaths: () => new Set(),
        visualContextCount: 0,
        clearVisualContext: vi.fn(),
        setError: vi.fn(),
      }),
      {
        initialProps: {
          machine: {
            id: "this-mac",
            name: "This Mac",
            binding: localBinding as OpenProjectBinding,
          },
          scopeKey: "local-project:draft",
          scopeReady: true,
          attachments: [] as AgentChatFileRef[],
        },
      },
    );

    // The draft hydration effect runs before the transfer hook and restores
    // the incoming scope's durable owner (null for this legacy snapshot).
    attachmentOwnerBindingRef.current = null;
    rerender({
      machine: { id: "this-mac", name: "This Mac", binding: localBinding },
      scopeKey: "remote-project:draft",
      scopeReady: false,
      attachments: [remoteImage],
    });
    expect(attachmentOwnerBindingRef.current).toBeNull();

    rerender({
      machine: {
        id: remoteBinding.targetId,
        name: remoteBinding.runtimeName,
        binding: remoteBinding,
      },
      scopeKey: "remote-project:draft",
      scopeReady: true,
      attachments: [remoteImage],
    });

    await waitFor(() => expect(result.current.blockedReason).toContain("source machine is disconnected"));
    expect(attachmentOwnerBindingRef.current).toBeNull();
    expect(window.ade.agentChat.getImageDataUrl).not.toHaveBeenCalled();
    expect(window.ade.agentChat.saveTempAttachment).not.toHaveBeenCalled();
  });

  it("does not carry a remote owner into a bound-local project draft", async () => {
    const localImage: AgentChatFileRef = {
      path: `${localBinding.rootPath}/.ade/attachments/clipboard.png`,
      type: "image",
    };
    const attachmentOwnerBindingRef = { current: remoteBinding as OpenProjectBinding | null };

    const { result, rerender } = renderHook(
      ({ machine, scopeKey, scopeReady, attachments }) => useDraftAttachmentTransfer({
        enabled: true,
        machine,
        scopeKey,
        scopeReady,
        attachments,
        setAttachments: vi.fn(),
        replaceAttachmentPaths: vi.fn(),
        attachmentOwnerBindingRef,
        getLinkedVisualAttachmentPaths: () => new Set(),
        visualContextCount: 0,
        clearVisualContext: vi.fn(),
        setError: vi.fn(),
      }),
      {
        initialProps: {
          machine: {
            id: remoteBinding.targetId,
            name: remoteBinding.runtimeName,
            binding: remoteBinding as OpenProjectBinding,
          },
          scopeKey: "remote-project:draft",
          scopeReady: true,
          attachments: [] as AgentChatFileRef[],
        },
      },
    );

    // The draft hydration effect runs before the transfer hook and restores
    // the incoming scope's durable owner (null for this legacy snapshot).
    attachmentOwnerBindingRef.current = null;
    rerender({
      machine: {
        id: remoteBinding.targetId,
        name: remoteBinding.runtimeName,
        binding: remoteBinding,
      },
      scopeKey: "local-project:draft",
      scopeReady: false,
      attachments: [localImage],
    });
    expect(attachmentOwnerBindingRef.current).toBeNull();

    rerender({
      machine: { id: "this-mac", name: "This Mac", binding: localBinding },
      scopeKey: "local-project:draft",
      scopeReady: true,
      attachments: [localImage],
    });

    await waitFor(() => expect(result.current.blockedReason).toContain("source machine is disconnected"));
    expect(attachmentOwnerBindingRef.current).toBeNull();
    expect(window.ade.agentChat.getImageDataUrl).not.toHaveBeenCalled();
  });
});
