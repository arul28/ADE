/**
 * `daex scouts` (alias `daex bots`): DAEX Scouts from a terminal.
 *
 * - `list`, `show` and every registry edit (`create`, `rename`, `look`,
 *   `project`, `brain`, `home`, `mute`, `unmute`, `delete`, `pin`, `unpin`)
 *   are account calls: this computer's brain with no project (`bots.list`,
 *   `botsRegistry.call`), so they work from any folder and wake nothing.
 * - What acts on a scout (`ask`, `send`, `status`, the brain's live switch,
 *   a new scout's first message) goes to that scout's HOME through the
 *   brain's router (`bots.route`, `bots.ask`), never to the machine this
 *   folder's project is on (CLAUDE.md, "Built for remote machines").
 *
 * Registry writes connect at cto role. The brain clamps any connection that
 * claims a chat to `agent`, so from inside a chat they are refused: a scout
 * changes scouts with its own tools (`createBot`, `updateBot`), and only when
 * the person asked. `delete` is the person's alone, in the app; the brain's
 * policy refuses it here, and this command says so in plain words.
 *
 * `ask --wait` blocks and prints the answer: a provider running in a terminal
 * (the CLI surface) has no transcript anything could be put into, so this is
 * how it gets one. Without `--wait`, from a chat, the answer arrives in that
 * chat as a message.
 */
import { sameRepositoryHere } from "./services/projects/accountProjectAliases";
import { botBrainRefusal } from "../../desktop/src/shared/botBrain";
import { getModelById, resolveModelAlias } from "../../desktop/src/shared/modelRegistry";
import { randomUUID } from "node:crypto";
import {
  asString,
  CliToolError,
  CliUsageError,
  firstStandalonePositional,
  isRecord,
  readFlag,
  readValue,
  renderKeyValues,
  type CliPlan,
  type InvocationStep,
  type JsonObject,
} from "./cli";
import { BRAND } from "../../desktop/src/shared/brand";
import { accountRepoScopeKey } from "../../desktop/src/shared/accountSettingsScope";
import { accountProjectOrigins } from "../../desktop/src/shared/accountProject";
import { botChatPinId, defaultBotLookFor, firstFreeBotSkin, newBotId, normalizeBotName, parseBotPinId } from "../../desktop/src/shared/botRegistry";
import {
  BOT_ANIMALS,
  BOT_ASK_MAX_TEXT_CHARS,
  BOT_PINS_MAX,
  isBotAnimal,
  isBotSkinId,
  BOT_SKIN_IDS,
  type BotSkinId,
  isBotId,
  type BotHome,
  type BotPinsWrite,
  type BotProjectNote,
  type BotRegistryWrite,
  type BotSummary,
} from "../../desktop/src/shared/types/bots";

export const SCOUTS_SUBCOMMANDS = [
  "list", "ls", "show", "create", "new", "rename", "look", "project", "brain", "model", "home", "move",
  "mute", "unmute", "delete", "rm", "ask", "send", "status", "chat", "adopt", "pin", "unpin", "screen",
] as const;

export const SCOUTS_HELP_BODY = `  ${BRAND.BOTS_NAME}: the person's permanent helpers, each with a name and a face.
  A ${BRAND.BOT_NOUN} is not a lane or a subagent: those are throwaway work.
  Make one only when the person asks for one (or for a team); never delete one.

    $ daex scouts list --text                        Every ${BRAND.BOT_NOUN} on the account
    $ daex scouts show <id|name> --text              One ${BRAND.BOT_NOUN}: home, project, model, its chat id
    $ daex scouts status <id|name> --text            Working, waiting on you, and its home now
    $ daex scouts ask <id|name> --text "…" [--wait]  Ask it something; the answer comes back
                                                     into your chat, or here with --wait
    $ daex scouts send <id|name> --text "…"          A message into its chat, marked as not the person's own
    $ daex scouts chat <id|name> read|status|pending  Its chat; also send|steer|interrupt --text "…"
    $ daex scouts create --name "…" [--animal <a>] [--skin <s>] [--home this|<machine>|cloud]
        [--project <repo|name>] [--job "…"]          Make one (the person's terminal only)
    $ daex scouts rename <id|name> --name "…"
    $ daex scouts look <id|name> [--animal <a>] [--skin <s>]
    $ daex scouts project <id|name> [<repo|name>] [--main] | --none
    $ daex scouts brain <id|name> --model <id> [--effort <level>]
    $ daex scouts home <id|name> this|<machine>|cloud Move it to another computer
    $ daex scouts mute | unmute <id|name>            No sound, push or unread badge ("needs you" stays)
    $ daex scouts adopt <chat-id> --name "…"         Make a chat on this computer a ${BRAND.BOT_NOUN} (the person's terminal)
    $ daex scouts pin <id|name|chat-id> [--machine <m>]  Pin to the top of the list, on every device (at most ${BOT_PINS_MAX})
    $ daex scouts unpin <id|name|chat-id>
    $ daex scouts screen stop <id|name>              Stop its own screen on this computer (the person's terminal)
    $ daex scouts delete <id|name>                   Refused: only the person deletes, in ${BRAND.NAME}

  A name that two ${BRAND.BOTS_NOUN} share is refused; use the id.
  \`show\` prints the ${BRAND.BOT_NOUN}'s chat id, so \`daex chat read <chat>\` works on it.
  \`pin\` takes a ${BRAND.BOT_NOUN} or a chat's id (a chat on this computer, or --machine's); \`list\` shows the pins.
  A first message that reads as the person's own comes only from the person, in ${BRAND.NAME}:
  \`create --job\` sends the job as an ask from this terminal.
  Writes need the person's terminal. Inside a chat, a ${BRAND.BOT_NOUN} uses its own tools
  (createBot, updateBot), and only when the person asked.
  Animals: ${BOT_ANIMALS.join(", ")}.
`;

const ASK_POLL_MS = 2_000;
const ASK_WAIT_DEFAULT_MS = 10 * 60_000;

/* ── Reading the registry and a scout reference ── */

function registryOf(value: unknown): { bots: BotSummary[]; deleted: Array<{ id: string; deletedAt: string }>; pins: string[] } {
  const raw = isRecord(value) && isRecord(value.result) && Array.isArray(value.result.bots) ? value.result : value;
  if (!isRecord(raw) || !Array.isArray(raw.bots)) return { bots: [], deleted: [], pins: [] };
  return {
    bots: raw.bots.filter((bot): bot is BotSummary => isRecord(bot) && typeof bot.id === "string" && typeof bot.name === "string"),
    deleted: Array.isArray(raw.deleted) ? raw.deleted.filter((row): row is { id: string; deletedAt: string } => isRecord(row) && typeof row.id === "string") : [],
    // The account's pins in order, gone scouts already dropped (an older brain sends none).
    pins: Array.isArray(raw.pins) ? raw.pins.filter((id): id is string => parseBotPinId(id) !== null) : [],
  };
}

/** The one scout `ref` names: its id, else its exact name (any case). Two with that name: refused with both ids. */
export function resolveScoutRef(bots: readonly BotSummary[], ref: string): BotSummary {
  const wanted = ref.trim();
  const byId = bots.find((bot) => bot.id === wanted);
  if (byId) return byId;
  const named = bots.filter((bot) => bot.name.trim().toLowerCase() === wanted.toLowerCase());
  if (named.length === 1) return named[0]!;
  if (named.length > 1) {
    throw new CliToolError(
      `${named.length} ${BRAND.BOTS_NOUN} are named "${wanted}": ${named.map((bot) => bot.id).join(", ")}. Use the id.`,
      { code: "ambiguous_name", ids: named.map((bot) => bot.id) },
    );
  }
  if (isBotId(wanted)) throw new CliToolError(`No live ${BRAND.BOT_NOUN} ${wanted} is on this account (it may have been deleted).`, { code: "unknown_bot" });
  const names = bots.map((bot) => bot.name).slice(0, 20);
  throw new CliToolError(
    `No ${BRAND.BOT_NOUN} is named "${wanted}".${names.length ? ` The account has: ${names.join(", ")}.` : ` The account has none yet.`}`,
    { code: "unknown_bot" },
  );
}

