import {
  BUILT_IN_BROWSER_ACKNOWLEDGE_REMOTE_REQUEST_METHOD,
  BUILT_IN_BROWSER_REPLY_REMOTE_CALL_METHOD,
  BUILT_IN_BROWSER_DESKTOP_BRIDGE_METHODS,
  USER_BROWSER_RUNTIME_METHODS,
} from "../../../../../ade-cli/src/services/builtInBrowser/desktopBridgeMethods";
import { THREAD_COMMENT_ACTION_NAMES } from "../../../shared/threadComments";
import { CLAUDE_PLUGIN_UI_ACTION_NAMES } from "../../../shared/claudePluginUi";
import { COPILOT_SHELL_AUTH_ACTION_NAMES } from "../../../shared/copilotShellAuth";
import { APPLE_AGENT_ACTIONS, APPLE_USER_ONLY_ACTIONS } from "../../../shared/types/iosSimulator";
import { CLOUD_PHONE_AGENT_ACTIONS, CLOUD_PHONE_USER_ONLY_ACTIONS } from "../../../shared/cloudPhone";
import { ANDROID_AGENT_ACTIONS, ANDROID_PERSON_ONLY_ACTIONS, ANDROID_USER_ONLY_ACTIONS } from "../../../shared/types/androidEmulator";
import {
  PROVIDER_LOGIN_ACCOUNT_WRITES,
  PROVIDER_LOGIN_ACTIONS,
  PROVIDER_LOGIN_PERSON_ACTIONS,
} from "../../../shared/types/providerLogins";
import { splitAccountDeviceSettingKey } from "../../../shared/accountSettingsScope";
import { LANE_SHARE_DEFAULT_RIGHTS_KEY, LANE_SHARE_PERSON_ONLY_MESSAGE } from "../../../shared/laneShareRights";
import { PASSWORDS_CLOUD_SETTING_KEY } from "../../../shared/types/passwords";
import type { AdeActionDomain } from "./domains";
import { BRAND } from "../../../shared/brand";

/* ──────────────────────────────────────────────────────────────────────────
   WHO MAY CALL WHAT.

   Two tables and the predicates that read them, and nothing else:
   `ADE_ACTION_ALLOWLIST` says an action is reachable through the generic action
   bus at all, and `ADE_ACTION_CTO_ONLY` says it needs `cto` role once it is.
   They live here rather than in `registry.ts` because they depend on no
   runtime, and because a security-adjacent gate reads better without 4,000
   lines of service wiring around it — which only holds if the predicates come
   with the data, so a caller asking a question about a table does not have to
   load the registry's whole service graph to get an answer.
   ────────────────────────────────────────────────────────────────────────── */

export type AdeActionRole = "cto" | "agent" | "external" | "evaluator";

/**
 * A domain's CTO-only rule, with its polarity as DATA.
 *
 * `only` names the CTO-only actions. `allExcept` inverts it: everything in the
 * domain is CTO-only except the actions named, so a method added later is
 * CTO-only by omission. One table, because two tables of opposite polarity
 * meant one silently shadowed the other — a domain with an `allExcept` rule
 * ignored anything added to its `only` list, and nothing said so.
 */
export type CtoOnlyRule =
  | { only: readonly string[] }
  | { allExcept: readonly string[] };

/** Saving a key, Claude's sign-in, and forgetting one: Settings › Integrations › the provider only. */
const CLOUD_SIGN_IN_WRITES = [
  "cloud_sign_in_start", "cloud_sign_in_code", "cloud_sign_in_cancel", "cloud_sign_in_save_key", "cloud_sign_in_remove",
  "cloud_sign_in_keep",
] as const;

/**
 * The CTO-only actions that change one of the person's settings, each with
 * the Settings card it is changed from (null when there is none). A refused
 * agent is told where the setting is rather than that it lacks a role.
 * `ADE_ACTION_CTO_ONLY` reads these lists, so a write added here is refused.
 */

const USER_SETTING_WRITES = {
  account_settings: { actions: ["set", "remove"], entryId: null },
  provider_instances: {
    actions: [
      "create", "remove", "signOut", "rename", "setDefault", "setAccent", "dismissReplaced",
      "loginStart", "loginSubmitCode", "loginCancel", "setSettings",
    ],
    entryId: "agents.providers",
  },
  // Copying this computer's sign-ins into the account, and which ones ADE
  // Cloud uses, are the person's calls (P5). The five account writes are also
  // user-only below: outside apps and agents read the status, never change it.
  provider_logins: { actions: [...PROVIDER_LOGIN_PERSON_ACTIONS], entryId: "agents.providers" },
  keybindings: { actions: ["set"], entryId: null },
  // Answering a moved setting's notice can turn on PR chat transcripts
  // (`use_local`), and the notices show on that card.
  project_config: { actions: ["setPrTranscriptGists", "resolveAccountSettingNotice"], entryId: "lanes-git.pr-chat-transcripts" },
  keep_awake: { actions: ["setLevel", "migrateLegacyPreference", "fixSystemSleep"], entryId: "general.keep-awake" },
  pty: { actions: ["setDefaultShell"], entryId: "behaviour.terminal-shell" },
  budget: { actions: ["updateConfig"], entryId: "agents.budget" },
  // An agent CLI's sign-in (Grok, Devin, Muse, Copilot, Droid, Kimi) is the
  // person's, from that provider's Settings page; no agent starts one.
  ai: { actions: ["cliLoginStart", "cliLoginSubmitCode", "cliLoginCancel"], entryId: "agents.providers" },
  analytics: { actions: ["setEnabled"], entryId: null },
  // A provider sign-in kept for new cloud machines is the person's; no agent
  // saves a key or signs a provider in for them.
  cloud: { actions: CLOUD_SIGN_IN_WRITES, entryId: "integrations.ade-cloud-sign-ins" },
  // Sharing a gh login with the account or opting a computer out is changed in Settings › Integrations › GitHub.
  github: { actions: ["setGhAccountSharing", "setAccountCredentialOnComputer"], entryId: "integrations.github" },
  remote_mcp: {
    actions: ["setEnabled", "setMachineIncluded", "createToken", "updateConnection", "removeConnection"],
    entryId: "ade-mcp.server",
  },
} as const satisfies Partial<Record<AdeActionDomain, { actions: readonly string[]; entryId: string | null }>>;

/**
 * When an action changes one of the person's settings: the card it lives on
 * (`entryId` null when it has none). Null for every other action.
 */
export function userSettingWrite(domain: AdeActionDomain, action: string): { entryId: string | null } | null {
  const write: { actions: readonly string[]; entryId: string | null } | undefined =
    (USER_SETTING_WRITES as Partial<Record<AdeActionDomain, { actions: readonly string[]; entryId: string | null }>>)[domain];
  return write?.actions.includes(action) ? { entryId: write.entryId } : null;
}

/**
 * Methods that require at least `cto` role when invoked via `run_ade_action`.
 * The generic bridge has no built-in role check, so anything that mutates
 * account-level credentials, persisted policy, or drives privileged polling
 * must be listed here.
 */
