import { execFileSync } from "node:child_process";
import path from "node:path";
import { proofCitationMarkdown } from "../../desktop/src/shared/proofCitation";
import { CLOUD_PHONE_BUILD_TIMEOUT_MS, CLOUD_PHONE_CALL_TIMEOUT_MS, CLOUD_PHONE_IDLE_SECONDS, CLOUD_PHONE_MAX_MINUTES } from "../../desktop/src/shared/cloudPhone";
import { CLOUD_PHONE_ABILITIES, CLOUD_PHONE_ABILITY_WORDS, CLOUD_PHONE_DEVICES, CLOUD_PHONE_FOLDS, cloudPhoneAbilitiesOf, isCloudPhoneDevice } from "../../account-directory/src/cloud/contract";
import {
  CLI_COMMAND_ALIASES,
  CliToolError,
  CliUsageError,
  actionStep,
  asString,
  executePlan,
  formatOutput,
  isRecord,
  resolveRoots,
  unwrapActionEnvelope,
  type CliPlan,
  type GlobalOptions,
  type JsonObject,
  type ParsedCli,
} from "./cli";
import { BRAND } from "../../desktop/src/shared/brand";

/* ──────────────────────────────────────────────────────────────────────────
   `ade apple …` on the ADE Cloud iPhone (`ios@cloud`).

   A chat that chose `ade devices use ios@cloud` (or one command with
   `--machine cloud`) drives the account's cloud iPhone with the same verbs it
   uses on a Mac's simulator. Each verb becomes one `cloud_phone` action on
   THIS machine's brain, which holds the phone's token and talks to the phone
   (`cloudPhoneService`). The phone reads its screen as text and acts by
   label; a build uploads this checkout and builds it with Xcode there, so a
   Windows or Linux machine builds and runs an iPhone app.

   Verbs a cloud phone has no answer for (iPad windows, leases, simulator
   management) and Mac-only flags (`--device-type`, `--udid`, …) say so
   instead of guessing or being dropped. The Duo folds closed, book or open
   (`fold`), as the Mac's does.
   ────────────────────────────────────────────────────────────────────────── */

/**
 * One command's words and flags. `root`: the checkout a build or test run
 * uploads, as every other command resolves it (`--project-root`, an account
 * project, the lane's worktree, else this folder's repository).
 */
type Args = { words: string[]; flags: Map<string, string | true>; afterDashes: string[]; root: () => string };

/** A flag's value; `--env` repeats (`--env A=1 --env B=2`), its values joined as one list, never the last alone. */
function setFlag(flags: Map<string, string | true>, name: string, value: string): void {
  const before = flags.get(name);
  flags.set(name, name === "--env" && typeof before === "string" ? `${before} ${value}` : value);
}

/** Words, `--flag value` / `--flag=value` / bare `--flag`, and everything after `--` (an app's launch arguments). */
function readArgs(tokens: string[], valueFlags: ReadonlySet<string>, root: () => string): Args {
  const words: string[] = [];
  const flags = new Map<string, string | true>();
  const end = tokens.indexOf("--");
  const head = end >= 0 ? tokens.slice(0, end) : tokens;
  for (let index = 0; index < head.length; index += 1) {
    const token = head[index]!;
    if (!token.startsWith("--")) {
      words.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    if (eq > 0) {
      setFlag(flags, token.slice(0, eq), token.slice(eq + 1));
    } else if (valueFlags.has(token) && index + 1 < head.length) {
      setFlag(flags, token, head[index + 1]!);
      index += 1;
    } else {
      flags.set(token, true);
    }
  }
  return { words, flags, afterDashes: end >= 0 ? tokens.slice(end + 1) : [], root };
}

/**
 * Every flag that takes a value. `flag()` reads only these (its type says so),
 * so a flag can't be read without the parser knowing it takes the next word.
 */
const VALUE_FLAGS = [
  "--label", "--id", "--find", "--out", "--caption", "--path", "--project", "--scheme", "--target", "--configuration",
  "--bundle-id", "--app", "--grep", "--since", "--wait-for", "--timeout-ms", "--hold-ms", "--duration-ms", "--device",
  "--only", "--env", "--value", "--url", "--needs", "--seconds", "--xcode",
] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];
const VALUE_FLAG_SET: ReadonlySet<string> = new Set(VALUE_FLAGS);

const flag = (args: Args, name: ValueFlag): string | null => {
  const value = args.flags.get(name);
  return typeof value === "string" ? value : null;
};

/** A label or typed text for a step: quoted as JSON so spaces, quotes and `#` stay one value. */
const quoted = (text: string): string => JSON.stringify(text);

function target(args: Args, verb: string): string {
  const id = flag(args, "--id");
  if (id) return `#${/\s/.test(id) ? quoted(id) : id}`;
  const label = flag(args, "--label") ?? args.words.join(" ");
  if (!label.trim()) throw new CliUsageError(`daex apple ${verb} on the ${BRAND.CLOUD_NAME} iPhone takes --label "<text>" or --id <accessibility id>.`);
  return quoted(label);
}

