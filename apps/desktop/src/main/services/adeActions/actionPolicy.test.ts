import { describe, expect, it } from "vitest";
import { getAdeActionInputContract } from "./actionInputContracts";
import {
  ADE_ACTION_ALLOWLIST,
  ADE_ACTION_CTO_ONLY,
  adeActionCallerRefusal,
  isAllowedAdeAction,
  isAutomationAllowedAdeAction,
  isUserOnlyAdeAction,
  isCtoOnlyAdeAction,
  listAllowedAdeActionNames,
  isSecretBearingAdeAction,
  userSettingWrite,
} from "./actionPolicy";
import { settingsEntryById } from "../../../shared/settingsManifest";
import type { AdeActionDomain } from "./domains";
import { ADE_ACTION_ACCESS, isReplaySafeAdeAction, thisDesktopOnlyRefusal } from "../../../shared/adeActionAccess";

/**
 * The gate, tested over the tables alone.
 *
 * Deliberately loads nothing but `actionPolicy` and its pure siblings — the
 * domain names and the input contracts, none of which import anything at all. A question about who may call what is answered by two
 * tables and four predicates, and a test that has to stand up the registry's
 * whole service graph to ask it would be measuring the wiring instead of the
 * policy.
 */

describe("isAllowedAdeAction", () => {
  it("accepts a canonical action from the allowlist", () => {
    expect(isAllowedAdeAction("git", "commit")).toBe(true);
    expect(isAllowedAdeAction("lane", "create")).toBe(true);
    expect(isAllowedAdeAction("automations", "triggerManually")).toBe(true);
    expect(isAllowedAdeAction("issue", "addComment")).toBe(true);
  });

  it("exposes the Linear issue tracker write actions for the CLI daemon bridge", () => {
    // CLI agents have no Linear creds; they write back through the daemon
    // bridge, so these must be agent-reachable (not CTO-gated).
    expect(isAllowedAdeAction("linear_issue_tracker", "updateIssueState")).toBe(true);
    expect(isAllowedAdeAction("linear_issue_tracker", "createComment")).toBe(true);
    expect(isAllowedAdeAction("linear_issue_tracker", "updateIssueAssignee")).toBe(true);
    expect(isAllowedAdeAction("linear_issue_tracker", "addLabel")).toBe(true);
    expect(isCtoOnlyAdeAction("linear_issue_tracker", "updateIssueState")).toBe(false);
    expect(isCtoOnlyAdeAction("linear_issue_tracker", "addLabel")).toBe(false);
  });

  it("exposes CLI agent launch through the chat runtime action surface", () => {
    expect(isAllowedAdeAction("chat", "launchCli")).toBe(true);
    expect(isCtoOnlyAdeAction("chat", "launchCli")).toBe(false);
  });

  it("gates every account-vault credential mutation and read behind the CTO", () => {
    // `remove` and `set` reach every machine the user signs in on, a strictly
    // larger blast radius than a project secret, so an ordinary agent session
    // may list and sync the vault but never read, write, or revoke a credential.
    for (const action of ["get", "set", "remove"]) {
      expect(isAllowedAdeAction("account_vault", action)).toBe(true);
      expect(isCtoOnlyAdeAction("account_vault", action)).toBe(true);
    }
    for (const action of ["list", "sync"]) {
      expect(isAllowedAdeAction("account_vault", action)).toBe(true);
      expect(isCtoOnlyAdeAction("account_vault", action)).toBe(false);
    }
    // Account settings are the user's preferences (`shared/settingsAgentAccess.ts`):
    // an agent reads them but never changes them.
    for (const action of ["set", "remove"]) expect(isCtoOnlyAdeAction("account_settings", action)).toBe(true);
    for (const action of ["list", "get", "sync"]) expect(isCtoOnlyAdeAction("account_settings", action)).toBe(false);
    // Provider sign-ins are the user's too: an agent may see and use an account, not add or re-point one.
    for (const action of ["create", "remove", "signOut", "setDefault", "loginStart"]) {
      expect(isCtoOnlyAdeAction("provider_instances", action)).toBe(true);
    }
    for (const action of ["list", "loginStatus", "loginCommand"]) expect(isCtoOnlyAdeAction("provider_instances", action)).toBe(false);
    // A config save can rewrite owner-only keys; only the RPC path checks them key by key.
    expect(isAllowedAdeAction("project_config", "save")).toBe(true);
    expect(isAutomationAllowedAdeAction("project_config", "save")).toBe(false);
  });

  it("refuses every user-setting write to agents and links each to a Settings card that exists", () => {
    const writes = Object.entries(ADE_ACTION_ALLOWLIST).flatMap(([domain, actions]) =>
      (actions ?? []).map((action) => ({ domain: domain as AdeActionDomain, action, write: userSettingWrite(domain as AdeActionDomain, action) })))
      .filter((entry) => entry.write);
    expect(writes.length).toBeGreaterThan(20);
    for (const { domain, action, write } of writes) {
      expect(isCtoOnlyAdeAction(domain, action), `${domain}.${action}`).toBe(true);
      if (write!.entryId) expect(settingsEntryById(write!.entryId), `${domain}.${action} -> ${write!.entryId}`).not.toBeNull();
    }
    expect(userSettingWrite("project_config", "setPrTranscriptGists")).toEqual({ entryId: "lanes-git.pr-chat-transcripts" });
    expect(userSettingWrite("keep_awake", "getSnapshot")).toBeNull();
  });

  it("exposes caller lifecycle writes through the runtime session surface", () => {
    expect(isAllowedAdeAction("session", "requestSessionAttention")).toBe(true);
    expect(isAllowedAdeAction("session", "setSessionActivity")).toBe(true);
    expect(isAllowedAdeAction("session", "setSessionStatusNote")).toBe(true);
    expect(isAllowedAdeAction("session", "settleSession")).toBe(true);
    expect(isAllowedAdeAction("session", "unsettleSession")).toBe(true);
    expect(isCtoOnlyAdeAction("session", "settleSession")).toBe(true);
    expect(isCtoOnlyAdeAction("session", "unsettleSession")).toBe(true);
    expect(isCtoOnlyAdeAction("session", "settleSessions")).toBe(true);
    expect(isCtoOnlyAdeAction("session", "unsettleSessions")).toBe(true);
    expect(isCtoOnlyAdeAction("session", "updateLifecycleSettings")).toBe(true);
    expect(isAutomationAllowedAdeAction("session", "settleSession")).toBe(false);
    expect(isAutomationAllowedAdeAction("session", "updateLifecycleSettings")).toBe(false);
  });

  // Regression guard for the 2026-07 removal of agent self-settlement: "is this
  // work done" is a subjective call agents are unreliable at, so no settle
  // writer may be reachable by a session-bound agent (role `agent`) or an
  // automation. Only cto-role human surfaces and the deterministic PR-merge
  // policy settle rows.
  it("gives agents no way to settle or unsettle a session", () => {
    expect(isAllowedAdeAction("session", "settleSelfSession")).toBe(false);
    expect(isAllowedAdeAction("session", "unsettleSelfSession")).toBe(false);
    for (const action of [
      "settleSession",
      "unsettleSession",
      "settleSessions",
      "unsettleSessions",
      "setSettleOverride",
    ]) {
      expect(isCtoOnlyAdeAction("session", action)).toBe(true);
      expect(isAutomationAllowedAdeAction("session", action)).toBe(false);
    }
  });

  it("allows the person's device calls on the bus but never to an agent or an automation", () => {
    // Deleting an installed simulator, and the Android SDK install and folder
    // (Google's licences): only the person, from the desktop app.
    for (const [domain, action] of [
      ["ios_simulator", "deviceDeleteInstalled"],
      ["android_emulator", "installSdk"],
      ["android_emulator", "cancelSdkInstall"],
      ["android_emulator", "setSdkPath"],
      // An invite code sets the account's referrer once, forever.
      ["cloud", "invite_redeem"],
      // Sharing the gh sign-in hands it to every computer of the account.
      ["github", "setGhAccountSharing"],
      // A secret's value, and a copy that moves another project's values into this one.
      ["project_secret", "get"],
      ["project_secret", "copy"],
    ] as const) {
      expect(isAllowedAdeAction(domain, action), action).toBe(true);
      expect(isUserOnlyAdeAction(domain, action), action).toBe(true);
      expect(isAutomationAllowedAdeAction(domain, action), action).toBe(false);
    }
    expect(isUserOnlyAdeAction("ios_simulator", "deviceDelete")).toBe(false);
    expect(isAutomationAllowedAdeAction("ios_simulator", "deviceDelete")).toBe(true);
    // Reading the setup plan stays open to agents.
    expect(isUserOnlyAdeAction("android_emulator", "getSdkSetupPlan")).toBe(false);
    // Reading the invite link and its rewards stays open to agents.
    expect(isUserOnlyAdeAction("cloud", "referral")).toBe(false);
  });

  it("exposes snooze/wake/settle-override and lane branch drift to generic actions", () => {
    expect(isAllowedAdeAction("session", "snoozeSession")).toBe(true);
    expect(isAllowedAdeAction("session", "snoozeSessions")).toBe(true);
    expect(isAllowedAdeAction("session", "wakeSession")).toBe(true);
    expect(isAllowedAdeAction("session", "wakeSessions")).toBe(true);
    expect(isAllowedAdeAction("session", "setSettleOverride")).toBe(true);
    expect(isAllowedAdeAction("session", "clearWokeMarker")).toBe(true);
    expect(isAllowedAdeAction("lane", "getBranchDrift")).toBe(true);
    expect(isAllowedAdeAction("lane", "resolveBranchDrift")).toBe(true);
    expect(isCtoOnlyAdeAction("session", "snoozeSession")).toBe(false);
    expect(isCtoOnlyAdeAction("lane", "resolveBranchDrift")).toBe(false);
  });

  it("exposes iOS Preview Lab matching and workspace readiness to generic actions", () => {
    expect(isAllowedAdeAction("ios_simulator", "resolvePreviewMatch")).toBe(true);
    expect(isAllowedAdeAction("ios_simulator", "ensurePreviewWorkspace")).toBe(true);
    expect(isAllowedAdeAction("ios_simulator", "renderCurrentPreview")).toBe(true);
    expect(isAllowedAdeAction("ios_simulator", "pressButton")).toBe(true);
    expect(isAllowedAdeAction("ios_simulator", "rotate")).toBe(true);
    // The boot contract rides `apple.invoke` from the web client, which is
    // gated by this list.
    expect(isAllowedAdeAction("ios_simulator", "deviceStart")).toBe(true);
    expect(isCtoOnlyAdeAction("ios_simulator", "resolvePreviewMatch")).toBe(false);
    expect(isCtoOnlyAdeAction("ios_simulator", "ensurePreviewWorkspace")).toBe(false);
    expect(isCtoOnlyAdeAction("ios_simulator", "renderCurrentPreview")).toBe(false);
  });

  // work_tools never drives the pane (the browser and App Control keep their
  // own allowlists for that), and search never disposes the index remotely.
  it.each([
    ["git", "rmRf"],
    ["issue", "deleteAllIssues"],
    ["automations", "__proto__"],
    ["work_tools", "click"],
    ["work_tools", "navigate"],
    ["search", "dispose"],
  ] as const)("rejects %s.%s", (domain, action) => {
    expect(isAllowedAdeAction(domain, action)).toBe(false);
  });

  it("rejects an unknown domain outright", () => {
    expect(isAllowedAdeAction("not-a-domain" as AdeActionDomain, "anything")).toBe(false);
  });

  it("is case-sensitive on the action name", () => {
    // The allowlist is authored in the exact camelCase the service exposes.
    // Case-insensitive matching would mask typos/mistakes in rules.
    expect(isAllowedAdeAction("git", "Commit")).toBe(false);
    expect(isAllowedAdeAction("git", "COMMIT")).toBe(false);
  });

  it("allowlists every chat action a caller invokes by string", () => {
    // The inverse direction of the allowlist: not "is each entry valid" but
    // "does each name someone actually calls have an entry". A name called by
    // string with no entry fails at `run_ade_action` with "is not exposed
    // through ADE actions", which no compiler or type sees.
    //
    // Two callers reach the chat domain by string, and BOTH have to be in this
    // list — `chat.createAttachmentUpload` shipped unallowlisted precisely
    // because it is called only from the second one, so a preload-only sweep
    // would have passed:
    //
    //   perl -0777 -ne 'while(/"chat",\s*\n?\s*"([A-Za-z][A-Za-z0-9]*)"/g)
    //     {print "$1\n"}' src/preload/preload.ts | sort -u
    //   perl -0777 -ne 'while(/domain:\s*"chat",\s*\n?\s*action:\s*"([A-Za-z]
    //     [A-Za-z0-9]*)"/g){print "$1\n"}' \
    //     src/main/services/remoteRuntime/remoteConnectionService.ts | sort -u
    //
    // Re-run both when adding a chat action to either caller.
    const CALLED_BY_STRING = [
      // src/preload/preload.ts
      "approveToolUse", "archiveSession", "cancelDispatchedSteer", "cancelScheduledWork",
      "cancelSteer", "clearCodexGoal", "clearGoal", "copyTempAttachment", "createDraft",
      "createScheduledWork", "createSession", "deleteDraft", "deleteSession",
      "dispatchSteer", "editSteer", "ensureCtoSession", "fileSearch",
      "generateAutoLaneIdentity", "getAvailableModels", "getChatEventHistory",
      "getChatEventHistoryPage", "getClaudeSessionInfo", "getClaudeSessionMessages",
      "getCodexGoal", "getContextUsage", "getImageDataUrl", "getMainTranscript",
      "getParallelLaunchState", "getSessionCapabilities", "getSessionSummary",
      "getSlashCommands", "getSubagentTranscript", "getTurnFileDiff", "handoffSession",
      "interrupt", "killDroidWorker", "launchCli", "launchHeadless",
      "listClaudeOutputStyles", "listClaudePlugins", "listCodexPlugins", "listClaudeSessions",
      "listMentionSuggestions", "listDrafts", "listScheduledWork", "listSessions",
      "listSubagents", "markCrossMachineHandoff", "modelCatalog", "resumeUsageLimitNow",
      "continueUsageLimitOnAlternate",
      "prepareCrossMachineHandoff", "recoverCodexTurn", "recoverContinuity", "recoverTurn",
      "regenerateSessionMetadata", "reloadClaudePlugins", "resetCodexMemory",
      "resolveSmartLinkPreview", "resolveSourceFavicons", "resolveUnprocessedMessage", "respondToInput",
      "restoreCancelledQueue", "rewindFiles", "saveTempAttachment", "sendMessage",
      "setClaudeOutputStyle", "setCodexGoal", "setCodexGoalStatus", "setParallelLaunchState",
      "setGoal", "editGoal", "pauseGoal", "resumeGoal",
      "setScheduledWorkPaused", "steer", "stopTask", "suggestLaneNameFromPrompt",
      "terminateCodexBackgroundTerminal", "unarchiveSession", "updateSession",
      "validateCrossMachineSource", "warmupModel",
      // src/main/services/remoteRuntime/remoteConnectionService.ts
      "createAttachmentUpload",
    ];

    // A silently emptied list would make every assertion below vacuous.
    expect(CALLED_BY_STRING.length).toBeGreaterThan(50);
    for (const action of CALLED_BY_STRING) {
      expect(ADE_ACTION_ALLOWLIST.chat, `chat.${action} is called by string but not allowlisted`)
        .toContain(action);
    }
  });

  it("keeps copyTempAttachment's remote reach tied to authority a paired peer already holds", () => {
    // `chat.copyTempAttachment` takes an unconstrained absolute source path and
    // is NOT local-only: `run_ade_action` is reachable over the sync runtime RPC
    // channel, whose JSON-RPC handler is the same origin-blind factory the local
    // unix socket gets, so a paired peer can read any file on this disk with it.
    //
    // That is acceptable only while the same peer already holds strictly greater
    // authority through the same door. `chat.launchCli` runs arbitrary processes
    // and is allowlisted and un-gated, which is the comparison the registry's
    // comment makes. If that ever stops being true, the comparison is void and
    // copyTempAttachment needs a real gate rather than a reassuring comment.
    expect(ADE_ACTION_ALLOWLIST.chat).toContain("copyTempAttachment");
    expect(isAllowedAdeAction("chat", "launchCli")).toBe(true);
    expect(isCtoOnlyAdeAction("chat", "launchCli")).toBe(false);
  });

  it("each allowlist entry is marked allowed by the predicate", () => {
    // Round-trip: whatever is in the data drives the predicate, so this
    // guards against accidental mutations (e.g. a trailing space in a name).
    for (const [domain, actions] of Object.entries(ADE_ACTION_ALLOWLIST) as Array<
      [AdeActionDomain, readonly string[] | undefined]
    >) {
      for (const action of actions ?? []) {
        expect(isAllowedAdeAction(domain, action)).toBe(true);
      }
    }
  });
});

