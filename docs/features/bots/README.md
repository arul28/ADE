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
| `apps/ade-cli/src/services/bots/` | The brain: `botRegistryStore.ts`, `botHostRouter.ts` (resolve, call, route by home, `chat.cancelStart`), `botScope.ts` (the bots scope runtime), `botMigration.ts` (each project's CTO becomes a scout; the computer whose open makes it is its home, unless the repository already named one in `cto.homeMachine`), `cloudBootBot.ts`, `botDeferredQueue.ts` (asks kept on disk for a resting cloud home until its queue takes them), `botStatusThrottle.ts` (status rows and notices, paced), `botAdoptChat.ts` ("Make this a scout"), `botTranscriptTransfer.ts` (full conversation transfer on moves and pre-release safety proof), `botComputerRelease.ts`, `botPush.ts`. |
| `apps/push-relay/src/accountSettings.ts` | The account settings rows the registry lives in; the 50-scout cap held in each write's own statement (`LIVE_SCOUT_GUARD_SQL`), and tombstones no client may remove. |
| `apps/desktop/src/main/services/analytics/ctoHomeProductAnalytics.ts` | Content-free product facts `scout_hosted` and `scout_ask` ([logging](../../logging.md)). |
| `apps/ade-cli/src/services/bots/botsScopeRouting.ts` | A scout's own `daex` commands reach the bots scope (`isBotsScopeRoot`); lane, Git, PR and test commands refused there; what the person's client may do there (`botsScopePersonScreenRefusal`); `BotSeatOwners` (a scout as the owner of its screen). |
| `apps/desktop/src/shared/botScreen.ts` | `BotComputerScreen`, the screen `computerView` names; `BOTS_SCOPE_PROJECT_ID`; `botScreenPin(home)`, the pin a client watches a scout's screen through. |
| `apps/desktop/src/shared/botBrain.ts` | Which models a scout runs on (`botMayRunOnProvider`), and the sentence when it can't: `botBrainRefusal`. |
| `apps/ade-cli/src/services/sync/botRemoteCommands.ts` | Sync commands `bots.list`, `bots.call`, `bots.registryWrite` and `bots.screenSubscribe` / `screenUnsubscribe` / `screenStop` for the web client, the iPhone and other machines. |
| `apps/ade-cli/src/cliBots.ts` | `daex scouts` (alias `daex bots`). |
| `apps/ade-cli/src/services/remoteMcp/remoteMcpTools.ts` | DAEX MCP tools `bots_list` and `bots_ask`. |
| `apps/account-directory/src/cloud/botComputers.ts`, `botComputerRelease.ts`, `ctoCopy.ts` | A scout's DAEX Cloud computer (`kind: "bot"` launches; only that launch names a computer's scout, a client's `ade_bot_id` metadata is dropped); freeing a deleted scout's computer; the account copy and shelf reads that wake nothing. |
| `apps/desktop/src/shared/ctoTailParser.ts` | Shared `User:` / `Assistant:` parser for `CtoAccountCopy.tail` (used for resting cloud previews and offline-home fallback). |
| `apps/desktop/src/renderer/components/bots/` | The Scouts tab, the scout page, `BotCloudLaunchStrip.tsx` (cloud startup progress strip), `BotLookPicker.tsx` / `botTheme.ts` (inline animal & colour pickers and per-animal tinting), side panel and settings, the new-scout sheet, the avatar (`avatar/`). |
| `apps/desktop/src/renderer/components/bots/BotChildChatPage.tsx`, `botChildChats.ts`, `botsTabMemory.ts` | A chat a CTO scout started, read in the Scouts tab through the CTO's project copy, with its header; the Activity list's summaries it draws from; where the tab was, for a return. |
| `apps/desktop/src/renderer/components/chat/chatPrProjectOpen.ts` | Links in a scout's transcript: a PR opens its project's PRs tab (else GitHub); on the Scouts tab other pages open in the system browser. |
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

**A renamed repository has one CTO.** A project's CTO id is a hash of its
repository's address, and GitHub can rename a repository while some checkouts
keep the old address. A brain that proved the addresses (`repositoryKeys`)
lists them in the CTO's project note (`addresses`); `parseBotRows` then shows
the oldest CTO those addresses name and maps the other ids to it (`merged`).
Look a CTO up through `registry.get` or `registry.canonicalId`, never by
comparing ids or origins. `settleCtoHome` keeps its home the same at every
address: the person's newest choice wins, and a home that a project's open
claimed by itself never beats it. A delete covers every address.

**Read the account before you write a missing row.** A new computer starts with
an empty copy of the account, where every row looks missing, and a write there
replaces the person's. `writeProjectCtoRows` writes nothing until
`registry.synced()` answers, and makes no CTO for a renamed GitHub repository
until this computer knows its addresses (2 minutes at most). A DAEX Cloud
computer makes no CTO for a folder with no repository.

**A project's main scout** is the third option of the new-chat page's start
switch (Chat, CLI, the scout's name; `StartModeSwitch`). The auto-made CTO starts as main; `mainAt` in a scout's project note makes another
one main (the newest wins, `projectMainScout`) or, as `null`, turns it off. The
new-scout sheet and Project settings have the switch, on the desktop, the web
client and the iPhone; `daex scouts project <scout> --main` sets it. With no
main scout the place is gone: the person turned it off, or deleted the CTO. A
deleted CTO is never made again and runs nothing (`setCtoAccountCopyHooks` in
`bootstrap.ts` refuses its turns and holds its routines), `/cto` offers a new
scout, and a new scout for that project starts as main. A CTO's note can't name
another project (`planBotRegistryWrite`): its project is who it is. Any scout
can still work in any project it is asked to.

A delete takes the scout's data with it on every computer that has some.
Each brain's bots scope (`botScope.ts`, `purgeDeleted`) follows the registry
and, only for a scout with a `bots.deleted.<id>` tombstone, deletes its chat
through the chat service's own delete (row, transcript, cache; not kept in
Recently deleted), then its memory folder and its working folder. A scout
that moved away has no tombstone and keeps its old chat readable there; a
registry that could not be read names no tombstone. The chats need that
computer's bots scope up: a scout deleted while that brain was off still has
its folders there, so the brain boots the scope once to purge it; a computer
that never held the scout never boots for it. A project's CTO kept in its
project runtime is not purged there: its chat and memory stay in the
project's own `.ade/`.

A deleted scout's own DAEX Cloud computer is freed by the account server, not
by any app (`apps/account-directory/src/cloud/botComputerRelease.ts`, on the
minute cron), so a delete from any client, older ones too, frees it. It goes
only when every one of these holds: the computer was made by a scout launch
for that scout (`cloud_bot_computers.launched`; never a CTO home computer made
before scouts, which is a person's general computer); the push relay holds
the scout's `bots.deleted.<id>` tombstone and no live scout's `bots.home.<id>`
names that computer (`POST /directory/scouts/release-facts`, read-only,
directory secret); and it rests with every lane's work saved, not in a move,
an update or a server job. The delete is the person's own
(`DELETE /cloud/instances/:id` logic, `deleteComputerAsAsked`) with
`onlyIfRestedAt` from that rest, reason `bot_deleted`, so billing, backups and
the lists close as for a person's delete, and a wake since refuses it with
nothing deleted. An awake computer is checked again once it rests; each
resting scout computer is asked about at most every 5 minutes. A scout that
moved off DAEX Cloud frees its old computer through its new home instead
(`botComputerRelease.ts` in `apps/ade-cli`, reason `bot_moved`, `keepChats: true`),
only after `proveConversationSafe` confirms the left computer's conversation is
readable from the new home or the account's saved chats; the account server
keeps that computer's saved chats and lane backups readable by the owner while
clearing its `@` menus, and purges kept data from earlier deleted launched
computers of the scout once the scout is deleted (either via `bot_deleted` or on
the minute cron).

Moving a scout (Move in Settings › Computer or the Computer tab on desktop and
the web client; Settings › Computer on the iPhone) best-effort flushes the old
live home's latest account copy, writes its `home` row, then asks the new home
to take notes, routines, and the full verbatim conversation (`adoptAccountCopy`
with `fromHome` hint, importing saved cloud chats or the carried tail into the
new home's chat transcript; up to three tries). A DAEX Cloud home shows the
carried conversation immediately while resting and adopts the full copy when its
computer boots (`cloudBootBot.ts`, using fast initial sync and never overwriting
a home if the person moved the scout away while it booted). First messages sent
to an unmade cloud scout sync fast (`botHostRouter.ts` bounded fast-sync + live
`callOnMachine` delivery before falling back to the resting queue) while showing
live startup stages (`BotCloudLaunchStrip.tsx`) and keeping the composer open
for follow-up messages. Work already running on the old computer stays there.
Activity lists the open PRs and the proof of the scout's chat and the chats it
started (`chat.listOutputs` on its home); on the iPhone a screenshot opens
through `chat.getImageDataUrl`.

An account holds at most `BOTS_MAX_PER_ACCOUNT` (50) live scouts. The clients
check first for a quick sentence; the push relay's settings write
(`apps/push-relay/src/accountSettings.ts`) holds the cap in the insert itself,
so two devices creating at once can't pass it. A new `bots.bot.<id>` past the
cap writes nothing: an older client gets `409` with the sentence (the iPhone
shows it), a brain's upload gets the item reason `scouts_limit`, drops the
write and this computer's row instead of retrying it, and the desktop's create
answers the sentence once the upload is back. The hosted web client shows the
same sentence, and so do a brain's own writes of a new scout (`bots.registryWrite`
and `bots.adoptChat` over sync, an agent's create), which wait for that upload.
Deleted scouts don't count; a deleted record written live again counts as a
new scout, and the relay refuses to remove a `bots.deleted.<id>` row.

### Pins

What the person pinned to the top of the Scouts list is one account row,
the same on every machine, the web client and the iPhone:

- Key `bots.pins`, scope `all`. Value `{ "v": 1, "ids": [ … ] }`, in the order
  shown (a new pin goes at the end).
- Each id is a scout id (`bot_…`) or a plain chat as
  `chat:<machineKey>:<sessionId>`, where `machineKey` is the account
  directory's key for the machine the chat lives on (desktop:
  `account.getLocalMachineIdentity().machineKey` for this computer,
  `pairedMachine.machineKey` for a connected one; web: the machine entry's
  `accountMachine.machineKey`). Neither part may hold a colon or a space.
- At most `BOT_PINS_MAX` (20). Read tolerantly (`parseBotPins`): an id this
  build can't read is dropped, a repeat keeps its first place, anything past
  20 is cut, and a value that isn't `v: 1` reads as no pins. `parseBotRows`
  returns them as `pins`, minus scouts that are deleted or unknown.
- A pin whose item is gone is not shown and costs nothing: a missing scout is
  dropped at read; a chat pin shows only while its machine lists the chat (an
  offline machine's pins come back with it). Deleting a chat from its menu
  removes its pin; "Make this a scout" turns the chat's pin into the scout's.
- Written through `bots.registryWrite` with `{ part: "pins", value }` (the
  whole list; last writer wins). It is not one of `BOT_REGISTRY_PARTS`, which
  are per scout: `readBotRegistryChange` / `planBotRegistryChange`
  (`botRegistryWrites.ts`) take a `BotRegistryChange`, which is a
  `BotRegistryWrite` or this. A build older than pins skips the row
  (`unknown_part`) and refuses the write.
- The list shows "Needs you", then "Pinned" (scouts and chats mixed, in pin
  order), then the rest.
- From a terminal: `daex scouts pin <scout|chat-id>` and `daex scouts unpin
  <…>` (the person's terminal; DAEX MCP refuses both). The argument is a
  scout's id or name, a full `chat:<machineKey>:<sessionId>`, or a bare chat
  id, pinned under this computer's key (`machines.list`'s `isThisMachine`) or
  `--machine <key|name>`'s. They write the same `{ part: "pins" }` change
  through `botsRegistry.call` `registryWrite`, with the app's rules: a new
  pin goes at the end, gone scouts drop out, more than 20 is refused, a pin
  already held is a no-op. `daex scouts list` marks pinned scouts and prints
  the pins in order.

### Where Scouts is reached, and making one

The project sidebar's footer has a Scouts item after History, and the home
page has a DAEX Scouts button after "Chat without a project". Both open
`/bots` and show the needs-you count. Their icon is up to three of the
person's own scouts as 16 px stills, the one that needs them (or the newest)
in front (`BotsCluster`, keyed by `useBotFrontFacesKey`, so a scout's
activity never redraws it); a fixed fox, owl and bear before they have one.

The tab remembers where it was. Going back to a plain `/bots` from another tab
(the top tab, the sidebar item, closing a New Tab) opens the scout or chat that
was open (`botsTabMemory.ts`), and the chat's own scroll memory puts it where
it was: at the bottom when it was at the bottom. A link to a scout or chat wins,
a scout deleted meanwhile shows the plain Scouts page, and a sign-out or a change
of account forgets it (memory only, `registerAccountOwnedCache`). The iPhone's
Scouts tab keeps its own navigation stack across tab switches.

A chat a CTO scout started (Activity, Now) opens inside the Scouts tab at
`/bots/<id>/chat/<session>` (`BotChildChatPage`). It reads through the CTO's
project copy on its home (`useBotHomeProjectPin`, the runtime the scout runs
in), not the project-less chats page, which cannot see a project's chats: that
page showed "New chat" and a blank pane for up to a minute while it retried
"not found". The title and first draw come from the summary the Activity list
already read (`botChildChats.ts`, memory only, the account's). Its header is
the scout page's own (`.ade-cto-header`, same height and wash): a pill
centred on the column reads "<title> in <project>", with Back to the scout
(same scroll, through the tab's memory) at the left and Open in Work at the
right, which brings that same project copy (local or on another machine) to
the front and opens the chat in its Work tab. Other scouts' chats use the old
page. A CTO's chat always stays on this page, since the old page cannot read
a project's chat: a copy slower than 5 s shows "Still looking", and a resting
DAEX Cloud home's chat opens once the home is live again (reading never wakes
the computer). A bare `#123` in the transcript is asked of GitHub first, so an
issue opens as an issue. The iPhone lists
these chats in Now without opening them.

The rail has two sections, Scouts and Chats (`RailSections`, laid out by
`layoutRailSections`). Open sections share the height and scroll on their own,
so the top of each list always shows; a collapsed one drops to the bottom as its
header. The choice is kept per computer, and a search opens both. Scouts are in
one order (`botRailOrder`): waiting on the person, pinned, then the latest. The
rail names a computer only when its chats can't be read.

A scout's page draws the chat its registry status names at once
(`registrySummary`) and asks its home behind it (`ensureSession`); a send waits
for that answer. Only a scout with no chat yet shows "Opening…".

On the iPhone, a scout's bookkeeping between two messages (notes, to-dos,
schedules) is one grey line; a tap lists each item (`CtoNotesModel` in
`CtoChatChrome.swift`). A failure keeps its own line. On the iPhone Duo's open
screen the list and the scout sit side by side, and the app's tabs, Scout info
and settings share the side rail (`ScoutsRoot` in `DuoHome.swift`); a fold keeps
the open scout.

In a narrow window (under 768 px) the rail overlays the pane. Opening a scout
or one of its chats puts the rail away, and a button in the page's top-left
corner brings it back (`PersonalChatsPage`, `.ade-bots-content-list-btn`).

The new-scout sheet, with DAEX Cloud picked, says how many of the plan's cloud
computers are in use (`cloudAccountComputers` on the account as already
read). When all are in use it says so, Make it is off, and Upgrade opens the
plan row in Settings.

"Make this a scout" on a plain chat's menu (its row, or the ⋯ in its header)
opens the same sheet named after the chat, its home fixed to the chat's
machine. It calls `window.ade.bots.adoptChat({ target, sessionId, name, look })`
for `{ botId }`; a build without it says "Needs an update on <machine>". The
chat leaves the list and the scout's page opens. From the person's terminal
it is `daex scouts adopt <chat-id> --name "…"`, run on the chat's computer
(`bots.adoptChat` on its brain); an agent, a connected app and another
machine's brain are refused (`botsAdoptChatRefusal`), so a chat elsewhere is
adopted there or from the app.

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

Every scout runs on the CTO's providers (`CTO_LIVE_REDIRECT_PROVIDERS`:
Claude, Codex, Cursor, OpenCode, Copilot and Antigravity, the ones whose chat takes a new
message mid-turn), wherever it runs: a project's CTO in its project runtime
and every scout in the bots scope alike. OpenCode in the bots scope was
checked live on 2026-12-03: the scope admits a scout's own commands only by
the chat they name, and an OpenCode scout's shell carried `ADE_CHAT_SESSION_ID`
and `DAEX_CHAT_SESSION_ID` equal to its own chat id (set per session,
`openCodeSession.ts`). The chat service holds the line by the chat
(`ctoMayRunOn`); before a chat exists the pickers, `updateBot`, `daex scouts
brain` and the registry use `botMayRunOnProvider` / `botBrainRefusal`
(`shared/botBrain.ts`).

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
start`, then `daex screen open <url>` (open needs a running screen). With the
desktop app attached, a scout browses in DAEX's browser.

In the Computer tab, a stopped scout screen reads as stopped: a Stop in the
live pane reads the screen again (the window list goes), and the pane offers
no Start, since only the scout starts its screen, from its chat.

From the person's terminal on the scout's home, `daex scouts screen stop
<scout>` stops it: the brain's `bots.screenStop { botId }` runs the same
`bots.screenStop` sync command the web client and the iPhone send
(`runBotsRemoteCommand`), so it never boots the bots scope and answers the
same sentences. It is the person's only (`botsScreenStopRefusal`: no chat,
agent, run or connected app behind the terminal, the trusted role, this
computer); DAEX MCP refuses it like `adopt`. A scout that lives on another
computer is stopped there or in the app.

## Calling a scout

Every call goes to the scout's home (**Built for remote machines** in
`CLAUDE.md`). The brain's `BotHostRouter` resolves the home as local, another
machine, DAEX Cloud, none, deleted or unknown. `bots.call` runs only on the
home itself; `bots.route` (brain, local callers) and the sync command forward
it there. Policy, from `botsCallRefusal`: reads and `ask` are open to anyone
on the account; delete is the person's only, in the DAEX app; the rest needs a
person or the CTO role; another machine's brain may only read and ask.

Over sync, only the person's own phone or browser (the host's pairing record,
`isInteractiveControllerPeer`) is the person: it may write the registry, make
a chat a scout, watch or stop a scout's screen and send any `bots.call`. Any
other paired peer only reads and asks, on both sync ingresses.

Reading a resting DAEX Cloud scout never wakes it: screens read the account
copy and the saved chat. Only doing (a send, an ask, a run) wakes it.

### Messages, pictures and proof

- A message to a busy scout joins its running turn. `botHostRouter` and
  `PersonalChatScope` send with `routeActiveToSteer`, for every chat provider.
- A scout's chat is not in a project. Its uploads and picture reads go to the
  scout's home through `bots.call`, never to a project's `chat.*` action.
- Proof that a reply cites (also proof a child chat filed) is read with
  `chat.listProof` and `chat.readProof` on the home. Desktop and web use
  `botProofReader.ts`; the iPhone uses `fetchBotChatProof`.

### When a scout asks before it changes something

`runMachineAction` classifies every action from `ADE_ACTION_ACCESS`
(`classifyAdeActionForScout`, failing closed on unknown actions): declared reads
run at once, except sensitive personal-data reads (`SENSITIVE_READ_ADE_ACTIONS`:
`messages.*`, `mac_apps.*` data reads, `passwords.*`, `built_in_browser.messages*`),
which ask with `"Access on <machine>"`. Declared writes and unknown actions ask
with `"A change on <machine>"`. Both require a `purpose` in plain words; the
card shows the scout's face, "<name> wants to <purpose>.", and a quiet line from
the app naming the computer and action.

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
  person's own terminal. A `send` (or any other change to its chat) to a scout
  that lives on another computer or on DAEX Cloud is refused before anything
  is sent: that home hears this computer's brain, and nothing proves a
  terminal is the person's rather than an agent's, so a terminal elsewhere can
  only ask or read it. Send from the DAEX app, run the command on the scout's
  home, or use `daex scouts ask`. A terminal inside a chat is clamped to the agent role
  and refused with a sentence pointing at the scout's own tools. An app on
  DAEX MCP may only list, show, read the status of and ask scouts, at any
  access level.

## Changing a scout's brain

The settings page, `updateBot` and `daex scouts brain` do the same three
writes: the `brain` row, the identity's `modelPreferences` (`updateIdentity`)
and the live chat (`chat.updateSession`). The model is checked against the
home's own model list first, and a model the scout can't run on where it runs
(`botBrainRefusal`) is refused with nothing changed.

- **Applied now:** when the chat update lands, the new model runs from the
  scout's next turn. A turn already running finishes on the old one.
- **Saved, applied later:** when the home refuses the live update (another
  machine's brain may only read and ask), only the row is saved. A scout in the
  bots scope picks it up the next time its home makes sure of its chat while
  it is idle (its next message or ask).
- **Before its home exists:** the new-scout sheet (desktop and iPhone) offers
  the same picker for every home: one of the person's computers lists that
  computer's models (its machine pin), DAEX Cloud lists the account server's
  `GET /cloud/models`, which needs no computer. The pick is the `brain` row,
  written with the scout's other rows. A DAEX Cloud home that rests or is not
  made yet keeps the picker in Settings › Brain too (row only, nothing woken),
  and `daex scouts brain` saves the row when the home doesn't answer, checked
  against this build's models. The computer's bots scope starts the scout's
  chat on `bot.brain` (`botScope.ts` `host`) and applies a newer row on a
  registry change (`syncBrain`), so the first turn runs on the pick.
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
