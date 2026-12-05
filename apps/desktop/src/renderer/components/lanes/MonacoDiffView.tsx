import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { FileDiff } from "../../../shared/types";
import { MONO_FONT } from "./laneDesignTokens";
import { cn } from "../ui/cn";
import { applyMonacoTheme } from "../../theme/codeTheme";
import { useActiveResolvedTheme } from "../../theme/useActiveTheme";
import { claimAppMenuCommands } from "../../lib/appMenuCommands";
import { findScopeOwnsTarget, trackFindTargets } from "../../lib/findScope";
import { isInParkedSurface } from "../../lib/parkedSurface";
import { loadMonaco } from "../../lib/monacoLoader";

/** The longest a new file waits hidden for its change markers. */
const DIFF_PENDING_MAX_MS = 8_000;

export type MonacoDiffHandle = {
  getModifiedValue: () => string | null;
  revealLineInCenter: (line: number) => void;
};

function disposeDiffModels(editor: import("monaco-editor").editor.IStandaloneDiffEditor | null, models: {
  original: import("monaco-editor").editor.ITextModel;
  modified: import("monaco-editor").editor.ITextModel;
} | null): void {
  try {
    editor?.setModel(null);
  } catch {
    // ignore
  }
  if (!models) return;
  try {
    models.original.dispose();
  } catch {
    // ignore
  }
  try {
    models.modified.dispose();
  } catch {
    // ignore
  }
}

