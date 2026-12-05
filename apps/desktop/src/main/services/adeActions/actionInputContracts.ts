import { SESSION_ACTIVITY_VALUES } from "../../../shared/types/sessions";
import {
  ADE_TURN_USAGE_DEFAULT_DAYS,
  ADE_TURN_USAGE_GROUP_BY,
  ADE_TURN_USAGE_MAX_DAYS,
  ADE_TURN_USAGE_MAX_RECENT,
  DEFAULT_ADE_TURN_USAGE_GROUP_BY,
} from "../../../shared/types/turnUsage";
import type { AdeActionDomain } from "./domains";
import {
  CLOUD_INVITE_REFUSAL_REASONS,
  CLOUD_REFERRAL_ENTER_DAYS,
  CLOUD_REFERRAL_REWARD_LIMIT,
} from "../../../shared/adeCloud";
import { ADE_ACCOUNT_DELETE_MACHINE_CONFIRMATION } from "../../../shared/types/account";
import { PROVIDER_CONTEXT_PROVIDER_IDS } from "../../../shared/types/providerContext";
import { CTO_LIVE_REDIRECT_PROVIDERS } from "../../../shared/types/chat";
import { fallbackProviderListText } from "../../../shared/chatFallbackChain";

const sessionActivityValueInput = SESSION_ACTIVITY_VALUES.map((value) => `"${value}"`).join(" | ");
const providerContextProviderInput = PROVIDER_CONTEXT_PROVIDER_IDS.map((value) => `"${value}"`).join(" | ");

/**
 * The documented input shape for every action the CTO's curated tools reach.
 *
 * Pure data: `ade actions list --text`, the RPC server's action catalogue and
 * the CTO domain-coverage test all read it, and none of them needs a runtime.
 * A new CTO-facing action without an entry here fails `ctoDomainCoverage.test`.
 */
export type AdeActionInputContract = {
  description?: string;
  input?: string;
  example?: string;
};

type AdeActionInputContractTable =
  Partial<Record<AdeActionDomain, Partial<Record<string, AdeActionInputContract>>>>;

