import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isOpenCodeImageGenerationToolName,
  mapOpenCodeImageAttachment,
  mapOpenCodeImagePart,
} from "./openCodeStructuredActivity";

/** A local file and its `file://` URL on this OS (`/tmp/…` is no absolute path on Windows). */
function localFile(name: string): { filePath: string; url: string } {
  const filePath = path.join(os.tmpdir(), name);
  return { filePath, url: pathToFileURL(filePath).href };
}

describe("mapOpenCodeImagePart", () => {
  it("maps remote image file parts to the shared image output card", () => {
    const emittedPartIds = new Set<string>();
    expect(mapOpenCodeImagePart({
      part: {
        id: "image-1",
        type: "file",
        mime: "image/png",
        filename: "moon.png",
        url: "https://cdn.example.com/moon.png",
      },
      turnId: "turn-1",
      emittedPartIds,
    })).toEqual({
      type: "codex_image_generation",
      itemId: "image-1",
      turnId: "turn-1",
      prompt: "moon.png",
      result: "https://cdn.example.com/moon.png",
      status: "completed",
    });
  });

  it("retains a local path for desktop open and TUI image targeting", () => {
    const image = localFile("generated image.webp");
    expect(mapOpenCodeImagePart({
      part: {
        id: "image-2",
        type: "file",
        mime: "image/webp",
        url: image.url,
      },
      turnId: "turn-1",
      emittedPartIds: new Set(),
    })).toEqual(expect.objectContaining({
      result: image.url,
      savedPath: image.filePath,
      status: "completed",
    }));
  });

  it("ignores non-image and malformed file parts", () => {
    const emittedPartIds = new Set<string>();
    expect(mapOpenCodeImagePart({
      part: { id: "file-1", type: "file", mime: "application/pdf", url: "/tmp/a.pdf" },
      turnId: "turn-1",
      emittedPartIds,
    })).toBeNull();
    expect(mapOpenCodeImagePart({
      part: { type: "file", mime: "image/png" },
      turnId: "turn-1",
      emittedPartIds,
    })).toBeNull();
  });
});

describe("mapOpenCodeImageAttachment", () => {
  it("maps a tool-returned image to the viewing line, never a generation", () => {
    const emittedPartIds = new Set<string>();
    expect(mapOpenCodeImageAttachment({
      part: {
        id: "attach-1",
        type: "file",
        mime: "image/png",
        filename: "Screenshot 2026-09-18.png",
        url: "data:image/png;base64,AAAA",
      },
      turnId: "turn-1",
      emittedPartIds,
    })).toEqual({
      type: "codex_image_view",
      itemId: "attach-1",
      turnId: "turn-1",
      title: "Screenshot 2026-09-18.png",
      url: "data:image/png;base64,AAAA",
      status: "completed",
    });
  });

  it("carries a file:// attachment as a local path for open", () => {
    const photo = localFile("pasted photo.jpg");
    expect(mapOpenCodeImageAttachment({
      part: {
        id: "attach-2",
        type: "file",
        mime: "image/jpeg",
        url: photo.url,
      },
      turnId: "turn-1",
      emittedPartIds: new Set(),
    })).toEqual(expect.objectContaining({
      path: photo.filePath,
      title: "pasted photo.jpg",
      status: "completed",
    }));
  });

  it.each([
    ["/var/folders/xy/T/pasted.png", "pasted.png"],
    ["C:\\Users\\dev\\Pictures\\pasted.png", "pasted.png"],
  ])("keeps the absolute path a data-URI attachment names, and titles it by file name (%s)", (filename, expectedName) => {
    const view = mapOpenCodeImageAttachment({
      part: { id: "attach-4", type: "file", mime: "image/png", filename, url: "data:image/png;base64,AAAA" },
      turnId: "turn-1",
      emittedPartIds: new Set(),
    });
    // The row is named by the file, never by the whole path. The path is kept
    // so the picture stays reachable after the size cap drops the data URI.
    expect(view?.title).toBe(expectedName);
    expect(view?.path).toBe(filename);
    expect(view?.url).toBe("data:image/png;base64,AAAA");
  });

  it("falls back to a generic title when the attachment is unnamed", () => {
    const view = mapOpenCodeImageAttachment({
      part: { id: "attach-3", type: "file", mime: "image/png", url: "https://cdn.example.com/a.png" },
      turnId: "turn-1",
      emittedPartIds: new Set(),
    });
    expect(view?.title).toBeUndefined();
    expect(view?.url).toBe("https://cdn.example.com/a.png");
  });

  it("shares the dedupe set with generated images", () => {
    const emittedPartIds = new Set<string>();
    const part = { id: "shared-1", type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" };
    expect(mapOpenCodeImageAttachment({ part, turnId: "turn-1", emittedPartIds })).not.toBeNull();
    expect(mapOpenCodeImagePart({ part, turnId: "turn-1", emittedPartIds })).toBeNull();
  });
});

describe("isOpenCodeImageGenerationToolName", () => {
  // Readers and unknown tools are views, never generations. `art` must end the
  // token: `create_article` and friends return files, they do not paint them.
  it.each([
    ...["generate_image", "image_generation", "imagegen", "draw_image", "create_image", "render-picture"]
      .map((tool) => [tool, true] as const),
    ...[
      "read",
      "bash",
      "webfetch",
      "screenshot",
      "browser_screenshot",
      "figma_get_image",
      "create_article",
      "render_article",
      "generate_artifacts",
      "generate_images",
      null,
      undefined,
    ].map((tool) => [tool, false] as const),
  ])("%s -> %s", (tool, expected) => {
    expect(isOpenCodeImageGenerationToolName(tool)).toBe(expected);
  });
});
