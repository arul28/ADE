# DAEX Scouts

A scout is a helper the person keeps. Each one has a name, an animal face, one
home computer (one of the person's computers or DAEX Cloud), an optional
project, and one long chat with its own memory. Every project gets one
automatically, named "<Project> CTO": it is the [CTO](../cto/README.md) with
its chat, memory and routines carried over. People make more with **+**, and a
scout can make one when the person asks it to in that chat.

A scout is not a lane or a subagent. Those are throwaway work for one task; a
scout stays until the person deletes it, and only the person can.

The code name is `bot`/`bots`: types, files, IPC channels, routes, setting
keys and the CLI's `daex bots` alias keep it. Copy says "scout" through
`BRAND.BOTS_NAME`, `BOTS_TAB_LABEL`, `BOT_NOUN` and `BOTS_NOUN` (Swift:
`Brand.botsName` and the rest).

## Source file map

| Path | Role |
|---|---|
| `apps/desktop/src/shared/types/bots.ts` | Types and limits: `BotRecord`, `BotSummary`, `BotHome`, `BotBrain`, `BotStatus`, `BOT_REGISTRY_PARTS`, `BOTS_MAX_PER_ACCOUNT` (50), `BOTS_MADE_BY_BOTS_PER_DAY` (25), `BOT_ASK_MAX_HOPS` (3), `BOT_ASKS_PER_BOT_PER_DAY` (200), `BotsCallRequest`, `BotAskArgs`. |
| `apps/desktop/src/shared/botRegistry.ts` | Row keys (`bots.<part>.<id>`), `parseBotRows`, a project CTO's id (`ctoBotIdFor`), a new id (`newBotId`), the default look. Pure; runs everywhere. |
| `apps/desktop/src/main/services/adeActions/actionPolicy.ts` | `botsCallRefusal`, `BOTS_CALL_READ_METHODS`, `BOTS_CALL_PERSON_ONLY_METHODS`: who may call what on a scout's home. |
| `apps/desktop/src/main/services/bots/` | Desktop side: `botCallRouter.ts` (a call goes only to the scout's home), `botRegistryWrites.ts` (tombstone first, 50 cap), `botEventStream.ts`. |
| `apps/desktop/src/main/services/cto/botServices.ts`, `skillShelf.ts`, `aboutYouStore.ts` | One service set per scout (memory, learning, routines, the account copy); the shared skill shelf; "about you" notes shared by every scout. |
| `apps/desktop/src/main/services/chat/agentChatService.ts`, `botHostPort.ts`, `botAskRelay.ts` | A session carries `botId`; `ensureIdentitySession({ botId })`; `acceptBotAsk`; the seam to the brain; an ask's answer through the cross-scope outbox. |
| `apps/desktop/src/main/services/ai/tools/ctoOperatorTools.ts` | A scout's own tools: `listBots`, `askBot`, `createBot`, `updateBot` (core pack). |
| `apps/ade-cli/src/services/bots/` | The brain: `botRegistryStore.ts`, `botHostRouter.ts` (resolve, call, route by home), `botScope.ts` (the bots scope runtime), `botMigration.ts` (each project's CTO becomes a scout), `cloudBootBot.ts`. |
| `apps/ade-cli/src/services/bots/botsScopeRouting.ts` | A scout's own `daex` commands reach the bots scope (`isBotsScopeRoot`); lane, Git, PR and test commands refused there; what the person's client may do there (`botsScopePersonScreenRefusal`); `BotSeatOwners` (a scout as the owner of its screen). |
| `apps/desktop/src/shared/botScreen.ts` | `BotComputerScreen`, the screen `computerView` names; `BOTS_SCOPE_PROJECT_ID`; `botScreenPin(home)`, the pin a client watches a scout's screen through. |
| `apps/desktop/src/shared/botBrain.ts` | `botBrainRefusal(modelId)` and `botBrainNotice(brain)`: the sentence for a model no scout can run on. |
| `apps/ade-cli/src/services/sync/botRemoteCommands.ts` | Sync commands `bots.list`, `bots.call`, `bots.registryWrite` and `bots.screenSubscribe` / `screenUnsubscribe` / `screenStop` for the web client, the iPhone and other machines. |
| `apps/ade-cli/src/cliBots.ts` | `daex scouts` (alias `daex bots`). |
| `apps/ade-cli/src/services/remoteMcp/remoteMcpTools.ts` | DAEX MCP tools `bots_list` and `bots_ask`. |
| `apps/account-directory/src/cloud/botComputers.ts`, `ctoCopy.ts` | A scout's DAEX Cloud computer (`kind: "bot"` launches); the account copy and shelf reads that wake nothing. |
| `apps/desktop/src/renderer/components/bots/` | The Scouts tab, the scout page, its side panel and settings, the new-scout sheet, the avatar (`avatar/`). |
| `apps/desktop/src/renderer/webclient/adapter/bots.ts` | `window.ade.bots` on the hosted web client. |
| `apps/ios/ADE/Views/Bots/`, `apps/ios/ADE/Services/SyncService+Bots.swift` | The iPhone's Scouts tab and scout screens. |

## Where a scout is stored

The registry is account settings rows, scope `all`, one key per part that is
edited on its own: `bots.<part>.<botId>` with parts `bot` (name, look,
`createdBy`), `deleted`, `project`, `home`, `brain`, `mute`, `status` and
`read`. Two machines editing different parts never collide; the same part is
last writer wins. A delete writes `deletedAt` into `bots.bot.<id>` and a
`bots.deleted.<id>` tombstone; either is final. Never remove a scout's rows: a
removed key reads as never written, and an older copy could come back.

A scout's memory and chat live on its home. A project's CTO keeps its project
runtime. Every other scout lives in the brain's **bots scope**: state at
`$ADE_HOME/bots/state`, memory at `botMemoryRoot(state, botId)`, a working
folder at `$ADE_HOME/bots/workspaces/<botId>`. The scope boots only when this
machine hosts such a scout. The account copy (vault kind `cto_copy`, key
`bot.<id>`) carries memory between homes and is what screens read for a
resting DAEX Cloud scout.

### A scout's own commands

A scout's chat in the bots scope runs with `$ADE_HOME/bots/state` as its
project root. The CLI's first step, `projects.add(<that folder>)`, answers
`BOTS_SCOPE_PROJECT_ID` and registers nothing (no project row, nothing in any
project list, nothing on the account), and a call with that id goes to the bots
scope's runtime only while it is up: a computer that hosts no scout answers
"No scout lives on this computer", never boots it. Only a chat that lives in
that runtime (a scout's chat, its child chats, the shells they start) reaches
it; the person's own client (trusted role, no chat: this computer's DAEX or
another of their computers over its paired link) may watch and stop the screen
of a scout that lives there and nothing else; another machine's agents and
brains and every other caller are refused. Inside, the ordinary request handler and action policy
decide. Lane, Git, PR and test commands are refused with the scout's way (start
a lane in the project with `createLane`).

No scout runs on OpenCode: its shells carry no chat identity (one `opencode
serve` serves every chat), so its `daex` commands would be refused here.
`SCOUT_UNSUPPORTED_PROVIDERS` (`shared/types/chat.ts`) takes it out of
`CTO_LIVE_REDIRECT_PROVIDERS`, the gate every brain picker (desktop, web, the
iPhone's mirror) and every home reads, and `daex scouts brain` and a registry
write refuse it. A brain saved before that shows `botBrainNotice(brain)` and
runs on its home's default model.

### A scout's screen

A scout owns a screen of its own on its home, keyed by its id where a lane's
screen is keyed by the lane's: the same seat service, lease, proof, streaming
and takeover ([Mac Desktop](../mac-desktop/README.md)), one X server and one
browser profile per scout on Linux, one virtual display per scout on a Mac;
Windows has one private seat per PC, shared with lanes as before. `daex screen
…` in the scout's chat acts on it with no lane to name (the chat's session id
says which scout; a child chat acts on its parent scout's screen). Its state
lives under `$ADE_HOME/bots/state/.ade/cache`. Nothing starts because a scout
exists. The screen goes when the scout's turn ends with nothing open, watched
or recording; a window left open keeps it until an hour passes with nobody
watching (as for another machine's work copy); a deleted or moved scout and a
stopping brain take it with them (no hand-off across a restart).

`bots.call` `computerView` answers `{ botId, sessionId, laneId, toolUse,
screen }`; `screen` is a `BotComputerScreen` or null and is read from what the
seat service already holds (no helper started, no screen made). A project's
CTO reports its lane's screen there (`ownerKind: "lane"`). A resting DAEX
Cloud home (or one this client has no connection to) answers `{ resting: true,
screen: null }` from `botCallRouter` without waking it.

Watching it takes one route for every home. A desktop addresses the screen
with `botScreenPin(home)`: on this computer a local pin whose root is the
`daex:bots-scope` sentinel (main maps it to `BOTS_SCOPE_PROJECT_ID`, nothing
registered), on another machine a remote pin with that project id. Its
`mac_desktop` stream, reads and stop and its `runtimeEvents.subscribe` (only
`mac_desktop_event`s) go there like any project's. The web client and the
iPhone use the home's sync connection: `bots.screenSubscribe { botId,
subscriptionId, viewerLabel? }` streams to the socket that asked (the frames
are the same `macDesktop.streamRecord` / `streamEnded` pushes), and
`bots.screenUnsubscribe { subscriptionId }` and `bots.screenStop { botId }`
end it. A screen nobody opened answers a sentence; watching never starts one.

On a home with no desktop app attached, `daex browser open` answers a `next:`
line: open the page on the scout's (or lane's) own screen with `daex screen
open <url>`. With the desktop app attached, a scout browses in DAEX's browser.

## Calling a scout

Every call goes to the scout's home (**Built for remote machines** in
`CLAUDE.md`). The brain's `BotHostRouter` resolves the home as local, another
machine, DAEX Cloud, none, deleted or unknown. `bots.call` runs only on the
home itself; `bots.route` (brain, local callers) and the sync command forward
it there. Policy, from `botsCallRefusal`: reads and `ask` are open to anyone
on the account; delete is the person's only, in the DAEX app; the rest needs a
person or the CTO role; another machine's brain may only read and ask.

Reading a resting DAEX Cloud scout never wakes it: screens read the account
copy and the saved chat. Only doing (a send, an ask, a run) wakes it.

### Asking a scout

An ask is a message into the scout's chat with a note saying who asked. With a
reply address, its final reply goes back to the asker:

- From a scout's chat: the `askBot` tool. The answer comes back as a message.
- From any chat or terminal: `daex scouts ask <scout> --text "…"`. In a chat
  the answer comes back into that chat; `--wait` prints it instead (polls the
  scout's chat every 2 s, 10 minutes by default, exit 1 on refused or timed
  out).
- From an app on DAEX MCP: `bots_ask` (waits for the answer).

An ask passed from scout to scout more than 3 times is refused, and one scout
takes at most 200 asks a day.

## Agents and scouts

- An agent may list, show and ask scouts.
- An agent may make or change one only when the person asked in that chat, in
  their own words. `createBot` and `updateBot` refuse in a turn the person did
  not type (a routine, a wake, a webhook, another scout's ask). At most 25
  scouts a day are made by scouts.
- No agent can delete a scout. `daex scouts delete` asks the brain, which
  allows `bots.deleteBot` only for the DAEX desktop app on this computer, and
  prints that only the person can delete one.
- `daex scouts create|rename|look|project|brain|home|mute|send` work from the
  person's own terminal. A terminal inside a chat is clamped to the agent role
  and refused with a sentence pointing at the scout's own tools. An app on
  DAEX MCP may only list, show, read the status of and ask scouts, at any
  access level.

## Changing a scout's brain

The settings page, `updateBot` and `daex scouts brain` do the same three
writes: the `brain` row, the identity's `modelPreferences` (`updateIdentity`)
and the live chat (`chat.updateSession`). The model is checked against the
home's own model list first, and a model no scout runs on (`botBrainRefusal`)
is refused with nothing changed.

- **Applied now:** when the chat update lands, the new model runs from the
  scout's next turn. A turn already running finishes on the old one.
- **Saved, applied later:** when the home refuses the live update (another
  machine's brain may only read and ask), only the row is saved. A scout in the
  bots scope picks it up the next time its home makes sure of its chat while
  it is idle (its next message or ask).
- **Gap:** a project's CTO reads its model from the identity's
  `modelPreferences` only, not the `brain` row. A brain change made away from
  its home saves the row but leaves the CTO on its old model until it is
  changed on the home itself.

## Gotchas

- **One kind of scout.** A project is only a note (the default repository for
  "start a lane"); a scout with no project is the same thing.
- **A DAEX Cloud scout never looks asleep or offline.** Only a scout on one of
  the person's own computers may show "machine offline".
- **Mute silences sound, push and the unread badge.** It never hides "needs
  you".
- **No colour on screen.** The record keeps `look.color`; screens and the CLI
  ignore it.
- **Status reaches screens through rows.** The home brain writes
  `bots.status.<id>` on change; desktop hears `{ kind: "registry" }` from this
  computer's brain and reads the list again. No poll.
- **New fields go in account rows,** never in `.ade/cto/preferences.json`:
  that file is rewritten from the keys a build knows (see
  [CTO](../cto/README.md#where-the-identity-is-stored)).