describe("ADE_ACTION_ACCESS", () => {
  // The preload refuses writes during a project switch and lets reads through,
  // reading the answer from this table. An allowlisted action missing from it
  // is refused as a write, so a new read would fail on every switch.
  it("declares every allowlisted action as exactly one of read or write", () => {
    const problems: string[] = [];
    const domains = new Set([...Object.keys(ADE_ACTION_ALLOWLIST), ...Object.keys(ADE_ACTION_ACCESS)]);
    for (const domain of domains) {
      const allowed = new Set(ADE_ACTION_ALLOWLIST[domain as AdeActionDomain] ?? []);
      const reads = ADE_ACTION_ACCESS[domain]?.read ?? [];
      const writes = ADE_ACTION_ACCESS[domain]?.write ?? [];
      const declared = new Set<string>();
      for (const action of [...reads, ...writes]) {
        if (declared.has(action)) problems.push(`${domain}.${action} is declared twice`);
        declared.add(action);
        if (!allowed.has(action)) problems.push(`${domain}.${action} is declared but not allowlisted`);
      }
      for (const action of allowed) {
        if (!declared.has(action)) {
          problems.push(`${domain}.${action} is allowlisted but not declared read or write in shared/adeActionAccess.ts`);
        }
      }
      // A live-only entry for an action that does not exist guards nothing.
      const live = ADE_ACTION_ACCESS[domain]?.live;
      for (const action of Array.isArray(live) ? live : []) {
        if (!declared.has(action)) problems.push(`${domain}.${action} is marked live but not declared read or write`);
      }
    }
    expect(problems).toEqual([]);
  });

  // The runtime pools run a call again after a dropped connection only when
  // this says so; a replayed write could run twice.
  it.each([
    ["lane", "list", true],
    ["file", "readFile", true],
    ["chat", "getChatEventHistory", true],
    ["search", "query", true],
    ["file", "refreshGitDecorations", true],
    ["lane", "delete", false],
    ["chat", "sendMessage", false],
    ["file", "writeTextAtomic", false],
    ["ai", "getCursorAgentUsage", false],
    ["automations", "webhookList", false],
    ["chat", "waitFor", false],
    ["lane", "getaway", false],
  ])("replays %s.%s after a dropped connection: %s", (domain, action, replayable) => {
    expect(isReplaySafeAdeAction(domain, action)).toBe(replayable);
  });
});

