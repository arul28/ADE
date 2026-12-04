/**
 * Makes "Stored in your ADE account" true for the preferences that claim it.
 *
 * Settings has shown that chip on every account-scoped row since the scope
 * model landed, but nothing read from or wrote to the account settings store —
 * every one of those preferences lived in this machine's localStorage and went
 * no further. This module is the missing half: one hydrator that pulls the
 * account's rows in, and one subscription that pushes local changes back out.
 *
 * Three rules shape it.
 *
 * Local first. A setter writes to the store and to localStorage exactly as it
 * always did, and only then does the account hear about it. Offline, signed
 * out, brain restarting — the preference still changes, instantly, and syncs
 * when it can. A settings page that waited on a Worker would be unusable on a
 * train, and the account is supposed to make settings follow you, not make
 * them require a server.
 *
 * Newer only, per key. Every key carries a local `updatedAt`, so a remote row
 * is applied only when it is strictly newer than what this machine holds. That
 * is the same last-writer-wins rule the brain's store uses, and keeping the
 * comparison per key rather than per blob is what stops one machine's theme
 * change reverting another machine's font size. The user is never shown a
 * conflict, because there is never a conflict to show: one of the two writes
 * is simply older.
 *
 * Never revert the writer. A machine stamps its own change before sending it,
 * so a pull that races the upload finds a local stamp at least as new as the
 * server's and leaves the value alone. Watching your own edit undo itself is
 * the single worst failure this path can have.
 *
 * Machine-scoped settings are absent from the registry below, by construction.
 * They hold paths, ports and hardware facts; they are meaningless on another
 * computer and must never reach the store.
 */

import {
  ACCOUNT_SCOPE_ALL,
  accountDeviceSettingKey,
  accountRepoScopeKey,
  isAccountScope,
} from "../../shared/accountSettingsScope";
import type {
  AccountSettingRow,
  AccountSettingsPullState,
  AccountSettingsResult,
  AccountSettingsWriteOptions,
} from "../../shared/types/accountSettings";
import { HARNESS_PRESETS_SETTING_KEY } from "../../shared/harnessPresets";
import { CLOUD_DEFAULT_TIER_SETTING_KEY, isCloudTierId } from "../../shared/cloudTiers";
import { CLOUD_DEFAULT_OS_SETTING_KEY, CLOUD_MAC_STOP_SEEN_SETTING_KEY, CLOUD_MAC_EXPLAINER_READ_SETTING_KEY } from "../../shared/cloudMac";
import type { SettingScope } from "../components/settings/settingsManifest";
import { applyAccountHarnessPresets, type AppState } from "../state/appStore";
import { withUnreadableHarnessPresets } from "./harnessPresetCarry";
import { mergeStarPillPrefs } from "./starPill";
import { isPageHidden, observePageVisibility } from "./pageVisibility";
import { getIssueTopBarPreferences, setIssueTopBarVisible } from "../components/issues/issueTopBarPreferences";
import { formatScheduleText, parseScheduleText } from "../../shared/appearanceScheduleText";
import { captureGestureBridgeAvailable, readCaptureGestureEnabled, writeCaptureGestureEnabled } from "../components/capture/captureGestureLocalSettings";
import { isApplyingScheduledLook, lookFromState, newSlotId, readAppearanceSchedule, updateAppearanceSchedule } from "../theme/appearanceSchedule";
import { getAppZoom, setAppZoom } from "./appZoom";
import { readKeybindingsSnapshot, sanitizeKeybindingOverrides, writeKeybindingOverrides } from "./keybindingStore";
import { computersSharingWith, sharedSettingGroup, sharedSettingRowKey, SHORTCUTS_SETTING_KEY } from "../../shared/settingSharing";
import { BUILTIN_THEME_IDS, canonicalThemeId } from "../../shared/theme/library";
import { BRAND } from "../../shared/brand";

/** How often a signed-in machine reconciles with the account. */
export const ACCOUNT_SETTINGS_POLL_MS = 30_000;
/** A dragged slider writes many values; who shares them is asked for once. */
const SHARERS_CHECK_MS = 5_000;

/**
 * Where each key's local stamp lives. Separate from the preferences blob so a
 * preferences migration cannot silently reset every key's sync clock.
 */
const STAMPS_STORAGE_KEY = "ade.accountSettings.stamps.v1";
const DIRTY_STORAGE_KEY = "ade.accountSettings.dirty.v1";

/**
 * The app-store slice this module reads and writes.
 *
 * Generic so the sync engine can be tested with a small state fixture while
 * the production registry remains tied to the real app store below.
 */
export type AccountSyncedState = AppState;

export type AccountSyncedStore<State = AccountSyncedState> = {
  getState(): State;
  subscribe(listener: () => void): () => void;
};

/**
 * One synced preference: where to read it in the store, and how to write it.
 *
 * `apply` goes through the store's own setter rather than `setState` so the
 * value is normalized and persisted to localStorage by exactly the code path a
 * user click uses. A hydrator that wrote raw state would be a second writer
 * with its own bugs.
 */
export type AccountSyncedSetting<State = AccountSyncedState> = {
  /** The store key, which is also the account store's key. One name, not two. */
  key: string;
  scope: SettingScope;
  /**
   * Account-scoped, but one value per computer: stored under this device's
   * own key (`accountDeviceSettingKey`) in the account-wide scope, and kept
   * local until the device id is known.
   */
  perDevice?: boolean;
  /** Whether another computer can use this value: a custom theme is only on this one. */
  canShare?: (value: unknown) => boolean;
  read: (state: State) => unknown;
  apply: (state: State, value: unknown) => void;
};

/** A plain value setting with a setter checked against the real app state. */
function pref<Value>(
  key: string,
  read: (state: AppState) => Value,
  apply: (state: AppState, value: Value) => void,
  scope: SettingScope = "account",
  options?: { perDevice?: boolean },
): AccountSyncedSetting {
  return {
    key,
    scope,
    ...(options?.perDevice ? { perDevice: true } : {}),
    read,
    apply: (state, value) => apply(state, value as Value),
  };
}