function homeText(home: BotHome | null): string {
  if (!home) return "no home yet";
  return home.kind === "cloud" ? BRAND.CLOUD_NAME : home.name;
}

function projectText(note: BotProjectNote): string | null {
  return note ? note.origin?.trim() || note.name?.trim() || null : null;
}

function statusWord(bot: BotSummary): string {
  if (bot.status?.needsYou) return "needs you";
  if (bot.status?.working) return "working";
  return "idle";
}

function scoutRow(bot: BotSummary): JsonObject {
  return {
    id: bot.id,
    name: bot.name,
    kind: bot.kind,
    look: bot.look,
    home: bot.home,
    homeName: homeText(bot.home),
    project: projectText(bot.project),
    model: bot.brain?.modelId ?? null,
    effort: bot.brain?.reasoningEffort ?? null,
    muted: bot.muted,
    status: statusWord(bot),
    activity: bot.status?.working ? bot.status.activity ?? null : null,
    chatSessionId: bot.status?.sessionId ?? null,
    createdAt: bot.createdAt,
    createdBy: bot.createdBy,
  };
}

/* ── Steps ── */

const listStep: InvocationStep = { key: "list", method: "bots.list" };

function registryStep(key: string, action: "registryWrite" | "deleteBot", args: (values: JsonObject) => JsonObject, optional = false): InvocationStep {
  return {
    key,
    method: "botsRegistry.call",
    params: (values) => ({ action, args: args(values) }),
    ...(optional ? { optional: true } : {}),
  };
}

function writeStep(key: string, write: (bot: BotSummary, values: JsonObject) => BotRegistryWrite | null, ref: string): InvocationStep {
  return {
    key,
    method: "botsRegistry.call",
    skipWhen: (values) => write(resolveScoutRef(registryOf(values.list).bots, ref), values) === null,
    params: (values) => ({ action: "registryWrite", args: { write: write(resolveScoutRef(registryOf(values.list).bots, ref), values) } }),
  };
}

function routeStep(key: string, ref: string, method: string, args: (bot: BotSummary) => JsonObject = () => ({}), optional = false, timeoutMs?: number): InvocationStep {
  return {
    key,
    method: "bots.route",
    params: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      return { botId: bot.id, method, args: args(bot) };
    },
    ...(optional ? { optional: true } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
  };
}

/** Writes are the person's: from a chat the brain answers with a role refusal; say what to do instead. */
function writeRefusalHint(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/elevated role|requires the cto role|limited to user clients|not allowed for role/i.test(message)) {
    throw new CliToolError(
      `Only the person changes ${BRAND.BOTS_NOUN} from a terminal. Inside a chat, a ${BRAND.BOT_NOUN} uses its createBot or updateBot tool, and only when the person asked for it.`,
      { code: "person_only", cause: message },
    );
  }
  throw error;
}

function failedStep(value: unknown): string | null {
  return isRecord(value) && value.ok === false && typeof value.error === "string" ? value.error : null;
}

const WRITE_PLAN: Pick<Extract<CliPlan, { kind: "execute" }>, "machineOnly" | "machineAutoStart" | "connectRole"> = {
  machineOnly: true,
  machineAutoStart: true,
  connectRole: "cto",
};

const READ_PLAN: Pick<Extract<CliPlan, { kind: "execute" }>, "machineOnly" | "machineAutoStart"> = {
  machineOnly: true,
  machineAutoStart: true,
};

function needRef(args: string[], verb: string): string {
  const ref = firstStandalonePositional(args);
  if (!ref) throw new CliUsageError(`scouts ${verb} needs a ${BRAND.BOT_NOUN}: its id or its name.`);
  return ref;
}

function projectNoteOf(project: string): BotProjectNote {
  const value = project.trim();
  if (!value) return null;
  return accountRepoScopeKey(value)
    ? { origin: value, name: value.replace(/\.git$/i, "").split(/[/:]/).filter(Boolean).pop() ?? value }
    : { origin: null, name: value };
}

/* ── Homes ── */

type HomeChoice = { kind: "this" } | { kind: "cloud" } | { kind: "machine"; name: string };

function readHomeChoice(raw: string | null): HomeChoice {
  const value = raw?.trim() || "this";
  if (value === "this" || value === "here" || value === "local") return { kind: "this" };
  if (value === "cloud" || value.toLowerCase() === BRAND.CLOUD_NAME.toLowerCase()) return { kind: "cloud" };
  return { kind: "machine", name: value };
}

function homeSteps(choice: HomeChoice, ref?: string): InvocationStep[] {
  // For a project's CTO moved by `scouts home`: which computers hold its
  // project (`assertHomeHasProject`). Read only for a CTO with a project.
  const ctoOnly = (values: JsonObject): boolean => {
    if (!ref) return true;
    try {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      return bot.kind !== "cto" || !bot.project;
    } catch {
      return true;
    }
  };
  if (choice.kind === "this") {
    return [
      { key: "sync", method: "sync.getStatus", optional: true, timeoutMs: 10_000 },
      { key: "localProjects", method: "projects.list", optional: true, timeoutMs: 10_000, skipWhen: ctoOnly },
    ];
  }
  if (choice.kind === "machine") {
    return [
      { key: "devices", method: "sync.listDevices", optional: true, timeoutMs: 10_000 },
      { key: "accountProjects", method: "projects.accountList", optional: true, timeoutMs: 10_000, skipWhen: ctoOnly },
      { key: "accountMachines", method: "account.call", params: { action: "listMachines", args: {} }, optional: true, timeoutMs: 15_000, skipWhen: ctoOnly },
    ];
  }
  return [];
}

/** An action answer's own value, out of its `{ domain, action, result }` envelope when it came in one. */
function unwrapAnswer(value: unknown): unknown {
  return isRecord(value) && isRecord(value.result) && asString(value.domain) && asString(value.action) ? value.result : value;
}

/**
 * A project's CTO lives only on a computer with a checkout of its project:
 * the desktop's home chooser leaves the others out ("No checkout of this
 * repo"). This computer is checked against its own projects; another one
 * against the account's projects and their copies. Refuses only when the
 * computer is known not to have it: a project the account doesn't list (not
 * on GitHub) or a list that couldn't be read is not refused here.
 */
