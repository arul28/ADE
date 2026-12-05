import type * as Monaco from "monaco-editor";

type Entry = {
  model: Monaco.editor.ITextModel;
  languageId: string;
  /** Alternative version id captured at last load/save; dirty = current !== this. */
  baseVersionId: number;
};

/**
 * Per-workbench cache of Monaco text models keyed by tab model id
 * (`editorTabId(workspaceId, path)`).
 *
 * A model is created once per file and reused across tab switches, so switching
 * tabs is `editor.setModel(existing)` instead of dispose → recreate → re-tokenize.
 * That removes the per-switch cost behind the ">3 open files lag" report and
 * preserves each file's undo stack. The renderer keeps owning the
 * content-in-state contract; this registry only owns model *lifetime*.
 *
 * Callers must `dispose(modelKey)` when a tab closes everywhere and `disposeAll()`
 * on unmount, otherwise detached models leak.
 */
const DEFAULT_MAX_CLEAN_MODELS = 24;

export function createMonacoModelRegistry(options?: { maxCleanModels?: number }) {
  const maxCleanModels = Math.max(1, options?.maxCleanModels ?? DEFAULT_MAX_CLEAN_MODELS);
  const models = new Map<string, Entry>();

  const setLanguage = (monaco: typeof Monaco, entry: Entry, languageId: string): void => {
    if (entry.languageId !== languageId) {
      monaco.editor.setModelLanguage(entry.model, languageId);
      entry.languageId = languageId;
    }
  };

  const safeDispose = (model: Monaco.editor.ITextModel): void => {
    try {
      if (!model.isDisposed()) model.dispose();
    } catch {
      // already disposed / monaco torn down
    }
  };

  const isEntryDirty = (entry: Entry): boolean => (
    !entry.model.isDisposed() && entry.model.getAlternativeVersionId() !== entry.baseVersionId
  );

  const touch = (modelKey: string, entry: Entry): void => {
    models.delete(modelKey);
    models.set(modelKey, entry);
  };

  /**
   * Cap retained clean, unattached background models so browsing dozens of
   * files in the Files tab does not hold unbounded Monaco tokenization state.
   * Dirty models and any model currently attached to an editor are never evicted.
   */
  const evictOverflowCleanModels = (protectedKey: string): void => {
    let cleanCount = 0;
    for (const [key, entry] of models) {
      if (entry.model.isDisposed()) {
        models.delete(key);
        continue;
      }
      if (!isEntryDirty(entry)) cleanCount += 1;
    }
    if (cleanCount <= maxCleanModels) return;
    for (const [key, entry] of models) {
      if (cleanCount <= maxCleanModels) break;
      if (key === protectedKey) continue;
      if (isEntryDirty(entry)) continue;
      const attached = typeof entry.model.isAttachedToEditor === "function" && entry.model.isAttachedToEditor();
      if (attached) continue;
      models.delete(key);
      safeDispose(entry.model);
      cleanCount -= 1;
    }
  };

  return {
    /**
     * Return the cached model for `modelKey`, creating it from `content` on first
     * use. An already-cached model is returned untouched (it holds the live
     * edited buffer); only its language is re-applied in place when it changes.
     */
    getOrCreate(
      monaco: typeof Monaco,
      modelKey: string,
      content: string,
      languageId: string,
    ): Monaco.editor.ITextModel {
      const existing = models.get(modelKey);
      if (existing && !existing.model.isDisposed()) {
        setLanguage(monaco, existing, languageId);
        touch(modelKey, existing);
        return existing.model;
      }
      const model = monaco.editor.createModel(content, languageId);
      models.set(modelKey, { model, languageId, baseVersionId: model.getAlternativeVersionId() });
      evictOverflowCleanModels(modelKey);
      return model;
    },

    /**
     * Refresh an already-open clean model from disk. Dirty models are left alone
     * so external file events cannot clobber unsaved editor text.
     */
    refreshClean(
      monaco: typeof Monaco,
      modelKey: string,
      content: string,
      languageId: string,
    ): boolean {
      const entry = models.get(modelKey);
      if (!entry || entry.model.isDisposed()) return false;
      setLanguage(monaco, entry, languageId);
      if (entry.model.getAlternativeVersionId() !== entry.baseVersionId) return false;
      if (entry.model.getValue() !== content) {
        entry.model.setValue(content);
        entry.baseVersionId = entry.model.getAlternativeVersionId();
      }
      return true;
    },

    /** Mark the current buffer as the clean baseline (after load or save). */
    markSaved(modelKey: string): void {
      const entry = models.get(modelKey);
      if (entry && !entry.model.isDisposed()) {
        entry.baseVersionId = entry.model.getAlternativeVersionId();
      }
    },

    /** True when the buffer has unsaved edits relative to the last save baseline. */
    isDirty(modelKey: string): boolean {
      const entry = models.get(modelKey);
      if (!entry || entry.model.isDisposed()) return false;
      return entry.model.getAlternativeVersionId() !== entry.baseVersionId;
    },

    /** Current buffer text, or null when no model exists for the key. */
    getValue(modelKey: string): string | null {
      const entry = models.get(modelKey);
      if (!entry || entry.model.isDisposed()) return null;
      return entry.model.getValue();
    },

    has(modelKey: string): boolean {
      const entry = models.get(modelKey);
      return Boolean(entry && !entry.model.isDisposed());
    },

    /**
     * Move a cached model to a new key (tab-id remap). The live buffer, undo
     * stack, and dirty baseline follow the new key. When the new key already
     * holds a live model — the remap collision case, where the stale tab was
     * dropped in favor of an authoritative one — the old entry is disposed.
     */
    rekey(oldKey: string, newKey: string): void {
      if (oldKey === newKey) return;
      const entry = models.get(oldKey);
      if (!entry) return;
      models.delete(oldKey);
      const existing = models.get(newKey);
      if (existing && !existing.model.isDisposed()) {
        // Collision: keep whichever buffer holds unsaved edits.
        const entryDirty = !entry.model.isDisposed()
          && entry.model.getAlternativeVersionId() !== entry.baseVersionId;
        const existingDirty = existing.model.getAlternativeVersionId() !== existing.baseVersionId;
        if (entryDirty && !existingDirty) {
          safeDispose(existing.model);
          models.set(newKey, entry);
        } else {
          safeDispose(entry.model);
        }
        return;
      }
      models.set(newKey, entry);
    },

    dispose(modelKey: string): void {
      const entry = models.get(modelKey);
      if (!entry) return;
      models.delete(modelKey);
      safeDispose(entry.model);
    },

    disposeAll(): void {
      for (const entry of models.values()) {
        safeDispose(entry.model);
      }
      models.clear();
    },

    /** Number of live cached models — used by tests to assert no leaks. */
    size(): number {
      return models.size;
    },
  };
}

export type MonacoModelRegistry = ReturnType<typeof createMonacoModelRegistry>;