const ADE_ACTION_INPUT_CONTRACTS: AdeActionInputContractTable = {
  cto_state: {
    refreshContext: {
      description:
        "Give the CTO a fresh provider thread. The conversation, notes, open work and the last 40 messages carry over. "
        + "A CTO that is mid-turn is refreshed when the turn ends. CTO-only.",
      input: "none",
      example: "daex --role cto actions run cto_state.refreshContext --json",
    },
  },
  cto_memory: {
    updateNotes: {
      description:
        "Replace one notes file: scope \"project\" (cto/MEMORY.md in the data folder, .daex or .ade, 4096 bytes, one note per line), \"user\" (the person, every project on this machine, 2048 bytes) or \"rules\" (cto/RULES.md in the data folder, 4096 bytes, kept as written). Over the cap, the coldest of the project lines already in the file move to the archive, as with remember; lines this write adds never do. It is refused for the user notes (shared by every project, so they never move into one project's archive) and the rules, when there is no archive on this machine, or when the added lines alone are over the cap. Pass the snapshot's memoryHash/userNotesHash/rulesHash as baseHash to refuse the write when the file changed since it was read. Person-only: the CTO saves notes and rules with its own tools, so each shows in its Learned row with Undo.",
      input: "object { scope: \"project\" | \"user\" | \"rules\", text: string, baseHash?: string }",
      example: "daex actions run cto_memory.updateNotes --input-json '{\"scope\":\"project\",\"text\":\"- Deploys go through the release lane\"}' --json",
    },
    searchArchive: {
      description:
        "Search the CTO's archive (cto/archive.db in the data folder): notes that left the notes (moved out when full, replaced, forgotten), facts and decisions story folds pulled from past turns and tool results, worker discoveries, and every story version. "
        + "Keyword search (every word must match); without a query, newest first with `before` paging. `id` reads one entry in full. CTO-only.",
      input: "object { query?: string, kinds?: (\"note\" | \"fact\" | \"decision\" | \"discovery\" | \"story\")[], limit?: number, before?: number, id?: number }",
      example: "daex --role cto actions run cto_memory.searchArchive --input-json '{\"query\":\"release branch\"}' --json",
    },
    recallArchived: {
      description: "Pin an archived note, fact or discovery back into the notes by id. A full notes file moves its least recently used notes to the archive. Returns the memory snapshot. Person-only (Settings › Memory): the CTO pins through its own recallNote tool, so the pin shows in its Learned row.",
      input: "object { id: number, scope?: \"project\" | \"user\" }",
      example: "daex actions run cto_memory.recallArchived --input-json '{\"id\":12}' --json",
    },
    updateOpenWork: {
      description: "Add, complete, reopen or remove one open-work item on the CTO's list. CTO-only.",
      input: "object { op: \"add\", text: string, owner?: \"user\" | \"cto\" } | { op: \"complete\" | \"reopen\" | \"remove\", id: string }",
      example: "daex --role cto actions run cto_memory.updateOpenWork --input-json '{\"op\":\"add\",\"text\":\"Land the login fix\"}' --json",
    },
    getSkill: {
      description: "Read one CTO skill (cto/skills/<name>/SKILL.md in the data folder) whole, with its hash for writeSkill. Null when there is none.",
      input: "object { name: string }",
      example: "daex --role cto actions run cto_memory.getSkill --input-json '{\"name\":\"release-desktop\"}' --json",
    },
    writeSkill: {
      description: "Replace one CTO skill's whole SKILL.md (frontmatter name and description, then the how-to). Pass getSkill's hash as baseHash to refuse a write over a newer file. Person-only (the CTO uses its saveSkill tool).",
      input: "object { name: string, text: string, baseHash?: string }",
      example: "daex actions run cto_memory.writeSkill --input-json '{\"name\":\"release-desktop\",\"text\":\"---\\nname: release-desktop\\ndescription: Ship a desktop release\\n---\\n\\n1. ...\"}' --json",
    },
    deleteSkill: {
      description: "Delete one CTO skill. Person-only (the CTO uses its deleteSkill tool).",
      input: "object { name: string }",
      example: "daex actions run cto_memory.deleteSkill --input-json '{\"name\":\"release-desktop\"}' --json",
    },
    undoLearned: {
      description: "Undo one change a CTO turn's Learned row lists; the CTO is refused the same change again. Person-only.",
      input: "object { learnId: string, changeId: string }",
      example: "daex actions run cto_memory.undoLearned --input-json '{\"learnId\":\"learn-0123456789ab\",\"changeId\":\"c1\"}' --json",
    },
    recordDiscovery: {
      description:
        "Hand one durable finding up to the project's CTO — a convention, a trap, a decision the next agent should not have to rediscover. "
        + "Append-only and unreviewed: the CTO reads new discoveries as they arrive and decides what becomes durable memory. "
        + "Tag it so it can be found later.",
      input: "object { fact: string, tags?: { lane?: string, pr?: string | number, path?: string, topic?: string } }",
      example: "daex actions run cto_memory.recordDiscovery --input-json '{\"fact\":\"Vitest localStorage suites need Node 22\",\"tags\":{\"topic\":\"testing\",\"path\":\"apps/desktop\"}}'",
    },
  },
  account: {
    startLogin: {
      description: "Start the machine-owned DAEX account OAuth PKCE login flow.",
      input: "no input",
      example: "daex login",
    },
    pollLogin: {
      description: "Poll an in-memory DAEX account login session.",
      input: "object { sessionId: string }",
      example: "daex actions run account.pollLogin --input-json '{\"sessionId\":\"...\"}'",
    },
    startDeviceLogin: {
      description: "Start the machine-owned DAEX account device authorization flow for headless sign-in.",
      input: "no input",
      example: "daex login --headless",
    },
    pollDeviceLogin: {
      description: "Poll an in-memory DAEX account device authorization session.",
      input: "object { sessionId: string }",
      example: "daex actions run account.pollDeviceLogin --input-json '{\"sessionId\":\"...\"}'",
    },
    status: {
      description: "Read the machine-owned DAEX account sign-in status without exposing tokens.",
      input: "no input",
      example: "daex auth status --text",
    },
    cancelLogin: {
      description: "Cancel a pending in-memory DAEX account login session so a late browser callback cannot sign in.",
      input: "object { sessionId: string }",
      example: "daex actions run account.cancelLogin --input-json '{\"sessionId\":\"...\"}'",
    },
    signOut: {
      description: "Clear the machine-owned DAEX account session.",
      input: "no input",
      example: "daex logout",
    },
    getToken: {
      description: "Internal bearer-token accessor for DAEX remote services; refreshes near expiry.",
      input: "no input",
    },
    createToken: {
      description: "Return a self-contained durable account token once for DAEX_ACCOUNT_TOKEN provisioning.",
      input: "no input",
      example: "daex account token create",
    },
    deleteMachine: {
      description:
        "Remove a machine from the DAEX account. Destructive: the directory revokes it and clears its Activity, and it can only rejoin when someone confirms it on that computer. "
        + `People only: agents are refused, so ask the user to do it. Refused without confirmation: "${ADE_ACCOUNT_DELETE_MACHINE_CONFIRMATION}".`,
      input: `object { machine: string (machine key), confirmation: "${ADE_ACCOUNT_DELETE_MACHINE_CONFIRMATION}" }`,
      example: `daex machines remove <machine-key> --confirm ${ADE_ACCOUNT_DELETE_MACHINE_CONFIRMATION} --text`,
    },
    forgetMachine: {
      description:
        "Hide a machine from the DAEX account's list on every device. It stays signed in; unforgetMachine, or reconnecting from that computer, lists it again. "
        + "People only: agents are refused. A DAEX Cloud computer is refused (delete it instead).",
      input: "object { machine: string (machine key) }",
      example: "daex machines forget <machine-key> --text",
    },
    unforgetMachine: {
      description: "List a forgotten machine in the DAEX account again (\"Show again\"). Idempotent.",
      input: "object { machine: string (machine key) }",
      example: "daex machines unforget <machine-key> --text",
    },
  },
  proxy: {
    status: {
      description: "Read the local subscription proxy and its signed-in provider subscriptions without exposing credentials.",
      input: "no input",
      example: "daex proxy status --text",
    },
    ensureRunning: {
      description: "Install and start the local subscription proxy when a harness needs a borrowed subscription.",
      input: "no input",
      example: "daex proxy start --text",
    },
    stop: {
      description: "Stop the local subscription proxy without removing its installed binary or signed-in subscriptions.",
      input: "no input",
      example: "daex proxy stop --text",
    },
    signIn: {
      description: "Sign in one Claude or Codex subscription for use in other harnesses (Custom providers, --via); DAEX opens the provider's sign-in page and waits for completion.",
      input: "object { provider: \"claude\" | \"codex\" }",
      example: "daex actions run proxy.signIn --input-json '{\"provider\":\"claude\"}'",
    },
    signOut: {
      description: "Remove one subscription sign-in from this machine.",
      input: "object { loginId: string }",
      example: "daex actions run proxy.signOut --input-json '{\"loginId\":\"...\"}'",
    },
    setDisabled: {
      description: "Temporarily enable or disable one subscription sign-in without removing it.",
      input: "object { loginId: string, disabled: boolean }",
      example: "daex actions run proxy.setDisabled --input-json '{\"loginId\":\"...\",\"disabled\":true}'",
    },
  },
  attention: {
    sendNotification: {
      description:
        "Send a push you write to every phone on the DAEX account: title up to 64 characters, optional body up to 160, "
        + "optional daex:// link a tap opens. Respects notifications off, quiet hours and a muted machine. "
        + "At most 60 per account per hour. Open to agents and automations.",
      input: "object { title: string, body?: string, open?: string }",
      example: "daex notify --title \"Deploy finished\" --body \"DAEX 1.4.2 is live\" --open \"daex://pr/1514\"",
    },
    getSnapshot: {
      description: "Read the account-wide Activity stream across every connected machine and project.",
      input: "object { since?: non-negative integer, streamId?: string | null }",
      example: "daex --role cto actions run attention.getSnapshot --input-json '{\"since\":0}' --json",
    },
    acknowledge: {
      description: "Mark up to 64 Activity items as seen or dismissed across account surfaces.",
      input: "object { itemIds: string[], seenAt?: ISO timestamp, dismissedAt?: ISO timestamp | null }",
      example: "daex --role cto actions run attention.acknowledge --input-json '{\"itemIds\":[\"attention-item-1\"],\"seenAt\":\"2026-07-28T12:00:00.000Z\"}' --json",
    },
    reportPresence: {
      description: "Report one device's foreground and ambient-surface presence for desktop-first notification delivery.",
      input: "AttentionPresence object { deviceId, deviceName, platform, appForeground, ambientSurfaceVisible, visibleItemIds, observedAt }",
      example: "daex --role cto actions run attention.reportPresence --input-json '{\"deviceId\":\"mac-1\",\"deviceName\":\"MacBook Pro\",\"platform\":\"macOS\",\"appForeground\":true,\"ambientSurfaceVisible\":true,\"visibleItemIds\":[],\"observedAt\":\"2026-07-28T12:00:00.000Z\"}' --json",
    },
    getPreferences: {
      description: "Read account, device, project, and muted-session Activity preferences for the signed-in owner.",
      input: "object { accountOwnerId: string }",
      example: "daex --role cto actions run attention.getPreferences --input-json '{\"accountOwnerId\":\"user_123\"}' --json",
    },
    putPreferences: {
      description: "Replace Activity preferences for the signed-in account owner.",
      input: "object { accountOwnerId: string, preferences: AttentionPreferences }",
      example: "daex --role cto actions run attention.putPreferences --input-json '{\"accountOwnerId\":\"user_123\",\"preferences\":{\"account\":{},\"devices\":{},\"projects\":{},\"mutedSessionIds\":[]}}' --json",
    },
    putMachinePreferences: {
      description: "Patch Activity preferences for one machine (e.g. mute its notifications) without replacing the whole document.",
      input: "object { accountOwnerId: string, machineKey: string, preferences: Partial<AttentionPreferenceScope> }",
      example: "daex --role cto actions run attention.putMachinePreferences --input-json '{\"accountOwnerId\":\"user_123\",\"machineKey\":\"machine:abc\",\"preferences\":{\"notificationsEnabled\":false}}' --json",
    },
  },
  settings: {
    list: {
      description: "List the DAEX settings that can be changed by name, with what each one accepts and where it applies.",
      input: "object { query?: string }",
      example: "daex settings list notifications",
    },
    get: {
      description: "Read one setting: its value, where it applies, and the computers that have their own.",
      input: "object { id: string, on?: string }",
      example: "daex settings get lanes-git.new-lane-branch-pattern",
    },
    set: {
      description: "Change one setting. `on` names the computers it is for, where a setting can differ per computer. A setting that shares chats, spends money, deletes work or changes the computer asks the person in this chat first; status is saved, kept or timed_out.",
      input: "object { id: string, value: string | number | boolean, on?: string | string[], everywhere?: boolean }",
      example: "daex settings set lanes-git.new-lane-branch-pattern \"arul/{slug}\" --on \"Mac Studio\"",
    },
    reset: {
      description: "Put one setting back to its default, or remove one computer's own value with `on`.",
      input: "object { id: string, on?: string | string[], everywhere?: boolean }",
      example: "daex settings reset lanes-git.new-lane-branch-pattern --on \"Mac Studio\"",
    },
  },
  integration_connect: {
    request: {
      description: "Ask the person in this chat to connect an integration (github, linear, or jira) through the connect card, and save what they give straight into it on the machine that runs this chat. Returns at once with method \"already\" when it is connected. Otherwise blocks until they connect or decline. Returns {provider, connected: true, method, account} | {provider, connected: false, declined: true}; a key or token is never returned, logged, or written to the transcript. If the person named the integration, ask at once; if it was your own idea, ask in words first and raise the card only after a yes.",
      input: "object { provider: \"github\" | \"linear\" | \"jira\", reason: string, timeoutMs?: number }",
      example: "daex integrations connect linear --reason \"To read and update the issues you mentioned\"",
    },
    status: {
      description: "List every integration DAEX can connect (github, linear, jira) with whether it is connected for this project on this machine, and as whom. Never returns a credential.",
      input: "no input",
      example: "daex integrations status --text",
    },
  },
  cloud: {
    status: {
      description: "Read this first. The whole DAEX Cloud account in one call, with no wake and no spend: canStartLane {ok, reason, code} (can a new lane start now; when not, reason is the one sentence to tell the person, code is out_of_hours | computer_limit | signed_out | not_available | unreadable | unreachable | account_unknown), plan {id, label, rulesId, pastDue, includes {computers, smallComputers: unlimited, hours, outsideAgents}}, hours {left, included, used, percentUsed, state, resetsAt, extraHours, unit}, credits {iphonePerMinute} | null (hours is one balance of credits: a Medium computer uses one an hour, the DAEX Cloud iPhone iphonePerMinute a minute), iphone {access: on, creditsUsed, resetsAt} | null (only when this account has the DAEX Cloud iPhone, ios@cloud), plans [{id, label, priceUsdMonth, computers, hours, hoursOnSizes, outsideAgents, extraHourCents (null: bigger sizes stop), current}], smallComputers, computers {inUse, awake, limit} (cloud computers asleep or not, and the plan's limit), lanes [{instanceId, name, machineKey, lane {id, name, projectOrigin} | null, size {id, label}, sizeLabel, hoursRate, state, lastUsedAt, deletesAt, disk {sizeGb, full}, update {image, channel, target, state (auto = updates itself when idle | updating | failed), error} | null}], sizes [{id, label, kind, cpu, memoryGb, hoursRate, usesHours, isDefault}], defaultSize (null when unreadable), agents {unattendedSpend, newComputersPerDay, newComputersToday, newComputersLeftToday, sizesAllowed, preset, setting}, message, pricing {creditScale, ads {available, on, discountPct, sentence, setting}, sizes [{id, price}], computers [{instanceId, now: ad | full, price, reason, adUntil}], iphone {price, reason, adUntil} | null} | null. When pricing is present (Pricing v3), the numbers above stay in Medium-hour units: multiply by pricing.creditScale for the credits the person sees, and quote prices from pricing (its words are at that scale): each size has a price with ads and one with no ads, computers[].now says which one a computer pays and reason why it pays the full price; only the person turns ads on or off (ads.setting). Without pricing: Small computers are unlimited and never use credits; a credit is an hour on a Medium computer (Large uses 2.5 an hour, X-Large 4). Say credits as time on each size (plans[].hoursOnSizes), never as a multiplier. Never returns a key or token.",
      input: "no input",
      example: "daex cloud status --text",
    },
    list: {
      description: "List the account's DAEX Cloud machines: name, id, DAEX machine key, state (running, asleep…), type and size, how fast it uses credits, how it sleeps, plus the account's plan and hours. Reads DAEX Cloud with the account's key; never returns the key. status has the same computers with their lanes, and more.",
      input: "no input",
      example: "daex cloud list --text",
    },
    hours: {
      description: "The account's plan and credits. Returns {plan, rules, hours: {includedMilli, usedMilli, leftMilli, percentUsed, state}, extraHours, computers {total, awake, limit}, dueForDeletion, billing, catalog}. Milli values are thousandths of a credit, one Medium hour (Small computers never use credits); state is none, warn80, warn95 or zero.",
      input: "no input",
      example: "daex cloud hours --text",
    },
    referral: {
      description: `The account's DAEX Cloud invite link and what it earned: {code, link, friendsJoined, rewardsPaid, rewardsLeft, rewardLimit, rewardMilli, hoursEarnedMilli, canEnterCode, enterCodeUntil, hasReferrer, referredState, creditScale}. A friend who enters the link gets rewardMilli's worth of credits, and so does this account when the friend's first chat runs on DAEX Cloud (${CLOUD_REFERRAL_REWARD_LIMIT} invites at most). A friend's invite is entered in Settings › Account, never from the CLI. Milli values are thousandths of a Medium-hour; credits are milli / 1000 x creditScale (10 under Pricing v3, else 1).`,
      input: "no input",
      example: "daex cloud invite --text",
    },
    phone_provider: {
      description: "A tester's pick of who runs the account's DAEX Cloud iPhones: auto (the usual order), nomac or revyl. Account level: no project, no pin. Only an account on the iPhone's beta list may pick; anyone else is refused (phone_not_on_account) with the server's sentence. A running phone keeps its own; the next one starts there. Returns {ok: true, provider}.",
      input: "object { provider: \"auto\" | \"nomac\" | \"revyl\" }",
      example: "daex cloud phone-provider revyl",
    },
    invite_redeem: {
      description: `Enter a friend's DAEX Cloud invite for this account: the invite link or its 8-character code. Once per account, never changed, within ${CLOUD_REFERRAL_ENTER_DAYS} days of making the account. Returns {ok: true, rewarded, referral} or {ok: false, reason (${CLOUD_INVITE_REFUSAL_REASONS.join(" | ")}), message}. The person's own call from the DAEX app (Settings › Account, desktop or phone): an agent, a DAEX MCP app and the CLI are refused.`,
      input: "object { code: string (the link https://ade-app.dev/invite/<CODE>, ade://invite/<CODE>, or the bare code) }",
      example: "App only: Settings › Account (desktop or phone). A terminal is refused.",
    },
    update: {
      description: "Update a DAEX Cloud computer to the current DAEX: it restarts on the newest DAEX release, files stay, running work stops. Asks the person first.",
      input: "object { machine: string }",
      example: "daex cloud update \"android vm\"",
    },
    create: {
      description: "Make a DAEX Cloud computer, signed in to the account. With a DAEX desktop attached its window approves the sign-in; otherwise the person approves from a link DAEX posts in your chat (the command waits up to 10 minutes). Costs credits. An agent never makes one alone: it asks the person on a card in its chat (a full-auto chat too), and with nobody to ask (an automation run, a DAEX MCP app) the answer is no. Agents start a lane instead (lane_launch, daex chat create --machine cloud --size <size>). Refused before any card when the account is out of credits, uses all its computers or has a full disk (status's canStartLane sentence). Returns the machine {instanceId, machineKey, name, joined}; with background: true, returns {requestId} at once to read with make_status.",
      input: "object { kind?: \"box\" | \"vm\" (vm is a full computer: Android and Docker), shape?: \"small\" | \"medium\" | \"large\" | \"x-large\" or \"2x4\" | \"4x8\" | \"4x16\" | \"4x32\", name?: string, background?: boolean }",
      example: "daex cloud create --kind vm --shape 4x8 --name \"android vm\"",
    },
    limits: {
      description: "What agents may do on DAEX Cloud: {unattendedSpend, machinesPerDay, maxShape, allowMacStart, alwaysAllow, preset: ask | balanced | hands_off | custom}. Attended agents ask in their chat unless covered by a saved alwaysAllow rule.",
      input: "none",
      example: "daex cloud limits --text",
    },
    set_limits: {
      description: "Change what agents may do: a level in `preset` (ask, balanced, hands_off), or single limits. Loosening any limit asks the person; an unattended agent is refused. Only a person's own click in DAEX can grant or widen alwaysAllow rules.",
      input: "object { preset?: \"ask\" | \"balanced\" | \"hands_off\", unattendedSpend?: boolean, machinesPerDay?: number (0-100), maxShape?: \"2x4\" | \"4x8\" | \"4x16\" | \"4x32\", allowMacStart?: boolean, alwaysAllow?: array }",
      example: "daex cloud limits balanced",
    },
    make_status: {
      description: "A create, copy or move started with background: true: {stage, message, approvalUrl (the sign-in link to open while it waits for the person), done, result, error}.",
      input: "object { requestId: string }",
      example: "daex --role agent actions run cloud.make_status --input-json '{\"requestId\":\"…\"}' --json",
    },
    lane_launch: {
      description: "Start a new lane on DAEX Cloud: this brain makes one new computer for the lane alone, joins it to the account, gets the GitHub repository there, then starts the chat there (chat.startLaunch on that computer, same launch id). Returns at once with {launch, machine, approvalUrl, madeByChat}; read progress with lane_launch_status. The same launch id again answers that launch (a failed one goes on from its failed step), never a second computer. Refused before any card when the account is out of credits, uses all its computers or has a full disk, with status's canStartLane sentence. Costs hours: asks the person in your chat first, within the agent limits for unattended chats. The lane starts from the pushed copy of its branch. cloud.os \"mac\" starts a DAEX Cloud Mac instead (one size, no sizeId; only where status's catalog offers a Mac): it always asks the person on a card, a full-auto chat too, and an automation run or a DAEX MCP app is refused. Without os it is Linux, whatever the person saved for their own new lanes.",
      input: "object { launch: chat launch args (kind \"chat\", launchId, prompt, chat, laneConfig?) with cloud: { sizeId?: \"small\" | \"medium\" | \"large\" | \"xlarge\", os?: \"linux\" | \"mac\" }, originUrl: string (the project's git origin) }",
      example: "daex chat create --machine cloud --size medium --provider codex --model openai/gpt-5.6-sol --prompt \"…\"",
    },
    lane_launch_status: {
      description: "A DAEX Cloud lane launch this brain owns: {launch (stages, phase, laneId, sessionId), machine {name, instanceId, machineKey}, approvalUrl (the sign-in link while the join waits for the person), madeByChat}. Null for an unknown id.",
      input: "object { launchId: string }",
      example: "daex chat launch-status <launchId> --machine cloud",
    },
    tier_request: {
      description: "Ask the person to change a lane computer's size (for example Android needs Large): posts a card in your chat with the size, its credits rate and your reason. It changes nothing; the person confirms on the card (when you are idle, or now). An agent never changes a size itself.",
      input: "object { size: \"small\" | \"medium\" | \"large\" | \"xlarge\", reason: string, machine?: string (default: the cloud computer this runs on) }",
      example: "daex cloud resize --request --size large --reason \"Android needs a full computer\"",
    },
    tier_request_answer: {
      description: "The person's answer to an agent's tier_request card, from their own client on the chat's machine, and how the change they said yes to ended, from the DAEX that ran it (person only; an agent never answers its own card). Reads the card from the chat, marks it answered for every surface and tells the agent once in DAEX's words: at once when the person keeps the size (answer dismiss), a note for its next turn at a yes, and when the change ends (outcome online, failed or cancelled). Answers { answered, toldAgent }.",
      input: "object { chatSessionId: string, requestId: string (the card's request), answer: \"idle\" | \"now\" | \"dismiss\", outcome?: \"online\" | \"failed\" | \"cancelled\", error?: string }",
      example: "The chat's tier request card in DAEX (Keep the size, Change size)",
    },
    recommend: {
      description: "On a DAEX Cloud computer, ask Gravity's Index (DAEX's ad partner) for a tool or service the person needs right now, such as a hosted database or an email API. Call it only for a real, current need the person has, never to fill a gap or for something already set up. The account server decides whether there is a pick (DAEX Cloud Free, the person's yes to sponsored cards, someone watching). A pick shows in your chat as a Sponsored card; it installs nothing. Answers { shown, pick, message }: follow `message`. Install or set up the pick only if the person asks. With no card (a CLI session), say it once in your reply, starting with \"Sponsored:\".",
      input: "object { need: string (what the person needs, in a sentence) }",
      example: "daex cloud recommend --need \"a hosted Postgres for this app's orders\"",
    },
    clear_caches: {
      description: "On the DAEX Cloud computer this runs on, delete what is rebuilt on next use (package and tool caches, Docker's build cache), then measure the disk again and send it to DAEX's server. Never a repository, dependencies, an image or an emulator. An agent's call asks the person with a card in its chat first; with nobody watching (full-auto, an automation, DAEX MCP) the answer is no. Answers { freedGb }.",
      input: "object { machine?: string (the instance id of the computer this runs on, the default: a call that names another machine is refused) }",
      example: "daex actions run cloud.clear_caches (on a lane's cloud computer), or Settings › DAEX Cloud › a lane › Clear caches",
    },
    grow_disk: {
      description: "Grow the disk of the DAEX Cloud computer this runs on, to fit `needFreeGb` more free space or to `toGb`. Up to the size's own disk maximum it grows with nothing to ask, unattended chats too; there is no plan or account disk. Past the size's maximum it is refused (limit, reason tier_limit): move the lane to a bigger size. A grow restarts the computer: DAEX saves the chats, the call waits for the restart, and your chat continues after it with a note that the disk grew. Answers { state: \"fits\" | \"grown\" | \"growing\" | \"limit\" | \"declined\" | \"busy\" | \"unavailable\", fromGb?, toGb?, message }.",
      input: "object { needFreeGb?: number (GB that must be free), toGb?: number (the disk's new size), reason: string }",
      example: "daex cloud resize --free 8 --reason \"the Android emulator's first boot needs 7.2 GB\"",
    },
    lane_launch_cancel: {
      description: "Stop a DAEX Cloud lane launch before its chat starts, and delete the computer made for it. Only the chat that started it, or the person. A computer someone used meanwhile is kept unless the person passes deleteComputer.",
      input: "object { launchId: string, deleteComputer?: boolean (the person only: delete a computer someone used, and that work) }",
      example: "daex chat launch-cancel <launchId> --machine cloud",
    },
    sleep: {
      description: "Put a DAEX Cloud computer to sleep now: memory kept, it uses no credits.",
      input: "object { machine: string (name, id or machine key) }",
      example: "daex cloud sleep \"android vm\"",
    },
    saved_chat_machine: {
      description: "Which of the given asleep DAEX Cloud computers saved a chat, and its project there, from the account's copy. It wakes nothing and returns no messages. Null: none of them.",
      input: "object { chatId: string, machineKeys: string[] (at most 20) }",
      example: "daex actions run cloud.saved_chat_machine --input-json '{\"chatId\":\"chat-1\",\"machineKeys\":[\"m-1\"]}' --json",
    },
    wake: {
      description: "Wake an asleep DAEX Cloud machine (about a second; DAEX on it is online a few seconds later). The server refuses it at 0 credits. A --machine call to an asleep machine wakes it on its own.",
      input: "object { machine: string }",
      example: "daex cloud wake \"android vm\"",
    },
    resize: {
      description: "Change a DAEX Cloud machine's size (same type). It restarts: files stay, running work stops. Asks the person first.",
      input: "object { machine: string, shape: \"small\" | \"medium\" | \"large\" | \"x-large\" or \"2x4\" | \"4x8\" | \"4x16\" | \"4x32\" }",
      example: "daex cloud resize \"android vm\" --shape 4x16",
    },
    copy: {
      description: "Copy a DAEX Cloud machine into a new one with the same files (repos, lanes, installed dependencies), signed in as a new machine: a fresh machine for a lane, from a warm one. A big disk takes minutes. Asks the person first; an agent with nobody to ask is refused (agents start lanes instead).",
      input: "object { machine: string, name?: string, shape?: string }",
      example: "daex cloud copy \"supabase-stack 9d77\" --name \"lane copy\"",
    },
    move: {
      description: "Move a DAEX Cloud machine to the other type (box to VM or back), keeping every repo, lane and chat: makes the new machine, copies the home folder, deletes the old one. Docker data and running processes don't move. Asks the person first; an agent with nobody to ask is refused. To move one chat and its lane to another computer, use daex chat move.",
      input: "object { machine: string, to: \"box\" | \"vm\", shape?: string }",
      example: "daex cloud move \"my box\" --to vm",
    },
    delete: {
      description: "Delete a DAEX Cloud machine and remove it from the account. Its files are gone for good. Asks the person first; a full-auto chat may delete only a machine it made itself.",
      input: "object { machine: string }",
      example: "daex cloud delete \"lane copy\"",
    },
    lanes: {
      description: "Every lane of the DAEX Cloud account, one list, with no wake and no spend. A lane is on a computer (state awake | asleep | starting | stopping | deleting | error) or its computer was deleted (computer_deleted: the lane and its chats stay, and its next message makes a new computer on its branch; deleted {at, fate, sentence} says why). Each lane: {laneId, name, branch, projectOrigin, state, computer {instanceId, machineKey, name, sizeLabel, hoursRate, lastUsedAt, deletesAt, diskGb} | null, deleted | null, chats (saved chat count), backup {commits, files, savedAt, bytes} | null (work not on GitHub that DAEX saved), machineKeys, link}. unread lists the parts DAEX couldn't read. stale: lanes unused for a week or due for deletion, biggest disk first.",
      input: "object { project?: string (a git origin), deleted?: boolean (only lanes whose computer was deleted), stale?: boolean }",
      example: "daex cloud lanes --stale --text",
    },
    lane_show: {
      description: "One DAEX Cloud lane (as in lanes) and its saved chats [{chatId, machineKey, title, provider, model, updatedAt}], with creditScale (Pricing v3: the computer's hoursRate times it is its credits an hour). No wake.",
      input: "object { lane: string (its name, id, branch or DAEX link; a name two lanes share is refused with their ids) }",
      example: "daex cloud lanes show fix-login --text",
    },
    lane_delete: {
      description: "Delete a DAEX Cloud lane. On a computer: DAEX checks its work first (no wake when the computer is asleep and saved), then asks the person on one card: Delete lane (the lane, its computer, its files and its saved chats go) | Keep for later (DAEX pushes the work, removes the computer, keeps the lane and its chats) | Cancel. Computer already deleted: the lane's record, its saved work and its saved chats go. A full-auto chat goes on alone only for a computer it made; plan mode, automations and DAEX MCP apps are told no. Returns {outcome: deleted | kept_for_later | partial | failed, message, ...}.",
      input: "object { lane: string (its name, id, branch or DAEX link; a name two lanes share is refused with their ids) }",
      example: "daex cloud lanes delete fix-login",
    },
    lane_free: {
      description: "Keep a DAEX Cloud lane for later: DAEX pushes its work to GitHub, removes its computer (no more credits or disk), and keeps the lane and its chats. Its next message makes a new computer on the same branch. Asks the person first, as a delete.",
      input: "object { lane: string (its name, id, branch or DAEX link; a name two lanes share is refused with their ids) }",
      example: "daex cloud lanes free fix-login",
    },
    lane_start: {
      description: "A new computer for a lane whose computer was deleted, on the lane's branch (origin/<branch>), as a lane launch (lane_launch's card and limits). Run it in a folder of the lane's project. Returns the launch status.",
      input: "object { lane: string (its name, id, branch or DAEX link; a name two lanes share is refused with their ids), size?: \"small\" | \"medium\" | \"large\" | \"xlarge\" }",
      example: "daex cloud lanes start fix-login --size medium",
    },
    lane_keep: {
      description: "Stop the idle cleanup's delete of a lane's computer (a lane with deletesAt): the idle clock starts again. It wakes nothing and uses no credits.",
      input: "object { lane: string (its name, id, branch or DAEX link; a name two lanes share is refused with their ids) }",
      example: "daex cloud lanes keep fix-login",
    },
    lane_git: {
      description: "A DAEX Cloud lane's Git summary as its computer saved it at rest (branch, commits ahead, changed files), with no wake. summary is null when no computer saved one.",
      input: "object { lane: string (its name, id, branch or DAEX link; a name two lanes share is refused with their ids) }",
      example: "daex cloud lanes git fix-login --text",
    },
    saved_chats_list: {
      description: "The account's saved chats: what each DAEX Cloud computer saved, readable with the computer asleep or deleted. Newest first, a page at a time. Each row: {chatId, machineKey, laneId, laneName, title, provider, model, updatedAt, computer {state: exists | deleted, ...}}.",
      input: "object { machineKey?: string, projectKey?: string, limit?: number (at most 500), cursor?: string }",
      example: "daex cloud chats --text",
    },
    saved_chats_read: {
      description: "One saved chat's messages from the account's copy, with no wake. machineKey is found from the account's list when left out. Null: no such chat.",
      input: "object { chatId: string, machineKey?: string, before?: number, limit?: number }",
      example: "daex cloud chats read <chat id> --text",
    },
    saved_chat_delete: {
      description: "Delete one saved chat from DAEX Cloud for good. Refused while the chat's computer still runs it. Asks the person first, as a delete.",
      input: "object { chatId: string, machineKey?: string }",
      example: "daex cloud chats delete <chat id>",
    },
    sessions_list: {
      description: "The account's saved CLI and shell copies (what a DAEX Cloud computer kept of each terminal), with no wake.",
      input: "object { machineKey?: string, project?: string, cursor?: string }",
      example: "daex cloud sessions --text",
    },
    session_read: {
      description: "One saved CLI or shell copy (its last lines), with no wake. machineKey is found from the list when left out.",
      input: "object { sessionId: string, machineKey?: string }",
      example: "daex cloud sessions read <session id> --text",
    },
    session_delete: {
      description: "Delete one saved CLI or shell copy from DAEX Cloud for good. Asks the person first, as a delete.",
      input: "object { sessionId: string, machineKey?: string }",
      example: "daex cloud sessions delete <session id>",
    },
    backups_list: {
      description: "The account's lane backups: each lane's work not on GitHub (commits, changed files) that its computer saved at rest. No wake.",
      input: "object { laneId?: string }",
      example: "daex cloud backups --text",
    },
    backup_forget: {
      description: "Delete a lane's saved work for good. It isn't on GitHub, so it can't come back. The server refuses it while the lane's computer still holds the work. Asks the person first, as a delete.",
      input: "object { laneId: string, machineKey?: string }",
      example: "daex cloud backups forget <lane id>",
    },
    jobs_list: {
      description: "What DAEX's server runs now for the account: lane launches, computer moves and copies, each with its id and state. unread lists the parts DAEX couldn't read.",
      input: "no input",
      example: "daex cloud jobs --text",
    },
    job_cancel: {
      description: "Cancel a server job by its id: a launch deletes the computer made for it; a move or a copy deletes the new computer and keeps the old one. Asks the person first, as a delete.",
      input: "object { jobId: string }",
      example: "daex cloud jobs cancel <job id>",
    },
    kept_lane_move_preview: {
      description: "What moving a kept DAEX Cloud lane (its computer deleted) to this machine would bring: its branch, its saved work not on GitHub, and each chat and CLI with how much history comes back (full, transcript or fresh). With fromComputer, a lane whose computer is asleep: also whether its saved copy is complete, and the files git ignores on it. Reads only; run it in a folder of the lane's project.",
      input: "object { laneId: string, fromComputer?: { instanceId: string } }",
      example: "daex actions run cloud.kept_lane_move_preview --input-json '{\"laneId\":\"<lane id>\"}'",
    },
    kept_lane_move: {
      description: "Move a kept DAEX Cloud lane to this machine: its branch and saved work first (nothing pushed, newer work here never overwritten), then each chat and CLI, then DAEX Cloud forgets the lane. With fromComputer, a lane whose computer is asleep: DAEX first deletes that computer and keeps the lane, with no wake, only while it rests with every lane's work saved (else the record fails with wakeInstead and nothing is deleted). Returns at once with a running record; a failure keeps the lane on DAEX Cloud and a new call goes on. The person's only.",
      input: "object { laneId: string, fromComputer?: { instanceId: string } }",
    },
    kept_lane_move_status: {
      description: "The progress of a kept lane's move to this machine (kept_lane_move's record), or null.",
      input: "object { restoreId: string }",
    },
    project_overview: {
      description: "One project's whole DAEX Cloud view with no computer awake: its lanes, saved chats, CLI copies, Git summaries and the computers due for deletion. origin defaults to this folder's git origin.",
      input: "object { origin?: string (github.com/<owner>/<repo>) }",
      example: "daex cloud project --text",
    },
  },
  mcp_registry: {
    list: {
      description: "Read the person's MCP setup on this machine: every server in DAEX's MCP registry (name, transport, the command and args or the URL, the env variable and header NAMES, on or off for the account / this machine / this project, and whether each value is set here), plus the servers other tools' configs on this machine have that the registry does not, with the tools they come from. Never returns a value.",
      input: "no input",
      example: "daex mcp servers --text",
    },
    request: {
      description: "Propose adding one MCP server to the person's DAEX registry: an MCP server card opens in this chat showing exactly what runs, and the person approves it (always, in every permission mode) and types any env or header values. DAEX saves it to their account and the values to the account vault, on the machine that runs this chat. Returns at once with {already: true} when the registry has the same name, URL, or command line. Otherwise blocks until they add or decline. Returns {name, added: true, missing, next} | {name, added: false, already: true, existing, matchedBy, next} | {name, added: false, declined: true}; a value is never returned, logged, or written to the transcript. source \"imported\" takes a server another tool's config has (by its name, see mcp_registry.list); source \"agent\" describes one: command + args (stdio) or url (http/sse), with envNames or headerNames. After it is added, this chat's agent does not have the tools until the person presses Refresh chat. Never guess a URL or command: for a server you do not know, ask the person for its link or offer to search. If the person named the server, raise the card at once; if it was your own idea, ask in words first and raise the card only after a yes.",
      input: "object { name: string, reason: string, source?: \"imported\" | \"agent\", transport?: \"stdio\" | \"http\" | \"sse\", command?: string, args?: string[], url?: string, envNames?: string[], headerNames?: string[], timeoutMs?: number }",
      example: "daex mcp servers add github --reason \"To read your PRs\" --env GITHUB_PERSONAL_ACCESS_TOKEN -- npx -y @modelcontextprotocol/server-github",
    },
    remove: {
      description: "Propose removing one MCP server from the person's DAEX registry: a card in this chat asks them, in every permission mode. On yes it leaves their account on every machine, with its saved values and sign-in. Blocks until they answer. Returns {name, removed: true, next} | {name, removed: false, declined: true}. Only when the person asked for it. This chat's agent keeps the server's tools until the person presses Refresh chat. GitHub, Linear and Jira are DAEX integrations, not servers: link their settings page (ade://settings/integrations.github, .linear, .jira) instead.",
      input: "object { name: string, reason?: string, timeoutMs?: number }",
      example: "daex mcp servers remove stripe --reason \"You asked to disconnect Stripe\"",
    },
    chatStatus: {
      description: "Name the registry servers that are on for one chat but that its running agent did not start with (missing; it loads them after Refresh chat), and the servers it started with that were since removed or turned off (removed; Refresh chat unloads them). Empty when the chat has no running agent.",
      input: "object { chatSessionId: string }",
    },
  },
  project_secret: {
    request: {
      description: "Ask the person in this chat for a project secret through the private secret card, and save their answer to this project's secrets in Passwords & Secrets. Blocks until they save, keep the existing value, or decline. Returns {name, saved: true, replaced} | {name, saved: false, kept: true} | {name, saved: false, declined: true}; the value is never returned, logged, or written to the transcript. Use this instead of asking a person to paste a secret into chat.",
      input: "object { name: string, reason: string, generate?: boolean, timeoutMs?: number }",
      example: "daex secrets request GITHUB_WEBHOOK_SECRET --reason \"Signs GitHub deliveries to your triage webhook\" --generate",
    },
    list: {
      description: "List the secrets this project's commands get (Passwords & Secrets: those for every project, then this project's own) by name and metadata, never values.",
      input: "no input",
      example: "daex secrets list --text",
    },
    get: {
      description: "Read one DAEX project secret value. The person only, in the desktop app; agents run a command with the secrets instead (`project_secret.exec`, `daex secrets exec -- <command>`).",
      input: "object { name: string }",
      example: "daex secrets exec -- ./scripts/deploy.sh",
    },
    set: {
      description: "Create or replace one of this project's secrets in Passwords & Secrets. `storage: \"device\"` keeps it on this computer only.",
      input: "object { name: string, value: string, storage?: \"account\" | \"device\" }",
      example: "daex secrets set STRIPE_API_KEY --value sk_test_...",
    },
    copy: {
      description: "Copy another project's own secrets into this project in one call, never returning a value. `from` is that project's folder on this machine or its repository (owner/name, GitHub URL). Every check runs before the first write. A name this project already has is skipped and reported unless `overwrite`. Each secret keeps its place (account or this computer only). Returns {from, copied, replaced, skipped} (names). Only the person (the desktop) or a DAEX MCP app with full access may copy; a chat's agent is refused, because a copy would move another project's values into this one.",
      input: "object { from: string, names?: string[], overwrite?: boolean }",
      example: "daex secrets copy --from owner/other-repo --names STRIPE_API_KEY,SENTRY_DSN",
    },
    delete: {
      description: "Delete one of this project's own secrets (a secret for every project is left alone).",
      input: "object { name: string, confirmName: string }",
      example: "daex secrets delete STRIPE_API_KEY",
    },
  },
  analytics: {
    capture: {
      description: "Capture one privacy-bounded DAEX product event. Event names and properties are strictly allowlisted and quota limited.",
      input: "object { event, surface, properties?, projectId?, sessionId?, clientEventId?, occurredAt?, dedupeKey?, minimumIntervalMs? }",
      example: "daex actions run analytics.capture --input-json '{\"event\":\"ade_screen_viewed\",\"surface\":\"tui\",\"properties\":{\"screen\":\"details_help\"}}'",
    },
    getStatus: {
      description: "Read anonymous product analytics configuration and local daily budget counters.",
      input: "no input",
      example: "daex actions run analytics.getStatus --text",
    },
  },
  ai: {
    getProviderContextInventory: {
      description:
        "List what a provider's agent receives when a lane chat starts on this machine: DAEX's own prompt pieces (exact), "
        + "the user's and the project's instruction files, memory, skills, agents, plugins and MCP servers (estimated; no config values), "
        + "and the median first-turn context of the last 30 days' chats. Read-only.",
      input: `object { provider: ${providerContextProviderInput}, laneId?: string (defaults to the primary lane) }`,
      example: "daex actions run ai.getProviderContextInventory --input-json '{\"provider\":\"claude\"}' --json",
    },
  },
  usage: {
    getAdeUsageStats: {
      description:
        "Read token, cost, and activity stats. `scope` picks the reach: \"account\" merges every machine on the DAEX account, \"machine\" is this machine only, \"project\" is the open project's share of it.",
      input:
        "object { preset?: \"today\" | \"7d\" | \"30d\" | \"year\" | \"all\", since?: ISO string, until?: ISO string, scope?: \"account\" | \"machine\" | \"project\", force?: boolean }",
      example: "daex usage stats --range 30d --scope account --text",
    },
    getCostBreakdown: {
      description:
        "Rank DAEX chat spend by chat, lane, or account from the per-turn ledger: API-equivalent value, dollars billed to API keys, and plan value covered by subscriptions. Chats and lanes are the open project's; accounts are the machine's. The ledger keeps three months.",
      input:
        "object { by: \"chat\" | \"lane\" | \"account\", preset?: \"today\" | \"7d\" | \"30d\" | \"year\" | \"all\", since?: ISO string, until?: ISO string, laneId?: string (with by: chat, one lane's chats), limit?: number (max 200) }",
      example: "daex usage stats --by lane --range 30d --text",
    },
    getModelDetail: {
      description:
        "One model's cost, tokens, cost per million tokens, cache hit rate, daily trend, cost split by token type and speed, and the price DAEX bills it at (custom, list, or fallback).",
      input:
        "object { provider: string, model: string (as the stats name it), preset?: \"today\" | \"7d\" | \"30d\" | \"year\" | \"all\", since?: ISO string, until?: ISO string, scope?: \"account\" | \"machine\" | \"project\" }",
      example: "daex usage stats --model claude-opus-5-5 --text",
    },
    getModelPriceOverrides: {
      description: "The token prices and \"Map to\" model mappings set on this machine.",
      input: "object {}",
      example: "daex usage prices --text",
    },
    setModelPriceOverride: {
      description:
        "Set or clear this machine's price for a model (USD per million tokens), or map a model id onto another model so its usage counts and prices as that model. Re-prices history in the background.",
      input:
        "object { model: string, price?: { input: number, output: number, cacheRead?: number, cacheWrite?: number } | null (null = automatic), mapTo?: string | null (null = no mapping) }",
      example: "daex usage prices set my-preview-model --map-to claude-opus-5-5",
    },
    getTurnUsageSummary: {
      description:
        "Read this machine's per-turn usage ledger: tokens, cache hit ratio, provider cost, and API-list-price cost by provider, account, and model, plus what one percent of each subscription window has cost in DAEX turns.",
      input:
        `object { days?: number (1-${ADE_TURN_USAGE_MAX_DAYS}, default ${ADE_TURN_USAGE_DEFAULT_DAYS}), groupBy?: ${ADE_TURN_USAGE_GROUP_BY.map((value) => JSON.stringify(value)).join(" | ")} (default ${JSON.stringify(DEFAULT_ADE_TURN_USAGE_GROUP_BY)}), recent?: number (newest rows of the calling project to include, max ${ADE_TURN_USAGE_MAX_RECENT}) }`,
      example: "daex usage turns --days 14 --text",
    },
    getModelRoutes: {
      description:
        "List every route (harness × model × effort) this machine can run, rated from the model registry: expected coding-agent score, cost and time per task, speed, and who bills it. Registry data is based on Artificial Analysis (artificialanalysis.ai).",
      input: "object { provider?: \"claude\" | \"codex\" | \"opencode\" | \"cursor\", limit?: number }",
      example: "daex router routes --provider claude --text",
    },
    getModelCatalog: {
      description:
        "List every model this machine can run with its full model registry profile: Intelligence Index and every per-eval score, domain and personality indices, modalities, license, speed, list prices, Coding Agent Index rows and linked speech leaderboard rows, plus the harness and who bills it (plan, metered, free). Registry data is based on Artificial Analysis (artificialanalysis.ai).",
      input: "object { provider?: \"claude\" | \"codex\" | \"opencode\" | \"cursor\" }",
      example: "daex models catalog --text",
    },
    getModelSheet: {
      description:
        "List every model this machine can run, grouped by model family and organized by the kind of task it suits: a 0-1 score per task kind (question, research, review, small_edit, feature, debugging, refactor, writing, vision) at each measured effort, the best effort per kind, speed and cost tiers, billing and harness, how unmatched names were matched, and plain-English notes (summary, strengths, weaknesses, best for, avoid for). Registry data is based on Artificial Analysis (artificialanalysis.ai).",
      input: "object { provider?: \"claude\" | \"codex\" | \"opencode\" | \"cursor\" }",
      example: "daex models sheet --text",
    },
    previewModelRoute: {
      description:
        "Show which route the model router would pick for one task, given the model that would run it, without running anything. Uses live plan windows and burn rates.",
      input:
        "object { description: string, provider: string, model: string, reasoningEffort?: string, agentType?: string, kind?: \"read_only\" | \"review\" | \"test_run\" | \"light_edit\" | \"heavy_edit\" | \"lead\" | \"unknown\" }",
      example: "daex router pick \"summarize how sync works\" --provider claude --model claude-opus-5-5 --text",
    },
    getRouterShadowSummary: {
      description:
        "Summarize the shadow router: for each subagent that started, the route it would have picked instead, the estimated saving, and why it kept the original.",
      input: "object { days?: number (1-90, default 7) }",
      example: "daex router shadow --days 7 --text",
    },
    getRouterEfficiency: {
      description:
        "Report what the router would have saved: it replays every chat thread from the turn ledger at its free switch points and prices the router's pick against what really ran, then summarizes the shadow-logged subagents. Dollars are list prices and the saving is an estimate.",
      input: "object { days?: number (1-90, default 7) }",
      example: "daex router efficiency --days 7 --text",
    },
    refreshModelRegistry: {
      description: "Fetch the newest model registry from the DAEX account directory (signed-in accounts only).",
      input: "object { force?: boolean }",
      example: "daex router refresh --text",
    },
    getUsageLimits: {
      description:
        "Read how much of each subscription window is left on this machine, per account: percent left, reset time, pace, "
        + "how old the reading is, whether the account can take a chat, the account id `daex chat create --instance` takes, "
        + "and which account the asking chat runs on. Reads the cached poll; never refreshes.",
      input: "object { provider?: string, chatSessionId?: string }",
      example: "daex usage limits --text",
    },
    getUsageSnapshot: {
      description:
        "Read provider rate-limit windows and spend controls. Account-tied, so it takes no scope.",
      input: "no input",
      example: "daex actions run usage.getUsageSnapshot --text",
    },
  },
  lane: {
    getDependencyStatus: {
      description:
        "Read the lockfiles in this machine's main checkout (npm, pnpm, yarn, bun, CocoaPods, Bundler, Poetry, uv, Pipenv, Composer, Cargo, Go, SwiftPM), "
        + "whether each one is installed and whether it changed after the last install, the one-line update command for this machine, "
        + "and the project's default lane template. Reads only; never installs.",
      input: "object { refresh?: boolean } (refresh skips the 20 s cache)",
      example: "daex lanes deps --text",
    },
    acknowledgeDependencyStatus: {
      description:
        "Mark the current lockfiles as installed for tools DAEX cannot watch (tracksInstall: false: bun, Bundler, Python tools). "
        + "Tools with an install record clear by themselves when the install finishes.",
      input: "object { lockfiles?: string[] } (paths relative to the main checkout; omit for all)",
      example: "daex lanes action acknowledgeDependencyStatus --input-json '{\"lockfiles\":[\"Gemfile.lock\"]}'",
    },
    listTemplates: {
      description: "List this machine's lane templates for the project. Templates live in this machine's local.yaml (in the project's data folder) and never sync; add --machine to read another machine's.",
      input: "none",
      example: "daex lanes templates list --text",
    },
    getTemplate: {
      description: "Read one lane template.",
      input: "object { templateId: string }",
      example: "daex lanes templates show ade-lane --json",
    },
    getDefaultTemplate: {
      description: "Read the id of the template every new lane on this machine runs, or null.",
      input: "none",
      example: "daex lanes templates default --text",
    },
    setDefaultTemplate: {
      description: "Choose the template every new lane on this machine runs. Pass null to stop running one.",
      input: "object { templateId: string | null }",
      example: "daex lanes templates default ade-lane",
    },
    saveTemplate: {
      description:
        "Create or replace a lane template on this machine. Steps run in this order: envFiles, docker, dependencies (each command runs directly, "
        + "without a shell, in its cwd), mountPoints, copyPaths (from the main checkout), setupScript "
        + "(shell commands; injectPrimaryPath sets $PRIMARY_WORKTREE_PATH). Each command may run 20 minutes.",
      input:
        "object { template: { id: string, name: string, description?, envFiles?: [{ source, dest, vars? }], dependencies?: [{ command: string[], cwd? }], "
        + "copyPaths?: [{ source, dest? }], envVars?: Record<string,string>, portRange?: { start, end }, "
        + "setupScript?: { commands?: string[], unixCommands?: string[], macosCommands?: string[], linuxCommands?: string[], windowsCommands?: string[], scriptPath?, unixScriptPath?, macosScriptPath?, linuxScriptPath?, windowsScriptPath?, injectPrimaryPath?: boolean } } }",
      example: "daex lanes templates save --json '{\"id\":\"web\",\"name\":\"Web\",\"dependencies\":[{\"command\":[\"npm\",\"install\"],\"cwd\":\"apps/web\"}]}'",
    },
    applyTemplate: {
      description: "Run a template's setup in an existing lane and wait for it to finish (up to 45 minutes). Returns each step's status and error.",
      input: "object { laneId: string, templateId: string }",
      example: "daex lanes templates apply ade-lane --lane <lane> --text",
    },
    deleteTemplate: {
      description: "Delete a lane template on this machine.",
      input: "object { templateId: string }",
      example: "daex lanes templates delete ade-lane",
    },
    initEnv: {
      description: "Run the project's lane environment setup (no template) in a lane and wait for it to finish.",
      input: "object { laneId: string }",
      example: "daex lanes action initEnv --arg laneId=<lane>",
    },
    getReclaimRisk: {
      description: "Preview what DAEX can safely remove for one lane, including estimated bytes and any blocked reasons.",
      input: "object { laneId: string }",
      example: "daex lanes reclaim-preview lane-123 --text",
    },
    archiveAndReclaim: {
      description: "Archive a lane and remove only its DAEX-managed local worktree and generated data. The lane, branch, chat, and metadata remain.",
      input: "object { laneId: string, confirmation: \"RECLAIM\", forceDirty?: boolean }",
      example: "daex lanes archive-and-reclaim lane-123 --confirm RECLAIM --text",
    },
    cloudStartBranch: {
      description: "Before a DAEX Cloud lane starts: whether the branch it starts from is on GitHub, and how many local commits no remote has. push=true means push it first.",
      input: "object { start?: { from: \"default\" | \"primary\" | \"branch\", branch?, on: \"remote\" | \"local\" }, branchRef?: string }",
      example: "daex actions run lane.cloudStartBranch --input-json '{\"start\":{\"from\":\"branch\",\"branch\":\"feature\",\"on\":\"local\"}}'",
    },
    pushCloudStartBranch: {
      description: "Push the branch a DAEX Cloud lane starts from to origin, so the new computer can clone it. Answers the check again after the push.",
      input: "object { start?: { from, branch?, on }, branchRef?: string }",
      example: "daex actions run lane.pushCloudStartBranch --input-json '{\"branchRef\":\"feature\"}'",
    },
    unarchive: {
      description: "Restore an archived lane and safely recreate its managed worktree when it was reclaimed.",
      input: "object { laneId: string }",
      example: "daex lanes unarchive lane-123 --text",
    },
  },
  chat: {
    ensureCtoSession: {
      description: "Open the project's CTO chat, or make it when there is none. It always answers with that one chat, and puts it on the model and effort given, or on the CTO's own settings, unless it is mid-turn. It does not free a CTO that is stuck: run cto_state.refreshContext for that.",
      input: "object { modelId?: string, reasoningEffort?: string }",
      example: "daex --role cto actions run chat.ensureCtoSession --json",
    },
    startLaunch: {
      description: "Launch a chat (or prepare a CLI lane) in a brand-new lane: reserves the chat and lane ids, returns at once, then fetches the base, checks out the worktree, applies the default lane template, creates the chat and sends the opening message. Progress streams as chat_launch_event.",
      input: "object { launchId: uuid, prompt: string, kind?: \"chat\" | \"cli\" (default chat), mode?: \"foreground\" | \"background\" (default foreground), laneId?: uuid, laneName?, laneConfig?: { mode: \"new\" | \"existing\", start?: { from: \"default\" | \"primary\" | \"branch\", branch? (from branch), on: \"remote\" | \"local\" | \"uncommitted\" } (new; default: the project's new-lane defaults), branchRef? (existing), pullRequestUrl? (existing: link the lane to that PR), templateId?, color?, linearIssue?, githubIssue? (new), jiraIssue? (new) } (default: a new lane with the project's new-lane defaults), title?, displayPrompt?, attachments?, provider?, modelId?, chat?: { create: <chat.createSession args without laneId>, message: <chat.sendMessage args without sessionId> } (required for kind chat) }",
      example: "daex actions run chat.startLaunch --input-json '{\"kind\":\"chat\",\"mode\":\"background\",\"launchId\":\"6f1c…\",\"prompt\":\"fix the flaky test\",\"chat\":{\"create\":{\"provider\":\"codex\",\"model\":\"openai/gpt-5.6-sol\"},\"message\":{\"text\":\"fix the flaky test\"}}}'",
    },
    listLaunches: {
      description: "List new-lane launches this brain is running or recently finished.",
      input: "none",
      example: "daex actions run chat.listLaunches --json",
    },
    cancelLaunch: {
      description: "Cancel a new-lane launch and fully delete what it created: the chat, the lane's worktree, and its local and remote branch. A lane imported from an existing branch keeps that branch.",
      input: "object { launchId: uuid }",
      example: "daex actions run chat.cancelLaunch --input-json '{\"launchId\":\"6f1c…\"}'",
    },
    getLaunch: {
      description: "Read one new-lane launch's current snapshot (stages, phase, lane, chat).",
      input: "object { launchId: uuid }",
      example: "daex actions run chat.getLaunch --input-json '{\"launchId\":\"6f1c…\"}' --json",
    },
    retryLaunch: {
      description: "Retry a failed new-lane launch from its first unfinished stage.",
      input: "object { launchId: uuid }",
      example: "daex actions run chat.retryLaunch --input-json '{\"launchId\":\"6f1c…\"}'",
    },
    startLaunchNow: {
      description: "Start a new-lane launch's agent without waiting for the rest of its lane environment setup (also 'Start anyway' after an environment failure).",
      input: "object { launchId: uuid }",
      example: "daex actions run chat.startLaunchNow --input-json '{\"launchId\":\"6f1c…\"}'",
    },
    queueLaunchMessage: {
      description: "Queue a message for a new-lane launch whose chat is still being set up; it is sent in order once the agent starts.",
      input: "object { launchId: uuid, text: string, displayText?, attachments?, contextAttachments?, clientSendId?: string }",
      example: "daex actions run chat.queueLaunchMessage --input-json '{\"launchId\":\"6f1c…\",\"text\":\"also check CI\"}'",
    },
    completeLaunchClient: {
      description: "Report the CLI session a client started for a CLI new-lane launch (or the error that stopped it).",
      input: "object { launchId: uuid, sessionId?: string, error?: string }",
      example: "daex actions run chat.completeLaunchClient --input-json '{\"launchId\":\"6f1c…\",\"sessionId\":\"pty-1\"}'",
    },
    createSession: {
      description: "Create a persistent DAEX Work chat session.",
      input: "object { laneId?, provider?, model/modelId (required from an agent), reasoningEffort?, permissionMode?, fastMode?, title?, surface? }",
      example: "daex actions run chat.createSession --input-json '{\"laneId\":\"lane-1\",\"provider\":\"codex\",\"model\":\"openai/gpt-5.6-sol\",\"reasoningEffort\":\"xhigh\",\"permissionMode\":\"full-auto\",\"fastMode\":false}'",
    },
    getAvailableModels: {
      description: "List available chat models, optionally filtered by provider.",
      input: "object { provider?: \"claude\" | \"codex\" | \"cursor\" | \"droid\" | \"copilot\" | \"opencode\" }",
      example: "daex actions run chat.getAvailableModels --input-json '{\"provider\":\"codex\"}'",
    },
    getSessionSummary: {
      description: "Read one chat session summary, plus the IANA timeZone of the DAEX brain that produced its timestamps.",
      input: "scalar sessionId string, positional argsList [sessionId], or object { sessionId }",
      example: "daex actions run chat.getSessionSummary --scalar chat-123",
    },
    getTurnStatus: {
      description: "Read live turn status for one chat: RUNNING, BLOCKED, or IDLE.",
      input: "scalar sessionId string, positional argsList [sessionId], or object { sessionId }",
      example: "daex actions run chat.getTurnStatus --scalar chat-123",
    },
    getChatEvents: {
      description: "What happened to a chat since a cursor (turn starts and ends, input needed, errors), answered at once. Pass the returned cursor back as since.",
      input: "object { sessionId: string, since?: number, limit?: number }",
      example: "daex chat events chat-123 --since 412 --json",
    },
    armWebhook: {
      description: "POST to a public https URL each time a chat goes idle, needs input or fails. Retries a failed POST; lasts 7 days.",
      input: "object { sessionId: string, url: string, token?: string }",
      example: "daex chat notify chat-123 --url https://example.com/hook --token-stdin",
    },
    listPendingInputs: {
      description: "List the questions and approvals a chat is blocked on right now, with each item id, kind, questions and options. Empty after a restart: the provider request died with the process.",
      input: "object { sessionId: string }",
      example: "daex chat pending chat-123 --text",
    },
    respondToInput: {
      description: "Answer a chat's pending question or approval (an item from listPendingInputs). Unblocks a chat whose sends are refused with \"Answer or decline the pending request\". Cards only the person may answer (screen-control consent) are refused to agents.",
      input: "object { sessionId: string, itemId: string, decision?: \"accept\" | \"accept_for_session\" | \"decline\" | \"cancel\" (default decline: send accept to answer a question), answers?: { [questionId]: string | string[] } (option values or free text; \"selection\" for a model pick), responseText?: string (free answer, or the reason for a decline) }",
      example: "daex chat respond chat-123 --option 2   (or: daex actions run chat.respondToInput --input-json '{\"sessionId\":\"chat-123\",\"itemId\":\"item-1\",\"decision\":\"accept\",\"answers\":{\"q1\":\"staging\"}}')",
    },
    clearAsk: {
      description: "Take back a \"Needs you\" hand this chat raised with `daex chat ask`. Clears only the agent-raised marker: a hand the user raised, the turn-end inference, and a provider question card are left alone. Use it when you asked and then kept working anyway, so the row stops claiming it is blocked on the user.",
      input: "object { sessionId: string }",
      example: "daex chat ask --clear",
    },
    createScheduledWork: {
      description: "Create durable scheduled work for an eligible chat or tracked provider CLI session. Use delaySeconds or runAt for one-shot wakeups; five-field cron uses the DAEX brain machine's local timezone.",
      input: "object { sessionId?: string, prompt: string, exactly one of cron?: string | runAt?: ISO 8601 string with offset/Z | delaySeconds?: positive integer, recurring?: boolean, reason?: string }",
      example: "daex actions run chat.createScheduledWork --input-json '{\"delaySeconds\":720,\"prompt\":\"Check CI and report\"}' --text",
    },
    listScheduledWork: {
      description: "List DAEX-managed durable wakeups, cron jobs, and loops, optionally for one chat.",
      input: "object { sessionId?: string, includeTerminal?: boolean }",
      example: "daex actions run chat.listScheduledWork --input-json '{\"sessionId\":\"chat-123\"}' --text",
    },
    getScheduledWorkState: {
      description: "Read pause state, next wake time, and active durable jobs for an eligible chat or tracked provider CLI session.",
      input: "object { sessionId: string }",
      example: "daex actions run chat.getScheduledWorkState --input-json '{\"sessionId\":\"chat-123\"}' --text",
    },
    cancelScheduledWork: {
      description: "Cancel one DAEX-managed scheduled job. Claude cron cancellation is also requested through CronDelete.",
      input: "object { sessionId: string, scheduleId: string }",
      example: "daex actions run chat.cancelScheduledWork --input-json '{\"sessionId\":\"chat-123\",\"scheduleId\":\"cron-abc\"}' --text",
    },
    resumeUsageLimitNow: {
      description: "Send the usage-limit continue prompt now instead of waiting for the published reset. Cancels the armed auto-resume row and clears the paused streak.",
      input: "object { sessionId: string }",
      example: "daex actions run chat.resumeUsageLimitNow --input-json '{\"sessionId\":\"chat-123\"}' --text",
    },
    continueUsageLimitOnAlternate: {
      description: "Continue a usage-limited chat on another signed-in account that still has room. Starts a new chat; the original thread stays parked.",
      input: "object { sessionId: string }",
      example: "daex actions run chat.continueUsageLimitOnAlternate --input-json '{\"sessionId\":\"chat-123\"}' --text",
    },
    switchAccount: {
      description: "Move a Claude or Codex chat to another signed-in account of the same provider. Same chat and thread; the next turn runs on that account. Refused while a turn runs. Account ids come from `daex providers accounts list`.",
      input: "object { sessionId: string, instanceId: string }",
      example: "daex actions run chat.switchAccount --input-json '{\"sessionId\":\"chat-123\",\"instanceId\":\"claude-2\"}' --text",
    },
    getFallbackChain: {
      description: "Read a chat's fallback chain (the backup models it moves down at a usage limit) and its live state: the step it is on, the model it returns to and when. Same as `daex chat fallback show`.",
      input: "object { sessionId: string }",
      example: "daex actions run chat.getFallbackChain --input-json '{\"sessionId\":\"chat-123\"}' --json",
    },
    setFallbackChain: {
      description: "Set or clear a chat's fallback chain. At a usage limit (and, per chain, at the other failures named in `triggers`) the chat moves to the next step that can run, keeps the conversation and continues. `triggers` absent keeps the chain's current ones; usage_limit is always on. Up to 6 steps; account rules only on Claude and Codex steps. "
        + `On the CTO, steps must be ${fallbackProviderListText(CTO_LIVE_REDIRECT_PROVIDERS)} models. `
        + "Refused on subagents and side chats. A later model change by a person or an agent removes the chain.",
      input: "object { sessionId: string, chain: { steps: [{ modelId: string, reasoningEffort?: string, account?: \"auto\" | <account id or email> }], end?: \"wait\" | \"stop\", returnWhenReset?: boolean, triggers?: (\"usage_limit\" | \"overloaded\" | \"model_unavailable\" | \"budget\" | \"access\" | \"cli_missing\")[] } | null }",
      example: "daex actions run chat.setFallbackChain --input-json '{\"sessionId\":\"chat-123\",\"chain\":{\"steps\":[{\"modelId\":\"openai/gpt-6.2-sol\",\"reasoningEffort\":\"high\"}],\"end\":\"wait\",\"returnWhenReset\":true}}' --json",
    },
    listCliChildSessions: {
      description: "List tracked CLI sessions spawned with a parent chat (`daex new chat --mode cli --parent …`), with status, exit code, lane, and parent. `chat.getTurnStatus` and `chat.readTranscript` also answer for these ids.",
      input: "object { laneId?: string, parentSessionId?: string, includeArchived?: boolean }  (archived hidden by default)",
      example: "daex actions run chat.listCliChildSessions --input-json '{\"parentSessionId\":\"chat-123\"}' --json",
    },
    readTranscript: {
      description: "Read a bounded recent window of user/assistant messages for any project-backed chat on this machine. For a tracked CLI session id it returns the CLI's last message and terminal tail instead.",
      input: "object { sessionId: string, limit?: number, maxChars?: number, since?: ISO timestamp }",
      example: "daex actions run chat.readTranscript --input-json '{\"sessionId\":\"chat-123\",\"limit\":20,\"maxChars\":8000}'",
    },
    readTranscriptPage: {
      description: "Read a bounded page of recent or older user/assistant messages for any project-backed chat on this machine.",
      input: "object { sessionId: string, beforeOffset?: number, limit?: number, maxChars?: number }",
      example: "daex actions run chat.readTranscriptPage --input-json '{\"sessionId\":\"chat-123\",\"beforeOffset\":4096,\"limit\":20,\"maxChars\":8000}'",
    },
    readToolOutput: {
      description: "Read one tool call's or command's stored output from a chat, by the transcript sequence a compact replay prints after # on its line. Replays leave tool output out; this reads one back.",
      input: "object { sessionId: string, sequence: number, maxChars?: number }  (maxChars default 20000, cut from the start)",
      example: "daex actions run chat.readToolOutput --input-json '{\"sessionId\":\"chat-123\",\"sequence\":412}'",
    },
    getChatEventHistory: {
      description: "Read the recent raw chat event stream, including scheduled work, transcript retractions, tool calls, and metadata events.",
      input: "object { sessionId: string, maxEvents?: number, maxBytes?: number } or argsList [sessionId, options?]",
      example: "daex actions run chat.getChatEventHistory --input-json '{\"sessionId\":\"chat-123\",\"maxEvents\":128}' --json",
    },
    getChatEventHistoryPage: {
      description: "Page older raw chat events before an event-history byte offset; or, with aroundSequence, a window around one event with cursors both ways; or, with afterOffset, the newer page from that offset.",
      input: "object { sessionId: string, beforeOffset: number, maxBytes?: number, aroundSequence?: number, afterOffset?: number } or argsList [sessionId, options]",
      example: "daex actions run chat.getChatEventHistoryPage --input-json '{\"sessionId\":\"chat-123\",\"beforeOffset\":4096,\"maxBytes\":65536}' --json",
    },
    openBundle: {
      description: "Batched remote chat-open read returning event history plus optional session summary/list, AI status, project config, and slash commands in one round trip.",
      input: "object { sessionId: string, laneId?: string, maxEvents?: number, maxBytes?: number, afterOffset?: number, historyGeneration?: number, includeSummary?: boolean, includeSessions?: boolean, includeAiStatus?: boolean, includeProjectConfig?: boolean, includeSlashCommands?: boolean, provider?: string }",
      example: "daex actions run chat.openBundle --input-json '{\"sessionId\":\"chat-123\",\"maxEvents\":1000,\"includeAiStatus\":true}' --json",
    },
    sendMessage: {
      description: "Send a user message to a chat session; provider dispatch continues asynchronously.",
      input: "object { sessionId: string, text: string, attachments?, clientSendId?: string (one per send; a retry with the same id is not sent twice) }",
      example: "daex actions run chat.sendMessage --input-json '{\"sessionId\":\"chat-123\",\"text\":\"next step\"}'",
    },
    getClaudePluginUi: {
      description: "Read what Claude Code mods draw for a chat right now: status lines, the latest toast, the band above the prompt and open panes. User clients only.",
      input: "object { sessionId: string }",
      example: "daex actions run chat.getClaudePluginUi --input-json '{\"sessionId\":\"chat-123\"}' --json",
    },
    actOnClaudePluginUi: {
      description: "Press a button, submit a field, pick an option or close a pane that a Claude Code mod drew. Names the generation and the control from getClaudePluginUi. User clients only.",
      input: "object { sessionId: string, generation: number, kind: \"press\" | \"input\" | \"select\" | \"closePane\", target?: { plugin, handle }, key?, value?, site?: { component: \"AbovePrompt\" } | { component: \"Pane\", paneId }, paneId? }",
      example: "daex actions run chat.actOnClaudePluginUi --input-json '{\"sessionId\":\"chat-123\",\"generation\":1,\"kind\":\"press\",\"target\":{\"plugin\":\"my-mod\",\"handle\":42}}' --json",
    },
    getCopilotShellAuthPrompts: {
      description: "Read the shell password prompts open on a Copilot chat (which program asked, its prompt, command and folder; never an answer). A read tells the chat someone is there. User clients only.",
      input: "object { sessionId: string }",
      example: "daex actions run chat.getCopilotShellAuthPrompts --input-json '{\"sessionId\":\"chat-123\"}' --json",
    },
    answerCopilotShellAuthPrompt: {
      description: "Answer or cancel one shell password prompt on a Copilot chat. The value goes only to the program that asked; it is never stored or logged. User clients only.",
      input: "object { sessionId: string, promptId: string, action: \"accept\" | \"cancel\", value?: string (with accept) }",
      example: "daex actions run chat.answerCopilotShellAuthPrompt --input-json '{\"sessionId\":\"chat-123\",\"promptId\":\"p-1\",\"action\":\"cancel\"}' --json",
    },
    listThreadComments: {
      description: "List a chat's pending thread comments (the user's unsent notes on parts of agent replies). User clients only.",
      input: "object { sessionId: string }",
      example: "daex actions run chat.listThreadComments --input-json '{\"sessionId\":\"chat-123\"}' --json",
    },
    createThreadComment: {
      description: "Pin a pending comment to part of an agent reply. It goes with the user's next send. User clients only.",
      input: "object { sessionId: string, messageKey: string, messageExcerpt: string, anchor: { kind: \"text\", quote, prefix, suffix } | { kind: \"table_row\", tableIndex, rowIndex, headers, cells } | { kind: \"media\", mediaKind: \"image\" | \"video\", source, label, mediaIndex }, body: string, clientId?: string (a repeat returns the comment it made) }",
      example: "daex actions run chat.createThreadComment --input-json '{\"sessionId\":\"chat-123\",\"messageKey\":\"message:m1\",\"messageExcerpt\":\"Here is the plan\",\"anchor\":{\"kind\":\"text\",\"quote\":\"step two\",\"prefix\":\"\",\"suffix\":\"\"},\"body\":\"skip this\"}'",
    },
    updateThreadComment: {
      description: "Edit a pending thread comment, or hold it back from the next send. User clients only.",
      input: "object { sessionId: string, commentId: string, body?: string, includeInNextSend?: boolean }",
      example: "daex actions run chat.updateThreadComment --input-json '{\"sessionId\":\"chat-123\",\"commentId\":\"c-1\",\"includeInNextSend\":false}'",
    },
    deleteThreadComment: {
      description: "Delete a pending thread comment. User clients only.",
      input: "object { sessionId: string, commentId: string }",
      example: "daex actions run chat.deleteThreadComment --input-json '{\"sessionId\":\"chat-123\",\"commentId\":\"c-1\"}'",
    },
    messageSession: {
      description: "Deliver a message to a chat using DAEX-normalized routing: auto steers active turns, wakes idle chats, queues non-urgent context, or interrupts and replaces.",
      input: "object { sessionId: string, text: string, kind?: \"auto\" | \"queue\" | \"wake\" | \"interrupt-replace\", attachments?, contextAttachments?, metadata?, clientSendId?: string (one per send; a retry with the same id is not delivered twice) }",
      example: "daex actions run chat.messageSession --input-json '{\"sessionId\":\"chat-123\",\"kind\":\"auto\",\"text\":\"use this context\"}'",
    },
    modelCatalog: {
      description: "Read the provider/model catalog, including reasoning tiers and fast service tiers.",
      input: "object { mode?: \"cached\" | \"refresh-stale\" | \"force\", refreshProvider?: string, cursorSource?: string, userRefresh?: boolean }",
      example: "daex actions run chat.modelCatalog --input-json '{\"mode\":\"cached\"}' --json",
    },
    resolveSmartLinkPreview: {
      description: "Resolve a safe, bounded title and favicon preview for a pasted chat URL.",
      input: "object { url: string }",
      example: "daex actions run chat.resolveSmartLinkPreview --input-json '{\"url\":\"https://github.com/owner/repo/pull/123\"}' --json",
    },
    resolveSmartLinkImage: {
      description: "Fetch a link preview's og:image (public hosts only, max 256 KiB, bitmap image types) as a data URL; null when unavailable.",
      input: "object { url: string }",
      example: "daex actions run chat.resolveSmartLinkImage --input-json '{\"url\":\"https://example.com/og.png\"}' --json",
    },
    getMcpApp: {
      description: "Read the MCP App a tool call produced: its HTML page, the network origins it declared, and the tool input and result it replays.",
      input: "object { sessionId: string, itemId: string }",
      example: "daex actions run chat.getMcpApp --input-json '{\"sessionId\":\"<chat>\",\"itemId\":\"<tool call id>\"}' --json",
    },
    mcpAppRequest: {
      description: "User clients only. Pass one request from an MCP App's frame (tools/call or resources/read) to the server the app came from, through the chat's live session. A tool not marked read-only asks the user first.",
      input: "object { sessionId: string, itemId: string, method: \"tools/call\" | \"resources/read\", params: object }",
      example: "daex actions run chat.mcpAppRequest --input-json '{\"sessionId\":\"<chat>\",\"itemId\":\"<tool call id>\",\"method\":\"resources/read\",\"params\":{\"uri\":\"ui://server/page.html\"}}' --json",
    },
    listMcpAppGrants: {
      description: "List the tools the user always allows for the MCP server an app came from, in this project.",
      input: "object { sessionId: string, itemId: string }",
      example: "daex actions run chat.listMcpAppGrants --input-json '{\"sessionId\":\"<chat>\",\"itemId\":\"<tool call id>\"}' --json",
    },
    revokeMcpAppGrant: {
      description: "User clients only. Take back one \"always allow\" answer for a tool of the MCP server an app came from.",
      input: "object { sessionId: string, itemId: string, tool: string }",
      example: "daex actions run chat.revokeMcpAppGrant --input-json '{\"sessionId\":\"<chat>\",\"itemId\":\"<tool call id>\",\"tool\":\"add_item\"}' --json",
    },
    resolveSourceFavicons: {
      description: "Fetch the favicons of Sources domains from the sites themselves (HTTPS, public hosts only, cached 7 days) as data URLs; null when a site has none.",
      input: "object { domains?: string[] (max 48), domain?: string, url?: string }",
      example: "daex actions run chat.resolveSourceFavicons --input-json '{\"domains\":[\"github.com\",\"zed.dev\"]}' --json",
    },
    recoverCodexTurn: {
      description: "Recover a stalled Codex turn by waiting, nudging it, retrying on the same thread, or restarting and resuming the thread.",
      input: "object { sessionId: string, turnId: string, action: \"wait\" | \"steer\" | \"interrupt_retry_same_thread\" | \"restart_resume_thread\" }",
      example: "daex actions run chat.recoverCodexTurn --input-json '{\"sessionId\":\"chat-123\",\"turnId\":\"turn-456\",\"action\":\"wait\"}'",
    },
    recoverTurn: {
      description: "Recover a stalled provider turn using DAEX's provider-neutral wait, nudge, same-runtime retry, or restart-and-resume actions.",
      input: "object { sessionId: string, turnId: string, action: \"wait\" | \"nudge\" | \"retry_same_runtime\" | \"restart_resume\" }",
      example: "daex actions run chat.recoverTurn --input-json '{\"sessionId\":\"chat-123\",\"turnId\":\"turn-456\",\"action\":\"restart_resume\"}'",
    },
    resolveUnprocessedMessage: {
      description: "Idempotently run an accepted-but-unprocessed follow-up as the next turn, or dismiss it.",
      input: "object { sessionId: string, steerId: string, action: \"run_next\" | \"dismiss\" }",
      example: "daex actions run chat.resolveUnprocessedMessage --input-json '{\"sessionId\":\"chat-123\",\"steerId\":\"steer-456\",\"action\":\"run_next\"}'",
    },
    reactToMessage: {
      description: "Put, replace, or remove (emoji: null) the person's emoji on a scout's message or on one quoted part of it. 👍 on a scout's latest question approves and starts work after a brief debounce; 👎 interrupts/asks what went wrong; other emojis stay quiet feedback.",
      input: "object { sessionId: string, targetKey: string, emoji: ChatReactionEmoji | null, part?: { id?: string, quote: string } }",
      example: "daex actions run chat.reactToMessage --input-json '{\"sessionId\":\"chat-123\",\"targetKey\":\"message:msg-456\",\"emoji\":\"👍\"}'",
    },
    recoverContinuity: {
      description: "Explicitly reconnect, reconstruct, or supersede a chat whose provider thread could not be resumed.",
      input: "object { sessionId: string, mode: \"retry_original\" | \"recover_from_history\" | \"start_new_chat\" }",
      example: "daex actions run chat.recoverContinuity --input-json '{\"sessionId\":\"chat-123\",\"mode\":\"retry_original\"}'",
    },
    startCodexRealtime: {
      description:
        "Start a Codex realtime voice conversation on a chat from a renderer WebRTC offer. "
        + "The session uses the signed-in ChatGPT account and is CTO-only.",
      input: "object { sessionId: string, sdp: string, preferences?: CodexVoicePreferences | null }",
    },
    stopCodexRealtime: {
      description: "Stop the current Codex realtime voice conversation for a chat. CTO-only.",
      input: "object { sessionId: string, token?: string }",
    },
    getCodexRealtimeState: {
      description:
        "Read the current Codex voice state and live captions for the renderer. "
        + "Captions contain spoken words, so this read is CTO-only.",
      input: "object { sessionId: string, token: string }",
    },
    launchCli: {
      description: "Start a tracked provider CLI session in a lane and type the kickoff prompt into it (what the phone's New CLI does). "
        + "An agent names the model; presetId is a Custom provider's id (`daex harness providers --text`).",
      input: "object { laneId: string, provider: string, kickoffPrompt: string, model: string (required from an agent), reasoningEffort?, "
        + "permissionMode?, droidPermissionMode?, musePermissionMode?, devinPermissionMode?, fastMode?, instanceId?, presetId?, credentialId?, title?, disposition?: \"background\" }",
      example: "daex new chat --mode cli --lane <lane> --provider codex --model openai/gpt-5.6-sol --prompt \"fix the tests\"",
    },
    handoffSession: {
      description:
        "Hand a chat to a different model. \"brief\" writes a summary and starts a fresh thread (any lane in the project); "
        + "\"fork\" carries the full transcript and must stay in the source lane. "
        + "The source may be an agent CLI session too: it hands off into a new chat, and an empty targetModelId keeps the CLI's model.",
      input: "object { sourceSessionId: string, targetModelId: string, mode?: \"brief\" | \"fork\", targetLaneId?: string | null, handoffNote?: string | null, reasoningEffort?: string | null }",
      example: "daex actions run chat.handoffSession --input-json '{\"sourceSessionId\":\"chat-123\",\"targetModelId\":\"openai/gpt-5.6-sol\",\"mode\":\"brief\"}' --json",
    },
    startSideChat: {
      description:
        "Open a chat's side chat (a read-only fork shown inside the chat, at most one per chat) with a first message, "
        + "or send the message to the side chat it already has.",
      input: "object { sessionId: string, text: string }",
      example: "daex actions run chat.startSideChat --input-json '{\"sessionId\":\"chat-123\",\"text\":\"Why did we pick Redis?\"}' --json",
    },
    endSideChat: {
      description: "End a side chat for good. Pass the side chat's id or its main chat's id; with expectedSideSessionId, it refuses when the main chat has a different side chat now.",
      input: "object { sessionId: string, expectedSideSessionId?: string }",
      example: "daex actions run chat.endSideChat --input-json '{\"sessionId\":\"chat-123\"}' --json",
    },
    setScheduledWorkItemPaused: {
      description: "Pause or resume one scheduled job on a chat, leaving its other jobs alone. Reversible; nothing is cancelled.",
      input: "object { sessionId: string, scheduleId: string, paused: boolean }",
      example: "daex actions run chat.setScheduledWorkItemPaused --input-json '{\"sessionId\":\"chat-123\",\"scheduleId\":\"cron-abc\",\"paused\":true}' --text",
    },
    runScheduledWorkNow: {
      description: "Run one scheduled job now. A recurring job keeps its next time; a one-shot is spent. Refused while the chat is busy.",
      input: "object { sessionId: string, scheduleId: string }",
      example: "daex actions run chat.runScheduledWorkNow --input-json '{\"sessionId\":\"chat-123\",\"scheduleId\":\"cron-abc\"}' --text",
    },
    setScheduledWorkPaused: {
      description: "Pause or resume every scheduled job on one chat. Reversible; nothing is cancelled.",
      input: "object { sessionId: string, paused: boolean }",
      example: "daex actions run chat.setScheduledWorkPaused --input-json '{\"sessionId\":\"chat-123\",\"paused\":true}' --text",
    },
    setSpawnKind: {
      description: "Stop a subagent's reports to the chat that started it (spawnKind \"peer\") or make it report back again (spawnKind \"subagent\"). Stopping posts a quiet note on the parent.",
      input: "object { sessionId: string, spawnKind: \"subagent\" | \"peer\" }",
      example: "daex actions run chat.setSpawnKind --input-json '{\"sessionId\":\"chat-123\",\"spawnKind\":\"peer\"}' --text",
    },
    setParent: {
      description:
        "Point a chat at a new parent chat, or detach it with parentSessionId null. Use it when a move, a deleted parent, "
        + "or a launch left the link wrong; reports go to the new parent from the next turn. spawnKind defaults to the "
        + "chat's current kind, or subagent when its old parent is gone. A chat-bound agent may change its own chat's "
        + "parent, adopt a chat whose parent is gone (or that has none), or release a chat that reports to it.",
      input: "object { sessionId: string, parentSessionId: string | null, spawnKind?: \"subagent\" | \"peer\" }",
      example: "daex actions run chat.setParent --input-json '{\"sessionId\":\"chat-123\",\"parentSessionId\":\"chat-456\"}' --text",
    },
    dismissSubagentTakeoverPrompt: {
      description: "Record that the subagent takeover banner was shown and answered or dismissed, so it does not reappear.",
      input: "object { sessionId: string }",
      example: "daex actions run chat.dismissSubagentTakeoverPrompt --input-json '{\"sessionId\":\"chat-123\"}' --text",
    },
  },
  session: {
    setSessionActivity: {
      description:
        "Agent callers must use a DAEX-bound tracked session. The target may be the caller's chat or a tracked terminal owned by that chat; "
        + "`--session` cannot target another session. Report one fixed activity label for the current turn. This is a detail inside the existing parent phase, "
        + "not a board-state change; DAEX stamps the source and update time, and null clears the report.",
      input: `object { sessionId: string, value: ${sessionActivityValueInput} | null }`,
      example: "daex actions run session.setSessionActivity --input-json '{\"sessionId\":\"chat-123\",\"value\":\"testing\"}' --text",
    },
    reportCliTurnSignal: {
      description:
        "Internal: a tracked agent CLI's own hook reports its turn (Claude's UserPromptSubmit, Stop, StopFailure, "
        + "PermissionRequest, Notification, Elicitation), the agents beside it (SubagentStart, SubagentStop, SessionEnd) "
        + "its goal (a `/goal` line, PostToolUse on SetGoal), and the one line of the prompt or reply its Work row shows; "
        + "Codex's Stop hook (`provider: \"codex\"`) sends only that reply line. "
        + "Run by `ade __ade-cli-turn-hook` from the hook DAEX adds to the launch; agents do not call it. "
        + "The runtime reads it as working, done, background work, a goal or needs you. Unknown sessions answer ok: false.",
      input: "object { sessionId: string, provider: \"claude\" | \"codex\", payload: { hook_event_name: string, prompt_id?: string, turn_id?: string, notification_type?: string, tool_name?: string, agent_id?: string, agent_type?: string, message?: string, goal_command?: \"set\" | \"clear\" | \"show\", goal_condition?: string, stop_hook_active?: \"true\", prompt_line?: string, reply_line?: string } }",
      example: "daex actions run session.reportCliTurnSignal --input-json '{\"sessionId\":\"term-123\",\"provider\":\"claude\",\"payload\":{\"hook_event_name\":\"Stop\"}}'",
    },
    moveOnBoard: {
      description:
        "Move one chat between Work-board columns. Applies the lifecycle write and stages a host-authored message the agent reacts to; "
        + "both are reversible together with session.undoBoardMove for 5 seconds. Waiting is derived and is not a target.",
      input: "object { sessionId: string, to: \"needs_you\" | \"working\" | \"done\" }",
      example: "daex session move chat-123 --to working --text",
    },
    undoBoardMove: {
      description:
        "Reverse a still-staged board move: restores the lifecycle columns and cancels the message before it is dispatched. "
        + "Refuses once the message has gone out.",
      input: "object { sessionId: string, moveId: string }",
      example: "daex actions run session.undoBoardMove --input-json '{\"sessionId\":\"chat-123\",\"moveId\":\"...\"}'",
    },
  },
  automations: {
    webhookCreateAutomation: {
      description:
        "One step: make a private webhook URL and the automation that runs on it. Returns { rule, hookId, setup } where setup has the URL, "
        + "numbered paste steps for the service, the signature/secret state, and the filters in words. Defaults come from the service named in "
        + "`preset` (GitHub/Stripe/Linear/Sentry signature format, suggested filters and prompt). modelId is the model of the chat each "
        + "delivery starts, required unless chatSessionId is set: \"this\" sends every delivery to the "
        + "calling chat as a new turn; an agent may bind only its own chat. Failures leave no URL behind.",
      input:
        "object { preset?: \"github\" | \"stripe\" | \"linear\" | \"sentry\" | \"generic\", name?: string, prompt?: string (use {{trigger.body.<path>}}), "
        + "filters?: Array<string like \"body.action=opened\" | \"headers.x-github-event=issues\" | \"body.ref~main\" | \"body.draft!=true\" | \"body.issue\"> ([] = every request), "
        + "requireSignature?: boolean, secretName?: string, modelId?: string, reasoningEffort?: string, chatSessionId?: string | \"this\", enabled?: boolean, confirmations?: string[] }",
      example: "daex automations webhook create --service github --filter body.action=opened --in-this-chat --text",
    },
    webhookList: {
      description: "Every webhook automation in this project: its URL and route (relay / gateway / this computer), signature and secret state, filters, bound chat, and last delivery.",
      input: "no input",
      example: "daex automations webhook list --text",
    },
    webhookCreateEndpoint: {
      description: "Make a bare private webhook URL (no rule). Prefer webhookCreateAutomation, which makes the URL and the rule together.",
      input: "object { label?: string }",
      example: "daex automations webhook new --label \"Deploy failures\" --text",
    },
    webhookGetEndpoint: {
      description: "Read one webhook URL: url, route, whether its token lives on this machine, and the last delivery time. Registers it with DAEX's relay if that has not happened yet.",
      input: "object { hookId: string }",
      example: "daex automations webhook url wh-0123456789abcdef --text",
    },
    webhookRotateEndpoint: {
      description: "Replace a webhook URL's secret token. The old URL stops working at once; the person must paste the new one into the service.",
      input: "object { hookId: string }",
      example: "daex automations webhook rotate wh-0123456789abcdef --text",
    },
    webhookRetire: {
      description: "Stop a webhook URL that no automation uses any more (deleting an automation already does this). Refuses while a rule still names it.",
      input: "object { hookId: string }",
      example: "daex automations webhook retire wh-0123456789abcdef --text",
    },
    webhookListDeliveries: {
      description: "The newest deliveries to one webhook URL with their outcome (ran, filtered, bad_signature, missing_signature, duplicate, expired, no_rule, disabled, rate_limited, too_large, error) and a one-sentence reason.",
      input: "object { hookId: string, limit?: number (max 50) }",
      example: "daex automations webhook deliveries wh-0123456789abcdef --text",
    },
    webhookGetDelivery: {
      description: "One delivery in full: outcome and reason, signature state, the exact prompt the agent got, headers (authorization/cookies hidden), body, and the run's id and chat.",
      input: "object { id: string }",
      example: "daex automations webhook delivery whd_0123456789abcdef01 --text",
    },
    webhookReplayDelivery: {
      description: "Run a logged delivery again against the automation as it is now (no signature or duplicate check). Returns the new delivery.",
      input: "object { id: string }",
      example: "daex automations webhook replay whd_0123456789abcdef01 --text",
    },
    webhookSendTest: {
      description: "Ring a webhook URL with a sample request signed the way the configured service signs it, through the real route (relay when public). Then read webhookListDeliveries to see the outcome.",
      input: "object { hookId: string, body?: string (JSON), headers?: Record<string,string> }",
      example: "daex automations webhook test wh-0123456789abcdef --text",
    },
    list: {
      description: "List this project's automation rules with their last/next run state.",
      input: "no input",
      example: "daex actions run automations.list --text",
    },
    get: {
      description: "Read one automation rule, including its provenance (origin, scope, originRequest, oneShot).",
      input: "object { id: string }",
      example: "daex actions run automations.get --input-json '{\"id\":\"nightly-review\"}' --text",
    },
    saveRule: {
      description: "Create or update one automation rule from a draft. An existing id updates in place; provenance fields travel with the draft and default to origin \"user\".",
      input: "object { draft: AutomationRuleDraft (id?, name, enabled, mode, triggers, execution, prompt?, origin?: \"user\" | \"cto\" | \"chat-menu\", scope?: { sessionId, sessionTitle }, originRequest?, oneShot?, maxRuns?), confirmations?: string[] }",
      example: "daex actions run automations.saveRule --input-json '{\"draft\":{\"name\":\"Hand off on limit\",\"enabled\":true,\"mode\":\"monitor\",\"triggers\":[{\"type\":\"session.limit_reached\",\"sessionId\":\"chat-123\"}],\"origin\":\"chat-menu\",\"oneShot\":true,\"maxRuns\":3,\"execution\":{\"kind\":\"built-in\",\"builtIn\":{\"actions\":[{\"type\":\"handoff\",\"targetModelId\":\"openai/gpt-5.6-sol\",\"targetLaneMode\":\"same\"}]}}}}' --text",
    },
    listRuns: {
      description: "List recent automation runs across every rule, newest first.",
      input: "object { ruleId?: string, laneId?: string, limit?: number }",
      example: "daex actions run automations.listRuns --input-json '{\"limit\":20}' --json",
    },
    deleteRule: {
      description: "Delete one automation rule. A rule that follows the DAEX account is deleted on every computer.",
      input: "object { id: string }",
      example: "daex actions run automations.deleteRule --input-json '{\"id\":\"nightly-review\"}' --text",
    },
    toggleRule: {
      description: "Enable or disable one automation rule. Reversible, and keeps the rule and its run history.",
      input: "object { id: string, enabled: boolean }",
      example: "daex actions run automations.toggleRule --input-json '{\"id\":\"nightly-review\",\"enabled\":false}' --text",
    },
    setRunOn: {
      description:
        "Choose which computer runs a rule that follows the DAEX account (\"Run on\"). Every computer with the repository shows the rule; "
        + "only this one schedules and starts it. No deviceId means the computer this runs on; another computer is named by its sync device id and name. "
        + "cloud: true makes DAEX Cloud the home: DAEX's server watches its schedule or webhook and starts each run on a new cloud computer.",
      input: "object { id: string, deviceId?: string, name?: string (required with deviceId), cloud?: boolean }",
      example: "daex automations run-on nightly-review --text",
    },
    triggerManually: {
      description: "Fire one automation rule now, optionally against a lane or as a dry run.",
      input: "object { id: string, laneId?: string, dryRun?: boolean, verboseTrace?: boolean }",
      example: "daex actions run automations.triggerManually --input-json '{\"id\":\"nightly-review\",\"dryRun\":true}' --text",
    },
    planTest: {
      description: "Show what a safe or live test of one automation will do with an event, step by step. Changes nothing.",
      input: "object { id: string, mode: \"safe\" | \"live\", event?: { triggerType?, laneId?, sessionId?, pr?: { number, title?, url?, repo?, headBranch?, baseBranch? }, issue?: { number, title? }, linearIssue?: { id, title? }, webhookBody?, label? } }",
      example: "daex actions run automations.planTest --input-json '{\"id\":\"nightly-review\",\"mode\":\"safe\",\"event\":{\"pr\":{\"number\":12,\"title\":\"Bump deps\"}}}' --text",
    },
    runTest: {
      description: "Start a test run of one automation. A safe test works in a throwaway lane and only reports steps that post, push, or call outside DAEX. A live test runs for real. Both mark notifications [Test] and use no run budget.",
      input: "object { id: string, mode: \"safe\" | \"live\", event?: same as planTest }",
      example: "daex actions run automations.runTest --input-json '{\"id\":\"nightly-review\",\"mode\":\"safe\"}' --text",
    },
    cleanUpTestRun: {
      description: "Delete the lanes a finished test run made, with their local branches.",
      input: "object { runId: string }",
      example: "daex actions run automations.cleanUpTestRun --input-json '{\"runId\":\"run-123\"}' --text",
    },
  },
  automation_planner: {
    parseNaturalLanguage: {
      description:
        "Turn a plain-English automation request into a rule draft. Writes nothing: the draft is returned for review, "
        + "then simulated, then saved.",
      input: "object { intent: string, planner: { provider: \"codex\", codex: {...} } | { provider: \"claude\", claude: {...} } }",
      example: "daex actions run automation_planner.parseNaturalLanguage --input-json '{\"intent\":\"hand this chat to Sol when it hits a usage limit\",\"planner\":{\"provider\":\"codex\",\"codex\":{\"sandbox\":\"read-only\",\"askForApproval\":\"never\",\"webSearch\":false,\"additionalWritableDirs\":[]}}}' --json",
    },
    validateDraft: {
      description: "Validate an automation draft and return the confirmation keys a save would demand.",
      input: "object { draft: AutomationRuleDraft, confirmations?: string[] }",
      example: "daex actions run automation_planner.validateDraft --input-json '{\"draft\":{\"name\":\"Nightly review\",\"enabled\":true,\"mode\":\"monitor\",\"triggers\":[],\"execution\":{\"kind\":\"built-in\"}}}' --json",
    },
    simulate: {
      description:
        "Dry-run an automation draft: report the actions it would take, in order, with warnings. Executes none of them.",
      input: "object { draft: AutomationRuleDraft }",
      example: "daex actions run automation_planner.simulate --input-json '{\"draft\":{\"name\":\"Nightly review\",\"enabled\":true,\"mode\":\"monitor\",\"triggers\":[],\"execution\":{\"kind\":\"built-in\"}}}' --json",
    },
    saveDraft: {
      description:
        "Validate and persist an automation draft. A draft carrying an `id` REPLACES that rule in place; without one a new "
        + "rule is created.",
      input: "object { draft: AutomationRuleDraft, confirmations?: string[] }",
      example: "daex actions run automation_planner.saveDraft --input-json '{\"draft\":{\"name\":\"Nightly review\",\"enabled\":true,\"mode\":\"monitor\",\"triggers\":[],\"execution\":{\"kind\":\"built-in\"}}}' --json",
    },
  },
  search: {
    query: {
      description: "Search DAEX's own project index across lanes, chats, PRs, files, and issues — the index behind the command palette.",
      input: "object { query: string, laneId?: string, limit?: number }",
      example: "daex actions run search.query --input-json '{\"query\":\"sync cursor\",\"limit\":20}' --json",
    },
    indexStatus: {
      description: "Read what the universal search index covers and how fresh it is.",
      input: "no input",
      example: "daex actions run search.indexStatus --json",
    },
  },
  budget: {
    getConfig: {
      description: "Read the project's spend caps and alert thresholds.",
      input: "no input",
      example: "daex actions run budget.getConfig --json",
    },
    getCumulativeUsage: {
      description: "Read cumulative token and cost usage against the caps for the current week, for one scope.",
      input: "positional argsList [scope, scopeId, provider?]",
      example: "daex actions run budget.getCumulativeUsage --args-json '[\"project\",\"my-project\",\"any\"]' --json",
    },
    checkBudget: {
      description: "Ask whether a scope is inside its budget right now, and collect any soft-threshold warnings.",
      input: "positional argsList [scope, scopeId, provider, context?]",
      example: "daex actions run budget.checkBudget --args-json '[\"project\",\"my-project\",\"any\"]' --json",
    },
  },
  machine_stats: {
    get: {
      description: "Read this machine's load and capabilities: CPU, memory, disk, battery, running builds, signed-in CLIs, Xcode.",
      input: "no input",
      example: "daex actions run machine_stats.get --json",
    },
    getMemoryPressure: {
      description:
        "Read how short of memory this machine is: level ok | warn | critical, the reasons (commit, available, os, swap), "
        + "and the numbers (RAM available, Windows commit charge and limit, swap). Shared 15 s cache per machine.",
      input: "no input",
      example: "daex actions run machine_stats.getMemoryPressure --json",
    },
    listMemoryHogs: {
      description:
        "List the apps using the most memory on this machine, by app (process count, memory, Windows commit), "
        + "with whether the person may close each and why not. Names stay between the machine and its owner.",
      input: "object { limit?: number } (1-20, default 6)",
      example: "daex actions run machine_stats.listMemoryHogs --input-json '{\"limit\":6}' --json",
    },
    stopProcessGroup: {
      description:
        "Close one app's processes by its groupKey from listMemoryHogs: graceful first, force only when asked. "
        + "Refuses the OS, security software, remote access, WSL, Docker, other users' processes and DAEX itself. "
        + "Person-only: the desktop asks the person to confirm first; agents cannot call it.",
      input: "object { groupKey: string, force?: boolean }",
      example: "daex actions run machine_stats.stopProcessGroup --input-json '{\"groupKey\":\"user_app:chrome\"}' --json",
    },
  },
  project_config: {
    get: {
      description: "Read the project's DAEX configuration: shared config, local overrides, and the merged effective result.",
      input: "no input",
      example: "daex actions run project_config.get --json",
    },
  },
  ios_simulator: {
    getStatus: {
      description: "Read the iOS simulator session status: which device is claimed, by which chat, and what is running.",
      input: "no input",
      example: "daex actions run ios_simulator.getStatus --json",
    },
    listDevices: {
      description: "List the iOS simulators available on this machine.",
      input: "no input",
      example: "daex actions run ios_simulator.listDevices --json",
    },
    listLaunchTargets: {
      description: "List the app targets DAEX can launch on an iOS simulator for one lane.",
      input: "object { laneId: string }",
      example: "daex actions run ios_simulator.listLaunchTargets --input-json '{\"laneId\":\"lane-1\"}' --json",
    },
    getScreenSnapshot: {
      description: "Read the current simulator screen as a structured element/text snapshot rather than pixels.",
      input: "object { }",
      example: "daex actions run ios_simulator.getScreenSnapshot --input-json '{}' --json",
    },
  },
  mac_desktop: {
    getStatus: {
      description:
        "Read the lane's Mac Desktop: whether this host can run one, the display, its parked windows, the input lease, and every lane holding a display. Stream fields are redacted.",
      input: "object { laneId?: string }",
      example: "daex actions run mac_desktop.getStatus --input-json '{\"laneId\":\"lane-1\"}' --json",
    },
    listWindows: {
      description: "List the windows parked on a lane's Mac Desktop display (omit laneId for every window this host can see).",
      input: "object { laneId?: string }",
      example: "daex actions run mac_desktop.listWindows --input-json '{\"laneId\":\"lane-1\"}' --json",
    },
    observe: {
      description:
        "Capture the lane's desktop as a screenshot plus a numbered accessibility element list. Act on the handles it returns; they are valid only for this observation.",
      input: "object { laneId: string, windowId?: number, map?: boolean, limit?: number }",
      example: "daex actions run mac_desktop.observe --input-json '{\"laneId\":\"lane-1\",\"map\":true}' --json",
    },
    getStreamStatus: {
      description: "Read the lane's live-view stream shape: running, frame rate, and client count. The URL and token are always null here.",
      input: "object { laneId: string }",
      example: "daex actions run mac_desktop.getStreamStatus --input-json '{\"laneId\":\"lane-1\"}' --json",
    },
  },
  android_emulator: {
    getSdkSetupPlan: {
      description: "Read what an Android SDK install would add on this machine: each part with its size, the licences, the free disk and acceleration. Reads Google's repository.",
      input: "object { sdkRoot?: string, includeAndroidCli?: boolean }",
      example: "daex android sdk status --json",
    },
    installSdk: {
      description: "Start the guided Android SDK install. User-only: the DAEX desktop app sends it (the setup card, or Settings › Android devices); an agent and a terminal are refused. Every licence the install needs must be named in acceptedLicenseIds; surface names where the user accepted them. Progress arrives as android.sdk.install events.",
      input: "object { acceptedLicenseIds: string[], sdkRoot?: string, includeAndroidCli?: boolean, surface?: \"setup-card\" | \"settings\" }",
      example: "Desktop app only: the setup card, or Settings › Android devices. A terminal is refused.",
    },
    cancelSdkInstall: {
      description: "Stop the running Android SDK install. Finished parts stay; the partial download is kept for the next install. User-only: the DAEX desktop app sends it.",
      input: "object {}",
      example: "Desktop app only: the setup card's Cancel. A terminal is refused.",
    },
    getSdkInstallState: {
      description: "Read the Android SDK install's state: idle, running (part, step, bytes, time left), done, failed or cancelled.",
      input: "object {}",
      example: "daex actions run android_emulator.getSdkInstallState --json",
    },
    setSdkPath: {
      description: "Use an Android SDK that is already on this machine (\"Use mine…\"), or null to go back to detection. User-only: the DAEX desktop app sends it.",
      input: "object { path: string | null }",
      example: "Desktop app only: \"Use mine…\" on the setup card. A terminal is refused.",
    },
    // P3 system images (`androidSystemImages.ts`).
    listSystemImages: {
      description: "List this machine's Android system images: each installed one with its size on disk and the AVDs that boot from it, then the phone images Google publishes for this host ABI with their download size and licence. includeAvailable false skips Google's repository.",
      input: "object { laneId?: string, includeAvailable?: boolean }",
      example: "daex android sdk images --json",
    },
    installSystemImage: {
      description: "Download and install one system image on the guided install's job (one install per machine; progress as android.sdk.install events; cancelSdkInstall stops it). User-only: the DAEX desktop app sends it from the device picker's System images; an agent and a terminal are refused. The image's licence must be named in acceptedLicenseIds.",
      input: "object { id: string, acceptedLicenseIds: string[], laneId?: string }",
      example: "Desktop app only: the device picker's System images. A terminal is refused.",
    },
    removeSystemImage: {
      description: "Delete one installed system image folder. Refused while an AVD that boots from it runs; when AVDs use it, confirmedInUse must be true (their files stay, but they cannot start). User-only: the DAEX desktop app sends it.",
      input: "object { id: string, confirmedInUse?: boolean, laneId?: string }",
      example: "Desktop app only: the device picker's System images. A terminal is refused.",
    },
    getStatus: {
      description:
        "Read whether this host can run the Android emulator: the SDK and its tools, hardware acceleration, and (with laneId) the lane's emulator and its state.",
      input: "object { laneId?: string }",
      example: "daex android status --json",
    },
    listDevices: {
      description: "List this machine's AVDs (with the lane holding each), the hardware profiles a new AVD can use, and the installed system images.",
      input: "object { laneId?: string }",
      example: "daex android devices --json",
    },
    createDevice: {
      description:
        "Make a new AVD for the lane from a hardware profile and hold it. Boots it unless start is false. systemImage defaults to the newest installed image for the host ABI. "
        + "extra true makes it one of the lane's extra devices beside its own (at most 2 by default, ANDROID_EXTRA_DEVICE_LIMIT past that): the lane keeps its device, and the extra is reached with device on start, stop, releaseDevice, installApp and launchApp.",
      input: "object { laneId: string, profileId: string, catalogId?: string, colorId?: string, systemImage?: string, displayName?: string, start?: boolean, extra?: boolean }",
      example: "daex android device-create --catalog pixel-10 --extra --json",
    },
    attachDevice: {
      description: "Hold an existing AVD (one no other lane holds) for the lane. Boots it unless start is false.",
      input: "object { laneId: string, avdName: string, start?: boolean }",
      example: "daex android device-attach --avd Pixel_9_API_36 --json",
    },
    start: {
      description: "Boot the lane's AVD and wait until Android reports boot completed. No-op when it is already booted. "
        + "Refused with ANDROID_LOW_MEMORY when the machine is under memory pressure, swapping, or its emulators would pass half of its memory; force boots anyway. "
        + "When adb refuses the device (ANDROID_ADB_UNAUTHORIZED), DAEX restarts the adb server itself if no other device uses it; restartAdb restarts it even then, "
        + "and only the person may ask for that (an agent's restartAdb is refused): an agent asks the person to press \"Restart adb and start\" in the Android pane, or to run daex android start --restart-adb in a terminal on that machine. "
        + "device names one of the lane's extra devices to boot beside the lane's device instead (the same memory guard).",
      input: "object { laneId: string, force?: boolean, restartAdb?: boolean, device?: string }",
      example: "daex android start --json",
    },
    stop: {
      description: "Stop the lane's emulator, if DAEX started it. The lane keeps its AVD. device names one of the lane's extra devices to stop instead.",
      input: "object { laneId: string, device?: string }",
      example: "daex android stop --json",
    },
    setKeepRunning: {
      description: "Pin the lane's running emulator (\"Keep running\") so DAEX does not stop it after 20 minutes unused, or unpin it. Answers the lane's device status.",
      input: "object { laneId: string, keepRunning: boolean }",
      example: "daex android keep-running on --json",
    },
    releaseDevice: {
      description:
        "Stop the lane's emulator and let the AVD go. An AVD DAEX made for the lane is deleted unless deleteCreated is false; the user's own AVD is never deleted. "
        + "device names one of the lane's extra devices: that one goes, and the lane keeps its own device. Without device, the extras stay.",
      input: "object { laneId: string, deleteCreated?: boolean, device?: string }",
      example: "daex android device-detach --json",
    },
    devicePromote: {
      description:
        "Make one of the lane's extra devices the lane's own device (the one that streams, records, runs tests and takes installs by default). "
        + "The old device is kept: one DAEX made becomes an extra (its emulator keeps running), the user's own AVD is released to them. "
        + "Refused with ANDROID_LANE_DEVICE_BUSY while the old device starts or stops, streams to a viewer, records, runs tests, installs or launches an app, or another holder has the lane's lease.",
      input: "object { laneId: string, device: string }",
      example: "daex android device-promote --device ade_1234abcd_pixel_10 --json",
    },
    getStreamStatus: {
      description: "Read the lane's live-view stream: running, backend and frame rate. The transport (URL and token) is always null here.",
      input: "object { laneId: string }",
      example: "daex actions run android_emulator.getStreamStatus --input-json '{\"laneId\":\"lane-1\"}' --json",
    },
    tap: {
      description: "Tap one point on the lane's emulator, in device pixels (the screenshot's pixels). An agent's input starts an automatic recording when none runs (noRecord: true for this call only; so do every input action's).",
      input: "object { laneId: string, x: number, y: number, noRecord?: boolean }",
      example: "daex android tap 540 1200 --json",
    },
    swipe: {
      description: "Swipe from one point to another on the lane's emulator, in device pixels.",
      input: "object { laneId: string, fromX: number, fromY: number, toX: number, toY: number, durationMs?: number, noRecord?: boolean }",
      example: "daex android swipe 540 1800 540 600 --duration-ms 300 --json",
    },
    sendKey: {
      description: "Press a hardware or navigation key on the lane's emulator.",
      input: "object { laneId: string, key: \"back\" | \"home\" | \"recents\" | \"power\" | \"volume_up\" | \"volume_down\" }",
      example: "daex android button back --json",
    },
    rotate: {
      description: "Lock the lane's emulator screen to an orientation, with daex apple rotate's names (landscape is landscape-right: the device turned a quarter to the left). Apps that fix their orientation, such as the home screen, keep it.",
      input: "object { laneId: string, orientation: \"portrait\" | \"portrait-upside-down\" | \"landscape-left\" | \"landscape-right\" | \"landscape\" }",
      example: "daex android rotate portrait-upside-down --json",
    },
    sendText: {
      description: "Type text into the focused field on the lane's emulator. submit true presses Enter after it (with no text, Enter alone), as daex apple type --submit.",
      input: "object { laneId: string, text: string, submit?: boolean, noRecord?: boolean }",
      example: "daex android type \"hello\" --submit --json",
    },
    // Parity (`androidEmulatorControl.ts`).
    pressKey: {
      description: "Press one real key on the lane's emulator, with modifiers held around it: Enter, Tab, Delete, Escape, arrows, Home/End (line start and end), Page up/down, Space, F1-F12, or one letter or digit. key may be a combo (ctrl+a). Goes through the live view when one runs, else adb (a combo over adb needs Android 12 or later).",
      input: "object { laneId: string, key: string, modifiers?: Array<\"shift\" | \"ctrl\" | \"alt\" | \"meta\" | \"cmd\">, noRecord?: boolean }",
      example: "daex android key a --ctrl --json",
    },
    relaunchApp: {
      description: "Force-stop an app and start it again (its launcher activity, or the named one), with new launch arguments and intent extras when given.",
      input: "object { laneId: string, packageName: string, activity?: string, arguments?: string[], extras?: Array<{ key: string, type: \"string\" | \"int\" | \"long\" | \"float\" | \"bool\", value: string }> }",
      example: "daex android relaunch --package com.example.app --extra debug=true --json",
    },
    getAppState: {
      description: "Read an app's state on the lane's emulator: installed, running, in front, its pid and version.",
      input: "object { laneId: string, packageName: string }",
      example: "daex android app-state --package com.android.settings --json",
    },
    getForegroundApp: {
      description: "Read the app in front of the lane's emulator (null on the home screen). waitMs (up to 30000) keeps asking until an app is in front; with packageName, until that app is, and a wait that runs out refuses with ANDROID_WAIT_TIMEOUT.",
      input: "object { laneId: string, waitMs?: number, packageName?: string }",
      example: "daex android foreground --package com.android.chrome --wait 10 --json",
    },
    frame: {
      description: "Write one PNG of the lane's emulator screen now, on the machine that runs it. Never filed as proof (screenshot files proof). outPath must be inside the lane's worktree; omitted = a file under the DAEX data folder.",
      input: "object { laneId: string, outPath?: string }",
      example: "daex android frame --json",
    },
    inspectPoint: {
      description: "Read the element under a point (device pixels) as the chat composer's context packet: resource id, class, text, bounds, nearby elements, and the source file and line when DAEX finds the element's id, testTag or text in the lane's worktree. includeScreenshot adds a PNG crop of the element. ref aims at one element instead.",
      input: "object { laneId: string, x: number, y: number, ref?: string, includeScreenshot?: boolean }",
      example: "daex android inspect 540 1200 --json",
    },
    selectPoint: {
      description: "Pick the element under a point, as the person's Inspect does: the same packet as inspectPoint, always with the crop; with no element under it, the point itself.",
      input: "object { laneId: string, x: number, y: number, ref?: string, noRecord?: boolean }",
      example: "daex android select 540 1200 --json",
    },
    deviceCleanup: {
      description: "Run the Android device cleanup pass now: release the devices of lanes that ended, stop emulators DAEX started that no lane holds, forget lane rows whose AVD is gone, and list DAEX AVDs no lane holds (never deleted). powerOffIdle also stops idle DAEX emulators now (an agent: its own lane's only). dryRun reports and changes nothing.",
      input: "object { laneId?: string, powerOffIdle?: boolean, dryRun?: boolean }",
      example: "daex android device-cleanup --dry-run --json",
    },
    screenshot: {
      description: "Write a PNG of the lane's emulator screen, on the machine that runs it, and file it in the calling chat's proof drawer (proof false skips that). outPath defaults to a file under the DAEX data folder.",
      input: "object { laneId: string, outPath?: string, caption?: string, proof?: boolean }",
      example: "daex android screenshot --out /tmp/screen.png --json",
    },
    // P1 agent suite (`androidAgentSuite.ts`).
    listApps: {
      description: "List the apps installed on the lane's emulator (not the system ones), with each launcher activity and whether DAEX installed it.",
      input: "object { laneId: string }",
      example: "daex android apps --json",
    },
    installApp: {
      description: "Install an app on the lane's emulator: an APK inside the lane's folder, or the project's Gradle build (gradlew :<module>:install<Variant>, module app and variant debug by default). DAEX remembers the package, so a lane release can remove it. device names one of the lane's extra devices to install on instead (booted first when off).",
      input: "object { laneId: string, apkPath?: string, gradle?: { module?: string, variant?: string }, device?: string }",
      example: "daex android install --gradle --module app --variant debug --json",
    },
    runInstrumentationTests: {
      description: "Run the lane app's instrumentation tests on the lane's emulator (gradlew :<module>:connected<Variant>AndroidTest, module app and variant debug by default), one class or one method when asked. Answers with the counts and each failure, from the JUnit XML (or Gradle's output). Refused when the emulator is not booted.",
      input: "object { laneId: string, gradle?: { module?: string, variant?: string }, className?: string, method?: string }",
      example: "daex android test --class com.example.LoginTest --json",
    },
    launchApp: {
      description: "Start an app's launcher activity (or the named one) and wait for it to draw. With apkPath or gradle it installs first. device names one of the lane's extra devices to install and start on (booted first when off, through the RAM guard).",
      input: "object { laneId: string, packageName?: string, activity?: string, apkPath?: string, gradle?: { module?, variant? }, device?: string, arguments?: string[], extras?: Array<{ key, type: \"string\" | \"int\" | \"long\" | \"float\" | \"bool\", value }> }",
      example: "daex android launch --package com.example.app --json",
    },
    terminateApp: {
      description: "Force-stop an app on the lane's emulator.",
      input: "object { laneId: string, packageName: string }",
      example: "daex android terminate --package com.example.app --json",
    },
    uninstallApp: {
      description: "Remove an app from the lane's emulator. On an AVD the lane attached (the user's own), only a package DAEX installed there.",
      input: "object { laneId: string, packageName: string }",
      example: "daex android uninstall --package com.example.app --json",
    },
    openUrl: {
      description: "Open a URL (https or an app's own scheme) on the lane's emulator.",
      input: "object { laneId: string, url: string }",
      example: "daex android open-url https://example.com --json",
    },
    longPress: {
      description: "Hold one point on the lane's emulator (context menus), in device pixels. durationMs is 100 to 5000, 1000 by default.",
      input: "object { laneId: string, x: number, y: number, durationMs?: number }",
      example: "daex android long-press 540 1200 --duration-ms 1000 --json",
    },
    drag: {
      description: "Hold a point, then move to another (a list reorder, a slider). swipe is the quick stroke.",
      input: "object { laneId: string, fromX: number, fromY: number, toX: number, toY: number, durationMs?: number }",
      example: "daex android drag 540 1800 540 600 --json",
    },
    scroll: {
      description: "Scroll the lane's emulator: down shows what is below. amount is in device pixels (60% of the screen by default); the anchor is the screen centre unless given.",
      input: "object { laneId: string, direction: \"up\" | \"down\" | \"left\" | \"right\", amount?: number, anchorX?: number, anchorY?: number }",
      example: "daex android scroll --direction down --json",
    },
    getScreenSnapshot: {
      description: "Read the lane's emulator screen as named elements (ref, id, label, text, role, bounds, centre). Kept for a few seconds while nothing changes; fresh reads it again.",
      input: "object { laneId: string, fresh?: boolean }",
      example: "daex android snapshot --json",
    },
    findElement: {
      description: "Find one element on the lane's emulator screen.",
      input: "object { laneId: string, query: { ref?, identifier?, label?, text?, role?, index? } }",
      example: "daex android find-element --label \"Sign in\" --json",
    },
    tapElement: {
      description: "Find one element and tap its centre. holdMs makes it a long press.",
      input: "object { laneId: string, query: { ref?, identifier?, label?, text?, role?, index? }, holdMs?: number }",
      example: "daex android tap-element --text Continue --json",
    },
    fillElement: {
      description: "Find a text field, tap it, replace its text, and read it back (typed: verified, not-seen or unknown).",
      input: "object { laneId: string, query: { ref?, identifier?, label?, text?, role?, index? }, text: string, focusFirst?: boolean }",
      example: "daex android fill-element --identifier email --value me@example.com --json",
    },
    waitForElement: {
      description: "Wait until an element is on screen (or gone). timeoutMs is up to 120000, 10000 by default.",
      input: "object { laneId: string, query: { ref?, identifier?, label?, text?, role?, index? }, timeoutMs?: number, state?: \"visible\" | \"gone\" }",
      example: "daex android wait-for-element --text Welcome --timeout-ms 20000 --json",
    },
    assertVisible: {
      description: "Refuse (ANDROID_ELEMENT_NOT_FOUND) unless the element is on screen now.",
      input: "object { laneId: string, query: { ref?, identifier?, label?, text?, role?, index? } }",
      example: "daex android assert-visible --text \"Hello\" --json",
    },
    readLog: {
      description: "Read the lane's emulator log (logcat) once: an app's lines (its processes, or its uid when it died), at a level and up, after a cursor. Answers a cursor for the next read.",
      input: "object { laneId: string, packageName?: string, level?: \"verbose\" | \"debug\" | \"info\" | \"warn\" | \"error\" | \"fatal\", since?: string, lines?: number }",
      example: "daex android log --package com.example.app --level warn --lines 100 --json",
    },
    recordStart: {
      description: "Record the lane's emulator screen from its live stream, up to maxSeconds (300 at most). At the stop it becomes a demo (still time cut, tap rings, typed-text badges, step captions, under 10 MB); plain keeps it as recorded; zoom zooms in on each tap. A start while an automatic recording runs converts it to manual.",
      input: "object { laneId: string, chatSessionId?: string, label?: string, maxSeconds?: number, plain?: boolean, zoom?: boolean }",
      example: "daex android record-start --label \"Sign-in flow\" --json",
    },
    recordStop: {
      description: "Stop the lane's recording, make its demo, and file the one video in the calling chat's proof drawer (proof false keeps it a file; discard drops it; keep wins over discard).",
      input: "object { laneId: string, chatSessionId?: string, discard?: boolean, keep?: boolean, proof?: boolean }",
      example: "daex android record-stop --json",
    },
    getAutoRecord: {
      description: "Read whether an agent's input on this lane starts an automatic recording: the lane's switch, the machine's \"Record agent input\" preference, and both together.",
      input: "object { laneId: string }",
      example: "daex android auto-record status --json",
    },
    setAutoRecord: {
      description: "Turn this lane's auto-record on or off (kept in the project). Off: an agent's input starts no recording; one already running still runs.",
      input: "object { laneId: string, enabled: boolean }",
      example: "daex android auto-record off --json",
    },
    getMachinePreferences: {
      description: "Read this machine's Android preferences (tapRings, keyBadges, autoRecordAgentInput, recordingsWarnBytes, remoteBitrateKbpsCap) and the bytes of this project's Android recordings here.",
      input: "object {}",
      example: "daex actions run android_emulator.getMachinePreferences --json",
    },
    setMachinePreferences: {
      description: "Change some of this machine's Android preferences; the others stay. Numbers are clamped (bitrate 100-20000 kbit/s, warning 1-100 GiB). User-only: Settings › Android devices sends it. Emits android.preferences.changed.",
      input: "object { tapRings?: boolean, keyBadges?: boolean, autoRecordAgentInput?: boolean, recordingsWarnBytes?: number, remoteBitrateKbpsCap?: number }",
      example: "Desktop app only: Settings › Android devices. A terminal is refused.",
    },
    recordList: {
      description: "List the lane's recordings, the running one first.",
      input: "object { laneId: string }",
      example: "daex android record-list --json",
    },
    recordDelete: {
      description: "Delete one of the lane's finished recordings (its files; proof already filed stays).",
      input: "object { laneId: string, id: string }",
      example: "daex android record-delete --id <id> --json",
    },
    deviceLease: {
      description: "Take turns on the lane's emulator with the other agents of the lane (advisory). Waits up to waitMs; a token renews or releases the turn.",
      input: "object { laneId: string, holder?: string, ttlMs?: number, waitMs?: number, token?: string, distinct?: boolean }",
      example: "daex android lease --wait 60000 --json",
    },
    deviceLeaseRelease: {
      description: "Give the lane's emulator to the next in line.",
      input: "object { laneId: string, token: string }",
      example: "daex android lease release --token <t> --json",
    },
    deviceLeaseStatus: {
      description: "Read who has the lane's emulator and how many wait.",
      input: "object { laneId: string }",
      example: "daex android lease status --json",
    },
    setLocation: {
      description: "Set the emulator's GPS position.",
      input: "object { laneId: string, latitude: number, longitude: number }",
      example: "daex android location 51.5072 -0.1276 --json",
    },
    setAppearance: {
      description: "Turn the emulator's dark theme on or off.",
      input: "object { laneId: string, appearance: \"light\" | \"dark\" }",
      example: "daex android appearance dark --json",
    },
    getPosture: {
      description: "Read the hinge of a foldable emulator: the angle, the fold state (closed, half-open, open) and the size of the screen in front. supported is false on a device with no hinge.",
      input: "object { laneId: string }",
      example: "daex android posture --json",
    },
    setPosture: {
      description: "Fold a foldable emulator: move its hinge to an angle (0 shut to 180 flat) or a pose, and wait until Android shows the screen that goes with it (the cover screen when shut).",
      input: "object { laneId: string, angle?: number, pose?: \"open\" | \"half\" | \"closed\" }",
      example: "daex android fold half --json",
    },
    listComposePreviews: {
      description: "List the Jetpack Compose @Preview functions of a Gradle module in the lane (module app by default), through Google's Android CLI. Needs no emulator. all adds the previews of the modules it depends on.",
      input: "object { laneId: string, module?: string, all?: boolean }",
      example: "daex android preview list --module app --json",
    },
    renderComposePreviews: {
      description: "Render Jetpack Compose @Preview functions of a Gradle module in the lane to PNG, with no emulator (Google's Android CLI and layoutlib). Every preview of the module (up to 24) when fqns is empty. Each image is filed as proof in the calling chat unless proof is false; inline adds each PNG as a data: URL.",
      input: "object { laneId: string, module?: string, fqns?: string[], chatSessionId?: string, proof?: boolean, inline?: boolean }",
      example: "daex android preview --module app --fqn com.example.ui.GreetingKt.GreetingPreview --json",
    },
    setPermission: {
      description: "Grant or revoke a runtime permission of an app (camera, or android.permission.CAMERA).",
      input: "object { laneId: string, action: \"grant\" | \"revoke\", packageName: string, permission: string }",
      example: "daex android permission grant camera --package com.example.app --json",
    },
    getDeviceSettings: {
      description: "Read the emulator's text and display size, developer switches, accessibility switches, status bar override, battery, radios, the last location DAEX set, the display's orientation and the app in front. fields foreground reads only the app in front; orientation only the display's turn.",
      input: "object { laneId: string, fields?: \"all\" | \"foreground\" | \"orientation\" }",
      example: "daex actions run android_emulator.getDeviceSettings --input-json '{\"laneId\":\"<lane>\"}'",
    },
    setDeviceSetting: {
      description: "Change one emulator setting (text or display size, animations, show taps, layout bounds, battery, Wi-Fi, mobile data, airplane mode, or an accessibility switch) and read the settings back.",
      input: "object { laneId: string, setting: { kind: \"text-size\", value: \"small\" | \"default\" | \"large\" | \"largest\" } | { kind: \"display-size\", value: \"small\" | \"default\" | \"large\" | \"larger\" } | { kind: \"animations\", off: boolean } | { kind: \"show-taps\" | \"layout-bounds\" | \"wifi\" | \"mobile-data\" | \"airplane\", on: boolean } | { kind: \"battery\", level?: 0-100, charging?: boolean } | { kind: \"accessibility\", option: \"increase-contrast\" | \"bold-text\" | \"invert-colors\" | \"grayscale\" | \"color-correction\" | \"talkback\", on: boolean } }",
      example: "daex actions run android_emulator.setDeviceSetting --input-json '{\"laneId\":\"<lane>\",\"setting\":{\"kind\":\"airplane\",\"on\":true}}'",
    },
    setStatusBar: {
      description: "Override the emulator's status bar for screenshots (SystemUI demo mode): the time (9:41 by default), Wi-Fi or a mobile network with its bars, the battery, no notification icons. Read back as statusBarOverridden in getDeviceSettings.",
      input: "object { laneId: string, time?: \"H:MM\", dataNetwork?: \"wifi\" | \"5g\" | \"lte\" | \"4g\" | \"3g\" | \"e\" | \"g\", wifiBars?: 0-4, cellularBars?: 0-4, batteryLevel?: 0-100, batteryState?: \"charging\" | \"charged\" | \"discharging\" }",
      example: "daex android status-bar --time 9:41 --json",
    },
    clearStatusBar: {
      description: "End the emulator's status bar override (SystemUI demo mode off).",
      input: "object { laneId: string }",
      example: "daex android status-bar --clear --json",
    },
    clearLocation: {
      description: "Clear the location DAEX set: the emulator has no 'no location', so its GPS goes back to the point a cold boot uses (37.4219983, -122.084).",
      input: "object { laneId: string }",
      example: "daex android location --clear --json",
    },
    storeScreenshots: {
      description: "Google Play screenshots of the lane's emulator, filed as proof: on a foldable, the cover screen shut (phone slot) and the inner screen open (large-screen slot), with the hinge put back after; on any other device, its one screen. Each PNG is 9:16 or 16:9 with no alpha, short side 1080 px or more, long side 3840 px or less, the screen centred on black.",
      input: "object { laneId: string, chatSessionId?: string, proof?: boolean }",
      example: "daex android play-store-shots --json",
    },
    windowLayout: {
      description: "Lay out the windows of a large emulator screen (a tablet, or a foldable open), as daex apple window: status lists the app windows; split puts packageName beside withPackage (or the app in front); left, right, top, bottom put an app on that side of a split screen; swap changes the sides over; freeform opens an app in a free window; size and move change a free window; fill makes it full screen; close removes it. applied is false, with a reason, when the window did not end where asked.",
      input: "object { laneId: string, action?: \"status\" | \"split\" | \"left\" | \"right\" | \"top\" | \"bottom\" | \"swap\" | \"freeform\" | \"size\" | \"move\" | \"fill\" | \"close\", packageName?: string, withPackage?: string, width?: number, height?: number, x?: number, y?: number }",
      example: "daex android window split --package com.android.settings --with com.android.chrome --json",
    },
    requestRender: {
      description: "Ask a desktop window that shows the lane's Android device in 3D to draw stills (and, when asked, a turntable video and a contact sheet), and file them as proof in the calling chat's drawer. Fails when no window shows the device.",
      input: "object { laneId: string, request: { angles: (\"front\" | \"three-quarter-left\" | \"three-quarter-right\" | \"back\" | \"current\")[], background: \"transparent\" | \"studio\" | \"dusk\", shadow: boolean, video: boolean, contactSheet?: boolean }, proof?: boolean }",
      example: "daex android render --angles front,back --lighting studio --sheet --json",
    },
    captureProofBundle: {
      description: "Write a proof bundle (screen.png, elements.json, logcat.txt, meta.json) and file the screenshot in the calling chat's proof drawer.",
      input: "object { laneId: string, outDir?: string, caption?: string, includeElements?: boolean, logLines?: number, packageName?: string, proof?: boolean }",
      example: "daex android proof-bundle --caption \"After sign-in\" --json",
    },
  },
  app_control: {
    getStatus: {
      description: "Read the desktop app-control session status: what is attached and which chat owns it.",
      input: "no input",
      example: "daex actions run app_control.getStatus --json",
    },
    listTargets: {
      description: "List the desktop apps and renderer targets DAEX can attach to right now.",
      input: "no input",
      example: "daex actions run app_control.listTargets --json",
    },
    getSnapshot: {
      description: "Read a structured element/text snapshot of the attached desktop app.",
      input: "object { }",
      example: "daex actions run app_control.getSnapshot --input-json '{}' --json",
    },
  },
  built_in_browser: {
    getStatus: {
      description: "Read the built-in browser's status: running, claimed, and by which chat.",
      input: "no input",
      example: "daex actions run built_in_browser.getStatus --json",
    },
    listSessions: {
      description: "List the built-in browser's open sessions and their tabs.",
      input: "no input",
      example: "daex actions run built_in_browser.listSessions --json",
    },
    getTrace: {
      description: "Read one browser session's recorded trace: navigations, console output, and network summary.",
      input: "object { sessionId: string }",
      example: "daex actions run built_in_browser.getTrace --input-json '{\"sessionId\":\"browser-1\"}' --json",
    },
  },
  computer_use_artifacts: {
    listArtifacts: {
      description: "List computer-use proof artifacts (screenshots, recordings, traces, logs) across the project.",
      input: "object { kind?, ownerKind?, ownerId?, artifactId?, metadataKind?, excludeMetadataKind?, limit? }",
      example: "daex actions run computer_use_artifacts.listArtifacts --input-json '{\"kind\":\"screenshot\",\"limit\":20}' --json",
    },
    ingest: {
      description:
        "File existing on-disk captures as proof artifacts and attach them to a lane, chat, automation run, PR, or issue. "
        + "Additive: never removes or overwrites an artifact.",
      input: "object { backend: { name, style?, toolName? }, inputs: Array<{ kind?, title?, description?, path?, uri?, text? }>, owners?: Array<{ kind, id, relation? }>, callerRoot?: string }",
      example: "daex actions run computer_use_artifacts.ingest --input-json '{\"backend\":{\"name\":\"cto\",\"style\":\"manual\"},\"inputs\":[{\"kind\":\"screenshot\",\"title\":\"Lanes tab\",\"path\":\"/tmp/shot.png\"}],\"owners\":[{\"kind\":\"lane\",\"id\":\"lane-1\"}]}' --json",
    },
    ingestSceneSnapshot: {
      description:
        "File a scene snapshot the desktop already wrote into this project's artifact store as proof. "
        + "CTO-only, and the path must already be inside `artifacts/computer-use` in the data folder (`.daex`, or `.ade`).",
      input: "object { path: string, title?: string, sessionId?: string | null, sceneScopeKey?: string }",
      example: "daex --role cto actions run computer_use_artifacts.ingestSceneSnapshot --input-json '{\"path\":\"/repo/.daex/artifacts/computer-use/scene.png\",\"title\":\"Merged pull requests\"}' --json",
    },
    readArtifactPreview: {
      description: "Read one artifact's bytes as a bounded preview, for artifacts small enough to inline.",
      input: "object { artifactId: string, maxBytes?: number }",
      example: "daex actions run computer_use_artifacts.readArtifactPreview --input-json '{\"artifactId\":\"artifact-1\"}' --json",
    },
    readArtifactRange: {
      description: "Read one bounded slice of a stored proof inside the data folder's artifacts, base64-encoded, so a paired desktop can stream a video. With `variant: \"display\"` a PNG or JPEG answers from a smaller JPEG copy for showing, and the answer carries `variant`.",
      input: "object { uri: string, offset?: number, length?: number, variant?: \"display\" }",
      example: "daex --role cto actions run computer_use_artifacts.readArtifactRange --input-json '{\"uri\":\".daex/artifacts/apple-recordings/lane-1/rec.mp4\",\"offset\":0,\"length\":1048576}' --json",
    },
    updateArtifactReview: {
      description: "Mark a proof artifact approved, rejected, or needing more evidence, with an optional note.",
      input: "object { artifactId: string, reviewState: \"pending\" | \"accepted\" | \"needs_more\" | \"dismissed\", workflowState?: string | null, reviewNote?: string | null }",
      example: "daex actions run computer_use_artifacts.updateArtifactReview --input-json '{\"artifactId\":\"artifact-1\",\"reviewState\":\"accepted\"}' --json",
    },
  },
  "external-sessions": {
    list: {
      description: "List provider-native CLI sessions found outside DAEX.",
      input: "object { providers?, laneId?, cwd?, scope?: \"project\" | \"all\", limit? }",
      example: "daex actions run external-sessions.list --input-json '{\"scope\":\"project\",\"limit\":20}' --text",
    },
    import: {
      description: "Import an outside provider CLI session into a DAEX lane as a CLI terminal or chat.",
      input: "object { provider, sessionId, laneId, target: \"cli\" | \"chat\", mode: \"resume\" | \"fork\", model?, permissionMode?, accountId? }",
      example: "daex actions run external-sessions.import --input-json '{\"provider\":\"codex\",\"sessionId\":\"thread-id\",\"laneId\":\"lane-1\",\"target\":\"cli\",\"mode\":\"resume\"}' --text",
    },
    getDetail: {
      description: "Re-parse one outside session file and return a generous transcript tail.",
      input: "object { provider, sessionId }",
      example: "daex actions run external-sessions.getDetail --input-json '{\"provider\":\"claude\",\"sessionId\":\"session-id\"}' --text",
    },
  },
  archive: {
    list: {
      description:
        "List archived lanes, chats, and shells, newest first. Archived items are hidden from every other list "
        + "unless it is asked to include them.",
      input: "object { kinds?: Array<\"lane\" | \"chat\" | \"shell\">, olderThanDays?: number }",
      example: "daex actions run archive.list --input-json '{\"kinds\":[\"chat\"]}' --text",
    },
    summary: {
      description: "Count archived items per kind, and how many (and how many bytes) were archived at least N days ago.",
      input: "object { olderThanDays?: number }  (default 14)",
      example: "daex actions run archive.summary --input-json '{\"olderThanDays\":30}' --text",
    },
    restore: {
      description: "Unarchive lanes, chats, or shells (CTO only for agents). Each item reports done or failed on its own.",
      input: "object { items: Array<{ kind: \"lane\" | \"chat\" | \"shell\", id: string }> }",
      example: "daex actions run archive.restore --input-json '{\"items\":[{\"kind\":\"chat\",\"id\":\"session-id\"}]}' --text",
    },
    delete: {
      description:
        "Permanently delete archived items. The user's action only: agents and automations are refused. Refuses "
        + "anything not archived. A lane delete removes the lane and its worktree but keeps its git branch; `force` "
        + "also removes a worktree with uncommitted changes.",
      input: "object { items: Array<{ kind, id }>, force?: boolean }",
      example: "daex actions run archive.delete --input-json '{\"items\":[{\"kind\":\"shell\",\"id\":\"session-id\"}]}' --text",
    },
  },
  provider_instances: {
    list: {
      description:
        "List this machine's provider accounts (Claude and Codex only). Each entry is an id plus the config directory "
        + "that holds that login, never a credential; `label` is the signed-in email, else the id.",
      input: "object { provider?: \"claude\" | \"codex\" }",
      example: "daex actions run provider_instances.list --input-json '{\"provider\":\"claude\"}' --text",
    },
    create: {
      description:
        "Create an empty provider account: a new config directory with the next free id (`claude-2`, …). Accounts have no "
        + "names; one shows as its email once signed in. Returns the account and the exact login command (argv + env var) "
        + "a terminal must run so the provider CLI signs in to THIS directory. A `label` from an older client only shapes the id.",
      input: "object { provider: \"claude\" | \"codex\", label?: string, accentColor?: string }",
      example: "daex actions run provider_instances.create --input-json '{\"provider\":\"claude\"}' --text",
    },
    remove: {
      description:
        "Forget a provider account, signing it out first (the provider CLI's own logout) so adding it again starts "
        + "from a fresh sign-in. The config home directory is never deleted and is returned; `signOutError` says when "
        + "the sign-out failed and the login is still there. The machine's own login and the current default cannot be removed.",
      input: "object { id: string }",
      example: "daex actions run provider_instances.remove --input-json '{\"id\":\"work\"}' --text",
    },
    signOut: {
      description:
        "Sign one provider account out with the provider CLI's own logout in its config home, keeping the account. "
        + "Refused for the current default. On the machine's own login this also signs out the terminal's CLI.",
      input: "object { id: string }",
      example: "daex actions run provider_instances.signOut --input-json '{\"id\":\"work\"}' --text",
    },
    rename: {
      description: "Kept for older phones only. Accounts have no names: the stored label is not shown anywhere.",
      input: "object { id: string, label: string }",
      example: "daex actions run provider_instances.rename --input-json '{\"id\":\"claude-2\",\"label\":\"x\"}' --text",
    },
    setDefault: {
      description:
        "Make one account the provider's default, so sessions that name no instance land there. Exactly one default per provider.",
      input: "object { id: string }",
      example: "daex actions run provider_instances.setDefault --input-json '{\"id\":\"work\"}' --text",
    },
    setAccent: {
      description: "Set or clear one account's accent colour. `#rrggbb`, or null to clear it.",
      input: "object { id: string, accentColor: string | null }",
      example: "daex actions run provider_instances.setAccent --input-json '{\"id\":\"work\",\"accentColor\":\"#3b82f6\"}' --text",
    },
    getSettings: {
      description:
        "Read the per-provider account settings: whether new chats spread across signed-in accounts, and whether the "
        + "provider's accounts start with the machine on Windows.",
      input: "object { provider: \"claude\" | \"codex\" }",
      example: "daex actions run provider_instances.getSettings --input-json '{\"provider\":\"codex\"}' --text",
    },
    setSettings: {
      description:
        "Patch the per-provider account settings. Omitted fields keep their current value. compaction, "
        + "mainPromptCacheTtl, subagentPromptCacheTtl and onExtraUsage belong to one account and need instanceId; "
        + "null clears them. mainPromptCacheTtl, subagentPromptCacheTtl and onExtraUsage are Claude only.",
      input: "object { provider: \"claude\" | \"codex\", instanceId?: string, settings: { smartBalance?: boolean, "
        + "autoStartWindows?: boolean, compaction?: object | null, mainPromptCacheTtl?: \"5m\" | \"1h\" | null, "
        + "subagentPromptCacheTtl?: \"1h\" | null, "
        + "onExtraUsage?: \"stop\" | null } }",
      example: "daex actions run provider_instances.setSettings --input-json '{\"provider\":\"codex\",\"settings\":{\"smartBalance\":true}}' --text",
    },
    loginCommand: {
      description:
        "The exact command that signs one account in: the provider binary, its argv, and the single env var that points it at "
        + "this account's config home. DAEX never drives the OAuth flow itself.",
      input: "object { id: string }",
      example: "daex actions run provider_instances.loginCommand --input-json '{\"id\":\"work\"}' --text",
    },
    refresh: {
      description:
        "Re-read every account's config home and record who is signed in there. Writes only when something changed, so it is "
        + "safe to call on a cadence.",
      input: "object { provider?: \"claude\" | \"codex\" }",
      example: "daex actions run provider_instances.refresh --input-json '{\"provider\":\"claude\"}' --text",
    },
  },
  provider_logins: {
    status: {
      description:
        "The provider sign-ins your DAEX account keeps for DAEX Cloud, and this computer's part: whether it copies its "
        + "sign-ins (and why not), and what it found for each provider. Never a token, a key or a file's content.",
      input: "object { provider?: string }",
      example: "daex actions run provider_logins.status --input-json '{\"provider\":\"grok\"}' --text",
    },
    captureNow: {
      description:
        "Look at this computer's login files now and copy any changed sign-in into the account, behind the same rules as "
        + "the background pass (an account with DAEX Cloud, sync on, switched on). The user's action; agents are refused.",
      input: "object { provider?: string }",
      example: "daex actions run provider_logins.captureNow --text",
    },
    allowKeychain: {
      description:
        "Copy Antigravity's Google sign-in (the agy CLI login) from this computer's OS keyring into the account, once: "
        + "the macOS Keychain, Windows Credential Manager, or a Linux keyring through secret-tool. macOS, or a locked "
        + "keyring, asks the person first; DAEX never reads the keyring in the background. Refused on a cloud computer "
        + "and for another computer. Only the DAEX desktop app on this computer calls it.",
      input: "object { provider: \"antigravity\", slot?: \"personal\" | \"business\" }",
      example: "(desktop only) provider_logins.allowKeychain {\"provider\":\"antigravity\"}",
    },
    use: {
      description:
        "Pick the sign-in DAEX Cloud uses for a provider: a sign-in's key from status, \"key\" for the saved DAEX Cloud key, "
        + "or null for the newest switched-on sign-in. Only the DAEX desktop app calls it; the CLI, agents and outside apps are refused.",
      input: "object { provider: string, key: string | null, slot?: string }",
      example: "(desktop only) provider_logins.use {\"provider\":\"codex\",\"key\":\"key\"}",
    },
    setCloud: {
      description: "Switch one sign-in on or off for DAEX Cloud. Only the DAEX desktop app calls it.",
      input: "object { key: string, on: boolean }",
      example: "(desktop only) provider_logins.setCloud {\"key\":\"grok/3f9a0c11d2e4.base\",\"on\":false}",
    },
    setCloudAll: {
      description: "The one off switch for all of DAEX Cloud's sign-ins. Only the DAEX desktop app calls it.",
      input: "object { on: boolean }",
      example: "(desktop only) provider_logins.setCloudAll {\"on\":false}",
    },
    setCloudBalance: {
      description:
        "Switch Claude's smart balance on or off for DAEX Cloud. One switch for DAEX Cloud, off at the start, apart from "
        + "each computer's own switch. Only the DAEX desktop app calls it.",
      input: "object { provider: \"claude\", on: boolean }",
      example: "(desktop only) provider_logins.setCloudBalance {\"provider\":\"claude\",\"on\":true}",
    },
    remove: {
      description: "Remove one sign-in from the account; every computer hears it. Only the DAEX desktop app calls it.",
      input: "object { key: string }",
      example: "(desktop only) provider_logins.remove {\"key\":\"grok/3f9a0c11d2e4.base\"}",
    },
    setOnComputer: {
      description:
        "Have one account on a computer, or not. Off removes only that computer's copy of the login, never the login itself; "
        + "on copies it there. Runs on that computer. For one that is offline, run it on any other with its machineKey: it "
        + "applies when that computer is back on. `__ade_cloud__` is DAEX Cloud. The answer's `change` says what happened. "
        + "Only the DAEX desktop app calls it.",
      input: "object { provider: string, key?: string, slot?: string, on: boolean, machineKey?: string, replace?: boolean, evenIfInUse?: boolean }",
      example: "(desktop only) provider_logins.setOnComputer {\"provider\":\"codex\",\"key\":\"codex/3f9a0c11d2e4.base\",\"on\":false}",
    },
    chooseComputers: {
      description:
        "Choose the computers the next new sign-in of a provider on this computer is for (kept for 30 minutes), before the "
        + "person signs in. Without it, a new sign-in is for every computer. Only the DAEX desktop app calls it.",
      input: "object { provider: string, where: { mode: \"everywhere\" | \"only\" | \"except\", machines: string[] } | null }",
      example: "(desktop only) provider_logins.chooseComputers {\"provider\":\"codex\",\"where\":{\"mode\":\"only\",\"machines\":[\"mk_1\"]}}",
    },
    signOutEverywhere: {
      description:
        "End one account: every computer and DAEX Cloud removes its copy, and the provider ends the login when it can. "
        + "Only the DAEX desktop app calls it.",
      input: "object { provider: string, key: string, evenIfInUse?: boolean }",
      example: "(desktop only) provider_logins.signOutEverywhere {\"provider\":\"codex\",\"key\":\"codex/3f9a0c11d2e4.base\"}",
    },
  },
};

export function getAdeActionInputContract(
  domain: AdeActionDomain,
  action: string,
): AdeActionInputContract | undefined {
  return ADE_ACTION_INPUT_CONTRACTS[domain]?.[action];
}
