/**
 * `ade git credential <get|store|erase>`: a git credential helper that answers
 * with ADE's GitHub token for https://github.com, read when git asks
 * (environment, then `gh`, then the token saved in ADE), never stored.
 *
 * Only a clone made on an ADE Cloud computer records it, in that clone's
 * local config (`projectScaffoldService.ts`), so a plain `git push` in a
 * terminal there signs in while no token sits in `.git/config`. On a
 * person's own computer no helper is recorded: ADE's own fetch and push pass
 * the token per command, and the person's own git setup works as in any
 * repository.
 *
 * The recorded entries are an empty `credential.https://github.com.helper`
 * first, which resets the list, then ADE's: git sends `store` to every helper
 * after a request succeeds, so a system or global helper (the image's, a
 * Keychain, Git Credential Manager) would otherwise save ADE's token for
 * every github.com repository. The helper names the launcher by an absolute,
 * sh-quoted path (git runs `!` helpers through `sh`), never a bare `ade`
 * that a terminal's PATH may not have.
 *
 * Git's protocol: key=value lines on stdin ending with a blank line; for
 * `get`, answer `username=` and `password=` lines, or nothing to let git try
 * its next helper. `store` and `erase` are ignored: ADE owns the token.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { ADE_CLI_COMMAND_NAMES } from "../../../../desktop/src/shared/cliCommandNames";
import type { GitTransportMissingReason } from "../../../../desktop/src/shared/github/githubAppGrant";

export const ADE_GIT_CREDENTIAL_HELPER_KEY = "credential.https://github.com.helper";
const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ADE_GIT_CREDENTIAL_HELPER_VALUE_PATTERN = /^!['"]?(.+?)['"]?\s+git\s+credential\s*$/;

/**
 * The launcher an ADE Cloud computer's clone records. First the ADE this
 * brain runs: the entrypoint starts the newer of the image's ADE and the ADE
 * home's (`pick_ade`), so `process.execPath` is the one that knows
 * `ade git credential`. Then the ADE home's `bin/ade` (`ade brain update`),
 * and last the image's `/usr/local/bin/ade`, which can be older. Null when
 * none is an executable file; then no helper is recorded.
 */
export function cloudAdeLauncherPath(
  adeHome: string,
  isExecutable: (file: string) => boolean = isExecutableFile,
  runningExecutable: string = process.execPath,
): string | null {
  const running = (ADE_CLI_COMMAND_NAMES as readonly string[]).includes(path.posix.basename(runningExecutable)) ? runningExecutable : null;
  for (const candidate of [running, path.posix.join(adeHome, "bin", "ade"), "/usr/local/bin/ade"]) {
    if (candidate && isExecutable(candidate)) return candidate;
  }
  return null;
}

function isExecutableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The helper value for a launcher: `!'<path>' git credential`, quoted for `sh`. */
export function adeGitCredentialHelperValue(launcher: string): string {
  return `!'${launcher.replace(/'/g, `'\\''`)}' git credential`;
}

/**
 * Extracts the launcher path from a DAEX git credential helper entry
 * (`!'/opt/ade/bin/ade' git credential`), or null for any other helper.
 */
export function parseAdeGitCredentialHelperLauncher(value: string): string | null {
  const match = ADE_GIT_CREDENTIAL_HELPER_VALUE_PATTERN.exec(value.trim());
  if (!match?.[1]) return null;
  const launcher = match[1].replace(/'\\''/g, "'");
  const base = path.posix.basename(launcher.replace(/\\/g, "/")).replace(/\.(?:exe|cmd|ps1)$/i, "").toLowerCase();
  return (ADE_CLI_COMMAND_NAMES as readonly string[]).includes(base) ? launcher : null;
}

function parseGitCredentialRequest(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line) break;
    const at = line.indexOf("=");
    if (at <= 0) continue;
    fields[line.slice(0, at)] = line.slice(at + 1);
  }
  return fields;
}

function isGithubHttpsRequest(fields: Record<string, string>): boolean {
  if ((fields.protocol ?? "https") !== "https") return false;
  return (fields.host ?? "").toLowerCase() === "github.com";
}

/** GitHub owner from git's optional `path=owner/repo.git` credential field, or null. */
export function githubOwnerFromCredentialPath(credentialPath: string | undefined): string | null {
  const first = (credentialPath ?? "").trim().replace(/^\/+/, "").split("/")[0] ?? "";
  return GITHUB_OWNER_PATTERN.test(first) ? first : null;
}

/** The answer for one request: the token for GitHub over https, else nothing. */
function gitCredentialAnswer(fields: Record<string, string>, token: string | null): string {
  if (!token || !isGithubHttpsRequest(fields)) return "";
  return `username=x-access-token\npassword=${token}\n`;
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  let text = "";
  for await (const chunk of stream) {
    text += typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
    if (/\n\r?\n/.test(text)) break;
  }
  return text;
}

/** Writes and waits until the stream took it, so the process can exit right after. */
function writeAndFlush(stream: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(text, (error?: Error | null) => (error ? reject(error) : resolve()));
  });
}

export type GitCredentialMissingReason = GitTransportMissingReason;

/** Actionable stderr sentence when DAEX has no GitHub credential that can push here. */
export function formatGitCredentialMissingMessage(reason: GitCredentialMissingReason): string {
  switch (reason.kind) {
    case "app_not_installed":
      return `${BRAND.NAME}'s GitHub App isn't installed on ${reason.owner}. Install it on ${reason.owner}, or sign in with \`gh auth login -h github.com -s repo -s workflow\` (or add a personal access token) in Settings › Integrations › GitHub (ade://settings/integrations.github).`;
    case "app_write_not_approved":
      return `${BRAND.NAME}'s GitHub App on ${reason.owner} doesn't have write permission yet. Approve its permissions on GitHub, or connect GitHub CLI / add a token in Settings › Integrations › GitHub (ade://settings/integrations.github).`;
    case "app_needs_reauth":
      return `your ${BRAND.NAME} GitHub sign-in expired. Reconnect GitHub in Settings › Integrations › GitHub (ade://settings/integrations.github).`;
    case "cli_only":
      return `GitHub CLI only mode is on, and no gh sign-in is shared with your ${BRAND.NAME} account. Run \`gh auth login -h github.com -s repo -s workflow\` on your computer, or change it in Settings › Integrations › GitHub (ade://settings/integrations.github).`;
  }
}

/**
 * One line for git's output (git shows a helper's stderr). Only an error
 * code, never the error's message: a parse error can quote what it read.
 */
function failureLine(error: unknown, detail?: string | null): string {
  const cleanDetail = detail?.trim();
  if (cleanDetail) return `daex git credential: ${cleanDetail}\n`;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const why = typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? ` (${code})` : "";
  return `daex git credential: ${BRAND.NAME} has no GitHub sign-in it can use on this computer${why}. Connect GitHub in Settings › Integrations › GitHub (ade://settings/integrations.github).\n`;
}

export async function runGitCredentialHelper(
  operation: string | undefined,
  deps: {
    /** ADE's GitHub token for https://github.com; throws when it has none or can't read it. */
    readToken: (context: { owner: string | null }) => Promise<string | null>;
    /** Optional plain explanation of why no credential could answer (no secrets). */
    describeFailure?: (context: { owner: string | null; error: unknown }) => Promise<string | null> | string | null;
    stdin?: NodeJS.ReadableStream;
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
  },
): Promise<number> {
  const stdin = deps.stdin ?? process.stdin;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const request = await readAll(stdin);
  if (operation !== "get") return 0;
  const fields = parseGitCredentialRequest(request);
  if (!isGithubHttpsRequest(fields)) return 0;
  const owner = githubOwnerFromCredentialPath(fields.path);
  let token: string | null;
  try {
    token = await deps.readToken({ owner });
  } catch (error) {
    let detail: string | null = null;
    try {
      detail = (await deps.describeFailure?.({ owner, error })) ?? null;
    } catch {
      detail = null;
    }
    // Nothing for git: it tries its next helper, or says it couldn't sign in, after this line.
    await writeAndFlush(stderr, failureLine(error, detail));
    return 0;
  }
  const answer = gitCredentialAnswer(fields, token);
  if (answer) await writeAndFlush(stdout, answer);
  return 0;
}

