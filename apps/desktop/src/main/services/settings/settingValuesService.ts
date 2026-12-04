import { randomUUID } from "node:crypto";
import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey } from "../../../shared/accountSettingsScope";
import { accountMachineDisplayName, selectAccountMachine } from "../../../shared/accountDirectory";
import { BRAND } from "../../../shared/brand";
import { AdeExpectedError } from "../../../shared/expectedError";
import { KEYBINDING_UNASSIGNED } from "../../../shared/keybindings";
import { DEFAULT_LANE_BRANCH_PATTERN } from "../../../shared/laneBranchName";
import { DEFAULT_LANE_START, type LaneStart } from "../../../shared/laneStart";
import {
  SETTING_ASK_REASONS,
  SETTING_VALUES,
  describeSettingValueKind,
  formatSettingValue,
  parseSettingValue,
  settingValueSpec,
  type SettingValueHome,
  type SettingValueSpec,
} from "../../../shared/settingValues";
import type { DesktopAppSettingsPort } from "../../../shared/desktopAppSettings";
import { defaultQuickSlots, normalizeQuickSlots, QUICK_SLOTS_ACCOUNT_KEY, type ModelProfile, type QuickSlotsPreferences } from "../../../shared/quickSlots";
import type { RepositoryKeys } from "../../../shared/repositoryAliases";
import { deviceTimeZone, normalizeSpendCapSettings, SPEND_CAP_SETTING_KEY, type SpendCapKind, type SpendCapSettings } from "../../../shared/spendCap";
import { SETTING_CHANGE_REQUEST_METADATA_KEY } from "../../../shared/settingChangeRequest";
import { DEFAULT_ATTENTION_PREFERENCES } from "../../../shared/types/attention";
import type { AttentionPolicyEventKind, AttentionPreferences } from "../../../shared/types/attention";
import { DEFAULT_ANDROID_MACHINE_PREFERENCES, type AndroidMachinePreferences } from "../../../shared/types/androidEmulatorRecording";
import type { AdeAccountMachine } from "../../../shared/types/account";
import type { KeybindingsSnapshot, LaneTemplate } from "../../../shared/types";
import type { NewLaneDefaultsPatch, NewLaneDefaultsSnapshot, SetComputerBranchNamesArgs } from "../../../shared/types/lanes";
import type { ProjectConfigCandidate, ProjectConfigSnapshot } from "../../../shared/types/config";
import type { TerminalShellSettings } from "../../../shared/types/terminalShells";
import { DAEX_CLOUD_WHERE_KEY } from "../../../shared/whereScope";
import { cardTimeoutMs, joinInFlight, type CardRequestChatInput } from "../chat/chatCardRequest";

/**
 * Reads and changes the settings in `shared/settingValues.ts`, for
 * `daex settings get|set` and every agent that runs it.
 *
 * Each value goes through the service Settings itself uses, so a change made
 * here and one made by hand are the same change. `approval` says who is asking
 * and is stamped by the RPC server: an agent changing a setting with an `ask`
 * reason gets a card in its own chat, and the change runs inside the person's yes.
 */

export type SettingChangeApproval = { by: "person" } | { by: "agent"; chatSessionId: string | null };

type Awaitable<T> = T | Promise<T>;