describe("listAllowedAdeActionNames", () => {
  it("returns only allowlisted names that the service actually implements as functions", () => {
    const service = {
      commit: () => undefined,
      pull: () => undefined,
      push: () => undefined,
      stash: () => undefined,
      // Extras that are NOT in the allowlist — must not leak through.
      rmRf: () => undefined,
      internalHelper: () => undefined,
      // Key present but not callable — must be filtered out.
      fetch: "not-a-function",
    } as Record<string, unknown>;

    const names = listAllowedAdeActionNames("git", service);

    expect(names).toContain("commit");
    expect(names).toContain("pull");
    expect(names).toContain("push");
    expect(names).toContain("stash");
    expect(names).not.toContain("rmRf");
    expect(names).not.toContain("internalHelper");
    // Present in allowlist but not a function on the service → drop.
    expect(names).not.toContain("fetch");
  });

  it("returns names sorted alphabetically for a stable UI ordering", () => {
    const service: Record<string, unknown> = {};
    for (const name of ADE_ACTION_ALLOWLIST.git ?? []) {
      service[name] = () => undefined;
    }

    const names = listAllowedAdeActionNames("git", service);
    const sortedCopy = [...names].sort((a, b) => a.localeCompare(b));
    expect(names).toEqual(sortedCopy);
  });

  it("returns an empty array when the domain has no allowlist entry", () => {
    // A fabricated domain name hits the `?? []` fallback; the service is
    // irrelevant because nothing is allowed.
    const names = listAllowedAdeActionNames(
      "made-up-domain" as AdeActionDomain,
      { foo: () => undefined } as Record<string, unknown>,
    );
    expect(names).toEqual([]);
  });

  it("returns an empty array when the service implements none of the allowlisted names", () => {
    const service = { someUnrelated: () => undefined } as Record<string, unknown>;
    const names = listAllowedAdeActionNames("git", service);
    expect(names).toEqual([]);
  });
});