function assertHomeHasProject(bot: BotSummary, home: BotHome, choice: HomeChoice, values: JsonObject): void {
  const project = bot.project;
  if (bot.kind !== "cto" || home.kind !== "machine" || !project) return;
  const where = choice.kind === "this" ? "This computer" : home.name;
  const refuse = (): never => {
    throw new CliToolError(
      `${where} has no checkout of ${project.name}, so ${bot.name} can't live there. Open the project on that computer first, or pick one that has it.`,
      { code: "no_checkout" },
    );
  };
  if (!project.origin) {
    // A project with no origin is on its one computer.
    if (project.localDeviceId && project.localDeviceId !== home.deviceId) refuse();
    return;
  }
  const wanted = accountRepoScopeKey(project.origin);
  if (!wanted) return;
  if (choice.kind === "this") {
    const local = unwrapAnswer(values.localProjects);
    if (failedStep(values.localProjects) || !Array.isArray(local)) return;
    if (!local.some((record) => isRecord(record) && sameRepositoryHere(accountRepoScopeKey(asString(record.gitOriginUrl)), wanted))) refuse();
    return;
  }
  const list = unwrapAnswer(values.accountProjects);
  const machines = unwrapAnswer(values.accountMachines);
  if (!isRecord(list) || asString(list.state) !== "ready" || !Array.isArray(list.projects)) return;
  if (!isRecord(machines) || asString(machines.state) !== "ok" || !Array.isArray(machines.machines)) return;
  const accountProject = list.projects.find((entry) => isRecord(entry) && typeof entry.repoKey === "string"
    && accountProjectOrigins({ repoKey: entry.repoKey, aliases: Array.isArray(entry.aliases) ? entry.aliases.filter((alias): alias is string => typeof alias === "string") : [] })
      .some((origin) => accountRepoScopeKey(`https://${origin}`) === wanted));
  if (!isRecord(accountProject)) return;
  const machine = machines.machines.find((entry) => isRecord(entry) && asString(entry.deviceId) === home.deviceId);
  const machineKey = isRecord(machine) ? asString(machine.machineKey) : null;
  if (!machineKey) return;
  const copies = Array.isArray(accountProject.copies) ? accountProject.copies : [];
  if (!copies.some((copy) => isRecord(copy) && asString(copy.machineKey) === machineKey)) refuse();
}

function homeFrom(choice: HomeChoice, values: JsonObject, at: string): BotHome {
  if (choice.kind === "cloud") return { kind: "cloud", instanceId: null, deviceId: null, machineKey: null, chosenAt: at };
  if (choice.kind === "this") {
    const status = isRecord(values.sync) ? values.sync : {};
    const local = isRecord(status.localDevice) ? status.localDevice : null;
    const deviceId = asString(local?.deviceId);
    if (!deviceId) {
      throw new CliToolError(
        `This computer has no ${BRAND.NAME} device id yet (${failedStep(values.sync) ?? "sync is off"}). Sign in, or pick --home cloud.`,
        { code: "no_device_id" },
      );
    }
    return { kind: "machine", deviceId, name: asString(local?.name) ?? "This computer", hostname: asString(local?.lastHost), chosenAt: at };
  }
  const raw = values.devices;
  const devices = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.devices) ? raw.devices : [];
  const wanted = choice.name.toLowerCase();
  const matches = devices.filter((device): device is JsonObject => isRecord(device)
    && (asString(device.deviceId) === choice.name || asString(device.name)?.toLowerCase() === wanted));
  if (matches.length !== 1) {
    const names = devices.map((device) => (isRecord(device) ? asString(device.name) : null)).filter(Boolean);
    throw new CliToolError(
      matches.length > 1
        ? `${matches.length} computers are named "${choice.name}"; pass its device id.`
        : `No computer named "${choice.name}" is paired with this one.${names.length ? ` Paired: ${names.join(", ")}.` : ""} Use this, cloud, or a paired computer's name.`,
      { code: "unknown_machine" },
    );
  }
  const device = matches[0]!;
  return { kind: "machine", deviceId: asString(device.deviceId)!, name: asString(device.name) ?? choice.name, hostname: asString(device.lastHost), chosenAt: at };
}

/* ── list / show / status ── */

function buildListPlan(): CliPlan {
  return {
    kind: "execute",
    label: "scouts list",
    ...READ_PLAN,
    steps: [listStep],
    shapeResult: (values) => {
      const { bots, pins } = registryOf(values.list);
      return { count: bots.length, scouts: bots.map((bot) => ({ ...scoutRow(bot), pinned: pins.includes(bot.id) })), pins };
    },
    formatText: (result) => {
      const rows = isRecord(result) && Array.isArray(result.scouts) ? (result.scouts as JsonObject[]) : [];
      const pins = isRecord(result) && Array.isArray(result.pins) ? (result.pins as string[]) : [];
      if (!rows.length && !pins.length) return `No ${BRAND.BOTS_NOUN} on this account yet. The person makes one with + on the ${BRAND.BOTS_TAB_LABEL} tab.`;
      return [
        `${rows.length} ${rows.length === 1 ? BRAND.BOT_NOUN : BRAND.BOTS_NOUN}`,
        ...rows.map((row) => [
          `  ${row.name}`,
          `${row.id}`,
          `${row.homeName}`,
          `${row.status}${row.activity ? `: ${row.activity}` : ""}${row.muted ? ", muted" : ""}`,
          ...(row.project ? [`project ${row.project}`] : []),
          ...(row.pinned ? ["pinned"] : []),
        ].join("  ·  ")),
        ...(pins.length ? [`Pinned, in order: ${pins.map((id) => pinText(id, rows)).join(", ")}`] : []),
      ].join("\n");
    },
  };
}

function scoutDetailText(row: JsonObject, extra: Array<[string, unknown]> = []): string {
  return renderKeyValues(`${BRAND.BOT_NOUN} ${row.name}`, [
    ["id", row.id],
    ["home", row.homeName],
    ["project", row.project ?? "none"],
    ["model", row.model ? `${row.model}${row.effort ? ` (${row.effort})` : ""}` : "its home's default"],
    ["status", `${row.status}${row.muted ? ", muted" : ""}`],
    ["chat", row.chatSessionId ?? "none yet"],
    ...extra,
  ], ["chat"]);
}

function buildShowPlan(args: string[]): CliPlan {
  const ref = needRef(args, "show");
  return {
    kind: "execute",
    label: "scouts show",
    ...READ_PLAN,
    steps: [
      listStep,
      // The live chat on its home, when that home answers soon (a read never wakes a cloud computer).
      routeStep("summary", ref, "chat.getSummary", () => ({}), true, 8_000),
    ],
    shapeResult: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const summary = isRecord(values.summary) && !failedStep(values.summary) ? values.summary : null;
      const row = scoutRow(bot);
      return {
        ...row,
        chatSessionId: asString(summary?.sessionId) ?? row.chatSessionId,
        live: summary
          ? { sessionId: asString(summary.sessionId), status: asString(summary.status), modelId: asString(summary.modelId), title: asString(summary.title) }
          : null,
        ...(failedStep(values.summary) ? { liveError: failedStep(values.summary) } : {}),
        next: `daex chat read ${asString(summary?.sessionId) ?? row.chatSessionId ?? "<chat>"} reads its chat (on its home's brain).`,
      };
    },
    formatText: (result) => {
      const row = isRecord(result) ? result : {};
      const live = isRecord(row.live) ? row.live : null;
      return scoutDetailText(row, [
        ["live", live ? `${live.status ?? "?"} on ${live.modelId ?? "?"}` : row.liveError ? `its home didn't answer (${String(row.liveError)})` : null],
      ]);
    },
  };
}