export const MonacoDiffView = forwardRef<MonacoDiffHandle, { diff: FileDiff; editable?: boolean; className?: string; theme?: "dark" | "light" }>(
  function MonacoDiffView({ diff, editable = false, className, theme = "dark" }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const diffEditorRef = useRef<import("monaco-editor").editor.IStandaloneDiffEditor | null>(null);
    const modelsRef = useRef<{ original: import("monaco-editor").editor.ITextModel; modified: import("monaco-editor").editor.ITextModel } | null>(
      null
    );
    const editableRef = useRef(editable);
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    /**
     * A newly opened file whose change markers Monaco has not computed yet
     * (its diff runs in a worker; the first one also starts the worker, about
     * a second). Its text alone would read as "no changes", so it stays
     * hidden behind the loading line until then. A refresh of the same file
     * keeps its old view: a warm worker answers within a frame or two.
     */
    const [diffPending, setDiffPending] = useState(false);
    const shownPathRef = useRef<string | null>(null);
    const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    /**
     * Hide the editor's text while its diff is pending. Set on the element
     * itself, before the model goes in: Monaco paints the new text at once,
     * while a class from state lands a render later, so the first frame showed
     * the text under "Loading diff…". Opacity, because a Monaco child that sets
     * its own `visibility` would show through a hidden parent; Monaco still
     * measures its size.
     */
    const hideEditorWhilePending = (pending: boolean) => {
      const container = containerRef.current;
      if (!container) return;
      container.style.opacity = pending ? "0" : "";
      container.style.pointerEvents = pending ? "none" : "";
    };
    const settleDiffPending = () => {
      if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
      hideEditorWhilePending(false);
      setDiffPending(false);
    };
    const stockTheme = theme === "light" ? "vs" : "vs-dark";
    const resolvedTheme = useActiveResolvedTheme();
    const resolvedThemeRef = useRef(resolvedTheme);
    resolvedThemeRef.current = resolvedTheme;
    const stockThemeRef = useRef(stockTheme);

    useImperativeHandle(ref, () => ({
      getModifiedValue: () => diffEditorRef.current?.getModel()?.modified.getValue() ?? null,
      revealLineInCenter: (line: number) => {
        try {
          const modifiedEditor = diffEditorRef.current?.getModifiedEditor();
          modifiedEditor?.revealLineInCenter(line);
        } catch {
          /* ignore */
        }
      },
    }));

    useEffect(() => {
      editableRef.current = editable;
    }, [editable]);

    useEffect(() => {
      stockThemeRef.current = stockTheme;
    }, [stockTheme]);

    /**
     * ⌘F while this diff is where the user is: Monaco's own find, on the side
     * that has focus (the modified side otherwise). The native menu consumes
     * the chord before Monaco's keybinding could see it (see CodeViewer).
     */
    const scopeRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
      trackFindTargets();
      return claimAppMenuCommands((command) => {
        if (command !== "find") return false;
        const scope = scopeRef.current;
        const editor = diffEditorRef.current;
        if (!editor || !findScopeOwnsTarget(scope)) return false;
        const original = editor.getOriginalEditor();
        const target = original.hasTextFocus() ? original : editor.getModifiedEditor();
        void target.getAction("actions.find")?.run();
        return true;
      });
    }, []);

    useEffect(() => {
      let cancelled = false;
      let resizeObserver: ResizeObserver | null = null;
      loadMonaco()
        .then((monaco) => {
          if (cancelled) return;
          const container = containerRef.current;
          if (!container) return;

          const editor = monaco.editor.createDiffEditor(container, {
            readOnly: !editableRef.current,
            automaticLayout: false,
            renderSideBySide: true,
            minimap: { enabled: false },
            scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
            fontFamily: MONO_FONT,
            fontSize: 13,
            lineHeight: 18,
            scrollBeyondLastLine: false,
            theme: applyMonacoTheme(monaco, resolvedThemeRef.current, stockThemeRef.current)
          });

          diffEditorRef.current = editor;
          if (typeof ResizeObserver !== "undefined") {
            let lastWidth = 0;
            let lastHeight = 0;
            resizeObserver = new ResizeObserver((entries) => {
              if (cancelled || isInParkedSurface(container)) return;
              const entry = entries[0];
              const width = Math.round(entry?.contentRect.width ?? container.clientWidth);
              const height = Math.round(entry?.contentRect.height ?? container.clientHeight);
              if (width <= 0 || height <= 0 || (width === lastWidth && height === lastHeight)) return;
              lastWidth = width;
              lastHeight = height;
              editor.layout({ width, height });
            });
            resizeObserver.observe(container);
          }
          // Fires with no diff too (a new model clears it), so it checks for one.
          editor.onDidUpdateDiff(() => {
            if (editor.getLineChanges() !== null) settleDiffPending();
          });
          setFailed(false);
          setReady(true);
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });

      return () => {
        cancelled = true;
        resizeObserver?.disconnect();
        resizeObserver = null;
        if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
        disposeDiffModels(diffEditorRef.current, modelsRef.current);
        modelsRef.current = null;
        try {
          diffEditorRef.current?.dispose();
        } catch {
          // ignore
        }
        diffEditorRef.current = null;
      };
    }, []);

    useEffect(() => {
      let cancelled = false;
      loadMonaco()
        .then((monaco) => {
          if (cancelled) return;
          const editor = diffEditorRef.current;
          if (!editor) return;
          if (diff.isBinary) {
            disposeDiffModels(editor, modelsRef.current);
            modelsRef.current = null;
            shownPathRef.current = null;
            settleDiffPending();
            return;
          }

          disposeDiffModels(editor, modelsRef.current);
          if (shownPathRef.current !== diff.path) {
            shownPathRef.current = diff.path;
            hideEditorWhilePending(true);
            setDiffPending(true);
            // Monaco stops a long diff at its own limit and reports what it
            // has; this only covers a worker that never answers.
            if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
            pendingTimerRef.current = setTimeout(settleDiffPending, DIFF_PENDING_MAX_MS);
          }

          const lang = diff.language ?? undefined;
          const original = monaco.editor.createModel(diff.original.text ?? "", lang);
          const modified = monaco.editor.createModel(diff.modified.text ?? "", lang);
          modelsRef.current = { original, modified };
          editor.setModel({ original, modified });
          editor.getModifiedEditor().updateOptions({ readOnly: !editableRef.current });
          editor.getOriginalEditor().updateOptions({ readOnly: true });
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });

      return () => {
        cancelled = true;
      };
    }, [diff, ready]);

    useEffect(() => {
      const editor = diffEditorRef.current;
      if (!editor) return;
      editor.getModifiedEditor().updateOptions({ readOnly: !editable });
      editor.getOriginalEditor().updateOptions({ readOnly: true });
    }, [editable]);

    useEffect(() => {
      let cancelled = false;
      loadMonaco()
        .then((monaco) => {
          if (cancelled) return;
          monaco.editor.setTheme(applyMonacoTheme(monaco, resolvedTheme, stockTheme));
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
      return () => {
        cancelled = true;
      };
    }, [stockTheme, resolvedTheme]);

    return (
      <div
        ref={scopeRef}
        data-ade-find-scope="diff-editor"
        className={cn("relative h-full w-full overflow-hidden rounded-lg border border-border bg-card/60", className)}
      >
        {/* Hidden while the diff is pending by `hideEditorWhilePending`, not a class: Monaco keeps measuring its size while it computes. */}
        <div ref={containerRef} className={cn("h-full w-full", (failed || diff.isBinary) && "hidden")} />
        {diff.isBinary ? (
          <div className="flex h-full w-full items-center justify-center p-4 text-xs text-muted-fg">
            Binary diff preview unavailable.
          </div>
        ) : null}
        {(!ready || diffPending) && !failed && !diff.isBinary ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-sm text-muted-fg">
            {ready ? "Loading diff…" : "Loading diff editor…"}
          </div>
        ) : null}
        {failed && !diff.isBinary ? (
          <div className="h-full w-full overflow-auto p-3 text-xs">
            <div className="mb-2 rounded border border-amber-400/30 bg-amber-500/10 px-2 py-1 text-amber-200">
              Monaco failed to load in dev mode. Showing plain-text diff fallback.
            </div>
            <div className="grid h-[calc(100%-36px)] grid-cols-1 gap-2 md:grid-cols-2">
              <div className="min-h-0 overflow-auto rounded border border-border bg-bg p-2">
                <div className="mb-1 text-[11px] font-semibold text-muted-fg">Original</div>
                <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5">{diff.original.text ?? ""}</pre>
              </div>
              <div className="min-h-0 overflow-auto rounded border border-border bg-bg p-2">
                <div className="mb-1 text-[11px] font-semibold text-muted-fg">{editable ? "Modified (editable in Monaco only)" : "Modified"}</div>
                <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5">{diff.modified.text ?? ""}</pre>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }
);