export const ADE_ACTION_CTO_ONLY: Partial<Record<AdeActionDomain, CtoOnlyRule>> = {
  account: {
    only: [
      "startLogin",
      "pollLogin",
      "startDeviceLogin",
      "pollDeviceLogin",
      "cancelLogin",
      "signOut",
      "getToken",
      "createToken",
      // `listMachines` stays CTO-only: it also reconciles this install's
      // machine trust. `showMachine` (`ade machines show`) is deliberately NOT
      // listed — it is a read-only status + recent-Activity view of one machine
      // that chat-role agents use to read a machine the user @-mentioned.
      "listMachines",
      "pairMachine",
      "deleteMachine",
      // "Forget" hides a computer from the account's list on every device
      // and "Show again" lists it again: the owner's choices, not an agent's.
      "forgetMachine",
      "unforgetMachine",
    ],
  },
  attention: {
    only: [
      "getSnapshot",
      "acknowledge",
      "reportPresence",
      "getPreferences",
      "putPreferences",
      "putMachinePreferences",
    ],
  },
  // Keep-awake preferences are machine-wide power policy. The desktop, phone,
  // and direct user clients can change them; session-bound agents cannot.
  keep_awake: { only: ["getSnapshot", ...USER_SETTING_WRITES.keep_awake.actions] },
  // The machine's default shell for the user's own terminals is the user's
  // choice. Agents can read it; only user clients change it.
  pty: { only: [...USER_SETTING_WRITES.pty.actions] },
  // A provider sign-in kept for new cloud machines is the person's; agents
  // read which are kept (never a value) and change none.
  cloud: { only: [...USER_SETTING_WRITES.cloud.actions] },
  // ADE MCP grants an outside app this machine. Every action is also user-only
  // (below), so only the desktop reaches it through the action bus.
  remote_mcp: { allExcept: [] },
  // Lane sharing gives another person's account a lane on this computer:
  // only the owner decides, from their own client (also user-only, below).
  // An agent may list, make a Watch share and stop a share: the host service
  // holds it to that (`laneShareHostService.ts`, docs/features/lanes/lane-sharing.md).
  lane_share: { allExcept: ["list", "create", "revoke"] },
  linear_credentials: {
    only: [
      "setToken",
      "setOAuthToken",
      "setOAuthClientCredentials",
      "clearToken",
      "clearOAuthClientCredentials",
    ],
  },
  linear_oauth: { only: ["startSession"] },
  // Installing or removing the ADE agent, or changing who runs unrouted
  // delegations, changes a Linear workspace for everyone in it.
  linear_agent: { only: ["startInstall", "uninstall", "updateSettings"] },
  github: { only: ["setToken", "clearToken", "setGhAccountSharing", "setAccountCredentialOnComputer", "startAppUserDeviceAuth", "pollAppUserDeviceAuth", "clearAppUserAuth"] },
  // Jira credentials are machine-wide and never belong in an agent's hands.
  jira: { only: ["connect", "disconnect"] },
  // Connected app permissions, disconnects, and approval resolutions are strictly
  // user-only; agents may list/catalog/requestConnect (raising a user-only card)
  // and call tools via mcpCall.
  composio_apps: { only: ["connect", "update", "disconnect", "setChatPolicy", "resolveApproval"] },
  mac_apps: { only: ["setSettings"] },
  update: { only: ["quitAndInstall"] },
  // Linear webhook lifecycle mutates account-level state (registers/deletes a
  // webhook against the user's Linear organization), so it stays CTO-only;
  // status/poll/cleanup reads remain open to agents.
  // cancelScheduledCleanup can silently defeat a cleanup policy another
  // automation scheduled, so it is operator-only like the webhook lifecycle.
  automations: { only: ["setWebhookGatewayPublicUrl", "linearIngressSetup", "linearIngressTeardown", "cancelScheduledCleanup"] },
  // Writing or destroying a provider credential is operator work.
  // `acpProviderDiagnostics` and `runAcpProviderDoctor` can run a provider CLI's doctor, and
  // `verifyProviderSignIn` starts the provider's CLI or agent, so both are
  // operator-only.
  // `harnessLaunchEnv` returns a routed launch's environment WITH its tokens
  // (it is how `ade harness env` runs a custom provider in the user's own
  // terminal), and `testHarnessRoute` spends the user's key on a live request.
  // Both are operator work, like `project_secret.get`. `museSettings`
  // opens a Muse host on the user's credential to read or change Muse's own
  // settings, the same tier.
  ai: { only: ["setContinueAfterRestart", "setProviderMachineSettings", "harnessLaunchEnv", "testHarnessRoute", "acpProviderDiagnostics", "runAcpProviderDoctor", "verifyProviderSignIn", "museSettings", "museSettingsClose", "storeApiCredential", "removeApiCredential", "updateConfig", "storeApiKey", "deleteApiKey", "opencodeOAuthStart", "opencodeOAuthCancel", "setOpencodeProviderKey", "clearOpencodeProviderKey", "opencodeAccountActivate", "opencodeAccountRename", "opencodeAccountRemove", "opencodeCloudConnect", "refreshModelsDev", "piLoginStart", "piLoginSubmit", "piLoginCancel", "cursorAuthLogin", "cursorAuthLogout", "cursorAuthCancel", "antigravitySignInStart", "antigravitySignInComplete", "antigravitySignInCancel", ...USER_SETTING_WRITES.ai.actions] },
  budget: { only: USER_SETTING_WRITES.budget.actions },
  // `applyAccountRollups` writes another machine's history into a
  // CRR-replicated table. The desktop app pushes it over the local socket
  // after its own account fan-out; no agent has any reason to call it.
  usage: { only: ["forceRefresh", "refreshHistory", "poll", "start", "stop", "applyAccountRollups", "setModelPriceOverride"] },
  analytics: { only: [...USER_SETTING_WRITES.analytics.actions, "flush"] },
  storage: { only: ["cleanup", "runMaintenanceNow"] },
  // A fix edits the project's data, git links or other tools' config: the
  // person presses it. Agents read the report and offer the fixes.
  project_health: { only: ["fix"] },
  // Restoring brings a lane's worktree and services back up — the CTO's call,
  // not any agent's. Deleting is the person's alone (ADE_ACTION_USER_ONLY).
  archive: { only: ["restore"] },
  search: { only: ["rebuildIndex"] },
  account_vault: { only: ["get", "set", "remove"] },
  // The person's settings. What an agent may and may not change is listed in
  // `shared/settingsAgentAccess.ts`; these are the writes behind the "only
  // you" list. Your account's settings (MCP servers, notifications, chat),
  // provider sign-ins, and keyboard shortcuts. Turning on PR chat transcripts
  // publishes your chats as gists. Agents reach the rest of the project config
  // through `project_config.save`, which the RPC server checks key by key
  // (`ownerOnlyProjectConfigChange`).
  account_settings: { only: USER_SETTING_WRITES.account_settings.actions },
  provider_instances: { only: USER_SETTING_WRITES.provider_instances.actions },
  provider_logins: { only: USER_SETTING_WRITES.provider_logins.actions },
  keybindings: { only: USER_SETTING_WRITES.keybindings.actions },
  project_config: { only: USER_SETTING_WRITES.project_config.actions },
  /*
   * Fail-closed, and that is the whole point. `cto_memory` reads and rewrites the
   * durable memory injected into every CTO session, so it is operator state, not
   * agent state. `recordDiscovery` is the one deliberate exception: it is
   * append-only into a separate, unreviewed file that the CTO distills later, so
   * a worker agent can hand something up without being able to read — or
   * rewrite — what the CTO knows. Listing the exception rather than the
   * restriction means a `cto_memory` method added later is CTO-only by default
   * and cannot be opened up by forgetting to update this file.
   *
   * `getSnapshot` is deliberately open, and stays open, for backward
   * compatibility: it was reachable by any agent before this domain was
   * inverted, and automation `ade-action` steps call it. Closing it would
   * protect nothing — the notes are plain markdown under `<adeDir>/cto/`, and
   * every coding agent already has file read access to them. `updateOpenWork`
   * stays CTO-only; the whole-file writes are the person's (ADE_ACTION_USER_ONLY).
   */
  cto_memory: { allExcept: ["recordDiscovery", "getSnapshot"] },
  /*
   * `refreshContext` replaces the CTO's provider thread. Nothing it touches is
   * lost — the conversation, notes and open work all carry over — but when the
   * CTO starts over is the operator's call, not an agent's. Listed as `only`
   * because every other method on this domain is a read the whole fleet
   * already depends on.
   */
  cto_state: { only: ["refreshContext"] },
  // DAEX Scouts' registry on the action bus. A rename, a look, a mute or a
  // move is a scout's or the person's; a plain agent never edits one. A delete
  // is the person's alone (ADE_ACTION_USER_ONLY). What `bots.call` may do on
  // a scout's home is `botsCallRefusal` below.
  bots: { only: ["registryWrite"] },
  // Every settle WRITER is CTO-only on purpose. "Is this work actually done?"
  // is a subjective judgment and agents are unreliable at it, so settlement is
  // reachable only from surfaces that connect at cto role — the desktop
  // renderer's remote-runtime client, which is
  // driven by the user — plus the deterministic PR-merge policy, which never
  // goes through this bridge at all. A session-bound agent CLI authenticates as
  // `agent` and is refused here. Do not add a self-service
  // settle action back: see the note above `unsettleSession` below.
  session: {
    only: [
      "settleSession",
      "unsettleSession",
      "settleSessions",
      "unsettleSessions",
      "setSettleOverride",
      "updateLifecycleSettings",
      // A board move writes the same lifecycle columns a settle does, and then
      // tells the agent the user moved it. Both halves are the user's, so it is
      // gated with the rest of them: a session-bound agent authenticating as
      // `agent` cannot move its own card and then congratulate
      // itself on being told to.
      "moveOnBoard",
      "undoBoardMove",
    ],
  },
  // DELIBERATE BOUNDARY CHANGE (2026-10-09): drafts used to be CTO-only here.
  // Session-bound agents were denied `listDrafts`/`createDraft`/`deleteDraft`
  // because a draft was private unsent composer state. Drafts are now the
  // backing store for scheduled send, and the product decision is that an
  // agent may arm and manage them on the user's behalf: an agent that schedules
  // a send produces a message the user would otherwise have typed, and the user
  // asked for that. Consequences accepted with the decision:
  //   • an agent can read the user's unsent drafts, so never paste secrets into
  //     a draft you have not sent;
  //   • an agent-armed send is indistinguishable from one the user armed.
  // `armUpdateResume` stays CTO-only: it is machine-wide and spends a real turn
  // on every chat the desktop names. Voice is the user's microphone and a
  // session billed to their ChatGPT plan: an agent must not start, stop, or
  // watch it.
  chat: {
    only: [
      // The desktop's post-update resume arm: machine-wide, and each row it
      // creates spends a real turn. A session-bound agent must not drive it.
      "armUpdateResume",
      // The machine brain taking a chat back from a lane's test brain. It
      // stops that brain's agent process; an agent must not call it.
      "releaseChatRuntime",
      // Thread comments are the user's unsent review of an agent's reply. An
      // agent that could write or delete them could edit what the user is
      // about to tell it.
      ...THREAD_COMMENT_ACTION_NAMES,
      // What a mod draws is for the person at the chat. A press runs plugin
      // code on the host; an agent must not press a control on its own chat.
      ...CLAUDE_PLUGIN_UI_ACTION_NAMES,
      // A shell password prompt is answered by the person at the chat; an
      // agent must neither read what asked nor answer it.
      ...COPILOT_SHELL_AUTH_ACTION_NAMES,
      "startCodexRealtime",
      "stopCodexRealtime",
      "getCodexRealtimeState",
    ],
  },
  // ── Domain-coverage decisions (deliberately NOT added here) ──
  // The CTO gained curated tools over automation planning, search,
  // usage/budget reads, project config reads, iOS-simulator / app-control /
  // browser reads. None of those became CTO-only, and
  // each omission is a decision, not an oversight:
  //   • automation_planner.* — `automations.saveRule` already carries the same
  //     power (a rule can run commands and spawn agents) and is open to agents.
  //     Gating the planner while the rule writer stays open protects nothing and
  //     would break `ade-action` automation steps, which are filtered through
  //     `isAutomationAllowedAdeAction` and therefore cannot call CTO-only actions.
  //   • ios_simulator / app_control / built_in_browser — device control IS how
  //     agents verify UI work; these are already their normal surface.
  //   • search.query / indexStatus — reads over an index agents already build.
  //     `search.rebuildIndex` stays CTO-only above (it is a privileged rebuild).
  //   • project_config.get and project_secret.list — reads with no secret VALUES
  //     in them. `project_secret.get` returns a value, so the CTO's generic
  //     action tool refuses it (`isSecretBearingAdeAction`), and no other CTO
  //     tool calls it.
  // Proof lifecycle and ingestion operate on project-scoped persisted bytes.
  // Session-bound agents use the dedicated RPC tools, which derive an owner
  // and filesystem jail from their authenticated chat context.
  // The stream token and the human takeover. `startStream` is the only call
  // that hands out the loopback token, and `takeControl`/`returnControl`/
  // `renewLease` model a person taking the lane's screen — both are viewing
  // clients' business (the desktop renderer, the phone, the hosted web client,
  // all of which connect at cto role), not a session-bound agent's. An agent
  // reads `getStreamStatus`, which is redacted.
  mac_desktop: {
    only: [
      "startStream",
      "stopStream",
      "takeControl",
      "returnControl",
      "renewLease",
      // A person's permission remediation. Restarting the helper and prompting
      // for a grant are the desktop renderer's business, never a session-bound
      // agent's: the agent cannot see the dialog and the prompt is a system
      // modal fired at whoever is at the Mac.
      "recheckPermissions",
      "requestPermission",
      // Windows: a person's admin prompt and their choice to take the private
      // screen from another lane. Neither is a session-bound agent's to make.
      "setupWindows",
      "takeoverWindows",
      "useSharedDesktop",
    ],
  },
  // The Android emulator's viewing calls, on the Mac Desktop rule: the stream
  // token (`startStream`), the viewer's own stream and live finger
  // (`stopStream`, `sendTouch`), and deleting an AVD no lane holds. An agent
  // reads `getStreamStatus` (redacted), taps and swipes, and releases only
  // its own lane's device. The RPC server also refuses these by caller shape.
  android_emulator: { only: ANDROID_USER_ONLY_ACTIONS },
  computer_use_artifacts: {
    only: [
      "deleteArtifacts",
      "getOwnerSnapshot",
      // The Proof button on a generated view, and nothing else. It files bytes
      // the desktop already wrote into this project’s artifact store; agents
      // still create proof only through the validated RPC tool.
      "ingestSceneSnapshot",
      "listArtifacts",
      "listBrokenArtifacts",
      "pruneBrokenArtifacts",
      // A paired desktop streaming a proof video. Only the user's own desktop
      // needs it; agents keep the bounded preview read.
      "readArtifactRange",
      "recoverArtifact",
      "updateArtifactReview",
    ],
  },
};

const ROLE_ORDER: Record<AdeActionRole, number> = {
  external: 0,
  evaluator: 1,
  agent: 2,
  cto: 3,
};

/**
 * Actions only the person may take. Allowed on the bus so a user client can
 * call them; refused to agent callers by the RPC server and to automations.
 */
