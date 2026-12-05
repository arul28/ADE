# CTO

Every project's CTO is also one of the person's [DAEX Scouts](../bots/README.md):
its scout id is `ctoBotIdFor(project scope)`, its name and look come from the
account's scout rows, and it shows in the Scouts tab with every other scout.
The engine below (one session, memory, routines, settings) is the same for
every scout; a scout that is not a project's CTO runs it in the brain's bots
scope instead of a project runtime.

The CTO is DAEX's persistent project operator: one chat session per project that
never rotates, a short memory it keeps itself, and a face you can change. The
session is the conversation of record. The model runs on a provider thread that
DAEX throws away and rebuilds when it gets full, compacts, overflows or hits a
model limit, carrying its memory (rules, skills index, notes, open work), the
story so far and the newest messages. Project status is never sent; the CTO
looks it up with `getProjectStatus`. The page is built for one daily chat (the new-chat
page's start switch, a profile panel that opens over the page, quiet chips
instead of tool rows) with a settings page of
five sections: Look, Brain, Memory, Routines, Instructions.

The start switch opens the CTO conversation inside Work. The session list stays
available for filters, dragging, and chat menus. Selecting another chat opens
it in the same area. A link to `/cto` opens Work with the CTO selected. The
switch moves the prompt box between the new-chat and CTO views when motion is
enabled. The prompt carries its text, attachments, issues, and
selected elements. Files staged on another machine are copied when their bytes
can travel. Machine-specific selections and files that cannot be copied stay in
their original composer. Each composer keeps its own model, permissions, lane,
and machine. A composer that answers an open question gives and takes nothing.

The new-chat page prepares the scout's page in the background using the saved
home and chat. This read-only path skips home sync and the calls that can write
to the scout's machine or start work (`cto.ensureSession`, `cto.getState`, and
`cto.getIdentity`).

## Source file map

