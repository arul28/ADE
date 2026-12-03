import React, { useCallback, useContext, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkCachedParse } from "./remarkCachedParse";
import { remarkBareAdeLinks } from "./remarkBareAdeLinks";
import { remarkBareLinkSuffix } from "./remarkBareLinkSuffix";
import { Checks, Code, CopySimple, Eye, FileCode } from "@phosphor-icons/react";

import { openFence, SCENE_FENCE_LANGUAGE, sceneScopeKeyFor } from "../../../shared/chatScene";
import { MermaidDiagram } from "../shared/MermaidDiagram";
import {
  parseProofCitationUrl,
  parseProofCompareBlock,
  PROOF_COMPARE_FENCE_LANGUAGE,
} from "../../../shared/proofCitation";
import { openUrlInAdeBrowser } from "../../lib/openExternal";
import { cn } from "../ui/cn";
import { useChatChromeTint } from "./chatAppearance";
import { RTL_FOLLOWS_FIRST_BLOCK_CLASS, RTL_TABLE_FOLLOWS_FIRST_CELL_CLASS, chatMarkdownUrlTransform } from "./chatMarkdown";
import {
  isExternalHref,
  looksLikeWorkspacePath,
  parseWorkspacePathLocation,
  resolveWorkspacePathFromHref,
  type WorkspacePathLocation,
} from "./chatWorkspacePaths";
import { HighlightedCode } from "./CodeHighlighter";
import { MarkdownTableFrame } from "./MarkdownTable";
import { CODE_BLOCK_ACTION_BUTTON_CLASS, CODE_BLOCK_ACTION_BUTTON_STYLE } from "./codeBlockActionButton";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { showToast } from "../app/toast/toastStore";
import { keepWindowsPathBackslashes, normalizeMathDelimiters } from "./chatMath";
import { MathFormula } from "./MathFormula";
import { ProofCitationFigure, ProofCompareFigure } from "./ChatProofCitation";
import { ChatInlineMedia } from "./ChatInlineMedia";
import { SceneAnswerContext, SceneFrame } from "./SceneFrame";
import { TranscriptChip } from "./ChipText";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import { useChatLinkContextMenu } from "./useChatLinkContextMenu";
import { ChipPrOpensInProjectContext, openScoutTranscriptLink } from "./chatPrProjectOpen";
import { useChatPaneScope } from "./agentChatApi";
import { chipFromDeeplinkTarget, isKnownDeeplinkTarget } from "../../../shared/chips";
import { parseDeeplink } from "../../../shared/deeplinks";
import {
  remarkThreadEntities,
  ThreadEntityNode,
  THREAD_ENTITY_TAG,
  useThreadEntityLookup,
} from "./threadEntities";

// File links read as code that happens to be clickable: the file glyph, and
// a tint and underline only on hover, like the chips (`chipStyles.css`). A
// border plus an underline plus a glyph on every path looked like a form.
const PATH_LINK_BASE =
  "inline-flex max-w-full cursor-pointer items-baseline gap-1 whitespace-normal [overflow-wrap:anywhere] rounded-md align-baseline"
  + " decoration-1 underline-offset-[3px] transition-colors hover:underline focus-visible:outline-none focus-visible:ring-1";
const PATH_LINK_TONE = {
  neutral: "text-(color:--chat-ink)/88 decoration-(color:--chat-ink)/40 hover:bg-(color:--chat-ink)/[0.1] hover:text-(color:--chat-ink) focus-visible:ring-(color:--chat-ink)/30",
  accent: "text-sky-200/95 decoration-sky-300/45 hover:bg-sky-400/[0.14] hover:text-sky-100 focus-visible:ring-sky-300/40 [[data-theme=light]_&]:text-fg [[data-theme=light]_&]:hover:text-fg",
} as const;

function WorkspacePathLink({
  children,
  code,
  neutral,
  onOpen,
  lineRef = false,
  title = "Open file in Files",
}: {
  children: React.ReactNode;
  code: boolean;
  neutral: boolean;
  onOpen: () => void;
  /** A bare `3461-3468` that refers back to the file before it: no glyph, tighter. */
  lineRef?: boolean;
  title?: string;
}) {
  const content = lineRef ? (
    <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
  ) : (
    <>
      <FileCode size={12} aria-hidden className="shrink-0 self-center opacity-75" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </>
  );
  const className = cn(
    PATH_LINK_BASE,
    PATH_LINK_TONE[neutral ? "neutral" : "accent"],
    code || lineRef
      ? "px-1.5 py-px font-mono text-[length:calc(var(--chat-font-size)*11/14)]"
      : "px-1.5 py-px text-left font-sans text-[length:calc(var(--chat-font-size)*12/14)]",
    lineRef && "px-1",
  );

  return code ? (
    <span
      role="button"
      tabIndex={0}
      className={className}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      title={title}
    >
      {content}
    </span>
  ) : (
    // The label is reply text: find (⌘F) searches it.
    <button type="button" data-ade-find-include="" className={className} onClick={onOpen} title={title}>
      {content}
    </button>
  );
}