describe("isCtoOnlyAdeAction", () => {
  it("keeps AI credential mutations CTO-only", () => {
    expect(isCtoOnlyAdeAction("ai", "storeApiKey")).toBe(true);
    expect(isCtoOnlyAdeAction("ai", "deleteApiKey")).toBe(true);
    expect(isCtoOnlyAdeAction("ai", "cursorAuthLogin")).toBe(true);
    expect(isCtoOnlyAdeAction("ai", "cursorAuthLogout")).toBe(true);
    expect(isCtoOnlyAdeAction("ai", "cursorAuthCancel")).toBe(true);
    expect(isCtoOnlyAdeAction("ai", "cursorAuthStatus")).toBe(false);
    expect(isCtoOnlyAdeAction("ai", "listApiKeys")).toBe(false);
  });

  // A .env export writes every value in plain text: only the person, from the
  // desktop app on the computer they are using, and never an agent.
  it("keeps the plaintext secrets export the person's, on this computer", () => {
    expect(isUserOnlyAdeAction("passwords", "exportSecrets")).toBe(true);
    expect(thisDesktopOnlyRefusal("passwords", "exportSecrets")).toEqual(expect.any(String));
    expect(isCtoOnlyAdeAction("project_secret", "list")).toBe(false);
  });

  it("keeps removing a chat from Recently deleted user-only", () => {
    // Listing and reopening are ordinary chat work agents and automations do...
    for (const action of ["listDeletedChats", "getDeletedChatDetail", "reopenDeletedChat"]) {
      expect(isAllowedAdeAction("chat", action)).toBe(true);
      expect(isUserOnlyAdeAction("chat", action)).toBe(false);
    }
    // ...but taking one off the list destroys the only way back to it.
    expect(isAllowedAdeAction("chat", "removeDeletedChats")).toBe(true);
    expect(isUserOnlyAdeAction("chat", "removeDeletedChats")).toBe(true);
    expect(isAutomationAllowedAdeAction("chat", "removeDeletedChats")).toBe(false);
  });

  it("keeps archive deletion user-only and archive restore CTO-only", () => {
    // Reading the archive is open to agents and automations...
    for (const action of ["list", "summary"]) {
      expect(isAllowedAdeAction("archive", action)).toBe(true);
      expect(isCtoOnlyAdeAction("archive", action)).toBe(false);
      expect(isAutomationAllowedAdeAction("archive", action)).toBe(true);
    }
    // ...restoring a lane brings its worktree and services back, so it is the
    // CTO's call. No automation restores.
    expect(isAllowedAdeAction("archive", "restore")).toBe(true);
    expect(isCtoOnlyAdeAction("archive", "restore")).toBe(true);
    expect(isUserOnlyAdeAction("archive", "restore")).toBe(false);
    expect(isAutomationAllowedAdeAction("archive", "restore")).toBe(false);
    // Deleting is the person's alone: it can take a lane's uncommitted work,
    // so no agent and no automation may reach it.
    expect(isAllowedAdeAction("archive", "delete")).toBe(true);
    expect(isUserOnlyAdeAction("archive", "delete")).toBe(true);
    expect(isCtoOnlyAdeAction("archive", "delete")).toBe(false);
    expect(isAutomationAllowedAdeAction("archive", "delete")).toBe(false);
  });

});