// ---------------------------------------------------------------------------
// Global cloud credential helper + stale local helper repair
// ---------------------------------------------------------------------------

type CredentialHelperState = { v: 1; launcher: string };

export type CloudGitCredentialHelperOutcome =
  | { state: "kept" }
  | { state: "current"; launcher: string }
  | { state: "written"; launcher: string }
  | { state: "skipped"; reason: "no_launcher" }
  | { state: "failed"; error: string };

function runGitConfig(args: string[], cwd: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 10_000, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const code = !error ? 0 : typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 127;
      resolve({ exitCode: code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

function helperStatePath(adeHome: string): string {
  return path.join(adeHome, "cloud", "git-credential-helper.json");
}

function readHelperState(adeHome: string): CredentialHelperState | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(helperStatePath(adeHome), "utf8")) as Partial<CredentialHelperState>;
    return parsed?.v === 1 && typeof parsed.launcher === "string" && parsed.launcher.length > 0
      ? { v: 1, launcher: parsed.launcher }
      : null;
  } catch {
    return null;
  }
}

function writeHelperState(adeHome: string, state: CredentialHelperState): void {
  const file = helperStatePath(adeHome);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error;
  }
}

/** True when every non-empty helper entry in `entries` is DAEX's own helper. */
function entriesAreOnlyOurs(entries: readonly string[], recordedLauncher: string | null): boolean {
  const nonEmpty = entries.filter((entry) => entry.length > 0);
  if (nonEmpty.length === 0) return entries.length === 0;
  return nonEmpty.every((entry) => {
    const launcher = parseAdeGitCredentialHelperLauncher(entry);
    return launcher !== null || (recordedLauncher !== null && entry === adeGitCredentialHelperValue(recordedLauncher));
  });
}

/**
 * Ensures a DAEX Cloud computer has `credential.https://github.com.helper`
 * pointing at its live `ade git credential` launcher in global git config,
 * without overwriting a helper a person set. Covers repos cloned outside
 * `projectScaffoldService` (a scout's workspace, manual clones, submodules,
 * and pre-update clones whose legacy header was cleaned up). Never throws.
 */
