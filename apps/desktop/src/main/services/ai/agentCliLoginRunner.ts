/**
 * Runs an agent CLI's own sign-in (Grok, Devin, Muse, Copilot, Droid, Kimi)
 * without a terminal on screen, the way the provider account runner signs in
 * Claude Code and Codex.
 *
 * The CLI is ADE's pinned copy, run in a private PTY on this machine. Its
 * output is read for the sign-in link, a device code and a "paste the code"
 * prompt, and the two CLIs that wait on a keypress get it (Muse's "Press
 * Enter", Droid's Login menu). The result is the CLI's saved login read back
 * from disk, never its text: polled every couple of seconds while it runs
 * (Droid's TUI never exits after a sign-in) and once when it exits. A login
 * counts only once it differs from the one on disk when the sign-in started,
 * so a machine that was already signed in does not read as done at once.
 * Signing in again, a rewritten file proves nothing (a running session
 * refreshes its token in the same file), so only the CLI's clean exit with a
 * changed login counts. Kimi keeps a working login rather than make a new
 * one, so its clean exit counts with any login in its slot. Droid has no
 * login command: a saved login its own check calls dead is moved aside so it
 * shows its sign-in, and put back if that sign-in does not finish.
 *
 *   const runner = getMachineAgentCliLoginRunner();
 *   const login = await runner.start({ provider: "grok" });
 *   runner.status(login.loginId);   // poll until state is not running/verifying
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  AGENT_CLI_LOGIN_PROVIDERS,
  isAgentCliLoginProvider,
  type AgentCliLoginProvider,
  type AgentCliLoginStartArgs,
  type AgentCliLoginStatus,
  type AgentCliSavedLogin,
  type KimiLoginRegion,
} from "../../../shared/types/agentCliLogin";
import { isProviderLoginLive } from "../../../shared/types/providerInstances";
import { captureError } from "../../../shared/sentry/capture";
import {
  LOGIN_FINISHED_RETENTION_MS,
  LOGIN_TIMEOUT_MS,
  lastOutputLine,
  lastTextLines,
  readLoginOutput,
  writeLoginCode,
} from "../shared/cliLoginPty";
import { BRAND } from "../../../shared/brand";
import type { LoginSetAside } from "./agentCliLoginSetAside";

/** How often the saved login is read while the CLI runs. */
const VERIFY_POLL_MS = 2_000;
/** A TUI draws its prompt a moment before it reads keys; the keypress waits this long. */
const KEYPRESS_DELAY_MS = 300;
/** Only the latest lines decide whether a prompt is still showing. */
const PROMPT_TAIL_LINES = 6;
const EMAIL_PATTERN = /(?:signed|logged)\s+in\s+as\s+([^\s<>"'()]+@[^\s<>"'()]+)/i;

/** The slice of a PTY this runner uses, so a test or a probe can stand one in. */
export type AgentCliLoginPty = {
  pid: number;
  onData: (listener: (data: string) => void) => unknown;
  onExit: (listener: (event: { exitCode: number }) => void) => unknown;
  write: (data: string) => void;
  kill: () => void;
};

/** ADE's pinned copy of the CLI: an absolute entry, the arguments before the CLI's own, its env. */
export type AgentCliLoginCli = { command: string; leadingArgs: string[]; env: Record<string, string> };

export type AgentCliLoginCliState =
  | { kind: "ready"; cli: AgentCliLoginCli }
  /** Downloading first: `line` is what the sheet shows; `done` resolves to the copy or rejects with why not. */
  | { kind: "downloading"; line: string; done: Promise<AgentCliLoginCli> }
  | { kind: "blocked"; message: string };

export type AgentCliLoginRunnerDeps = {
  /** Where ADE's copy of the provider's CLI stands on this machine. Never a CLI from the PATH. */
  resolveCli: (provider: AgentCliLoginProvider) => AgentCliLoginCliState;
  /** The environment the CLI runs with (the user's, without ADE's host variables). */
  baseEnv: () => NodeJS.ProcessEnv;
  spawnPty: (command: string, args: string[], env: NodeJS.ProcessEnv) => AgentCliLoginPty;
  /** Stops the CLI; `sync` on process exit. */
  stopPty: (pty: AgentCliLoginPty, options: { sync?: boolean }) => void;
  /** The provider's saved login on disk, read with the CLI's environment. */
  readSavedLogin: (provider: AgentCliLoginProvider, env: NodeJS.ProcessEnv) => Promise<AgentCliSavedLogin>;
  /** A sign-in verified: drop whatever caches the provider's signed-in state. */
  onSignedIn?: (provider: AgentCliLoginProvider) => void;
  /**
   * The CLI's own check of the saved login on disk, with the sign-in's copy
   * and env, for a CLI that opens its session instead of a sign-in when it
   * finds one (Droid). "unknown" when it cannot say.
   */
  verifySavedLogin?: (provider: AgentCliLoginProvider, cli: AgentCliLoginCli, env: NodeJS.ProcessEnv) => Promise<"signed-in" | "signed-out" | "unknown">;
  /** Moves a dead saved login's files aside for a fresh sign-in (agentCliLoginSetAside.ts); null when none is there. */
  setAsideSavedLogin?: (provider: AgentCliLoginProvider, env: NodeJS.ProcessEnv) => LoginSetAside | null;
  /**
   * The saved login is proven dead: an account copy it came down from (the
   * provider login sync) leaves the account, so no machine applies it again.
   * Runs before the files move. Never throws.
   */
  retireDeadAccountCopy?: (provider: AgentCliLoginProvider) => Promise<void>;
  pollMs?: number;
  timeoutMs?: number;
  /** The machine's platform; defaults to this process's. */
  platform?: NodeJS.Platform;
};

type ProviderLoginSpec = {
  label: string;
  /** The sign-in's arguments, after the copy's own leading ones. */
  args: (options: { kimiRegion: KimiLoginRegion }) => string[];
  /** Hosts the sign-in link lives on; any other link is a fallback. */
  hosts: readonly string[];
  /** Prints a one-time code to confirm or type on the sign-in page. */
  deviceCode: boolean;
  /** Asks for a code pasted from the browser; the box then stays up from the link until a paste. */
  pasteCode: boolean;
  /** Opens the sign-in page in a browser on this machine by itself. */
  opensBrowser: boolean;
  /** A prompt the CLI waits on, answered with `send` once. */
  keypress?: { when: RegExp; send: string };
  /**
   * Runs its normal session, not a sign-in, when it is already signed in. A
   * login already on disk that the CLI's own check (`verifySavedLogin`) does
   * not call dead ends the sign-in as signed in, once ADE's copy is there,
   * instead of opening that session. A dead one (that check says so, or it
   * cannot say and the start says the provider refused it) is moved aside
   * first, and back when the sign-in does not finish.
   */
  refusesWhenSignedIn?: boolean;
  /**
   * Rewrites its login file while it still waits for approval, so a changed
   * file proves nothing: only the CLI's exit after approval counts.
   */
  verifyOnExitOnly?: boolean;
  /**
   * Where ADE cannot see the saved login (Muse keeps it in the macOS Keychain,
   * which ADE never reads), a clean exit counts unless the output says the
   * sign-in failed. Only on that platform; everywhere else the file decides.
   */
  keychainOnly?: { platform: NodeJS.Platform; failure: RegExp };
  /**
   * Keeps a working login already in its slot instead of making a new one,
   * and exits 0 only once a login works: after a clean exit, a login in the
   * slot it now names counts, changed or not.
   */
  keepsWorkingLogin?: boolean;
  /**
   * Put the folder of ADE's copy first on the sign-in's PATH. Devin checks
   * `which devin` after a sign-in and, when that finds nothing, appends a PATH
   * block to the person's shell file. ADE's copy is not on their PATH.
   */
  cliFolderOnPath?: boolean;
};

const SPECS: Readonly<Record<AgentCliLoginProvider, ProviderLoginSpec>> = {
  // Device flow. Not `--oauth`: that waits on a loopback callback, which a
  // browser on another machine cannot reach.
  grok: { label: "Grok", args: () => ["login"], hosts: ["x.ai"], deviceCode: true, pasteCode: false, opensBrowser: true },
  // The manual flow skips a menu: a link, then a pasted code.
  devin: {
    label: "Devin",
    args: () => ["auth", "login", "--force-manual-token-flow"],
    hosts: ["devin.ai"],
    deviceCode: false,
    pasteCode: true,
    opensBrowser: false,
    cliFolderOnPath: true,
  },
  // Prints the device link and code, then waits on Enter before it opens a
  // browser and polls; Enter is pressed for it.
  muse: {
    label: "Muse",
    args: () => ["login"],
    hosts: ["meta.com"],
    deviceCode: true,
    pasteCode: false,
    opensBrowser: true,
    keypress: { when: /press\s*enter\s*to\s*open/i, send: "\r" },
    // Muse 1.4.7's own failure lines; on success it saves to the Keychain and exits.
    keychainOnly: { platform: "darwin", failure: /saving failed|not approved in time|denied|expired/i },
  },
  copilot: {
    label: "GitHub Copilot",
    args: () => ["login", "--device-code"],
    hosts: ["github.com"],
    deviceCode: true,
    pasteCode: false,
    opensBrowser: false,
    // Copilot rewrites config.json when the login starts, then exits once
    // GitHub approves (measured with a real sign-in on 1.0.105; `login
    // --device-code` is unchanged in 1.0.117's help).
    verifyOnExitOnly: true,
  },
  // No login subcommand: signed out, the TUI opens on a menu with Login
  // preselected. Enter picks it; the device flow follows, and the TUI keeps
  // running after the sign-in lands.
  droid: {
    label: "Droid",
    args: () => [],
    hosts: ["factory.ai"],
    deviceCode: true,
    pasteCode: false,
    opensBrowser: true,
    keypress: { when: /factory\s*private\s*deployment/i, send: "\r" },
    refusesWhenSignedIn: true,
  },
  kimi: {
    label: "Kimi Code",
    args: ({ kimiRegion }) => ["login", "--region", kimiRegion],
    hosts: ["kimi.com", "kimi.ai"],
    deviceCode: true,
    pasteCode: false,
    // Kimi 2.3.1 prints "Opening browser for Kimi device login: https://www.kimi.ai/code/authorize_device?user_code=…".
    opensBrowser: true,
    // Kimi 2.3.1 `login` with a token in the slot only refreshes it when due
    // (`ensureFresh`), writes config.toml, and prints "Logged in": the token
    // file can be the same one as before.
    keepsWorkingLogin: true,
  },
};

type LoginRecord = {
  status: AgentCliLoginStatus;
  kimiRegion: KimiLoginRegion;
  env: NodeJS.ProcessEnv;
  /** The saved login when the sign-in started (after a dead one moved aside); a verified one must differ. */
  baseline: AgentCliSavedLogin | null;
  /** The start says the provider refused the saved login (`savedLoginRejected`). */
  savedLoginRejected: boolean;
  /** To another account, so a login that works is moved aside too. */
  switchAccount: boolean;
  /** A dead login moved aside for this sign-in: dropped when it succeeds, put back otherwise. */
  setAside: LoginSetAside | null;
  pty: AgentCliLoginPty | null;
  rawOutput: string;
  /** Codes pasted into this sign-in, redacted from the output if the CLI echoes them. */
  submittedCodes: string[];
  /** Output since the last pasted code; null before one. Only it can show the code prompt again. */
  rawSinceSubmit: string | null;
  keypressSent: boolean;
  polling: boolean;
  /** A failed read of the saved login was reported once; the polls after it stay quiet. */
  readFailureReported: boolean;
  timers: Set<ReturnType<typeof setTimeout>>;
  poll: ReturnType<typeof setInterval> | null;
  cleanup: ReturnType<typeof setTimeout> | null;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseKimiRegion(value: unknown): KimiLoginRegion {
  if (value == null || value === "") return "global";
  if (value === "global" || value === "mainland-cn") return value;
  throw new Error(`Unknown Kimi region ${JSON.stringify(value)}; use "global" or "mainland-cn".`);
}

/** Puts `folder` first on PATH. Windows spells the key `Path`, so the existing key is kept. */
function prependPathEntry(env: NodeJS.ProcessEnv, folder: string): void {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const current = env[key] ?? "";
  env[key] = current ? `${folder}${path.delimiter}${current}` : folder;
}

/** The longest a start may ask for (`AgentCliLoginStartArgs.timeoutMs`): a cloud start's whole sign-in wait. */
const MAX_START_TIMEOUT_MS = 30 * 60_000;

export function createAgentCliLoginRunner(deps: AgentCliLoginRunnerDeps) {
  const logins = new Map<string, LoginRecord>();
  const pollMs = deps.pollMs ?? VERIFY_POLL_MS;
  const timeoutMs = deps.timeoutMs ?? LOGIN_TIMEOUT_MS;
  const now = () => new Date();

  function snapshot(record: LoginRecord): AgentCliLoginStatus {
    return { ...record.status };
  }

  function isLive(record: LoginRecord): boolean {
    return isProviderLoginLive(record.status);
  }

  function later(record: LoginRecord, ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      record.timers.delete(timer);
      run();
    }, ms);
    timer.unref?.();
    record.timers.add(timer);
  }

  function stopPty(record: LoginRecord, options: { sync?: boolean } = {}): void {
    const pty = record.pty;
    record.pty = null;
    if (pty) deps.stopPty(pty, options);
  }

  function finish(record: LoginRecord, patch: Partial<AgentCliLoginStatus>, options: { sync?: boolean } = {}): void {
    for (const timer of record.timers) clearTimeout(timer);
    record.timers.clear();
    if (record.poll) clearInterval(record.poll);
    record.poll = null;
    Object.assign(record.status, patch, { awaitingCode: false, checkingCode: false, downloading: null, endedAt: now().toISOString() });
    stopPty(record, options);
    settleSetAside(record, patch.state === "succeeded");
    if (record.cleanup) clearTimeout(record.cleanup);
    record.cleanup = setTimeout(() => logins.delete(record.status.loginId), LOGIN_FINISHED_RETENTION_MS);
    record.cleanup.unref?.();
  }

  /**
   * The dead login moved aside for this sign-in: a fresh login replaced it
   * (the backup goes), or the sign-in ended without one (the old files come
   * back, unless the CLI wrote one meanwhile; then the backup stays).
   */
  function settleSetAside(record: LoginRecord, signedIn: boolean): void {
    const aside = record.setAside;
    record.setAside = null;
    if (!aside) return;
    try {
      if (signedIn) aside.drop();
      else if (!aside.restore()) {
        captureError(new Error("A sign-in left a login file; the old login stays in its backup folder."), {
          level: "warning",
          fingerprint: ["agent-cli-login", "set-aside-kept"],
          tags: { provider: record.status.provider },
        });
      }
    } catch (error) {
      captureError(error, { level: "warning", fingerprint: ["agent-cli-login", "set-aside-settle"], tags: { provider: record.status.provider } });
    }
  }

  function succeed(record: LoginRecord, account?: string): void {
    const email = record.status.output.match(EMAIL_PATTERN)?.[1]?.replace(/[.,;:!]+$/, "") ?? account;
    finish(record, { state: "succeeded", ...(email ? { email } : {}) });
    deps.onSignedIn?.(record.status.provider);
  }

  /** The saved login is there and is not the one that was there at the start. */
  function isFresh(record: LoginRecord, saved: AgentCliSavedLogin): boolean {
    return saved.signedIn && saved.fingerprint !== record.baseline?.fingerprint;
  }

  /**
   * A changed login file proves a sign-in while the CLI still runs, and after
   * an exit that was not clean. Not when the CLI rewrites it before approval
   * (Copilot), nor when a login was already there: a session using it
   * refreshes its token in the same file.
   */
  function trustsFileChange(record: LoginRecord): boolean {
    return !SPECS[record.status.provider].verifyOnExitOnly && !record.baseline?.signedIn;
  }

  async function pollSavedLogin(record: LoginRecord): Promise<void> {
    if (record.polling || record.status.state !== "running") return;
    record.polling = true;
    try {
      const saved = await deps.readSavedLogin(record.status.provider, record.env);
      // The CLI may have exited, or a cancel landed, while this read ran.
      if (record.status.state === "running" && isFresh(record, saved)) succeed(record, saved.account);
    } catch (error) {
      // A read that fails says nothing; the next poll or the exit decides.
      if (!record.readFailureReported) {
        record.readFailureReported = true;
        captureError(error, { level: "warning", fingerprint: ["agent-cli-login", "poll-read"], tags: { provider: record.status.provider } });
      }
    } finally {
      record.polling = false;
    }
  }

  async function onExit(record: LoginRecord, exitCode: number): Promise<void> {
    if (!isLive(record)) return;
    record.pty = null;
    if (record.poll) clearInterval(record.poll);
    record.poll = null;
    record.status.state = "verifying";
    record.status.awaitingCode = false;
    record.status.checkingCode = false;
    const spec = SPECS[record.status.provider];
    const label = spec.label;
    try {
      const saved = await deps.readSavedLogin(record.status.provider, record.env);
      // A cancel, the timeout, or a new start may have ended it meanwhile.
      if (record.status.state !== "verifying") return;
      if (isFresh(record, saved) && (exitCode === 0 || trustsFileChange(record))) {
        succeed(record, saved.account);
        return;
      }
      if (spec.keepsWorkingLogin && exitCode === 0 && saved.signedIn) {
        succeed(record, saved.account);
        return;
      }
      if (exitCode === 0 && saved.inKeyring) {
        finish(record, {
          state: "failed",
          message: `${label} saved this login in the system keyring. ${BRAND.NAME} reads only login files, so it cannot see or check this login.`,
        });
        return;
      }
      const keychain = spec.keychainOnly;
      if (keychain && (deps.platform ?? process.platform) === keychain.platform && exitCode === 0 && record.status.url && !keychain.failure.test(record.status.output)) {
        succeed(record);
        return;
      }
      const reason = exitCode === 0
        ? `The sign-in finished, but ${label} saved no login on this machine.`
        : lastOutputLine(record.status.output) ?? `The sign-in stopped (exit code ${exitCode}).`;
      finish(record, { state: "failed", message: reason });
    } catch (error) {
      if (record.status.state !== "verifying") return;
      finish(record, { state: "failed", message: errorMessage(error) || "The sign-in could not be checked." });
    }
  }

  function onData(record: LoginRecord, spec: ProviderLoginSpec, data: string): void {
    if (!isLive(record)) return;
    const { text, rejection } = readLoginOutput(record, data, {
      hosts: spec.hosts,
      deviceCode: spec.deviceCode,
      pasteCode: spec.pasteCode ? "while-waiting" : false,
      promptTailLines: PROMPT_TAIL_LINES,
    });
    // A CLI that refuses the code ends now, in its words.
    if (rejection) {
      finish(record, { state: "failed", message: rejection });
      return;
    }
    const tail = lastTextLines(text, PROMPT_TAIL_LINES);
    if (spec.keypress && !record.keypressSent && spec.keypress.when.test(tail)) {
      record.keypressSent = true;
      const pty = record.pty;
      const send = spec.keypress.send;
      later(record, KEYPRESS_DELAY_MS, () => {
        if (isLive(record) && record.pty === pty) pty?.write(send);
      });
    }
  }

  /**
   * ADE's copy is here: run the sign-in. A CLI that would open its session
   * instead (Droid) ends signed in on a login that works; a dead one moves
   * aside first, so the CLI shows its sign-in. Without that check a dead
   * login read as "signed in" at once, the chat failed on it again, and the
   * card came back: a loop.
   */
  async function launch(record: LoginRecord, cli: AgentCliLoginCli): Promise<void> {
    const provider = record.status.provider;
    const spec = SPECS[provider];
    // Droid opens its session on a saved login; Kimi's login keeps one and
    // exits "Logged in" when its token is not yet due, revoked or not. Either
    // would end this sign-in "signed in" on the login the provider refused.
    if ((spec.refusesWhenSignedIn || spec.keepsWorkingLogin) && record.baseline?.signedIn) {
      const verdict = deps.verifySavedLogin && !record.switchAccount
        ? await deps.verifySavedLogin(provider, cli, { ...record.env, ...cli.env }).catch(() => "unknown" as const)
        : "unknown";
      if (!isLive(record)) return;
      const dead = verdict === "signed-out" || (verdict === "unknown" && record.savedLoginRejected);
      if (!dead && !record.switchAccount) {
        if (spec.refusesWhenSignedIn) succeed(record, record.baseline.account);
        else spawnLogin(record, cli);
        return;
      }
      if (!deps.setAsideSavedLogin) {
        finish(record, { state: "failed", message: `${spec.label}'s saved sign-in no longer works, and ${BRAND.NAME} can't replace it here.` });
        return;
      }
      // The account's copy leaves every computer only on the provider's own
      // "signed out". A check that could not finish (offline, a locked
      // credential store) moves this computer's copy aside and no more.
      if (verdict === "signed-out") await deps.retireDeadAccountCopy?.(provider).catch(() => undefined);
      if (!isLive(record)) return;
      try {
        record.setAside = deps.setAsideSavedLogin(provider, record.env);
      } catch (error) {
        finish(record, { state: "failed", message: `${BRAND.NAME} couldn't move ${spec.label}'s old sign-in aside: ${errorMessage(error)}` });
        return;
      }
      // The baseline is now "no login": the new one counts as soon as it lands.
      record.baseline = await deps.readSavedLogin(provider, record.env).catch(() => null);
      if (!isLive(record)) return;
      if (record.baseline?.signedIn) {
        finish(record, { state: "failed", message: `${spec.label} still has a saved sign-in ${BRAND.NAME} can't move. Sign out of ${spec.label}, then try again.` });
        return;
      }
    }
    try {
      spawnLogin(record, cli);
    } catch (error) {
      settleSetAside(record, false);
      throw error;
    }
  }

  function spawnLogin(record: LoginRecord, cli: AgentCliLoginCli): void {
    const provider = record.status.provider;
    const spec = SPECS[provider];
    const args = [...cli.leadingArgs, ...spec.args({ kimiRegion: record.kimiRegion })];
    const env: NodeJS.ProcessEnv = { ...record.env, ...cli.env, TERM: "xterm-256color" };
    if (spec.cliFolderOnPath) prependPathEntry(env, path.dirname(cli.command));
    let pty: AgentCliLoginPty;
    try {
      pty = deps.spawnPty(cli.command, args, env);
    } catch (error) {
      // A failed spawn must not stop a sign-in already running for this
      // provider: the new attempt never existed.
      throw new Error(`Could not run the ${spec.label} sign-in (${cli.command}): ${errorMessage(error)}`);
    }
    record.pty = pty;
    record.status.downloading = null;
    // One sign-in per CLI on a machine: a second start replaces the first,
    // now that this one is really running.
    for (const live of logins.values()) {
      if (live !== record && live.status.provider === provider && isLive(live)) {
        // The login it moved aside stays aside for this one: put back now, it
        // would read as this sign-in's new login.
        if (live.setAside && !record.setAside) {
          record.setAside = live.setAside;
          live.setAside = null;
        }
        finish(live, { state: "cancelled", message: "Replaced by a new sign-in." });
      }
    }
    pty.onData((data) => onData(record, spec, data));
    pty.onExit(({ exitCode }) => {
      void onExit(record, exitCode);
    });
    if (trustsFileChange(record)) {
      record.poll = setInterval(() => {
        void pollSavedLogin(record);
      }, pollMs);
      record.poll.unref?.();
    }
  }

  async function start(args: AgentCliLoginStartArgs): Promise<AgentCliLoginStatus> {
    const provider = args?.provider;
    if (!isAgentCliLoginProvider(provider)) {
      throw new Error(`Unknown sign-in ${JSON.stringify(provider)}; one of ${AGENT_CLI_LOGIN_PROVIDERS.join(", ")}.`);
    }
    const spec = SPECS[provider];
    const kimiRegion = parseKimiRegion(provider === "kimi" ? args.kimiRegion : undefined);
    const cliState = deps.resolveCli(provider);
    if (cliState.kind === "blocked") throw new Error(cliState.message);
    const env = deps.baseEnv();
    const baseline = await deps.readSavedLogin(provider, env).catch((error: unknown) => {
      // Without a baseline any login counts as new; say so where it can be seen.
      captureError(error, { level: "warning", fingerprint: ["agent-cli-login", "baseline-read"], tags: { provider } });
      return null;
    });
    const record: LoginRecord = {
      status: {
        loginId: randomUUID(),
        provider,
        state: "running",
        url: null,
        awaitingCode: false,
        opensBrowser: spec.opensBrowser,
        downloading: null,
        output: "",
        startedAt: now().toISOString(),
      },
      kimiRegion,
      env,
      baseline,
      savedLoginRejected: args.savedLoginRejected === true,
      switchAccount: args.switchAccount === true,
      setAside: null,
      pty: null,
      rawOutput: "",
      submittedCodes: [],
      rawSinceSubmit: null,
      keypressSent: false,
      polling: false,
      readFailureReported: false,
      timers: new Set(),
      poll: null,
      cleanup: null,
    };
    // In the list before it launches: a process exit while a dead login is
    // moved aside puts it back (`disposeAll`).
    logins.set(record.status.loginId, record);
    if (cliState.kind === "ready") {
      try {
        await launch(record, cliState.cli);
      } catch (error) {
        logins.delete(record.status.loginId);
        throw error;
      }
    } else {
      // This machine has no copy yet: the sign-in reads as running with the
      // download's line, and starts once the copy lands (or fails with why).
      record.status.downloading = cliState.line;
      void cliState.done
        .then(async (cli) => {
          if (isLive(record)) await launch(record, cli);
        })
        .catch((error: unknown) => {
          if (isLive(record)) finish(record, { state: "failed", message: errorMessage(error) });
        });
    }
    // A login already there may have ended it at once (`launch`).
    if (isLive(record)) {
      // A cloud start's wait asks for one sign-in that lasts its whole wait (at most 30 minutes).
      const limitMs = typeof args.timeoutMs === "number" && args.timeoutMs > timeoutMs ? Math.min(MAX_START_TIMEOUT_MS, args.timeoutMs) : timeoutMs;
      later(record, limitMs, () => {
        if (isLive(record)) finish(record, { state: "failed", message: `The sign-in timed out after ${Math.round(limitMs / 60_000)} minutes.` });
      });
    }
    return snapshot(record);
  }

  function requireLogin(loginId: unknown): LoginRecord {
    const record = logins.get(typeof loginId === "string" ? loginId.trim() : "");
    if (!record) throw new Error("That sign-in is no longer running. Start it again.");
    return record;
  }

  return {
    start,
    status(loginId: string): AgentCliLoginStatus {
      return snapshot(requireLogin(loginId));
    },
    submitCode(loginId: string, code: string): AgentCliLoginStatus {
      const record = requireLogin(loginId);
      writeLoginCode(record, code);
      return snapshot(record);
    },
    cancel(loginId: string): AgentCliLoginStatus {
      const record = requireLogin(loginId);
      if (isLive(record)) finish(record, { state: "cancelled" });
      return snapshot(record);
    },
    disposeAll(): void {
      for (const record of logins.values()) {
        if (isLive(record)) finish(record, { state: "cancelled" }, { sync: true });
        if (record.cleanup) clearTimeout(record.cleanup);
      }
      logins.clear();
    },
  };
}

export type AgentCliLoginRunner = ReturnType<typeof createAgentCliLoginRunner>;
