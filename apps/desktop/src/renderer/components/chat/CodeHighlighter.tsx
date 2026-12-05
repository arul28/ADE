import React, { Suspense, useEffect, useMemo, useState, useRef, type CSSProperties } from "react";
import { CopySimple, Checks } from "@phosphor-icons/react";
import { useAppStore, type CodeBlockCopyButtonPosition } from "../../state/appStore";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { codeThemeFingerprint, shikiThemeData, shikiThemeName, usesStockChatCodeColors, type ShikiThemeData } from "../../theme/codeTheme";
import { useActiveResolvedTheme } from "../../theme/useActiveTheme";
import type { Element as HastElement, Root as HastRoot } from "hast";
import type { BundledLanguage, GrammarState as ShikiGrammarState } from "shiki";
import { captureError } from "../../../shared/sentry/capture";
import { LRUCache } from "./lruCache";
import { ShellCodeBlockRunButton, ShellCodeBlockRunStatus, shellBlockHasRun } from "./ChatCodeBlockRun";
import { shellBlockDialect } from "./shellCodeBlockRun";
import { CODE_BLOCK_ACTION_BUTTON_CLASS, CODE_BLOCK_ACTION_BUTTON_STYLE } from "./codeBlockActionButton";

/* ── LRU cache for highlighted HTML ── */

const highlightCache = new LRUCache<string, string>(300);

/* ── Shiki highlighter (lazy singleton) ── */

const SUPPORTED_LANGUAGES: readonly BundledLanguage[] = [
  "typescript", "javascript", "jsx", "tsx", "python", "rust", "go",
  "java", "bash", "shell", "json", "yaml", "html", "css", "sql",
  "markdown", "diff", "c", "cpp", "ruby", "php", "swift", "kotlin",
];

const THEME = "github-dark-dimmed";

type ShikiHighlighter = {
  codeToHtml(code: string, options: { lang: string; theme: string }): string;
  codeToHast(code: string, options: { lang: string; theme: string; grammarState?: ShikiGrammarState }): HastRoot;
  getLastGrammarState(element: HastRoot): ShikiGrammarState | undefined;
  loadTheme(theme: ShikiThemeData): Promise<void>;
  loadLanguage(...langs: BundledLanguage[]): Promise<void>;
  /** Shiki's serializer, carried with the highlighter that produced the trees. */
  hastToHtml(node: HastRoot | HastElement): string;
};

/**
 * The colours a block is highlighted with. Stock dark keeps Shiki's
 * `github-dark-dimmed`; every other theme (stock light included: the dark
 * token colours vanish on its light code box) brings its own, keyed by a string
 * that changes whenever its syntax colours do so a cached block never outlives
 * an edit to the theme.
 */
type CodeTheme = { key: string; data: ShikiThemeData | null };

const STOCK_CODE_THEME: CodeTheme = { key: "stock", data: null };
const codeThemeCache = new LRUCache<string, CodeTheme>(32);

const loadedThemeNames = new Set<string>();

let highlighterPromise: Promise<ShikiHighlighter> | null = null;

/**
 * The highlighter starts with no grammar, and each language's grammar loads
 * the first time a block asks for it. Compiling all of `SUPPORTED_LANGUAGES`
 * up front was a 60-70 ms task at the first code block of a reply, inside the
 * stream.
 */
const languageLoads = new Map<string, Promise<void>>();

function isSupportedLanguage(language: string): language is BundledLanguage {
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(language);
}

function ensureLanguage(highlighter: ShikiHighlighter, lang: BundledLanguage): Promise<void> {
  let load = languageLoads.get(lang);
  if (!load) {
    load = highlighter.loadLanguage(lang).catch((error: unknown) => {
      // The next block tries again; the block shows as plain code meanwhile.
      languageLoads.delete(lang);
      captureError(error, { fingerprint: ["code-highlighter", "grammar-load"], tags: { lang }, level: "warning", handled: true });
      throw error;
    });
    languageLoads.set(lang, load);
  }
  return load;
}