export async function ensureCloudGitCredentialHelper(deps: {
  adeHome: string;
  launcher?: string | null;
  isExecutable?: (file: string) => boolean;
  logger?: { info(event: string, data?: unknown): void; warn(event: string, data?: unknown): void };
}): Promise<CloudGitCredentialHelperOutcome> {
  const launcher = deps.launcher !== undefined
    ? deps.launcher
    : cloudAdeLauncherPath(deps.adeHome, deps.isExecutable);
  if (!launcher) return { state: "skipped", reason: "no_launcher" };
  const target = adeGitCredentialHelperValue(launcher);
  try {
    const current = await runGitConfig(["config", "--global", "--get-all", ADE_GIT_CREDENTIAL_HELPER_KEY], os.homedir());
    if (current.exitCode !== 0 && current.exitCode !== 1) {
      throw new Error(`git config --global --get-all exited ${current.exitCode}`);
    }
    const entries = current.exitCode === 1 ? [] : current.stdout.replace(/\r?\n$/, "").split(/\r?\n/);
    const recorded = readHelperState(deps.adeHome);
    if (entries.length > 0 && !entriesAreOnlyOurs(entries, recorded?.launcher ?? null)) {
      return { state: "kept" };
    }
    if (entries.length === 2 && entries[0] === "" && entries[1] === target) {
      if (recorded?.launcher !== launcher) writeHelperState(deps.adeHome, { v: 1, launcher });
      return { state: "current", launcher };
    }
    if (entries.length > 0) {
      const unset = await runGitConfig(["config", "--global", "--unset-all", ADE_GIT_CREDENTIAL_HELPER_KEY], os.homedir());
      if (unset.exitCode !== 0 && unset.exitCode !== 5) {
        throw new Error(`git config --global --unset-all exited ${unset.exitCode}`);
      }
    }
    for (const [index, value] of ["", target].entries()) {
      const add = await runGitConfig(["config", "--global", "--add", ADE_GIT_CREDENTIAL_HELPER_KEY, value], os.homedir());
      if (add.exitCode !== 0) {
        if (index > 0) await runGitConfig(["config", "--global", "--unset-all", ADE_GIT_CREDENTIAL_HELPER_KEY], os.homedir());
        throw new Error(`git config --global --add exited ${add.exitCode}`);
      }
    }
    writeHelperState(deps.adeHome, { v: 1, launcher });
    deps.logger?.info("cloud.git_credential_helper_written", { launcher });
    return { state: "written", launcher };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.logger?.warn("cloud.git_credential_helper_failed", { error: message });
    return { state: "failed", error: message };
  }
}

/**
 * Repairs a clone's local `credential.https://github.com.helper` on a cloud
 * computer when it still names a DAEX launcher that no longer exists (for
 * example after moving a cloud computer whose `~/.ade/bin/ade` stayed behind).
 * Leaves any helper a person configured untouched. Never throws.
 */
export async function repairCloudLocalCredentialHelper(
  rootPath: string,
  deps: {
    launcher: string;
    isExecutable?: (file: string) => boolean;
    logger?: { info(event: string, data?: unknown): void; warn(event: string, data?: unknown): void };
  },
): Promise<"repaired" | "unchanged" | "failed"> {
  const isExec = deps.isExecutable ?? isExecutableFile;
  try {
    const current = await runGitConfig(["config", "--local", "--get-all", ADE_GIT_CREDENTIAL_HELPER_KEY], rootPath);
    if (current.exitCode === 1) return "unchanged";
    if (current.exitCode !== 0) return "failed";
    const entries = current.stdout.replace(/\r?\n$/, "").split(/\r?\n/);
    if (!entriesAreOnlyOurs(entries, null)) return "unchanged";
    const nonEmpty = entries.filter((entry) => entry.length > 0);
    if (nonEmpty.length === 0) return "unchanged";
    const anyMissing = nonEmpty.some((entry) => {
      const recordedLauncher = parseAdeGitCredentialHelperLauncher(entry);
      return recordedLauncher !== null && !isExec(recordedLauncher);
    });
    if (!anyMissing) return "unchanged";
    const target = adeGitCredentialHelperValue(deps.launcher);
    const unset = await runGitConfig(["config", "--local", "--unset-all", ADE_GIT_CREDENTIAL_HELPER_KEY], rootPath);
    if (unset.exitCode !== 0 && unset.exitCode !== 5) return "failed";
    for (const [index, value] of ["", target].entries()) {
      const add = await runGitConfig(["config", "--local", "--add", ADE_GIT_CREDENTIAL_HELPER_KEY, value], rootPath);
      if (add.exitCode !== 0) {
        if (index > 0) await runGitConfig(["config", "--local", "--unset-all", ADE_GIT_CREDENTIAL_HELPER_KEY], rootPath);
        return "failed";
      }
    }
    deps.logger?.info("cloud.git_local_credential_helper_repaired", { rootPath, launcher: deps.launcher });
    return "repaired";
  } catch (error) {
    deps.logger?.warn("cloud.git_local_credential_helper_repair_failed", {
      rootPath,
      error: error instanceof Error ? error.message : String(error),
    });
    return "failed";
  }
}