export const ADE_ACTION_USER_ONLY: Partial<Record<AdeActionDomain, readonly string[]>> = {
  ios_simulator: APPLE_USER_ONLY_ACTIONS,
  // The view link drives the phone from a window.
  cloud_phone: CLOUD_PHONE_USER_ONLY_ACTIONS,
  // The SDK install and folder (Google's licences), deleting an AVD, and the
  // render a window drew: the same rule as the Apple device.
  android_emulator: ANDROID_PERSON_ONLY_ACTIONS,
  // Another machine's chat owns each copy; only a person deletes one for it.
  remote_work: ["list", "delete"],
  // Closing an app on a machine is the person's call, made after a confirm;
  // no agent or automation closes the person's apps.
  machine_stats: ["stopProcessGroup"],
  // Which sign-ins ADE Cloud uses, removing one from the account, and the one OS keyring read on the person's desktop (P5).
  provider_logins: [...PROVIDER_LOGIN_ACCOUNT_WRITES, "allowKeychain"],
  // What the person chose to stop seeing in Settings. An agent that hid a
  // warning would hide it from the person it is working for.
  project_health: ["ignore", "unignore"],
  // ADE never deletes from the archive on its own, and no agent or automation
  // deletes for the person: a delete can take a lane's uncommitted work.
  archive: ["delete"],
  // Where the CTO lives is the person's choice: no agent moves it (or itself).
  cto_state: ["adoptAccountCopy", "setHomeMachine"],
  // The person's way back from what the CTO learned: no agent, the CTO included,
  // undoes it. The whole-file writes are the person's Settings editors: the CTO
  // writes through its own tools (remember, addRule, saveSkill), which put each
  // change in its turn's Learned row and check it against what was undone.
  // `recallArchived` is the person's pin from Settings; the CTO's is `recallNote`.
  cto_memory: ["undoLearned", "updateNotes", "writeSkill", "deleteSkill", "recallArchived"],
  // Deleting a scout is final for every client (a tombstone), so only the person does it.
  bots: ["deleteBot"],
  // Dropping a deleted lane's saved work means it can no longer be restored.
  lane: ["removeDeletedLane"],
  // A secret's value is the person's to read (Settings, or the desktop's own
  // calls). Agents use secrets by name with `ade secrets exec`, which puts
  // them in a command's environment and returns its output masked. `copy`
  // reads any repository's secrets on the account into this project, where
  // `exec` hands them to any command: the person's call too.
  // `answerWithSaved` answers the secret card from a saved item: the card is the person's.
  project_secret: ["get", "copy", "answerWithSaved"],
  // Passwords: only the person adds, changes, imports or removes saved items;
  // agents use logins through `ade browser signin` and never read a value.
  // `answerLoginWithSaved` answers the sign-in card with a saved login.
  passwords: ["answerLoginWithSaved", "saveLogin", "saveSecret", "remove", "importCsv", "importSecrets", "importLaneEnv", "previewLaneEnv", "exportSecrets", "resolveForFill", "setEnabled", "setCloudEnabled", "reset", "recordUse", "revealValue", "passkeysForRp", "savePasskey"],
  // Sharing a gh sign-in with the account or opting a computer out is the
  // person's choice, from Settings › GitHub.
  github: ["setGhAccountSharing", "setAccountCredentialOnComputer"],
  // App connections, permissions, per-bot overrides, and approval answers are
  // strictly the person's call: no agent can approve its own card or widen rules.
  composio_apps: ["connect", "update", "disconnect", "setChatPolicy", "resolveApproval"],
  mac_apps: ["setSettings"],
  // Only the person's desktop saves a key or runs Claude's sign-in for new machines.
  // Entering an invite code sets the account's referrer once, forever: the
  // person enters it in Settings › Account (desktop, or the phone's own
  // `cloud.write`), never an agent, an ADE MCP app or a terminal.
  // (`clear_caches` is not here: an agent may ask, and the action asks the person with a card.)
  // Moving a kept ADE Cloud lane to this machine brings its branch and every chat here and
  // then forgets the lane on ADE Cloud: the person's call, as a batch move of chats is.
  // Answering an agent's size request is the person's: an agent never answers its own card.
  cloud: [...CLOUD_SIGN_IN_WRITES, "invite_redeem", "kept_lane_move", "tier_request_answer"],
  // An agent asking to move a chat or batch must not approve its own request.
  // Only a person's client hosts an MCP App, so only it may pass an app's call on.
  chat: [
    "resolveCrossMachineHandoffApproval",
    "resolveCrossMachineBatchMoveApproval",
    "mcpAppRequest",
    "revokeMcpAppGrant",
    // Taking a chat off Recently deleted means it can no longer be reopened.
    "removeDeletedChats",
    // A person's composer only. An agent makes a chat with `createSession`,
    // whose actor cap and message provenance the runtime applies per action.
    "createSessionAndSend",
    // Letting agents run with Full access as root covers the whole machine;
    // an agent must not grant it to itself.
    "setRootFullAccess",
    // A reaction on a CTO reply is the person's feedback to the CTO: an agent
    // that set one would speak for them. Phone and web send it through the
    // sync command `chat.reactToMessage`, which this list does not gate.
    "reactToMessage",
  ],
  // Granting an outside AI app this computer is the person's call. `ade mcp`
  // in their own terminal reaches the same service through `remoteMcp.call`.
  remote_mcp: [
    "getStatus",
    "listActivity",
    "setEnabled",
    "setMachineIncluded",
    "createToken",
    "updateConnection",
    "removeConnection",
  ],
  // Sharing a lane with another account, and what that person may do in it,
  // is the owner's call. An agent may only list shares, make a Watch share
  // and stop a share of this machine (`list`, `create`, `revoke`; the host
  // service checks the caller the RPC server stamps). No agent widens a
  // share, sends an invite again, reads or leaves shares given to the
  // account, or moves a chat to or from the other person (`move*`).
  // Watching or driving a browser tab on another machine is a person's view:
  // it skips the ownership and access checks agent browser commands keep.
  work_tools: ["readBrowserTabFrame", "sendBrowserTabInput"],
  lane_share: [
    "updateRights", "resendInvite", "listReceived", "leave",
    "moveStart", "moveRespond", "moveCancel", "moveList", "moveReceivePrepare", "moveReceiveBegin", "moveReceiveChunk", "moveReceiveLand", "moveReceiveStatus", "moveReceiveCancel", "movePackStart", "movePackStatus", "movePackChunk", "movePackRelease",
  ],
};

export function isUserOnlyAdeAction(domain: AdeActionDomain, action: string): boolean {
  return ADE_ACTION_USER_ONLY[domain]?.includes(action) ?? false;
}

/**
 * Account settings only the person changes: the start rights of every new lane
 * share (an agent that raised them would widen the next share a person makes
 * without looking), and whether DAEX Cloud computers use the account's Passwords.
 */
const PERSON_ONLY_ACCOUNT_SETTINGS: ReadonlySet<string> = new Set([LANE_SHARE_DEFAULT_RIGHTS_KEY, PASSWORDS_CLOUD_SETTING_KEY]);

/** Why a caller that is not the person may not make this `account_settings` write, or null when it may. */
export function personOnlyAccountSettingRefusal(
  domain: AdeActionDomain,
  action: string,
  argsList: readonly unknown[] | null | undefined,
): { kind: "args" | "policy"; message: string } | null {
  if (domain !== "account_settings" || (action !== "set" && action !== "remove")) return null;
  // The store reads (scope, key, …) in place and turns any key into text, so a
  // key that isn't text can't be compared.
  const key = argsList?.[1];
  if (typeof key !== "string") {
    return { kind: "args", message: `Action 'account_settings.${action}' takes a list of arguments: the scope, then the setting's key as text.` };
  }
  // One computer's own copy of a setting is guarded like the setting.
  const plainKey = splitAccountDeviceSettingKey(key.trim())?.key ?? key.trim();
  return PERSON_ONLY_ACCOUNT_SETTINGS.has(plainKey) ? { kind: "policy", message: LANE_SHARE_PERSON_ONLY_MESSAGE } : null;
}

/**
 * Actions about the account or this machine, never one project, that a brain
 * also serves with no project open, to this computer's own connections only:
 * `cloud.call`, `accountVault.call` and `accountSettings.call`
 * (multiProjectRpcServer). Every rule
 * above still applies to them.
 *
 * The other `cloud` actions stay with a project: a lane launch is a
 * project's, and what spends money or deletes asks in the caller's own chat.
 * The vault actions are for this computer's desktop and reach only the provider's
 * items (cloudVaultItems.ts).
 */
export const ADE_ACTION_MACHINE_SCOPED = {
  // `saved_chat_machine`: which asleep computer saved a chat (`ade chat send` to it).
  // The account's lanes, saved chats, copies, backups and jobs are read from any folder
  // (`ade cloud lanes|chats|sessions|backups|jobs|project`); `lane_keep` only restarts an idle clock.
  cloud: [
    "access", "status", "list", "hours", "limits", "sleep", "wake", "referral", "invite_redeem", "phone_provider", "cloud_sign_in_status", "saved_chat_machine", ...CLOUD_SIGN_IN_WRITES,
    "lanes", "lane_show", "lane_git", "lane_keep", "saved_chats_list", "saved_chats_read", "sessions_list", "session_read", "backups_list", "jobs_list", "project_overview",
  ],
  account_vault: ["get", "set", "remove", "list", "sync"],
  // The account's settings (the MCP servers, presets, notifications), from a
  // window with no project on this computer (`accountSettings.call`).
  account_settings: ["list", "deletedKeys", "get", "set", "remove", "sync"],
  // The account's sign-ins, from a window with no project here (`providerLogins.call`).
  provider_logins: PROVIDER_LOGIN_ACTIONS,
  // Passwords is the account's, not a project's (`passwords.call`).
  passwords: ["status", "activity", "code", "revealValue", "passkeysForRp", "savePasskey", "list", "loginsForPage", "saveLogin", "saveSecret", "remove", "importCsv", "importSecrets", "exportSecrets", "sync", "resolveForFill", "setEnabled", "setCloudEnabled", "reset", "recordUse"],
  // Connected apps (Composio) and This Mac native apps work with no project open.
  // DAEX Scouts' registry belongs to the account (`daex scouts` from any
  // folder, `botsRegistry.call`). `deleteBot` stays the local desktop's alone.
  bots: ["list", "registryWrite", "deleteBot"],
  composio_apps: ["catalog", "list", "connect", "requestConnect", "update", "disconnect", "getChatPolicy", "setChatPolicy", "listApprovals", "resolveApproval", "mcpCall"],
  mac_apps: [
    "listStatuses", "getStatus", "setSettings",
    "contactsSearch", "notesList", "notesCreate", "notesDelete",
    "remindersList", "remindersCreate", "remindersComplete", "remindersDelete",
    "calendarList", "calendarCreate", "calendarDelete",
    "mailList", "mailCompose", "locationGet",
  ],
} as const satisfies Partial<Record<AdeActionDomain, readonly string[]>>;

export type AdeMachineScopedDomain = keyof typeof ADE_ACTION_MACHINE_SCOPED;

export function isMachineScopedAdeAction(domain: AdeMachineScopedDomain, action: string): boolean {
  return (ADE_ACTION_MACHINE_SCOPED[domain] as readonly string[]).includes(action);
}