export type SettingValuesDeps = {
  account: {
    get(scope: string, key: string): unknown;
    set(scope: string, key: string, value: unknown): boolean;
    remove(scope: string, key: string): boolean;
  } | null;
  /** The signed-in account, or null. */
  accountUserId(): string | null;
  /** This computer, as per-computer rows name it. */
  thisComputer(): string | null;
  listComputers(): Promise<AdeAccountMachine[]>;
  projectConfig: { get(): ProjectConfigSnapshot; save(candidate: ProjectConfigCandidate): unknown } | null;
  lanes: {
    getNewLaneDefaults(): Awaitable<NewLaneDefaultsSnapshot>;
    setNewLaneDefaults(patch: NewLaneDefaultsPatch): unknown;
    setComputerBranchNames(args: SetComputerBranchNamesArgs): unknown;
    listTemplates(): Awaitable<LaneTemplate[]>;
  } | null;
  notifications: {
    getPreferences(args: { accountOwnerId: string }): Promise<AttentionPreferences>;
    putPreferences(args: { accountOwnerId: string; preferences: AttentionPreferences }): Promise<unknown>;
  } | null;
  shortcuts: {
    get(): KeybindingsSnapshot;
    set(args: { overrides: KeybindingsSnapshot["overrides"] }): unknown;
  } | null;
  keepAwake: { getSnapshot(): Awaitable<{ level: string }>; setLevel(args: { level: string }): unknown } | null;
  terminalShell: { getShellSettings(): Promise<TerminalShellSettings>; setDefaultShell(args: { shellId: string | null }): Promise<unknown> } | null;
  android: { getMachinePreferences(): Promise<unknown>; setMachinePreferences(patch: Record<string, unknown>): Promise<unknown> } | null;
  sessions: { getLifecycleSettings(): unknown; updateLifecycleSettings(patch: Record<string, unknown>): unknown } | null;
  /** Settings this computer's desktop app holds. */
  app: DesktopAppSettingsPort | null;
  /** Null puts the folder's name back. */
  projectName: { get(): Promise<string | null>; set(name: string | null): Promise<unknown> } | null;
  /** The open project's repository on the account; null with none. */
  repository(): RepositoryKeys | null;
  continueChats: { get(): boolean; set(enabled: boolean): void };
  requestChatInput: CardRequestChatInput | null;
  /** Open windows re-read the account's settings. */
  accountChanged(): void;
};

type Place = { id: string; name: string };
type Value = string | number | boolean | null | undefined;

export type SettingValueRow = {
  id: string;
  label: string;
  /** Undefined: nobody changed it, so it follows the default. */
  value: Value;
  text: string;
  accepts: string;
  where: string;
  /** Computers that have their own value. */
  exceptions?: Array<{ computer: string; value: Value; text: string }>;
  asksFirst?: string;
};

export type SettingChangeResult = {
  status: "saved" | "kept" | "timed_out";
  id: string;
  label: string;
  text: string;
  where: string;
  next?: string;
};

const WHERE: Record<SettingValueHome["in"], string> = {
  account: "every computer",
  computer: "this computer",
  project: "this project, on this computer",
  app: "this computer",
  service: "",
};
const SERVICE_WHERE: Record<Extract<SettingValueHome, { in: "service" }>["service"], string> = {
  lanes: "this project, on every computer",
  notifications: "your account",
  shortcuts: "this computer",
  "keep-awake": "this computer",
  "terminal-shell": "this computer",
  "continue-chats": "this computer",
  android: "this computer",
  sessions: "this project, on this computer",
  "project-name": "this project, on every computer",
  "spend-cap": "this project, on every computer",
  jira: "this project, on this computer",
  "quick-slots": "every computer",
};

function refuse(message: string): never {
  throw new AdeExpectedError(message, "user");
}

function need<T>(service: T | null, what: string): T {
  return service ?? refuse(`${what} can't be changed here. Open a project in ${BRAND.NAME} and try again.`);
}

