/**
 * DAEX answers a lane CLI's folder-trust dialog (`LAUNCH_DIALOG_ANSWERS`)
 * itself, so no trust question waits in a lane's terminal. Antigravity's
 * first-run wizard is the one launch screen it never answers: it holds
 * Google's terms, which only the person can accept. While it shows, the Work
 * row asks for them, their keys answer it without ending these answers (agy's
 * folder-trust dialog can follow it), and the window restarts when it closes.
 *
 * Armed at the spawn of a tracked agent CLI for
 * `LAUNCH_DIALOG_ANSWER_WINDOW_MS`; it reads the screen once output settles,
 * types only what that screen calls for (straight to the PTY, so it is not the
 * person's input and a waiting first message still goes in once the prompt
 * opens), and stops for good when the person presses a key, when a screen
 * stays the same after an answer and one retry, or when it cannot tell what a
 * screen wants. Then the Work row asks for the person (`raiseAttention`, the
 * PTY service's `raiseLaunchDialogAttention`).
 */
import type { TerminalResumeProvider } from "../../../shared/types";

/**
 * How DAEX answers a folder-trust dialog in a lane's CLI, so no question
 * waits there (the owner's rule: a lane is trusted for every CLI). Pre-trust
 * (`cliFolderTrust.ts`) normally keeps the dialog from opening; this is the
 * answer when it opens anyway. `when`: every string is on screen (lower
 * case). `keys`: what to type, from each CLI's own source or capture:
 *
 * - Claude 0.3.332: "Quick safety check…", a two-item confirm that lists
 *   "No, exit" first and focuses it (`cancelFirst`, `focus:"cancel"`), so
 *   DAEX moves the pointer onto "Yes, I trust this folder", then Enter.
 * - Cursor 2026.11.22: "Workspace Trust Required" with key options; `w`
 *   ("Trust this workspace, but don't enable all MCP servers", shown only
 *   when the folder has MCP servers) else `a` ("Trust this workspace").
 * - Droid 1.23.0: "1. Trust this folder" is the selected row by default
 *   (`selected: !declineSelected`), Enter.
 * - Pi 1.7.0: "Trust project folder?" lists "Trust" first, selected, Enter.
 * - Muse 1.4.7: "Trust and continue" is 1 ("Use Up/Down or 1/2, then Enter").
 * - Kimi 2.8.1: "Trust and continue" is the first, selected option, Enter.
 * - Qwen 0.28.7: "Trust folder (<name>)" is the first option, Enter.
 * - Grok 1.0.92: "Enter or y to trust", `y`.
 * - Copilot 1.0.117: "Yes" is the first item ("Pressing Enter … on the folder
 *   trust prompt trusts the folder", its changelog), Enter.
 * - Devin 3000.15.14: "❭ 1 Yes, trust" is selected (captured), Enter.
 * - Antigravity 1.5.19: "Yes, I trust this folder" (binary); its position is
 *   not captured, so DAEX moves the pointer onto it, then Enter.
 *
 * Codex's dialog never shows (its `config.toml` entry), and OpenCode has none.
 */
type LaunchDialogAnswer = {
  when: readonly string[];
  /** Keys to type, or "select" to move the pointer onto the trust option and press Enter. */
  keys: ((screen: string) => string[]) | { select: (label: string) => boolean };
};

const ENTER_KEY = "\r";
const ARROW_DOWN = "\x1b[B";
const ARROW_UP = "\x1b[A";

export const LAUNCH_DIALOG_ANSWERS: Partial<Record<TerminalResumeProvider, LaunchDialogAnswer>> = {
  claude: {
    when: ["quick safety check", "yes, i trust this folder"],
    keys: { select: (label) => label.startsWith("yes, i trust this folder") },
  },
  cursor: {
    when: ["workspace trust required"],
    keys: (screen) => [screen.includes("don't enable all mcp servers") ? "w" : "a"],
  },
  droid: { when: ["trust this folder?", "exit without trusting"], keys: () => [ENTER_KEY] },
  pi: { when: ["trust project folder?"], keys: () => [ENTER_KEY] },
  muse: { when: ["do you trust this workspace?", "trust and continue"], keys: () => ["1", ENTER_KEY] },
  kimi: { when: ["trust this folder?", "trust and continue"], keys: () => [ENTER_KEY] },
  qwen: { when: ["do you trust this folder?", "trust folder"], keys: () => [ENTER_KEY] },
  grok: { when: ["do you trust the contents of this directory?"], keys: () => ["y"] },
  copilot: { when: ["confirm folder trust"], keys: () => [ENTER_KEY] },
  devin: { when: ["do you trust the authors of this directory"], keys: () => [ENTER_KEY] },
  antigravity: {
    when: ["yes, i trust this folder"],
    keys: { select: (label) => label.startsWith("yes, i trust this folder") },
  },
};

