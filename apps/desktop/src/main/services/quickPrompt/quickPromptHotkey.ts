/**
 * The quick prompt's key for the whole computer (`globalShortcut`).
 *
 * Registered only while the person has the quick prompt on. A change asks the
 * OS for the new key BEFORE it lets the old one go, so a refused change leaves
 * the person with the key that worked, not with none. A refusal is reported,
 * never swallowed: a key that looks set but never fires is worse than one the
 * person knows is taken.
 *
 * Never `globalShortcut.unregisterAll()`: the Mac desktop takeover's Escape
 * (`macDesktopEscapeHotkey.ts`) shares the same API and must outlive this.
 */

export type QuickPromptHotkeyDeps = {
  /** `globalShortcut.register`. False when another app owns the key. */
  register: (accelerator: string, handler: () => void) => boolean;
  unregister: (accelerator: string) => void;
  /** The key was pressed. */
  onPress: () => void;
  log?: (event: string, fields: Record<string, unknown>) => void;
};

export type QuickPromptHotkeyState = {
  /** The key the OS holds for DAEX now. */
  registered: string | null;
  /** The key the last change asked for that the OS refused (null once a later change settles). */
  refused: string | null;
};

export function createQuickPromptHotkey(deps: QuickPromptHotkeyDeps) {
  let registered: string | null = null;
  let refused: string | null = null;
  const press = (): void => deps.onPress();

  const tryRegister = (accelerator: string): boolean => {
    try {
      return deps.register(accelerator, press) === true;
    } catch (error) {
      // Electron throws for an accelerator it cannot parse; that is a refusal too.
      deps.log?.("quick_prompt.hotkey_register_threw", {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };

  const release = (): void => {
    if (!registered) return;
    const held = registered;
    registered = null;
    try {
      deps.unregister(held);
    } catch {
      // Already gone (the app is quitting): nothing is held either way.
    }
  };

  const state = (): QuickPromptHotkeyState => ({ registered, refused });

  return {
    /**
     * Make the OS hold exactly what the settings ask for. Off, or no key:
     * nothing is held. The same key again: nothing changes.
     */
    apply(next: { enabled: boolean; accelerator: string | null }): QuickPromptHotkeyState {
      if (!next.enabled || !next.accelerator) {
        release();
        refused = null;
        return state();
      }
      if (registered === next.accelerator) {
        refused = null;
        return state();
      }
      if (!tryRegister(next.accelerator)) {
        refused = next.accelerator;
        deps.log?.("quick_prompt.hotkey_refused", { kept: registered != null });
        return state();
      }
      const previous = registered;
      registered = next.accelerator;
      refused = null;
      if (previous) {
        try {
          deps.unregister(previous);
        } catch {
          // The old key is gone either way.
        }
      }
      return state();
    },
    state,
    /** Quit: give the key back to the OS. Safe to call twice. */
    dispose(): void {
      release();
      refused = null;
    },
  };
}

export type QuickPromptHotkey = ReturnType<typeof createQuickPromptHotkey>;