/**
 * Actions whose RESULT carries a secret: a credential, a token, an env file,
 * or raw artifact bytes. The CTO's generic action tool (`runMachineAction`)
 * refuses these outright, on its home machine and on any other, because the
 * result would land in the model's transcript. A person reads them in Settings.
 *
 * The table names the known ones; `SECRET_BEARING_ACTION_NAME` catches a
 * method added later under an obvious name, and fails closed.
 */
export const ADE_ACTION_SECRET_BEARING: Partial<Record<AdeActionDomain, readonly string[]>> = {
  account: ["getToken", "createToken"],
  account_vault: ["get"],
  project_secret: ["get"],
  // The values of a saved login, for desktop main to fill a page with.
  passwords: ["resolveForFill", "revealValue", "passkeysForRp"],
  // A custom provider's launch env, tokens included.
  ai: ["harnessLaunchEnv"],
  // Raw proof bytes, streamed to the user's own desktop.
  computer_use_artifacts: ["readArtifactRange"],
  // Mints the loopback stream token.
  mac_desktop: ["startStream"],
  android_emulator: ["startStream"],
  jira: ["connect"],
  // A token gives an outside AI app this computer.
  remote_mcp: ["createToken"],
  // The clipboard routinely holds passwords and one-time codes from a password
  // manager. Reading it is fine for the person's own agent; a read-only MCP
  // connection must not be able to pull it into a transcript.
  built_in_browser: ["readClipboard"],
};

/**
 * `get…Token`, `export…Env`, and anything naming a secret, a password or a
 * private key. `…SecretNames` lists names only, so it stays reachable.
 */
const SECRET_BEARING_ACTION_NAME =
  /^(?:get|read|reveal|export|create|mint)\w*Tokens?$|^export\w*Env$|Secret(?!Names$)|Password|PrivateKey/;

export function isSecretBearingAdeAction(domain: string, action: string): boolean {
  const name = action.trim();
  if (ADE_ACTION_SECRET_BEARING[domain as AdeActionDomain]?.includes(name)) return true;
  return SECRET_BEARING_ACTION_NAME.test(name);
}

/**
 * Secret-bearing reads another machine's CTO brain may still make, because
 * its own code (never its model) copies the result. Proof bytes: the CTO
 * shows a child's screenshot by pulling it home in slices
 * (`cto/ctoProofShare.ts`). The CTO's `runMachineAction` tool still refuses
 * these, so the model cannot pull raw slices into its transcript, and an
 * agent's bridge (role `agent`) is still refused here.
 */
const ADE_ACTION_CTO_BRAIN_COPYABLE: Partial<Record<AdeActionDomain, readonly string[]>> = {
  computer_use_artifacts: ["readArtifactRange"],
};

export function isCtoBrainCopyableAdeAction(domain: string, action: string): boolean {
  return ADE_ACTION_CTO_BRAIN_COPYABLE[domain as AdeActionDomain]?.includes(action.trim()) ?? false;
}

export function isCtoOnlyAdeAction(domain: AdeActionDomain, action: string): boolean {
  const rule = ADE_ACTION_CTO_ONLY[domain];
  if (!rule) return false;
  return "allExcept" in rule ? !rule.allExcept.includes(action) : rule.only.includes(action);
}

export function callerHasRoleAtLeast(role: AdeActionRole | undefined | null, minRole: AdeActionRole): boolean {
  if (!role) return false;
  return ROLE_ORDER[role] >= ROLE_ORDER[minRole];
}

/**
 * The first caller rule that refuses `domain.action`, or null: a setting only
 * the user changes, an action that needs the operator role, a secret asked for
 * by another machine's brain. Every route that runs ADE actions asks this
 * (`run_ade_action`, `cloud.call`), so the routes cannot drift apart.
 *
 * `userClient`: the person's own client, not an agent and not another brain.
 * `remoteBrain`: a caller from another machine's brain.
 */
export function adeActionCallerRefusal(
  domain: AdeActionDomain,
  action: string,
  caller: { role: AdeActionRole | undefined | null; userClient: boolean; remoteBrain: boolean },
): { kind: "policy" | "role"; message: string } | null {
  const setting = userSettingWrite(domain, action);
  if (setting && !(caller.userClient && callerHasRoleAtLeast(caller.role, "cto"))) {
    // Words an agent can pass on, with the link that opens it when there is one.
    return {
      kind: "policy",
      message: setting.entryId
        ? `Only the user can change this setting (${domain}.${action}). It is at ade://settings/${setting.entryId}; give the user that link.`
        : `Only the user can change this setting (${domain}.${action}). Tell the user; do not look for another way.`,
    };
  }
  if (isCtoOnlyAdeAction(domain, action) && !callerHasRoleAtLeast(caller.role, "cto")) {
    return { kind: "role", message: `Action '${domain}.${action}' requires elevated role.` };
  }
  if (
    caller.remoteBrain
    && isSecretBearingAdeAction(domain, action)
    && !(callerHasRoleAtLeast(caller.role, "cto") && isCtoBrainCopyableAdeAction(domain, action))
  ) {
    // A caller from another machine's brain is a model whose result lands in
    // a transcript. The CTO's own tool refuses these first; this holds for
    // any caller version.
    return {
      kind: "policy",
      message: `${domain}.${action} returns secrets, so it can't run from another machine. Ask the user to read it in Settings.`,
    };
  }
  return null;
}

/* ──────────────────────────────────────────────────────────────────────────
   DAEX SCOUTS: WHO MAY ASK A SCOUT'S HOME WHAT (`bots.call`).

   `bots.call` is a machine method (the brain's scouts host), not an action on
   the bus, so its methods (`BotsCallMethod`, `shared/types/bots.ts`) have
   their own table here, by the same rules as the CTO's equivalents:
   - reads and `ask` are open to every caller of the account's own machines
     (an agent asks a scout something; the brain counts hops and the daily cap);
   - the person's own writes (the memory editors, the way back from what it
     learned, its home's copy, answering its cards) are the person's only, as
     `ADE_ACTION_USER_ONLY.cto_memory` and `cto_state` are;
   - everything else (send, steer, a new provider thread, identity, open work)
     needs `cto` role. A method added later lands here: fail-closed.
   - an agent on another machine (`remoteBrain`) may only read and ask.
   ────────────────────────────────────────────────────────────────────────── */

/** `bots.call` methods that only read. */
export const BOTS_CALL_READ_METHODS = [
  "getState", "getMemory", "getSkill", "searchMemoryArchive", "getNeeds", "getAttention", "computerView", "previewSystemPrompt",
  "chat.list", "chat.getSummary", "chat.read", "chat.getTranscript", "chat.getEventHistory", "chat.getEventHistoryPage",
  "chat.pendingInputs", "chat.models", "chat.modelCatalog", "chat.slashCommands",
  // The caller passes its own cursor and gets only this scout's chat events: what `chat.getEventHistory` already reads.
  "chat.streamEvents",
  // Reads of the scout's own chat for its page (W2's router serves them; nothing changes).
  "chat.listScheduledWork", "chat.getFallbackChain", "chat.listChildren", "chat.getImageDataUrl", "chat.getContextUsage",
  // The Activity tab's PRs and proof: what the scout's chat and the chats it started produced.
  "chat.listOutputs",
  // The pictures and videos its replies show.
  "chat.listProof", "chat.readProof",
] as const;

/** `bots.call` methods only the person's own client may send. */
export const BOTS_CALL_PERSON_ONLY_METHODS = [
  "adoptAccountCopy", "flushAccountCopy", "updateNotes", "writeSkill", "deleteSkill", "undoLearned", "recallArchivedNote",
  // A scout's cards and its chat's lifetime are the person's: no agent answers or deletes for them.
  "chat.approve", "chat.respondToInput", "chat.dismissPendingInput", "chat.archive", "chat.unarchive", "chat.delete",
  // A new scout's first message is the person's own words: no agent sends it as them.
  "chat.startScout",
  // ...and while this brain still keeps it, only the person's own page reads or cancels it.
  "chat.heldStart",
  "chat.cancelStart",
  // Which accounts and models a scout may fall back to, and spending another
  // account's limit now, are the person's choices. So is a reaction: it is shown as theirs.
  "chat.setFallbackChain", "chat.continueUsageLimitOnAlternate", "chat.resumeUsageLimitNow", "chat.reactToMessage",
] as const;

export type BotsCallCaller = { role: AdeActionRole | undefined | null; userClient: boolean; remoteBrain: boolean };

/**
 * The refusal for one `bots.call` method, or null when the caller may send it.
 * Every route that serves `bots.call` asks this (the brain's scouts host, the
 * CLI, DAEX MCP), so they cannot drift apart.
 */
export function botsCallRefusal(method: string, caller: BotsCallCaller): { kind: "policy" | "role"; message: string } | null {
  const name = method.trim();
  if (name === "ask" || (BOTS_CALL_READ_METHODS as readonly string[]).includes(name)) return null;
  if (caller.remoteBrain) {
    return {
      kind: "policy",
      message: `An agent on another computer may only ask a ${BRAND.BOT_NOUN} or read it (bots.${name}). Ask the ${BRAND.BOT_NOUN} instead.`,
    };
  }
  if ((BOTS_CALL_PERSON_ONLY_METHODS as readonly string[]).includes(name)) {
    if (caller.userClient && callerHasRoleAtLeast(caller.role, "cto")) return null;
    return { kind: "policy", message: `Only the user can do this to a ${BRAND.BOT_NOUN} (bots.${name}). Tell the user; do not look for another way.` };
  }
  if (!callerHasRoleAtLeast(caller.role, "cto")) {
    return { kind: "role", message: `Action 'bots.${name}' requires elevated role.` };
  }
  return null;
}

/**
 * `bots.adoptChat` (a plain chat made a scout, on the chat's machine): the
 * person's own client only, at the trusted role. Never an agent, never
 * another machine's brain, never a read-only peer.
 */
export function botsAdoptChatRefusal(caller: BotsCallCaller): { kind: "policy" | "role"; message: string } | null {
  if (caller.userClient && !caller.remoteBrain && callerHasRoleAtLeast(caller.role, "cto")) return null;
  return { kind: "policy", message: `Only the user can make a chat a ${BRAND.BOT_NOUN}. Tell the user; do not look for another way.` };
}

/**
 * `bots.screenStop` from this computer's brain (`daex scouts screen stop`):
 * the person's own client only, as for an adopt. A scout stops its own
 * screen with `daex screen`; the app and the phone stop it over sync.
 */
export function botsScreenStopRefusal(caller: BotsCallCaller): { kind: "policy" | "role"; message: string } | null {
  if (caller.userClient && !caller.remoteBrain && callerHasRoleAtLeast(caller.role, "cto")) return null;
  return { kind: "policy", message: `Only the user can stop a ${BRAND.BOT_NOUN}'s screen from a terminal. Tell the user; do not look for another way.` };
}