function point(args: Args, verb: string): string {
  const [x, y] = args.words.map(Number);
  if (args.words.length < 2 || !Number.isFinite(x) || !Number.isFinite(y)) throw new CliUsageError(`daex apple ${verb} <x> <y> (points, as snapshot prints them).`);
  return `@${x},${y}`;
}

type Call = {
  action: string;
  args: JsonObject;
  timeoutMs: number;
  label: string;
  /** The answer as text, when this verb reads it its own way (`foreground` reads `look`'s first line). */
  format?: (value: Record<string, unknown>) => string;
};

/** The chat and lane this command runs for, so a capture is theirs in the proof drawer. */
function proofOwners(): JsonObject {
  const chatSessionId = process.env.ADE_CHAT_SESSION_ID?.trim();
  const laneId = process.env.ADE_LANE_ID?.trim();
  return { ...(chatSessionId ? { chatSessionId } : {}), ...(laneId ? { laneId } : {}) };
}

const KEY_STEPS: Readonly<Record<string, string>> = {
  return: "return", enter: "return", escape: "escape", esc: "escape", delete: "delete", backspace: "delete", tab: "tab", space: "space",
  up: "up", down: "down", left: "left", right: "right", home: "home", end: "end", pageup: "pageup", pagedown: "pagedown",
};
/** `--cmd`, `--shift`, `--alt`, `--ctrl` as a chord's words (`cmd+shift+k`). */
const KEY_MODIFIERS = ["--cmd", "--shift", "--alt", "--ctrl"] as const;

/** The cloud iPhone's models, as one sentence names them. */
const MODELS_WORDS = `${CLOUD_PHONE_DEVICES.join(", ")} (iPhone 17 Pro, its Pro Max, the foldable iPhone Duo, and an iPad Pro)`;

/** `start`'s own flags; a Mac's (`--device-type`, `--runtime`, `--udid`, …) are refused by name, never dropped. */
const START_FLAGS = new Set(["--device", "--needs"]);
const DIRECTIONS = new Set(["up", "down", "left", "right"]);

/** An app already on the phone, started with its launch arguments (after `--`, one token each) and `--env` values. */
function relaunchCall(args: Args, label: string): Call {
  const app = flag(args, "--bundle-id");
  const env = flag(args, "--env");
  return {
    action: "control",
    // The tokens, and joined as `value` too: a brain from before `args` reads only that (and takes 4,000 characters at most).
    args: {
      action: "launch",
      ...(app ? { app } : {}),
      ...(args.afterDashes.length ? { args: args.afterDashes, ...(args.afterDashes.join(" ").length <= 4_000 ? { value: args.afterDashes.join(" ") } : {}) } : {}),
      ...(env ? { env } : {}),
    },
    timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS,
    label,
  };
}

/** The project a build uploads: `--path` (or `--project`), `--scheme`, `--configuration`, `--xcode`, `--clean`. */
function buildArgs(args: Args): JsonObject {
  const sub = flag(args, "--path") ?? flag(args, "--project");
  const scheme = flag(args, "--scheme") ?? flag(args, "--target");
  const configuration = flag(args, "--configuration");
  const xcode = flag(args, "--xcode");
  return { root: args.root(), ...(sub ? { path: sub } : {}), ...(scheme ? { scheme } : {}), ...(configuration ? { configuration } : {}), ...(xcode ? { xcode } : {}), ...(args.flags.has("--clean") ? { clean: true } : {}) };
}

/** `launch` (and `install` with no `--app`): pack this checkout and build it there. */
function launchCall(args: Args): Call {
  if (args.flags.has("--no-build")) {
    if (!flag(args, "--bundle-id")) throw new CliUsageError(`daex apple launch --no-build --bundle-id <id> on the ${BRAND.CLOUD_NAME} iPhone.`);
    return relaunchCall(args, "launch");
  }
  // A build installs and starts the app as it is: arguments go with a launch of the installed app, never dropped quietly.
  if (args.afterDashes.length) {
    throw new CliUsageError(`daex apple launch builds and starts the app without launch arguments. Build first (daex apple launch without -- …), then start it with them: daex apple relaunch --bundle-id <id> -- ${args.afterDashes.join(" ")}`);
  }
  const env = flag(args, "--env");
  return {
    action: "launch",
    args: { ...buildArgs(args), ...(env ? { env } : {}) },
    timeoutMs: CLOUD_PHONE_BUILD_TIMEOUT_MS,
    label: "build and run on the cloud iPhone",
  };
}

const act = (steps: string[], label: string): Call => ({ action: "act", args: { steps }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label });

/** A Simulator `.app` built elsewhere (`install --app`, `install-app`), uploaded and installed. */
function installAppCall(args: Args, app: string): Call {
  return {
    action: "installApp",
    args: { appPath: path.resolve(app), ...(args.flags.has("--no-launch") ? { launch: false } : {}) },
    timeoutMs: CLOUD_PHONE_BUILD_TIMEOUT_MS,
    label: "install the app on the cloud iPhone",
  };
}