describe("secret-bearing action policy", () => {
  it("recognizes secret-returning actions while leaving metadata-only reads available", () => {
    expect(isSecretBearingAdeAction("account_vault", "get")).toBe(true);
    expect(isSecretBearingAdeAction("ai", "readPrivateKey")).toBe(true);
    expect(isSecretBearingAdeAction("project_secret", "listSecretNames")).toBe(false);
    expect(isSecretBearingAdeAction("lane", "list")).toBe(false);
  });

  // Another machine's brain: only a CTO may pull proof bytes (it copies them
  // home to show them); an agent's bridge and every other secret stay refused.
  it.each([
    { domain: "computer_use_artifacts", action: "readArtifactRange", role: "cto", remoteBrain: true, refused: false },
    { domain: "computer_use_artifacts", action: "readArtifactRange", role: "cto", remoteBrain: false, refused: false },
    { domain: "computer_use_artifacts", action: "readArtifactRange", role: "agent", remoteBrain: true, refused: true },
    { domain: "account_vault", action: "get", role: "cto", remoteBrain: true, refused: true },
    { domain: "passwords", action: "revealValue", role: "cto", remoteBrain: true, refused: true },
  ] as const)("$role (remote brain: $remoteBrain) calling $action is refused: $refused", ({ domain, action, role, remoteBrain, refused }) => {
    const refusal = adeActionCallerRefusal(domain, action, { role, userClient: false, remoteBrain });
    expect(refusal != null).toBe(refused);
  });
});