/* ── Markdown renderer ── */

type MarkdownComponents = React.ComponentProps<typeof ReactMarkdown>["components"];

/** A hast node, as react-markdown hands it to a component override. */
type MarkdownNode = { type?: string; tagName?: string; properties?: Record<string, unknown>; children?: MarkdownNode[] };

/**
 * True when a paragraph holds an `ade-proof://` image. The proof figure is
 * block content, and a paragraph cannot contain it.
 */
function paragraphHasProofCitation(node: MarkdownNode | undefined): boolean {
  return (node?.children ?? []).some((child) =>
    child.type === "element"
    && child.tagName === "img"
    && parseProofCitationUrl(typeof child.properties?.src === "string" ? child.properties.src : null) !== null);
}

/** The workspace file a code span names, or null. One rule for file chips and line follow-ups. */
function workspaceFilePathOf(code: string): string | null {
  if (/\n/.test(code) || !looksLikeWorkspacePath(code)) return null;
  return parseWorkspacePathLocation(code)?.path ?? null;
}

/**
 * A single markdown parse+render, memoized on `(markdown, components)`.
 *
 * Split out of `MarkdownBlock` for the paced reveal: while a message streams,
 * the settled prefix and the growing tail render as two bodies inside ONE
 * prose container. The settled body's props are unchanged frame to frame, so
 * this memo bails out and only the short tail is re-parsed at 60 Hz — the
 * whole-message re-parse per paint is what made pacing unaffordable.
 */
/** A link target written as a path: absolute, home or dot relative, or shortened with `...`. */
function isPathShapedHref(href: string): boolean {
  const trimmed = href.trim();
  return /^(?:\/|\.{1,2}\/|~(?:\/|$))/.test(trimmed) || /\/(?:\.\.\.|…)(?:\/|$)/.test(trimmed);
}

const OPEN_CODE_FENCE = /^(`{3,}|~{3,})([^\n]*)\n/;
/** A Markdown link reference or footnote definition line: `[label]: destination`. */
const REFERENCE_DEFINITION = /^ {0,3}\[[^\]\n]+\]:[ \t]*\S/;
/** A fence line; a backtick fence's info string may not hold a backtick. */
const FENCE_LINE = /^ {0,3}(?:(`{3,})[^`]*$|(~{3,}))/;

/** Whether `markdown` defines a reference outside its code fences. */
function hasReferenceDefinition(markdown: string): boolean {
  if (!markdown.includes("]:")) return false;
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    const match = FENCE_LINE.exec(line);
    const marker = match?.[1] ?? match?.[2];
    if (fence) {
      // A fence closes on a run of its own character at least as long.
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    } else if (marker) {
      fence = marker;
    } else if (REFERENCE_DEFINITION.test(line)) {
      return true;
    }
  }
  return false;
}
/** Fences drawn by their own components, never through the plain code path. */
const SPECIAL_FENCE_LANGUAGES = new Set(["math", "mermaid", SCENE_FENCE_LANGUAGE, PROOF_COMPARE_FENCE_LANGUAGE]);

/**
 * The code block a markdown tail draws when the whole tail is one fenced code
 * block that has not closed yet: the same text and language the parser hands
 * the `code` component (the body, ending in one line break). Null for anything
 * else, which parses as usual.
 */
export function streamingOpenCodeFence(tail: string): { code: string; language: string } | null {
  const opening = OPEN_CODE_FENCE.exec(tail);
  if (!opening) return null;
  const fence = opening[1]!;
  const info = opening[2]!;
  if (fence[0] === "`" && info.includes("`")) return null;
  const language = info.trim().split(/\s+/)[0] ?? "";
  if (SPECIAL_FENCE_LANGUAGES.has(language)) return null;
  const body = tail.slice(opening[0].length);
  const closing = new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*\\r?$`);
  for (const line of body.split("\n")) {
    if (closing.test(line)) return null;
  }
  return { code: `${body.replace(/\n$/, "")}\n`, language: language || "text" };
}