function settingLink(entry: SettingValueSpec): string {
  return `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://settings/${entry.entryId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readPath(source: unknown, path: readonly string[]): Value {
  let node: unknown = source;
  for (const part of path) node = isRecord(node) ? node[part] : undefined;
  return node as Value;
}

/** A copy of `source` with one value set; undefined removes it. */
function withPath(source: unknown, [head, ...rest]: readonly string[], value: unknown): Record<string, unknown> {
  const next = { ...(isRecord(source) ? source : {}) };
  const child = rest.length ? withPath(next[head!], rest, value) : value;
  if (child === undefined) delete next[head!];
  else next[head!] = child;
  return next;
}

const NOT_SAVED = `${BRAND.NAME} couldn't save this to your account. Check that you are signed in and try again.`;

/** "Fast = model low; Deep = model high". A profile that keeps its name keeps its id, so its slots still find it. */
function readModelProfiles(text: string, current: readonly ModelProfile[]): ModelProfile[] {
  return text.split(";").map((part) => {
    const [name = "", setup = ""] = part.split(/=(.*)/s).map((piece) => piece.trim());
    const [modelId = "", reasoningEffort = null] = setup.split(/\s+/);
    const id = current.find((profile) => profile.name.toLowerCase() === name.toLowerCase())?.id ?? `profile-${randomUUID()}`;
    return { id, name, modelId, reasoningEffort };
  });
}

/** `undefined` puts the slot's own default back. */
function withSlot(slots: QuickSlotsPreferences["slots"], index: number, value: Value): QuickSlotsPreferences["slots"] {
  const next = value === undefined
    ? defaultQuickSlots().find((slot) => slot.index === index)!
    : { index, commandId: value === "empty" ? null : String(value) };
  return slots.map((slot) => slot.index === index ? next : slot);
}

const clock = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

function readClock(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  const minute = match ? Number(match[1]) * 60 + Number(match[2]) : Number.NaN;
  return match && Number(match[2]) < 60 && minute < 24 * 60 ? minute : null;
}

const openRequests = new Map<string, Promise<boolean | "timed_out">>();

/** The card that asks the person before an agent's change. True: they said yes and `apply` ran. */
export async function askBeforeSettingChange(
  requestChatInput: CardRequestChatInput | null,
  approval: SettingChangeApproval,
  card: { key: string; title: string; reason: string; link: string; yes: string },
  apply: () => Promise<void>,
): Promise<boolean | "timed_out"> {
  if (approval.by === "person") {
    await apply();
    return true;
  }
  const { chatSessionId } = approval;
  if (!chatSessionId || !requestChatInput) {
    refuse(`Only the person can make this change. ${card.reason} Give them this link: ${card.link}`);
  }
  return joinInFlight(openRequests, `${chatSessionId}\n${card.key}`, async () => {
    const change: { pending: Promise<void> | null } = { pending: null };
    const response = await requestChatInput({
      chatSessionId,
      title: card.title,
      body: card.reason,
      timeoutMs: cardTimeoutMs({}),
      allowsFreeform: false,
      eventDescription: card.title,
      providerMetadata: { [SETTING_CHANGE_REQUEST_METADATA_KEY]: { title: card.title } },
      beforeAccept: async (answers) => {
        if (answers.decision?.[0] !== "change") return;
        change.pending = apply();
        await change.pending;
      },
      questions: [{
        id: "decision",
        header: "Settings",
        question: `${card.title} ${card.reason}`,
        allowsFreeform: false,
        options: [
          { label: card.yes, value: "change" },
          { label: "Keep it as it is", value: "keep" },
        ],
      }],
    });
    // Read from the change, not the card: a card can close while the change runs.
    if (change.pending && await change.pending.then(() => true, () => false)) return true;
    return response.timedOut ? "timed_out" : false;
  });
}

export function createSettingValuesService(deps: SettingValuesDeps) {
  const requireSpec = (id: unknown): SettingValueSpec => {
    const text = typeof id === "string" ? id : "";
    return settingValueSpec(text)
      ?? refuse(`There is no setting called "${text}" to change here. Run \`daex settings list <words>\` to find its name.`);
  };

  const account = () => deps.account && deps.accountUserId()
    ? deps.account
    : refuse(`This setting is kept on your ${BRAND.NAME} account. Sign in on this computer first.`);

  const resolveComputer = async (raw: string, cloudAllowed: boolean): Promise<Place> => {
    const wanted = raw.trim();
    if (/^(daex )?cloud$/i.test(wanted)) {
      return cloudAllowed
        ? { id: DAEX_CLOUD_WHERE_KEY, name: `${BRAND.NAME} Cloud` }
        : refuse(`${BRAND.NAME} Cloud has no screen of its own, so this setting doesn't apply there.`);
    }
    const here = deps.thisComputer();
    if (/^(this|here|this computer)$/i.test(wanted) && here) return { id: here, name: "this computer" };
    const machine = selectAccountMachine(await deps.listComputers(), wanted);
    const name = accountMachineDisplayName(machine) ?? wanted;
    return machine.deviceId ? { id: machine.deviceId, name } : refuse(`${name} hasn't checked in with its details yet. Open ${BRAND.NAME} there once.`);
  };

  const computerKey = (id: string | null, key: string): string =>
    accountDeviceSettingKey(id, key) ?? refuse(`${BRAND.NAME} doesn't know which computer this is yet. Try again in a moment.`);

  const owner = (): string => deps.accountUserId() ?? refuse(`Sign in to ${BRAND.NAME} on this computer first.`);

  const readNotifications = (preferences: AttentionPreferences, part: string): Value => {
    const scope = preferences.account;
    if (part.startsWith("event:")) {
      const policy = scope.eventPolicies[part.slice(6) as AttentionPolicyEventKind];
      return policy === "ambient" ? "activity" : policy;
    }
    if (part === "quietHours") return scope.quietHours.enabled ? `${clock(scope.quietHours.startMinute)}-${clock(scope.quietHours.endMinute)}` : null;
    return scope[part as "soundsEnabled"];
  };

  const writeNotifications = (preferences: AttentionPreferences, part: string, value: Value): AttentionPreferences => {
    const patch = (fields: Partial<AttentionPreferences["account"]>) => ({ ...preferences, account: { ...preferences.account, ...fields } });
    if (part.startsWith("event:")) {
      const policy = value === "activity" ? "ambient" : value;
      return patch({ eventPolicies: { ...preferences.account.eventPolicies, [part.slice(6)]: policy } });
    }
    if (part !== "quietHours") return patch({ [part]: value });
    if (value === null) return patch({ quietHours: { ...preferences.account.quietHours, enabled: false } });
    const [start, end] = String(value).split("-").map(readClock);
    if (start == null || end == null || start === end) refuse('Quiet hours are two times, like "22:00-08:00", or "off".');
    return patch({ quietHours: { enabled: true, startMinute: start, endMinute: end, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
  };

  const quickSlots = (): QuickSlotsPreferences => normalizeQuickSlots(deps.account?.get(ACCOUNT_SCOPE_ALL, QUICK_SLOTS_ACCOUNT_KEY));

  const repository = (): RepositoryKeys =>
    deps.repository() ?? refuse("This project has no GitHub repository, so its spend cap is changed in Settings on this computer.");

  const spendCap = (): SpendCapSettings => {
    for (const scope of repository().read) {
      const held = normalizeSpendCapSettings(account().get(scope, SPEND_CAP_SETTING_KEY));
      if (held) return held;
    }
    return { v: 1, caps: [] };
  };
  /** The one cap `daex settings` changes: every provider, every chat and run. */
  const isPlainCap = (kind: string) => (rule: SpendCapSettings["caps"][number]): boolean =>
    rule.kind === kind && rule.provider === "any" && !rule.automationRuleId;

  const readService = async (home: Extract<SettingValueHome, { in: "service" }>): Promise<Value> => {
    switch (home.service) {
      case "lanes": {
        const snapshot = await need(deps.lanes, "Lane settings").getNewLaneDefaults();
        const { start, templateId } = snapshot.defaults;
        if (home.part === "branch-names") return (snapshot.branchNames?.everywhere ?? snapshot.defaults).branchPattern;
        if (home.part === "start-on") return start.on;
        if (home.part === "template") {
          return templateId && ((await deps.lanes!.listTemplates()).find((entry) => entry.id === templateId)?.name ?? templateId);
        }
        return start.from === "branch" ? start.branch ?? undefined : start.from;
      }
      case "notifications":
        return readNotifications(await need(deps.notifications, "Notifications").getPreferences({ accountOwnerId: owner() }), home.part);
      case "shortcuts": {
        const { overrides, definitions } = need(deps.shortcuts, "Shortcuts").get();
        const binding = overrides.find((entry) => entry.id === home.part)?.binding
          ?? definitions.find((entry) => entry.id === home.part)?.defaultBinding;
        return binding === KEYBINDING_UNASSIGNED ? null : binding;
      }
      case "keep-awake":
        return (await need(deps.keepAwake, "Keep awake").getSnapshot()).level;
      case "terminal-shell":
        return (await need(deps.terminalShell, "The terminal shell").getShellSettings()).defaultShellId;
      case "continue-chats":
        return deps.continueChats.get();
      case "android":
        return readPath(await need(deps.android, "Android settings").getMachinePreferences(), ["preferences", home.part]);
      case "sessions":
        return readPath(need(deps.sessions, "Chat settings").getLifecycleSettings(), [home.part]);
      case "project-name":
        return await need(deps.projectName, "The project's name").get();
      case "spend-cap":
        return spendCap().caps.find(isPlainCap(home.part))?.limit ?? 0;
      case "jira":
        return need(deps.projectConfig, "Project settings").get().effective.issueTrackers?.jira?.projectKeys.join(", ") || null;
      case "quick-slots": {
        const { slots, profiles } = quickSlots();
        if (home.part !== "profiles") return slots.find((slot) => slot.index === Number(home.part))?.commandId ?? "empty";
        return profiles.map(({ name, modelId, reasoningEffort }) => [`${name} = ${modelId}`, reasoningEffort].filter(Boolean).join(" ")).join("; ") || null;
      }
    }
  };

  /** `undefined` puts the default back. */
  const writeService = async (home: Extract<SettingValueHome, { in: "service" }>, value: Value, on: Place | null): Promise<void> => {
    switch (home.service) {
      case "lanes": {
        const lanes = need(deps.lanes, "Lane settings");
        const snapshot = await lanes.getNewLaneDefaults();
        if (home.part === "branch-names") {
          if (!on) return void await lanes.setNewLaneDefaults({ branchPattern: value === undefined ? DEFAULT_LANE_BRANCH_PATTERN : String(value) });
          const current = snapshot.branchNames?.computers.find((entry) => entry.computer === on.id)?.naming ?? snapshot.branchNames?.everywhere;
          return void await lanes.setComputerBranchNames({
            computer: on.id,
            naming: value === undefined ? null : { ...current, branchPattern: String(value) },
          });
        }
        if (home.part === "template") {
          const templates = value == null ? [] : await lanes.listTemplates();
          const wanted = String(value).toLowerCase();
          const template = templates.find((entry) => entry.id.toLowerCase() === wanted) ?? templates.find((entry) => entry.name.toLowerCase() === wanted);
          if (value != null && !template) refuse(`There is no lane template called "${value}".`);
          return void await lanes.setNewLaneDefaults({ templateId: template?.id ?? null });
        }
        const { start } = snapshot.defaults;
        if (home.part === "start-on") {
          return void await lanes.setNewLaneDefaults({ start: { ...start, on: (value ?? DEFAULT_LANE_START.on) as LaneStart["on"] } });
        }
        const from = value === undefined ? DEFAULT_LANE_START.from : value === "default" || value === "primary" ? value : "branch";
        return void await lanes.setNewLaneDefaults({ start: { from, on: start.on, ...(from === "branch" ? { branch: String(value) } : {}) } });
      }
      case "notifications": {
        const notifications = need(deps.notifications, "Notifications");
        const accountOwnerId = owner();
        const preferences = await notifications.getPreferences({ accountOwnerId });
        const next = value === undefined ? readNotifications(DEFAULT_ATTENTION_PREFERENCES, home.part) : value;
        return void await notifications.putPreferences({ accountOwnerId, preferences: writeNotifications(preferences, home.part, next) });
      }
      case "shortcuts": {
        const shortcuts = need(deps.shortcuts, "Shortcuts");
        const others = shortcuts.get().overrides.filter((entry) => entry.id !== home.part);
        return void shortcuts.set({ overrides: value === undefined ? others : [...others, { id: home.part, binding: value === null ? KEYBINDING_UNASSIGNED : String(value) }] });
      }
      case "keep-awake":
        return void await need(deps.keepAwake, "Keep awake").setLevel({ level: String(value ?? "never") });
      case "terminal-shell":
        return void await need(deps.terminalShell, "The terminal shell").setDefaultShell({ shellId: value == null ? null : String(value) });
      case "continue-chats":
        return deps.continueChats.set(value !== false);
      case "android": {
        const next = value === undefined ? DEFAULT_ANDROID_MACHINE_PREFERENCES[home.part as keyof AndroidMachinePreferences] : value;
        return void await need(deps.android, "Android settings").setMachinePreferences({ [home.part]: next });
      }
      case "sessions":
        return void need(deps.sessions, "Chat settings").updateLifecycleSettings({ [home.part]: value ?? home.part === "autoSettleLaneSessionsOnPrMerge" });
      case "project-name":
        return void await need(deps.projectName, "The project's name").set(value == null ? null : String(value));
      case "spend-cap": {
        const { caps, timeZone } = spendCap();
        const old = caps.find(isPlainCap(home.part));
        const limit = Number(value ?? 0);
        const next: SpendCapSettings = {
          v: 1,
          timeZone: timeZone ?? deviceTimeZone(),
          caps: [
            ...caps.filter((rule) => rule !== old),
            ...(limit > 0 ? [{ chats: "block" as const, automations: "block" as const, ...old, id: old?.id ?? `cap-${home.part}`, kind: home.part as SpendCapKind, provider: "any", limit }] : []),
          ],
        };
        if (!account().set(repository().write, SPEND_CAP_SETTING_KEY, next)) refuse(NOT_SAVED);
        return deps.accountChanged();
      }
      case "jira": {
        const config = need(deps.projectConfig, "Project settings");
        const { shared, local } = config.get();
        const projectKeys = value == null ? [] : [...new Set(String(value).split(",").map((key) => key.trim().toUpperCase()))];
        return void config.save({ shared, local: { ...local, issueTrackers: { ...local.issueTrackers, jira: { projectKeys } } } });
      }
      case "quick-slots": {
        const current = quickSlots();
        const next = home.part === "profiles"
          ? { ...current, profiles: value == null ? [] : readModelProfiles(String(value), current.profiles) }
          : { ...current, slots: withSlot(current.slots, Number(home.part), value) };
        if (!account().set(ACCOUNT_SCOPE_ALL, QUICK_SLOTS_ACCOUNT_KEY, next)) refuse(NOT_SAVED);
        return deps.accountChanged();
      }
    }
  };

  const whereOf = (entry: SettingValueSpec): string =>
    entry.home.in === "service" ? SERVICE_WHERE[entry.home.service] : WHERE[entry.home.in];

  const computersWithBranchNames = async (): Promise<Array<{ computer: string; pattern: string }>> => {
    const snapshot = await need(deps.lanes, "Lane settings").getNewLaneDefaults();
    const own = snapshot.branchNames?.computers ?? [];
    if (!own.length) return [];
    const machines = await deps.listComputers().catch(() => []);
    return own.map(({ computer, naming }) => {
      const machine = machines.find((entry) => entry.deviceId === computer);
      const name = computer === DAEX_CLOUD_WHERE_KEY ? `${BRAND.NAME} Cloud` : machine ? accountMachineDisplayName(machine) : null;
      return { computer: name ?? computer, pattern: naming.branchPattern };
    });
  };

  const get = async (args: { id?: unknown; on?: unknown } = {}): Promise<SettingValueRow> => {
    const entry = requireSpec(args.id);
    const { home } = entry;
    const on = typeof args.on === "string" && args.on.trim() ? args.on : null;
    let where = whereOf(entry);
    let value: Value;
    let exceptions: SettingValueRow["exceptions"];
    if (home.in === "account") {
      const stored = deps.account?.get(ACCOUNT_SCOPE_ALL, home.key);
      value = home.field ? readPath(stored, [home.field]) : stored as Value;
    } else if (home.in === "computer") {
      const place = on ? await resolveComputer(on, false) : null;
      if (place) where = place.name;
      const id = place?.id ?? deps.thisComputer();
      value = id ? deps.account?.get(ACCOUNT_SCOPE_ALL, computerKey(id, home.key)) as Value : undefined;
    } else if (home.in === "app") {
      value = await need(deps.app, entry.label).get(home.setting);
    } else if (home.in === "project") {
      const config = need(deps.projectConfig, "Project settings").get();
      value = readPath(config.local, home.path) ?? readPath(config.effective, home.path);
    } else {
      value = await readService(home);
      if (home.part === "branch-names") {
        exceptions = (await computersWithBranchNames()).map(({ computer, pattern }) => ({ computer, value: pattern, text: pattern }));
        if (exceptions.length) where = "everywhere else";
      }
    }
    return {
      id: entry.id,
      label: entry.label,
      value,
      text: formatSettingValue(entry, value),
      accepts: describeSettingValueKind(entry.kind),
      where,
      ...(exceptions?.length ? { exceptions } : {}),
      ...(entry.ask ? { asksFirst: SETTING_ASK_REASONS[entry.ask] } : {}),
    };
  };

  const write = async (entry: SettingValueSpec, value: Value, places: Place[]): Promise<void> => {
    const { home } = entry;
    if (home.in === "service") {
      for (const place of places.length ? places : [null]) await writeService(home, value, place);
      return;
    }
    if (home.in === "app") {
      await need(deps.app, entry.label).set(home.setting, value);
      return;
    }
    if (home.in === "project") {
      const config = need(deps.projectConfig, "Project settings");
      const snapshot = config.get();
      config.save({ shared: snapshot.shared, local: withPath(snapshot.local, home.path, value) as ProjectConfigCandidate["local"] });
      return;
    }
    const store = account();
    const keys = home.in === "account" ? [home.key] : places.map((place) => computerKey(place.id, home.key));
    for (const key of keys) {
      const field = home.in === "account" ? home.field : undefined;
      const next = field ? withPath(store.get(ACCOUNT_SCOPE_ALL, key), [field], value) : value;
      const saved = next === undefined ? store.remove(ACCOUNT_SCOPE_ALL, key) : store.set(ACCOUNT_SCOPE_ALL, key, next);
      if (!saved) refuse(NOT_SAVED);
    }
    deps.accountChanged();
  };

  const change = async (
    args: { id?: unknown; on?: unknown; everywhere?: unknown; approval?: SettingChangeApproval },
    read: (entry: SettingValueSpec) => Value,
  ): Promise<SettingChangeResult> => {
    const entry = requireSpec(args.id);
    const value = read(entry);
    const { home } = entry;
    const perComputer = home.in === "computer";
    const branchNames = home.in === "service" && home.part === "branch-names";
    const named = (Array.isArray(args.on) ? args.on : [args.on]).filter((on): on is string => typeof on === "string" && on.trim().length > 0);
    if (named.length && !perComputer && !branchNames) {
      refuse(whereOf(entry).includes("this computer")
        ? `${entry.label} belongs to one computer. To change it on another, run this command with --machine "<name>".`
        : `${entry.label} is the same on every computer, so it can't be set for one.`);
    }
    let places = await Promise.all(named.map((on) => resolveComputer(on, branchNames)));
    if (perComputer && args.everywhere === true) {
      places = (await deps.listComputers()).flatMap((machine) =>
        machine.deviceId ? [{ id: machine.deviceId, name: accountMachineDisplayName(machine) ?? machine.deviceId }] : []);
    } else if (perComputer && !places.length) {
      places = [{ id: deps.thisComputer() ?? "", name: "this computer" }];
    }
    const where = args.everywhere === true && perComputer
      ? "every computer you have now"
      : places.length ? places.map((place) => place.name).join(", ") : whereOf(entry);
    const text = formatSettingValue(entry, value);
    const result = { id: entry.id, label: entry.label, text, where };
    // Anything not stamped by the RPC server counts as an agent with no chat.
    const approval: SettingChangeApproval = entry.ask ? args.approval ?? { by: "agent", chatSessionId: null } : { by: "person" };
    const answer = await askBeforeSettingChange(deps.requestChatInput, approval, {
      key: `${entry.id}\n${text}\n${where}`,
      title: `Change "${entry.label}" to ${text}?`,
      reason: entry.ask ? SETTING_ASK_REASONS[entry.ask] : "",
      link: settingLink(entry),
      yes: "Change it",
    }, () => write(entry, value, places));
    if (answer === true) return { status: "saved", ...result };
    return answer === "timed_out"
      ? { status: "timed_out", ...result, next: "Nobody answered, so nothing changed. Ask again when the person is around." }
      : { status: "kept", ...result, next: "The person kept it as it is. Don't ask again unless they bring it up." };
  };

  return {
    /** Every setting that can be changed by name, narrowed by words. */
    list: (args: { query?: unknown } = {}): Array<Pick<SettingValueRow, "id" | "label" | "accepts" | "where" | "asksFirst">> => {
      const words = typeof args.query === "string" ? args.query.toLowerCase().split(/\s+/).filter(Boolean) : [];
      return SETTING_VALUES
        .filter((entry) => words.every((word) => `${entry.id} ${entry.label}`.toLowerCase().includes(word)))
        .map((entry) => ({
          id: entry.id,
          label: entry.label,
          accepts: describeSettingValueKind(entry.kind),
          where: whereOf(entry),
          ...(entry.ask ? { asksFirst: SETTING_ASK_REASONS[entry.ask] } : {}),
        }));
    },
    get,
    set: (args: { id?: unknown; value?: unknown; on?: unknown; everywhere?: unknown; approval?: SettingChangeApproval } = {}) =>
      change(args, (entry) => parseSettingValue(entry, args.value)),
    reset: (args: { id?: unknown; on?: unknown; everywhere?: unknown; approval?: SettingChangeApproval } = {}) =>
      change(args, () => undefined),
  };
}
