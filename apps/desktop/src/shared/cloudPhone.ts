/**
 * The ADE Cloud iPhone's shared names: the actions of the `cloud_phone`
 * domain (`cloudPhoneService`), the models and their screens, and the shapes
 * the tools pane reads. See docs/features/apple-device/ade-cloud-iphone.md.
 */

import {
  CLOUD_PHONE_DEVICES,
  isCloudPhoneDevice,
  type CloudPhoneAbility,
  type CloudPhoneDevice,
  type CloudPhoneFold,
  type CloudPhoneProviderChoice,
  type CloudPhoneState,
  type CloudPhoneView,
} from "../../../account-directory/src/cloud/contract";

/** `CloudPhoneView` is `cloud_phone.view`: a link that shows the live phone, for this account only. */
export { CLOUD_PHONE_DEVICES, isCloudPhoneDevice, type CloudPhoneDevice, type CloudPhoneView };
export { CLOUD_PHONE_FOLDS, CLOUD_PHONE_PROVIDER_FOLDS, type CloudPhoneFold } from "../../../account-directory/src/cloud/contract";
/** A tester's pick of who runs their phones (`POST /cloud/phone/provider`): account-level, never a pin. */
export { CLOUD_PHONE_PROVIDER_CHOICES, type CloudPhoneProviderChoice, type CloudPhoneProviderChoiceAnswer } from "../../../account-directory/src/cloud/contract";

/** Whether a value is a tester's provider pick (`auto`, `nomac` or `revyl`). */
export function isCloudPhoneProviderChoice(value: unknown): value is CloudPhoneProviderChoice {
  return value === "auto" || value === "nomac" || value === "revyl";
}

/**
 * The actions that run the phone, so spend the account's credits: each starts the
 * phone when it isn't running. The RPC server stamps who is asking on them and
 * the phone holds unattended agents to the agent limits (`cloudPhoneAgentGuard`).
 */
export const CLOUD_PHONE_SPEND_ACTIONS = [
  "start",
  "look",
  "act",
  "screenshot",
  "launch",
  "installApp",
  "control",
  "logs",
  "record",
  "runTests",
  "perf",
] as const;

/**
 * Builds with no phone (`build`, a compile check) and their logs
 * (`buildLog`): no credits are spent (the runner's time is ADE's), so agents
 * use them without the spending guard; `build` refuses where builds need
 * the phone.
 */
export const CLOUD_PHONE_BUILD_ACTIONS = ["build", "buildLog"] as const;

/** What an agent may call on a cloud iPhone; `getStatus().capabilities` reports it. */
export const CLOUD_PHONE_AGENT_ACTIONS = ["getStatus", "stop", ...CLOUD_PHONE_SPEND_ACTIONS, ...CLOUD_PHONE_BUILD_ACTIONS] as const;

/**
 * A view link drives the phone from a window, and `keepAlive` is the pane's
 * "still here" (one cheap call that resets NoMac's idle clock, never a start):
 * the person's, never an agent's.
 */
export const CLOUD_PHONE_USER_ONLY_ACTIONS = ["view", "keepAlive"] as const;

/** A phone with no tool call or person's input for this long stops (NoMac counts watching as idle). */
export const CLOUD_PHONE_IDLE_SECONDS = 300;
export const CLOUD_PHONE_IDLE_MINUTES = CLOUD_PHONE_IDLE_SECONDS / 60;
/** The longest one phone runs; a new one starts after (its workspace stays). */
export const CLOUD_PHONE_MAX_MINUTES = 120;

/** Each model: its screen in points (input and `look` coordinates), its simulator name, its label. */
export const CLOUD_PHONE_MODELS: Readonly<Record<CloudPhoneDevice, { points: { width: number; height: number }; deviceTypeName: string; label: string }>> = {
  iphone: { points: { width: 402, height: 874 }, deviceTypeName: "iPhone 17 Pro", label: "iPhone 17 Pro" },
  "iphone-pro-max": { points: { width: 440, height: 956 }, deviceTypeName: "iPhone 17 Pro Max", label: "iPhone 17 Pro Max" },
  // Boots closed, on its outer screen; folded open the inner screen is landscape-wide (`daex apple fold`).
  "iphone-duo": { points: { width: 466, height: 678 }, deviceTypeName: "iPhone Duo", label: "iPhone Duo" },
  ipad: { points: { width: 834, height: 1210 }, deviceTypeName: "iPad Pro 11-inch (M5)", label: "iPad Pro 11-inch" },
};