function buildStatusPlan(args: string[]): CliPlan {
  const ref = needRef(args, "status");
  return {
    kind: "execute",
    label: "scouts status",
    ...READ_PLAN,
    steps: [listStep, routeStep("attention", ref, "getAttention", () => ({}), true, 8_000)],
    shapeResult: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const attention = isRecord(values.attention) && !failedStep(values.attention) ? values.attention : null;
      return {
        id: bot.id,
        name: bot.name,
        home: homeText(bot.home),
        status: statusWord(bot),
        working: bot.status?.working ?? false,
        activity: bot.status?.working ? bot.status.activity ?? null : null,
        needsYou: bot.status?.needsYou ?? false,
        needsYouSince: bot.status?.needsYouSince ?? null,
        lastReplyAt: bot.status?.lastReplyAt ?? null,
        muted: bot.muted,
        live: attention,
        ...(failedStep(values.attention) ? { liveError: failedStep(values.attention) } : {}),
      };
    },
    formatText: (result) => {
      const row = isRecord(result) ? result : {};
      return renderKeyValues(`${BRAND.BOT_NOUN} ${row.name}`, [
        ["status", `${row.status}${row.muted ? ", muted" : ""}`],
        ["doing", row.activity],
        ["home", row.home],
        ["waiting since", row.needsYouSince],
        ["last reply", row.lastReplyAt],
        ["live", row.live ? "its home answered" : row.liveError ? `its home didn't answer (${String(row.liveError)})` : null],
      ]);
    },
  };
}

/* ── create and the registry edits ── */

function buildCreatePlan(args: string[]): CliPlan {
  const name = normalizeBotName(readValue(args, ["--name"]) ?? firstStandalonePositional(args) ?? "");
  if (!name) throw new CliUsageError(`scouts create needs --name "…" (letters, numbers and spaces).`);
  const animal = readValue(args, ["--animal"]);
  if (animal && !isBotAnimal(animal)) throw new CliUsageError(`--animal must be one of: ${BOT_ANIMALS.join(", ")}.`);
  const skin = readSkin(args);
  const home = readHomeChoice(readValue(args, ["--home", "--where"]));
  const project = readValue(args, ["--project"]);
  const job = readValue(args, ["--job", "--text"])?.trim().slice(0, BOT_ASK_MAX_TEXT_CHARS) || null;
  const id = newBotId();
  const at = new Date().toISOString();
  return {
    kind: "execute",
    label: "scouts create",
    ...WRITE_PLAN,
    steps: [
      listStep,
      ...homeSteps(home),
      registryStep("bot", "registryWrite", (values) => {
        const taken = registryOf(values.list).bots.map((bot) => bot.look);
        const fallback = defaultBotLookFor(name.toLowerCase(), taken);
        return {
          write: {
            part: "bot",
            botId: id,
            value: {
              v: 1, id, kind: "bot", name,
              // Screens show no colour; the record keeps the default one.
              look: (() => {
                const chosen = isBotAnimal(animal) ? animal : fallback.animal;
                return { animal: chosen, color: fallback.color, skin: skin ?? firstFreeBotSkin(chosen, taken) };
              })(),
              createdAt: at,
              createdBy: { kind: "person" },
            },
          } satisfies BotRegistryWrite,
        };
      }),
      registryStep("project", "registryWrite", () => ({ write: { part: "project", botId: id, value: project ? projectNoteOf(project) : null } })),
      registryStep("home", "registryWrite", (values) => ({ write: { part: "home", botId: id, value: homeFrom(home, values, at) } })),
      ...(job
        // An ask from this terminal: only the person's own client gives a new scout a first message as theirs.
        ? [{ key: "job", method: "bots.ask", params: { botId: id, text: job, requestId: `cli-job-${id}` }, optional: true } satisfies InvocationStep]
        : []),
    ],
    shapeResult: (values) => {
      for (const key of ["bot", "project", "home"]) {
        const error = failedStep(values[key]);
        if (error) writeRefusalHint(new Error(error));
      }
      const jobError = failedStep(values.job)
        ?? (isRecord(values.job) && values.job.accepted === false ? asString(values.job.message) ?? asString(values.job.reason) ?? "refused" : null);
      return {
        id,
        name,
        home: home.kind === "cloud" ? BRAND.CLOUD_NAME : home.kind === "this" ? "this computer" : home.name,
        project: project ? projectText(projectNoteOf(project)) : null,
        ...(job ? { jobSent: !jobError, ...(jobError ? { jobError } : {}) } : {}),
        next: job && !jobError
          ? `It has its job. daex scouts show ${id} prints its chat id.`
          : `Give it its job: daex scouts ask ${id} --text "…".`,
      };
    },
    formatText: (result) => {
      const row = isRecord(result) ? result : {};
      return renderKeyValues(`Made ${BRAND.BOT_NOUN} ${row.name}`, [
        ["id", row.id],
        ["home", row.home],
        ["project", row.project ?? "none"],
        ["job", row.jobSent === true ? "sent" : row.jobError ? `not sent: ${String(row.jobError)}` : null],
        ["next", row.next],
      ], ["next"]);
    },
  };
}

/** One registry edit of one scout: `write` builds the row from the scout as it is now. */
function editPlan(label: string, ref: string, write: (bot: BotSummary, values: JsonObject) => BotRegistryWrite | null, done: (bot: BotSummary) => string, extraSteps: InvocationStep[] = []): CliPlan {
  return {
    kind: "execute",
    label,
    ...WRITE_PLAN,
    steps: [listStep, ...extraSteps, { ...writeStep("result", write, ref), optional: true }],
    shapeResult: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const error = failedStep(values.result);
      if (error) writeRefusalHint(new Error(error));
      return { id: bot.id, name: bot.name, saved: true, message: done(bot) };
    },
    formatText: (result) => (isRecord(result) ? String(result.message) : ""),
  };
}

function recordOf(bot: BotSummary) {
  const { project: _p, home: _h, brain: _b, muted: _m, status: _s, readSeq: _r, ...record } = bot;
  return record;
}

function buildRenamePlan(args: string[]): CliPlan {
  const newName = normalizeBotName(readValue(args, ["--name", "--to"]) ?? "");
  const ref = needRef(args, "rename");
  const fallbackName = normalizeBotName(firstStandalonePositional(args) ?? "");
  const name = newName ?? fallbackName;
  if (!name) throw new CliUsageError(`scouts rename needs --name "…" (letters, numbers and spaces).`);
  return editPlan("scouts rename", ref, (bot) => ({ part: "bot", botId: bot.id, value: { ...recordOf(bot), name } }), (bot) => `Renamed ${bot.name} to ${name} (${bot.id}).`);
}

function readSkin(args: string[]): BotSkinId | null {
  const skin = readValue(args, ["--skin"]);
  if (skin && !isBotSkinId(skin)) throw new CliUsageError(`--skin must be one of: ${BOT_SKIN_IDS.join(", ")}.`);
  return skin && isBotSkinId(skin) ? skin : null;
}

function buildLookPlan(args: string[]): CliPlan {
  const animal = readValue(args, ["--animal"]);
  const skin = readSkin(args);
  const ref = needRef(args, "look");
  if (animal && !isBotAnimal(animal)) throw new CliUsageError(`--animal must be one of: ${BOT_ANIMALS.join(", ")}.`);
  if (!animal && !skin) throw new CliUsageError(`scouts look needs --animal (${BOT_ANIMALS.join(", ")}) or --skin (${BOT_SKIN_IDS.join(", ")}).`);
  const nextAnimal = animal && isBotAnimal(animal) ? animal : null;
  return editPlan("scouts look", ref, (bot) => ({
    part: "bot",
    botId: bot.id,
    value: { ...recordOf(bot), look: { ...bot.look, ...(nextAnimal ? { animal: nextAnimal } : {}), ...(skin ? { skin } : {}) } },
  }), (bot) => `${bot.name} is now a ${nextAnimal ?? bot.look.animal}${skin ? ` (${skin})` : ""}.`);
}