describe("ADE_ACTION_ALLOWLIST shape", () => {
  it("has no duplicate action names within any domain", () => {
    // A duplicate would be a silent footgun: the sort would keep both,
    // and the predicate would be correct but the UI would render the name twice.
    for (const [domain, actions] of Object.entries(ADE_ACTION_ALLOWLIST)) {
      if (!actions) continue;
      const unique = new Set(actions);
      expect(unique.size, `domain "${domain}" has duplicate action names`).toBe(actions.length);
    }
  });

  it("exposes the automations domain with the full CRUD + trigger surface", () => {
    // Automations self-management via ADE action is load-bearing — the /automations
    // IPC handlers and the CLI both depend on these exact names.
    const actions = ADE_ACTION_ALLOWLIST.automations ?? [];
    for (const name of [
      "list",
      "get",
      "saveRule",
      "deleteRule",
      "toggleRule",
      "triggerManually",
      "listRuns",
      "getRunDetail",
      "getIngressStatus",
      "startIngress",
      "refreshWebhookGatewayStatus",
      "setWebhookGatewayPublicUrl",
    ]) {
      expect(actions).toContain(name);
    }
    expect(isCtoOnlyAdeAction("automations", "setWebhookGatewayPublicUrl")).toBe(true);
    expect(isCtoOnlyAdeAction("automations", "refreshWebhookGatewayStatus")).toBe(false);
  });

  it("exposes computer-use backend status and artifact preview reads for runtime-backed proof flows", () => {
    const actions = ADE_ACTION_ALLOWLIST.computer_use_artifacts ?? [];
    expect(actions).toContain("getBackendStatus");
    expect(actions).toContain("readArtifactPreview");
    for (const action of [
      "deleteArtifacts",
      "listArtifacts",
      "listBrokenArtifacts",
      "pruneBrokenArtifacts",
      "readArtifactRange",
      "recoverArtifact",
    ]) {
      expect(isCtoOnlyAdeAction("computer_use_artifacts", action)).toBe(true);
    }
  });

  // The gate is evaluated per action, so a domain that is CTO-only "as a
  // domain" is only actually closed if every one of its methods is listed.
  // `cto_memory` states the restriction as a domain rule with named
  // exceptions, which is what makes the structure fail-closed.
  it("keeps cto_memory writes CTO-only and its reads open", () => {
    const actions = ADE_ACTION_ALLOWLIST.cto_memory ?? [];
    expect(actions).toContain("recordDiscovery");

    // A worker agent can hand a finding up...
    expect(isCtoOnlyAdeAction("cto_memory", "recordDiscovery")).toBe(false);

    // ...and can still READ, exactly as it could before this domain was
    // inverted. The snapshot is deliberately open and must stay open: the
    // notes are plain markdown under `<adeDir>/cto/` that every coding agent
    // can already open with a file read, so closing the action gate protects
    // nothing — it only breaks existing automation `ade-action` steps, silently.
    expect(isCtoOnlyAdeAction("cto_memory", "getSnapshot")).toBe(false);

    // The write paths are the ones that are actually operator state.
    expect(isCtoOnlyAdeAction("cto_memory", "updateNotes")).toBe(true);
    expect(isCtoOnlyAdeAction("cto_memory", "updateOpenWork")).toBe(true);

    // Undo and whole-file writes are the person's alone: the CTO writes through
    // its own tools, so every change it makes gets a Learned row and respects Undo.
    for (const action of ["undoLearned", "updateNotes", "writeSkill", "deleteSkill", "recallArchived"]) {
      expect(isAllowedAdeAction("cto_memory", action)).toBe(true);
      expect(isUserOnlyAdeAction("cto_memory", action)).toBe(true);
      expect(isAutomationAllowedAdeAction("cto_memory", action)).toBe(false);
    }
    expect(isUserOnlyAdeAction("cto_memory", "updateOpenWork")).toBe(false);
    expect(isUserOnlyAdeAction("cto_memory", "getSkill")).toBe(false);

    // Fail-closed: a method added to the domain later is CTO-only by default
    // rather than open by omission.
    expect(isCtoOnlyAdeAction("cto_memory", "someMethodAddedLater")).toBe(true);
  });

  it("keeps refreshing the CTO's context operator-only, and its reads open", () => {
    const actions = ADE_ACTION_ALLOWLIST.cto_state ?? [];
    expect(actions).toContain("refreshContext");

    // When the CTO starts over on a fresh provider thread is the operator's
    // call, not an agent's.
    expect(isCtoOnlyAdeAction("cto_state", "refreshContext")).toBe(true);

    // Everything else on this domain is a read the whole fleet depends on and
    // stays open.
    expect(isCtoOnlyAdeAction("cto_state", "getSnapshot")).toBe(false);
    expect(isCtoOnlyAdeAction("cto_state", "getAttention")).toBe(false);
    expect(isCtoOnlyAdeAction("cto_state", "updateIdentity")).toBe(false);
  });

  it("gives recordDiscovery an input contract so any provider can call it", () => {
    const contract = getAdeActionInputContract("cto_memory", "recordDiscovery");
    expect(contract?.description).toContain("CTO");
    expect(contract?.input).toContain("fact: string");
    expect(contract?.input).toContain("tags");
    expect(contract?.example).toContain("cto_memory.recordDiscovery");
  });

  // Drafts stopped being CTO-only when they became the store behind scheduled
  // send: an agent arming a send on the user's behalf is the point of the
  // feature. The consequence is recorded in actionPolicy.ts — an agent can
  // read unsent drafts — so this asserts the new boundary rather than the old.
  it("exposes drafts to agents as well as connected desktops", () => {
    const actions = ADE_ACTION_ALLOWLIST.chat ?? [];
    expect(actions).toEqual(expect.arrayContaining([
      "listDrafts",
      "createDraft",
      "updateDraft",
      "deleteDraft",
      "claimDraft",
    ]));
    expect(isCtoOnlyAdeAction("chat", "listDrafts")).toBe(false);
    expect(isCtoOnlyAdeAction("chat", "createDraft")).toBe(false);
    expect(isCtoOnlyAdeAction("chat", "deleteDraft")).toBe(false);
    // The post-update resume arm is a different matter: it is machine-wide and
    // spends a real turn on every chat the desktop names, so it stays CTO-only.
    expect(isCtoOnlyAdeAction("chat", "armUpdateResume")).toBe(true);
  });
});

