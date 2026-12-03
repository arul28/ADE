/**
 * The ADE Cloud iPhone on NoMac (`cloudPhoneDriver.ts` has the shape).
 *
 * The server hands this brain a token for one phone; with it this driver calls
 * the phone's own tools at NoMac directly: `ui_look`, `ui_act`, `app_run`,
 * `app_control`, `app_logs`, `screen_record`, `tests_run`, and the workspace's
 * `/sync/upload` + `/sync/fetch` for a packed checkout or app.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { Readable } from "node:stream";
import {
  CloudPhoneError,
  CloudPhoneGoneError,
  envValues,
  sleep,
  textAnswer,
  type CloudPhoneDriver,
  type CloudPhoneDriverContext,
  type CloudPhoneHeld,
  type CloudPhonePacked,
  type CloudPhoneRead,
  type CloudPhoneToolAnswer,
} from "./cloudPhoneDriver";
import type { CloudPhoneRunEnd } from "./cloudPhoneRun";
import { BRAND } from "../../../shared/brand";

/**
 * One launch argument as this phone's launch reads it back: its launch splits
 * its text into words as a shell does (quotes keep spaces in a word), so a
 * word with a space, a quote or anything else a shell treats specially goes
 * in single quotes, and a single quote in it as `'\''`.
 */
const launchWord = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`);

/**
 * A build's env values as this phone's build takes them: `KEY=VALUE` pairs
 * split by spaces (simulator-use's README: `env: "API_URL=… MODE=test"`), so
 * no value can hold a space (a launch argument can, in quotes). One with a
 * space is refused with a sentence before anything goes up; text that isn't
 * `KEY=VALUE` at all goes as it is, for the phone's own answer. (Its docs set
 * no count limit since 2026-12; the 20 DAEX once held them to is gone.)
 */
function phoneEnv(text: string): { env: string } | { refused: CloudPhoneToolAnswer } {
  const values = envValues(text);
  const names = Object.keys(values);
  if (!names.length) return { env: text };
  const spaced = names.filter((name) => /\s/.test(values[name] ?? ""));
  if (spaced.length) {
    return {
      refused: textAnswer(
        `This cloud iPhone takes env values without spaces, and ${spaced.join(", ")} has one. Pass a value with spaces as a launch argument instead (the app reads it from UserDefaults): ${BRAND.CLI} apple relaunch --bundle-id <id> -- -${spaced[0]} "${values[spaced[0]!]}"`,
        true,
      ),
    };
  }
  return { env: names.map((name) => `${name}=${values[name]}`).join(" ") };
}

const CALL_POLL_MS = 1_000;
/** A fold that timed out is tried once more after this. */
const FOLD_RETRY_MS = 2_000;
/** A tool call or a build job is given this long before ADE stops waiting. */
const TOOL_WAIT_MS = 15 * 60_000;
/**
 * A long build's answer names its job (`Next: job_status {job_id: "…"}`), and
 * one still running says to call job_status again (or job_cancel). The job id
 * is read with any quoting, so a reworded hint still follows the job.
 */
const JOB_PATTERN = /Next:\s*job_status\W{0,8}\{?\s*["']?job_id["']?\s*[:=]\s*["']([A-Za-z0-9_.:-]+)["']/;
/** The tools whose answer can hand over a long job; any other answer (an app's logs) is passed on as it is. */
const JOB_TOOLS = new Set(["app_run", "tests_run", "app_control"]);
const STILL_RUNNING = /\bjob_status again\b|\bor job_cancel\b/i;
const FILE_LINK = /https:\/\/nomac\.app\/api\/v1\/simulator\/files\/[A-Za-z0-9_.-]+/g;

type NomacAnswer = { status: number; body: Record<string, unknown> | null };

/** NoMac's states of a phone that still runs. */
const LIVE_STATES = new Set(["queued", "provisioning", "ready"]);

/** Answers to a phone tool call that mean the phone is gone (ended, its token no longer good). */
const PHONE_GONE = new Set([401, 404, 409, 410]);
const isGone = (status: number): boolean => PHONE_GONE.has(status);

/** Why and when a NoMac session ended, as it answers it. */
function endOf(session: Record<string, unknown>): CloudPhoneRunEnd {
  const ended = session.ended as { reason?: unknown; at?: unknown } | null | undefined;
  const why = [ended?.reason, session.end_reason, session.failure_code].find((value): value is string => typeof value === "string" && value.length > 0) ?? null;
  const at = [ended?.at, session.shutdown_at].map((value) => (typeof value === "string" ? Date.parse(value) : Number.NaN)).find(Number.isFinite) ?? null;
  return { why, at };
}

/** A session read in the driver's words. 409 (busy with another call) still runs: unreadable, never gone. */
function readOf(answer: NomacAnswer): CloudPhoneRead {
  const session = answer.body?.session as Record<string, unknown> | undefined;
  const state = session && typeof session === "object" ? session.state : undefined;
  if (answer.status === 200 && typeof state === "string") {
    if (state === "ready") return { state: "ready" };
    return LIVE_STATES.has(state) ? { state: "starting" } : { state: "ended", end: endOf(session!) };
  }
  const code = `http_${answer.status}`;
  return answer.status === 401 || answer.status === 404 || answer.status === 410 ? { state: "gone", code } : { state: "unreadable", code };
}

/**
 * NoMac's hints name its own tools ("use ui_look with screenshot"), which an
 * agent here cannot call: each becomes the `ade apple` command that does it.
 * Most specific first.
 */
const NOMAC_TOOL_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/`?\bui_look`?(?:\s*[({]\s*|\s+with\s+)`?screenshot(?:_file)?`?(?:\s*[:=]\s*true)?(?:\s*[)}])?`?/gi, `\`${BRAND.CLI} apple screenshot\``],
  [/`?\bui_look\b`?/g, `\`${BRAND.CLI} apple snapshot\``],
  [/`?\bui_act\b`?/g, `\`${BRAND.CLI} apple act\``],
  [/`?\bapp_logs\b`?/g, `\`${BRAND.CLI} apple logs\``],
  [/`?\bapp_run\b`?/g, `\`${BRAND.CLI} apple launch\``],
  [/`?\bscreen_record\b`?/g, `\`${BRAND.CLI} apple record start\``],
  [/`?\btests_run\b`?/g, `\`${BRAND.CLI} apple test\``],
  [/\bPass path:/g, "Pass --path <folder>:"],
];

