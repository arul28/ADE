import { describe, expect, it, vi } from "vitest";
import type { CloudAccountState, CloudAgentAlwaysAllowRule, CloudAgentLimits } from "../../../shared/adeCloud";
import { CLOUD_LANE_APPROVAL_METADATA_KEY, type CloudLaneApprovalCardMetadata } from "../../../shared/cloudLaneApprovalCard";
import { cloudCatalog } from "../../../../../account-directory/src/cloud/plans";
import type { PermissionLevel } from "../../../shared/permissionLadder";
import { CLOUD_MAC_NAME } from "../../../shared/cloudMac";
import { buildCloudAgentActionsBundle, type CloudAgentActionDeps, type CloudApproval, type CloudCallerIdentity } from "./cloudAgentActions";

/**
 * Who may let an agent spend the account's hours or delete a machine. The person
 * decides; an unattended agent gets ADE's answer from the person's limits:
 * within them yes, past them (a bigger size, the day's count) no, deleting a
 * machine it didn't make no, and no while ADE can't read the account's hours.
 * A computer that is no new lane's (a make, a copy, a move) is the person's
 * alone: an agent asks on a card, and with nobody to ask the answer is no.
 */
/** The DAEX Cloud Mac offer, as the catalog sends it. */
const MAC_OFFER = {
  label: "Mac", cpu: 6, memoryGb: 8, driveGb: 20, creditMilliPerMinute: 500, stopAfterIdleMinutes: 5,
  startSeconds: { min: 20, max: 60 }, summary: "A macOS computer.", keeps: "Only its drive is kept.", providers: [],
};