function swipeCall(args: Args, verb: string): Call {
  const direction = (args.words[0] ?? "").toLowerCase();
  if (!DIRECTIONS.has(direction)) throw new CliUsageError(`daex apple ${verb} <up|down|left|right> [--label "<on this element>"] on the ${BRAND.CLOUD_NAME} iPhone.`);
  const on = flag(args, "--label") || flag(args, "--id") ? ` ${target(args, verb)}` : "";
  return act([`${verb} ${direction}${on}`], verb);
}

function testsCall(args: Args): Call {
  const sub = flag(args, "--path");
  const scheme = flag(args, "--scheme");
  const only = flag(args, "--only");
  return { action: "runTests", args: { root: args.root(), ...(sub ? { path: sub } : {}), ...(scheme ? { scheme } : {}), ...(only ? { only } : {}) }, timeoutMs: CLOUD_PHONE_BUILD_TIMEOUT_MS, label: "tests" };
}

/** Each `ade apple` verb the cloud iPhone answers, as one `cloud_phone` call. The refusal lists these keys. */
const VERBS: Readonly<Record<string, (args: Args, verb: string) => Call>> = {
  status: () => ({ action: "getStatus", args: {}, timeoutMs: 20_000, label: "cloud iPhone status" }),
  start: (args) => {
    const foreign = [...args.flags.keys()].filter((name) => !START_FLAGS.has(name));
    if (foreign.length || args.words.length) {
      const named = foreign.length ? foreign.join(", ") : args.words.join(" ");
      throw new CliToolError(`daex apple start on the ${BRAND.CLOUD_NAME} iPhone takes --device <model> only (${named} is a Mac simulator's). The models: ${MODELS_WORDS}. For any other simulator, use a Mac: daex devices use ios@<Mac>.`, { verb: "start" });
    }
    const device = flag(args, "--device");
    if (device !== null && !isCloudPhoneDevice(device)) {
      throw new CliToolError(`daex apple start --device takes one of the ${BRAND.CLOUD_NAME} iPhone's models: ${MODELS_WORDS}. For any other simulator, use a Mac: daex devices use ios@<Mac>.`, { verb: "start" });
    }
    // Old scripts pass --needs: still sent (the brain refuses a phone that lacks one), never a way to pick a phone.
    const needs = (flag(args, "--needs") ?? "").split(/[,\s]+/).filter(Boolean);
    return { action: "start", args: { ...(device ? { device } : {}), ...(needs.length ? { needs } : {}) }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "start the cloud iPhone" };
  },
  stop: () => ({ action: "stop", args: {}, timeoutMs: 30_000, label: "stop the cloud iPhone" }),
  snapshot: (args) => {
    const find = flag(args, "--find");
    return { action: "look", args: { ...(find ? { find } : {}), ...(args.flags.has("--full") ? { full: true } : {}) }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "read the screen" };
  },
  // Which app is in front: the screen text's first line names it.
  foreground: () => ({ action: "look", args: {}, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "the app in front", format: foregroundText }),
  "tap-element": (args, verb) => {
    const hold = Number(flag(args, "--hold-ms"));
    return act([Number.isFinite(hold) && hold > 0 ? `hold ${target(args, verb)} ${Math.min(10, Math.max(0.1, hold / 1000))}` : `tap ${target(args, verb)}`], "tap");
  },
  tap: (args, verb) => act([`tap ${point(args, verb)}`], "tap"),
  "long-press": (args, verb) => {
    const ms = Number(flag(args, "--duration-ms") ?? 1000);
    return act([`hold ${point(args, verb)} ${Math.min(10, Math.max(0.1, (Number.isFinite(ms) ? ms : 1000) / 1000))}`], "long press");
  },
  type: (args) => {
    const text = args.words.join(" ");
    if (!text) throw new CliUsageError("daex apple type \"<text>\" [--submit]");
    return act(args.flags.has("--submit") ? [`type ${quoted(text)}`, "key return"] : [`type ${quoted(text)}`], "type");
  },
  key: (args, verb) => {
    const word = (args.words[0] ?? "").toLowerCase();
    const modifiers = KEY_MODIFIERS.filter((name) => args.flags.has(name)).map((name) => name.slice(2));
    // A letter or digit goes only in a chord (`daex apple key k --cmd`).
    const key = KEY_STEPS[word] ?? (modifiers.length && /^[a-z0-9]$/.test(word) ? word : null);
    if (!key) {
      throw new CliToolError(`The ${BRAND.CLOUD_NAME} iPhone presses return, escape, delete, tab, space, up, down, left, right, home, end, pageup and pagedown, and with --cmd, --shift, --alt or --ctrl a chord (daex apple key k --cmd) where the phone does chords. Type text with daex apple type.`, { verb });
    }
    return act([`key ${[...modifiers, key].join("+")}`], "key");
  },
  pinch: (args, verb) => {
    // `pinch 2 --label "Map"` or `pinch 0.5 200 400`: above 1 zooms in, below 1 out.
    const [scaleWord, ...rest] = args.words;
    const scale = Number(scaleWord);
    if (!Number.isFinite(scale) || scale <= 0 || scale > 10) throw new CliUsageError("daex apple pinch <scale> [--label \"<element>\" | <x> <y>]: 2 zooms in, 0.5 out (a cloud iPhone that does multi-touch).");
    const at = flag(args, "--label") || flag(args, "--id") ? target(args, verb) : rest.length >= 2 ? point({ ...args, words: rest }, verb) : null;
    if (!at) throw new CliUsageError("daex apple pinch <scale> --label \"<element>\" (or <x> <y> in points).");
    return act([`pinch ${at} ${scale}`], "pinch");
  },
  swipe: swipeCall,
  scroll: swipeCall,
  button: (args, verb) => {
    const which = (args.words[0] ?? "").toLowerCase();
    if (which !== "home") throw new CliToolError(`The ${BRAND.CLOUD_NAME} iPhone has the home button (daex apple button home).`, { verb });
    return act(["home"], "home");
  },
  "wait-for-element": (args, verb) => {
    const seconds = Math.min(30, Math.max(1, Math.round(Number(flag(args, "--timeout-ms") ?? 5000) / 1000) || 5));
    return act([`wait ${target(args, verb)} ${seconds}`], "wait");
  },
  screenshot: (args) => {
    const out = flag(args, "--out");
    const caption = flag(args, "--caption");
    return {
      action: "screenshot",
      args: { ...proofOwners(), ...(out ? { outPath: path.resolve(out) } : {}), ...(caption ? { caption } : {}), ...(args.flags.has("--no-proof") ? { noProof: true } : {}) },
      timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS,
      label: "screenshot",
    };
  },
  launch: launchCall,
  open: launchCall,
  // With no --app, `install` builds this checkout there, like `launch`.
  install: (args) => {
    const app = flag(args, "--app");
    return app ? installAppCall(args, app) : launchCall(args);
  },
  "install-app": (args) => {
    const app = flag(args, "--app");
    if (!app) throw new CliUsageError(`daex apple install-app --app <path to a Simulator .app> on the ${BRAND.CLOUD_NAME} iPhone.`);
    return installAppCall(args, app);
  },
  relaunch: (args) => relaunchCall(args, "relaunch"),
  // A compile check with no phone: the build alone, where builds run before the phone (status says).
  build: (args) => ({ action: "build", args: buildArgs(args), timeoutMs: CLOUD_PHONE_BUILD_TIMEOUT_MS, label: "build with no cloud iPhone" }),
  "build-log": (args) => {
    const job = args.words[0];
    if (!job) throw new CliUsageError("daex apple build-log <build id> [--out <file>] [--grep <pattern>] (a failed build's answer names its id).");
    const out = flag(args, "--out");
    const grep = flag(args, "--grep");
    return { action: "buildLog", args: { job, ...(out ? { outPath: path.resolve(out) } : {}), ...(grep ? { grep } : {}) }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "build log" };
  },
  // The Mac's own verbs for these, so one command works on both.
  appearance: (args) => {
    const mode = (args.words[0] ?? "").toLowerCase();
    if (mode !== "dark" && mode !== "light") throw new CliUsageError("daex apple appearance dark|light");
    return { action: "control", args: { action: "appearance", value: mode }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "appearance" };
  },
  "content-size": (args) => {
    const size = args.words[0];
    if (!size) throw new CliUsageError("daex apple content-size <xs … xxxl, ax-m … ax-xxxl, or a scale from 0.5 to 2>");
    return { action: "control", args: { action: "text_size", value: size }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "text size" };
  },
  uninstall: (args) => {
    const app = flag(args, "--bundle-id") ?? flag(args, "--app");
    if (!app) throw new CliUsageError("daex apple uninstall --bundle-id <id>");
    return { action: "control", args: { action: "uninstall", app }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "uninstall" };
  },
  // The Mac's `fold` verb: closed, book or open (laptop and tent are hinge angles only a Mac's Duo takes).
  fold: (args, verb) => {
    const pose = (args.words[0] ?? "").toLowerCase();
    if (!(CLOUD_PHONE_FOLDS as readonly string[]).includes(pose)) {
      throw new CliToolError(`daex apple fold on the ${BRAND.CLOUD_NAME} iPhone Duo takes ${CLOUD_PHONE_FOLDS.join(", ")}${pose ? ` (${pose} and hinge angles are a Mac simulator's: daex devices use ios@<Mac>)` : ""}. Some cloud iPhone Duos fold only closed and open.`, { verb });
    }
    return { action: "control", args: { action: "fold", value: pose }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: `fold ${pose}` };
  },
  // Which screen of a Duo is in use, from the status (never starts a phone).
  posture: () => ({ action: "getStatus", args: {}, timeoutMs: 20_000, label: "posture", format: postureText }),
  terminate: (args) => {
    const app = flag(args, "--bundle-id");
    return { action: "control", args: { action: "terminate", ...(app ? { app } : {}) }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "terminate" };
  },
  "open-url": (args) => {
    const url = args.words[0] ?? flag(args, "--url");
    if (!url) throw new CliUsageError("daex apple open-url <url or deep link>");
    return { action: "control", args: { action: "open_url", value: url }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "open a link" };
  },
  logs: (args) => {
    const app = flag(args, "--bundle-id") ?? flag(args, "--app");
    const since = flag(args, "--since");
    const grep = flag(args, "--grep");
    const waitFor = flag(args, "--wait-for");
    return {
      action: "logs",
      args: { ...(app ? { app } : {}), ...(since ? { since } : {}), ...(grep ? { grep } : {}), ...(waitFor ? { waitFor } : {}), ...(args.flags.has("--crashes") ? { crashes: true } : {}) },
      timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS,
      label: "logs",
    };
  },
  record: (args) => {
    const action = (args.words[0] ?? "").toLowerCase();
    if (action !== "start" && action !== "stop") throw new CliUsageError(`daex apple record start|stop on the ${BRAND.CLOUD_NAME} iPhone (stop answers a link to the MP4).`);
    const caption = flag(args, "--caption");
    return {
      action: "record",
      args: { action, ...proofOwners(), ...(caption ? { caption } : {}), ...(args.flags.has("--no-proof") ? { noProof: true } : {}) },
      timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS,
      label: `record ${action}`,
    };
  },
  test: testsCall,
  tests: testsCall,
  perf: (args) => {
    const seconds = Number(flag(args, "--seconds"));
    return { action: "perf", args: Number.isFinite(seconds) && seconds > 0 ? { seconds } : {}, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: "performance" };
  },
  act: (args) => {
    const steps = args.words.filter((step) => step.trim());
    if (!steps.length) throw new CliUsageError("daex apple act \"<step>\" [\"<step>\" …], e.g. daex apple act 'fill #email a@b.c' 'tap \"Sign In\"' 'wait \"Welcome\" 10'");
    return act(steps, "act");
  },
  control: (args) => {
    const action = args.words[0];
    if (!action) throw new CliUsageError("daex apple control <action> [value] [--app <bundle id>]: launch, terminate, uninstall, open_url, grant, revoke, location, push, appearance, locale, timezone, text_size, status_bar, storekit, shake, orientation (daex apple status says which this phone does).");
    const value = flag(args, "--value") ?? (args.words.length > 1 ? args.words.slice(1).join(" ") : undefined);
    const app = flag(args, "--app") ?? flag(args, "--bundle-id");
    return { action: "control", args: { action, ...(value !== undefined ? { value } : {}), ...(app ? { app } : {}) }, timeoutMs: CLOUD_PHONE_CALL_TIMEOUT_MS, label: `control ${action}` };
  },
};

/** `show` never gets here: `runCli` opens the chat's tools pane on this machine, which shows the chat's device. */
const SHOW_VERB = "show";

/** `posture`: a live Duo's fold and the screen it uses. */
function postureText(value: Record<string, unknown>): string {
  const phone = isRecord(value.phone) && value.phone.state !== "ended" ? value.phone : null;
  if (!phone) return `No ${BRAND.CLOUD_NAME} iPhone is running. daex apple start --device iphone-duo starts a Duo (it boots closed).\n`;
  const fold = asString(value.fold);
  if (!fold) return `This ${BRAND.CLOUD_NAME} iPhone is ${asString(phone.device) ?? "an iPhone"}, which doesn't fold (daex apple start --device iphone-duo is the foldable one).\n`;
  return `${foldWords(fold)}\n`;
}

/** "closed: the outer screen is in use", as this machine last folded it. */
function foldWords(fold: string): string {
  return `iPhone Duo ${fold}: the ${fold === "closed" ? "outer" : "inner"} screen is in use (as this machine last folded it; a fold from the viewer or another machine shows after the next daex apple fold).`;
}

/** `foreground`: the app `look`'s first line names. */
function foregroundText(value: Record<string, unknown>): string {
  const first = (asString(value.text) ?? "").split("\n").find((line) => line.trim()) ?? "";
  const app = /^app "([^"]+)"/.exec(first)?.[1] ?? null;
  return app ? `${app} is in front.\n` : `In front: ${first || "nothing could be read"}\n`;
}