/** The selection pointers these CLIs draw in front of the highlighted option. */
const OPTION_POINTERS = [">", "❯", "›", "❭", "→", "⟩", "▶", "▸", "➤"];

/**
 * One screen line read as a menu option: whether the pointer is on it, and
 * its label in lower case, without box borders, a leading number, or anything
 * after a border (a TUI list can share rows with a preview box).
 */
function readOptionLine(line: string): { pointed: boolean; label: string } {
  let text = line.replace(/^[\s│┃║|]+/u, "");
  const pointer = OPTION_POINTERS.find((glyph) => text.startsWith(glyph));
  if (pointer) text = text.slice(pointer.length);
  const label = text.split(/[│┃║]/u)[0]!.trim().replace(/^\d+[.)]?\s+/u, "").trim().toLowerCase();
  return { pointed: Boolean(pointer), label };
}

/**
 * Keys that move the pointer onto the option `matches` picks and confirm it:
 * Enter once it is there, else one arrow toward it. Null when the screen
 * shows no pointer or no such option: DAEX does not guess.
 */
function selectOptionKeys(screen: string, matches: (label: string) => boolean): string[] | null {
  const options = screen.split(/\r?\n/u).map(readOptionLine);
  const target = options.findIndex((option) => matches(option.label));
  if (target < 0) return null;
  if (options[target]!.pointed) return [ENTER_KEY];
  const pointer = options.findIndex((option) => option.pointed && option.label.length > 0);
  if (pointer < 0) return null;
  return [pointer < target ? ARROW_DOWN : ARROW_UP];
}

/** What the answerer reads and writes on a PTY entry. */
export type LaunchDialogEntry = {
  sessionId: string;
  disposed: boolean;
  userInputGeneration: number;
  pty: { write(data: string): void };
};

export type LaunchDialogAnswererDeps<E extends LaunchDialogEntry> = {
  logger: {
    info(event: string, data?: Record<string, unknown>): void;
    warn(event: string, data?: Record<string, unknown>): void;
  };
  /** The entry's provider when it is a tracked agent CLI; null otherwise. */
  trackedProvider: (entry: E) => TerminalResumeProvider | null;
  /** The entry's provider, tracked or not. */
  provider: (entry: E) => TerminalResumeProvider | null;
  /** Antigravity's first-run wizard (Google's terms) is on screen. */
  firstRunVisible: (entry: E, provider: TerminalResumeProvider) => boolean;
  /** The visible screen text the readiness checks read. */
  readScreen: (entry: E) => string;
  /** The CLI's ready prompt is on screen (a redrawn prompt below a stale dialog). */
  promptReady: (provider: TerminalResumeProvider, raw: string) => boolean;
  /** The answers gave up or no longer apply: the Work row asks for the person. */
  raiseAttention: (entry: E) => void;
};

type LaunchDialogAnswerState = {
  armedAt: number;
  userInputGeneration: number;
  timer: ReturnType<typeof setTimeout> | null;
  keysSent: number;
  lastActionScreen: string | null;
  lastActionAt: number;
  retried: boolean;
  done: boolean;
  /** When Antigravity's first-run wizard was last on screen (0: never). */
  firstRunSeenAt: number;
};

/** How long after the spawn (or after Antigravity's wizard closes) DAEX answers a launch dialog. */
export const LAUNCH_DIALOG_ANSWER_WINDOW_MS = 5 * 60_000;
const LAUNCH_DIALOG_SETTLE_MS = 600;
const LAUNCH_DIALOG_EFFECT_WAIT_MS = 1_500;
const LAUNCH_DIALOG_MAX_KEYS = 24;

export type LaunchDialogAnswerer<E> = {
  /** Arms the answers at a tracked agent CLI's spawn. */
  arm(entry: E): void;
  /** Reads the screen once output settles (`delayMs` after the last call). */
  schedule(entry: E, delayMs?: number): void;
  /** DAEX is still answering this entry's launch dialog. */
  answering(entry: E): boolean;
  /** When Antigravity's first-run wizard was last on screen (0: never). */
  firstRunSeenAt(entry: E): number;
};