export const ADE_ACTION_ALLOWLIST: Partial<Record<AdeActionDomain, readonly string[]>> = {
  account: [
    "startLogin",
    "pollLogin",
    "startDeviceLogin",
    "pollDeviceLogin",
    "status",
    "cancelLogin",
    "signOut",
    "getToken",
    "createToken",
  ],
  attention: [
    "getSnapshot",
    "acknowledge",
    "reportPresence",
    "getPreferences",
    "putPreferences",
    "putMachinePreferences",
    // `ade notify`. Not CTO-only, so agents and automation steps can call it;
    // the relay caps it at 60 an hour per account.
    "sendNotification",
  ],
  keep_awake: ["getSnapshot", "setLevel", "migrateLegacyPreference", "fixSystemSleep"],
  lane_share: [
    "create", "list", "updateRights", "revoke", "resendInvite", "listReceived", "leave",
    "moveStart", "moveRespond", "moveCancel", "moveList", "moveReceivePrepare", "moveReceiveBegin", "moveReceiveChunk", "moveReceiveLand", "moveReceiveStatus", "moveReceiveCancel", "movePackStart", "movePackStatus", "movePackChunk", "movePackRelease",
  ],
  remote_mcp: [
    "getStatus",
    "listActivity",
    "setEnabled",
    "setMachineIncluded",
    "createToken",
    "updateConnection",
    "removeConnection",
  ],
  lane: [
    "archive",
    "acknowledgeDependencyStatus",
    "archiveAndReclaim",
    "attachLinearIssueToSession",
    "attachGitHubIssueToSession",
    "attachJiraIssueToSession",
    "cancelDelete",
    "cancelGitWrite",
    "create",
    "delete",
    "deleteLeftoverWorktree",
    "deleteTemplate",
    "detachLinearIssueFromSession",
    "detachGitHubIssueFromSession",
    "detachJiraIssueFromSession",
    "diagnosticsActivateFallback",
    "diagnosticsDeactivateFallback",
    "diagnosticsGetLaneHealth",
    "diagnosticsGetStatus",
    "diagnosticsRunFullCheck",
    "diagnosticsRunHealthCheck",
    "checkBranchName",
    "cloudStartBranch",
    "pushCloudStartBranch",
    "getBranchDrift",
    "getDefaultTemplate",
    "getNewLaneDefaults",
    "getDependencyStatus",
    "getDeleteRisk",
    "getLeftoverWorktree",
    "getReclaimRisk",
    "getEnvStatus",
    "getOverlay",
    "getSummary",
    "getTemplate",
    "importBranch",
    "initEnv",
    "list",
    "listDeleteProgress",
    "listDeletedLanes",
    "listSnapshots",
    "listTemplates",
    "listLinearIssuesForLaneSessions",
    "listLinearIssuesForSession",
    "listGitHubIssuesForLaneSessions",
    "listGitHubIssuesForSession",
    "listJiraIssuesForLaneSessions",
    "listJiraIssuesForSession",
    "linkLinearIssues",
    "oauthDecodeState",
    "oauthEncodeState",
    "oauthGenerateRedirectUris",
    "oauthGetStatus",
    "oauthListSessions",
    "oauthUpdateConfig",
    "portAcquire",
    "portGetLease",
    "portListConflicts",
    "portListLeases",
    "portRecoverOrphans",
    "portRelease",
    "previewBranchSwitch",
    "proxyAddRoute",
    "proxyGetPreviewInfo",
    "proxyGetStatus",
    "proxyRemoveRoute",
    "proxyStart",
    "proxyStop",
    "refreshSnapshots",
    "removeDeletedLane",
    "restoreDeletedLane",
    "rebaseAbort",
    "rebasePush",
    "rebaseRollback",
    "rebaseStart",
    "rename",
    "renameBranch",
    "resolveBranchDrift",
    "applyTemplate",
    "saveTemplate",
    "setDefaultTemplate",
    "setNewLaneDefaults",
    "setComputerBranchNames",
    "switchBranch",
    "unarchive",
    "unlinkLinearIssues",
    "updateAppearance",
  ],
  proxy: [
    "ensureRunning",
    "setDisabled",
    "signIn",
    "signOut",
    "stop",
    "status",
  ],
  git: [
    "abortRebase",
    "checkoutBranch",
    "cherryPickCommit",
    "commit",
    "continueRebase",
    "createTag",
    "discardFile",
    "fetch",
    "getCommit",
    "getCommitMessage",
    "isCommitInLaneHistory",
    "getConflictState",
    "getFileHistory",
    "getOpenPrForBranch",
    "getOriginRemote",
    "getUserIdentity",
    "getSyncStatus",
    "getSyncStatuses",
    "listBranches",
    "listCommitFiles",
    "listRecentCommits",
    "listStashes",
    "mergeAbort",
    "mergeBaseIn",
    "mergeContinue",
    "pull",
    "push",
    "rebaseAbort",
    "rebaseContinue",
    "redoLastHeadChange",
    "resetToCommit",
    "restoreStagedFile",
    "revertCommit",
    "stageAll",
    "stageFile",
    "stagePaths",
    "stash",
    "stashApply",
    "stashClear",
    "stashDrop",
    "stashPop",
    "stashPush",
    "sync",
    "undoLastHeadChange",
    "unstageAll",
    "unstageFile",
    "unstagePaths",
  ],
  diff: ["getChanges", "getBranchChanges", "getLaneDiffStats", "listLaneDiffStats", "getFileDiff", "getFilePatch"],
  conflicts: [
    "applyProposal",
    "getBatchAssessment",
    "getLaneStatus",
    "getRiskMatrix",
    "listOverlaps",
    "listProposals",
    "prepareProposal",
    "rebaseLane",
    "requestProposal",
    "runPrediction",
    "simulateMerge",
    "undoProposal",
    "scanRebaseNeeds",
    "getRebaseNeed",
  ],
  pr: [
    "addComment",
    "reconcileOnFocus",
    "syncLanePr",
    "cleanupBranch",
    "closePr",
    "createFromLane",
    "createLaneFromPrBranch",
    "createGithubStack",
    "delete",
    "getActionRuns",
    "getActionRunsByGithub",
    "getActivity",
    "getActivityByGithub",
    "getWorkflowGraph",
    "getCheckLog",
    "getChecks",
    "getChecksByGithub",
    "getStatusByGithub",
    "getComments",
    "getCommentsByGithub",
    "getCommits",
    "getCommitsByGithub",
    "getConflictAnalysis",
    "getDetail",
    "getDetailBundle",
    "getDetailByGithub",
    "getDeployments",
    "getForLane",
    "getFiles",
    "getFilesByGithub",
    "getGithubSnapshot",
    "listGithubFilterOptions",
    "searchGithubPrs",
    "listGithubStacks",
    "getMobileGithubDetail",
    "getMobileSnapshot",
    "getPrHealth",
    "getReviewThreads",
    "getReviewThreadsByGithub",
    "getReviews",
    "getReviewsByGithub",
    "getStatus",
    "ingestGithubWebhook",
    "land",
    "linkToLane",
    "listAll",
    "listPrsByLane",
    "listOpenPullRequests",
    "listSnapshots",
    "listWithConflicts",
    "postReviewComment",
    "reactToComment",
    "searchMentionables",
    "getRepoReferences",
    "refresh",
    "addGithubStackPullRequests",
    "requestReviewers",
    "resolveReviewThread",
    "retargetBase",
    "reopenPr",
    "setDraft",
    "setAutoMerge",
    "replyToReviewThread",
    "rerunChecks",
    "setLabels",
    "setAssignees",
    "setReviewThreadResolved",
    "preflightCreateLaneFromPrBranch",
    "submitReview",
    "syncGithubStacks",
    "unstackGithubStack",
    "linkChatSession",
    "unlinkChatSession",
    "linkChatStack",
    "listChatSessionsForPr",
    "getStackLinkOffer",
    "setChatWatch",
    "getChatWatches",
    "resolveMedia",
    "updateBody",
    "updateBranch",
    "updateComment",
    "updateDescription",
    "updateTitle",
  ],
  tests: ["getLogTail", "listRuns", "listSuites", "run", "stop"],
  chat: [
    "archiveSession",
    "getRootFullAccess",
    "setRootFullAccess",
    "cancelDispatchedSteer",
    "cancelSteer",
    // `ade chat ask --clear`: the agent takes back the hand it raised. Fenced
    // to `agent_explicit` in the service, and scoped to the caller's own chat
    // by the RPC server's chat guard, so it cannot drop a person's hand.
    "clearAsk",
    // `ade devices use|current`: the caller's own chat's device sources (self-scoped by the RPC server).
    "getDeviceSources",
    "setDeviceSource",
    "createSession",
    "deleteSession",
    // Settings › Recently deleted (`ade chat deleted`). Agents may list and
    // reopen; removing one from the list is the person's (ADE_ACTION_USER_ONLY).
    "listDeletedChats",
    "getDeletedChatDetail",
    "reopenDeletedChat",
    "removeDeletedChats",
    "dispatchSteer",
    "editSteer",
    "ensureCtoSession",
    "moveSteer",
    "getAvailableModels",
    "getLaunchDefaults",
    "getClaudeSessionInfo",
    "getClaudeSessionMessages",
    "getChatEventHistory",
    "getChatEventHistoryPage",
    "openBundle",
    "getContextUsage",
    "getClaudeUsage",
    "getImageDataUrl",
    "getMainTranscript",
    "getSubagentTranscript",
    "setCodexGoal",
    "setCodexGoalStatus",
    "clearCodexGoal",
    // One goal action per concept, for every provider with goals (the chat's
    // profile row gates each one in the service).
    "setGoal",
    "editGoal",
    "pauseGoal",
    "resumeGoal",
    "clearGoal",
    "startCodexRealtime",
    "stopCodexRealtime",
    "getCodexRealtimeState",
    "getCodexGoal",
    "resetCodexMemory",
    "terminateCodexBackgroundTerminal",
    "listClaudeOutputStyles",
    "getSessionCapabilities",
    "getSessionSummary",
    "getTurnStatus",
    // The questions/approvals a chat is blocked on, so `ade chat respond` can
    // find the item and its options (`chat.respondToInput` answers it).
    "listPendingInputs",
    "getSlashCommands",
    "getTurnFileDiff",
    "getParallelLaunchState",
    "interrupt",
    "interruptWithQueueMode",
    "stopTask",
    "messageSubagent",
    "controlSubagent",
    "restartSession",
    "waitFor",
    "armWait",
    "listWaits",
    "cancelWait",
    "getChatEvents",
    "armWebhook",
    "listWebhooks",
    "cancelWebhook",
    "holdBackgroundWork",
    "recoverTurn",
    "recoverCodexTurn",
    "resolveUnprocessedMessage",
    "reactToMessage",
    "recoverContinuity",
    "restoreCancelledQueue",
    "killDroidWorker",
    "launchCli",
    "launchHeadless",
    "startLaunch",
    "getLaunch",
    "listLaunches",
    "cancelLaunch",
    "retryLaunch",
    "startLaunchNow",
    "queueLaunchMessage",
    "completeLaunchClient",
    "createScheduledWork",
    "listScheduledWork",
    "getScheduledWorkState",
    // Update-install resume. The read is open; the arm is CTO-only (see
    // ADE_ACTION_CTO_ONLY.chat) because it spends real turns on every chat the
    // desktop names, and only the desktop's main process should do that.
    "listInterruptedChats",
    "armUpdateResume",
    "releaseChatRuntime",
    "listClaudePlugins",
    "listCodexPlugins",
    "listCodexHooks",
    "listClaudeSessions",
    "listSessions",
    // Tracked `--mode cli` children with their parent lineage: `ade chat list`
    // merges them so an agent can find and poll its CLI children.
    "listCliChildSessions",
    "listSubagents",
    "listDrafts",
    "getDraft",
    "createDraft",
    "updateDraft",
    "deleteDraft",
    "claimDraft",
    "sendDraftNow",
    ...THREAD_COMMENT_ACTION_NAMES,
    ...CLAUDE_PLUGIN_UI_ACTION_NAMES,
    // The chat's machine holds the prompt; a window on another machine answers it by the chat's pin.
    ...COPILOT_SHELL_AUTH_ACTION_NAMES,
    "messageSession",
    // The Work input box's text for a running agent CLI, typed only at a free prompt.
    "typeIntoCli",
    "modelCatalog",
    "approveToolUse",
    "codexFuzzyFileSearch",
    "fileSearch",
    "listMentionSuggestions",
    "handoffSession",
    "startSideChat",
    "endSideChat",
    "prepareCrossMachineHandoff",
    "validateCrossMachineSource",
    "preflightCrossMachineDestination",
    "fastForwardCrossMachineHandoffLane",
    "acceptCrossMachineHandoff",
    "importCrossMachineHandoffLane",
    "markCrossMachineHandoff",
    // The brain-owned move. `startCrossMachineHandoff` is open to agents on
    // purpose ("move this chat to my Mac mini"); the RPC server stamps
    // `requestedBy` and relation, and strips permission fields so the move
    // keeps the chat's own settings. Self and descendant moves proceed at any
    // permission level; unrelated moves wait for approval. A batch containing
    // any unrelated chat gets one approval card on its requesting chat.
    // Approval itself is the person's: see ADE_ACTION_USER_ONLY.
    "getCrossMachineHandoffOptions",
    "previewCrossMachineHandoff",
    "startCrossMachineHandoff",
    "cancelCrossMachineHandoff",
    "retryCrossMachineHandoff",
    "resolveCrossMachineHandoffApproval",
    "startCrossMachineBatchMove",
    "getCrossMachineBatchMove",
    "crossMachineBatchSourceChanged",
    "retryCrossMachineBatchMove",
    "resolveCrossMachineBatchMoveApproval",
    "acknowledgeCrossMachineHandoff",
    "respondToInput",
    "dismissPendingInput",
    // MCP Apps. `getMcpApp` reads a stored page. `mcpAppRequest` is the user's
    // alone (ADE_ACTION_USER_ONLY): it runs a tool for an app in a frame, and
    // an agent has its own, permissioned way to call its MCP tools.
    "getMcpApp",
    "mcpAppRequest",
    "listMcpAppGrants",
    "revokeMcpAppGrant",
    "resolveSmartLinkPreview",
    // og:image bytes for a link's hover card; same public-host guard.
    "resolveSmartLinkImage",
    // Sources favicons: a first-party fetch of the icon of a site the chat
    // already visited, bounded and SSRF-guarded (chat/sourceFaviconService.ts).
    "resolveSourceFavicons",
    "reloadClaudePlugins",
    "rewindFiles",
    "saveTempAttachment",
    "saveTempAttachmentPart",
    "copyTempAttachment",
    // The paired desktop's ticket mint for the streamed HTTP upload route.
    // `remoteConnectionService.uploadChatAttachment` calls it by string over
    // `run_ade_action`, so leaving it off this list left remote-paired attach
    // failing on every machine.
    "createAttachmentUpload",
    "sendMessage",
    // The Work prompt box's new chat and its first message in one call (person only).
    "createSessionAndSend",
    "readTranscript",
    "readTranscriptPage",
    "readToolOutput",
    "setClaudeOutputStyle",
    "setParallelLaunchState",
    "cancelScheduledWork",
    "resumeUsageLimitNow",
    "continueUsageLimitOnAlternate",
    "switchAccount",
    // A chat's fallback chain (`daex chat fallback`): agents may set one on
    // their own chat or, when asked, on another (mesh scope in the RPC server).
    "getFallbackChain",
    "setFallbackChain",
    "setScheduledWorkPaused",
    "setScheduledWorkItemPaused",
    "runScheduledWorkNow",
    "steer",
    "suggestLaneNameFromPrompt",
    "generateAutoLaneIdentity",
    "resolveBranchVars",
    "unarchiveSession",
    "updateSession",
    "regenerateSessionMetadata",
    "setSpawnKind",
    "setParent",
    "dismissSubagentTakeoverPrompt",
    "warmupModel",
    "prewarmDraft",
  ],
  keybindings: ["get", "set"],
  ai: [
    "getStatus",
    // The shared Jev helper: a typed question to OpenCode Zen's free decision
    // model, null on any failure. Renderer features on any machine call it.
    "jevDecide",
    "jevStatus",
    // The machine's "Continue chats after restarts" (Settings › Chat, scoped
    // to the machine the page shows).
    "getContinueAfterRestart",
    "setContinueAfterRestart",
    // This machine's provider behavior (Settings › Providers, per machine).
    "getProviderMachineSettings",
    "setProviderMachineSettings",
    "getMachineUpdateTrack",
    "getOpenCodeRuntimeDiagnostics",
    "isOpenCodeInstalled",
    "museBinaryStatus",
    "ensureMuseBinary",
    "pinnedToolStatus",
    "pinnedToolDownload",
    "getProviderContextInventory",
    "antigravitySignInStatus",
    "antigravitySignInStart",
    "antigravitySignInComplete",
    "antigravitySignInCancel",
    "cliLoginStart",
    "cliLoginStatus",
    "cliLoginSubmitCode",
    "cliLoginCancel",
    "museSettings",
    "museSettingsClose",
    "acpProviderDiagnostics",
    "runAcpProviderDoctor",
    "listApiCredentials",
    "getApiCredential",
    "storeApiCredential",
    "removeApiCredential",
    "verifyApiKeyConnection",
    "verifyProviderSignIn",
    "storeApiKey",
    "deleteApiKey",
    "listApiKeys",
    "updateConfig",
    "opencodeAuthMethods",
    "opencodeOAuthStart",
    "opencodeOAuthCancel",
    "setOpencodeProviderKey",
    "clearOpencodeProviderKey",
    "opencodeAccounts",
    "opencodeAccountActivate",
    "opencodeAccountRename",
    "opencodeAccountRemove",
    "opencodeCloudConnect",
    "refreshModelsDev",
    "listHarnessRoutes",
    "testHarnessRoute",
    "harnessLaunchEnv",
    "piLoginProviders",
    "piLoginStart",
    "piLoginSubmit",
    "piLoginCancel",
    "cursorAuthStatus",
    "cursorAuthLogin",
    "cursorAuthLogout",
    "cursorAuthCancel",
    "listCursorCloudRepositories",
    "listCursorCloudAgents",
    "listCursorCloudRuns",
    "createCursorCloudRun",
    "getCursorCloudLaneSecretNames",
    "archiveCursorCloudAgent",
    "unarchiveCursorCloudAgent",
    "deleteCursorCloudAgent",
    "getCursorCloudAgent",
    "listCursorCloudArtifacts",
    "downloadCursorCloudArtifact",
    "cursorCloudStreamRun",
    "cancelCursorCloudRun",
    "cursorCloudFollowUp",
    "openCursorCloudChat",
    "watchCursorCloudMirror",
    "getCursorCloudFleet",
    "getCursorAgentUsage",
    "resolveCursorCloudAgentLane",
    "pullCursorCloudAgentIntoLane",
    "stopCursorCloudAgentRun",
    "listCloudAgents",
    "openCloudAgent",
    "stopCloudAgent",
    "archiveCloudAgent",
    "launchCloudAgent",
  ],
  onboarding: [
    "complete",
    "detectDefaults",
    "getStatus",
    "setDismissed",
  ],
  automation_planner: ["parseNaturalLanguage", "saveDraft", "simulate", "validateDraft"],
  cto_state: [
    "adoptAccountCopy",
    "completeOnboardingStep",
    "getAccountCopyStatus",
    "getHomeMachine",
    "setHomeMachine",
    "getAttention",
    "getIdentity",
    "getNeeds",
    "getOnboardingState",
    "getSnapshot",
    "previewSystemPrompt",
    "refreshContext",
    "runProjectScan",
    "updateIdentity",
  ],
  cto_memory: [
    "getSnapshot", "updateNotes", "updateOpenWork", "recordDiscovery", "searchArchive", "recallArchived",
    "getSkill", "writeSkill", "deleteSkill", "undoLearned",
  ],
  // DAEX Scouts' registry (account settings rows; `shared/botRegistry.ts`).
  bots: ["list", "registryWrite", "deleteBot"],
  session: [
    "backfillDeltas",
    "clearWokeMarker",
    "deleteSession",
    "get",
    "getDelta",
    "getLifecycleSettings",
    "list",
    "moveOnBoard",
    "readTranscriptTail",
    "reportCliTurnSignal",
    "requestSessionAttention",
    "setSessionActivity",
    "setSessionStatusNote",
    "setSettleOverride",
    "undoBoardMove",
    "snoozeSession",
    "snoozeSessions",
    "settleSession",
    "settleSessions",
    "updateLifecycleSettings",
    "unsettleSession",
    "unsettleSessions",
    "updateMeta",
    "wakeSession",
    "wakeSessions",
  ],
  operation: ["finish", "get", "list", "start"],
  ade_project: ["clearLocalData", "getSnapshot", "initializeOrRepair", "runIntegrityCheck"],
  project_config: ["diffAgainstDisk", "get", "resolveAccountSettingNotice", "save", "setPrTranscriptGists", "validate"],
  // `request` asks the person through the private secret card; it returns the
  // outcome only, never the value, so it is not secret-bearing.
  project_secret: ["list", "get", "set", "copy", "delete", "request", "exec", "answerWithSaved"],
  // Passwords: `list`/`loginsForPage` return summaries only (agents use them
  // to pick a login); every write and `resolveForFill` are user-only below.
  passwords: ["status", "activity", "code", "revealValue", "passkeysForRp", "savePasskey", "list", "loginsForPage", "saveLogin", "saveSecret", "remove", "importCsv", "importSecrets", "previewLaneEnv", "importLaneEnv", "exportSecrets", "sync", "resolveForFill", "setEnabled", "setCloudEnabled", "reset", "requestLogin", "answerLoginWithSaved", "signin", "signup", "recordUse"],
  messages: ["status", "recent", "chats", "send", "codeWait"],
  mac_apps: [
    "listStatuses", "getStatus", "setSettings",
    "contactsSearch", "notesList", "notesCreate", "notesDelete",
    "remindersList", "remindersCreate", "remindersComplete", "remindersDelete",
    "calendarList", "calendarCreate", "calendarDelete",
    "mailList", "mailCompose", "locationGet",
  ],
  composio_apps: [
    "catalog", "list", "connect", "requestConnect", "update", "disconnect",
    "getChatPolicy", "setChatPolicy", "listApprovals", "resolveApproval", "mcpCall",
  ],
  // `request` raises the connect card in the caller's own chat; the person
  // types the key, and the host saves it. `status` reports connected or not,
  // never a credential. Neither is secret-bearing.
  integration_connect: ["request", "status"],
  // the provider: the machine verbs. What spends money or deletes asks the
  // person first (the RPC server stamps who asks). Never the key.
  cloud: [
    // `status` is the whole account in one read (plan, hours, disk, lanes,
    // sizes, agent limits, canStartLane); no key, no wake, no spend.
    "access", "status", "list", "hours", "create", "sleep", "wake", "resize", "update",
    "copy", "move", "delete", "make_status", "limits", "set_limits",
    // Which asleep computer saved a chat, and its project there: no wake, no messages.
    "saved_chat_machine",
    // The account's lanes (on a computer, or its computer deleted), saved chats, CLI
    // copies, lane backups and server jobs: reads wake nothing. Every write but
    // `lane_keep` is a delete and asks the person on a card in the caller's chat.
    "lanes", "lane_show", "lane_git", "lane_keep", "lane_delete", "lane_free", "lane_start",
    "saved_chats_list", "saved_chats_read", "saved_chat_delete",
    "sessions_list", "session_read", "session_delete",
    "backups_list", "backup_forget", "jobs_list", "job_cancel", "project_overview",
    // A new lane on its own new computer (`ade chat create --machine cloud`).
    "lane_launch", "lane_launch_status", "lane_launch_cancel",
    // An agent asks the person for a tier change: a card in its chat; it changes nothing.
    // The person's client answers it on the chat's machine (user-only, above), and the agent is told.
    "tier_request", "tier_request_answer",
    // An agent's Index search on ADE Cloud Free: a Sponsored card in its chat; it installs nothing.
    "recommend",
    // Clear a cloud computer's caches: the person from the dashboard; an agent asks the person with a card.
    "clear_caches",
    // Grow the disk of the cloud computer this runs on: up to its size's disk maximum, with no card.
    "grow_disk",
    // Sign-ins for new machines: which are kept (never a value), and the
    // person's own saves and Claude sign-in (user-only, below).
    "cloud_sign_in_status", ...CLOUD_SIGN_IN_WRITES,
    // The invite link and what it earned; entering a friend's code (CTO-only above: a person's client).
    "referral", "invite_redeem",
    // A tester's pick of who runs their phones; the server refuses anyone off the iPhone's beta list.
    "phone_provider",
    // A kept lane (its computer deleted) moved to this machine from the server copies:
    // what would come back, the move itself (user-only, above) and its progress.
    "kept_lane_move_preview", "kept_lane_move", "kept_lane_move_status",
  ],
  // `list` reads the MCP setup (names and set/not-set, never a value).
  // `request` raises the MCP server card in the caller's own chat; the person
  // approves and types any value, and the host saves it. `remove` asks the
  // same way before it takes one out. `chatStatus` names the servers a chat's
  // agent lacks or still has after a removal. None is secret-bearing.
  mcp_registry: ["list", "request", "remove", "chatStatus"],
  // Reads and writes of the user's own account-scoped settings. No secret
  // values pass through here — the vault is a separate domain with its own
  // approval rules, precisely so "change my theme" and "read my API key"
  // cannot share a permission.
  account_settings: ["list", "deletedKeys", "get", "set", "remove", "sync"],
  // Settings by name, for agents too. What needs the person's yes asks in the
  // caller's own chat (the RPC server stamps who asks).
  settings: ["list", "get", "set", "reset"],
  // `list` reports names and readability, never values, which is why it sits
  // beside the harmless actions. `get` returns a credential and is gated below
  // for the same reason `project_secret.get` is.
  account_vault: ["list", "get", "set", "remove", "sync", "pendingKeys"],
  linear_credentials: [
    "clearOAuthClientCredentials",
    "clearToken",
    "getStatus",
    "setOAuthClientCredentials",
    "setOAuthToken",
    "setToken",
  ],
  linear_oauth: [
    "getSession",
    "startSession",
  ],
  linear_agent: [
    "getInstallSession",
    "getOverview",
    "registerMember",
    "startInstall",
    "uninstall",
    "unregisterMember",
    "updateSettings",
  ],
  linear_issue_tracker: [
    "addIssueLabel",
    "addLabel",
    "archiveIssue",
    "cancelIssue",
    "deleteComment",
    "deleteIssue",
    "fetchIssueImages",
    "markIssueDuplicate",
    "reopenIssue",
    "restoreIssue",
    "countIssues",
    "createComment",
    "createFollowUpIssue",
    "createIssue",
    "createIssueRelation",
    "createProjectUpdate",
    "getIssueCreateOptions",
    "listProjectMilestones",
    "uploadFile",
    "fetchIssueById",
    "fetchIssuesByIds",
    "fetchIssueComments",
    "graphql",
    "getDocument",
    "getIssuePickerData",
    "getRailData",
    "getViewPreferences",
    "getConnectionStatus",
    "getQuickView",
    "getStatus",
    "getWorkflowCatalog",
    "listCustomViews",
    "listLabels",
    "listIssues",
    "listNotifications",
    "listProjects",
    "markNotification",
    "listWorkflowStates",
    "listUsers",
    "removeIssueLabel",
    "searchIssues",
    "updateComment",
    "updateIssue",
    "updateIssueAssignee",
    "updateIssuePriority",
    "updateIssueState",
    "updateViewPreferences",
  ],
  github: [
    "clearToken",
    "clearAppUserAuth",
    "detectRepo",
    "getAppInstallationStatus",
    "getAppUserAuthStatus",
    "getRepoOrThrow",
    "getRemoteStatus",
    "getRequestBudget",
    "getStatus",
    "isRepoStarred",
    "createRepoAutolink",
    "listRepoAutolinks",
    "listRepoCollaborators",
    "listRepoIssues",
    "getIssue",
    "getRepoIssueSummary",
    "listRepoIssueList",
    "getIssueWriteAccess",
    "createIssue",
    "listIssueTemplates",
    "listIssueTypes",
    "linkSubIssue",
    "updateIssue",
    "commentOnIssue",
    "listRepoMilestones",
    "listIssueComments",
    "listRepoLabels",
    "pollAppUserDeviceAuth",
    "publishCurrentProject",
    "setGhAccountSharing",
    "setAccountCredentialOnComputer",
    "setToken",
    "startAppUserDeviceAuth",
  ],
  jira: [
    "getConnectionStatus",
    "connect",
    "disconnect",
    "listProjects",
    "listIssues",
    "getIssue",
    "listComments",
    "addComment",
    "updateIssue",
    "listTransitions",
    "transitionIssue",
    "listAssignableUsers",
    "listLabels",
    "getCreateMeta",
    "createIssue",
  ],
  issues: ["list", "get", "resolve", "comment", "setState", "create"],
  usage: [
    "applyAccountRollups",
    "consumeResetCredit",
    "forceRefresh",
    "getAdeUsageStats",
    "getCostBreakdown",
    "getModelCatalog",
    "getModelDetail",
    "getModelPriceOverrides",
    "getModelRoutes",
    "getModelSheet",
    "getRouterEfficiency",
    "getRouterShadowSummary",
    "getTurnUsageSummary",
    "getUsageLimits",
    "getUsageSnapshot",
    "noteQuotaDemand",
    "refreshHistory",
    "poll",
    "previewModelRoute",
    "refreshModelRegistry",
    "setModelPriceOverride",
    "start",
    "stop",
  ],
  analytics: ["capture", "getStatus", "setEnabled", "flush"],
  storage: ["cleanup", "cleanupPreview", "compressNow", "deletedLaneChatsSummary", "getSnapshot", "laneBuildOutputRemoved", "runMaintenanceNow"],
  project_health: ["fix", "getReport", "ignore", "unignore"],
  archive: ["delete", "list", "restore", "summary"],
  budget: ["checkBudget", "getConfig", "getCumulativeUsage", "updateConfig"],
  update: ["checkForUpdates", "dismissInstalledNotice", "getSnapshot", "quitAndInstall"],
  file: [
    "blame",
    "createDirectory",
    "createFile",
    "deletePath",
    "listTree",
    "listTreeChildren",
    "listWorkspaces",
    "quickOpen",
    "readFile",
    "readFileRange",
    "refreshGitDecorations",
    "rename",
    "searchText",
    "stopWatching",
    "watchWorkspace",
    "writeTextAtomic",
    "writeWorkspaceText",
  ],
  pty: [
    "create",
    "dispose",
    "getShellSettings",
    "list",
    // A CLI waiting on its sign-in starts once the person signs in on its machine.
    "releaseSignInHold",
    "resize",
    "resumeSession",
    "sendToSession",
    "setDefaultShell",
    "write",
  ],
  terminal: [
    "list", "read", "preview", "write", "resize", "signal", "activeForChat", "reattachChatCli",
    // A chat's terminal watches: an agent arms one for itself (`ade terminal
    // watch`), and a person stops it from the chat's pane on any machine.
    "watch", "unwatch", "listWatches",
  ],
  layout: ["get", "set"],
  tiling_tree: ["get", "set"],
  // Work copies here for chats on other machines (`ade shell start --machine`).
  // Listed in Settings › Machines; a chat deletes its own with `ade shell clean`.
  remote_work: ["list", "delete"],
  // This machine's load and capabilities (Settings › Machines, "Least loaded"),
  // its memory stress, the biggest memory users, and Close for one of them.
  machine_stats: ["get", "getMemoryPressure", "listMemoryHogs", "stopProcessGroup"],
  // Read-only for everyone except the desktop that owns the pane:
  // `setActiveTool` is how a desktop renderer publishes which tool it has open
  // so phones and the hosted web client can mirror it. `show` is an agent
  // asking that desktop to put a surface of its own chat on screen, and
  // `acknowledgeShow` is the desktop's answer (user clients only).
  // `listDevServers` and `probePort` let a Browser on another machine see this
  // machine's dev servers; both only read. `stopDevServer` stops one a chat's
  // agent started, re-checked against the process on the port; an agent is
  // pinned to its own chat.
  work_tools: [
    "getLaneState",
    "setActiveTool",
    "readObservationPreview",
    "show",
    "acknowledgeShow",
    "listDevServers",
    "probePort",
    "stopDevServer",
    "noteWatching",
    // A person watching a browser tab from another machine or the phone, and
    // their input when they take control. User clients only (adeRpcServer).
    "readBrowserTabFrame",
    "sendBrowserTabInput",
  ],
  // `ingest` is intentionally absent. Proof-drawer entries are created only by
  // the `ingest_computer_use_artifacts` RPC tool and the `ade proof` commands
  // that wrap it, which validate owner claims and the caller's import root.
  // `ingestSceneSnapshot` is not a way around that: it is CTO-only, it takes no
  // bytes, and it accepts only a path already inside this project's artifact
  // store — the desktop Proof button's one route home in a runtime-backed
  // build, where the in-process broker does not exist.
  computer_use_artifacts: [
    "deleteArtifacts",
    "getOwnerSnapshot",
    "getBackendStatus",
    "ingestSceneSnapshot",
    "listArtifacts",
    "listBrokenArtifacts",
    "pruneBrokenArtifacts",
    "readArtifactPreview",
    "readArtifactRange",
    "recoverArtifact",
    "updateArtifactReview",
  ],
  // ONE list, in `shared/types/iosSimulator.ts`, spread here rather than
  // retyped: `getStatus().capabilities` reports it to agents and `apple.invoke`
  // gates the phone/web client on it, and three hand-kept copies is how an
  // action ships reachable on one surface and unnamed on the other two.
  // The ADE Cloud iPhone (`cloudPhoneService`, shared/cloudPhone.ts).
  cloud_phone: [...CLOUD_PHONE_AGENT_ACTIONS, ...CLOUD_PHONE_USER_ONLY_ACTIONS],
  ios_simulator: [...APPLE_AGENT_ACTIONS, ...APPLE_USER_ONLY_ACTIONS],
  /*
   * Mac Desktop: one private macOS screen per lane.
   *
   * Reads (no state change): `getStatus`, `listWindows`, `observe`,
   * `getStreamStatus`. `getStatus` and `getStreamStatus` are deliberately the
   * redacted halves of their service reads — this list is what lands in a
   * durable agent transcript, so an unredacted stream token would be printed
   * into one.
   *
   * Writes: `start`, `stop`, `open`, `claimWindow`, `releaseWindow`,
   * `focusWindow`, `minimizeWindow`, `closeWindow`, `requestSharedDesktop`, `click`,
   * `type`, `press`, `scroll`, `drag`, `wait`, `screenshot`, `startRecording`,
   * `stopRecording`, `requestInputLease`, `present`.
   *
   * `startStream`, `stopStream`, `takeControl`, `returnControl` and
   * `renewLease` are allowlisted but CTO-only below: `startStream` is the one
   * call that mints the loopback stream token, and the takeover/heartbeat
   * trio belongs to a viewing client, not to a session-bound agent.
   *
   * There is no `proof` action on purpose. Proof is filed through the one
   * `ingest_computer_use_artifacts` path, which `ade desktop proof` composes
   * from `screenshot` + `observe`; a `macDesktop.proof` action would be a
   * second ingestion path with no owner validation behind it.
   */
  mac_desktop: [
    "getStatus",
    "recheckPermissions",
    "requestPermission",
    "start",
    "stop",
    "listWindows",
    "open",
    "claimWindow",
    "releaseWindow",
    "quitApp",
    // Windows: a lane's own windows only (the service refuses any other).
    "focusWindow",
    "minimizeWindow",
    "closeWindow",
    // Windows: asks the user in the calling chat; their answer is the consent.
    "requestSharedDesktop",
    "observe",
    "click",
    "type",
    "press",
    "scroll",
    "drag",
    "move",
    "wait",
    "screenshot",
    "startRecording",
    "stopRecording",
    "getStreamStatus",
    "requestInputLease",
    "present",
    "startStream",
    "stopStream",
    "takeControl",
    "returnControl",
    "renewLease",
    "setupWindows",
    "takeoverWindows",
    "useSharedDesktop",
  ],
  // ONE pair of lists, in `shared/types/androidEmulator.ts`, as for iOS. The
  // user-only half is allowlisted for viewing clients and CTO-only above.
  android_emulator: [...ANDROID_AGENT_ACTIONS, ...ANDROID_USER_ONLY_ACTIONS],
  app_control: ["getStatus", "claim", "launch", "launchInTerminal", "connect", "stop", "focusWindow", "minimizeWindow", "screenshot", "getSnapshot", "inspectPoint", "selectPoint", "click", "typeText", "scroll", "dispatchKey", "listTargets", "attachToTarget", "readTerminal", "writeTerminal", "signalTerminal", "listDrivers", "observe", "agentClick", "agentHover", "agentFill", "agentClear", "agentType", "agentPress", "agentScroll", "agentWait", "getTrace", "windows", "switchWindow", "startRecording", "stopRecording", "getRecordingStatus", "captureProof", "getLatestFrame"],
  // `acknowledgeRemoteRequest` is not a `BuiltInBrowserService` method: it is
  // served by the runtime daemon itself, so a desktop that took a forwarded
  // `ade browser open` can tell the machine that asked. Absent on a desktop's
  // own service object, where `listAllowedAdeActionNames` filters it out.
  built_in_browser: [
    ...BUILT_IN_BROWSER_DESKTOP_BRIDGE_METHODS,
    BUILT_IN_BROWSER_ACKNOWLEDGE_REMOTE_REQUEST_METHOD,
    // The answer to a command this machine sent to the desktop its user sits
    // at (`built_in_browser_remote_call`). Runtime-served, like the ack above.
    BUILT_IN_BROWSER_REPLY_REMOTE_CALL_METHOD,
    // `ade browser attach` / `detach`: also runtime-served, so a desktop's own
    // service object lacks them too.
    ...USER_BROWSER_RUNTIME_METHODS,
  ],
  automations: [
    "list",
    "get",
    "saveRule",
    "deleteRule",
    "toggleRule",
    "setRunOn",
    "triggerManually",
    "planTest",
    "runTest",
    "cleanUpTestRun",
    "getHistory",
    "listRuns",
    "getRunDetail",
    "getIngressStatus",
    "getCapabilities",
    "startIngress",
    "refreshWebhookGatewayStatus",
    "setWebhookGatewayPublicUrl",
    "listIngressEvents",
    "listScheduledCleanups",
    "cancelScheduledCleanup",
    "linearIngressGetStatus",
    "linearIngressSetup",
    "linearIngressTeardown",
    "linearIngressPollNow",
    // Webhook URLs: an agent that builds a webhook automation needs the URL to
    // hand back, and the log to check its work. `saveRule` (already open)
    // carries more power than any of these.
    "webhookCreateEndpoint",
    "webhookGetEndpoint",
    "webhookRotateEndpoint",
    "webhookListDeliveries",
    "webhookGetDelivery",
    "webhookReplayDelivery",
    "webhookSendTest",
    "webhookCreateAutomation",
    "webhookList",
    "webhookRetire",
  ],
  issue: [
    "addComment",
    "setLabels",
    "close",
    "reopen",
    "assign",
    "setTitle",
  ],
  search: ["query", "indexStatus", "rebuildIndex"],
  // No `watchDetail`/`unwatchDetail`: live detail watching pushes updates over a
  // per-sender Electron IPC channel, which has no remote-runtime equivalent, so
  // it stays local IPC only (`IPC.externalSessions{Watch,Unwatch}Detail`).
  // Exposing them here would hand remote callers a snapshot that never updates.
  "external-sessions": ["list", "import", "getDetail"],
  /*
   * Reachable on the action bus; every write is CTO-only (`USER_SETTING_WRITES`).
   *
   * A provider instance is a label plus a machine-local config DIRECTORY —
   * `CLAUDE_CONFIG_DIR` / `CODEX_HOME`. The store never reads, writes, copies
   * or returns a token: the provider's own CLI writes its credentials inside
   * that directory, and `loginCommand` only hands back the argv and the one env
   * var that points the CLI at it.
   *
   * Agents may still see accounts and use one (`list`, `loginStatus`,
   * `loginCommand`, `refresh`, `getSettings`). Creating, removing, signing in or
   * out, renaming and re-pointing the default are the user's: sign-ins are on
   * the "only you" list (`shared/settingsAgentAccess.ts`). This reverses the
   * earlier decision that agents manage accounts end to end; the owner chose
   * the two lists on 2026-10-25.
   */
  provider_instances: [
    "list",
    "create",
    "remove",
    "signOut",
    "rename",
    "setDefault",
    "setAccent",
    "dismissReplaced",
    "loginStart",
    "loginStatus",
    "loginSubmitCode",
    "loginCancel",
    "getSettings",
    "setSettings",
    "loginCommand",
    "refresh",
  ],
  /*
   * The sign-ins the account keeps for ADE Cloud (P5). `status` returns no
   * token, key, file content or hash, so agents and other machines may read
   * it. `captureNow` and `allowKeychain` are the person's.
   */
  provider_logins: [...PROVIDER_LOGIN_ACTIONS],
};