/**
 * What this cloud iPhone (or with none running, a new one) can and can't do
 * beyond the basics, in words. A start does not pick a phone by them (the
 * server's order does), so nothing here promises one that can.
 */
export function cloudPhoneAbilityLines(value: { abilities?: unknown; lacks?: unknown; onRequest?: unknown; paidOnly?: unknown }, running: boolean): string {
  if (!Array.isArray(value.abilities)) return ""; // an older account server says nothing about abilities
  const can = cloudPhoneAbilitiesOf(value.abilities);
  const words = (list: readonly (typeof CLOUD_PHONE_ABILITIES)[number][]) => list.map((ability) => (CLOUD_PHONE_ABILITY_WORDS[ability] === ability ? ability : `${CLOUD_PHONE_ABILITY_WORDS[ability]} (${ability})`)).join("; ");
  // With none running: what a start that needs it gets on this plan (it goes to a phone that can), and what only a paid plan's does.
  const onRequest = !running && Array.isArray(value.onRequest) ? cloudPhoneAbilitiesOf(value.onRequest).filter((ability) => !can.includes(ability)) : [];
  const paidOnly = !running && Array.isArray(value.paidOnly) ? cloudPhoneAbilitiesOf(value.paidOnly).filter((ability) => !can.includes(ability) && !onRequest.includes(ability)) : [];
  const cannot = (Array.isArray(value.lacks) ? cloudPhoneAbilitiesOf(value.lacks) : CLOUD_PHONE_ABILITIES.filter((ability) => !can.includes(ability)))
    .filter((ability) => !onRequest.includes(ability) && !paidOnly.includes(ability));
  const subject = running ? "This cloud iPhone" : "A new cloud iPhone";
  return [
    can.length ? `${subject} can also: ${words(can)}\n` : "",
    onRequest.length ? `When a command needs it, a new cloud iPhone can: ${words(onRequest)} (it starts on a phone that can; that phone can't do some of the above, and one already running is never swapped: daex apple stop first)\n` : "",
    paidOnly.length ? `Only a paid plan's cloud iPhone can: ${words(paidOnly)} (on Free a command that needs it is refused with what to try instead)\n` : "",
    cannot.length ? `${subject} can't: ${words(cannot)}\n` : "",
  ].join("");
}

