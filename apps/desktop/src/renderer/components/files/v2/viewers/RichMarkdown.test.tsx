/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RichMarkdown, resolveMarkdownImageWorkspacePath, slugify } from "./RichMarkdown";
import type { PinnedFilesApi } from "../pinnedFilesApi";

// Mermaid lazy-imports inside the component; stub it so the spawned import
// resolves immediately to a no-op renderer.
vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: "<svg data-testid=\"mermaid-svg\"></svg>" })),
  },
}));

// Spread the real module so newer exports (`openLinkFromUi`, …) stay defined for
// anything else in the tree that imports them; only the opener is stubbed.
vi.mock("../../../../lib/openExternal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/openExternal")>()),
  openUrlInAdeBrowser: vi.fn(),
}));

afterEach(() => {
  cleanup();
});

describe("slugify (rehype-slug equivalent)", () => {
  it("lowercases + dashes + strips punctuation", () => {
    const taken = new Set<string>();
    expect(slugify("Hello, world!", taken)).toBe("hello-world");
    // Em-dash strips → consecutive dashes collapse to one.
    expect(slugify("Plan — Phase 1", taken)).toBe("plan-phase-1");
  });

  it("dedupes repeat slugs with -2, -3 suffixes", () => {
    const taken = new Set<string>();
    expect(slugify("Goal", taken)).toBe("goal");
    expect(slugify("Goal", taken)).toBe("goal-2");
    expect(slugify("Goal", taken)).toBe("goal-3");
  });

  it("falls back to 'section' for empty input", () => {
    const taken = new Set<string>();
    expect(slugify("", taken)).toBe("section");
  });
});

describe("RichMarkdown", () => {
  it("renders headings with stable data-section-id anchors", () => {
    const { container } = render(
      <RichMarkdown source={"# Run goal\n\nbody\n\n## Phase A\n\nmore"} />,
    );
    const headings = Array.from(container.querySelectorAll("[data-section-id]"));
    expect(headings.length).toBeGreaterThanOrEqual(2);
    const ids = headings.map((h) => h.getAttribute("data-section-id"));
    expect(ids).toContain("run-goal");
    expect(ids).toContain("phase-a");
    // The same content should produce the same ids on a re-render (stability).
    const { container: container2 } = render(
      <RichMarkdown source={"# Run goal\n\nbody\n\n## Phase A\n\nmore"} />,
    );
    const ids2 = Array.from(container2.querySelectorAll("[data-section-id]")).map((h) =>
      h.getAttribute("data-section-id"),
    );
    expect(ids2).toEqual(ids);
  });

  it("sanitizes raw html while preserving document-safe anchors and subscript", () => {
    const { container } = render(
      <RichMarkdown
        source={[
          "<script>alert(1)</script>",
          "<a href=\"javascript:alert(1)\">bad href</a>",
          "<sub>2026-05-22</sub>",
          "<a id=\"section-foo\" href=\"#phase-a\">jump</a>",
        ].join("\n\n")}
      />,
    );

    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent ?? "").not.toContain("alert(1)");

    const links = Array.from(container.querySelectorAll("a"));
    const badHref = links.find((link) => link.textContent === "bad href");
    expect(badHref).toBeTruthy();
    expect(badHref?.getAttribute("href") ?? "").not.toMatch(/^javascript:/i);

    expect(container.querySelector("sub")?.textContent).toBe("2026-05-22");
    const anchor = container.querySelector("a#section-foo");
    expect(anchor).toBeTruthy();
    expect(anchor?.getAttribute("href")).toBe("#phase-a");
  });

  it("loads repo-relative images via the pinned files API and revokes blob URLs on unmount", async () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => "blob:ade-test/home-png");
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    try {
      const readFile = vi.fn(async () => ({
        content: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
        encoding: "base64" as const,
        size: 4,
        mimeType: "image/png",
      }));
      const files = {
        readFile,
        // The viewer follows the workspace's change feed to reload a linked
        // image whose own file changed; this test's file stays put.
        onChange: () => () => undefined,
      } as unknown as PinnedFilesApi;

      const { container, unmount } = render(
        <RichMarkdown
          source={"![Home mockup](./mockups/home.png)"}
          workspaceId="lane-1"
          filePath="docs/design/overview.md"
          files={files}
        />,
      );

      await waitFor(() => {
        const img = container.querySelector("img");
        expect(img?.getAttribute("src")).toBe("blob:ade-test/home-png");
        expect(img?.getAttribute("alt")).toBe("Home mockup");
      });
      expect(readFile).toHaveBeenCalledWith({
        workspaceId: "lane-1",
        path: "docs/design/mockups/home.png",
      });

      unmount();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:ade-test/home-png");
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it("replaces failed external https images with a clickable link fallback", () => {
    const { container } = render(
      <RichMarkdown source={"![External chart](https://example.com/chart.png)"} />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://example.com/chart.png");

    fireEvent.error(img!);
    expect(container.querySelector("img")).toBeNull();
    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://example.com/chart.png");
    expect(link?.textContent).toBe("External chart");
  });
});

describe("resolveMarkdownImageWorkspacePath", () => {
  it("resolves sibling, parent, root-relative, and percent-encoded paths", () => {
    expect(resolveMarkdownImageWorkspacePath("home.png", "docs/spec.md")).toBe("docs/home.png");
    expect(resolveMarkdownImageWorkspacePath("./sub/a.png?raw=1#dark", "docs/spec.md")).toBe("docs/sub/a.png");
    expect(resolveMarkdownImageWorkspacePath("../assets/My%20Mock.png", "docs/design/spec.md")).toBe("docs/assets/My Mock.png");
    expect(resolveMarkdownImageWorkspacePath("/public/logo.svg", "docs/design/spec.md")).toBe("public/logo.svg");
  });

  it("returns null for external URLs and paths escaping the workspace root", () => {
    expect(resolveMarkdownImageWorkspacePath("https://example.com/a.png", "docs/spec.md")).toBeNull();
    expect(resolveMarkdownImageWorkspacePath("data:image/png;base64,AA==", "docs/spec.md")).toBeNull();
    expect(resolveMarkdownImageWorkspacePath("../../outside.png", "docs/spec.md")).toBeNull();
    expect(resolveMarkdownImageWorkspacePath("#section", "docs/spec.md")).toBeNull();
  });
});