function buildProjectPlan(args: string[]): CliPlan {
  const none = readFlag(args, ["--none", "--clear"]);
  const main = readFlag(args, ["--main"]);
  const flagged = readValue(args, ["--project"]);
  const ref = needRef(args, "project");
  const project = none ? "" : flagged ?? firstStandalonePositional(args);
  if (project === null && !main) throw new CliUsageError("scouts project needs a repository or project name, --main or --none.");
  // `--main` alone makes it the main scout of the project it has.
  const noteFor = (bot: BotSummary) => {
    const note = project === null ? bot.project : projectNoteOf(project);
    return note && main ? { ...note, mainAt: new Date().toISOString() } : note;
  };
  return editPlan("scouts project", ref, (bot) => ({ part: "project", botId: bot.id, value: noteFor(bot) }), (bot) => {
    const note = noteFor(bot);
    if (!note) return `${bot.name} has no project now.`;
    return main ? `${bot.name} is now ${projectText(note)}'s main ${BRAND.BOT_NOUN}.` : `${bot.name}'s project is now ${projectText(note)}.`;
  });
}

function buildMutePlan(args: string[], muted: boolean): CliPlan {
  const ref = needRef(args, muted ? "mute" : "unmute");
  return editPlan(muted ? "scouts mute" : "scouts unmute", ref, (bot) => ({ part: "mute", botId: bot.id, value: muted }),
    (bot) => (muted ? `Muted ${bot.name}: no sound, push or unread badge. "Needs you" still shows.` : `Unmuted ${bot.name}.`));
}

function buildHomePlan(args: string[]): CliPlan {
  const flagged = readValue(args, ["--home", "--to"]);
  const ref = needRef(args, "home");
  const choice = readHomeChoice(flagged ?? firstStandalonePositional(args));
  const at = new Date().toISOString();
  return editPlan("scouts home", ref, (bot, values) => {
    const home = homeFrom(choice, values, at);
    assertHomeHasProject(bot, home, choice, values);
    return { part: "home", botId: bot.id, value: home };
  },
    (bot) => `${bot.name} now lives on ${choice.kind === "cloud" ? BRAND.CLOUD_NAME : choice.kind === "this" ? "this computer" : choice.name}. Its memory moves with it; its old chat stays readable where it was.`,
    homeSteps(choice, ref));
}

/** The models the scout's home can run: registry ids, or the ids its home answered. */
function modelIdsOf(value: unknown): Array<{ id: string; efforts: string[] }> {
  const models = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.models) ? value.models : [];
  return models.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = asString(entry.modelId) ?? asString(entry.id);
    if (!id) return [];
    const efforts = Array.isArray(entry.reasoningEfforts)
      ? entry.reasoningEfforts.map((level) => (isRecord(level) ? asString(level.effort) : null)).filter((level): level is string => Boolean(level))
      : [];
    return [{ id, efforts }];
  });
}

function buildBrainPlan(args: string[]): CliPlan {
  const model = readValue(args, ["--model", "--model-id"])?.trim() || null;
  const effort = readValue(args, ["--effort", "--reasoning-effort"])?.trim() || null;
  const ref = needRef(args, "brain");
  if (!model) throw new CliUsageError("scouts brain needs --model <id> (daex scouts brain <scout> --model <id> [--effort <level>]).");
  const check = (values: JsonObject): { id: string; efforts: string[] } => {
    const error = failedStep(values.models);
    if (error) {
      // A home that is off, or a DAEX Cloud computer not made yet: the brain
      // row is the account's, so it is saved anyway, checked against this
      // build's models; the home reads it when it next starts the chat.
      const descriptor = getModelById(model) ?? resolveModelAlias(model) ?? null;
      if (!descriptor) {
        throw new CliToolError(`Its home's models could not be read (${error}), and this build doesn't know ${model}, so nothing changed. Try again when its home is on, or pass a full model id.`, { code: "home_unreachable" });
      }
      const refusal = botBrainRefusal(descriptor.id);
      if (refusal) throw new CliToolError(`${refusal} Nothing changed.`, { code: "model_not_for_scouts" });
      const efforts = [...(descriptor.reasoningTiers ?? [])];
      if (effort && efforts.length && !efforts.includes(effort)) {
        throw new CliToolError(`${descriptor.id} takes effort ${efforts.join(", ")}, not ${effort}.`, { code: "bad_effort" });
      }
      return { id: descriptor.id, efforts };
    }
    const models = modelIdsOf(values.models);
    const found = models.find((entry) => entry.id === model || entry.id.split("/").pop() === model);
    // Checked before "not on its home": the person reads why no scout runs on it, not a list.
    const refusal = botBrainRefusal(found?.id ?? model);
    if (refusal) throw new CliToolError(`${refusal} Nothing changed.`, { code: "model_not_for_scouts" });
    if (!found) {
      const runnable = models.filter((entry) => botBrainRefusal(entry.id) === null);
      throw new CliToolError(`Its home can't run ${model}. It can run: ${runnable.map((entry) => entry.id).join(", ") || "none it reported"}.`, { code: "model_not_on_home" });
    }
    if (effort && found.efforts.length && !found.efforts.includes(effort)) {
      throw new CliToolError(`${found.id} takes effort ${found.efforts.join(", ")}, not ${effort}.`, { code: "bad_effort" });
    }
    return found;
  };
  return {
    kind: "execute",
    label: "scouts brain",
    ...WRITE_PLAN,
    steps: [
      listStep,
      routeStep("models", ref, "chat.models", () => ({}), true, 20_000),
      { ...writeStep("result", (bot, values) => ({ part: "brain", botId: bot.id, value: { modelId: check(values).id, reasoningEffort: effort } }), ref), optional: true },
      // A home that answers moves the live chat now (as the settings page does); else its next ensure reads the row.
      routeStep("identity", ref, "updateIdentity", () => ({}), true, 15_000),
      routeStep("session", ref, "chat.updateSession", () => ({}), true, 15_000),
    ].map((step) => {
      if (step.key !== "identity" && step.key !== "session") return step;
      return {
        ...step,
        // A home that didn't answer the models read won't take a live change either.
        skipWhen: (values: JsonObject) => Boolean(failedStep(values.result)) || !values.result || Boolean(failedStep(values.models)),
        params: (values: JsonObject) => {
          const bot = resolveScoutRef(registryOf(values.list).bots, ref);
          const id = check(values).id;
          return step.key === "identity"
            ? { botId: bot.id, method: "updateIdentity", args: { patch: { modelPreferences: { modelId: id, reasoningEffort: effort } } } }
            : { botId: bot.id, method: "chat.updateSession", args: { modelId: id, reasoningEffort: effort } };
        },
      };
    }),
    shapeResult: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const id = check(values).id;
      const error = failedStep(values.result);
      if (error) writeRefusalHint(new Error(error));
      const live = !failedStep(values.identity) && values.identity !== undefined;
      const homeOff = failedStep(values.models);
      return {
        id: bot.id,
        name: bot.name,
        modelId: id,
        reasoningEffort: effort,
        appliedNow: live,
        message: live
          ? `${bot.name} now runs ${id}${effort ? ` (${effort})` : ""}, from its next turn.`
          : homeOff
            ? `Saved: ${bot.name} runs ${id}${effort ? ` (${effort})` : ""}. Its home isn't reachable now (${homeOff}); it starts its chat on this model (a new ${BRAND.CLOUD_NAME} computer reads it when it boots). Checked against this build's models, not its home's sign-ins.`
            : `Saved: ${bot.name} runs ${id}${effort ? ` (${effort})` : ""}. Its home didn't take it now (${failedStep(values.identity) ?? "no answer"}); it applies when that home next opens its chat.`,
      };
    },
    formatText: (result) => (isRecord(result) ? String(result.message) : ""),
  };
}