/** How a phone of `recent` ended, as a person reads it. */
const ENDED_WORDS: Readonly<Record<string, string>> = {
  stopped: "stopped",
  stop_at: "stopped: the credits ran out",
  idle: "stopped by itself: no input for 5 minutes",
  on_its_own: "stopped by itself (no input for 5 minutes, or its time limit)",
  time_limit: "stopped by itself: its time limit",
  gone: "ended",
};

const clock = (ms: unknown): string => (typeof ms === "number" ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "?");

/** What the calling chat's phones used this period, in the server's count. */
function chatUseLine(use: unknown): string {
  if (!isRecord(use) || typeof use.minutes !== "number" || typeof use.phones !== "number") return "";
  // Some of the chat's phones are older than the ones the server lists: the minutes are a floor.
  const atLeast = use.partial === true ? "at least " : "";
  return `This chat's cloud iPhones used ${atLeast}${use.minutes} min this period (${use.phones} phone${use.phones === 1 ? "" : "s"}${atLeast ? " the server still lists" : ""}).\n`;
}

/**
 * What builds use, before any minute is spent: each cloud iPhone a build may
 * land on (the live one, or the next one's route in order), its Xcode and
 * SDK, whether it builds before a phone starts, and a tool its hosts lack.
 */
function toolchainLines(toolchains: unknown, live: boolean): string {
  if (!Array.isArray(toolchains) || !toolchains.length) return "";
  const listed = toolchains.filter(isRecord);
  const lacksMetal = (toolchain: Record<string, unknown>): boolean => Array.isArray(toolchain.lacks) && toolchain.lacks.includes("metal");
  // Where builds go, as the server routes them: the first one, or for Metal shaders the first not found without the toolchain.
  const metalBuilder = live ? 0 : Math.max(0, listed.findIndex((toolchain) => !lacksMetal(toolchain)));
  const lines = listed.map((toolchain, index) => {
    const check = index === 0 ? "; daex apple build checks a compile with no phone" : index === metalBuilder ? "; daex apple build checks a Metal project's compile with no phone" : "";
    const where = toolchain.buildsBeforePhone === true
      ? `builds before the phone starts (a failed build uses no phone minutes${check})`
      : `builds on the phone itself, with the phone up and counting${index === 0 ? " (so daex apple build can't check a compile without it; daex apple launch builds and runs it there)" : ""}`;
    const lacks = lacksMetal(toolchain)
      ? "; found without Apple's Metal Toolchain in the last day (a project with Metal shaders goes to the next one, on a paid plan)"
      : "";
    const which = live ? "This cloud iPhone" : index === 0 ? "A new cloud iPhone" : index === metalBuilder ? "If that one is busy, and for Metal shaders" : "If that one is busy";
    return `  ${which}: Xcode ${asString(toolchain.xcode) ?? "?"} (${asString(toolchain.sdk) ?? "?"} SDK), ${where}${lacks}`;
  });
  return `builds:\n${lines.join("\n")}\n`;
}