/**
 * A tool's answer with NoMac's tool names as DAEX commands. Its text is what the phone read from the person's app
 * (screen text, labels, logs, build output), so NoMac's name is never taken out of it: a value of the person's own
 * may be that word. NoMac's refusals are made nameless where they come in (`failureOf`, `CloudPhoneError`).
 */
function withAdeToolNames(text: string): string {
  let out = text;
  for (const [pattern, words] of NOMAC_TOOL_WORDS) out = out.replace(pattern, words);
  return out;
}

function answerOf(body: Record<string, unknown> | null): CloudPhoneToolAnswer {
  const result = body?.result as { content?: unknown; isError?: unknown } | undefined;
  const content = Array.isArray(result?.content) ? result.content as Array<Record<string, unknown>> : [];
  const text = content.filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text as string).join("\n");
  const images = content.flatMap((block) => block.type === "image" && typeof block.data === "string"
    ? [{ mimeType: typeof block.mimeType === "string" ? block.mimeType : "image/jpeg", data: block.data }]
    : []);
  const notice = body?.stop_notice as { message?: unknown } | null | undefined;
  return {
    text,
    failed: result?.isError === true,
    links: [...new Set(text.match(FILE_LINK) ?? [])],
    images,
    stopNotice: typeof notice?.message === "string" ? notice.message : null,
  };
}

/** The bundle id an install answer names, when it names one. */
function bundleIdOf(text: string): string | null {
  const named = /bundle(?:\s*id)?\s*[:=]?\s*([A-Za-z][\w-]*(?:\.[\w-]+)+)/i.exec(text)?.[1];
  if (named) return named;
  // NoMac's own wording elsewhere: "installed dev.example.App." (app_run).
  const installed = /\binstalled\s+([A-Za-z][\w-]*(?:\.[\w-]+){2,})/i.exec(text)?.[1];
  if (installed) return installed.replace(/\.$/, "");
  return /\(([A-Za-z][\w-]*(?:\.[\w-]+){2,})\)/.exec(text)?.[1] ?? null;
}