function buildDeletePlan(args: string[]): CliPlan {
  const ref = needRef(args, "delete");
  return {
    kind: "execute",
    label: "scouts delete",
    ...WRITE_PLAN,
    steps: [
      listStep,
      // Asked of the brain so its policy speaks (`ADE_ACTION_USER_ONLY.bots`): only the desktop app on this computer passes.
      registryStep("result", "deleteBot", (values) => ({ botId: resolveScoutRef(registryOf(values.list).bots, ref).id }), true),
    ],
    shapeResult: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const error = failedStep(values.result);
      if (error) {
        throw new CliToolError(
          `Not deleted. Only the person deletes a ${BRAND.BOT_NOUN}, in the ${BRAND.NAME} app: open ${bot.name}, then Settings, then Delete. `
          + `No agent and no terminal command can delete one.`,
          { code: "person_only", botId: bot.id, cause: error },
        );
      }
      return { id: bot.id, name: bot.name, deleted: true };
    },
  };
}

/* ── ask and send ── */

type AskWaitResult = {
  botId: string | null;
  name: string | null;
  state: "waiting" | "answered" | "timed_out" | "refused";
  answer: string | null;
  message?: string;
};

/** The scout's reply to this ask in its transcript: the assistant text after the ask's own message. */
export function readAskAnswer(entries: unknown, askText: string, askedAtMs: number, busy: boolean): { found: boolean; answer: string | null; done: boolean } {
  const list = Array.isArray(entries) ? entries.filter(isRecord) : [];
  const needle = askText.trim().slice(0, 200);
  let start = -1;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const entry = list[index]!;
    if (entry.role !== "user") continue;
    const body = `${asString(entry.displayText) ?? ""}\n${asString(entry.text) ?? ""}`;
    const at = Date.parse(asString(entry.timestamp) ?? "");
    // Two minutes of slack for another computer's clock.
    if (body.includes(needle) && (!Number.isFinite(at) || at >= askedAtMs - 120_000)) {
      start = index;
      break;
    }
  }
  if (start < 0) return { found: false, answer: null, done: false };
  const after: string[] = [];
  let closed = false;
  for (const entry of list.slice(start + 1)) {
    if (entry.role === "user") {
      closed = true;
      break;
    }
    const text = asString(entry.text)?.trim();
    if (entry.role === "assistant" && text) after.push(text);
  }
  const answer = after.length ? after[after.length - 1]! : null;
  return { found: true, answer, done: Boolean(answer) && (closed || !busy) };
}

function buildAskPlan(args: string[]): CliPlan {
  const wait = readFlag(args, ["--wait"]);
  const timeoutRaw = readValue(args, ["--wait-timeout", "--wait-ms"]);
  const text = (readValue(args, ["--text", "--message", "--question"]) ?? "").trim();
  const ref = needRef(args, "ask");
  const question = text || args.filter((arg) => !arg.startsWith("-")).join(" ").trim();
  if (!question) throw new CliUsageError(`scouts ask needs --text "…".`);
  if (question.length > BOT_ASK_MAX_TEXT_CHARS) throw new CliUsageError(`An ask is at most ${BOT_ASK_MAX_TEXT_CHARS} characters.`);
  const waitMs = timeoutRaw && Number.isFinite(Number(timeoutRaw)) ? Math.max(5_000, Number(timeoutRaw)) : ASK_WAIT_DEFAULT_MS;
  const inChat = Boolean(process.env.ADE_CHAT_SESSION_ID?.trim());
  const requestId = `cli-${randomUUID()}`;
  const askedAt = Date.now();
  const steps: InvocationStep[] = [
    listStep,
    {
      key: "result",
      method: "bots.ask",
      params: (values) => ({
        botId: resolveScoutRef(registryOf(values.list).bots, ref).id,
        text: question,
        requestId,
        // From a chat with no --wait the answer comes back into that chat.
        replyToCaller: inChat && !wait,
      }),
    },
  ];
  const shapeAsk = (values: JsonObject): JsonObject => {
    const bot = resolveScoutRef(registryOf(values.list).bots, ref);
    const result = isRecord(values.result) ? values.result : {};
    if (result.accepted !== true) {
      return { botId: bot.id, name: bot.name, state: "refused", answer: null, message: asString(result.message) ?? "The ask was refused." } satisfies AskWaitResult;
    }
    if (wait) return { botId: bot.id, name: bot.name, state: "waiting", answer: null } satisfies AskWaitResult;
    const where = result.delivery === "queued_cloud" ? `Its ${BRAND.CLOUD_NAME} computer is waking. ` : "";
    return {
      ...(result as JsonObject),
      botId: bot.id,
      name: bot.name,
      message: inChat
        ? `Asked ${bot.name}. ${where}The answer comes back into this chat as a message. Carry on; don't poll.`
        : `Asked ${bot.name}. ${where}The answer shows in its chat. Add --wait to get it here.`,
    };
  };
  const pollPlan: Extract<CliPlan, { kind: "execute" }> = {
    kind: "execute",
    label: "scouts ask --wait",
    ...READ_PLAN,
    steps: [
      listStep,
      routeStep("read", ref, "chat.read", () => ({ limit: 40 }), true, 15_000),
      routeStep("summary", ref, "chat.getSummary", () => ({}), true, 15_000),
    ],
    shapeResult: (values): AskWaitResult => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const summary = isRecord(values.summary) && !failedStep(values.summary) ? values.summary : null;
      const busy = summary ? summary.status === "active" : true;
      const found = readAskAnswer(failedStep(values.read) ? [] : values.read, question, askedAt, busy);
      if (found.done) return { botId: bot.id, name: bot.name, state: "answered", answer: found.answer };
      if (Date.now() - askedAt > waitMs) {
        return {
          botId: bot.id,
          name: bot.name,
          state: "timed_out",
          answer: found.answer,
          message: `${bot.name} hasn't finished after ${Math.round(waitMs / 1000)} s. Its answer will show in its chat: daex scouts show ${bot.id}.`,
        };
      }
      return { botId: bot.id, name: bot.name, state: "waiting", answer: null };
    },
  };
  const isFinal = (result: unknown): boolean => !isRecord(result) || result.state !== "waiting";
  return {
    kind: "execute",
    label: "scouts ask",
    ...READ_PLAN,
    steps,
    shapeResult: shapeAsk,
    ...(wait
      ? {
          minTimeoutMs: waitMs + 60_000,
          followResult: {
            plan: pollPlan,
            intervalMs: ASK_POLL_MS,
            done: isFinal,
            progress: (result: unknown) => (isRecord(result) && result.state === "waiting" ? `Waiting for ${String(result.name ?? BRAND.BOT_NOUN)} to answer…` : null),
          },
        }
      : {}),
    exitCodeFromResult: (result) => (isRecord(result) && (result.state === "refused" || result.state === "timed_out" || result.accepted === false) ? 1 : 0),
    formatText: (result) => {
      if (!isRecord(result)) return "";
      if (result.state === "answered") return String(result.answer ?? "");
      return String(result.message ?? result.answer ?? "");
    },
  };
}