/** `recent` of a status: one line per phone this period, newest first. */
function recentLines(recent: unknown): string {
  if (!Array.isArray(recent) || !recent.length) return "";
  const lines = recent.filter(isRecord).map((use) => {
    const ended = asString(use.ended);
    const how = ended ? (ENDED_WORDS[ended] ?? `ended (${ended})`) : "running now";
    const span = `${clock(use.startedAt)}${typeof use.endedAt === "number" ? ` to ${clock(use.endedAt).slice(11)}` : ""} UTC`;
    // The seconds its charge counts, as minutes down to the tenth; a server from before sends whole minutes only.
    const minutes = typeof use.seconds === "number" ? (use.seconds > 0 ? Math.max(0.1, Math.floor(use.seconds / 6) / 10) : 0) : use.minutes;
    // A tester's phones name who ran them (the server sends `provider` to no one else).
    const provider = use.provider === "nomac" ? " · NoMac" : use.provider === "revyl" ? " · Revyl" : "";
    return `  ${span} · ${minutes} min · ${how}${provider}`;
  });
  return `This period's phones (newest first; a phone counts until it stops, its last idle minutes too):\n${lines.join("\n")}\n`;
}

/** One `ade apple` verb as a `cloud_phone` call. */
function callFor(verb: string, tokens: string[], root: () => string): Call {
  const handler = Object.hasOwn(VERBS, verb) ? VERBS[verb] : undefined;
  if (!handler) {
    throw new CliToolError(
      `daex apple ${verb} isn't on the ${BRAND.CLOUD_NAME} iPhone. It takes: ${[...Object.keys(VERBS), SHOW_VERB].join(", ")}. daex devices use ios@here (or a Mac) for the rest.`,
      { verb },
    );
  }
  return handler(readArgs(tokens, VALUE_FLAG_SET, root), verb);
}