/**
 * Every account-scoped preference the app store persists.
 *
 * The contents of the `ade.userPreferences.v1` blob, minus what is not the
 * account's to carry:
 *
 * - `userOverrodeChatFontSize` records that the user has taken the chat font
 *   size off auto-sizing on THIS display, so it describes a screen. The font
 *   size itself does travel.
 * - **Appearance is per computer.** A laptop and a desktop do not want the same
 *   theme, so each look setting has one row per computer (`SCREEN_SETTINGS`):
 *   an agent can change it, here or for another computer, and no other computer
 *   follows it. The custom theme list and picked pictures stay in this
 *   machine's localStorage.
 */
/** One computer's own value of a setting. `apply` gets only a value of the type it reads. */
function ownPref<Value extends string | number | boolean>(
  key: string,
  read: (state: AppState) => Value,
  apply: (state: AppState, value: Value) => void,
  canShare?: (value: unknown) => boolean,
): AccountSyncedSetting {
  return {
    ...pref(key, read, (state, value: unknown) => {
      if (typeof value === typeof read(state)) apply(state, value as Value);
    }, "account", { perDevice: true }),
    ...(canShare ? { canShare } : {}),
  };
}

/** Themes every computer has. */
const isBuiltInTheme = (theme: string): boolean => theme === "system" || BUILTIN_THEME_IDS.includes(canonicalThemeId(theme));

/** A picture is `image:<id>`; only the ones that ship with the app are on every computer. */
const PICTURE_PREFIX = "image:";

/** How this computer's screen looks. Never synced by a page in a browser: it borrows the host's id. */
export const SCREEN_SETTINGS: readonly AccountSyncedSetting[] = [
  ownPref<string>("appearance.theme", (state) => state.themeFollowsSystem ? "system" : state.themeId, (state, value) => {
    // A theme that isn't on this computer leaves the one it has.
    if (!isBuiltInTheme(value) && !state.customThemes.some((theme) => theme.id === value)) return;
    state.setThemeFollowsSystem(value === "system");
    if (value !== "system") state.setTheme(value);
  }, (value) => isBuiltInTheme(String(value))),
  ownPref<string>("appearance.schedule", () => {
    const schedule = readAppearanceSchedule();
    return formatScheduleText(schedule.enabled ? schedule.slots.map(({ start, look }) => ({ start, theme: look.followsSystem ? "system" : look.themeId })) : []);
  }, (state, value) => {
    const wanted = parseScheduleText(value);
    if (!wanted) return;
    updateAppearanceSchedule((schedule) => wanted.length === 0 ? { ...schedule, enabled: false } : {
      ...schedule,
      enabled: true,
      slots: wanted.map(({ start, theme }) => {
        const own = schedule.slots.find((slot) => slot.start === start);
        const look = own?.look ?? lookFromState(state);
        const followsSystem = theme === "system";
        const same = own && own.look.followsSystem === followsSystem && (followsSystem || own.look.themeId === theme);
        // A new id makes a changed slot due now, if it is the one in charge.
        const id = same ? own.id : newSlotId();
        return { name: "", ...own, id, start, look: { ...look, followsSystem, themeId: followsSystem ? look.themeId : theme } };
      }),
    });
  }, (value) => parseScheduleText(String(value))?.every(({ theme }) => isBuiltInTheme(theme)) ?? false),
  ownPref("captureGesture.enabled", () => readCaptureGestureEnabled(), (_state, enabled) => {
    writeCaptureGestureEnabled(enabled);
    if (captureGestureBridgeAvailable()) void window.ade.captureGesture?.updateSettings({ enabled }).catch(() => undefined);
  }),
  ownPref<string>("appearance.background", (state) => {
    const { mode, imageId } = state.interfacePreferences.scene;
    return mode === "image" && imageId ? `${PICTURE_PREFIX}${imageId}` : mode;
  }, (state, value) => {
    const { scene } = state.interfacePreferences;
    const picture = value.startsWith(PICTURE_PREFIX) ? { imageId: value.slice(PICTURE_PREFIX.length) } : null;
    const mode = picture ? "image" : value as typeof scene.mode;
    state.setInterfacePreferences({ scene: { ...scene, ...picture, mode, choiceMade: true } });
  }, (value) => !String(value).startsWith(PICTURE_PREFIX) || String(value).startsWith(`${PICTURE_PREFIX}ade:`)),
  {
    ...pref("appearance.backgroundStyle", (state) => {
      const { showImage, texture, dim, matchTheme, shuffleEvery } = state.interfacePreferences.scene;
      return { showImage, texture, dim, matchTheme, shuffleEvery };
    }, (state, value: unknown) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      const { scene } = state.interfacePreferences;
      const { showImage, texture, dim, matchTheme, shuffleEvery } = { ...scene, ...value } as typeof scene;
      state.setInterfacePreferences({ scene: { ...scene, showImage, texture, dim, matchTheme, shuffleEvery } });
    }, "account", { perDevice: true }),
  },
  ownPref<string>("appearance.interfaceFont", (state) => state.interfacePreferences.sansFont, (state, value) => {
    state.setInterfacePreferences({ sansFont: value as AppState["interfacePreferences"]["sansFont"] });
  }),
  ownPref<string>("appearance.codeFont", (state) => state.interfacePreferences.monoFont, (state, value) => {
    state.setInterfacePreferences({ monoFont: value as AppState["interfacePreferences"]["monoFont"] });
  }),
  ownPref("appearance.reduceMotion", (state) => state.interfacePreferences.reduceMotion, (state, reduceMotion) => state.setInterfacePreferences({ reduceMotion })),
  // `daex settings set keyboard.shortcuts.*` changes this same row.
  pref(SHORTCUTS_SETTING_KEY, () => readKeybindingsSnapshot().overrides, (_state, value: unknown) => {
    if (Array.isArray(value)) writeKeybindingOverrides(sanitizeKeybindingOverrides(value));
  }, "account", { perDevice: true }),
  ownPref("appearance.focusGridMaxChats", (state) => state.interfacePreferences.focusGridMaxChats ?? 0, (state, value) => state.setInterfacePreferences({ focusGridMaxChats: value || null })),
  ...(["linear", "github", "jira"] as const).map((provider) =>
    ownPref(`topBar.${provider}`, () => getIssueTopBarPreferences()[provider], (_state, visible) => setIssueTopBarVisible(provider, visible))),
  ownPref("appearance.zoom", () => getAppZoom(), (_state, value) => setAppZoom(value)),
  ownPref("appearance.terminalFontSize", (state) => state.terminalPreferences.fontSize, (state, fontSize) => state.setTerminalPreferences({ fontSize })),
  ownPref("appearance.terminalLineHeight", (state) => state.terminalPreferences.lineHeight, (state, lineHeight) => state.setTerminalPreferences({ lineHeight })),
  ownPref("appearance.terminalScrollback", (state) => state.terminalPreferences.scrollback, (state, scrollback) => state.setTerminalPreferences({ scrollback })),
];

