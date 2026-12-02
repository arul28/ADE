/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { getToasts, dismissToast } from "../app/toast/toastStore";
import { MarkdownBlock } from "./chatMarkdownBlock";

// The painter needs a real canvas and layout; its own tests cover it. Here it
// stands in for "the PNG the click asked for".
const renderTablePng = vi.hoisted(() => vi.fn<[HTMLTableElement], Promise<Blob>>());
vi.mock("./tablePng", () => ({ renderTablePng }));

const TABLE = [
  "| Name | Amount |",
  "| :--- | -----: |",
  "| Ada | 1,200 |",
  "| 東京 | 5 |",
].join("\n");

/** What the async clipboard received, one record per `ClipboardItem`. */
let written: Array<Record<string, Blob | Promise<Blob>>> = [];
let writeText: ReturnType<typeof vi.fn>;
let write: ReturnType<typeof vi.fn>;

class FakeClipboardItem {
  constructor(readonly data: Record<string, Blob | Promise<Blob>>) {}
  get types() { return Object.keys(this.data); }
}

function installClipboard({ images }: { images: boolean }) {
  writeText = vi.fn().mockResolvedValue(undefined);
  write = vi.fn(async (items: FakeClipboardItem[]) => {
    for (const item of items) {
      written.push(item.data);
      // Settle a promised image as the browser does before the write resolves.
      await Promise.all(Object.values(item.data));
    }
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: images ? { writeText, write } : { writeText },
  });
  if (images) vi.stubGlobal("ClipboardItem", FakeClipboardItem);
}

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

beforeEach(() => {
  written = [];
  renderTablePng.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const toast of getToasts()) dismissToast(toast.id);
  Reflect.deleteProperty(navigator, "clipboard");
});

/** Points at the table, which is what mounts its toolbar. */
function hoverTable(container: HTMLElement) {
  fireEvent.pointerEnter(container.querySelector("[data-chat-table-frame]")!);
  return screen.getByRole("toolbar", { name: "Copy table" });
}