/** An inline workspace image, on the chat's own machine and lane. */
function ScopedChatInlineMedia({ src, alt, onOpen }: { src: string; alt: string; onOpen: (path: string) => void }) {
  const scope = useChatRuntimeScope();
  return <ChatInlineMedia src={src} alt={alt} pin={scope.pin} laneId={scope.laneId} onOpen={onOpen} />;
}

/** A `markdown` / `md` fence, which a settled reply can show rendered. */
const MARKDOWN_FENCE_LANGUAGE = /^(?:markdown|md)$/i;

/**
 * A Markdown fence in an agent reply, with a Code / Preview toggle. It opens
 * as code and stays code while its turn streams: half a document previews as
 * the wrong one. Copy always copies the fence's source, in either view.
 *
 * The preview renders through `MarkdownBlock` with fence previews off, so a
 * Markdown fence inside the preview is drawn as code and nesting stops at one
 * level.
 */
function MarkdownFenceBlock({
  code,
  streaming,
  onOpenWorkspacePath,
}: {
  code: string;
  streaming: boolean;
  onOpenWorkspacePath?: (path: string | WorkspacePathLocation) => void;
}) {
  const [preview, setPreview] = useState(false);
  const rendered = preview && !streaming;
  const source = code.replace(/\n$/, "");
  const label = rendered ? "Show Markdown source" : "Show rendered Markdown";
  return (
    <div className="my-3" data-markdown-fence="">
      <div
        className="flex h-6 items-center justify-between gap-2 ps-1"
        // Controls, not reply text: a thread comment's quote must not read "Preview".
        data-thread-comment-ignore=""
      >
        <span className="font-mono text-[10px] text-(color:--chat-ink)/45">markdown</span>
        {streaming ? null : (
          <button
            type="button"
            className={CODE_BLOCK_ACTION_BUTTON_CLASS}
            style={CODE_BLOCK_ACTION_BUTTON_STYLE}
            onClick={() => setPreview((value) => !value)}
            aria-pressed={rendered}
            aria-label={label}
            title={label}
          >
            {rendered ? <Code size={10} weight="regular" /> : <Eye size={10} weight="regular" />}
            <span>{rendered ? "Code" : "Preview"}</span>
          </button>
        )}
      </div>
      {rendered ? (
        <MarkdownFencePreview source={source} onOpenWorkspacePath={onOpenWorkspacePath} />
      ) : (
        // The fence's own row carries the gap above; the code block keeps the one below.
        <div className="[&>div]:mt-1 [&>div]:mb-0">
          <HighlightedCode code={code} language="markdown" />
        </div>
      )}
    </div>
  );
}

function MarkdownFencePreview({
  source,
  onOpenWorkspacePath,
}: {
  source: string;
  onOpenWorkspacePath?: (path: string | WorkspacePathLocation) => void;
}) {
  const { copy, copied } = useCopyToClipboard();
  return (
    <div
      data-markdown-fence-preview=""
      className="group/code relative mt-1 rounded-[10px] border border-[color:var(--chat-code-border)] px-4 py-3"
    >
      <button
        type="button"
        data-thread-comment-ignore=""
        className={`${CODE_BLOCK_ACTION_BUTTON_CLASS} absolute right-2 top-2 z-10 opacity-0 group-hover/code:opacity-100 group-focus-within/code:opacity-100 [@media(hover:none)]:opacity-100`}
        style={CODE_BLOCK_ACTION_BUTTON_STYLE}
        onClick={() => {
          void copy(source).then((ok) => {
            if (ok) return;
            showToast({
              tone: "error",
              title: "Couldn't copy the Markdown",
              message: "The clipboard didn't take it. Click the window and try again.",
              report: { surface: "chat_markdown_fence_copy", code: "chat_markdown_fence_copy_failed" },
            });
          });
        }}
        title={copied ? "Copied" : "Copy code"}
        aria-label={copied ? "Copied" : "Copy code"}
      >
        {copied ? <Checks size={10} weight="bold" /> : <CopySimple size={10} weight="regular" />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      <MarkdownBlock markdown={source} onOpenWorkspacePath={onOpenWorkspacePath} markdownFencePreview={false} />
    </div>
  );
}

const MarkdownBody = React.memo(function MarkdownBody({
  markdown,
  components,
  remarkPlugins,
}: {
  markdown: string;
  components: MarkdownComponents;
  remarkPlugins: React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"];
}) {
  if (markdown.length === 0) return null;
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      urlTransform={chatMarkdownUrlTransform}
      components={components}
    >
      {markdown}
    </ReactMarkdown>
  );
});