export function createLaunchDialogAnswerer<E extends LaunchDialogEntry>(
  deps: LaunchDialogAnswererDeps<E>,
): LaunchDialogAnswerer<E> {
  const states = new WeakMap<E, LaunchDialogAnswerState>();

  const schedule = (entry: E, delayMs = LAUNCH_DIALOG_SETTLE_MS): void => {
    const state = states.get(entry);
    if (!state || state.done || entry.disposed) return;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      runStep(entry);
    }, delayMs);
    state.timer.unref?.();
  };

  const stop = (
    entry: E,
    state: LaunchDialogAnswerState,
    reason: string | null,
    provider: TerminalResumeProvider,
  ): void => {
    state.done = true;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    if (!reason) return;
    deps.logger.warn("pty.launch_dialog_answer_stopped", { sessionId: entry.sessionId, provider, reason });
    deps.raiseAttention(entry);
  };

  const runStep = (entry: E): void => {
    const state = states.get(entry);
    const provider = deps.provider(entry);
    if (!state || state.done || entry.disposed || !provider) return;
    if (deps.firstRunVisible(entry, provider)) {
      // Google's terms are the person's to accept: DAEX types nothing into
      // the wizard and the Work row asks for them. Their keys answer it, and
      // the answer window starts again once it closes.
      state.firstRunSeenAt = Date.now();
      state.armedAt = state.firstRunSeenAt;
      state.userInputGeneration = entry.userInputGeneration;
      state.lastActionScreen = null;
      state.retried = false;
      deps.raiseAttention(entry);
      return;
    }
    if (entry.userInputGeneration !== state.userInputGeneration) {
      if (state.firstRunSeenAt) {
        // Keys that finished Antigravity's wizard, read after it closed: the
        // folder-trust dialog that can follow is still DAEX's to answer.
        state.userInputGeneration = entry.userInputGeneration;
      } else {
        // The person is at the keyboard: the dialog is theirs now.
        stop(entry, state, null, provider);
        return;
      }
    }
    if (Date.now() - state.armedAt > LAUNCH_DIALOG_ANSWER_WINDOW_MS) {
      stop(entry, state, null, provider);
      return;
    }
    const raw = deps.readScreen(entry);
    const screen = raw.toLowerCase();
    const answer = LAUNCH_DIALOG_ANSWERS[provider];
    // The dialog's own words, on the visible screen, and no ready prompt
    // after it (a redrawn prompt below a stale dialog is not a dialog).
    const trustDialog = Boolean(answer && answer.when.every((needle) => screen.includes(needle)))
      && !deps.promptReady(provider, raw);
    if (!answer || !trustDialog) {
      state.lastActionScreen = null;
      state.retried = false;
      return;
    }
    if (state.lastActionScreen === screen) {
      const waited = Date.now() - state.lastActionAt;
      if (waited < LAUNCH_DIALOG_EFFECT_WAIT_MS) {
        schedule(entry, LAUNCH_DIALOG_EFFECT_WAIT_MS - waited);
        return;
      }
      // A dialog can ignore keys for a moment after it opens; one retry.
      if (state.retried) {
        stop(entry, state, "screen_unchanged_after_answer", provider);
        return;
      }
      state.retried = true;
    } else {
      state.retried = false;
    }
    const keys = typeof answer.keys === "function"
      ? answer.keys(screen)
      : selectOptionKeys(screen, answer.keys.select);
    if (!keys?.length) {
      stop(entry, state, "trust_option_not_found", provider);
      return;
    }
    if (state.keysSent + keys.length > LAUNCH_DIALOG_MAX_KEYS) {
      stop(entry, state, "too_many_keys", provider);
      return;
    }
    state.keysSent += keys.length;
    state.lastActionScreen = screen;
    state.lastActionAt = Date.now();
    deps.logger.info("pty.launch_dialog_answered", {
      sessionId: entry.sessionId,
      provider,
      dialog: "folder_trust",
      keys: keys.map((key) => (key === ENTER_KEY ? "enter" : key === ARROW_DOWN ? "down" : key === ARROW_UP ? "up" : key)),
    });
    // One key at a time, so a menu redraws between them.
    keys.forEach((key, index) => {
      const timer = setTimeout(() => {
        if (!entry.disposed && !state.done) entry.pty.write(key);
      }, index * 150);
      timer.unref?.();
    });
    schedule(entry, keys.length * 150 + LAUNCH_DIALOG_EFFECT_WAIT_MS);
  };

  return {
    arm(entry) {
      const provider = deps.trackedProvider(entry);
      if (!provider || (!LAUNCH_DIALOG_ANSWERS[provider] && provider !== "antigravity")) return;
      states.set(entry, {
        armedAt: Date.now(),
        userInputGeneration: entry.userInputGeneration,
        timer: null,
        keysSent: 0,
        lastActionScreen: null,
        lastActionAt: 0,
        retried: false,
        done: false,
        firstRunSeenAt: 0,
      });
    },
    schedule,
    answering(entry) {
      const state = states.get(entry);
      return Boolean(state && !state.done);
    },
    firstRunSeenAt(entry) {
      return states.get(entry)?.firstRunSeenAt ?? 0;
    },
  };
}