/**
 * Every ADE domain the CTO's curated tools cover, and the exact actions the
 * action bus must expose for that coverage to be real.
 *
 * This table is the gate. A future tool over a new action has to add a row
 * here, and the row fails until the action has BOTH an allowlist entry and an
 * input contract — which is what stops someone shipping a tool the bus refuses,
 * or an action with no documented shape.
 */
const CTO_DOMAIN_COVERAGE: ReadonlyArray<{
  domain: AdeActionDomain;
  actions: readonly string[];
  /** Why the CTO reaches this domain at all. */
  why: string;
}> = [
  { domain: "automation_planner", why: "plan / simulate / save automations from plain English", actions: ["parseNaturalLanguage", "validateDraft", "simulate", "saveDraft"] },
  { domain: "automations", why: "read, fire, enable, and delete rules", actions: ["list", "get", "saveRule", "deleteRule", "toggleRule", "triggerManually", "listRuns"] },
  { domain: "chat", why: "handoff, scheduled work, and Codex voice controls", actions: ["handoffSession", "createScheduledWork", "listScheduledWork", "getScheduledWorkState", "cancelScheduledWork", "setScheduledWorkPaused", "startCodexRealtime", "stopCodexRealtime", "getCodexRealtimeState"] },
  // `ingest` is deliberately absent: it is not on the action bus at all.
  // The CTO's `captureProof` tool reaches the broker in-process, and the only
  // other writer is the `ingest_computer_use_artifacts` RPC tool, which owns
  // the owner-claim and caller-root validation. See `registry.test.ts`.
  { domain: "computer_use_artifacts", why: "proof list and review", actions: ["listArtifacts", "readArtifactPreview", "updateArtifactReview"] },
  { domain: "search", why: "project-wide universal search", actions: ["query", "indexStatus"] },
  { domain: "usage", why: "token, cost, rate-limit, and per-turn ledger reads", actions: ["getAdeUsageStats", "getUsageSnapshot", "getTurnUsageSummary"] },
  { domain: "budget", why: "spend caps and cumulative usage reads", actions: ["getConfig", "getCumulativeUsage", "checkBudget"] },
  { domain: "project_config", why: "read the project's effective ADE config", actions: ["get"] },
  { domain: "project_secret", why: "secret NAMES only", actions: ["list"] },
  { domain: "ios_simulator", why: "simulator reads", actions: ["getStatus", "listDevices", "listLaunchTargets", "getScreenSnapshot"] },
  { domain: "app_control", why: "desktop app-control reads", actions: ["getStatus", "listTargets", "getSnapshot"] },
  { domain: "built_in_browser", why: "browser reads", actions: ["getStatus", "listSessions", "getTrace"] },
];