/** That folder in the phone's unpacked copy. */
const onPhone = (uploadedRoot: string, sub: string | undefined): string => (sub ? `${uploadedRoot}/${sub.replace(/\\/g, "/")}` : uploadedRoot);

export function createNomacDriver(ctx: CloudPhoneDriverContext): CloudPhoneDriver {
  const { fetcher } = ctx;

  /** One call to the phone's NoMac session. A POST that must run once passes an `idempotencyKey` (`newKey()`, or one its retries share). */
  async function nomac(phone: CloudPhoneHeld, method: string, route: string, body?: unknown, idempotencyKey?: string): Promise<NomacAnswer> {
    if (phone.provider !== "nomac") throw new CloudPhoneError("This cloud iPhone takes its calls another way.", "wrong_provider");
    const response = await fetcher(`${phone.apiBase}/sessions/${encodeURIComponent(phone.phoneId)}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${phone.token}`,
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(90_000),
      redirect: "error",
    });
    const parsed = await response.json().catch(() => null) as unknown;
    return { status: response.status, body: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null };
  }

  const newKey = (): string => `ade-${randomUUID()}`;

  function failureOf(answer: NomacAnswer, doing: string): CloudPhoneError {
    const error = answer.body?.error as { code?: unknown; message?: unknown } | string | undefined;
    const code = typeof error === "string" ? error : typeof error?.code === "string" ? error.code : `http_${answer.status}`;
    const message = typeof answer.body?.message === "string"
      ? answer.body.message
      : typeof error === "object" && typeof error?.message === "string" ? error.message : null;
    // The answer's keys (never its values): a 200 with no result says what NoMac sent instead.
    ctx.logger?.warn?.("cloud_phone.call_failed", { doing, status: answer.status, code, bodyKeys: answer.body ? Object.keys(answer.body).slice(0, 12) : null });
    return new CloudPhoneError(message ? `${doing}: ${message}` : `${doing} failed (${code}).`, code);
  }

  /** A tool call NoMac held past 45 s answers `running` with its id: read it back until it ends, within `by`. */
  async function calledThrough(phone: CloudPhoneHeld, first: NomacAnswer, doing: string, by: number): Promise<NomacAnswer> {
    let answer = first;
    while (answer.status === 200 && answer.body?.state === "running" && typeof answer.body.id === "string") {
      if (Date.now() >= by) throw new CloudPhoneError(`${doing} is still running after 15 minutes.`, "tool_timeout");
      await sleep(CALL_POLL_MS);
      answer = await nomac(phone, "GET", `/calls/${encodeURIComponent(answer.body.id)}`);
    }
    return answer;
  }

  /**
   * Runs one of the phone's tools to its end: a call past 45 s is read back, a
   * build past 40 s is followed as a job. A phone that ended before the first
   * call answers `CloudPhoneGoneError`, and the service tries a fresh one.
   */
  async function tool(phone: CloudPhoneHeld, name: string, args: Record<string, unknown>, doing: string): Promise<CloudPhoneToolAnswer> {
    const by = Date.now() + TOOL_WAIT_MS;
    let answer = await nomac(phone, "POST", `/tools/${name}`, args, newKey());
    if (isGone(answer.status)) throw new CloudPhoneGoneError();
    if (answer.status === 200) ctx.touched(phone);
    answer = await calledThrough(phone, answer, doing, by);
    if (answer.status !== 200 || !answer.body?.result) throw failureOf(answer, doing);
    let result = answerOf(answer.body);
    // A long build answers with a job; job_status waits up to 40 s a call.
    let job = JOB_TOOLS.has(name) ? JOB_PATTERN.exec(result.text)?.[1] ?? null : null;
    while (job) {
      if (Date.now() >= by) throw new CloudPhoneError(`${doing} is still running after 15 minutes.`, "tool_timeout");
      // job_status is a tool call too: one that runs past 45 s is read back like any other.
      const next = await calledThrough(phone, await nomac(phone, "POST", "/tools/job_status", { job_id: job }, newKey()), doing, by);
      if (next.status !== 200 || !next.body?.result) throw failureOf(next, doing);
      ctx.touched(phone);
      result = answerOf(next.body);
      job = STILL_RUNNING.test(result.text) ? job : null;
    }
    return { ...result, text: withAdeToolNames(result.text) };
  }

  /** Uploads a packed archive with the closed link, then has the phone unpack it under `name`. */
  async function uploadPacked(phone: CloudPhoneHeld, packed: CloudPhonePacked, name: string, what: string): Promise<{ root: string; app: string | null }> {
    const link = await nomac(phone, "POST", "/sync/upload", { size: packed.size, sha256: packed.sha256 });
    const uploadUrl = link.body?.upload_url;
    if (link.status !== 200 || typeof uploadUrl !== "string" || !uploadUrl.startsWith("https://")) throw failureOf(link, `Uploading ${what}`);
    // Streamed from disk with its length: up to 2 GB is never held in memory.
    const put = await fetcher(uploadUrl, {
      method: "PUT",
      headers: { "content-length": String(packed.size) },
      body: Readable.toWeb(fs.createReadStream(packed.file)) as unknown as BodyInit,
      duplex: "half",
      signal: AbortSignal.timeout(30 * 60_000),
    } as RequestInit);
    if (!put.ok) throw new CloudPhoneError(`Uploading ${what} failed (${put.status}).`, "upload_failed");
    // The same content unpacked under another name is another fetch; a retry of this one keeps its key.
    const key = `ade-fetch-${createHash("sha256").update(`${packed.sha256}\0${name}`).digest("hex").slice(0, 32)}`;
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const response = await nomac(phone, "POST", "/sync/fetch", { sha256: packed.sha256, name }, key);
      const body = response.body;
      if (response.status !== 200) throw failureOf(response, `Unpacking ${what}`);
      if (body?.state === "failed") throw new CloudPhoneError(`Unpacking ${what} failed: ${String(body.error ?? "unknown")}.`, "fetch_failed");
      if (body?.state !== "running" && typeof body?.root === "string") {
        return { root: body.root, app: typeof body.app === "string" ? body.app : null };
      }
      await sleep(CALL_POLL_MS);
    }
    throw new CloudPhoneError(`Unpacking ${what} took over 10 minutes.`, "fetch_timeout");
  }

  /** Downloads a file link the phone answered (7 days for screenshots and recordings). */
  async function download(link: string, what: string): Promise<Buffer> {
    const response = await fetcher(link, { signal: AbortSignal.timeout(5 * 60_000) });
    if (!response.ok) throw new CloudPhoneError(`Downloading the ${what} failed (${response.status}).`, "download_failed");
    return Buffer.from(await response.arrayBuffer());
  }

  return {
    async read(phone) {
      return readOf(await nomac(phone, "GET", ""));
    },

    async keepAlive(phone) {
      const answer = await nomac(phone, "POST", "/tools/ui_look", {}, newKey());
      if (answer.status === 200) return "alive";
      if (isGone(answer.status)) return "gone";
      throw failureOf(answer, "Keeping the cloud iPhone awake");
    },

    look(phone, input) {
      return tool(phone, "ui_look", { ...(input.find ? { find: input.find } : {}), ...(input.screenshot ? { screenshot: true } : {}), ...(input.full ? { full: true } : {}) }, "Reading the screen");
    },

    act(phone, steps) {
      return tool(phone, "ui_act", { steps }, "Acting on the screen");
    },

    async screenshot(phone) {
      const answer = await tool(phone, "ui_look", { screenshot_file: true }, "Taking a screenshot");
      const found = answer.links.find((candidate) => /\.png/i.test(Buffer.from(candidate.split("/files/")[1]?.split(".")[0] ?? "", "base64url").toString("utf8"))) ?? answer.links[0];
      if (!found) throw new CloudPhoneError("The cloud iPhone did not answer with a screenshot.", "no_screenshot");
      return { bytes: await download(found, "screenshot"), link: found };
    },

    async run(phone, input) {
      // Before the upload: env values this phone can't take cost no upload and no build.
      const env = input.env ? phoneEnv(input.env) : null;
      if (env && "refused" in env) return env.refused;
      const placed = await uploadPacked(phone, input.project, input.name, "the project");
      return tool(phone, "app_run", {
        path: onPhone(placed.root, input.sub),
        ...(input.scheme ? { scheme: input.scheme } : {}),
        ...(input.configuration ? { configuration: input.configuration } : {}),
        ...(env ? { env: env.env } : {}),
        ...(input.clean ? { clean: true } : {}),
      }, "Building and running the app");
    },

    async install(phone, input) {
      const placed = await uploadPacked(phone, input.app, "app", "the app");
      if (!placed.app) throw new CloudPhoneError("The phone did not find a .app in what was uploaded.", "fetch_failed");
      const answer = await tool(phone, "app_control", { action: "install", app: placed.app }, "Installing the app");
      return { answer, bundleId: bundleIdOf(answer.text) };
    },

    async control(phone, input) {
      // A Duo's fold is `device_use` with `fold`, which answers once that screen is in use (simulator-use's README).
      if (input.action === "fold") {
        const pose = (input.value ?? "").toLowerCase();
        if (pose !== "closed" && pose !== "book" && pose !== "open") return textAnswer("fold is closed, book or open.", true);
        if (phone.device !== "iphone-duo") return textAnswer(`Only an iPhone Duo folds, and this cloud iPhone is ${phone.device}. ${BRAND.CLI} apple stop, then ${BRAND.CLI} apple start --device iphone-duo.`, true);
        let answer = await tool(phone, "device_use", { fold: pose }, "Folding the phone");
        // A fold right after the boot can time out before the hinge settles (seen 2026-12-03): a pose is safe to set
        // again, so once more after a moment.
        if (answer.failed && /did not finish in time|deadline/i.test(answer.text)) {
          await sleep(FOLD_RETRY_MS);
          answer = await tool(phone, "device_use", { fold: pose }, "Folding the phone");
        }
        if (!answer.failed) phone.fold = pose;
        return answer;
      }
      // This phone's launch of an installed app takes launch arguments and no env values: said, never dropped quietly.
      // Its build sets them, and every later launch of the app keeps them (`ade apple launch --env`).
      if (input.env) {
        return textAnswer(`This cloud iPhone sets env values with a build: ${BRAND.CLI} apple launch --env KEY=VALUE builds and starts the app with them, and its later launches keep them. A launch of an installed app takes launch arguments (after --).`, true);
      }
      // The tokens (one argument each) quoted as its launch reads them back; an older brain sends only `value`, joined.
      const value = input.args?.length ? input.args.map(launchWord).join(" ") : input.value;
      return tool(phone, "app_control", { action: input.action, ...(value !== undefined ? { value } : {}), ...(input.app ? { app: input.app } : {}) }, `The phone's ${input.action}`);
    },

    logs(phone, input) {
      return tool(phone, "app_logs", {
        ...(input.app ? { app: input.app } : {}),
        ...(input.since ? { since: input.since } : {}),
        ...(input.grep ? { grep: input.grep } : {}),
        ...(input.waitFor ? { wait_for: input.waitFor } : {}),
        ...(input.crashes ? { crashes: true } : {}),
      }, "Reading the app's logs");
    },

    async record(phone, action) {
      const answer = await tool(phone, "screen_record", { action }, action === "start" ? "Starting a recording" : "Stopping the recording");
      const link = action === "stop" ? answer.links[0] ?? null : null;
      if (!link || answer.failed) return { answer, video: null };
      return { answer, video: { bytes: await download(link, "recording"), extension: "mp4" } };
    },

    async test(phone, input) {
      const placed = await uploadPacked(phone, input.project, input.name, "the project");
      return tool(phone, "tests_run", {
        path: onPhone(placed.root, input.sub),
        ...(input.scheme ? { scheme: input.scheme } : {}),
        ...(input.only ? { only: input.only } : {}),
      }, "Running the tests");
    },
  };
}