/** A phone's device as NoMac names it, or the iPhone for one this build doesn't know. */
export function cloudPhoneDeviceOf(value: unknown): CloudPhoneDevice {
  return isCloudPhoneDevice(value) ? value : "iphone";
}

/**
 * How long one phone call may take, end to end, so the caller never gives up
 * while the brain still works: a build may wait 6 minutes for a free phone,
 * upload and unpack for up to 10, then build for up to 15 (the service's own
 * limits). The CLI and the RPC timeout table read these.
 */
export const CLOUD_PHONE_BUILD_TIMEOUT_MS = 32 * 60_000;
/** Any other phone call, which may first wait up to 6 minutes for a free phone. */
export const CLOUD_PHONE_CALL_TIMEOUT_MS = 7 * 60_000;

/** The action that needs an ability, where one does (`runTests`: `tests`). */
export function cloudPhoneActionAbility(action: string): CloudPhoneAbility | undefined {
  return action === "runTests" ? "tests" : action === "perf" ? "perf" : undefined;
}

/** The `control` actions only some cloud iPhones do, and the ability each needs. */
const CONTROL_ABILITY = {
  uninstall: "uninstall",
  storekit: "storekit",
  locale: "locale",
  timezone: "timezone",
  status_bar: "statusBar",
  shake: "shake",
  orientation: "orientation",
  pinch: "pinch",
} as const satisfies Readonly<Record<string, CloudPhoneAbility>>;

/** The ability a `control` call needs, if any: a launch with a value passes it as env values (`launchEnv`); a Duo's half-open fold, `foldBook`. */
export function cloudPhoneControlAbility(action: string, value: unknown): CloudPhoneAbility | undefined {
  if (action === "fold") return typeof value === "string" && value.toLowerCase() === "book" ? "foldBook" : undefined;
  if (Object.hasOwn(CONTROL_ABILITY, action)) return CONTROL_ABILITY[action as keyof typeof CONTROL_ABILITY];
  return action === "launch" && value ? "launchEnv" : undefined;
}

/**
 * `cloud_phone.getStatus` as the tools pane and agents read it
 * (`cloudPhoneService`). It never names who runs the phone.
 */
export type CloudPhoneStatusView = Omit<CloudPhoneState, "phone"> & {
  phone: Omit<NonNullable<CloudPhoneState["phone"]>, "provider"> | null;
  /** Every action an agent may call on this device (without the ones that need an ability the phone lacks). */
  capabilities: readonly string[];
  /** The abilities the phone (or with none running, a new one) doesn't have. */
  lacks?: readonly CloudPhoneAbility[];
  supported: boolean;
  /** One line for a person or agent when it can't be used. */
  reason: string | null;
  /**
   * When this brain last sent the live phone a tool call (ms), which resets
   * NoMac's idle clock; null when it sent none to this phone (another
   * machine's brain may have). The idle stop is due `CLOUD_PHONE_IDLE_SECONDS` after.
   */
  lastActivityAt?: number | null;
  /**
   * Pricing v3: the chat that holds the live phone (the chat of this brain's
   * latest call to it), or null when none did or another brain drives it. An
   * older brain leaves it out: then no chat holds it, and it keeps the full
   * price there.
   */
  chatSessionId?: string | null;
  /**
   * For a chat's call: what the phones that chat drove used this period, the
   * server's own answer (`CloudPhoneState.chatUse`: every phone, the charged
   * seconds and those as minutes, one decimal; one phone two chats drove counts
   * for each). From a server before that, this brain's own count among the
   * period's newest phones the server lists (`CLOUD_PHONE_RECENT_SHOWN`):
   * `partial` when some of its phones are older than those, so the minutes are
   * a floor. Absent when the chat drove none.
   */
  chatUse?: { minutes: number; seconds: number; phones: number; partial?: boolean };
  /**
   * A live iPhone Duo's posture as this brain last folded it (`closed`: the
   * outer screen; `book` or `open`: the inner one). A Duo boots closed. Null
   * for any other model, and absent from an older brain. A fold made from
   * the viewer or another machine shows only after this brain's next fold.
   */
  fold?: CloudPhoneFold | null;
};