/* ──────────────────────────────────────────────────────────────────────────
   THE PREDICATES OVER THE TABLES.

   They live with the tables rather than in `registry.ts` for the reason the
   tables do: they are pure functions of the data above, and a caller that only
   needs to ask "may this role call this action?" should not have to load the
   registry's whole service graph — every domain builder, every runtime import —
   to get an answer. The registry re-exports all four, so no call site moved.
   ────────────────────────────────────────────────────────────────────────── */

/**
 * The subset of an account status a non-`cto` caller may see.
 *
 * Account status carries the signed-in identity, which a session-bound agent
 * has no business reading. Kept as a policy function rather than a per-surface
 * filter so the daemon, the registry and the multi-project RPC server all
 * redact the same fields.
 */
export function scopeAccountStatusForRole(
  status: unknown,
  role: AdeActionRole | undefined | null,
): unknown {
  if (callerHasRoleAtLeast(role, "cto")) return status;
  const record = status && typeof status === "object" && !Array.isArray(status)
    ? status as Record<string, unknown>
    : {};
  const source = record.source;
  // sessionState carries no identity — an agent-role caller still needs to
  // tell an expired sign-in from a signed-out machine or an unreadable store.
  const sessionState = record.sessionState;
  return {
    signedIn: record.signedIn === true,
    userId: null,
    email: null,
    name: null,
    expiresAt: typeof record.expiresAt === "string" ? record.expiresAt : null,
    ...(source === "loopback" || source === "device" || source === "env-token" ? { source } : {}),
    ...(sessionState === "active" || sessionState === "signed_out" || sessionState === "expired"
      || sessionState === "unreadable"
      ? { sessionState }
      : {}),
  };
}