function textOf(call: Call, value: unknown): string {
  const action = call.action;
  if (!isRecord(value)) return `${String(value ?? "")}\n`;
  if (call.format) return call.format(value);
  if (action === "getStatus") {
    const minutes = isRecord(value.minutes) ? ` · credits for about ${value.minutes.left} min left this period` : "";
    const idle = `${CLOUD_PHONE_IDLE_SECONDS / 60} minutes`;
    const fold = asString(value.fold);
    const phone = isRecord(value.phone)
      ? `phone: ${asString(value.phone.state)} (${asString(value.phone.device)}).${fold ? ` ${foldWords(fold)}` : ""} It counts minutes until it stops: daex apple stop when done, or it stops by itself after ${idle} with no input (those ${idle} count too).`
      : "phone: off. Any daex apple command starts it, reads like snapshot too, and it counts minutes from then until it stops.";
    return value.access === "on"
      ? `${BRAND.CLOUD_NAME} iPhone · on${minutes}\n${phone}\n${chatUseLine(value.chatUse)}${recentLines(value.recent)}${toolchainLines(value.toolchains, isRecord(value.phone))}capabilities: ${Array.isArray(value.capabilities) ? value.capabilities.join(", ") : ""}\n${cloudPhoneAbilityLines(value, isRecord(value.phone) && value.phone.state !== "ended")}`
      : `${BRAND.CLOUD_NAME} iPhone · ${asString(value.reason) ?? "not available"}\n`;
  }
  if (action === "screenshot") {
    // Some cloud phones answer no link (the file is the screenshot): no line for one.
    const link = asString(value.link);
    return `Saved ${asString(value.path)} (${value.bytes} bytes).${link ? ` Link for 7 days: ${link}` : ""}\n`;
  }
  if (action === "start") {
    const phone = isRecord(value.phone) ? value.phone : null;
    const minutes = isRecord(value.minutes) ? ` · credits for about ${value.minutes.left} min left this period` : "";
    const duo = asString(phone?.device) === "iphone-duo"
      ? "It is an iPhone Duo and boots closed, on its outer screen: daex apple fold open uses the inner one (fold book half open, on a phone that does it), daex apple fold closed goes back; read the screen again after a fold, its size changes.\n"
      : "";
    return `${BRAND.CLOUD_NAME} iPhone ${asString(phone?.state) ?? "ready"} (${asString(phone?.device) ?? "iphone"})${minutes}\n`
      + duo
      + cloudPhoneAbilityLines({ abilities: value.abilities }, true)
      + `It counts minutes until it stops. Run daex apple stop when you are done: by itself it stops only after ${CLOUD_PHONE_IDLE_SECONDS / 60} minutes with no command or input (those minutes count too), or after ${CLOUD_PHONE_MAX_MINUTES / 60} hours. The next command starts a new one.\n`;
  }
  if (action === "stop") return `${value.stopped ? `Stopped the ${BRAND.CLOUD_NAME} iPhone.` : `The ${BRAND.CLOUD_NAME} iPhone was not running.`}\n${chatUseLine(value.chatUse)}`;
  // A recording saved on the brain's machine (Revyl's has no download link): say where.
  const saved = action === "record" ? asString(value.path) : null;
  const text = `${asString(value.text) ?? ""}${saved ? `\nSaved ${saved}` : ""}`;
  const notice = asString(value.stopNotice);
  return `${text}${text.endsWith("\n") ? "" : "\n"}${notice ? `! ${notice}\n` : ""}`;
}