describe("ADE Cloud agent actions: approvals", () => {
  function setup(options: {
    level?: PermissionLevel | null;
    automation?: boolean;
    madeBy?: string;
    answer?: "yes" | "no" | "alternative" | "always_agent" | "always_project" | "always_all";
    /** Whether the person clicked the card (`byPerson: true` by default in tests when answering always-allow). */
    byPerson?: boolean;
    /** Saved always-allow rules in the account's limits. */
    alwaysAllow?: CloudAgentAlwaysAllowRule[];
    /** Caller identity resolver (e.g. a scout with a canonical botId). */
    callerIdentity?: (chatSessionId: string) => CloudCallerIdentity | null;
    unattendedSpend?: boolean;
    madeToday?: number;
    spendUnreadable?: boolean;
    /** A lane launch this brain holds, already in this phase. */
    launchPhase?: "failed" | "running";
    /** The size that launch was started with. */
    savedSize?: string;
    /** How that size was chosen. */
    savedChoice?: "default" | "picked";
    maxShape?: string;
    /** The person's limits can't be read (the account vault doesn't answer). */
    limitsUnreadable?: boolean;
    /** The catalog offers the DAEX Cloud Mac (`catalog.mac`). */
    macOffered?: boolean;
    /** That launch was started on a Mac. */
    savedOs?: "mac";
    /** The person let unattended agents start a Mac ("May they start a Mac?"). */
    allowMacStart?: boolean;
    machinesPerDay?: number;
    /** Only the first read of the limits answers. */
    limitsReadOnce?: boolean;
    /** Override the test box's state, OS or shape (for wake tests). */
    boxState?: "asleep" | "running" | "starting" | "stopped";
    boxOs?: "linux" | "mac";
    boxShape?: string;
  } = {}) {
    const ran: string[] = [];
    const cards: string[] = [];
    const cardBodies: string[] = [];
    const cardRequests: Array<{ title: string; body: string; providerMetadata?: Record<string, unknown>; questions?: Array<{ options?: Array<{ label: string; value?: string; recommended?: boolean }> }> }> = [];
    const notices: string[] = [];
    let limitsReads = 0;
    /** Lane work checks: each may wake an asleep computer, which uses hours. */
    const checks: string[] = [];
    const starts: Array<{ args: { cloud?: unknown } }> = [];
    let limits: CloudAgentLimits = {
      unattendedSpend: options.unattendedSpend ?? true,
      machinesPerDay: options.machinesPerDay ?? 3,
      maxShape: (options.maxShape ?? "4x16") as CloudAgentLimits["maxShape"],
      ...(options.allowMacStart !== undefined ? { allowMacStart: options.allowMacStart } : {}),
      ...(options.alwaysAllow !== undefined ? { alwaysAllow: options.alwaysAllow } : {}),
    };
    const box = {
      instanceId: "inst_1",
      name: "lane box",
      machineKey: "mk_1",
      type: "box",
      shapeId: options.boxShape ?? "4x8",
      hoursRate: 1,
      state: options.boxState ?? "asleep",
      ...(options.boxOs ? { os: options.boxOs } : {}),
      lane: { laneId: "lane_1", laneName: "Fix login", projectOrigin: "github.com/acme/widgets" },
    };
    const accountState = options.macOffered
      ? { hours: { state: "none" }, catalog: { ...cloudCatalog({ pro: false, max: false }), mac: MAC_OFFER } }
      : { hours: { state: "none" } };
    const deps = {
      machines: {
        list: async () => ({ state: "ok", machines: [box], account: options.spendUnreadable ? null : accountState }),
        account: async () => {
          if (options.spendUnreadable) throw new Error("ADE Cloud account read timed out");
          return accountState as unknown as CloudAccountState;
        },
        run: async (action: { action: string }) => {
          ran.push(action.action);
          return { ok: true };
        },
        instanceMetadata: async () => (options.madeBy ? { ade_made_by_chat: options.madeBy } : {}),
        recentInstances: () => [],
        agentMadeToday: async () => options.madeToday ?? 0,
      },
      limits: {
        read: async () => {
          limitsReads += 1;
          if (options.limitsUnreadable || (options.limitsReadOnce && limitsReads > 1)) throw new Error("account vault timed out");
          return limits;
        },
        write: async (next: CloudAgentLimits) => {
          limits = next;
          ran.push("limits");
          return next;
        },
      },
      desktop: () => ({
        create: async () => {
          ran.push("create");
          return { instanceId: "inst_new" };
        },
        copy: async () => {
          ran.push("copy");
          return { instanceId: "inst_new" };
        },
        move: async () => {
          ran.push("move");
          return { instanceId: "inst_new" };
        },
      }),
      laneLaunch: () => ({
        status: async (launchId: string) => (options.launchPhase
          ? { launch: { launchId, kind: "chat", phase: options.launchPhase, cloud: { handedOff: false, sizeId: options.savedSize ?? "small", sizeChoice: options.savedChoice, ...(options.savedOs ? { os: options.savedOs } : {}) } }, madeByChat: "chat_1" }
          : null),
        start: async (input: { args: { cloud?: unknown } }) => {
          starts.push(input);
          ran.push("lane_launch");
          return { status: { launch: { phase: "running" } }, created: !options.launchPhase };
        },
      }),
      // The computer's grower: an 8 GB disk growing to 16 GB.
      diskGrow: () => ({
        growToFit: async () => ({ state: "growing", fromGb: 8, toGb: 16, message: "growing" }),
      }),
      // A lane's account side: its computer, its work (all on GitHub), its delete and its free.
      lanes: {
        account: () => ({
          readInstance: async () => ({ id: "inst_1", metadata: options.madeBy ? { ade_made_by_chat: options.madeBy } : {} }),
          workState: async ({ instanceId }: { instanceId: string }) => {
            checks.push(instanceId);
            return { unpushed: false, unpushedLanes: [], message: null };
          },
          deleteLane: async () => {
            ran.push("lane_delete");
            return { ok: true, message: "Deleted.", chatsKept: false };
          },
          freeLane: async () => {
            ran.push("lane_free");
            return { ok: true, message: "Kept for later.", lane: null };
          },
          lanesWithoutComputer: async () => [],
        }),
        client: async () => ({ listSavedChats: async () => ({ chats: [], nextCursor: null }) }),
        api: () => null,
      },
      approvals: {
        requestChatInput: async (card: { title: string; body: string; providerMetadata?: Record<string, unknown>; questions?: Array<{ options?: Array<{ label: string; value?: string; recommended?: boolean }> }> }) => {
          cards.push(card.title);
          cardBodies.push(card.body);
          cardRequests.push(card);
          return {
            decision: "accept",
            answers: { decision: [options.answer ?? "no"] },
            ...(options.byPerson === false ? {} : { byPerson: true }),
          };
        },
        permissionLevel: () => options.level ?? null,
        callerIdentity: async (chatSessionId: string) => options.callerIdentity?.(chatSessionId) ?? { kind: "chat", id: chatSessionId, label: "Fix login chat" },
        isAutomationRun: async () => options.automation ?? false,
        notice: (_chatSessionId: string, message: string) => {
          notices.push(message);
        },
      },
    } as unknown as CloudAgentActionDeps;
    const bundle = buildCloudAgentActionsBundle(deps);
    return { actions: bundle.actions, approvePhoneStart: bundle.approvePhoneStart, deps, ran, cards, cardBodies, cardRequests, notices, starts, checks, getLimits: () => limits };
  }

  const person: CloudApproval = { by: "person" };
  const agent: CloudApproval = { by: "agent", chatSessionId: "chat_1" };
  const shell: CloudApproval = { by: "agent", chatSessionId: null };
  const macLaunchArgs = {
    originUrl: "https://github.com/acme/widgets.git",
    launch: { launchId: "4c7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10", kind: "lane", laneName: "Fix login", cloud: { os: "mac" } },
  };
  const laneLaunchArgs = {
    originUrl: "https://github.com/acme/widgets.git",
    launch: { launchId: "0b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10", kind: "lane", laneName: "Fix login", cloud: { sizeId: "small" } },
  };

  it.each([
    // A size change, a delete of a machine this chat didn't make and looser limits are the person's alone: a full-auto chat
    // asks them on a card; an automation run or an ADE MCP app has nobody to ask, so it is refused with no card.
    ["a full-auto chat asks the person on a card to change a computer's size", agent, { level: "full-auto" }, "resize", { machine: "lane box", shape: "4x8" }, null, 1],
    ["an automation run may not change a computer's size", { by: "agent", chatSessionId: null, automation: true }, {}, "resize", { machine: "lane box", shape: "4x8" }, null, 0],
    ["an app on ADE MCP may not change a computer's size", { by: "agent", chatSessionId: null, viaAdeMcp: true }, {}, "resize", { machine: "lane box", shape: "4x8" }, null, 0],
    ["a full-auto chat asks the person on a card to delete a machine it didn't make", agent, { level: "full-auto", madeBy: "chat_other" }, "delete", { machine: "inst_1" }, null, 1],
    ["the person's yes on that card deletes it", agent, { level: "full-auto", madeBy: "chat_other", answer: "yes" }, "delete", { machine: "inst_1" }, "delete", 1],
    ["an automation run may not delete a machine it didn't make", { by: "agent", chatSessionId: null, automation: true }, { madeBy: "chat_other" }, "delete", { machine: "inst_1" }, null, 0],
    ["a full-auto agent deletes the machine its chat made", agent, { level: "full-auto", madeBy: "chat_1" }, "delete", { machine: "inst_1" }, "delete", 0],
    ["plan mode changes nothing", agent, { level: "plan" }, "resize", { machine: "lane box", shape: "4x8" }, null, 0],
    ["a shell with no chat is refused", shell, {}, "delete", { machine: "inst_1" }, null, 0],
    ["an attended agent asks, and no stops it", agent, { level: "ask", answer: "no" }, "delete", { machine: "inst_1" }, null, 1],
    ["an attended agent asks, and yes runs it", agent, { level: "ask", answer: "yes" }, "resize", { machine: "lane box", shape: "4x8" }, "resize", 1],
    // What the person lets unattended agents spend (balanced: 3 a day, up to 4x16).
    ["with unattended spending off, a full-auto chat's resize still goes to the person", agent, { level: "full-auto", unattendedSpend: false }, "resize", { machine: "lane box", shape: "4x8" }, null, 1],
    ["a size over the agents' limit, in a full-auto chat, goes to the person", agent, { level: "full-auto", answer: "yes" }, "resize", { machine: "lane box", shape: "4x32" }, "resize", 1],
    // Agents start lanes and never make a computer alone: a make, a copy or a move asks the person on a card, a
    // full-auto chat too, and with nobody to ask (an automation run, an ADE MCP app, no chat) the answer is no.
    ["a full-auto chat asks the person on a card to make a computer, within the day's limit too", agent, { level: "full-auto", madeToday: 0 }, "create", { kind: "box", shape: "2x4" }, null, 1],
    ["the person's yes on that card makes it", agent, { level: "full-auto", answer: "yes" }, "create", { kind: "vm", shape: "4x8" }, "create", 1],
    ["an automation run makes no computer, within the limits too", agent, { automation: true, madeToday: 0 }, "create", { kind: "box", shape: "2x4" }, null, 0],
    ["an app on ADE MCP makes no computer", { by: "agent", chatSessionId: null, viaAdeMcp: true }, {}, "create", { kind: "vm", shape: "4x8" }, null, 0],
    ["a shell with no chat makes no computer", shell, {}, "create", { kind: "box", shape: "2x4" }, null, 0],
    ["a full-auto chat asks the person on a card to copy a computer", agent, { level: "full-auto" }, "copy", { machine: "lane box" }, null, 1],
    ["an automation run copies no computer", agent, { automation: true }, "copy", { machine: "lane box" }, null, 0],
    ["a full-auto chat asks the person on a card to move even a computer its chat made", agent, { level: "full-auto", madeBy: "chat_1" }, "move", { machine: "lane box", to: "vm" }, null, 1],
    ["an automation run moves no computer, even one its chat made", agent, { automation: true, madeBy: "chat_1" }, "move", { machine: "lane box", to: "vm" }, null, 0],
    ["an attended agent asks even past the limits", agent, { level: "ask", answer: "yes", madeToday: 9 }, "create", { kind: "vm", shape: "4x32" }, "create", 1],
    ["the person makes a computer with no card", person, {}, "create", { kind: "vm", shape: "4x8" }, "create", 0],
    // A month ADE can't read counts as over the cap for whoever nobody watches; a person still decides.
    ["with an unreadable month, an automation run resizes nothing", agent, { automation: true, spendUnreadable: true }, "resize", { machine: "lane box", shape: "4x8" }, null, 0],
    ["with an unreadable month, an attended agent asks, and yes runs it", agent, { level: "ask", answer: "yes", spendUnreadable: true }, "create", { kind: "box", shape: "2x4" }, "create", 1],
    ["with an unreadable month, the person makes a machine", person, { spendUnreadable: true }, "create", { kind: "box", shape: "2x4" }, "create", 0],
    // The same launch id again on a failed launch makes it a new computer: the gates of a first start, now.
    // A full-auto chat with a person there falls back to the approval card when a limit blocks it; automations decline with no card.
    ["with unattended spending off, a full-auto chat's retry asks on a card", agent, { level: "full-auto", unattendedSpend: false, launchPhase: "failed" }, "lane_launch", laneLaunchArgs, null, 1],
    ["with unattended spending off, an automation's retry declines with no card", { by: "agent", chatSessionId: null, automation: true }, { unattendedSpend: false, launchPhase: "failed" }, "lane_launch", laneLaunchArgs, null, 0],
    ["at the day's limit, a full-auto chat's retry asks on a card", agent, { level: "full-auto", madeToday: 3, launchPhase: "failed" }, "lane_launch", laneLaunchArgs, null, 1],
    ["at the day's limit, an automation's retry declines with no card", { by: "agent", chatSessionId: null, automation: true }, { madeToday: 3, launchPhase: "failed" }, "lane_launch", laneLaunchArgs, null, 0],
    ["within the limits, a full-auto agent's retry of a failed launch goes on", agent, { level: "full-auto", launchPhase: "failed" }, "lane_launch", laneLaunchArgs, "lane_launch", 0],
    ["a full-auto chat's retry past maxShape asks on a card at the saved size", agent, { level: "full-auto", launchPhase: "failed", savedSize: "xlarge", maxShape: "2x4" }, "lane_launch", laneLaunchArgs, null, 1],
    ["an automation's retry past maxShape declines with no card", { by: "agent", chatSessionId: null, automation: true }, { launchPhase: "failed", savedSize: "xlarge", maxShape: "2x4" }, "lane_launch", laneLaunchArgs, null, 0],
    ["a retry needs no first message: the launch has its own", person, { launchPhase: "failed" }, "lane_launch", { ...laneLaunchArgs, launch: { launchId: laneLaunchArgs.launch.launchId, kind: "chat" } }, "lane_launch", 0],
    ["a launch still running is only read again, asking nothing", agent, { level: "full-auto", unattendedSpend: false, launchPhase: "running" }, "lane_launch", laneLaunchArgs, "lane_launch", 0],
    ["a full-auto chat asks the person on a card to loosen the limits", agent, { level: "full-auto" }, "set_limits", { preset: "hands_off" }, null, 1],
    ["an automation run may not loosen the limits", { by: "agent", chatSessionId: null, automation: true }, {}, "set_limits", { preset: "hands_off" }, null, 0],
    ["any agent may tighten the limits", agent, { level: "full-auto" }, "set_limits", { preset: "ask" }, "limits", 0],
    // Deleting a lane (`ade cloud lanes delete`): a delete like any other. One card offers Delete lane, Keep for later and Cancel.
    ["a full-auto chat asks the person on a card to delete a lane whose computer it didn't make", agent, { level: "full-auto", madeBy: "chat_other" }, "lane_delete", { lane: "Fix login" }, null, 1],
    ["the person's Keep for later on that card frees the computer and deletes nothing", agent, { level: "ask", answer: "alternative" }, "lane_delete", { lane: "Fix login" }, "lane_free", 1],
    ["a full-auto agent asks the person even for a lane whose computer its chat made (its saved chats go too)", agent, { level: "full-auto", madeBy: "chat_1" }, "lane_delete", { lane: "Fix login" }, null, 1],
    ["an automation run may not delete a lane whose computer it didn't make", { by: "agent", chatSessionId: null, automation: true }, { madeBy: "chat_other" }, "lane_delete", { lane: "Fix login" }, null, 0],
    ["a shell with no chat may not delete a lane", shell, {}, "lane_delete", { lane: "Fix login" }, null, 0],
    // A DAEX Cloud Mac uses credits by the minute: only the person's yes starts one, so a full-auto chat asks on a
    // card within the limits too (nobody-to-ask callers are refused like any new computer). A failed Mac launch starts again as a Mac.
    ["a full-auto chat asks the person on a card to start a Mac, within the limits too", agent, { level: "full-auto", macOffered: true }, "lane_launch", macLaunchArgs, null, 1],
    ["the person's yes on that card starts the Mac", agent, { level: "full-auto", macOffered: true, answer: "yes" }, "lane_launch", macLaunchArgs, "lane_launch", 1],
    ["a full-auto agent's retry of a failed Mac launch asks the person again", agent, { level: "full-auto", macOffered: true, launchPhase: "failed", savedOs: "mac" }, "lane_launch", laneLaunchArgs, null, 1],
    // "May they start a Mac?" off (every preset): an automation run starts no Mac. On, with unattended spending on too,
    // a full-auto chat or an automation run starts one with no card, within the day's limit; anything less asks or refuses.
    ["with Mac starts off, an automation run starts no Mac", agent, { automation: true, macOffered: true, allowMacStart: false }, "lane_launch", macLaunchArgs, null, 0],
    ["with Mac starts on, a full-auto chat starts a Mac with no card", agent, { level: "full-auto", macOffered: true, allowMacStart: true }, "lane_launch", macLaunchArgs, "lane_launch", 0],
    ["with Mac starts on, an automation run starts a Mac with no card", agent, { automation: true, macOffered: true, allowMacStart: true }, "lane_launch", macLaunchArgs, "lane_launch", 0],
    ["with Mac starts on but unattended spending off, a full-auto chat still asks on a card", agent, { level: "full-auto", macOffered: true, allowMacStart: true, unattendedSpend: false }, "lane_launch", macLaunchArgs, null, 1],
    ["with Mac starts on but the limits unreadable, a full-auto chat still asks on a card", agent, { level: "full-auto", macOffered: true, allowMacStart: true, limitsUnreadable: true }, "lane_launch", macLaunchArgs, null, 1],
    ["with Mac starts on, at the day's limit an automation run starts no Mac", agent, { automation: true, macOffered: true, allowMacStart: true, madeToday: 3 }, "lane_launch", macLaunchArgs, null, 0],
  ] as const)("%s", async (_label, approval, options, verb, args, expectedRun, expectedCards) => {
    const { actions, ran, cards, checks } = setup(options);
    const call = (actions as unknown as Record<string, (args: unknown) => Promise<unknown>>)[verb]!({ ...args, approval });
    if (expectedRun) {
      await expect(call).resolves.toBeTruthy();
      expect(ran).toEqual([expectedRun]);
    } else {
      await expect(call).rejects.toMatchObject({ code: "cloud_declined" });
      expect(ran).toEqual([]);
    }
    expect(cards).toHaveLength(expectedCards);
    // A lane's work check runs only for the card a person reads: never for a caller ADE refuses or answers alone.
    expect(checks).toHaveLength(verb === "lane_delete" ? expectedCards : 0);
  });

  // A full-auto agent's retry of a default Small: the limits as they are now decide whether setup may move it up.
  it.each<[string, string, boolean, string]>([
    ["limits that allow Medium leave the saved choice", "4x16", false, "2031-03-01T12:00:00Z"],
    ["limits lowered to Small since the first start hold it there", "2x4", true, "2031-03-02T12:00:00Z"],
  ])("a full-auto agent's retry of a default Small: %s", async (_label, maxShape, capped, day) => {
    // A day of its own: the count of computers agents made today lives for the whole process.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(day));
    try {
      const { actions, starts } = setup({ level: "full-auto", launchPhase: "failed", savedChoice: "default", maxShape });

      await actions.lane_launch!({ ...laneLaunchArgs, approval: agent } as never);

      expect(starts).toHaveLength(1);
      const choice = (starts[0]!.args.cloud as { sizeChoice?: string }).sizeChoice;
      if (capped) expect(choice).toBe("capped");
      else expect(choice).not.toBe("capped");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a Mac started alone is held to the daily limit of the read that allowed it, when no later read answers", async () => {
    // A day of its own: the count of computers agents made today lives for the whole process.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2031-03-04T12:00:00Z"));
    try {
      const { actions, ran } = setup({ automation: true, macOffered: true, allowMacStart: true, unattendedSpend: true, machinesPerDay: 0, limitsReadOnce: true });

      await expect(actions.lane_launch!({ ...macLaunchArgs, approval: agent } as never)).rejects.toMatchObject({ code: "cloud_declined" });

      expect(ran).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("with unattended spending off, the card to let agents start Macs names what the yes saves", async () => {
    const { actions, ran, cardBodies } = setup({ level: "ask", answer: "yes", unattendedSpend: false });

    await actions.set_limits!({ allowMacStart: true, approval: agent } as never);

    expect(cardBodies).toEqual([expect.stringContaining(CLOUD_MAC_NAME)]);
    expect(ran).toEqual(["limits"]);
  });

  // Only the start that names a Mac makes one: a launch without `os` goes to Linux, whatever the person saved.
  it.each([
    ["a launch that names a Mac starts a Mac", macLaunchArgs, "mac"],
    ["a launch without os starts Linux", laneLaunchArgs, undefined],
  ] as const)("%s", async (_label, args, os) => {
    const { actions, starts } = setup({ macOffered: true });

    await actions.lane_launch!({ ...args, approval: person } as never);

    expect(starts).toHaveLength(1);
    expect((starts[0]!.args.cloud as { os?: string }).os).toBe(os);
  });

  // Nobody watches a cloud lane an agent starts: its chat must not stop at a prompt its starter never had.
  // A level the starter named stays, and a starter that asks first gives nothing more.
  it.each([
    ["a full-auto chat's cloud chat runs at full auto", "full-auto", {}, { permissionMode: "full-auto", claudePermissionMode: "bypassPermissions" }],
    ["an Auto chat's cloud chat runs on Auto", "auto", {}, { permissionMode: "auto", claudePermissionMode: "auto" }],
    ["the access it names stays", "full-auto", { permissionMode: "plan" }, { permissionMode: "plan", claudePermissionMode: undefined }],
    ["a chat that asks first gives no more than the default", "ask", {}, { permissionMode: undefined, claudePermissionMode: undefined }],
  ] as const)("%s", async (_label, level, named, expected) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2031-03-03T12:00:00Z"));
    try {
      const { actions, starts } = setup({ level, answer: "yes" });
      const launch = {
        ...laneLaunchArgs.launch,
        kind: "chat",
        prompt: "Fix it",
        chat: { create: { provider: "claude", model: "claude-opus-5-5", ...named }, message: { text: "Fix it" } },
      };

      await actions.lane_launch!({ ...laneLaunchArgs, launch, approval: agent } as never);

      const { create } = (starts[0]!.args as unknown as { chat: { create: Record<string, unknown> } }).chat;
      expect({ permissionMode: create.permissionMode, claudePermissionMode: create.claudePermissionMode }).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it("parallel new lanes by full-auto agents stay within the day's limit, counted on top of the account's", async () => {
    // Two made today on another machine, a limit of three: one more, not three.
    const { actions, ran } = setup({ level: "full-auto", madeToday: 2 });
    const launchIds = ["1b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10", "2b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10", "3b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10"];
    const results = await Promise.allSettled(
      launchIds.map((launchId) => actions.lane_launch!({ ...laneLaunchArgs, launch: { ...laneLaunchArgs.launch, launchId }, approval: agent } as never)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(2);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "cloud_declined" });
    }
    expect(ran).toEqual(["lane_launch"]);
  });

  describe("always-allow options on cloud lane approval cards", () => {
    it("offers one-time start plus 3 always-allow choices, saves chat rule on person click, and skips the card on the next start", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2031-04-01T12:00:00Z"));
      try {
        const { actions, cards, cardRequests, getLimits } = setup({ level: "ask", answer: "always_agent", macOffered: true });

        await actions.lane_launch!({ ...laneLaunchArgs, approval: agent } as never);
        expect(cards).toHaveLength(1);
        const meta = cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
        expect(meta.os).toBe("linux");
        expect(meta.confirmLabel).toBe("Start it");
        expect(meta.alwaysAllowOptions.map((o) => o.value)).toEqual(["always_agent", "always_project", "always_all"]);
        expect(meta.alwaysAllowNote).toContain("Linux lanes only");
        // Backwards-compatible options stay on questions[0] with one-time yes recommended.
        expect(cardRequests[0]!.questions?.[0]?.options?.[0]).toMatchObject({ value: "yes", recommended: true });
        expect(getLimits().alwaysAllow).toEqual([
          expect.objectContaining({ id: "chat:linux:chat_1", scope: "chat", os: "linux", target: "chat_1" }),
        ]);

        // Next start in the same chat goes through with NO card.
        await actions.lane_launch!({
          ...laneLaunchArgs,
          launch: { ...laneLaunchArgs.launch, launchId: "2b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10" },
          approval: agent,
        } as never);
        expect(cards).toHaveLength(1);

        // A child or other chat does NOT inherit chat_1's "this chat" grant.
        await expect(actions.lane_launch!({
          ...laneLaunchArgs,
          launch: { ...laneLaunchArgs.launch, launchId: "3b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10" },
          approval: { by: "agent", chatSessionId: "child_chat_2" },
        } as never)).resolves.toBeTruthy();
        expect(cards).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("for a scout, always_agent saves canonical botId so the scout skips the card on another chat/machine", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2031-04-02T12:00:00Z"));
      try {
        const { actions, cards, getLimits } = setup({
          level: "ask",
          answer: "always_agent",
          callerIdentity: () => ({ kind: "scout", id: "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa", label: "Ops Scout" }),
        });

        await actions.lane_launch!({ ...laneLaunchArgs, approval: { by: "agent", chatSessionId: "scout_chat_mac1" } } as never);
        expect(cards).toHaveLength(1);
        expect(getLimits().alwaysAllow).toEqual([
          expect.objectContaining({ id: "scout:linux:bot_aaaaaaaaaaaaaaaaaaaaaaaaaa", scope: "scout", os: "linux", label: "Ops Scout" }),
        ]);

        // Same scout on another machine (different chatSessionId, same canonical botId) skips the card.
        await actions.lane_launch!({
          ...laneLaunchArgs,
          launch: { ...laneLaunchArgs.launch, launchId: "4b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10" },
          approval: { by: "agent", chatSessionId: "scout_chat_mac2" },
        } as never);
        expect(cards).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("always_project matches by normalized repository across different remote URL spellings and excludes other repos", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2031-04-03T12:00:00Z"));
      try {
        const { actions, cards } = setup({
          level: "ask",
          answer: "no",
          alwaysAllow: [{ id: "project:linux:github.com/acme/widgets", scope: "project", os: "linux", target: "github.com/acme/widgets", label: "acme/widgets", createdAt: 1 }],
        });

        // Different chat, SSH remote spelling of the same repo -> goes through with no card.
        await actions.lane_launch!({
          ...laneLaunchArgs,
          originUrl: "git@github.com:Acme/Widgets.git",
          approval: { by: "agent", chatSessionId: "chat_other" },
        } as never);
        expect(cards).toHaveLength(0);

        // Different repo -> asks on a card (and declines because answer is "no").
        await expect(actions.lane_launch!({
          ...laneLaunchArgs,
          originUrl: "https://github.com/acme/other-repo.git",
          launch: { ...laneLaunchArgs.launch, launchId: "5b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10" },
          approval: { by: "agent", chatSessionId: "chat_other" },
        } as never)).rejects.toMatchObject({ code: "cloud_declined" });
        expect(cards).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("Linux always_all never silently allows Mac starts, outside DAEX MCP apps, or deletes/resizes/bare computers", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2031-04-04T12:00:00Z"));
      try {
        const { actions, cards } = setup({
          level: "ask",
          answer: "no",
          macOffered: true,
          unattendedSpend: false,
          alwaysAllow: [{ id: "all:linux", scope: "all", os: "linux", target: null, label: null, createdAt: 1 }],
        });

        // Linux lane in normal chat -> goes through even with unattendedSpend off.
        await actions.lane_launch!({ ...laneLaunchArgs, approval: agent } as never);
        expect(cards).toHaveLength(0);

        // Mac lane -> STILL asks on a card!
        await expect(actions.lane_launch!({ ...macLaunchArgs, approval: agent } as never)).rejects.toMatchObject({ code: "cloud_declined" });
        expect(cards).toHaveLength(1);

        // Outside DAEX MCP app -> NOT covered by "all agents in DAEX" (unattendedSpend is off -> declined with no card).
        await expect(actions.lane_launch!({
          ...laneLaunchArgs,
          launch: { ...laneLaunchArgs.launch, launchId: "6b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10" },
          approval: { by: "agent", chatSessionId: null, viaAdeMcp: true },
        } as never)).rejects.toMatchObject({ code: "cloud_declined" });
        expect(cards).toHaveLength(1);

        // Bare computer create and resize -> STILL ask on a card.
        await expect(actions.create!({ kind: "box", shape: "2x4", approval: agent } as never)).rejects.toMatchObject({ code: "cloud_declined" });
        await expect(actions.resize!({ machine: "lane box", shape: "4x8", approval: agent } as never)).rejects.toMatchObject({ code: "cloud_declined" });
        expect(cards).toHaveLength(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it("Mac always-allow lets Mac lane starts go through with no card, and asks on a card when a limit blocks", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2031-04-05T12:00:00Z"));
      try {
        // Daily limit not hit -> Mac goes through with 0 cards.
        const ok = setup({
          level: "ask",
          macOffered: true,
          unattendedSpend: false,
          machinesPerDay: 3,
          madeToday: 0,
          alwaysAllow: [{ id: "all:mac", scope: "all", os: "mac", target: null, label: null, createdAt: 1 }],
        });
        await ok.actions.lane_launch!({ ...macLaunchArgs, approval: agent } as never);
        expect(ok.cards).toHaveLength(0);

        // Daily limit hit -> falls back to showing a card with limitNotice and no always-allow options!
        const blocked = setup({
          level: "ask",
          answer: "yes",
          macOffered: true,
          machinesPerDay: 2,
          madeToday: 2,
          alwaysAllow: [{ id: "all:mac", scope: "all", os: "mac", target: null, label: null, createdAt: 1 }],
        });
        await blocked.actions.lane_launch!({ ...macLaunchArgs, approval: agent } as never);
        expect(blocked.cards).toHaveLength(1);
        const meta = blocked.cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
        expect(meta.limitNotice).toContain("today's limit of 2");
        expect(meta.alwaysAllowOptions).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("when an always-allowed Linux start asks for a size larger than maxShape, it asks on a card instead of silently starting or failing", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2031-04-06T12:00:00Z"));
      try {
        const { actions, cards, cardRequests } = setup({
          level: "ask",
          answer: "yes",
          maxShape: "2x4",
          alwaysAllow: [{ id: "all:linux", scope: "all", os: "linux", target: null, label: null, createdAt: 1 }],
        });
        await actions.lane_launch!({
          ...laneLaunchArgs,
          launch: { ...laneLaunchArgs.launch, cloud: { sizeId: "xlarge" } },
          approval: agent,
        } as never);
        expect(cards).toHaveLength(1);
        const meta = cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
        expect(meta.limitNotice).toContain("auto-allow size limit");
        expect(meta.alwaysAllowOptions).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("refuses saving an always-allow rule without byPerson: true, and refuses non-person callers widening alwaysAllow via set_limits", async () => {
      const spoofed = setup({ level: "ask", answer: "always_all", byPerson: false });
      await expect(spoofed.actions.lane_launch!({ ...laneLaunchArgs, approval: agent } as never)).rejects.toMatchObject({ code: "cloud_declined" });
      expect(spoofed.getLimits().alwaysAllow ?? []).toEqual([]);

      const rule: CloudAgentAlwaysAllowRule = { id: "all:linux", scope: "all", os: "linux", target: null, label: null, createdAt: 1 };
      for (const caller of [
        agent,
        { by: "agent", chatSessionId: null, automation: true } as CloudApproval,
        { by: "agent", chatSessionId: null, viaAdeMcp: true } as CloudApproval,
        shell,
      ]) {
        const env = setup({ level: "full-auto" });
        await expect(env.actions.set_limits!({ alwaysAllow: [rule], approval: caller } as never)).rejects.toMatchObject({ code: "cloud_declined" });
        expect(env.getLimits().alwaysAllow ?? []).toEqual([]);
      }

      // Tightening (removing an existing rule) is allowed, and person callers can save.
      const tighten = setup({ level: "full-auto", alwaysAllow: [rule] });
      await expect(tighten.actions.set_limits!({ alwaysAllow: [], approval: agent } as never)).resolves.toMatchObject({ alwaysAllow: [] });
    });

    it("DAEX Cloud iPhone asks in a normal chat with its own iphone kind (separate from Linux and Mac), and respects daily limits", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2031-04-02T12:00:00Z"));
      try {
        // Having both Linux and Mac always-allow rules does NOT bypass the Cloud iPhone card.
        const { approvePhoneStart, cards, cardRequests, getLimits } = setup({
          level: "ask",
          answer: "always_project",
          alwaysAllow: [
            { id: "all:linux", scope: "all", os: "linux", target: null, label: null, createdAt: 1 },
            { id: "all:mac", scope: "all", os: "mac", target: null, label: null, createdAt: 2 },
          ],
        });

        const first = await approvePhoneStart({
          approval: agent,
          device: "iphone",
          projectOrigin: "https://github.com/acme/widgets.git",
        });
        first.counted();
        first.release();

        expect(cards).toEqual(["Start the DAEX Cloud iPhone"]);
        const meta = cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
        expect(meta.os).toBe("iphone");
        expect(meta.confirmLabel).toBe("Start the iPhone");
        expect(meta.specsLine).toContain("5 credits a minute");
        expect(meta.alwaysAllowNote).toContain("5 credits/min");
        expect(getLimits().alwaysAllow).toContainEqual(
          expect.objectContaining({ id: "project:iphone:github.com/acme/widgets", scope: "project", os: "iphone" }),
        );

        // Second start in the same repo goes through with NO card.
        const second = await approvePhoneStart({
          approval: { by: "agent", chatSessionId: "chat_2" },
          device: "iphone",
          projectOrigin: "git@github.com:acme/widgets.git",
        });
        second.counted();
        second.release();
        expect(cards).toHaveLength(1);

        // Daily limit blocks the next auto-allowed iPhone start and falls back to a card with limitNotice.
        const limited = setup({
          level: "ask",
          answer: "yes",
          machinesPerDay: 1,
          madeToday: 1,
          alwaysAllow: [{ id: "all:iphone", scope: "all", os: "iphone", target: null, label: null, createdAt: 1 }],
        });
        await limited.approvePhoneStart({ approval: agent, device: "iphone" });
        expect(limited.cards).toHaveLength(1);
        const limitedMeta = limited.cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
        expect(limitedMeta.limitNotice).toContain("today's limit of 1");
        expect(limitedMeta.alwaysAllowOptions).toEqual([]);

        // Full-auto chat / scout still asks for Cloud iPhone unless an iphone rule matches; automation declines with no card.
        const fullAutoPhone = setup({ level: "full-auto", unattendedSpend: true, answer: "yes" });
        await fullAutoPhone.approvePhoneStart({ approval: agent, device: "iphone" });
        expect(fullAutoPhone.cards).toEqual(["Start the DAEX Cloud iPhone"]);

        const autoPhone = setup({ automation: true, unattendedSpend: true });
        await expect(autoPhone.approvePhoneStart({ approval: { by: "agent", chatSessionId: null, automation: true }, device: "iphone" }))
          .rejects.toMatchObject({ code: "cloud_declined" });
        expect(autoPhone.cards).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("cloud.wake checks approval, always-allow rules, limits, Mac rules, and skips cards when already running", async () => {
      // Normal chat waking a sleeping Linux box asks on a card, saves always-allow, and skips the next wake.
      const normal = setup({ level: "ask", answer: "always_all", boxState: "asleep" });
      await normal.actions.wake!({ machine: "lane box", approval: agent } as never);
      expect(normal.cards).toEqual(['Wake "lane box" on DAEX Cloud']);
      expect(normal.ran).toEqual(["limits", "wake"]);
      await normal.actions.wake!({ machine: "lane box", approval: { by: "agent", chatSessionId: "chat_2" } } as never);
      expect(normal.cards).toHaveLength(1);
      expect(normal.ran).toEqual(["limits", "wake", "wake"]);

      // Sleeping Mac box asks with Mac confirm label & Pricing v3 rate even in a full-auto chat when allowMacStart is off.
      const macWake = setup({ level: "full-auto", macOffered: true, boxState: "asleep", boxOs: "mac", answer: "yes" });
      await macWake.actions.wake!({ machine: "lane box", approval: agent } as never);
      expect(macWake.cards).toEqual(['Wake "lane box" (DAEX Cloud Mac)']);
      const macMeta = macWake.cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
      expect(macMeta.os).toBe("mac");
      expect(macMeta.confirmLabel).toBe("Wake the Mac");
      expect(macMeta.specsLine).toContain("5 credits a minute");

      // Already running box skips the approval card, but plan mode still declines.
      const running = setup({ level: "ask", boxState: "running" });
      await running.actions.wake!({ machine: "lane box", approval: agent } as never);
      expect(running.cards).toEqual([]);
      expect(running.ran).toEqual(["wake"]);

      const runningPlan = setup({ level: "plan", boxState: "running" });
      await expect(runningPlan.actions.wake!({ machine: "lane box", approval: agent } as never))
        .rejects.toMatchObject({ code: "cloud_declined" });
      expect(runningPlan.ran).toEqual([]);

      // Full-auto chat hitting maxShape on wake falls back to a card with limitNotice; automation declines with no card.
      const overShape = setup({ level: "full-auto", maxShape: "2x4", boxShape: "4x8", boxState: "asleep", answer: "yes" });
      await overShape.actions.wake!({ machine: "lane box", approval: agent } as never);
      expect(overShape.cards).toHaveLength(1);
      const overMeta = overShape.cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
      expect(overMeta.limitNotice).toContain("auto-allow size limit");
      expect(overMeta.alwaysAllowOptions).toEqual([]);

      const autoOverShape = setup({ automation: true, maxShape: "2x4", boxShape: "4x8", boxState: "asleep" });
      await expect(autoOverShape.actions.wake!({ machine: "lane box", approval: { by: "agent", chatSessionId: null, automation: true } } as never))
        .rejects.toMatchObject({ code: "cloud_declined" });
      expect(autoOverShape.cards).toEqual([]);

      // Person wakes with no card.
      const personWake = setup({ boxState: "asleep", boxOs: "mac" });
      await personWake.actions.wake!({ machine: "lane box", approval: person } as never);
      expect(personWake.cards).toEqual([]);
      expect(personWake.ran).toEqual(["wake"]);
    });

    it("full-auto chat hitting unattendedSpend=false offers always-allow options on the card and proceeds on yes", async () => {
      const env = setup({ level: "full-auto", unattendedSpend: false, answer: "yes" });
      await env.actions.lane_launch!({ ...laneLaunchArgs, approval: agent } as never);
      expect(env.cards).toEqual(["Start a lane on DAEX Cloud"]);
      expect(env.ran).toEqual(["lane_launch"]);
      const meta = env.cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
      expect(meta.limitNotice).toBeUndefined();
      expect(meta.alwaysAllowOptions.map((o) => o.value)).toEqual(["always_agent", "always_project", "always_all"]);
    });

    it("saveAlwaysAllowRule refuses fallback overwrites, retries saveWith atomically on limits_changed, and warns at the 100-rule cap", async () => {
      // 1) Refuses saving over a fallback read so existing server rules are never wiped.
      const fallbackEnv = setup({ level: "ask", answer: "always_all" });
      const origRead = fallbackEnv.deps.limits.read;
      let reads = 0;
      fallbackEnv.deps.limits.read = async () => {
        reads += 1;
        const cur = await origRead();
        return reads === 1 ? cur : { ...cur, fallback: true };
      };
      const writeSpy = vi.fn(fallbackEnv.deps.limits.write);
      fallbackEnv.deps.limits.write = writeSpy;
      await fallbackEnv.actions.lane_launch!({ ...laneLaunchArgs, approval: agent } as never);
      expect(writeSpy).not.toHaveBeenCalled();
      expect(fallbackEnv.notices.some((n) => n.includes("couldn't save"))).toBe(true);

      // 2) saveWith retries on limits_changed against the newer snapshot without resurrecting removed rules.
      let serverRules: CloudAgentAlwaysAllowRule[] = [
        { id: "chat:linux:old-chat", scope: "chat", os: "linux", target: "old-chat", label: "Old", createdAt: 1 },
      ];
      let attempts = 0;
      const atomicEnv = setup({ level: "ask", answer: "always_all", alwaysAllow: serverRules });
      atomicEnv.deps.limits.saveWith = async (buildChanges) => {
        attempts += 1;
        const changes = buildChanges({ unattendedSpend: true, machinesPerDay: 3, maxShape: "4x16", alwaysAllow: serverRules });
        if (attempts === 1) {
          // Concurrent removal on another device before retry.
          serverRules = [];
          throw Object.assign(new Error("changed"), { code: "limits_changed" });
        }
        serverRules = changes?.alwaysAllow ?? serverRules;
        return { unattendedSpend: true, machinesPerDay: 3, maxShape: "4x16", alwaysAllow: serverRules };
      };
      await atomicEnv.actions.lane_launch!({ ...laneLaunchArgs, approval: agent } as never);
      expect(attempts).toBe(2);
      expect(serverRules.map((r) => r.id)).toEqual(["all:linux"]);

      // 3) At the 100-rule cap, warns clearly instead of silently dropping the new rule.
      const fullRules: CloudAgentAlwaysAllowRule[] = Array.from({ length: 100 }, (_, i) => ({
        id: `chat:linux:chat-${i}`, scope: "chat", os: "linux", target: `chat-${i}`, label: `Chat ${i}`, createdAt: i + 1,
      }));
      const fullEnv = setup({ level: "ask", answer: "always_all", alwaysAllow: fullRules });
      await fullEnv.actions.lane_launch!({ ...laneLaunchArgs, approval: agent } as never);
      expect(fullEnv.ran).toEqual(["lane_launch"]);
      expect(fullEnv.notices.some((n) => n.includes("already has 100 rules"))).toBe(true);
    });

    it("cloud.wake matches project always-allow against the lane's own repo, never the calling brain's repo", async () => {
      // Calling brain is in github.com/acme/other-repo, while the lane box belongs to github.com/acme/widgets.
      const otherRepoRule: CloudAgentAlwaysAllowRule = {
        id: "project:linux:github.com/acme/other-repo",
        scope: "project",
        os: "linux",
        target: "github.com/acme/other-repo",
        label: "acme/other-repo",
        createdAt: 1,
      };
      const env = setup({ level: "ask", answer: "yes", boxState: "asleep", alwaysAllow: [otherRepoRule] });
      env.deps.projectOriginUrl = () => "https://github.com/acme/other-repo.git";
      await env.actions.wake!({ machine: "lane box", approval: agent } as never);
      // Must NOT match the calling brain's repo rule — must ask with the box's own repo.
      expect(env.cards).toEqual(['Wake "lane box" on DAEX Cloud']);
      const meta = env.cardRequests[0]!.providerMetadata?.[CLOUD_LANE_APPROVAL_METADATA_KEY] as CloudLaneApprovalCardMetadata;
      expect(meta.alwaysAllowOptions.find((o) => o.value === "always_project")?.label).toContain("acme/widgets");
    });
  });
});