function getHighlighter(): Promise<ShikiHighlighter> {
  if (!highlighterPromise) {
    highlighterPromise = import("shiki").then(async (shiki) => {
      const highlighter = await shiki.createHighlighter({
        themes: [THEME],
        langs: [],
        engine: shiki.createJavaScriptRegexEngine(),
      });
      return Object.assign(highlighter, { hastToHtml: shiki.hastToHtml });
    }).catch((error) => {
      highlighterPromise = null;
      throw error;
    });
  }
  return highlighterPromise;
}

/* ── Incremental highlighting for a growing block ── */

/*
 * A streaming code block re-renders with a longer string every frame, and
 * highlighting each string from scratch re-tokenizes every earlier line: a
 * block costs O(lines²) over its stream. TextMate tokenization runs line by line
 * with a carried rule stack, so the HTML of the complete lines and the grammar
 * state after them can be kept, and only the new lines tokenized. The output is
 * byte-identical to `codeToHtml` (checked frame by frame across languages);
 * CRLF text and plain text take the whole-block path.
 */
type StreamingHighlight = {
  lang: string;
  themeName: string;
  /** The complete lines already tokenized, each ending in "\n". */
  settled: string;
  /** Pre-joined HTML of all settled lines so each streamed token appends in O(1). */
  settledHtml: string;
  state: ShikiGrammarState | undefined;
};

const MAX_STREAMING_HIGHLIGHTS = 4;
const streamingHighlights: StreamingHighlight[] = [];

function findCodeElement(root: HastRoot): HastElement | null {
  const pre = root.children.find((node): node is HastElement => node.type === "element" && node.tagName === "pre");
  const code = pre?.children.find((node): node is HastElement => node.type === "element" && node.tagName === "code");
  return code ?? null;
}

function lineElements(root: HastRoot): HastElement[] | null {
  const code = findCodeElement(root);
  return code ? code.children.filter((node): node is HastElement => node.type === "element") : null;
}

function renderHighlightedHtml(highlighter: ShikiHighlighter, code: string, lang: string, themeName: string): string {
  if (lang !== "text" && !code.includes("\r")) {
    try {
      const html = renderIncrementally(highlighter, code, lang, themeName);
      if (html !== null) return html;
    } catch {
      // Incremental output is only a faster route to the same HTML; start over.
      streamingHighlights.length = 0;
    }
  }
  return highlighter.codeToHtml(code, { lang, theme: themeName });
}

/** The same HTML as `codeToHtml`, or null when Shiki's tree is not the expected shape. */
function renderIncrementally(highlighter: ShikiHighlighter, code: string, lang: string, themeName: string): string | null {
  const lastNewline = code.lastIndexOf("\n");
  const settled = code.slice(0, lastNewline + 1);
  const tail = code.slice(lastNewline + 1);

  let base: StreamingHighlight | null = null;
  for (const entry of streamingHighlights) {
    if (entry.lang !== lang || entry.themeName !== themeName || !settled.startsWith(entry.settled)) continue;
    if (!base || entry.settled.length > base.settled.length) base = entry;
  }

  let settledHtml = base?.settledHtml ?? "";
  let state = base?.state;
  const fresh = settled.slice(base?.settled.length ?? 0);
  if (fresh) {
    const hast = highlighter.codeToHast(fresh.slice(0, -1), { lang, theme: themeName, grammarState: state });
    const lines = lineElements(hast);
    if (!lines) return null;
    state = highlighter.getLastGrammarState(hast);
    const freshHtml = lines.map((line) => highlighter.hastToHtml(line)).join("\n");
    settledHtml = settledHtml ? `${settledHtml}\n${freshHtml}` : freshHtml;
  }

  if (base) streamingHighlights.splice(streamingHighlights.indexOf(base), 1);
  streamingHighlights.push({ lang, themeName, settled, settledHtml, state });
  if (streamingHighlights.length > MAX_STREAMING_HIGHLIGHTS) streamingHighlights.shift();

  const tailHast = highlighter.codeToHast(tail, { lang, theme: themeName, grammarState: state });
  const tailLine = lineElements(tailHast)?.[0];
  const codeElement = findCodeElement(tailHast);
  if (!tailLine || !codeElement) return null;
  // The <pre>/<code> wrapper carries the theme colours; serialize it empty and
  // splice the lines in where its children go.
  const tailLineHtml = highlighter.hastToHtml(tailLine);
  codeElement.children = [];
  const shell = highlighter.hastToHtml(tailHast);
  const closeAt = shell.lastIndexOf("</code>");
  if (closeAt < 0) return null;
  const bodyHtml = settledHtml ? `${settledHtml}\n${tailLineHtml}` : tailLineHtml;
  return `${shell.slice(0, closeAt)}${bodyHtml}${shell.slice(closeAt)}`;
}