/**
 * The folder a cloud build uploads. A project named for this command
 * (`--project-root`, `--workspace-root`, an account project; `runCli` applied
 * them) wins; otherwise the git checkout the command runs in, so an agent that
 * is in its app's folder builds that app; else the resolved workspace.
 */
function buildRoot(options: GlobalOptions): string {
  if (options.projectRoot || options.workspaceRoot) return resolveRoots(options).workspaceRoot;
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: process.cwd(), encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (top) return path.resolve(top);
  } catch {
    // Not in a git checkout: the resolved workspace below.
  }
  return resolveRoots(options).workspaceRoot;
}

/**
 * Runs one `ade apple` command on the cloud iPhone. `command` starts with the
 * verb (the `ade apple` primary already taken off).
 */
export async function runCloudIphoneCommand(parsed: ParsedCli, command: string[]): Promise<{ output: string; exitCode: number }> {
  const options: GlobalOptions = { ...parsed.options, machine: null, allMachines: false, machineProject: null, machineWorkCopy: null };
  const verb = (command[0] ?? "status").toLowerCase();
  const call = callFor(verb, command.slice(1), () => buildRoot(parsed.options));
  const plan: CliPlan & { kind: "execute" } = {
    kind: "execute",
    label: `daex apple ${verb} (${BRAND.CLOUD_NAME} iPhone)`,
    steps: [actionStep("result", "cloud_phone", call.action, call.args)],
    needsLiveRuntime: `the ${BRAND.CLOUD_NAME} iPhone`,
    shapeResult: (values) => values.result,
  };
  const value = unwrapActionEnvelope(await executePlan(plan, { ...options, timeoutMs: Math.max(options.timeoutMs, call.timeoutMs) }));
  // The brain files screenshots and recordings to the proof drawer itself, owned by this chat and lane.
  const filed = isRecord(value) && typeof value.artifactId === "string"
    ? `Filed in the proof drawer (${value.artifactId}).\ncite: ${proofCitationMarkdown(value.artifactId, call.action === "record" ? `${BRAND.CLOUD_NAME} iPhone recording` : `${BRAND.CLOUD_NAME} iPhone screenshot`)}`
    : null;
  const failed = isRecord(value) && value.failed === true;
  if (!options.text) return { output: formatOutput(value, options, undefined), exitCode: failed ? 1 : 0 };
  return { output: `${textOf(call, value)}${filed ? `${filed}\n` : ""}`, exitCode: failed ? 1 : 0 };
}

/**
 * The end of `ade apple --help` when the command goes to the cloud iPhone:
 * the verbs it takes, and what this phone can and can't do (a status read,
 * which never starts a phone). The rest of the help is the Mac's.
 */
export async function cloudIphoneHelpTail(parsed: ParsedCli): Promise<string> {
  const verbs = `On the ${BRAND.CLOUD_NAME} iPhone (this chat's device), daex apple takes: ${[...Object.keys(VERBS), SHOW_VERB].join(", ")}.\n`;
  const options: GlobalOptions = { ...parsed.options, machine: null, allMachines: false, machineProject: null, machineWorkCopy: null, timeoutMs: 20_000 };
  const plan: CliPlan & { kind: "execute" } = {
    kind: "execute",
    label: `daex apple status (${BRAND.CLOUD_NAME} iPhone)`,
    steps: [actionStep("result", "cloud_phone", "getStatus", {})],
    needsLiveRuntime: `the ${BRAND.CLOUD_NAME} iPhone`,
    shapeResult: (values) => values.result,
  };
  const status = await executePlan(plan, options).then(unwrapActionEnvelope).catch(() => null);
  const running = isRecord(status) && isRecord(status.phone) && status.phone.state !== "ended";
  return `\n${verbs}${isRecord(status) && status.access === "on" ? cloudPhoneAbilityLines(status, running) : ""}`;
}

/**
 * `ade apple … --machine cloud` for one command, like a chat's `ios@cloud`
 * choice: the verb and its arguments with the flag taken out, or null for any
 * other command. Read before machine targeting, which knows no machine "cloud".
 */
export function cloudMachineAppleCommand(command: readonly string[]): string[] | null {
  const primary = (command[0] ?? "").toLowerCase();
  if ((CLI_COMMAND_ALIASES[primary] ?? primary) !== "apple") return null;
  const end = command.indexOf("--");
  const head = end >= 0 ? command.slice(1, end) : command.slice(1);
  const tail = end >= 0 ? command.slice(end) : [];
  for (let index = 0; index < head.length; index += 1) {
    const token = head[index]!;
    if (token === "--machine" && head[index + 1]?.trim().toLowerCase() === "cloud") {
      return [...head.slice(0, index), ...head.slice(index + 2), ...tail];
    }
    if (token.toLowerCase() === "--machine=cloud") return [...head.slice(0, index), ...head.slice(index + 1), ...tail];
  }
  return null;
}
