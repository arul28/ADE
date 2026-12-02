import React, { useState } from "react";
import { Checks, CopySimple } from "@phosphor-icons/react";

import { showToast } from "../app/toast/toastStore";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../ui/cn";
import { CODE_BLOCK_ACTION_BUTTON_CLASS, CODE_BLOCK_ACTION_BUTTON_STYLE } from "./codeBlockActionButton";
import { serializeTableForChat, serializeTableToMarkdown } from "./tableClipboard";

type TableCopyFormat = "markdown" | "text" | "png";

const FORMAT_LABEL: Record<TableCopyFormat, { short: string; full: string }> = {
  markdown: { short: "Markdown", full: "Copy table as Markdown" },
  text: { short: "Text", full: "Copy table as aligned text for chat apps" },
  png: { short: "Image", full: "Copy table as an image" },
};

/** Loaded on first use; the clipboard write still starts inside the click. */
const renderTablePng = (table: HTMLTableElement) =>
  import("./tablePng").then((module) => module.renderTablePng(table));

/** An image needs the async clipboard, which a plain-HTTP origin (web client over a LAN) does not have. */
function canCopyImage(): boolean {
  return typeof ClipboardItem !== "undefined"
    && typeof navigator !== "undefined"
    && typeof navigator.clipboard?.write === "function";
}

/** Plain text plus an HTML flavor in one write; false when this clipboard cannot take both. */
async function writeTextWithHtml(text: string, html: string): Promise<boolean> {
  if (!canCopyImage()) return false;
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Hands the clipboard a promise of the PNG, so the write starts inside the
 * click (Safari refuses a write begun after an await) while the table draws.
 */
async function writeTablePng(table: HTMLTableElement): Promise<void> {
  const png = renderTablePng(table);
  // The clipboard can refuse before it reads the image; the drawing's own error is the better report.
  png.catch(() => undefined);
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  } catch (writeError) {
    await png;
    throw writeError;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

/** The table a toolbar button belongs to. */
function tableOf(button: HTMLElement): HTMLTableElement | null {
  return button.closest("[data-chat-table-frame]")?.querySelector("table") ?? null;
}

/**
 * Copy as Markdown, as aligned text, or as an image. Mounted only once its
 * table has been pointed at or focused (`MarkdownTableFrame`).
 */
function MarkdownTableToolbar() {
  const { copy, run: runCopy, isCopied } = useCopyToClipboard();
  const showImage = canCopyImage();

  const fail = (format: TableCopyFormat, error: unknown) => {
    console.warn(`[chat-table] copy as ${format} failed`, error);
    showToast({
      tone: "error",
      title: format === "png" ? "Couldn't copy the table as an image" : "Couldn't copy the table",
      message: "The clipboard didn't take it. Click the window and try again.",
      report: {
        surface: "chat_table_copy",
        code: `chat_table_copy_${format}_failed`,
        technicalDetail: error ? errorMessage(error) : "The clipboard write was refused.",
      },
    });
  };

  const run = (event: React.MouseEvent<HTMLButtonElement>, format: TableCopyFormat) => {
    const table = tableOf(event.currentTarget);
    if (!table) return;
    // Every write starts inside the click; the hook flashes the button that ran it.
    let done: Promise<boolean>;
    if (format === "png") {
      done = runCopy(format, () => writeTablePng(table).then(() => true));
    } else if (format === "markdown") {
      done = copy(serializeTableToMarkdown(table), format);
    } else {
      const { text, html } = serializeTableForChat(table);
      // A clipboard that takes only text still gets the fenced columns.
      done = writeTextWithHtml(text, html).then((ok) => (ok ? runCopy(format, async () => true) : copy(text, format)));
    }
    void done.then(
      (ok) => (ok ? undefined : fail(format, null)),
      (error: unknown) => fail(format, error),
    );
  };

  const formats: TableCopyFormat[] = showImage ? ["markdown", "text", "png"] : ["markdown", "text"];
  return (
    <div
      role="toolbar"
      aria-label="Copy table"
      // Controls, not reply text: a thread comment's quote and ⌘F skip them.
      data-thread-comment-ignore=""
      className="pointer-events-none absolute -top-3 right-2 z-10 flex items-center gap-1 rounded-lg border border-border/70 bg-surface-raised p-0.5 shadow-sm opacity-0 transition-opacity group-hover/table:pointer-events-auto group-hover/table:opacity-100 group-focus-within/table:pointer-events-auto group-focus-within/table:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
    >
      {formats.map((format) => {
        const copied = isCopied(format);
        return (
          <button
            key={format}
            type="button"
            className={CODE_BLOCK_ACTION_BUTTON_CLASS}
            style={CODE_BLOCK_ACTION_BUTTON_STYLE}
            onClick={(event) => run(event, format)}
            title={copied ? "Copied" : FORMAT_LABEL[format].full}
            aria-label={copied ? "Copied" : FORMAT_LABEL[format].full}
          >
            {copied ? <Checks size={10} weight="bold" /> : <CopySimple size={10} weight="regular" />}
            <span>{copied ? "Copied" : FORMAT_LABEL[format].short}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * A chat table and its copy toolbar. The toolbar mounts the first time the
 * table is pointed at or something inside it takes focus, so a long transcript
 * of tables costs one flag each until a reader reaches for one (the same rule
 * as a shell block's Run control). The scroll frame is a tab stop, so a
 * keyboard reaches a table with no link in it (and can scroll it sideways).
 */
export function MarkdownTableFrame({
  className,
  scrollClassName,
  children,
}: {
  /** Outer spacing (margins). */
  className?: string;
  /** The horizontal scroll frame around the table: its border, background and overflow. */
  scrollClassName: string;
  /** The `<table>`. */
  children: React.ReactNode;
}) {
  const [armed, setArmed] = useState(false);
  const arm = armed ? undefined : () => setArmed(true);
  return (
    <div
      data-chat-table-frame=""
      className={cn("group/table relative", className)}
      onPointerEnter={arm}
      onFocus={arm}
    >
      <div
        role="region"
        aria-label="Table"
        tabIndex={0}
        className={cn(scrollClassName, "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60")}
      >
        {children}
      </div>
      {armed ? <MarkdownTableToolbar /> : null}
    </div>
  );
}