/* ── Highlight function ── */

function highlightCacheKey(code: string, language: string, themeKey: string): string {
  return `${themeKey}::${language}::${code}`;
}

/** Cached highlight for this exact block, if one was produced before; synchronous. */
function readCachedHighlight(code: string, language: string, themeKey: string): string | undefined {
  return highlightCache.get(highlightCacheKey(code, language, themeKey));
}

async function highlightCode(code: string, language: string, codeTheme: CodeTheme): Promise<string> {
  const cacheKey = highlightCacheKey(code, language, codeTheme.key);
  const cached = highlightCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let highlighter: ShikiHighlighter;
  try {
    highlighter = await getHighlighter();
  } catch {
    highlightCache.set(cacheKey, "");
    return "";
  }
  const lang = isSupportedLanguage(language) ? language : "text";
  if (lang !== "text") {
    try {
      await ensureLanguage(highlighter, lang);
    } catch {
      highlightCache.set(cacheKey, "");
      return "";
    }
  }

  let themeName = THEME;
  if (codeTheme.data) {
    themeName = codeTheme.data.name;
    if (!loadedThemeNames.has(themeName)) {
      try {
        await highlighter.loadTheme(codeTheme.data);
        loadedThemeNames.add(themeName);
      } catch {
        highlightCache.set(cacheKey, "");
        return "";
      }
    }
  }

  let html: string;
  try {
    html = renderHighlightedHtml(highlighter, code, lang, themeName);
  } catch {
    // If highlighting fails for the language, render as plain text
    html = "";
  }

  if (html) {
    highlightCache.set(cacheKey, html);
  }
  return html;
}

/* ── Diff preview (inline, for language-diff blocks) ── */

function DiffCodeBlock({ code }: { code: string }) {
  const lines = code.split(/\r?\n/);
  return (
    <div className="overflow-x-auto whitespace-pre font-mono text-[11px] leading-[1.6] text-[var(--chat-code-fg,var(--chat-code-fg-light))]">
      {lines.map((line, index) => {
        let style: CSSProperties = { color: "var(--chat-code-fg-light, color-mix(in srgb, var(--chat-code-fg) 70%, transparent))" };
        if (line.startsWith("+")) {
          style = {
            color: "var(--chat-code-fg-light, var(--color-diff-add))",
            background: "color-mix(in srgb, var(--color-diff-add) 8%, transparent)",
          };
        } else if (line.startsWith("-")) {
          style = {
            color: "var(--chat-code-fg-light, var(--color-diff-del))",
            background: "color-mix(in srgb, var(--color-diff-del) 8%, transparent)",
          };
        } else if (line.startsWith("@@")) {
          style = { color: "var(--chat-code-fg-light, color-mix(in srgb, var(--color-accent) 70%, transparent))" };
        }
        return (
          <div key={`${index}:${line}`} className="px-1 -mx-1" style={style}>
            {line}
          </div>
        );
      })}
    </div>
  );
}

/* ── Copy button ── */

/**
 * The block's controls: Copy, and Run when the block is a runnable shell
 * block (`leading`, drawn before Copy). Run mounts when the block takes focus,
 * which for a keyboard is Copy, so it sits after Copy in the DOM (forward Tab
 * reaches it) and before it on screen.
 */