describe("chat table copy toolbar", () => {
  it("mounts only once the table is pointed at or focused", () => {
    installClipboard({ images: true });
    const { container } = render(<MarkdownBlock markdown={`${TABLE}\n\n${TABLE.replace("Ada", "[Ada](https://ada.dev)")}`} />);

    expect(container.querySelectorAll("table")).toHaveLength(2);
    expect(screen.queryByRole("toolbar")).toBeNull();

    const toolbar = hoverTable(container);
    expect(within(toolbar).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Copy table as Markdown",
      "Copy table as aligned text for chat apps",
      "Copy table as an image",
    ]);
    // A keyboard reaches the second table through its link.
    act(() => screen.getByRole("link", { name: "Ada" }).focus());
    expect(screen.getAllByRole("toolbar")).toHaveLength(2);
  });

  it("is a tab stop, so a keyboard reaches a table with no link in it", () => {
    installClipboard({ images: true });
    render(<MarkdownBlock markdown={TABLE} />);
    const frame = screen.getByRole("region", { name: "Table" });

    expect(frame.tabIndex).toBe(0);
    act(() => frame.focus());
    expect(screen.getByRole("toolbar", { name: "Copy table" })).toBeTruthy();
  });

  it("offers no image copy where the clipboard cannot take one", () => {
    installClipboard({ images: false });
    const { container } = render(<MarkdownBlock markdown={TABLE} />);

    expect(within(hoverTable(container)).queryByRole("button", { name: "Copy table as an image" })).toBeNull();
  });

  it("copies a GFM table that keeps the column alignment", async () => {
    installClipboard({ images: true });
    const { container } = render(<MarkdownBlock markdown={TABLE} />);

    fireEvent.click(within(hoverTable(container)).getByRole("button", { name: "Copy table as Markdown" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith([
      "| Name | Amount |",
      "| :--- | -----: |",
      "| Ada  |  1,200 |",
      "| 東京 |      5 |",
    ].join("\n")));
    await screen.findByRole("button", { name: "Copied" });
  });

  it("copies aligned text as a code fence with a <pre> HTML flavor", async () => {
    installClipboard({ images: true });
    const { container } = render(<MarkdownBlock markdown={TABLE} />);

    fireEvent.click(within(hoverTable(container)).getByRole("button", { name: "Copy table as aligned text for chat apps" }));

    await waitFor(() => expect(written).toHaveLength(1));
    const aligned = ["Name  Amount", "----  ------", "Ada    1,200", "東京       5"].join("\n");
    expect(await blobText(written[0]!["text/plain"] as Blob)).toBe(`\`\`\`\n${aligned}\n\`\`\``);
    expect(await blobText(written[0]!["text/html"] as Blob)).toBe(`<meta charset="utf-8"><pre>${aligned}</pre>`);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("falls back to the fenced text alone when the clipboard takes only text", async () => {
    installClipboard({ images: false });
    const { container } = render(<MarkdownBlock markdown={TABLE} />);

    fireEvent.click(within(hoverTable(container)).getByRole("button", { name: "Copy table as aligned text for chat apps" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^```\nName {2}Amount\n/)));
  });

  it("writes the drawn table as one image/png item, starting the write inside the click", async () => {
    installClipboard({ images: true });
    const png = new Blob(["png"], { type: "image/png" });
    renderTablePng.mockResolvedValue(png);
    const { container } = render(<MarkdownBlock markdown={TABLE} />);

    fireEvent.click(within(hoverTable(container)).getByRole("button", { name: "Copy table as an image" }));

    expect(write).toHaveBeenCalledTimes(1);
    await screen.findByRole("button", { name: "Copied" });
    expect(Object.keys(written[0]!)).toEqual(["image/png"]);
    await expect(written[0]!["image/png"]).resolves.toBe(png);
    expect(renderTablePng).toHaveBeenCalledWith(container.querySelector("table"));
  });

  it("tells the reader when the image could not be made", async () => {
    installClipboard({ images: true });
    renderTablePng.mockRejectedValue(new Error("canvas exploded"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container } = render(<MarkdownBlock markdown={TABLE} />);

    fireEvent.click(within(hoverTable(container)).getByRole("button", { name: "Copy table as an image" }));

    await waitFor(() => expect(getToasts()).toHaveLength(1));
    expect(getToasts()[0]).toMatchObject({
      tone: "error",
      title: "Couldn't copy the table as an image",
      report: { technicalDetail: "canvas exploded" },
    });
    expect(warn).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });
});

describe("Markdown fence preview", () => {
  const FENCE = "Here:\n\n```Markdown\n# Release notes\n\n- one\n```\n";

  it("toggles a settled reply's Markdown fence between code and a rendered preview, copying the source in both", async () => {
    installClipboard({ images: false });
    render(<MarkdownBlock markdown={FENCE} />);

    expect(screen.queryByRole("heading", { name: "Release notes" })).toBeNull();
    expect(screen.getByText(/# Release notes/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show rendered Markdown" }));
    expect(screen.getByRole("heading", { name: "Release notes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show Markdown source" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("# Release notes\n\n- one"));

    fireEvent.click(screen.getByRole("button", { name: "Show Markdown source" }));
    expect(screen.queryByRole("heading", { name: "Release notes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("# Release notes\n\n- one"));
  });

  it("tells the reader when the preview's source could not be copied", async () => {
    installClipboard({ images: false });
    writeText.mockRejectedValue(new Error("Document is not focused."));
    // The textarea fallback fails too.
    const execCommand = document.execCommand;
    document.execCommand = () => false;
    try {
      render(<MarkdownBlock markdown={FENCE} />);

      fireEvent.click(screen.getByRole("button", { name: "Show rendered Markdown" }));
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));

      await waitFor(() => expect(getToasts()).toHaveLength(1));
      expect(getToasts()[0]).toMatchObject({ tone: "error", title: "Couldn't copy the Markdown" });
    } finally {
      document.execCommand = execCommand;
    }
  });

  it.each([
    ["while its turn streams", { sceneLive: true }],
    ["in the user's own message", { tone: "bubble" as const }],
    ["in reasoning text", { tone: "thought" as const }],
  ])("stays code with no preview %s", (_label, props) => {
    render(<MarkdownBlock markdown={FENCE} {...props} />);

    expect(screen.queryByRole("button", { name: "Show rendered Markdown" })).toBeNull();
    expect(screen.getByText(/# Release notes/)).toBeTruthy();
  });

  it("offers the preview once the streaming turn settles", () => {
    const { rerender } = render(<MarkdownBlock markdown={FENCE} sceneLive />);
    rerender(<MarkdownBlock markdown={FENCE} sceneLive={false} />);

    fireEvent.click(screen.getByRole("button", { name: "Show rendered Markdown" }));
    expect(screen.getByRole("heading", { name: "Release notes" })).toBeTruthy();
  });

  it("draws a Markdown fence inside the preview as code, so previews never nest", () => {
    const nested = "````md\n# Outer\n\n```md\n# Inner\n```\n````\n";
    render(<MarkdownBlock markdown={nested} />);

    fireEvent.click(screen.getByRole("button", { name: "Show rendered Markdown" }));

    expect(screen.getByRole("heading", { name: "Outer" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Inner" })).toBeNull();
    expect(screen.getByText(/# Inner/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show rendered Markdown" })).toBeNull();
  });

  it("leaves other fences as plain code blocks", () => {
    render(<MarkdownBlock markdown={"```ts\nconst a = 1;\n```\n"} />);

    expect(screen.queryByRole("button", { name: "Show rendered Markdown" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
  });
});