const ROWS = CTO_DOMAIN_COVERAGE.flatMap(({ domain, actions, why }) =>
  actions.map((action) => ({ domain, action, why })));

describe("CTO domain coverage over the ADE action bus", () => {
  it.each(ROWS)("$domain.$action is allowlisted ($why)", ({ domain, action }) => {
    expect(isAllowedAdeAction(domain, action)).toBe(true);
  });

  it.each(ROWS)("$domain.$action has an input contract ($why)", ({ domain, action }) => {
    const contract = getAdeActionInputContract(domain, action);
    expect(contract, `${domain}.${action} needs an entry in ADE_ACTION_INPUT_CONTRACTS`).toBeDefined();
    expect(contract?.description?.length ?? 0).toBeGreaterThan(10);
    expect(contract?.input?.length ?? 0).toBeGreaterThan(0);
  });

  // ── CTO-only decisions ────────────────────────────────────────────────────

  it("keeps the new read surfaces open to agents, as decided", () => {
    // Recorded decisions, not accidents — see the comment block above
    // ADE_ACTION_CTO_ONLY. If one of these ever needs to become CTO-only, the
    // reason has to beat "automations.saveRule already carries the same power".
    for (const [domain, action] of [
      ["automation_planner", "saveDraft"],
      ["search", "query"],
      ["ios_simulator", "listDevices"],
      ["app_control", "listTargets"],
      ["built_in_browser", "getStatus"],
      ["project_config", "get"],
      ["project_secret", "list"],
    ] as Array<[AdeActionDomain, string]>) {
      expect(isCtoOnlyAdeAction(domain, action), `${domain}.${action}`).toBe(false);
    }
  });

  it("leaves the privileged neighbours of those surfaces CTO-only", () => {
    for (const [domain, action] of [
      ["search", "rebuildIndex"],
      ["budget", "updateConfig"],
      ["usage", "forceRefresh"],
      ["computer_use_artifacts", "deleteArtifacts"],
      ["chat", "startCodexRealtime"],
      ["chat", "stopCodexRealtime"],
      ["chat", "getCodexRealtimeState"],
      ["ai", "museSettings"],
      ["ai", "museSettingsClose"],
      ["ai", "antigravitySignInStart"],
      ["ai", "antigravitySignInComplete"],
      ["ai", "antigravitySignInCancel"],
    ] as Array<[AdeActionDomain, string]>) {
      expect(isCtoOnlyAdeAction(domain, action), `${domain}.${action}`).toBe(true);
    }
  });

  it("does not widen or re-tighten the cto_memory inversion", () => {
    // The inversion is fail-closed: everything CTO-only EXCEPT these two,
    // and the polarity is carried by the rule itself rather than by which of
    // two tables the domain happened to be listed in.
    expect(ADE_ACTION_CTO_ONLY.cto_memory)
      .toEqual({ allExcept: ["recordDiscovery", "getSnapshot"] });
    expect(isCtoOnlyAdeAction("cto_memory", "updateNotes")).toBe(true);
    expect(isCtoOnlyAdeAction("cto_memory", "recordDiscovery")).toBe(false);
  });

  it("reads both polarities from the one table", () => {
    // `only` domains gate exactly what they name...
    expect(ADE_ACTION_CTO_ONLY.search).toEqual({ only: ["rebuildIndex"] });
    expect(isCtoOnlyAdeAction("search", "rebuildIndex")).toBe(true);
    expect(isCtoOnlyAdeAction("search", "query")).toBe(false);
    // ...and a domain with no rule at all gates nothing.
    expect(ADE_ACTION_CTO_ONLY.git).toBeUndefined();
    expect(isCtoOnlyAdeAction("git", "commit")).toBe(false);
  });

  it("keeps a cto_memory method added later CTO-only by omission", () => {
    // The whole point of `allExcept`: no edit to this file is needed for a new
    // method to be closed, and no edit to another one can silently open it.
    expect(isCtoOnlyAdeAction("cto_memory", "someMethodAddedLater")).toBe(true);
  });
});