export const ACCOUNT_SYNCED_SETTINGS: readonly AccountSyncedSetting[] = [
  pref("smartTooltipsEnabled", (state) => state.smartTooltipsEnabled, (state, value) => state.setSmartTooltipsEnabled(value)),
  // A new account key, not `launchPromptClipboardEnabled`: that one holds the
  // old on-by-default value for nearly everyone (see `promptClipboardCopyEnabled`).
  pref("promptClipboardCopyEnabled", (state) => state.promptClipboardCopyEnabled, (state, value) => state.setPromptClipboardCopyEnabled(value)),
  pref("launchPromptClipboardNoticeEnabled", (state) => state.launchPromptClipboardNoticeEnabled, (state, value) => state.setLaunchPromptClipboardNoticeEnabled(value)),
  // The account field keeps its original name on purpose. It is an opaque key
  // in the account store, not a label, and renaming it would orphan the value
  // already saved there — so a device where the button was hidden would show it
  // again. The local preference and every user-facing string are "drafts".
  pref("promptStashButtonEnabled", (state) => state.draftsButtonEnabled, (state, value) => state.setDraftsButtonEnabled(value)),
  pref("voiceInputEnabled", (state) => state.voiceInputEnabled, (state, value) => state.setVoiceInputEnabled(value)),
  pref("codexVoice", (state) => state.codexVoice, (state, value) => state.setCodexVoicePreferences(value)),
  pref("codeBlockCopyButtonPosition", (state) => state.codeBlockCopyButtonPosition, (state, value) => state.setCodeBlockCopyButtonPosition(value)),
  pref("agentTurnCompletionSound", (state) => state.agentTurnCompletionSound, (state, value) => state.setAgentTurnCompletionSound(value)),
  pref("agentTurnCompletionSoundVolume", (state) => state.agentTurnCompletionSoundVolume, (state, value) => state.setAgentTurnCompletionSoundVolume(value)),
  pref("agentTurnCompletionSoundQuietWhenFocused", (state) => state.agentTurnCompletionSoundQuietWhenFocused, (state, value) => state.setAgentTurnCompletionSoundQuietWhenFocused(value)),
  pref("chatFontSizePx", (state) => state.chatFontSizePx, (state, value) => state.setChatFontSizePx(value)),
  pref("chatUserMinimapEnabled", (state) => state.chatUserMinimapEnabled, (state, value) => state.setChatUserMinimapEnabled(value)),
  pref("chatTranscriptDensity", (state) => state.chatTranscriptDensity, (state, value) => state.setChatTranscriptDensity(value)),
  pref("chatChromeTint", (state) => state.chatChromeTint, (state, value) => state.setChatChromeTint(value)),
  pref("chatUserBubbleFill", (state) => state.chatUserBubbleFill, (state, value) => state.setChatUserBubbleFill(value)),
  pref("chatShellGeometry", (state) => state.chatShellGeometry, (state, value) => state.setChatShellGeometry(value)),
  // The size a new ADE Cloud lane starts with. A tier name this build cannot
  // read (a newer ADE's) keeps the local choice.
  pref(CLOUD_DEFAULT_TIER_SETTING_KEY, (state) => state.cloudDefaultTier, (state, value: unknown) => {
    if (isCloudTierId(value)) state.setCloudDefaultTier(value);
  }),
  // Linux or Mac for a new lane a person starts; a word this build can't read keeps the local pick.
  pref(CLOUD_DEFAULT_OS_SETTING_KEY, (state) => state.cloudDefaultOs, (state, value: unknown) => {
    if (value === "linux" || value === "mac") state.setCloudDefaultOs(value);
  }),
  // Read once on any machine is read on every machine and the phone.
  pref(CLOUD_MAC_STOP_SEEN_SETTING_KEY, (state) => state.cloudMacStopSeen, (state, value: unknown) => {
    if (value === true) state.setCloudMacStopSeen(true);
  }),
  pref(CLOUD_MAC_EXPLAINER_READ_SETTING_KEY, (state) => state.cloudMacExplainerRead, (state, value: unknown) => {
    if (value === true) state.setCloudMacExplainerRead(true);
  }),
  // Harness presets are a list rather than a scalar, which the registry handles
  // unchanged: the whole list is one value under one key, so the newer-wins
  // rule applies to the list as a whole and two machines never interleave
  // half of each other's edits into one preset.
  // Rows a newer ADE wrote that this build cannot read ride along unchanged.
  pref(
    HARNESS_PRESETS_SETTING_KEY,
    (state) => withUnreadableHarnessPresets(state.harnessPresets),
    (state, value: unknown) => applyAccountHarnessPresets(state, value),
  ),
  // The star pill's counters live under their own storage key rather than in
  // the preferences blob (see `STAR_PILL_STORAGE_KEY`). Applying merges rather
  // than replaces: every field only grows, and a whole-value overwrite would
  // let one machine's chat counter erase another machine's star or snooze.
  pref(
    "starPill",
    (state) => state.starPill,
    (state, value: unknown) => state.updateStarPill((local) => mergeStarPillPrefs(local, value)),
  ),
  // Apple device options are per computer (Settings › This computer › Apple
  // devices). They still go through the account store, under this device's
  // own scope, because the brain on this computer reads the remote streaming
  // cap from its account-settings store.
  pref(
    "apple.realisticBody",
    (state) => state.appleDevice.realisticBody,
    (state, value) => {
      if (typeof value === "boolean") state.setAppleDevicePreferences({ realisticBody: value });
    },
    "account",
    { perDevice: true },
  ),
  pref(
    "apple.recordingOverlays.tapRings",
    (state) => state.appleDevice.recordingTapRings,
    (state, value) => {
      if (typeof value === "boolean") state.setAppleDevicePreferences({ recordingTapRings: value });
    },
    "account",
    { perDevice: true },
  ),
  pref(
    "apple.recordingOverlays.keyBadges",
    (state) => state.appleDevice.recordingKeyBadges,
    (state, value) => {
      if (typeof value === "boolean") state.setAppleDevicePreferences({ recordingKeyBadges: value });
    },
    "account",
    { perDevice: true },
  ),
  pref(
    "apple.autoRecordAgentInput",
    (state) => state.appleDevice.autoRecordAgentInput,
    (state, value) => {
      if (typeof value === "boolean") state.setAppleDevicePreferences({ autoRecordAgentInput: value });
    },
    "account",
    { perDevice: true },
  ),
  pref(
    "apple.remoteBitrateKbpsCap",
    (state) => state.appleDevice.remoteBitrateKbpsCap,
    (state, value) => {
      if (typeof value === "number") state.setAppleDevicePreferences({ remoteBitrateKbpsCap: value });
    },
    "account",
    { perDevice: true },
  ),
  pref(
    "apple.recordingsWarnBytes",
    (state) => state.appleDevice.recordingsWarnBytes,
    (state, value) => {
      if (typeof value === "number") state.setAppleDevicePreferences({ recordingsWarnBytes: value });
    },
    "account",
    { perDevice: true },
  ),
  // Android's 3D body is per computer too, kept as Apple's is. The other
  // Android device choices are not here: they belong to the machine that runs
  // the emulator and live in its brain (`AndroidMachinePreferences`).
  pref(
    "android.realisticBody",
    (state) => state.androidDevice.realisticBody,
    (state, value) => {
      if (typeof value === "boolean") state.setAndroidDevicePreferences({ realisticBody: value });
    },
    "account",
    { perDevice: true },
  ),
] as const;