function buildSendPlan(args: string[]): CliPlan {
  const text = (readValue(args, ["--text", "--message"]) ?? "").trim();
  const ref = needRef(args, "send");
  if (!text) throw new CliUsageError(`scouts send needs --text "…".`);
  return {
    kind: "execute",
    label: "scouts send",
    ...WRITE_PLAN,
    steps: [listStep, { ...routeStep("result", ref, "chat.send", () => ({ text, clientSendId: `cli-${randomUUID()}` })), optional: true }],
    shapeResult: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const error = failedStep(values.result);
      if (error) {
        if (/elevated role/i.test(error)) {
          throw new CliToolError(
            `Only the person sends as themselves to a ${BRAND.BOT_NOUN}. From a chat, ask it instead: daex scouts ask ${bot.id} --text "…".`,
            { code: "person_only", cause: error },
          );
        }
        throw new CliToolError(error, { botId: bot.id });
      }
      return { id: bot.id, name: bot.name, sent: true, message: `Sent to ${bot.name}.` };
    },
    formatText: (result) => (isRecord(result) ? String(result.message) : ""),
  };
}

/* ── A plain chat made a scout ("Make this a scout", `botAdoptChat.ts`) ── */

function buildAdoptPlan(args: string[]): CliPlan {
  const name = normalizeBotName(readValue(args, ["--name"]) ?? "");
  const sessionId = firstStandalonePositional(args)?.trim() || null;
  if (!sessionId) throw new CliUsageError(`scouts adopt needs a chat id (daex chat list prints them).`);
  if (!name) throw new CliUsageError(`scouts adopt needs --name "…" (letters, numbers and spaces).`);
  return {
    kind: "execute",
    label: "scouts adopt",
    ...WRITE_PLAN,
    // This computer's brain makes the scout of a chat it holds and homes it
    // here; another machine's brain refuses an adopt (`botsAdoptChatRefusal`),
    // so a chat elsewhere is adopted on its own computer or from the app.
    steps: [{ key: "result", method: "bots.adoptChat", params: { sessionId, name } }],
    shapeResult: (values) => {
      const result = isRecord(values.result) ? values.result : {};
      const botId = asString(result.botId);
      const chatId = asString(result.sessionId);
      if (!botId || !chatId) throw new CliToolError(`The chat wasn't made a ${BRAND.BOT_NOUN}.`, { result: values.result as JsonObject });
      return {
        id: botId,
        name,
        sessionId: chatId,
        message: `${name} is a ${BRAND.BOT_NOUN} now (${botId}); its chat goes on as ${chatId}. The plain chat is in Recently deleted.`,
      };
    },
    formatText: (result) => (isRecord(result) ? String(result.message) : ""),
  };
}

/* ── Its chat (`daex chat …` on a scout's chat id lands here, cliChatLocate.ts) ── */

const CHAT_VERBS: Record<string, { method: string; write: boolean; formatter?: "chat-read" | "chat-summary" | "chat-pending-inputs" }> = {
  read: { method: "chat.read", write: false, formatter: "chat-read" },
  messages: { method: "chat.read", write: false, formatter: "chat-read" },
  transcript: { method: "chat.read", write: false, formatter: "chat-read" },
  status: { method: "chat.getSummary", write: false, formatter: "chat-summary" },
  show: { method: "chat.getSummary", write: false, formatter: "chat-summary" },
  pending: { method: "chat.pendingInputs", write: false, formatter: "chat-pending-inputs" },
  "pending-inputs": { method: "chat.pendingInputs", write: false, formatter: "chat-pending-inputs" },
  send: { method: "chat.send", write: true },
  message: { method: "chat.send", write: true },
  tell: { method: "chat.send", write: true },
  steer: { method: "chat.steer", write: true },
  interrupt: { method: "chat.interrupt", write: true },
  stop: { method: "chat.interrupt", write: true },
};

function buildChatPlan(args: string[]): CliPlan {
  const ref = args[0] && !args[0].startsWith("-") ? args.shift()! : null;
  if (!ref) throw new CliUsageError(`scouts chat needs a ${BRAND.BOT_NOUN}: its id or its name.`);
  const verbWord = args[0] && !args[0].startsWith("-") ? args.shift()!.toLowerCase() : "read";
  const verb = CHAT_VERBS[verbWord];
  if (!verb) {
    throw new CliUsageError(
      `A ${BRAND.BOT_NOUN}'s chat takes ${[...new Set(Object.keys(CHAT_VERBS))].join(", ")}; got '${verbWord}'. `
      + `To give it work and get the answer back, use \`daex scouts ask ${ref} --text "…"\`.`,
    );
  }
  let methodArgs: JsonObject = {};
  if (verb.method === "chat.read") {
    const rawLimit = Number(readValue(args, ["--limit"]) ?? 50);
    const since = readValue(args, ["--since"]);
    methodArgs = { limit: Number.isFinite(rawLimit) ? rawLimit : 50, ...(since ? { since } : {}) };
  } else if (verb.method === "chat.send" || verb.method === "chat.steer") {
    const text = (readValue(args, ["--text", "--message"]) ?? args.filter((arg) => !arg.startsWith("-")).join(" ")).trim();
    if (!text) throw new CliUsageError(`scouts chat ${verbWord} needs --text "…".`);
    methodArgs = { text, ...(verb.method === "chat.send" ? { clientSendId: `cli-${randomUUID()}` } : {}) };
  }
  return {
    kind: "execute",
    label: `scouts chat ${verbWord}`,
    ...(verb.write ? WRITE_PLAN : READ_PLAN),
    ...(verb.formatter ? { formatter: verb.formatter } : {}),
    steps: [listStep, { ...routeStep("result", ref, verb.method, () => methodArgs), optional: true }],
    shapeResult: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const error = failedStep(values.result);
      if (error && verb.write) writeRefusalHint(new Error(error));
      if (error) throw new CliToolError(error, { botId: bot.id });
      if (verb.write) return { id: bot.id, name: bot.name, done: true, message: `Done: ${verbWord} to ${bot.name}.` };
      if (verb.method === "chat.pendingInputs") {
        const listed = values.result;
        const requests = Array.isArray(listed) ? listed : isRecord(listed) && Array.isArray(listed.requests) ? listed.requests : [];
        return { sessionId: bot.status?.sessionId ?? null, requests };
      }
      return values.result as JsonObject;
    },
    ...(verb.write ? { formatText: (result: unknown) => (isRecord(result) ? String(result.message) : "") } : {}),
  };
}

/* ── Pins (`bots.pins`: account data, the same list the app and the phone show) ── */

function pinText(id: string, rows: readonly JsonObject[]): string {
  const named = parseBotPinId(id);
  if (named?.kind === "chat") return `chat ${named.sessionId} (machine ${named.machineKey})`;
  const row = rows.find((candidate) => candidate.id === id);
  return row ? String(row.name) : id;
}

/** The scout `ref` names by id or exact name, or null when it names none (it may be a chat's id). */
function scoutNamedBy(bots: readonly BotSummary[], ref: string): BotSummary | null {
  const wanted = ref.trim();
  const lowered = wanted.toLowerCase();
  if (isBotId(wanted)) return resolveScoutRef(bots, wanted);
  return bots.some((bot) => bot.name.trim().toLowerCase() === lowered) ? resolveScoutRef(bots, ref) : null;
}

/** This computer's account key, or the machine `--machine` names (key or name), from `machines.list`. */
function chatMachineKey(roster: unknown, machine: string | null): string {
  const machines = isRecord(roster) && roster.state === "ok" && Array.isArray(roster.machines) ? roster.machines.filter(isRecord) : [];
  if (machine) {
    const needle = machine.trim().toLowerCase();
    const hits = machines.filter((row) => asString(row.machineKey)?.toLowerCase() === needle || asString(row.name)?.trim().toLowerCase() === needle);
    const key = hits.length === 1 ? asString(hits[0]!.machineKey) : null;
    if (!key) throw new CliUsageError(`No single machine on your ${BRAND.NAME} account is "${machine}". daex machines list --text names them.`);
    return key;
  }
  const key = asString(machines.find((row) => row.isThisMachine === true)?.machineKey);
  if (!key) {
    throw new CliToolError(
      `This computer has no ${BRAND.NAME} account key yet, so a chat on it can't be pinned. Sign in (daex login), or pass --machine for a chat on another computer.`,
      { code: "no_machine_key" },
    );
  }
  return key;
}