function CodeCopyButton({ code, position, leading }: { code: string; position: CodeBlockCopyButtonPosition; leading?: React.ReactNode }) {
  const { copy, copied } = useCopyToClipboard();

  // "auto" wraps the button in a sticky row so it tracks the transcript scroll; top/bottom stay absolute.
  if (position === "auto") {
    return (
      <div
        className="pointer-events-none sticky top-2 z-10 flex justify-end gap-1 pr-2"
        // Controls, not reply text: a thread comment's quote must not read "Copy".
        data-thread-comment-ignore=""
        // -mb keeps the sticky row from pushing the code text down on its first line.
        style={{ marginBottom: -24 }}
      >
        <button
          type="button"
          className={`${CODE_BLOCK_ACTION_BUTTON_CLASS} opacity-0 group-hover/code:opacity-100 group-hover/code:backdrop-blur-sm [@media(hover:none)]:opacity-100`}
          style={CODE_BLOCK_ACTION_BUTTON_STYLE}
          onClick={() => void copy(code)}
          title={copied ? "Copied" : "Copy code"}
          aria-label={copied ? "Copied" : "Copy code"}
        >
          {copied ? <Checks size={10} weight="bold" /> : <CopySimple size={10} weight="regular" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
        {leading ? <div className="order-first flex empty:hidden">{leading}</div> : null}
      </div>
    );
  }

  const posClass = position === "bottom" ? "bottom-2 top-auto" : "top-2";

  const button = (
    <button
      type="button"
      data-thread-comment-ignore=""
      className={`${CODE_BLOCK_ACTION_BUTTON_CLASS} ${leading ? "" : `absolute right-2 z-10 ${posClass} `}opacity-0 group-hover/code:opacity-100 group-hover/code:backdrop-blur-sm [@media(hover:none)]:opacity-100`}
      style={CODE_BLOCK_ACTION_BUTTON_STYLE}
      onClick={() => void copy(code)}
      title={copied ? "Copied" : "Copy code"}
      aria-label={copied ? "Copied" : "Copy code"}
    >
      {copied ? <Checks size={10} weight="bold" /> : <CopySimple size={10} weight="regular" />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
  if (!leading) return button;
  return (
    <div className={`pointer-events-none absolute right-2 z-10 flex gap-1 ${posClass}`} data-thread-comment-ignore="">
      {button}
      <div className="order-first flex empty:hidden">{leading}</div>
    </div>
  );
}

/* ── Error boundary ── */

class CodeErrorBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { fallback: React.ReactNode; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

/* ── Inner highlighted code (async state) ── */

/*
 * The plain fallback and shiki's output lay out identically: both are a <pre>
 * with the same font, size, line height, and wrapping around a <code>. Shiki
 * emits `<pre class="shiki"><code>…</code></pre>`; a bare <pre> would not wrap
 * (and takes the UA monospace size for its line boxes), so swapping the plain
 * block for the highlighted one used to change the block's height after the
 * row had been measured — the transcript moved under the reader. Same box,
 * only the colours change.
 */
const CODE_PRE_CLASS = "m-0 whitespace-pre-wrap break-words bg-transparent p-0 font-mono text-[11px] leading-[1.6]";
const HIGHLIGHTED_PRE_CLASS = [
  "shiki-highlighted",
  "[&_pre]:!m-0 [&_pre]:!p-0 [&_pre]:!bg-transparent [&_pre]:whitespace-pre-wrap [&_pre]:break-words",
  "[&_pre]:font-mono [&_pre]:text-[11px] [&_pre]:leading-[1.6]",
  "[&_code]:!bg-transparent [&_code]:!p-0 [&_code]:font-mono [&_code]:text-[11px] [&_code]:leading-[1.6]",
  "[&_.shiki]:!bg-transparent",
].join(" ");

function HighlightedCodeInner({ code, language, codeTheme }: { code: string; language: string; codeTheme: CodeTheme }) {
  // A cache hit renders highlighted on the first frame: a remounted row (a
  // virtualized row scrolling back in, a reopened chat) must not flash plain
  // code and then re-highlight at a different height.
  const [state, setState] = useState<{ code: string; language: string; themeKey: string; html: string | null }>(() => ({
    code,
    language,
    themeKey: codeTheme.key,
    html: readCachedHighlight(code, language, codeTheme.key) ?? null,
  }));
  const mountedRef = useRef(true);
  // New code (a streaming block growing): take the cached answer synchronously
  // when there is one, else show the new text plain until it highlights. Both
  // render the same box, so the swap never changes the row's height.
  let current = state;
  if (state.code !== code || state.language !== language || state.themeKey !== codeTheme.key) {
    current = { code, language, themeKey: codeTheme.key, html: readCachedHighlight(code, language, codeTheme.key) ?? null };
    setState(current);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (readCachedHighlight(code, language, codeTheme.key) !== undefined) return;
    let cancelled = false;
    void highlightCode(code, language, codeTheme).then((result) => {
      if (cancelled || !mountedRef.current) return;
      setState((previous) => (
        previous.code === code && previous.language === language && previous.themeKey === codeTheme.key
          ? { code, language, themeKey: codeTheme.key, html: result || null }
          : previous
      ));
    });
    return () => { cancelled = true; };
  }, [code, language, codeTheme]);

  if (!current.html) {
    return <PlainCodeFallback code={code} />;
  }

  return (
    <div
      className={HIGHLIGHTED_PRE_CLASS}
      dangerouslySetInnerHTML={{ __html: current.html }}
    />
  );
}

/* ── Plain code fallback ── */

function PlainCodeFallback({ code }: { code: string }) {
  return (
    <pre className={CODE_PRE_CLASS}>
      <code className="font-mono text-[11px] leading-[1.6] text-[var(--chat-code-fg,var(--chat-code-fg-light))]">
        {code}
      </code>
    </pre>
  );
}

/* ── Exported component ── */

export const HighlightedCode = React.memo(function HighlightedCode({
  code,
  language,
  runnable = false,
}: {
  code: string;
  language: string;
  /**
   * A settled block of a chat reply: a shell block may offer Run. The Run
   * control mounts only once the block is pointed at or focused, so an
   * untouched block costs nothing beyond this flag.
   */
  runnable?: boolean;
}) {
  const copyButtonPosition = useAppStore((s) => s.codeBlockCopyButtonPosition);
  const resolvedTheme = useActiveResolvedTheme();
  const codeTheme = useMemo<CodeTheme>(() => {
    if (usesStockChatCodeColors(resolvedTheme)) return STOCK_CODE_THEME;
    // A transcript can mount many code blocks together. Reuse the contrast
    // calculation for the same palette and invalidate it when the theme changes.
    const key = codeThemeFingerprint(resolvedTheme);
    const cached = codeThemeCache.get(key);
    if (cached) return cached;
    const theme = { key, data: { ...shikiThemeData(resolvedTheme), name: shikiThemeName(resolvedTheme) } };
    codeThemeCache.set(key, theme);
    return theme;
  }, [resolvedTheme]);
  const trimmedCode = code.replace(/\n$/, "");
  const isDiff = language === "diff";
  const shellBlock = runnable && shellBlockDialect(language) !== null;
  // A block already run (it scrolled away, or the chat was switched) comes back armed.
  const [runArmed, setRunArmed] = useState(() => shellBlock && shellBlockHasRun(language, trimmedCode));
  const armRun = shellBlock && !runArmed ? () => setRunArmed(true) : undefined;
  const showRun = shellBlock && runArmed;
  // `overflow-hidden` traps `position: sticky` inside the block, so drop it when the copy button
  // needs to track the transcript scroll. The border + border-radius still render the rounded corners;
  // content naturally pads within the block so nothing visibly bleeds past them.
  const outerOverflowClass = copyButtonPosition === "auto" ? "" : "overflow-hidden";

  return (
    // Code reads left to right even inside a right-to-left list or quote.
    <div
      dir="ltr"
      className={`group/code relative my-3 rounded-[10px] border border-[color:var(--chat-code-border)] bg-[var(--chat-code-bg,var(--chat-code-bg-light))] ${outerOverflowClass}`.trim()}
      onPointerEnter={armRun}
      onFocus={armRun}
    >
      <CodeCopyButton
        code={trimmedCode}
        position={copyButtonPosition}
        leading={showRun ? <ShellCodeBlockRunButton code={trimmedCode} language={language} /> : undefined}
      />
      <div className="overflow-x-auto whitespace-pre-wrap break-words px-4 py-3">
        {isDiff ? (
          <DiffCodeBlock code={trimmedCode} />
        ) : (
          <CodeErrorBoundary fallback={<PlainCodeFallback code={trimmedCode} />}>
            <Suspense fallback={<PlainCodeFallback code={trimmedCode} />}>
              <HighlightedCodeInner code={trimmedCode} language={language} codeTheme={codeTheme} />
            </Suspense>
          </CodeErrorBoundary>
        )}
      </div>
      {showRun ? <ShellCodeBlockRunStatus code={trimmedCode} language={language} /> : null}
    </div>
  );
});