export type AccountSettingsApi = {
  list(args?: { scope?: string | null }): Promise<AccountSettingsResult<AccountSettingRow[]>>;
  set(
    args: { scope: string; key: string; value: unknown } & AccountSettingsWriteOptions,
  ): Promise<AccountSettingsResult<null>>;
  sync(): Promise<AccountSettingsResult<AccountSettingsPullState>>;
  /** Fired when the brain persists account rows pulled from the relay. */
  onChanged?(listener: () => void): () => void;
};

/**
 * The live engine's handle.
 *
 * Still a plain function — `useEffect(() => stop)` and every existing test
 * depend on that — with one extra method attached: {@link flushKey} pushes one
 * preference NOW and answers what the brain said. A save that must not be
 * followed by a launch reading a stale copy awaits it; everything else keeps
 * the fire-and-forget path.
 */
export type AccountSettingsSyncHandle = (() => void) & {
  /**
   * Push this key's current local value and await the brain's answer.
   *
   * Unlike the ordinary write-through, this pushes whether or not the key is
   * dirty, so it is also the way a caller says "make sure the machine's copy is
   * the one I am holding" before reading it somewhere else (a launch resolver
   * reads the same file).
   */
  flushKey(key: string): Promise<AccountSettingsResult<null>>;
};

type AccountSettingsSyncOptionsBase<State> = {
  store: AccountSyncedStore<State>;
  /** Null whenever the bridge is missing — the web client, an older preload. */
  getApi: () => AccountSettingsApi | null | undefined;
  /** Whether an account is signed in right now. Re-read, never captured. */
  isSignedIn: () => boolean;
  /** Current account identity; null while signed out. */
  getAccountUserId?: () => string | null;
  /** Fires whenever the signed-in account changes. */
  subscribeSignedIn?: (listener: () => void) => () => void;
  /**
   * Fires when `getLocalDeviceId` starts returning an id. Per-device settings
   * have nowhere to be stored before that, so the engine pulls (and pushes any
   * held edits) the moment it is known instead of waiting for the next tick.
   */
  subscribeLocalDeviceId?: (listener: () => void) => () => void;
  /** The open project's git remote, for `account-repo` keys. */
  getProjectRemote?: () => string | null;
  /** This computer's sync device id, for per-device settings; null until known. */
  getLocalDeviceId?: () => string | null;
  settings?: readonly AccountSyncedSetting<State>[];
  /**
   * This page is not the one that merges the account: a project window on
   * this computer does, and the brain keeps its own copy current
   * (`accountSettingsStore.startPeriodicSync`). Starting, a sign-in and the
   * device id arriving then read the brain's copy instead of forcing a relay
   * pull, and nothing is seeded. Edits push, and held edits merge, as always.
   * The quick prompt pop-up starts this at every show.
   */
  readsBrainCopy?: boolean;
  pollMs?: number;
  now?: () => number;
  storage?: Pick<Storage, "getItem" | "setItem">;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
};

export type AccountSettingsSyncOptions<State = AccountSyncedState> =
  State extends AccountSyncedState
    ? AccountSettingsSyncOptionsBase<State>
    : AccountSettingsSyncOptionsBase<State> & {
        /** Custom state registries must declare the settings they synchronize. */
        settings: readonly AccountSyncedSetting<State>[];
      };

type Stamps = Record<string, string>;
type StampsByUser = Record<string, Stamps>;