| Path | Role |
|---|---|
| `apps/desktop/src/main/services/cto/ctoStateService.ts` | Identity ([storage](#where-the-identity-is-stored)), the prompt layers (`IMMUTABLE_CTO_DOCTRINE`, `CTO_MEMORY_SYSTEM_GUIDANCE`, …), `previewSystemPrompt()`, the memory sections `buildMemoryContextSections()`, the turn-start hook `noteTurnStarting()`, and the project status (`readProjectStatus()`, `captureLiveState()`, `renderCtoLiveStateBlock()`). |
| `.../cto/ctoMemoryService.ts`, `ctoNoteText.ts`, `ctoOpenWork.ts` | Notes files, the discovery queue, the injected memory sections; note parsing and near-duplicate check; open work and its auto-closing links (`reconcileLinkedWork`). |
| `.../cto/ctoLearningService.ts`, `apps/desktop/src/main/services/chat/ctoLearningLoop.ts` | Rules, skills, per-turn baselines, the Learned journal, Undo; the post-correction review. |
| `.../cto/ctoMemoryArchive.ts`, `ctoMemoryArchiveOps.ts` | [The archive](#the-archive) (`.ade/cto/archive.db`, FTS5) and its import, search and recall. |
| `.../cto/ctoStory.ts`, `ctoStoryUpdater.ts` | [The story so far](#the-story-so-far): pure planning and the background updater. |
| `.../cto/ctoAccountCopyService.ts`, `ctoArchiveCopy.ts`, `ctoArchiveCopySync.ts` | The account copy (vault kind `cto_copy`), `homeGate`, and the archive inside the copy. |
| `.../cto/ctoStallJudge.ts`, `ctoStallJudgeHost.ts`, `ctoChildReports.ts`, `ctoRemoteChildren.ts` | [Stuck children](#stuck-children-and-waiting-on-you), "Waiting on you", and the record of chats the CTO started on other machines. |
| `.../cto/ctoOrphanReports.ts` | [Reports from a chat the CTO did not start](#reports-from-a-chat-the-cto-did-not-start). |
| `.../cto/ctoChatFollows.ts`, `apps/desktop/src/main/services/ai/tools/ctoFollowTools.ts` | [Following chats it did not start](#following-chats-it-did-not-start) (`followChat`). |
| `.../cto/ctoPromptContent.ts`, `ctoLivePullRequests.ts` | The capability manifest and opening turn; open PRs for the project status. |
| `.../cto/linear*.ts`, `issueTracker.ts` | Linear plumbing the CTO tools call ([Linear integration](../linear-integration/README.md)). |
| `apps/desktop/src/main/services/chat/agentChatService.ts` | The session (`ensureIdentitySession`), `refreshCtoProviderThread()`, `onCtoTurnSettled()`, quick replies, quiet ends, `getCtoAttention()`, `readCtoHistory()`. |
| `.../chat/ctoThreadSettle.ts` | Refresh triggers (`CTO_REFRESH_OCCUPANCY_PCT` = 55), the overflow resend and the account choice. Backups are the fallback chain. |
| `.../chat/ctoQuietTurn.ts`, `ctoTurnContext.ts`, `providerThreadContinuity.ts`, `sessionTurnHealth.ts` | Quiet-turn state, small pure helpers, which provider thread the next send lands on, turn health. |
| `.../chat/chatScheduledWorkScheduler.ts`, `scheduledWorkCheck.ts` | Routines (scheduled work), pause / run now, routine checks. |
| `apps/desktop/src/main/services/ai/tools/ctoOperatorTools.ts`, `ctoToolPacks.ts`, `ctoExecutionLane.ts`, `ctoCrossMachine*.ts`, `universalTools.ts` | The CTO's tools, the pack list, where `spawnChat` runs, cross-machine tools, `recordDiscovery`. |
| `apps/desktop/src/renderer/components/cto/` | The `/cto` page (`CtoPage.tsx`), header, side panel, library, routines, open work, Waiting on you, welcome, account-copy view, settings, memory panel, avatar (`avatar/`), hooks. |
| `apps/desktop/src/renderer/components/chat/cto/` | Calm chat: working line, chips, spawn rows, Learned row, step words. |
| `apps/desktop/src/shared/types/cto.ts`, `shared/types/chat.ts`, `shared/ctoHomeMachine.ts` | Types (a cross-platform contract for iOS), `CTO_LIVE_REDIRECT_PROVIDERS`, reactions, the home-machine setting. |
| `apps/ios/ADE/Views/Cto/` | The iOS CTO tab, settings and profile sheet. |

## Gotchas / fragile areas

- **A refresh never runs mid-turn.** `refreshCtoProviderThread` records
  `ctoRefreshPending` and the next settled turn runs it.
- **Forget every provider pointer.** Claude resumes its SDK id, Codex its
  `threadId`, Cursor its agent. The refresh clears every field
  `persistedPointerState` knows, writes both metadata copies, and sets
  `claudeFreshThreadPending`. Codex refuses a fresh thread while a `threadId`
  exists, so clear first.
- **No full replay** for the CTO; a refresh carries its memory, the story and the
  newest messages.
- **Nothing large rides every send.** The ~21 KB static block and each part of
  the memory are staged once per provider thread and again only when their own
  content key moves. Re-sending the static block every turn once grew a CTO
  thread from 46k to 237k input tokens; re-sending memory and a live status
  block added 10-13 KB to every message and taught the CTO to answer status
  from a stale copy.
- **A section counts as sent only when a send delivered it whole.** Codex cuts
  the prefix to its input cap by keeping the tail; a section that starts before
  the cut stays armed. A refused or unanswered send re-arms the sections it
  had counted (`restoreConsumedTurnContext`), because the CTO's send path
  rebuilds the prefix from those flags.
- **Occupancy 55% is deliberate**: small threads are fast and cheap. Change it
  with measurements.
- **Notes caps are the point.** Past the project cap the coldest notes move to the
  archive (never truncated, refused when there is no archive). Notes about the
  person are refused when full, never archived (they are machine-wide; one
  project's archive would hide them).
- **`replaces` and `forget` must match exactly one line**; otherwise refused with
  candidates.
- **`<ADE home>/cto/USER.md` is machine-wide.** A project fact there leaks.
- **`readHistory` reads ended sessions too.** Don't scope it to the current one.
- **Backups are the CTO chat's fallback chain** (`chatFallbackChainEngine.ts`),
  one engine and one editor with every chat. Don't add a CTO-only backup path.
  Overflow is not a fallback (it gets a fresh thread).
- **The mid-task wrapper is for the person only** (`sentByUser`), never inferred
  from metadata.
- **Avatar and personality live in `.ade/cto/preferences.json`** because older
  builds rewrite `identity.yaml` from known keys and dropped them. Do not put
  a new field there: `preferences.json` is rewritten from the keys a build
  knows too, so an older build strips it the same way. A new field about a
  scout (look, brain, project, home, mute) goes in its account rows
  (`bots.<part>.<id>`, [DAEX Scouts](../bots/README.md#where-a-scout-is-stored)).
  `writePreferences` keeps the known keys a call does not name, so an identity
  change never drops a chain still waiting for the CTO chat.
- **The avatar must stay compositor-cheap**: transform and opacity only, step
  timing for idle loops, paused off screen, still at ≤ 24 px, respects reduced
  motion.
- **Panel reads go to the home machine** with its `pin`; a null pin talks to the
  tab's machine.
- **The CTO does not write the repository.** Git mutations and file writes are
  refused in code; work goes through `spawnChat` on its own lane.
- **The CTO tool server needs its bearer as a plain record.** `leaseHeaderRecord`
  turns the lease's array header into `{ name: value }` for Copilot, Pi, Muse,
  OpenCode and Cursor; without it they reached none of the CTO's tools.
- **Every provider's turn must consume the staged context**
  (`consumePendingTurnContextPrefix`), or the CTO runs with no memory.

## Domain model

### One session forever, one provider thread at a time

One CTO session per project (identity key `cto`), pinned to the primary lane,
`full-auto`, hidden from every roster, never rotated. `ensureIdentitySession`
serializes per key, so concurrent callers never make two threads or two opening
turns; the reuse path resends the opening turn if its marker is missing and no
person message exists.

`refreshCtoProviderThread(managed, reason)`:

1. Refuses during a turn or an account move and records `ctoRefreshPending`
   (persisted).
2. Tears the runtime down and forgets every provider pointer (Claude, Codex,
   Cursor, Droid, Copilot, ACP, Pi, Muse ids), writing both metadata copies.
3. Re-stages the static prompt, every memory section, the model line and the
   conversation tail.
4. Emits a quiet `system_notice` `cto_context_refreshed` (drawn as nothing on the
   CTO page and iOS, a hairline divider elsewhere).

Reasons: `occupancy` (completed turn at ≥ 55%), `compaction` (any completed
compaction), `overflow` (a `context_overflow` failure; the person's message is
resent once, marked `metadata.ctoResend`), `model_fallback`, `manual` (settings
button, `cto.refreshContext`, `cto_state.refreshContext`) and `cold_cache`
(decided on send: an expired prompt cache on a thread big enough that Compact
first would offer, via `refreshCtoForColdCache()`). A Cursor Cloud CTO refuses.
A person's Stop is not a failure. Settled-turn work waits 5 s for idle, then is
kept on `ctoPendingSettledAction` and retried.

### Memory

| File | What | Cap |
| --- | --- | --- |
| `.ade/cto/MEMORY.md` | Project facts, one line each | `CTO_PROJECT_NOTES_MAX_BYTES` (4096) |
| `<ADE home>/cto/USER.md` | Facts about the person, every project on the machine | `CTO_USER_NOTES_MAX_BYTES` (2048) |
| `.ade/cto/open-work.json` | Work the CTO started and has not finished | 20 open, 30 finished |
| `.ade/cto/RULES.md` | Standing rules, `- rule — why.`, injected in full | `CTO_RULES_MAX_BYTES` (4096) |
| `.ade/cto/skills/<name>/SKILL.md` | How-tos; only the index is injected, `readSkill` reads one | 40 skills, 8 KB each |

- Writes are atomic and secret-scrubbed. A note is one line (≤ 400 chars). A note
  that duplicates an existing one (Dice ≥ 0.8) is not saved. A rule close to an
  existing one (Dice 0.6) is refused, so the CTO sharpens it with `replaces`.
- Coldest = least recently written, repeated or recalled. The notes editor
  (`cto.updateNotes`) moves only pre-existing lines out, and is refused when its
  added lines alone exceed the cap. Editors send `baseHash`; a changed file is
  refused with `CTO_NOTES_CHANGED_ERROR` (match with `isCtoNotesChangedError()`).
- **Open work.** `trackWork({ title, text, owner, chatSessionId | prNumber,
  machine })` and `finishWork({ id, outcome })`. A linked item closes itself when
  its PR merges/closes or its chat comes to rest after a clean turn
  (`reconcileLinkedWork`, run per turn, on reads and on PR changes, single-flight).
  An unparseable file is moved aside to `open-work.json.corrupt-<ms>`.
- **Learning.** Each turn has a baseline (`beginLearningTurn`); at turn end
  `finishLearningTurn` diffs and emits one `cto_learned` event with its changes,
  saved under `.ade/cto/learning/turns/` (newest 60). The person's own writes move
  the baseline. Undo (`cto_memory.undoLearned`, person-only) restores one change,
  refuses if it would undo a later edit, and adds it to the undone list, which the
  CTO's tools then refuse to redo (newest eight injected) unless
  `personAskedAgain: true`.
- **Review after a correction.** If the person's message reads as a correction
  (`ctoCorrectionExcerpt`) and the turn saved no lesson, one hidden `cto_review`
  continuation asks the CTO to fix the cause and end with `noReply` (at most every
  5 minutes per thread; clients draw nothing for it).

### What the CTO is given each turn

**Once per provider thread, and again only when its content changes.** Each is
its own staged section (`ctoStaticContext`, `ctoTurnSections` in
`agentChatService.ts`) with a content key, so a changed rule re-sends the
rules and not the notes:

- the static block (~21 KB, the same as the Instructions preview): doctrine with
  the chosen voice, continuity model, memory guidance, the DAEX knowledge
  document and the capability manifest (generated from
  `createCtoOperatorTools()`);
- each part of the memory (`buildMemoryContextSections()`), in order: CTO
  context (name, persona, preferred model), Rules, Skills index, Undone by the
  person (`(none)` when empty, so an emptied list is said too), project notes,
  notes about the person, Open work;
- the running model and account line.

A new provider thread gets all of them again: occupancy, compaction, overflow,
model fallback, cold cache, a manual refresh, a provider-side reset, a resume
onto a new thread, a restarted brain (the flags live in memory) and a home move.

**Every send:** the person's clock and the reactions since the last turn. On an
intact thread with nothing changed a send carries about 200 characters of
context.

**Never sent: project status.** The CTO reads it with `getProjectStatus` (core
pack, every transport: the in-process tools, the `daex-cto` MCP bridge and the
CLI's `CTO_OPERATOR_TOOL_SPECS`), captured fresh on each call
(`readProjectStatus()`, single-flight). It covers who waits on the person,
machines, lanes, active chats, working chats on other online machines
(`peekRemoteWork`, at most a minute old, never waking a machine, off with the
cross-machine switch), every open PR on the repository
(`ctoLivePullRequests.ts`, labelled by where it lives), scheduled work,
automation runs and sources that could not be read. Cap
`CTO_LIVE_STATE_MAX_CHARS` (7000). The doctrine tells the CTO to look status up
before it states the status of a lane, chat, PR, machine or routine, and never
to answer it from memory or an earlier message.

**At the top of every CTO send** (`prepareCtoTurnContext`, waits at most
350 ms): `noteTurnStarting()` reconciles linked open work, so the open-work
section is current, and asks the cross-machine bridge for its other-machine
read (`peekRemoteWork`, background, at most once a minute). Then the prefix is
rebuilt from the flags. Hidden wakes (child reports, stall nudges, follows,
routines, the correction review) and the headless path follow the same rule.

The conversation tail rides only when the next send lands on a different provider
thread than the turns happened on.

### The story so far

A fresh thread gets one history block (`buildCtoHistoryBlock`): a "this is a
record" line, `<story_so_far>` (four sections, ≤ 12,000 chars, `.ade/cto/story.json`),
turns a home move carried, a count of uncovered older messages, and the tail in
`<conversation_history>` (≤ 36,000 chars, 4–40 messages, widened over messages
the story does not cover yet). Quoted tags are defused.

The story is written in the background by the chat-naming helper model (the
CTO's own model when none), in the person's time zone: every 6 turns when at
least 12,000 uncovered characters exist, and forced on every fresh thread. One
update per chat at a time; at most 4 helper calls of 40,000 chars per run; the
story only moves forward (`coveredThrough`). An answer must look like a story
(`acceptCtoStoryAnswer`) or it is dropped and that chat waits 10 minutes. An
unreadable `story.json` stops updates (`cto.story_unreadable`) rather than being
overwritten.

### The archive

`.ade/cto/archive.db` is project-scoped SQLite with FTS5, opened on first use and
moved aside (never deleted) if it will not open. It holds notes that left the
notes (`cold`, `replaced`, `forgotten`), `fact`/`decision` rows each story fold
extracts (up to 30, citing source lines, including tool results), drained
discoveries, and every story version. `searchMemory` is keyword search (or
newest-first paging); `recallNote` brings a note back through `remember`. Nothing
from the archive is injected into a turn.

In the account copy the archive travels as content-named gzip chunks plus an
index (`archive`, `archive:<sha>`, same `cto_copy` kind), with shelf ceilings
(older rows past a ceiling stay local, `copyFloor`). A save writes missing chunks,
then the index, then tombstones only for its own previous chunks. A new home
takes the archive after the notes; it dedupes, so taking it twice is harmless. A
home never overwrites another machine's index before taking it in.

Surfaces: `cto_memory.searchArchive` / `recallArchived`, IPC
`ade.cto.searchMemoryArchive` / `recallArchivedNote`, the same remote commands,
and Settings › Memory › Archive. Every UI call carries the home's pin.

### `readHistory`

`readHistory({ query?, before?, limit? })` reads every CTO session of the project:
paged newest first, or every-word search with neighbouring messages. Limit 20
(max 50).

### Where the identity is stored

`.ade/cto/identity.yaml` plus the synced `cto_identity_state` row (newer
`updatedAt` wins, ties to the file): name, persona, standing instructions,
`modelPreferences`, onboarding, cross-machine switch. `avatar` and `personality`
live in the per-machine sidecar `.ade/cto/preferences.json`; `getIdentity()` lays
it over the record. `normalizeIdentity` keeps unknown keys; `updateIdentity`
accepts only known ones, and refuses `fallbackModels` (an older phone's backup
list) with a sentence pointing at the Fallback chain.

### Personality and voice

`identity.personality` is `focused` (default, adds nothing), `friendly` or
`playful`; precision rules always win. The doctrine asks for one to three short
sentences, answer first, no headings, no narration or closing offers.

### The avatar

`CtoAvatar` is an SVG character: seven shapes (`CTO_AVATAR_SHAPES`), four eyes
(`CTO_AVATAR_EYES`, default caret), calm or lively energy, states idle, working,
thinking, waiting, asleep, happy, error (`deriveCtoAvatarState()`; happy and error
are 1.4 s blips), and motion modes `static`, `lazy` (default), `live`.

A CTO carried over to a scout has an animal look (`BotLook` in its registry
record, read through `window.ade.bots`). Then every CTO surface (pill, side
panel, calm-chat working line, sidebar entry, Settings › Look, welcome, home
chooser) draws the scout's `BotAvatar` (`components/bots/avatar/`) instead of
the kit; the kit stays only for a stored look with no animal, or a build with
no `bots` preload. `CtoAvatar` dispatches on the look
(`ctoStateOnBotAvatar`): working and thinking play the thinking loop, waiting
the signature move, happy done, error failed; idle and asleep are the still.
Asleep shows the dimmed offline still only for a machine home that cannot be
reached, never for a home on DAEX Cloud. The page provides the look and the
home through `CtoLookProvider` (`botLook`, `cloudHome`, `homeOffline`), so the
working line needs no props of its own. With an animal look, Settings › Look
offers Animal and Colour (written to the registry with `writeBotLook`); Shape,
Eyes and Energy go. The iPhone draws the same avatar with
`Views/Bots/BotAvatarView.swift`.

### Fallback chain

The CTO's backups are its chat's fallback chain, the same engine and editor as
any chat (`docs/features/chat/README.md`, Fallback chain). CTO settings › Brain ›
Fallback chain opens `FallbackChainEditor` on the CTO chat with the home's pin;
the CTO chat shows `FallbackChainMark` beside the composer (the pane hides model
controls but not the mark). At a usage limit Smart Balance moves accounts first;
when it can't, the chain moves down (`runPendingUsageLimitMove`, and the pill's
Continue on <account>). The CTO is never handed off as a new chat
(`handOffUsageLimitChat` refuses `cto`); with no chain it waits for the reset.

- **Steps** must be on `CTO_LIVE_REDIRECT_PROVIDERS`: refused on save
  (`fallbackStepProviderRefusal`), skipped at run time, filtered in the editor
  (`allowedStepProviders` on the chain view).
- **Main model:** `identity.modelPreferences` stays the main pick. The chain's own
  moves and returns never write it (`persistCtoModelPreference` skips
  `keepsChain` updates and a thread on a step); the ensure reconcile leaves a
  thread on a step where it is. A new main model in settings is a model change
  and removes the chain, as on any chat (settings asks first); a thinking-level
  change keeps it, and on a step it is saved for the return.
- **Migration** (`adoptCtoFallbackChain`, on every CTO ensure and before each
  CTO send): a chain waiting in the sidecar becomes the CTO chat's chain once,
  then leaves the sidecar (`clearPendingFallbackChain`), so a second load does
  nothing. Sources: `fallbackModels` (an older build's list: same order, effort
  and account, `end: "wait"`, `returnWhenReset: true` and every trigger on,
  which is what the backups did) and `pendingFallbackChain` (a home move's,
  with its own `triggers`). Unknown models, a
  provider the CTO can't run on, and repeats are dropped with a
  `agent_chat.cto_fallback_step_dropped` log line; a named account this machine
  lacks is dropped from its step (`cto_fallback_account_dropped`), which then
  runs on the default account. An older build's "on a backup now"
  (`PersistedChatState.ctoFallback`) becomes the chain's place with its planned
  return. Only a chat owned by another runtime keeps the list waiting.
- **Home moves:** the account copy carries the chain (`CtoAccountCopy.fallbackChain`,
  named accounts by email, most room as `auto`; no steps clears the new home's).
  The new home stores it as `pendingFallbackChain` and the CTO chat adopts it.
  A copy from an older build carries `identity.fallbackModels`, which goes the
  same way.
- **What changed from the old backups:** the failures it moves on are the
  chain's `triggers`, chosen in the editor's "Move on when…" (usage limit
  always; overloaded, model unavailable, out of credits, no access and CLI
  missing are options, all on for a migrated list), read by the same
  classifier the old list used (`fallbackTriggerOfFailure`); it sends the
  chain's continue prompt rather than re-sending the person's message; the
  main model and the chain's end and return are set in the chain editor (up
  to six steps).

### Providers that can be the CTO

`CTO_LIVE_REDIRECT_PROVIDERS`: claude, codex, cursor, opencode, copilot, antigravity, each
verified live as the CTO (mid-turn messages join the turn, tools load, notes reach
the model, `replyNow` answers in seconds). Pi and Muse are left out until they
pass the same check; every other provider is ineligible. The list is its own
contract, not read off the composer. Pickers filter on the launch provider, explain
why ineligible providers cannot run scouts instead of showing an empty catalog, and
the runtime refuses an ineligible model. Copy: `CTO_ELIGIBLE_PROVIDERS_COPY`. A scout in its
home's bots scope runs on the narrower `BOTS_SCOPE_SCOUT_PROVIDERS` (no
OpenCode); a project's CTO in its project runtime is not limited by it
([Scouts](../bots/README.md#a-scouts-own-commands)).

### Quick replies while working

A person's inline message to a running CTO turn is wrapped (the bubble keeps
`displayText`; `metadata.ctoMidTask`) asking the model to answer briefly with
`replyNow` and continue. Only for identity `cto`, inline delivery, a running turn,
and `sentByUser`; never for wakes, reports, relays or slash commands. Each wrapped
message grants one `replyNow` (max three per turn). `postCtoInterimReply()`
flushes the provider's buffer and commits its own `partial_answer` text event so
it never merges with streaming text.

### How a turn ends

A written reply, a reaction, or nothing:

- `noReply()` ends the turn silently: for a wake that gives the person nothing new, or after reacting `👀` while a helper looks. On a turn where the person wrote, `noReply()` refuses until the scout has replied in words or reacted (for example `👀`); if a turn where the person wrote still ends cleanly with no words or reaction, the host emits a fallback reaction (`👀` if it delegated, otherwise `👍`) before `done`.
- `react({ emoji })` puts one emoji (`CTO_REACTION_MEANINGS`: 👍 👀 ✅ 🎉 ❤️ 😂 😢)
  on the person's newest message the turn has read.

Both reach Claude in-process and other providers through the internal `daex-cto`
MCP server, landing in `endCtoTurnQuietly()` / `reactToCtoMessage()`. After either,
the turn's later text is dropped (👀 excepted: it promises an answer). Quiet ends at
`done`, the next turn, or when the turn reads a new message. When a mid-task person
message landed right as the previous turn ended and is handled in the immediately
following turn, `noteCtoSteerStarted()` / `ctoPendingMidTaskReactTarget()` lets
`react` target it; any other turn that read no person message may only swap a
standing 👀 (`ctoLookingReactTarget()`). Refusals return `success: false` with a
note. Non-person wakes (child reports, routines, background completions) clear any
stale `replyTarget` once the previous person turn ended or was answered, so late
notices stand on their own without attaching a `replyTo` link to an old message.

The person can react to CTO replies — either the whole message or a specific
paragraph, list item, or block — using 24 emojis (`CHAT_REACTION_EMOJIS`,
`chat.reactToMessage` with the chat's pin; key from
`assistantMessageReactionKey()`, optional `part` with deterministic FNV-1a id).
Part reactions appear as Slack-style emoji chips directly under the matched
paragraph or block (falling back under the message's last line when unmatched);
whole-message reactions sit in an always-visible row under the last line, separate
from the hover footer. Clicking/tapping a chip removes it. Reaction changes (add, change, or remove)
coalesce over a 4-second settle window on the scout's home machine and wake the
scout silently (`hostContinuation.reason: "cto_reaction_wake"`, net no-ops
cancel). While silent, desktop, web, and iOS hide the wake row, reasoning,
`noReply`, working line, avatar animation, and Scouts-rail "Working" state; the
turn promotes to visible only if the scout replies, runs real tool work, or
needs the person (otherwise it ends quietly with nothing shown). If the scout is
already working, settled reactions steer into the running turn without ever
interrupting — where the provider has no non-interrupting steer (Cursor Cloud,
queue-only providers), they wait for that turn to end; if a pending
input/approval card is open, they wait until it clears, including a card that
outlives its turn. Mid-task and out-of-order scout replies attach a clickable `↩ <preview>`
reply-to link back to the person message they answer, hidden when that message
sits directly above the reply.

The doctrine: reply when asked or when the person must act; react when no words
are needed; stay silent when a wake brings nothing new; never announce that it
started a helper.

### How the CTO delegates

Inline for a call or two; a background helper for small checks and multi-step work
that changes no repository; steer a running agent on closely related work when one
is already active; a new lane via `spawnChat` for independent work that changes a
repository. Claude uses `Agent` with `run_in_background`, OpenCode `subagent`;
Codex, Cursor and Copilot have no helper that wakes the CTO, so they use a
`spawnChat` helper (`permissionMode "plan"` with `laneId` and `project` omitted,
running locally on the scout's own lane/workspace without creating a new lane —
works for both project-backed and projectless scouts). Proof goes in replies as
`![…](ade-proof://<id>)` lines; for remote children `getChatProof` copies files
home ([Proof in the CTO's answer](../proof.md#proof-in-the-ctos-answer)).

### Where CTO-launched work runs

`spawnChat` without a `laneId` creates a fresh lane (`createCtoExecutionLaneResolver`,
shared by the in-process CTO and the MCP bridge), except a local `permissionMode:
"plan"` helper, which reuses the scout's own workspace/primary lane (including for
projectless scouts in the bots scope, whose local helper chats are isolated per
scout and purged when the scout is deleted); an explicit `laneId` is honoured.
A local spawn onto the main checkout is refused unless `permissionMode` is `plan`.
With no `permissionMode` a `subagent` child starts at the CTO's own level (full
access), and a peer or a remote chat at its machine's default (full access unless
the project sets otherwise). The result's `access` is the level the chat really
runs at, read from its native fields by the permission ladder
(`sessionPermissionLevel`; `unknown` when it rests on a config file or the
session lacks the field its runtime reads, as from an older brain);
`accountChosenBy` is `requested` or `machine_pick`, and a local spawn also names
the account (`accountLabel`, from the cached usage snapshot).
`machine` names another machine, with a one-time check-in to wake the CTO; the
check-in tells the person only a result they have not heard or what they must
do, and otherwise ends with `noReply`. Nothing cancels it when the chat finishes
early. A finished child reports as one line (title, provider, outcome, PR).

A message the CTO sends to a chat (`sendChatMessage`, `steerChat`, the first
message of `spawnChat`, on any machine) carries `metadata.sentBy = { kind:
"cto", sessionId }`. The chat's agent reads one line above it ("DAEX note: the
CTO chat sent this message, not the person in this chat."), and the message
does not count as the person's: it does not cancel a queued move, the child's
report does not count it as a user message, and a rebuilt thread labels it
"DAEX (on the user's behalf)" while keeping it as the chat's task. It still
clears the chat's settled, attention and failed-turn marks, because it starts
new work. See [Chat turns from an app](../ade-mcp/README.md#chat-turns-from-an-app)
for the line itself.

### Reports from a chat the CTO did not start

A subagent whose parent is deleted reports to the nearest live chat above it,
else to the project's CTO, and its relink line names that chat. When the CTO is
that chat, only a failed turn or a PR event wakes it: a PR opened, its checks
failed (once per head commit), or it merged, each once per chat
(`ctoOrphanReports.ts`, in memory, so a restart may repeat one). Every other
turn leaves the quiet `spawn_completed` line with `ctoQuiet: "orphan"`, which
the CTO can read later. Chats the CTO started itself still wake it after every
turn. A chat with no parent at all never reports.

### Other scouts

`listBots`, `askBot`, `createBot` and `updateBot` (core pack) let the CTO, and
every scout, see the person's other scouts, ask one a question (the answer
comes back as a message), and make or change one when the person asked in that
chat. None of them deletes a scout. See [DAEX Scouts](../bots/README.md#agents-and-scouts).

### Following chats it did not start

`followChat` (core pack) lets the CTO follow one chat (`sessionId`), one lane
(`laneId`), or with neither, every chat in the project, until it calls
`followChat` with `stop` (`list` shows them). It is the in-process twin of
DAEX MCP's [`follow`](../ade-mcp/README.md#follow): `ctoChatFollows.ts`
listens to the same event hub, names the same groups (`turns`, `input`,
`children`, `notices`, `proof`, `limits`, `prs`; default all) and writes the
same one-line summaries. Quiet turns are left out unless `includeQuiet`.

- **One wake, calm**: events wait 5 s and reach the CTO as one wake
  (`hostContinuation.reason: "cto_follow"`, "Followed chats:" and at most 8
  lines, the rest counted). While the CTO is mid-turn or waits on the person
  they keep waiting, and go 2 s after its turn ends or its card is answered,
  as a stall nudge waits. No poll: only the hub's events start a send.
- **No double notice**: the CTO's own thread is never followed. A chat whose
  parent is this CTO (one it started, or an orphan relinked to it) already
  tells the CTO its turns (`cto_child_report`, the orphan rules) and its cards
  (the stall judge), so a follow leaves out its turn ends, questions and
  answers; its notices, proof, usage limits, deletion and PR changes still
  come. A lane or project follow leaves out chats another chat started.
- **Stored** in the project's kv (`cto:follows:v1`, at most 50). A chat
  follow ends when the chat is deleted (the wake says so). Events waiting when
  the brain stops are lost; the follows are kept. Like the record of remote
  launches, the follows do not move with the CTO to a new home.
- **This machine only**: the hub holds this machine's events. Reading another
  machine's would need a forwarded read on a schedule (the one `events_poll`
  makes), and the CTO's read of other machines runs only at its turn starts and
  status reads, so it cannot wake an idle CTO. A `machine` that names another machine,
  or a chat that is not here, is refused with "not supported" and a pointer to
  `getChatStatus` with `machine`; a chat the CTO started there still reports
  through its check-in.
- **Every provider**: it is an operator tool like `setNeed`, so every CTO
  provider gets it through the same tool map (Claude MCP, Codex dynamic tools,
  the HTTP lease for the others). The `ade` CLI bridge's list of CTO tools
  (`CTO_OPERATOR_TOOL_SPECS` in `apps/ade-cli/src/adeRpcServer.ts`) does not
  list it yet.

### Stuck children and "Waiting on you"

The stall judge (`ctoStallJudge.ts`) calls a child stuck after: 2 minutes on a
question or permission card; 3 minutes idle (with a PR needing work, ready, or no
PR); 20 minutes mid-turn with no output. Children quiet on purpose (settled,
snoozed, archived, at a usage limit, waiting on background work, a schedule or a
PR watch) and stalls older than a day are left alone. A `subagent` child idle
with no PR work, whose last turn completed and whose report for that turn woke
the CTO, is not nudged: the report was the news. The proof is in the CTO's
in-memory events (`ctoChildReports.ts`): the `cto_child_report` wake for that
child turn, and its `spawn_completed` notice (status `completed`, newer than
the child's last move). A notice alone is not proof: a peer child, a quietly
routed subagent and a CTO that moved to another machine get the notice with no
wake, so those children are still nudged. One notice is proof alone: the quiet
line of a chat the CTO did not start (`ctoQuiet: "orphan"`, see
[Reports from a chat the CTO did not start](#reports-from-a-chat-the-cto-did-not-start)),
so an orphan that goes idle after such a turn is not nudged; its PR, card and
hung-turn stalls still are. That stall is recorded as told, so it
stays quiet when the proof is gone later. When delivery cannot be shown (a
restart, a report still in the outbox, a failed or stopped turn, a report for
an older turn) the idle nudge still goes.

A stall's key is the child, what it waits on and its last move (resolved from the
child's persisted `lastActivityAt` plus the loaded runtime's live-only event
clock `lastLiveActivityAt` while a turn is active, never from metadata-only
reloads), so a child that
moves and stalls again is a new stall. A PR stall is keyed on the PR instead:
its number, the state that is the stall (conflicts, failing checks, changes
requested, behind its base, ready) and its head commit. A PR that stays red or
stays ready through more child turns is told once; a new push or a new state
is told again. The CTO gets one
`Stall nudge:` wake (`hostContinuation.reason: "cto_stall_nudge"`) per stall, at
least 5 minutes apart, at most 5 stalls each; state in kv `cto:stall-nudges:v1`
(at most 400 keys) and `cto:stall-last-nudge:v1`. The first run after an
upgrade records a baseline and tells no one. When a stall-nudge turn finishes
quietly after checking the child, the collapsed stall pill appends the outcome
(`Checked · still working`, `Checked · sent it a fix`, `Checked · flagged for
you`, or `Checked · started a task`); expanding the pill shows the stuck-chat
details with internal scout instructions stripped.

The CTO fixes what it can, or calls `setNeed(sessionId, line, machine?)`, which
puts a row on the **Waiting on you** card above the composer (desktop, web, iOS;
`cto.getNeeds`). A need clears when the child moves or its card is answered. The
stall judge watches children on the CTO's own machine only, but a need may name a
chat the CTO started on another machine: the line is the CTO's own record and is
kept on its machine. The proof is the CTO's record of its remote launches (kv
`cto:remote-children:v1`, at most 200, written by `spawnChat` with `machine`,
including a DAEX Cloud chat whose computer is named later), never a bare id. Such
a need is read from the cross-machine bridge's last read of that machine
(`peekRemoteChat`, by machine id; no network, no wake; the read starts at each
CTO turn start and status read, at most once a minute): it clears when that
chat is done or came to rest after the need was set, and stays while that
machine has not been read. The record does not move with the CTO to a new home.

A need for a chat on another machine carries `machine {id, name}` in
`cto.getNeeds` (`id` is the account machine key; older hosts send none). Its row
says "on <machine>" and opens the chat on that machine: desktop and web
(`useCtoNeedOpener.ts`) take the pin of that machine's copy of the repository
(`useActiveRepositoryCopies`) and pass it to the Work tab's select request; when
that machine is offline or not connected, a toast says so and nothing opens. The
iPhone (`CtoStore.openNeed`) sends its Work navigation request with that
machine's `accountMachineKey`.

### Tool packs

`ctoToolPacks.ts` is the closed pack list. `core` is always loaded; other packs
stay callable with a one-line scope until `loadCtoTools` loads their full
descriptions. Destructive calls ask the person first; configuration reads redact
secrets.

### Hidden from rosters, but never silent

The CTO is absent from every roster, so `getCtoAttention()` (read-only, never
creates a session) drives the sidebar dot, dock badge and the phone's
`cto.getAttention`. Clients keep their last badge on `unknown`.

### The home machine and the account copy

The CTO lives on one machine per project (`cto.homeMachine`). The page asks for
one (`CtoHomeChooser.tsx`); a DAEX Cloud home is offered on paid plans, on the
smallest computer (`ctoCloudHomeService.ts`). It reuses the repository's earlier
CTO computer, and makes a new one only when two good reads of the account's
computers (the second after the server's 5-second kept list) both lack it; a
failed read makes nothing and the start says to try again. Turns and routines
run only on the home.

The home writes a copy to the account vault after every change (debounced, and at
shutdown), naming the revision it read. A new home adopts it once per move
(`account-copy-taken.json`): notes, open work, identity, rules, skills, routines,
the story, and the tail carried into the next turns. If the account cannot be read
at the move, the new home holds the CTO (turns refused) for up to 10 minutes,
retrying every 30 s.

While the home is asleep, deleted or away, the page shows the copy from the
account (`GET /cloud/cto?origin=`, `CtoAccountCopyView.tsx`) without waking the
home, including lanes the copy names (`lanesNamedInText`).

## The page

- **Header pill**: live avatar, name, one status phrase (`ctoStatusPhrase()`),
  panel toggle, settings.
- **Side panel** (~340 px; a sheet below 1100 px): avatar and **Activity |
  Library**. Activity: Now (the live step and open child chats), Upcoming
  (routines with switch, Run now, Cancel), Open work (Waiting on you / I'm
  tracking / Done today), Remembers. Library: PRs, proof and lanes the CTO's work
  produced (read only when opened). Updates come from chat events (800 ms
  debounce) plus one 60 s safety read.
- **Calm chat** (`presentation.profile === "persistent_identity"`): one
  `CtoWorkingLine` for the live turn, quiet chips for state changes (`Closed
  to-do` for `finishWork`; same-turn `trackWork` merged into `Started a new task
  · <title> · Tracking`), a `cto_learned` row (quiet `Saved/Updated/Dropped a
  note` pills for `project_notes` that expand to reveal full text and Undo;
  single-line visible text for `rules` and `user_notes`), spawn rows ("Started a
  new task", "N background tasks"), inline Slack-style reaction chips, and a
  "Fresh context" hairline. The working line
  is the CTO's own avatar, shrunk, with one status phrase. A digest line
  ("N need you · N working") opens Waiting on you. Real warnings (a failed
  check, a hit rate limit) still show; hook, config and "approaching" notices
  do not. iOS follows the same rules (`CtoChatChrome.swift`,
  `CtoWaitingOnYou.swift`).

### Welcome

With no model picked, `CtoWelcome` shows the sleeping avatar and a model picker
filtered to eligible providers. The pick is the whole first run. A new thread
then gets one visible opening turn (`CTO_INTRO_PROMPT`).

## Settings

Look (live preview, name, shape, colour, eyes, energy, personality; autosaved via
`cto.updateIdentity` with the pin), Brain (main model, effort, Fast, context
window, Fusion profile, backups, Refresh context, home machine, cross-machine switch), Memory
(rules, skills, notes with byte meters, about you, open work, archive),
Routines, Instructions (standing instructions and the folded assembled prompt).

The context window choice exists only on Copilot, for a model whose catalog on
the home machine offers a long tier (read by the pin). It is stored as
`modelPreferences.copilotContextTier`, applied to a new thread, reconciled on
`ensureIdentitySession`, and restored when the thread returns from a backup (a
backup runs on its own window; the chain itself doesn't know Copilot's windows,
so `applySessionUpdate` sets it on the CTO's chain moves). Every other CTO
provider's model has one fixed window, so there is nothing to choose.

The Fusion profile row shows when the main model is Copilot's Auto. It offers
the tiers the home machine's Copilot account may pick (the catalog's Auto row,
`copilotAutoTiers`; Standard and Intelligence when the machine reported none),
leaves out tiers the plan refuses, and warns that High and Max run several
billed passes per message. It is stored as `modelPreferences.copilotAutoTier`,
applied to a new thread, reconciled on `ensureIdentitySession`, and sent with
"Switch back". A change from anywhere is written back as the thread runs it,
so a tier Copilot refused is not saved.

### Routine checks

A recurring cron can take a `check` (only through the CTO's `scheduleWork` or a
home-move restore; the public `chat.createScheduledWork` drops it). DAEX runs the
shell line in the project folder before each fire (60 s, 1 MiB) and fires only
on news: a pass whose stdout hash differs from `checkHash`, or a first failure. A
quiet run spends the occurrence without a turn. The first run at creation is the
baseline.

## IPC, actions and sync

`window.ade.cto.*` (`registerIpc.ts`, `shared/ipc.ts`); every call that acts on
the CTO takes a `pin`. Groups: thread and identity, memory (`ctoGetMemory`,
`ctoUpdateNotes`, `ctoUpdateOpenWork`, skills, `ctoUndoLearned`), onboarding, and
Linear. Scheduled work uses `ade.agentChat.scheduledWork.pauseItem` / `runNow`.

Actions: `cto_state.refreshContext`; `cto_memory.*` is `allExcept` (CTO-only by
default) with `recordDiscovery` and `getSnapshot` as the exceptions, and
`undoLearned`, `updateNotes`, `writeSkill`, `deleteSkill` person-only.

Sync (`registerCtoRemoteCommands`): `cto.ensureSession`, `getState`,
`updateIdentity`, `getHomeMachine` / `setHomeMachine`, `getAttention`,
`getNeeds`, `getMemory`, `updateNotes` and `writeSkill` (not queueable),
`deleteSkill`, `undoLearned`, `updateOpenWork`, `refreshContext`,
`previewSystemPrompt`, and the Linear surface. The web client implements the
namespace in `webclient/adapter/misc.ts`.

## Cross-links

- [Agents](../agents/README.md), [Chat](../chat/README.md),
  [Tool system](../chat/tool-system.md), [Automations](../automations/README.md),
  [Linear integration](../linear-integration/README.md),
  [Remote commands](../sync-and-multi-device/remote-commands.md),
  [Capture gesture](../capture-gesture/README.md),
  [Notices](../../design/notices.md), [Visual language](../../design/visual-language.md).