function pinsWriteStep(next: (values: JsonObject) => string[] | null): InvocationStep {
  return {
    key: "result",
    method: "botsRegistry.call",
    optional: true,
    skipWhen: (values) => next(values) === null,
    params: (values) => ({ action: "registryWrite", args: { write: { part: "pins", value: { v: 1, ids: next(values) ?? [] } } satisfies BotPinsWrite } }),
  };
}

function buildPinPlan(args: string[], pinned: boolean): CliPlan {
  const verb = pinned ? "pin" : "unpin";
  const machine = readValue(args, ["--machine"]);
  const ref = firstStandalonePositional(args)?.trim() || null;
  if (!ref) throw new CliUsageError(`scouts ${verb} needs a ${BRAND.BOT_NOUN} (its id or name) or a chat's id.`);
  const bareChat = !parseBotPinId(ref);
  // What the pin names; the same id the app writes (`setBotPinned`).
  const target = (values: JsonObject): { id: string | null; label: string } => {
    const { bots, pins } = registryOf(values.list);
    const named = parseBotPinId(ref);
    if (named?.kind === "chat") return { id: ref, label: `chat ${named.sessionId}` };
    const bot = scoutNamedBy(bots, ref);
    if (bot) return { id: bot.id, label: bot.name };
    if (!pinned) {
      // An unpin finds the chat's pin on whichever machine holds it.
      const held = pins.filter((id) => {
        const chat = parseBotPinId(id);
        return chat?.kind === "chat" && chat.sessionId === ref && (!machine || chat.machineKey === machine);
      });
      if (held.length > 1) throw new CliUsageError(`Chat ${ref} is pinned on ${held.length} machines; pass --machine <key>.`);
      return { id: held[0] ?? null, label: `chat ${ref}` };
    }
    const id = botChatPinId(chatMachineKey(values.roster, machine), ref);
    if (!id) throw new CliUsageError(`"${ref}" isn't a ${BRAND.BOT_NOUN} on this account or a chat id that can be pinned.`);
    return { id, label: `chat ${ref}` };
  };
  // The new list, or null when nothing changes. Pins append to the end; gone scouts drop out on the way.
  const next = (values: JsonObject): string[] | null => {
    const { bots, pins } = registryOf(values.list);
    const { id } = target(values);
    if (!id) return null;
    if (pinned === pins.includes(id)) return null;
    const live = new Set(bots.map((bot) => bot.id));
    const list = (pinned ? [...pins, id] : pins.filter((held) => held !== id)).filter((held) => !isBotId(held) || live.has(held));
    if (pinned && list.length > BOT_PINS_MAX) {
      throw new CliToolError(`You can pin up to ${BOT_PINS_MAX}. Unpin one to pin another.`, { code: "pins_full" });
    }
    return list;
  };
  return {
    kind: "execute",
    label: `scouts ${verb}`,
    ...WRITE_PLAN,
    steps: [
      listStep,
      // A bare chat id is pinned under its machine's account key.
      ...(pinned && bareChat ? [{ key: "roster", method: "machines.list", params: { includeProjects: false }, optional: true } satisfies InvocationStep] : []),
      pinsWriteStep(next),
    ],
    shapeResult: (values) => {
      const error = failedStep(values.result);
      if (error) writeRefusalHint(new Error(error));
      const { id, label } = target(values);
      const changed = values.result !== undefined && values.result !== null;
      const message = !id
        ? `${label} isn't pinned.`
        : changed
          ? (pinned ? `Pinned ${label}. It shows at the top of the list on every device.` : `Unpinned ${label}.`)
          : (pinned ? `${label} is already pinned.` : `${label} isn't pinned.`);
      return { id, pinned, changed, message };
    },
    formatText: (result) => (isRecord(result) ? String(result.message) : ""),
  };
}

/* ── A scout's own screen (`bots.screenStop`, the app's and the phone's stop) ── */

function buildScreenPlan(args: string[]): CliPlan {
  const verb = args[0] && !args[0].startsWith("-") ? args.shift()!.toLowerCase() : "";
  if (verb !== "stop") throw new CliUsageError(`scouts screen takes stop: daex scouts screen stop <id|name>.`);
  const ref = needRef(args, "screen stop");
  return {
    kind: "execute",
    label: "scouts screen stop",
    ...WRITE_PLAN,
    // This computer's brain stops a screen it holds; a scout that lives
    // elsewhere is stopped on its home or from the app.
    steps: [
      listStep,
      {
        key: "result",
        method: "bots.screenStop",
        optional: true,
        params: (values) => ({ botId: resolveScoutRef(registryOf(values.list).bots, ref).id }),
      },
    ],
    shapeResult: (values) => {
      const bot = resolveScoutRef(registryOf(values.list).bots, ref);
      const error = failedStep(values.result);
      if (error) {
        if (/^Only the user/i.test(error)) {
          throw new CliToolError(
            `Only the person stops a ${BRAND.BOT_NOUN}'s screen from a terminal. Inside its chat, a ${BRAND.BOT_NOUN} stops its own with \`daex screen\`.`,
            { code: "person_only", cause: error },
          );
        }
        if (/doesn't live on this computer/i.test(error) && bot.home) {
          throw new CliToolError(
            `${bot.name} lives on ${homeText(bot.home)}. Stop its screen on that computer (daex scouts screen stop ${bot.id}) or in the ${BRAND.NAME} app.`,
            { code: "bot_not_hosted_here", botId: bot.id },
          );
        }
        throw new CliToolError(error, { botId: bot.id });
      }
      return { id: bot.id, name: bot.name, stopped: true, message: `Stopped ${bot.name}'s screen.` };
    },
    formatText: (result) => (isRecord(result) ? String(result.message) : ""),
  };
}

/* ── The family ── */

export function buildScoutsPlan(args: string[], helpText: string): CliPlan {
  const sub = args[0] && !args[0].startsWith("-") ? args.shift()! : "list";
  switch (sub) {
    case "list":
    case "ls":
      return buildListPlan();
    case "show":
      return buildShowPlan(args);
    case "status":
      return buildStatusPlan(args);
    case "create":
    case "new":
      return buildCreatePlan(args);
    case "rename":
      return buildRenamePlan(args);
    case "look":
      return buildLookPlan(args);
    case "project":
      return buildProjectPlan(args);
    case "brain":
    case "model":
      return buildBrainPlan(args);
    case "home":
    case "move":
      return buildHomePlan(args);
    case "mute":
      return buildMutePlan(args, true);
    case "unmute":
      return buildMutePlan(args, false);
    case "delete":
    case "rm":
      return buildDeletePlan(args);
    case "ask":
      return buildAskPlan(args);
    case "send":
      return buildSendPlan(args);
    case "chat":
      return buildChatPlan(args);
    case "adopt":
      return buildAdoptPlan(args);
    case "pin":
      return buildPinPlan(args, true);
    case "unpin":
      return buildPinPlan(args, false);
    case "screen":
      return buildScreenPlan(args);
    case "help":
      return { kind: "help", text: helpText };
    default:
      throw new CliUsageError(`Unknown scouts subcommand '${sub}'. Run 'daex help scouts'.`);
  }
}