function readStampNamespaces(storage: Pick<Storage, "getItem" | "setItem"> | undefined): StampsByUser {
  try {
    const raw = storage?.getItem(STAMPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const namespaces: StampsByUser = {};
    for (const [userId, rawStamps] of Object.entries(parsed as Record<string, unknown>)) {
      if (!rawStamps || typeof rawStamps !== "object" || Array.isArray(rawStamps)) continue;
      const stamps: Stamps = {};
      for (const [key, value] of Object.entries(rawStamps as Record<string, unknown>)) {
        if (typeof value === "string") stamps[key] = value;
      }
      if (Object.keys(stamps).length) namespaces[userId] = stamps;
    }
    // A flat pre-identity map is intentionally ignored. Reusing it for a new
    // account would let one user's history suppress another user's rows.
    return namespaces;
  } catch {
    // An unreadable stamp file is a cold start, not an error: every remote row
    // then looks newer, so the machine converges to the account's copy — the
    // right outcome for a machine that has lost its own history.
    return {};
  }
}

function readStamps(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  userId: string | null,
): Stamps {
  return userId ? readStampNamespaces(storage)[userId] ?? {} : {};
}

function readDirtyKeys(storage: Pick<Storage, "getItem" | "setItem"> | undefined): Set<string> {
  try {
    const raw = storage?.getItem(DIRTY_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((value): value is string => typeof value === "string" && value.length > 0)
        : [],
    );
  } catch {
    return new Set();
  }
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  // Several synced preferences are objects the setter replaces wholesale
  // (harness presets, the Codex voice settings, the chat shell geometry); a
  // deep compare is what keeps a rehydrate from looking like a user edit.
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

/**
 * The answer a write gives when nothing reached the brain.
 *
 * `unavailable` rather than `rejected`: the caller's local value is intact and
 * still queued, which is what makes a retry correct and what keeps a caller
 * from rolling back a change the user can still see.
 */
function unsyncedResult(
  signedOut: boolean,
  error?: unknown,
  override?: string,
): AccountSettingsResult<null> {
  const detail = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return {
    ok: false,
    unavailable: true,
    message: override || detail || (signedOut
      ? `Sign in to ${BRAND.NAME} to sync this setting to your account.`
      : `This computer could not reach ${BRAND.NAME}'s account settings service.`),
  };
}

/** The account changed while this write was in flight; it stays queued. */
const IDENTITY_CHANGED_MESSAGE =
  "The signed-in account changed while this was being saved. It will be sent again under the account signed in now.";

/**
 * Starts hydrating from, and writing through to, the account settings store.
 *
 * Returns a stop function. Safe to call with no bridge, no account, and no
 * network: each of those simply means the machine keeps its local copy.
 */
export function startAccountSettingsSync<State = AccountSyncedState>(
  options: AccountSettingsSyncOptions<State>,
): AccountSettingsSyncHandle {
  const settings = (options.settings
    ?? (ACCOUNT_SYNCED_SETTINGS as readonly AccountSyncedSetting<State>[])).filter((entry) =>
    isAccountScope(entry.scope),
  );
  const now = options.now ?? Date.now;
  const storage = options.storage
    ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  const schedule = options.setInterval
    ?? ((fn: () => void, ms: number) => setInterval(fn, ms) as unknown);
  const unschedule = options.clearInterval
    ?? ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>));

  let stopped = false;
  let applying = false;
  /**
   * Whether a relay pass has completed for the account signed in now.
   *
   * The timer needs this to tell "the account has been merged, and this
   * machine's pre-existing preferences have been offered to it" from "the first
   * merge is still owed". Only the second has to keep asking, offline or
   * mid-restart, exactly as the poll always did; a machine that has never
   * merged has nothing else that would ever upload its existing preferences.
   */
  let mergedAccount = options.readsBrainCopy === true;
  /**
   * The REAL account id, or null.
   *
   * Never synthesised. The brain fences a settings write against the owner it
   * holds (`accountCacheStore.mutate` refuses a mutation whose
   * `expectedAccountUserId` differs from its own), so a placeholder sent as that
   * fence is not "I don't know" — it is a claim that is always wrong, and the
   * write stays dirty forever while the poll retries it with the same wrong
   * value. A caller that has no id sends no fence and lets the store's own
   * signed-in check decide.
   */
  const realAccountUserId = (): string | null => {
    if (!options.isSignedIn()) return null;
    return options.getAccountUserId?.()?.trim() || null;
  };
  const resolveAccountUserId = (): string | null => {
    if (!options.isSignedIn()) return null;
    // The fallback keeps the standalone engine compatible with older test and
    // hosted-web callers that only exposed a boolean status. It namespaces this
    // machine's stamps and dirty keys only; it is never sent as the owner fence
    // (see `realAccountUserId`). The desktop hook always supplies the real user
    // id, which is what namespaces credentials.
    return realAccountUserId() || "__signed-in__";
  };
  let accountUserId = resolveAccountUserId();
  let identityGeneration = 0;
  let stamps = readStamps(storage, accountUserId);
  const dirtyKeys = readDirtyKeys(storage);

  const persistStamps = (): void => {
    try {
      if (!accountUserId) return;
      const namespaces = readStampNamespaces(storage);
      namespaces[accountUserId] = stamps;
      storage?.setItem(STAMPS_STORAGE_KEY, JSON.stringify(namespaces));
    } catch {
      // A stamp we could not persist costs one redundant apply after a reload.
      // Failing the user's setting change over it would be far worse.
    }
  };

  const persistDirtyKeys = (): void => {
    try {
      storage?.setItem(DIRTY_STORAGE_KEY, JSON.stringify(Array.from(dirtyKeys).sort()));
    } catch {
      // The local setting already applied; losing the retry marker only costs a
      // later convergence attempt on a storage implementation that is full.
    }
  };

  /**
   * Where one setting is stored in the account store — its scope and key — or
   * null when it must stay local.
   *
   * Null is a real answer for a repo-scoped key in a project with no remote
   * (no identity that means anything on a second machine) and for a
   * per-device key before this computer's device id is known.
   *
   * A per-device setting keeps the account-wide scope and carries the device in
   * its key (`accountDeviceSettingKey`): the relay accepts only the `all` and
   * `repo:` scopes, and other machines skip the row because no entry of theirs
   * has that key.
   */
  const targetFor = (entry: AccountSyncedSetting<State>): { scope: string; key: string } | null => {
    if (entry.perDevice) {
      const key = accountDeviceSettingKey(options.getLocalDeviceId?.() ?? null, entry.key);
      return key ? { scope: ACCOUNT_SCOPE_ALL, key } : null;
    }
    if (entry.scope === "account") return { scope: ACCOUNT_SCOPE_ALL, key: entry.key };
    // This remote's own address only. A renamed repository's other addresses
    // are never joined here: the renderer can't prove an address still names
    // this repository (`repositoryKeys` needs this machine's GitHub lookups),
    // and a new repository can take an old name. A project-scoped preference
    // that must follow a rename reads through its brain instead.
    const scope = accountRepoScopeKey(options.getProjectRemote?.() ?? null);
    return scope ? { scope, key: entry.key } : null;
  };

  const stampKey = (scopeKey: string, key: string): string => `${scopeKey} ${key}`;
  const dirtyKey = (userId: string | null, key: string): string =>
    `${userId ?? "__signed-out__"}\u0000${key}`;

  const snapshot = (): Map<string, unknown> => {
    const state = options.store.getState();
    const seen = new Map<string, unknown>();
    for (const entry of settings) seen.set(entry.key, entry.read(state));
    return seen;
  };

  /** Marks an edit that the computers sharing this setting haven't been sent yet. */
  const shareMark = (userId: string | null, key: string): string => dirtyKey(userId, `share:${key}`);

  // Existing values are not dirty edits. After a successful sync, hydrate
  // still uploads any key the account has never stored, so a first sign-in
  // does not leave this machine's preferences stranded locally.
  const lastSeen = snapshot();

  /** Pull the account's rows and apply the ones that are newer than ours. */
  const hydrate = async (hydrateOptions: { seedMissing?: boolean } = {}): Promise<void> => {
    const api = options.getApi();
    const userIdAtStart = resolveAccountUserId();
    const generationAtStart = identityGeneration;
    if (!api || !userIdAtStart || stopped || userIdAtStart !== accountUserId) return;
    const isCurrentIdentity = (): boolean =>
      !stopped
      && identityGeneration === generationAtStart
      && resolveAccountUserId() === userIdAtStart
      && accountUserId === userIdAtStart;
    // Indexed by where each entry is stored, so a row matches only its own
    // scope and (for per-device settings) this computer's key.
    const byTarget = new Map<string, AccountSyncedSetting<State>>();
    const scopes = new Set<string>();
    for (const entry of settings) {
      const target = targetFor(entry);
      if (!target) continue;
      byTarget.set(stampKey(target.scope, target.key), entry);
      scopes.add(target.scope);
    }
    const seenRemoteKeys = new Set<string>();
    for (const scope of scopes) {
      const result = await api.list({ scope });
      if (!isCurrentIdentity() || !result.ok) return;
      for (const row of result.value) {
        const entry = byTarget.get(stampKey(row.scope, row.key));
        if (!entry) continue;
        seenRemoteKeys.add(stampKey(row.scope, row.key));
        if (dirtyKeys.has(dirtyKey(userIdAtStart, entry.key)) || dirtyKeys.has(dirtyKey(null, entry.key))) continue;
        const stamp = stamps[stampKey(row.scope, row.key)];
        // Strictly newer. An equal stamp means this machine already holds the
        // row it is being handed, and re-applying it would be a write with no
        // change behind it.
        if (stamp && Date.parse(row.updatedAt) <= Date.parse(stamp)) continue;
        applying = true;
        try {
          // Read for each row: two rows can change parts of one object.
          entry.apply(options.store.getState(), row.value);
        } finally {
          applying = false;
        }
        stamps[stampKey(row.scope, row.key)] = row.updatedAt;
        lastSeen.set(entry.key, entry.read(options.store.getState()));
      }
      if (!isCurrentIdentity()) return;
      persistStamps();
    }
    if (!isCurrentIdentity()) return;
    // Seed only after a successful sync. A cold cache lists as empty even
    // when the account already has rows; uploading local defaults then
    // last-writer-wins over those rows. Once sync has merged the Worker,
    // an empty list is a genuinely empty account and this machine's
    // existing preferences should follow the user.
    if (!hydrateOptions.seedMissing) return;
    const localState = options.store.getState();
    for (const entry of settings) {
      const target = targetFor(entry);
      if (!target) continue;
      const key = stampKey(target.scope, target.key);
      if (seenRemoteKeys.has(key) || stamps[key]) continue;
      void push(entry, entry.read(localState));
    }
  };

  const pullThenHydrate = async (): Promise<void> => {
    const api = options.getApi();
    const userIdAtStart = resolveAccountUserId();
    const generationAtStart = identityGeneration;
    if (!api || !userIdAtStart || stopped || settings.length === 0) return;
    let synced = false;
    try {
      const result = await api.sync();
      synced = result.ok === true;
    } catch {
      synced = false;
    }
    if (stopped) return;
    // Identity changed while the Worker merge was in flight. The new
    // owner's pullThenHydrate is already running; starting hydrate here
    // would capture that owner and apply the previous account's rows.
    if (
      identityGeneration !== generationAtStart
      || resolveAccountUserId() !== userIdAtStart
      || accountUserId !== userIdAtStart
    ) {
      return;
    }
    // The guard above proved this pass belongs to the account signed in now, so
    // the merge it is about to perform counts for that account. Set before the
    // hydrate: an account switch during the hydrate resets this, and a reset
    // that landed after a late write here would leave the new owner looking
    // merged when it never was.
    if (synced) mergedAccount = true;
    await hydrate({ seedMissing: synced });
  };

  function markDirtyKey(key: string): void {
    dirtyKeys.add(key);
    persistDirtyKeys();
  }

  /** Push one local change, stamping only after the request is queued. */
  function push(
    entry: AccountSyncedSetting<State>,
    value: unknown,
    existingDirtyKey = dirtyKey(accountUserId, entry.key),
  ): Promise<AccountSettingsResult<null>> {
    const api = options.getApi();
    const target = targetFor(entry);
    const userIdAtQueue = accountUserId;
    if (!target || !api || !options.isSignedIn() || !userIdAtQueue) {
      markDirtyKey(existingDirtyKey);
      return Promise.resolve(unsyncedResult(true));
    }
    try {
      const generationAtQueue = identityGeneration;
      if (resolveAccountUserId() !== userIdAtQueue) {
        markDirtyKey(existingDirtyKey);
        return Promise.resolve(unsyncedResult(false, undefined, IDENTITY_CHANGED_MESSAGE));
      }
      const owner = realAccountUserId();
      // Calling set is the queue boundary. Do not move the stamp earlier: a
      // signed-out edit must remain dirty and must not suppress its next pull.
      const pending = api.set({
        scope: target.scope,
        key: target.key,
        value,
        // Only ever a real id. See `realAccountUserId`.
        ...(owner ? { expectedAccountUserId: owner } : {}),
      });
      if (identityGeneration !== generationAtQueue || resolveAccountUserId() !== userIdAtQueue) {
        markDirtyKey(existingDirtyKey);
        return Promise.resolve(unsyncedResult(false, undefined, IDENTITY_CHANGED_MESSAGE));
      }
      stamps[stampKey(target.scope, target.key)] = new Date(now()).toISOString();
      dirtyKeys.delete(existingDirtyKey);
      persistStamps();
      persistDirtyKeys();
      return Promise.resolve(pending).then((result) => {
        // The account can change while the request is in flight, and an
        // acknowledgement that belongs to the account it was sent as says
        // nothing about the one signed in now. Reported as unavailable rather
        // than as success, so the caller retries it under the new owner instead
        // of trusting a confirmation it cannot use.
        if (
          identityGeneration !== generationAtQueue
          || resolveAccountUserId() !== userIdAtQueue
          || accountUserId !== userIdAtQueue
        ) {
          markDirtyKey(existingDirtyKey);
          return unsyncedResult(false, undefined, IDENTITY_CHANGED_MESSAGE);
        }
        if (result?.ok === true) return result;
        // Still dirty: the local value is the newest one this machine holds and
        // a later tick, sign-in or `flushKey` retries it.
        markDirtyKey(existingDirtyKey);
        return result ?? unsyncedResult(true);
      }).catch((error: unknown) => {
        markDirtyKey(existingDirtyKey);
        return unsyncedResult(true, error);
      });
    } catch (error) {
      markDirtyKey(existingDirtyKey);
      return Promise.resolve(unsyncedResult(true, error));
    }
  }

  /** One key's value as this machine holds it, pushed now and awaited. */
  const flushKey = async (key: string): Promise<AccountSettingsResult<null>> => {
    const entry = settings.find((candidate) => candidate.key === key);
    if (!entry) {
      return { ok: false, unavailable: true, message: `This build does not sync '${key}'.` };
    }
    return await push(entry, entry.read(options.store.getState()));
  };

  let sharersCheckedAt = 0;
  /** The row of every other computer that shares this setting. False when one is still owed. */
  const writeSharedCopies = async (
    entry: AccountSyncedSetting<State>,
    value: unknown,
    rows: readonly AccountSettingRow[],
    isCurrent: () => boolean,
  ): Promise<boolean> => {
    const group = sharedSettingGroup(entry.key);
    const api = options.getApi();
    if (!group || !api || entry.canShare?.(value) === false) return true;
    const owner = realAccountUserId();
    let latest = rows;
    const valueOf = (key: string | null) => latest.find((row) => row.scope === ACCOUNT_SCOPE_ALL && row.key === key)?.value;
    const sharers = () => computersSharingWith(valueOf(sharedSettingRowKey(group)), options.getLocalDeviceId?.() ?? null);
    if (sharers().length > 0 && Date.now() - sharersCheckedAt > SHARERS_CHECK_MS) {
      // One of them may have stopped sharing since the last pull.
      sharersCheckedAt = Date.now();
      await api.sync().catch(() => null);
      const fresh = await api.list({ scope: ACCOUNT_SCOPE_ALL }).catch(() => null);
      if (!isCurrent()) return false;
      if (fresh?.ok) latest = fresh.value;
    }
    let saved = true;
    for (const computer of sharers()) {
      const key = accountDeviceSettingKey(computer, entry.key);
      if (!key || sameValue(valueOf(key), value)) continue;
      if (!isCurrent()) return false;
      const result = await api.set({
        scope: ACCOUNT_SCOPE_ALL,
        key,
        value,
        ...(owner ? { expectedAccountUserId: owner } : {}),
      }).catch(() => null);
      if (result?.ok !== true) saved = false;
    }
    return saved;
  };

  /** One at a time, so a later change reads what an earlier one saved. */
  let sharing: Promise<void> = Promise.resolve();

  /**
   * A person's change to a setting computers can share: this computer's row,
   * then the others'. A value the account already holds for this computer came
   * from there (another window applied it first), so it goes no further.
   */
  const pushShared = (entry: AccountSyncedSetting<State>, retry = false): void => {
    const userIdAtStart = accountUserId;
    const generationAtStart = identityGeneration;
    const own = dirtyKey(userIdAtStart, entry.key);
    const mark = shareMark(userIdAtStart, entry.key);
    // Held until it is sent, so a pull can't put the old value back.
    dirtyKeys.add(own);
    markDirtyKey(mark);
    const isCurrent = (): boolean =>
      !stopped
      && identityGeneration === generationAtStart
      && resolveAccountUserId() === userIdAtStart
      && accountUserId === userIdAtStart;
    sharing = sharing.then(async () => {
      const api = options.getApi();
      const target = targetFor(entry);
      // No mark: an earlier one in this line already sent the latest value.
      if (!api || !target || !userIdAtStart || !isCurrent() || !dirtyKeys.has(mark)) return;
      const listed = await api.list({ scope: ACCOUNT_SCOPE_ALL }).catch(() => null);
      if (!isCurrent() || !listed?.ok) return;
      const value = entry.read(options.store.getState());
      const held = listed.value.find((row) => row.scope === target.scope && row.key === target.key);
      let done = !retry && held !== undefined && sameValue(held.value, value);
      if (done) {
        stamps[stampKey(target.scope, target.key)] = held!.updatedAt;
        persistStamps();
        dirtyKeys.delete(own);
      } else {
        const saved = await push(entry, value, own);
        if (!saved.ok || !isCurrent()) return;
        done = await writeSharedCopies(entry, value, listed.value, isCurrent);
      }
      // Changed again meanwhile: the next one in line sends that.
      if (done && sameValue(entry.read(options.store.getState()), value)) dirtyKeys.delete(mark);
      persistDirtyKeys();
    }).catch(() => undefined);
  };

  const flushDirty = (): void => {
    if (!options.isSignedIn() || !accountUserId || !options.getApi()) return;
    const state = options.store.getState();
    for (const entry of settings) {
      const signedOutMark = shareMark(null, entry.key);
      if (dirtyKeys.has(shareMark(accountUserId, entry.key)) || dirtyKeys.has(signedOutMark)) {
        dirtyKeys.delete(signedOutMark);
        dirtyKeys.delete(dirtyKey(null, entry.key));
        pushShared(entry, true);
        continue;
      }
      const accountDirtyKey = dirtyKey(accountUserId, entry.key);
      const signedOutDirtyKey = dirtyKey(null, entry.key);
      if (!dirtyKeys.has(accountDirtyKey) && !dirtyKeys.has(signedOutDirtyKey)) continue;
      void push(entry, entry.read(state), dirtyKeys.has(accountDirtyKey) ? accountDirtyKey : signedOutDirtyKey);
    }
  };

  /**
   * Whether this machine is holding an edit the brain has not accepted yet.
   *
   * Same pair of markers `flushDirty` acts on — the account's namespace and the
   * signed-out one — so "there is something to push" can never disagree between
   * the tick that decides and the flush that runs.
   */
  const hasDirtyKeys = (): boolean => {
    for (const entry of settings) {
      if (
        dirtyKeys.has(dirtyKey(accountUserId, entry.key))
        || dirtyKeys.has(dirtyKey(null, entry.key))
        || dirtyKeys.has(shareMark(accountUserId, entry.key))
        || dirtyKeys.has(shareMark(null, entry.key))
      ) {
        return true;
      }
    }
    return false;
  };

  const onStoreChange = (): void => {
    if (applying || stopped) return;
    const state = options.store.getState();
    for (const entry of settings) {
      const value = entry.read(state);
      if (sameValue(value, lastSeen.get(entry.key))) continue;
      lastSeen.set(entry.key, value);
      // A schedule changing the look on time isn't a choice to send anywhere.
      if (entry.perDevice && sharedSettingGroup(entry.key) && !isApplyingScheduledLook()) pushShared(entry);
      else void push(entry, value);
    }
  };

  const unsubscribeStore = options.store.subscribe(onStoreChange);

  /** Push held edits, then merge the account's rows: every resync path runs this. */
  const resync = (): void => {
    flushDirty();
    void pullThenHydrate();
  };

  /** A start or an identity change: merge, or for a page that reads the brain's copy, read it. */
  const catchUp = (): void => {
    if (!options.readsBrainCopy) {
      resync();
      return;
    }
    flushDirty();
    void hydrate();
  };

  const unsubscribeAccount = options.subscribeSignedIn?.(() => {
    const nextUserId = resolveAccountUserId();
    if (nextUserId === accountUserId) return;
    // Invalidate every pending list response before switching the namespace.
    identityGeneration += 1;
    accountUserId = nextUserId;
    // The new owner has not been merged yet, so the tick goes back to asking
    // until it has been (a page reading the brain's copy leaves that to the
    // project window).
    mergedAccount = options.readsBrainCopy === true;
    stamps = readStamps(storage, accountUserId);
    lastSeen.clear();
    for (const [key, value] of snapshot()) lastSeen.set(key, value);
    catchUp();
  });

  const unsubscribeDevice = options.subscribeLocalDeviceId?.(() => {
    if (!options.getApi() || !options.isSignedIn()) return;
    catchUp();
  });

  const unsubscribeSettingsChanged = options.getApi()?.onChanged?.(() => {
    if (!stopped && options.getApi() && options.isSignedIn()) void hydrate();
  });

  if (options.readsBrainCopy) void hydrate();
  else void pullThenHydrate();

  const tick = (): void => {
    if (!options.getApi() || !options.isSignedIn()) return;
    // Same sync-then-hydrate path as first sign-in, including the identity
    // abort. Seed still happens only when that merge succeeded — and the merge
    // still owes itself while `mergedAccount` is false, so an offline first
    // sign-in keeps retrying here exactly as it always has.
    //
    // With the account already merged and nothing of this machine's queued,
    // though, there is nothing for this tick to SEND, and the pull would be
    // asking for an answer the brain already holds. The brain's own store runs
    // a change-mark-gated periodic sync on the same beat
    // (`accountSettingsStore.startPeriodicSync` → `shouldPullOnTick`): it pulls
    // the moment the relay's settings mark moves, and otherwise not at all for
    // up to five minutes, falling back to a plain pull whenever a mark is
    // missing or stale. `sync()` from here bypasses that gate, so an
    // unconditional tick is a second pull of the same cursor from every
    // signed-in machine every 30 seconds — whether or not anything changed, and
    // whether or not the window is even visible. The brain signals this
    // renderer after it persists newly pulled rows; this local-cache read stays
    // as a safety net for missed events and runtime restarts.
    // A page that reads the brain's copy never asks the relay to merge (the
    // project window does): its held edits go out, and the read below stays.
    if (options.readsBrainCopy) {
      flushDirty();
    } else if (!mergedAccount || hasDirtyKeys()) {
      resync();
      return;
    }
    // The local-cache read is only a safety net for a window someone looks
    // at. A hidden window (minimized, or covered by another window on macOS)
    // skips it; the brain's change event still hydrates at once, and showing
    // the window runs this tick right away, so nothing stale is drawn.
    if (isPageHidden()) return;
    void hydrate();
  };
  const timer = schedule(tick, options.pollMs ?? ACCOUNT_SETTINGS_POLL_MS);
  const stopObservingVisibility = observePageVisibility({
    onHidden: () => {},
    onVisible: () => {
      if (!stopped) tick();
    },
  });

  const stop = (): void => {
    stopped = true;
    unsubscribeStore();
    unsubscribeAccount?.();
    unsubscribeDevice?.();
    unsubscribeSettingsChanged?.();
    stopObservingVisibility();
    unschedule(timer);
  };
  // One function, one extra method: a caller that must not read a stale copy
  // awaits `flushKey`; every existing caller keeps treating this as the stop
  // function it has always been.
  return Object.assign(stop, { flushKey });
}