/** One settled piece of a streaming reply: rewritten and parsed when it settles, then memoized. */
const SettledMarkdownSegment = React.memo(function SettledMarkdownSegment({
  markdown,
  components,
  remarkPlugins,
}: {
  markdown: string;
  components: MarkdownComponents;
  remarkPlugins: React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"];
}) {
  const mathMarkdown = useMemo(() => normalizeMathDelimiters(keepWindowsPathBackslashes(markdown)), [markdown]);
  return <MarkdownBody markdown={mathMarkdown} components={components} remarkPlugins={remarkPlugins} />;
});

export const MarkdownBlock = React.memo(function MarkdownBlock({
  markdown,
  settledSegments,
  tailMarkdown,
  onOpenWorkspacePath,
  sceneScopeKey,
  sceneLive,
  runnableCode = false,
  markdownFencePreview = true,
  tone,
}: {
  markdown: string;
  /**
   * `markdown` cut into pieces that each parse on their own (a paced row's
   * settled blocks, `useSplitRevealed`). When given, each piece renders as its
   * own memoized body, so a newly settled block parses alone instead of the
   * whole reply again.
   */
  settledSegments?: readonly string[];
  /**
   * Growing tail of a paced reveal, rendered as a second body in the same
   * prose flow. Absent on every settled row — which then renders exactly one
   * body, identical to the pre-pacing output.
   */
  tailMarkdown?: string;
  onOpenWorkspacePath?: (path: string | WorkspacePathLocation) => void;
  /**
   * What names the ROW a scene in this body belongs to, on disk.
   *
   * Not the render key: a scene's still is a file in the project, looked up
   * again on every reopen, and the render key moves when the transcript is
   * rebuilt from a different window of events. See `sceneRowIdentity`.
   *
   * Absent means this body's scenes leave no picture behind — the honest answer
   * for a caller with no row identity.
   */
  sceneScopeKey?: string;
  /**
   * True while the turn that produced this body is still streaming. A scene
   * runs only while its own turn is live; afterwards it is snapshotted so
   * scrollback never re-executes generated code.
   */
  sceneLive?: boolean;
  /**
   * The body of a settled assistant reply: its shell code blocks may offer
   * Run (`ChatCodeBlockRun`). Off for everything else, including a reply
   * whose turn is still streaming.
   */
  runnableCode?: boolean;
  /**
   * Offer a Code / Preview toggle on `markdown` / `md` fences (agent replies;
   * never a user's own message or reasoning). The preview turns it off for
   * the body it renders, so previews never nest.
   */
  markdownFencePreview?: boolean;
  /**
   * `thought`: reasoning text (Thought rows, the live thinking block). Smaller
   * and muted, and a thematic break draws as a paragraph gap rather than a
   * rule: reasoning fragments are joined with `---`
   * (`mergeReasoningTextFragments`), and a full-width rule between each one
   * read as a divider instead of one continuous thought.
   *
   * `bubble`: a markdown brief inside the user's message bubble. Always the
   * neutral white palette (the bubble is the accent colour), body-sized.
   */
  tone?: "thought" | "bubble";
}) {
  const thought = tone === "thought";
  const bubble = tone === "bubble";
  const previewMarkdownFences = markdownFencePreview && !thought && !bubble;
  // This component knows both halves of "still arriving", so it answers the
  // question once instead of handing the frame two flags to combine. Fence
  // state is read over the WHOLE body — settled prose plus the growing tail —
  // so a fence that opens in one and closes in the other is read as one fence.
  // Every scene in the body is held while the last one is open; a message with
  // two scenes mounts both a tick later rather than mounting one against a
  // document that is still arriving.
  //
  // The settled half keeps its identity between reveal frames, so its scan is
  // memoized. When it ends on a line break with no fence open, the open fence
  // of the whole body is the tail's alone, and a frame reads only the tail
  // rather than the whole reply.
  const settledOpenFence = useMemo(() => (sceneLive ? openFence(markdown) : null), [markdown, sceneLive]);
  const openTail = !sceneLive
    ? null
    : !tailMarkdown
      ? settledOpenFence
      : settledOpenFence === null && (markdown.length === 0 || markdown.endsWith("\n"))
        ? openFence(tailMarkdown)
        : openFence(`${markdown}${tailMarkdown}`);
  const sceneStreaming = openTail?.language === SCENE_FENCE_LANGUAGE;
  // The reader's message that followed this row, when its scene was answered.
  const sceneAnswers = useContext(SceneAnswerContext);
  const sceneAnswer = (sceneScopeKey && sceneAnswers?.get(sceneScopeKey)) || null;
  // A mermaid fence still arriving is shown as its source: half a diagram
  // either fails to parse or draws the wrong graph. Only that fence holds;
  // the diagrams above it, already closed, stay drawn.
  const streamingMermaidBody = openTail?.language === "mermaid" ? openTail.body.trimEnd() : null;
  const chromeTint = useChatChromeTint();
  const neu = bubble || chromeTint === "neutral";
  const openWorkspacePath = useCallback((path: WorkspacePathLocation) => {
    onOpenWorkspacePath?.(path);
  }, [onOpenWorkspacePath]);
  // A `localhost` link in this reply means the chat's machine.
  const runtimePin = useChatRuntimeScope().pin;
  // The map below must not depend on the chat's scope. Its entries are
  // component types, so a new map remounts every element of the body; a chat
  // switch settles the lane one render after the rows mount, and that remounted
  // every reply it had just drawn. A link reads the pin when clicked, an inline
  // image reads the scope itself (`ScopedChatInlineMedia`).
  const runtimePinRef = useRef(runtimePin);
  runtimePinRef.current = runtimePin;
  // A scout's transcript: a PR link opens its project's PRs tab, and on the
  // Scouts tab (no browser pane there) a page opens in the system browser.
  const scoutTranscript = useContext(ChipPrOpensInProjectContext);
  const onScoutsTab = useChatPaneScope()?.kind === "bot";
  const scoutLinksRef = useRef({ scout: scoutTranscript, onScoutsTab });
  scoutLinksRef.current = { scout: scoutTranscript, onScoutsTab };
  // Right-click on a link: copy it, or send it to a browser of your choosing.
  const { onContextMenu: onLinkContextMenu, menu: linkContextMenu } = useChatLinkContextMenu(runtimePin);
  // Lanes, chats, models and the rest that this reply names. The lookup only
  // changes identity when an id or name changes, so settled bodies stay memoized.
  const entityLookup = useThreadEntityLookup();
  const remarkPlugins = useMemo(
    // Single-dollar math stays off: `normalizeMathDelimiters` decides which `$`
    // are math (money is not) and rewrites those to `$$`.
    () => [remarkCachedParse, remarkGfm, remarkBareLinkSuffix, remarkBareAdeLinks, [remarkMath, { singleDollarTextMath: false }], [remarkThreadEntities, { lookup: entityLookup, filePathOf: workspaceFilePathOf }]] as React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"],
    [entityLookup],
  );
  // The growing tail is new text on every reveal frame and is never read
  // again, so it stays out of the parse cache: stored, it cost a tree clone
  // per frame, and a few seconds of streaming pushed every other chat's
  // settled trees out.
  const tailRemarkPlugins = useMemo(
    () => remarkPlugins?.filter((plugin) => plugin !== remarkCachedParse),
    [remarkPlugins],
  );

  // A reference definition (`[docs]: https://…`) serves the whole document, but
  // each piece parses alone, so a link and its definition in different pieces
  // would stay unlinked until the reply finished. A reply that defines one
  // parses its settled text as one body, as it did before the pieces.
  const pieces = useMemo(
    () => (settledSegments && !hasReferenceDefinition(markdown) ? settledSegments : undefined),
    [markdown, settledSegments],
  );
  // Memoized per body, so the settled half is rewritten once, not per tick.
  const mathMarkdown = useMemo(() => (pieces ? "" : normalizeMathDelimiters(keepWindowsPathBackslashes(markdown))), [markdown, pieces]);
  const mathTail = useMemo(() => (tailMarkdown ? normalizeMathDelimiters(keepWindowsPathBackslashes(tailMarkdown)) : tailMarkdown), [tailMarkdown]);
  // A tail that is one code fence still open draws the code block the parser
  // would, without parsing it on every reveal frame (a 300-line fence costs
  // about 1 ms a frame to parse).
  const openFenceTail = useMemo(() => (tailMarkdown ? streamingOpenCodeFence(tailMarkdown) : null), [tailMarkdown]);

  const components: MarkdownComponents = useMemo(() => ({
    // The `prose-hr:` classes below never applied (no typography plugin), so a
    // divider sat flush against the text above and below it, drawn in full
    // text colour. It gets its room and a faint rule here.
    hr: thought
      ? () => <div aria-hidden data-thought-fragment-gap="" className="h-[0.6lh]" />
      : () => <hr className="my-5 border-0 border-t border-(color:--chat-ink)/[0.1]" />,
    p: ({ children, node }) => (
      paragraphHasProofCitation(node as MarkdownNode | undefined)
        ? <div data-proof-citation-paragraph="" className="my-3">{children}</div>
        : <p dir="auto">{children}</p>
    ),
    img: ({ src, alt }) => {
      const artifactId = parseProofCitationUrl(typeof src === "string" ? src : null);
      if (artifactId) return <ProofCitationFigure artifactId={artifactId} caption={alt ?? null} />;
      const href = typeof src === "string" ? src : "";
      const localPath = resolveWorkspacePathFromHref(href);
      if (localPath && !/^(?:https?:|data:)/i.test(href)) {
        return (
          <ScopedChatInlineMedia
            src={href}
            alt={alt ?? ""}
            onOpen={() => openWorkspacePath(localPath)}
          />
        );
      }
      return <img src={typeof src === "string" ? src : undefined} alt={alt ?? ""} />;
    },
    // Sized from the chat font, not the root font, and spaced here rather than
    // by `prose-headings:*`: a section heading must read as one at every chat
    // font size, and must never sit flush against the paragraph above it.
    h1: ({ children }) => (
      <h1 dir="auto" className="mb-2.5 mt-7 font-sans text-[length:calc(var(--chat-font-size)*17/14)] font-semibold leading-snug tracking-[-0.015em] first:mt-0">{children}</h1>
    ),
    h2: ({ children }) => (
      <h2 dir="auto" className="mb-2 mt-6 font-sans text-[length:calc(var(--chat-font-size)*15.5/14)] font-semibold leading-snug tracking-[-0.012em] first:mt-0">{children}</h2>
    ),
    h3: ({ children }) => (
      <h3 dir="auto" className="mb-1.5 mt-5 font-sans text-[length:calc(var(--chat-font-size)*14.5/14)] font-semibold leading-snug first:mt-0">{children}</h3>
    ),
    h4: ({ children }) => (
      <h4 dir="auto" className="mb-1.5 mt-4 font-sans text-[length:calc(var(--chat-font-size)*13.5/14)] font-semibold leading-snug first:mt-0">{children}</h4>
    ),
    ul: ({ children }) => <ul className={`my-3 list-disc space-y-1.5 ps-5 ${RTL_FOLLOWS_FIRST_BLOCK_CLASS}`}>{children}</ul>,
    ol: ({ children }) => <ol className={`my-3 list-decimal space-y-1.5 ps-5 ${RTL_FOLLOWS_FIRST_BLOCK_CLASS}`}>{children}</ol>,
    li: ({ children }) => (
      <li dir="auto" className={neu ? "ps-1 text-(color:--chat-ink)/86" : "ps-1 text-fg/88"}>{children}</li>
    ),
    blockquote: ({ children }) => (
      <blockquote
        className={cn(
          neu ? "border-s-2 border-(color:--chat-ink)/20 ps-4 italic text-(color:--chat-ink)/74" : "border-s-2 border-(color:--chat-ink)/20 ps-4 italic text-fg/72",
          RTL_FOLLOWS_FIRST_BLOCK_CLASS,
        )}
      >
        {children}
      </blockquote>
    ),
    table: ({ children }) => (
      <MarkdownTableFrame
        className="my-4"
        scrollClassName="chat-table-scroll overflow-x-auto rounded-xl border border-(color:--chat-ink)/[0.06] bg-(color:--chat-table-bg) shadow-[inset_0_1px_0_rgba(255,255,255,0.02)]"
      >
        <table className={`${RTL_TABLE_FOLLOWS_FIRST_CELL_CLASS} min-w-full border-separate border-spacing-0 text-[length:calc(var(--chat-font-size)*12/14)]`}>{children}</table>
      </MarkdownTableFrame>
    ),
    thead: ({ children, node: _, ...props }) => <thead className="bg-(color:--chat-ink)/[0.04]" {...props}>{children}</thead>,
    tbody: ({ children, node: _, ...props }) => <tbody {...props}>{children}</tbody>,
    tr: ({ children, node: _, ...props }) => <tr className="align-top" {...props}>{children}</tr>,
    th: ({ children, node: _, ...props }) => (
      <th
        dir="auto"
        className={
          neu
            ? "break-words border-b border-(color:--chat-ink)/[0.06] px-3 py-2 text-start font-medium text-(color:--chat-ink)/88 first:rounded-ss-xl last:rounded-se-xl"
            : "break-words border-b border-(color:--chat-ink)/[0.06] px-3 py-2 text-start font-medium text-fg/82 first:rounded-ss-xl last:rounded-se-xl"
        }
        {...props}
      >
        {children}
      </th>
    ),
    td: ({ children, node: _, ...props }) => (
      <td
        dir="auto"
        className={
          neu
            ? "break-words border-b border-(color:--chat-ink)/[0.05] px-3 py-2 align-top text-(color:--chat-ink)/82 last:border-e-0"
            : "break-words border-b border-(color:--chat-ink)/[0.05] px-3 py-2 align-top text-fg/76 last:border-e-0"
        }
        {...props}
      >
        {children}
      </td>
    ),
    pre: ({ children }) => (
      <>{children}</>
    ),
    code: ({ className, children }) => {
      const text = String(children ?? "");
      // remark-math hands formulas over as code with these classes.
      const classes = typeof className === "string" ? className.split(/\s+/) : [];
      if (classes.includes("language-math")) {
        return <MathFormula tex={text} display={classes.includes("math-display")} />;
      }
      const isBlock = /\n/.test(text) || (typeof className === "string" && className.length > 0);
      const workspacePath = !isBlock ? parseWorkspacePathLocation(text) : null;
      const pathIsClickable = Boolean(workspacePath && looksLikeWorkspacePath(text));
      const language = typeof className === "string"
        ? (className.match(/language-([^\s]+)/)?.[1] ?? "text")
        : "text";
      if (isBlock && language === PROOF_COMPARE_FENCE_LANGUAGE) {
        const block = parseProofCompareBlock(text);
        // A block that names no pair renders as the code it is.
        if (block) return <ProofCompareFigure block={block} />;
      }
      // Scenes are not gated on a render context: any agent may draw, and the
      // sandbox rather than the caller is what makes that safe.
      if (isBlock && language === SCENE_FENCE_LANGUAGE) {
        // Per FENCE, not per row: two scenes in one message are two pictures,
        // and a shared key made them overwrite each other's still.
        return (
          <SceneFrame
            source={text}
            scopeKey={sceneScopeKey ? sceneScopeKeyFor(sceneScopeKey, text) : null}
            answeredText={sceneAnswer}
            live={sceneLive}
            streaming={sceneStreaming}
          />
        );
      }
      // Replies draw their diagrams; a fence in the user's own message stays the
      // source they wrote (and a diagram has no background that suits the
      // accent bubble). Tool calls render elsewhere and are untouched.
      if (isBlock && language === "mermaid" && !bubble && text.trimEnd() !== streamingMermaidBody) {
        return (
          <MermaidDiagram
            source={text}
            variant="chat"
            renderCode={(code) => <HighlightedCode code={code} language="mermaid" />}
          />
        );
      }
      if (isBlock && previewMarkdownFences && MARKDOWN_FENCE_LANGUAGE.test(language)) {
        return <MarkdownFenceBlock code={text} streaming={Boolean(sceneLive)} onOpenWorkspacePath={onOpenWorkspacePath} />;
      }
      return isBlock ? (
        <HighlightedCode code={text} language={language} runnable={runnableCode && !sceneLive && !bubble && !thought} />
      ) : pathIsClickable ? (
        <WorkspacePathLink code neutral={neu} onOpen={() => openWorkspacePath(workspacePath!)}>
          {children}
        </WorkspacePathLink>
      ) : (
        <code
          // Isolated, so an identifier inside a right-to-left sentence keeps
          // its own order and does not reorder the words around it.
          dir="auto"
          className={
            neu
              // Wrap at the token, not inside it: `break-all` split identifiers
              // mid-word ("technic|alDetail"). `anywhere` breaks only a token
              // too long for a line of its own.
              ? "whitespace-normal [overflow-wrap:anywhere] rounded-md border border-(color:--chat-ink)/[0.1] bg-(color:--chat-inline-code-bg) px-1.5 py-0.5 font-mono text-[length:calc(var(--chat-font-size)*11/14)] text-(color:--chat-ink)/90"
              : "whitespace-normal [overflow-wrap:anywhere] rounded-md border border-(color:--chat-ink)/[0.08] bg-(color:--chat-inline-code-bg) px-1.5 py-0.5 font-mono text-[length:calc(var(--chat-font-size)*11/14)] text-fg/90 [[data-theme=light]_&]:text-fg"
          }
        >
          {children}
        </code>
      );
    },
    [THREAD_ENTITY_TAG]: ({ node, children }: { node?: unknown; children?: React.ReactNode }) => (
      <ThreadEntityNode
        node={node}
        fallback={children}
        renderFileLine={(entity) => (
          <WorkspacePathLink
            code
            lineRef
            neutral={neu}
            title={`Open ${entity.path.split("/").pop() ?? entity.path} at line ${entity.line}`}
            onOpen={() => openWorkspacePath({ path: entity.path, startLine: entity.line })}
          >
            {entity.raw}
          </WorkspacePathLink>
        )}
      />
    ),
    a: ({ children, href }) => {
      // An `ade://` link is a typed pointer (a lane, a PR, a chat). Draw it as
      // the same chip the composer and the sent bubble use.
      const deeplink = typeof href === "string" ? parseDeeplink(href) : null;
      if (deeplink?.ok && typeof href === "string") {
        // A setting or page this build does not know stays the agent's words,
        // not a chip that points nowhere.
        if (!isKnownDeeplinkTarget(deeplink.target)) return <span>{children}</span>;
        return <TranscriptChip chip={chipFromDeeplinkTarget(href, deeplink.target)} />;
      }
      const workspacePath = resolveWorkspacePathFromHref(href);
      if (workspacePath) {
        return (
          <WorkspacePathLink code={false} neutral={neu} onOpen={() => openWorkspacePath(workspacePath)}>
            {children}
          </WorkspacePathLink>
        );
      }
      // A path that is not one of the workspace's (`~/x`, `../x`, a shortened
      // `/tmp/.../out.txt`) is not a site: the browser would make one of it.
      // A bare host (`example.com`, `localhost:3000`) still opens.
      if (typeof href === "string" && !isExternalHref(href) && isPathShapedHref(href)) {
        return <span>{children}</span>;
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            event.preventDefault();
            if (scoutLinksRef.current.scout && typeof href === "string") {
              openScoutTranscriptLink(href, { onScoutsTab: scoutLinksRef.current.onScoutsTab, runtimePin: runtimePinRef.current });
              return;
            }
            openUrlInAdeBrowser(href, { runtimePin: runtimePinRef.current });
          }}
          onContextMenu={(event) => onLinkContextMenu(event, href)}
          className={
            neu
              ? "text-(color:--chat-ink)/85 underline decoration-(color:--chat-ink)/28 underline-offset-2 transition-colors hover:text-(color:--chat-ink) hover:decoration-(color:--chat-ink)/45"
              : "text-accent underline decoration-accent/30 underline-offset-2 transition-colors hover:text-accent/80 hover:decoration-accent/50"
          }
        >
          {children}
        </a>
      );
    },
  }), [sceneScopeKey, sceneAnswer, neu, openWorkspacePath, sceneLive, sceneStreaming, streamingMermaidBody, bubble, thought, onLinkContextMenu, runnableCode, previewMarkdownFences, onOpenWorkspacePath]);

  return (
    <div
      className={cn(
        "ade-prose-themed min-w-0 max-w-full break-words",
        thought
          ? "ade-thought-text text-[length:calc(var(--chat-font-size)*12/14)] leading-[1.65]"
          : bubble
            ? "ade-bubble-prose text-[length:var(--chat-font-size)] leading-[1.7]"
            : "text-[length:calc(var(--chat-font-size)*13/14)] leading-[1.8]",
        neu
          ? "text-(color:--chat-ink)/92 prose-headings:text-(color:--chat-ink)/95 prose-p:text-(color:--chat-ink)/88 prose-li:text-(color:--chat-ink)/86 prose-strong:text-(color:--chat-ink) prose-blockquote:text-(color:--chat-ink)/76"
          : "text-fg/96 prose-headings:text-fg prose-p:text-fg/88 prose-li:text-fg/86 prose-strong:text-fg prose-blockquote:text-fg/76",
        "prose-headings:mb-3 prose-headings:mt-6 prose-headings:font-sans prose-headings:font-semibold prose-headings:tracking-tight",
        "prose-p:my-3 prose-p:break-words prose-ul:my-3 prose-ul:ps-5 prose-ol:my-3 prose-ol:ps-5 prose-li:my-1.5 prose-li:break-words prose-li:ps-1",
        "prose-blockquote:border-s-2 prose-blockquote:border-s-(color:--chat-ink)/20 prose-blockquote:ps-4 prose-hr:my-5 prose-hr:border-(color:--chat-ink)/[0.08]",
      )}
    >
      {pieces
        // Keyed by position: pieces are only ever appended. They skip the parse
        // cache like the tail: each mounts once, and a long reply's pieces
        // would push other chats' trees out of it.
        ? pieces.map((segment, index) => (
          <SettledMarkdownSegment key={index} markdown={segment} components={components} remarkPlugins={tailRemarkPlugins} />
        ))
        : <MarkdownBody markdown={mathMarkdown} components={components} remarkPlugins={remarkPlugins} />}
      {openFenceTail
        ? <HighlightedCode code={openFenceTail.code} language={openFenceTail.language} />
        : mathTail ? <MarkdownBody markdown={mathTail} components={components} remarkPlugins={tailRemarkPlugins} /> : null}
      {linkContextMenu}
    </div>
  );
});