/**
 * The allowlisted actions a built domain service actually implements, sorted.
 *
 * Intersected rather than returned straight from the table: a domain's service
 * is assembled from whatever the runtime has, so an allowlisted method can be
 * absent (a feature gate, a missing dependency) and advertising it would hand
 * the caller a name that throws.
 */
export function listAllowedAdeActionNames(
  domain: AdeActionDomain,
  service: Record<string, unknown>,
): string[] {
  const allowed = ADE_ACTION_ALLOWLIST[domain] ?? [];
  return allowed
    .filter((key) => typeof service[key] === "function")
    .sort((a, b) => a.localeCompare(b));
}

export function isAllowedAdeAction(domain: AdeActionDomain, action: string): boolean {
  return (ADE_ACTION_ALLOWLIST[domain] ?? []).includes(action);
}

/**
 * What an `ade-action` automation step may call: allowlisted, not CTO-only,
 * and not user-only.
 *
 * An automation runs unattended with no human role behind it, so it is held to
 * the agent tier — the CTO gate exists precisely to keep unattended callers out
 * of credential, policy and settle writes.
 */
export function isAutomationAllowedAdeAction(
  domain: AdeActionDomain,
  action: string,
): boolean {
  return isAllowedAdeAction(domain, action)
    && !isCtoOnlyAdeAction(domain, action)
    && !isUserOnlyAdeAction(domain, action)
    // A lane share gives another account a lane on this computer. An
    // automation step passes no caller the host can trust, so it makes,
    // lists and stops none.
    && domain !== "lane_share"
    // A config save writes the whole file, owner-only keys included. The RPC
    // server checks an agent's save key by key; an automation step skips that
    // check, so it may not save the config at all.
    && !(domain === "project_config" && action === "save");
}
