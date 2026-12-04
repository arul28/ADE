# DAEX Project Instructions

> **The product is DAEX (formerly ADE, renamed 2026-11-28).** Write "DAEX" in
> all copy and docs (all caps; "a DAEX chat"), and "DAEX Cloud", "DAEX MCP" and
> so on for feature names. The CLI is `daex`; `ade` still works as an alias.
> Env vars are `DAEX_*` (code still reads `ADE_*` through
> `shared/envAliases.ts`), and the data folders are `.daex/` and `~/.daex`.
> A project whose `.ade/` files are committed keeps `.ade` for good; only
> local-only projects move (for those, `.ade` is read and linked only during
> the one-week fallback window after the launch stable; remove each
> `DAEX-WINDOW:` fallback then, but keep `DAEX-TRACKED-ADE:` code). Code identifiers
> (`AdeFoo`, `window.ade`), file and folder names (`apps/ade-cli`,
> `docs/features/ade-cloud`), bundle IDs and action/IPC names keep the old name
> on purpose: never rename them. For copy in code, use `BRAND` from `apps/desktop/src/shared/brand.ts`
> (Swift: `Brand` in `apps/ios/ADE/Shared/Brand.swift`). Rules and the frozen
> list: `docs/brand/README.md`.

## About this project

- DAEX orchestrates coding agents, lanes, PR workflows, and proof/artifact capture across the person's machines.
- DAEX works fully with no computer of your own. Every account always has **DAEX Cloud**, one machine shown next to the person's own computers on web, iPhone and desktop. Each cloud lane has its own computer underneath, which the person never sees. Reads come from the account and GitHub; only doing wakes a computer. See `docs/PRD.md` and `docs/ARCHITECTURE.md` section 1.1.
- The account servers are Cloudflare Workers: `apps/account-directory` (machines, DAEX Cloud, saved cloud work), `apps/push-relay` (vault, settings, Activity), `apps/tunnel-relay`, `apps/webhook-relay`.
- The main product lives in `apps/desktop` and is built with Electron, React, and TypeScript. The hosted web client is built from the same renderer; the iPhone app is `apps/ios`.
- The DAEX CLI (`daex`) lives in `apps/ade-cli` and shares core services with the desktop app.
- State is primarily stored in the project's data folder (`.daex/`, or `.ade/` in a project whose `.ade/` files are committed, like this one), with runtime metadata in SQLite and machine-local files under its `secrets`, `cache`, and `artifacts` folders.

## Dev loop

Day-to-day work follows a five-stage loop, each stage an agent-folder skill under
`.agents/skills/` (invocable as `/<name>` across runtimes — DAEX discovers them via
`apps/desktop/src/shared/agentSkillRoots.ts`, and `.claude/skills` symlinks to
`.agents/skills` for native Claude):

`/context` → work → `/quality` → `/test` → `/ship`

- **/context** — session primer: detects the lane's area and loads only the matching docs + perf skill (never a broad dump).
- **/quality** — opens the PR first so CI and the review bots run during the review; then a dual-track review (correctness/security + maintainability/code-judo) that fixes every verified finding at every severity; then harvests the PR's CI failures and bot comments and fixes those too. It gates only a product decision the agent cannot make or a behavior change the branch was not authorized to make.
- **/test** — test steward: prune/consolidate/add + docs/mobile/CLI parity + CI-mirrored shards. Adds a test for a fixed bug only when no existing test would catch it, and never a tautological or change-detector test. Harvests the PR again before it finishes.
- **/ship** — autonomous PR→merge loop (poll → fix → rebase → merge). It adopts the early PR with one round already fixed, so it mostly closes the PR out. After any ship-loop mutation it reruns commit-bound `/quality` revalidation on the delta only. Wraps `docs/playbooks/ship-lane.md`.

Anything new must survive a project switch: declare each new runtime action `read` or `write` in `apps/desktop/src/shared/adeActionAccess.ts`, and make a surface that loads data say "couldn't load" with a retry, never a false empty state (`/quality` checks this: review rule 4.5).

The PR opens at the start of `/quality`, not at `/ship`. CI and the bots then work in parallel with quality and test, and each phase harvests their results (playbook: **Early PR and harvests**). Do not push while a review bot is in flight on the remote head — a push restarts Greptile.

### Running the dev app

One command, from the lane worktree, and **detached**:

```bash
node scripts/dev-detached.mjs /tmp/ade-dev-<lane>.log \
  npm run dev:desktop -- --socket /tmp/ade-runtime-<lane>.sock
until grep -q 'dev isolation report' /tmp/ade-dev-<lane>.log; do sleep 2; done
cat /tmp/ade-dev-<lane>.log
```

Detach it, give the lane its own socket, read the isolation report (stop if
sync is ON), and never hand-start `daex serve`. The dev app does not connect to
the user's other machines unless someone presses Connect in it; never press
Connect or Disconnect for a paired machine in a dev app unless the task is
remote machines, because that takes the machine from the user's installed DAEX.
Close the app before you edit its main-process, preload or shared code, and
reopen it when you need to look again: each such save rebuilds main and
relaunches the window, which jumps to the front over whatever the user is
doing. Renderer-only edits hot-reload in place.
A dev app's brain runs `--no-sync`, so other machines cannot reach it. To test
a change another machine calls into (a cloud box, the phone, another desktop),
run this checkout's brain as its own machine with `npm run dev:machine -- start`
(`docs/development/local-development.md`); never replace the installed brain.
When you finish, stop the app's process group and confirm its brain exited.
Memory: run one dev app per agent, only while you use it. Before you start a
dev app, brain, simulator or build, check `memory_pressure | tail -1` and wait
while free memory is under ~30%. A dev app an agent starts opens no DevTools
window (attach over CDP; `ADE_OPEN_DEVTOOLS=1` opts back in).
Use Node 24, the version in `.nvmrc` (`node -v`; an older `node` first on PATH
fails the CLI build on `node:sqlite`). The full rules, and why each one exists:
`docs/development/local-development.md` ("If you are an agent, start it
detached").

**"Run the dev loop"** — when the user says this (or "dev loop") after work is implemented, it names one task, not a suggestion: invoke `/quality`, then `/test`, then `/ship`, in that order. Actually invoke each skill — approximating one (running tests is not `/test`; green CI is not `/quality`) does not count. Print each skill's summary, then continue to the next without stopping; stop early only for a genuine blocker (a failing gate or a decision only the user can make) and name it.

Utilities (run when relevant, not part of the core loop): **/audit** (targeted bug hunt), **/finalize** (optional pre-push local-CI gate), **/optimize** (perf profiling), **/release** (cut a release), **/update-providers** (research a provider version bump on its Dependabot or pin PR; changes no code).

### Performance budget

Claude Code does not load this file, so `CLAUDE.md` has a copy of this
section. Keep the two the same.

`docs/perf/macos-baseline.md` holds DAEX's measured performance numbers
(macOS dev build) and a ceiling for each. They came out of a pass that took
the app from unusable to smooth. Do not let them climb back.

1. **Know when it applies.** Your change can move performance when it renders
   lists or long content; adds an effect, timer, poll, subscription or
   animation; adds or changes an IPC call or runtime action; spawns processes
   (git, shells); reads files or databases on a hot path; builds caches or
   large in-memory structures; or adds a surface that loads its own data. CPU,
   GPU and memory all count. When in doubt, it applies.
   Before you add a poll, timer, spawn or periodic job, read the doc's
   **Patterns that bloat** section.
2. **Measure before and after, during the work,** with the scripts the doc
   lists, on the same machine and under the same conditions. Follow the doc's
   gotchas: no perf run for idle, GPU, typing or memory numbers; close extra
   windows; keep the warm pass.
3. **Compare with the table.** If a row gets more than 25% worse or crosses
   its ceiling, or your new surface costs far more than comparable rows,
   optimize before you call the work done: profile the hot path, fix it,
   measure again. Do it carefully: keep every feature and the UI as they are,
   and never trade them for a number. `/optimize` and the `ade-perf-*` skills
   hold the methods and the patterns that worked.
4. **Update the table** in the same branch: add a row for a new surface, and
   record new baselines (with the commit) for rows you moved. Never raise a
   ceiling to make a change pass; that needs the user's approval and a
   recorded reason.
5. **Report it.** The PR body lists the rows you measured, with before and
   after numbers. If you could not measure (not on macOS, no display), say so
   and give what you did measure; the service benches run anywhere.
6. **A measurement never calls GitHub and never runs an agent.** A dev app or
   a brain on the shared home uses the owner's GitHub sign-in and spends the
   owner's request budget, which every lane shares; a brain on a copy of a
   project can resume that project's chats. Measure on isolated brains and rig
   apps, which load `scripts/perf/net/no-github.cjs` and `no-agents.cjs`, and
   count GitHub requests with
   `scripts/perf/service/pr-github-requests.bench.mts` and its fake GitHub.
   When a run does need the shared home, read `gh api rate_limit` (it is free)
   before and between runs and stop when the budget drops. Rules:
   `scripts/perf/net/README.md`.

Numbers drift as DAEX grows, and that is expected. A spike is not.

## Built for remote machines

Claude Code does not load this file, so `CLAUDE.md` has a copy of this
section. Keep the two the same.

DAEX is built around remote connections. One window drives several machines: a
laptop works on lanes that live on a desktop, a phone drives the brain at home,
and the Work tab lists chats, CLIs and shells from every connected machine at
once. A lane owns its machine, and its chats and terminals live there and only
there.

DAEX also works with no computer of your own. Every account has DAEX Cloud, one
machine in every machine list and "Run on" menu. Underneath, each cloud lane
has its own computer with its own pin, so the rules below apply to it too.
Reading a cloud lane (saved chats, session copies, its Git summary) comes from
the account and never wakes its computer; only doing (send, run, Git) wakes it.

So every action that can be done for something on another machine (a chat, a
session, a lane, a terminal, a sign-in) has to be sent to **that** machine:

1. **Pass the scope.** A pin addresses one copy on one machine. Pass the
   lane's, session's or copy's address; never null for the tab. `null` exists
   only for this computer's machine-global calls in Settings. A call with no
   pin silently goes to the machine the project tab is bound to; that works in
   local testing and fails whenever the chat's machine is a different one,
   with errors like "Chat session '…' was not found". In a chat subtree, read
   `useChatRuntimeScope().pin` (and `.isActiveBinding` for "is this the tab's
   copy"); on the Work page, the row's `foreignRow.binding` or
   `useWorkSessions().resolveSessionRuntimePin`; on Lanes, the lane router's
   `LaneMachine.pin`; in Settings, `useSettingsMachineScope().pin`. A pin that
   names the tab's own copy costs what no pin cost (preload `isBoundCopyPin`).
   UI that means "another machine" reads `isActiveBinding` or
   `usePinTargetsTab`, never a null pin. Keep the pin for the whole flow: a
   start, its stop, and its status reads go to the same machine.
2. **Make the contract carry it.** A new IPC/preload method that acts on a
   chat, session, lane or terminal takes `pin?: OpenProjectBinding | null` and
   routes a pin through `callPinnedRuntimeAction` (or
   `callPinnedOrBoundRuntimeActionOr`, which does both), and its runtime
   action is reachable remotely (action domain + `actionPolicy`). Inside a
   component, prefer a required `pin` prop over an optional one that quietly
   defaults to the tab's machine.
3. **Key effects on `pin?.key`, not the pin object.** A pin can be rebuilt with
   the same key; an effect keyed on the object restarts (a login shell, a voice
   call) for nothing.
4. **Check it remotely before calling it done.** Ask "what happens if this chat
   is on another machine?" for every new action, and in `/quality` name which
   new calls are scoped and how. When something can genuinely only run on this
   computer, guard it with a clear message (as Cursor Cloud launch does), never
   by letting the call misroute.
5. **A cache of another machine's data belongs to the account.** Register it
   with `registerAccountOwnedCache`
   (`apps/desktop/src/renderer/state/accountOwnedCaches.ts`), so a sign-out or
   a change of account drops it, on screen too. Keep a read's answer only
   while `isReadStillOwned(copyKey, stamp)` holds for the stamp taken when the
   read started. Never save one on the hosted web client.

You can use those machines too. When a check needs another operating system
or real hardware, list them (`daex machines list --projects --text`, `daex
devices --text`) and ask once with `daex chat ask` for that machine. Wait for a yes, then
run the check there with `--machine` before you call it unverified. When none
fits, DAEX Cloud may run it (Windows too): read the `daex-cloud` skill, then ask.

## Account-wide features live on the account server

Some things belong to the person, not to a machine: the plan, DAEX Cloud credits
(computers and the iPhone), billing, usage counted against a plan, consents and
opt-ins, and services DAEX pays for or a partner sponsors (hosted models, ads,
sponsored recommendations). They live on the account server
(`apps/account-directory`, or the Worker that owns that data) and work the
same for a DAEX Cloud lane, the person's own computers, the web client and the
phone.

1. **The server decides.** It holds the outside service's keys, stores the
   state, counts the usage and refuses. Desktop, CLI, web and phone read the
   answer and show it. None of them decides it, counts it, or keeps a copy it
   treats as the truth.
2. **One answer everywhere.** Two machines must never disagree. A consent
   given on the phone holds on the laptop and on a cloud lane at once. Store it
   per account, never in `.ade/`, localStorage or one machine's settings.
3. **Machine work stays on the machine.** Running a chat, a terminal or Git
   still goes to the lane's machine by its pin (**Built for remote machines**).
   The account call takes no pin; a cloud lane's computer calls the same
   server with the account token.
4. **Partner keys are Worker secrets.** Never ship a partner's key in the
   desktop app, the CLI or the iPhone app, even when the partner's SDK puts
   it in the client.
5. **Test as any plan with the account test tool.** To act as another plan,
   change an account's limits, add a sponsored tester or flip a server switch
   (ads, the Free rule), use `scripts/cloud-owner.mjs` through
   `daex secrets exec --env CLOUD_OWNER_TOKEN`. It is instant and never
   touches Stripe. No `CLOUD_OWNER_TOKEN` in `daex secrets list`? Make one
   yourself with the "Rotate the owner token" workflow (the guide's "No token
   yet"); never ask the person for it. Guide: `docs/features/ade-cloud/account-test-tool.md`.

## Ads invariants

Read **Ads invariants** in `docs/features/ade-cloud/README.md` before you
touch `gravity.ts`, `gravityAd.ts`, `adPrice.ts`, `adProof.ts`,
`sponsoredConsent.ts`, `sponsoredTurns.ts`, `sponsoredSmall.ts`,
`sponsoredCards.ts`, `sponsoredReport.ts` or `freeModelsMeter.ts` (all in
`apps/account-directory/src/cloud/`). In short: every proof and every Free
Models meter reset needs a card request behind it, and a card request backs
only its own computer or phone (a message counts when its target had one in
the last 4 hours or a proof just covered it; otherwise it opens one of a
fixed few windows: 3 per target, 6 per account a day); a kept answer read
again backs only from its turn's own request and only the targets that
request named; a Free Models meter starts over once per turn, and once per
timed slot; a window that was used is never refunded; rows that are no proof
never count as a person's act; a turn id under a prefix the server writes
never names a turn; every count an app can raise has a per-account daily
bound on the server, and every compare-then-write is one statement. Timed
and routed cards are card requests of their own, behind `GRAVITY_CARDS`,
Pricing v3, the account's gap and their own daily counts (owner settings with
defaults), reserved before any proof, and a `limit` keeps no slot: a timed
card goes only in a turn whose own send request the server kept (one send
ask, or one the limit refused, opens the turn for 12 hours, up to one card
per spacing), backs only the targets that request named and buys what a
reply's-end request buys, its proof before any meter start over; a routed
card buys one window for one lane from the server's own launch record (never
the parent's computer; the lane's computer not deleted and awake at the
proof's write, which comes before the partner is asked), no backing. One
counted request holds one target about 5 hours at most, by any client choice.
What the account's token can send (the turn id at the send, a chat's
`madeBy`, a lane's chat saved by its own computer, a presence report) is the
app's word, not a check. In `/quality`, name the partner request and the
server-side daily bound behind each new proof or meter reset.

## Every provider, both surfaces

Claude Code does not load this file, so `CLAUDE.md` has a copy of this
section. Keep the two the same.

DAEX runs 13 agent providers, not two: Claude, Codex, Cursor, Droid, OpenCode,
Pi, Muse, Qwen, Kimi, Grok, Copilot, Devin and Antigravity. The list grows;
read it from `AgentChatProvider` (`apps/desktop/src/shared/types/chat.ts`) and
`LAUNCH_PROFILE_TOOL_TYPE` (`apps/desktop/src/shared/cliLaunch.ts`).

Each provider reaches DAEX in two ways, and they behave differently:
- **Chat:** DAEX drives the agent through an SDK or protocol (Claude Agent SDK,
  `codex app-server`, the SDK workers, OpenCode's server, ACP). DAEX gets typed
  events: turns, tools, subagents, approvals.
- **CLI:** the provider's own program runs in a DAEX terminal. DAEX sees the
  screen plus whatever signal that CLI gives: Claude Code hooks, Codex's
  OSC 7501 state, or nothing (output guesses).

1. Before you design a fix, list every provider and surface it touches. Do not
   stop after Claude and Codex.
2. For each one, decide: works the same, needs its own code, or not supported.
   Put "not supported" in the capability gate and the UI. Silence is not a
   decision.
3. Read each provider's real mechanism in its adapter
   (`services/chat/*SdkEventMapper.ts`, `services/chat/acpHost/`,
   `services/pty/cliTurnSignals.ts`) or in its docs. Never assume it works
   like Claude.
4. In your report and in `/quality`, name the providers you changed, the ones
   you checked and left as they are, and the ones you could not check.

## Playbooks

- `docs/playbooks/ship-lane.md` — autonomous PR-to-merge driver (poll → fix → rebase → merge), plus the **Early PR and harvests** procedure that `/quality` and `/test` run. Baseline `/quality` and `/test` run before ship; delta-only commit-bound quality revalidation runs inside it. Any agent CLI can follow it directly; Claude Code invokes it via the `/ship` skill.
- `docs/playbooks/windows-signed-release.md` — maintainer handoff for taking the gated Windows x64 build through signing, clean-host and installed-update proof, draft verification, publication, and website enablement without changing the macOS or iOS release paths.

## Hit every DAEX surface

The most common defect class in this repo is a change that works on the path you tested and is missing everywhere else. Before you call a change done (and again in `/quality`), walk this list and state which entries applied:

- **Entry points.** A behavior reachable from the desktop UI is usually also reachable from the `daex` CLI, deeplinks, the command palette, and keybindings. Fixing one entry point is not fixing the feature.
- **Clients.** Desktop (Electron), hosted web, and iOS attach to the same brains and read the same account. A person with no computer of their own uses web and iOS on DAEX Cloud only, so every flow must work there. Shared logic belongs in shared services and types, not re-implemented per client.
- **Providers.** Every provider, on both its chat and its CLI surface; see **Every provider, both surfaces**.
- **Contracts.** Anything crossing a boundary is typed once: main-process handler, `src/shared` types, preload exposure, renderer caller, daemon action domain, tests/mocks. Change the contract and all of them move together.
- **Reverse states.** If you add a way in, add the way out and the way to see it. Snooze needs unsnooze; settle needs unsettle; a link needs unlink. A one-way door is a bug.
- **Connection modes.** Local runtime, remote runtime, relay, and a DAEX Cloud lane whose computer is asleep or deleted behave differently. Multi-device and offline cases are real; the phone can be newer than the host. Anything that acts on a chat, session or lane must reach the machine that owns it; see **Built for remote machines**.
- **Windows and Linux.** Desktop parity is part of "done" for all new code, never a follow-up. Use the Linux evidence guidance in `docs/development/linux-support.md`.
- **Docs.** User-visible behavior changes update the matching `docs/features/` doc in present tense.

## Working norms

- Preserve existing desktop app patterns before introducing new abstractions.
- Prefer fixing the underlying service or shared type rather than layering renderer-only workarounds on top.
- Keep IPC contracts, preload types, shared types, and renderer usage in sync whenever an interface changes.
- For CLI changes, verify both headless mode and the desktop socket-backed RPC path.
- For computer-use changes, treat policy enforcement and artifact ownership as hard requirements, not prompt guidance.
- `daex search "<query>" --text` searches everything in DAEX (chats, terminal scrollback, PRs, commits, branches, lanes, files, Linear) instead of grepping `.ade/` internals; see the daex-search skill.

## Finish the job

A report never ends with an "open" item that has no real reason. Before you
write "not checked", "left for later", "gap" or "next steps", do the item, or
name the one thing that stops you.

1. **An obvious yes is done, not asked.** A change that keeps behavior and
   makes it better, follows the rule the branch already set, closes a gap the
   task names, or fixes an edge case you found: do it in this branch. The
   owner would say yes, so asking or listing it wastes a round trip.
2. **Use the machines you have.** "Can't build iOS here" or "no browser on
   this computer" is not a blocker while `daex machines list` shows a Mac or
   a desktop. Run it there (see **Built for remote machines**).
3. **Try again before you give up.** A live check that failed once (a click
   that missed, a page that didn't load) gets another way in before it is
   called unverified.
4. **What may stay open, and how to say it.** Only what needs something you
   can't get: a release that hasn't shipped, a credential the owner holds, a
   product choice that really goes either way, real hardware nobody has. Say
   in one line what it waits on and who unblocks it. For a product choice,
   ask with `daex chat ask` instead of listing it.

## Subagents

Agents cost the user real usage, and one agent that starts more agents turns
into a tree nobody asked for. These rules apply to every agent in this repo,
including agents started by a skill.

1. **Do the work yourself first.** Start a subagent only when the task is
   large, truly parallel, or needs an independent second opinion. Batch
   related work into one agent instead of one agent per item.
2. **Subagents do not start subagents.** An agent you start is a leaf: it does
   its own work and returns. It starts another agent only when that is
   absolutely necessary, and then only one, and it says so in its report.
3. **Say it in the brief.** Every prompt you give a subagent includes: "Do not
   start subagents or parallel reviewers; do all the work yourself."
4. **Tell the user before you start one.** Name the agent, its model and why,
   in the same message. When the user has asked you to limit agents, a skill
   that says "spawn one agent per track" means: run the tracks yourself, in
   order.
5. **Pick the cheapest model that can do the job.** Leave the most capable
   model for work that needs it.

## UI primitives

The desktop renderer has exactly one of each notice and overlay. Read `docs/design/notices.md` before adding any banner, toast, dialog, or popover-like surface. Never invent a new style.

For the look of everything else (cards, pages, settings, charts, backdrops), read `docs/design/visual-language.md` before building or restyling a surface. Reuse the surface kit (`styles/surfaceKit.css`) and the modern settings primitives (`settings/primitives/SettingsModern.tsx`); do not write a new panel style.

- **Banners:** `Banner` / `useAppBanner` from `components/ui/notice`. App-wide states are docked, short prompts float, and a banner about one pane is `layout="inline"`. Never write a new `*Banner` component with its own styling.
- **Toasts:** `showToast()` from `components/app/toast/toastStore`. No toast libraries and no hand-positioned corner cards.
- **Confirm / prompt / modals:** `confirmDialog()` / `promptDialog()` / `<Dialog>` from `components/ui/dialog`. Never call `window.confirm`, `prompt`, or `alert`.
- **Top-bar dropdowns:** `HeaderSheet`.
- **Stacking:** `Z_LAYERS` from `components/ui/zLayers.ts`. No raw `zIndex` ≥ 50, `z-50`, or `z-[N]`, and no `position: fixed` outside the hosts.
- **Lint:** the `ade-ui/*` rules are warnings, and `npm --prefix apps/desktop run lint:ci` fails CI if any file's count grows. After fixing violations, run `npm run lint:baseline` in `apps/desktop` and commit the smaller baseline.

## Ways to hurt yourself

These are the operational hazards of developing DAEX from inside DAEX. Each one has caused real damage.

1. **Killing by pattern.** Do not `pkill -f`, `pgrep | kill`, or kill a PID you found by matching a name or path. Your own agent process carries this worktree's path in its argv, `pgrep -f xcodebuild` also matches xcodebuildmcp and its wrapper shell, and this machine runs the real DAEX brain plus other dev runtimes. Kill only a PID you captured at spawn time, after confirming its cwd is your worktree.
2. **Writing to live state.** The project root's `.ade/` (database, secrets, artifacts) and the installed brain are the developer's real, in-use DAEX instance. Read from them for realistic data; never point a dev server at them, never open them read-write, never "clean them up". Isolated dev state belongs under your worktree or a temp directory.
3. **Editing outside the lane worktree.** Every edit targets `.ade/worktrees/<lane>/...`, never the project-root checkout. Search tools may print root-checkout paths — translate them before editing, or the change lands on the wrong branch.
4. **Restarting shared runtimes casually.** `ensureRuntime`-style commands can restart a brain another session is using. Check what is running before starting or restarting sockets, brains, or dev servers: `pgrep -alf "cli.cjs serve|/bin/(daex|ade) serve"`, then `ps eww -p <pid> | tr ' ' '\n' | grep ADE_HOME` for each — no `ADE_HOME` means it is on the shared `~/.ade`. `--no-sync` guards only the sync lease, not the database: two brains on one home share one database and a chat can be owned by just one of them, so the other's agents can stop unexplained. Starting a brain on an occupied home prints who else is there and logs `brain.home_shared`. Give a brain you start its own `ADE_HOME` unless you specifically need the shared one, and confirm it exited when you are done. A separate home is not enough on its own: each project keeps its database in `<project>/.ade/ade.db`, so a brain on another home that opens a real project shares that project's database with the installed brain. Test against a throwaway project registered only in your home (`lsof <project>/.ade/ade.db` shows every brain holding it). A brain a desktop will connect to must be started as `daex --role cto serve`: a plain `daex serve` serves at role `agent` and refuses the desktop.

## Work artifacts

- Keep implementation plans, research notes, and agent scratch files out of the repository. They are inputs to the work, not project documentation. The merged PR is the implementation record.
- Docs describe the present tense. When behavior changes, update the matching `docs/features/` doc in the same branch. A task-tracking list in a feature doc must be kept current by the branch that changes the feature, or deleted — a stale checklist misleads every later agent.
- Track future work in Linear (see the daex-linear skill), not in committed TODO files.

## Pull requests

- Open the PR with `daex prs create` (the **daex-pr-workflows** skill holds the full writing guide and the commands). `gh pr create` is the fallback.
- Conventional commit titles in plain language: `fix(desktop): new chats no longer spike CPU`.
- The text is a Brief, written for a person who has two minutes and did not see the work. Parts, in order: **Why** (the problem, a sentence or two), **What changed** (what is different for the person who uses it, and what was left alone on purpose), **Evidence** (how you checked it and what you saw: the focused tests and their counts, the checks in the running app), **Not checked** (what you could not check, or "Nothing"), and **Choices I made** only when you settled a trade-off alone. End with the model and harness that did the work.
- Plain words. Explain a technical term in the sentence where it first appears. Keep code names out of Why and What changed.
- Match the evidence to the change: a picture for a layout change, a short video for motion or timing, numbers for speed. Cite proof in the text (`![caption](ade-proof://<id>)`, or a `proof-compare` block for before and after); `daex prs create` uploads it. Never commit screenshots or PR-only assets to the repo.
- One concern per PR. If the description says "also", consider splitting it.
- Close out every review thread you handle, in the same turn: reply with what changed or why you did not change it, then resolve it (`daex prs reply`, `daex prs resolve-thread`). DAEX lists each open thread as work that waits for a person, so a handled thread left open is a false alarm. Leave a thread open only when a person must decide.

## Validation

- Desktop checks:
  - `npm --prefix apps/desktop run typecheck`
  - `npm run test:desktop:sharded`
  - `npm --prefix apps/desktop run build`
  - `npm --prefix apps/desktop run lint:ci` (lint + `ade-ui` ratchet, what CI runs)
- CLI checks:
  - `npm --prefix apps/ade-cli run typecheck`
  - `npm --prefix apps/ade-cli run test`
  - `npm --prefix apps/ade-cli run build`
- **Smallest proof first.** Run the narrowest check that proves the change: the touched test files, a scoped typecheck, one shard. Do not run full local suites by default — CI owns the full matrix, and `/finalize` is the opt-in local full gate before a push.
- Run full desktop tests with the root `npm run test:desktop:sharded` command; use single-file or single-shard Vitest commands for iteration.
- Installing deps: use `npm run install:apps` from the repo root, or `cd apps/<app> && npm install`. Never `npm --prefix apps/<app> install`. `--prefix` only redirects where npm writes `node_modules`; the package npm treats as "the one being installed" is still the one in the *current working directory*. From the repo root that is the root package `ade`, so npm installs the repo into the sub-app: it writes `"ade": "file:../.."` into the app's `package.json` and `package-lock.json` and leaves an `apps/<app>/node_modules/ade` symlink back to the root. Revert that churn if you hit it. `npm --prefix apps/<app> run <script>` and `npm --prefix apps/<app> exec` do not install anything and are unaffected -- but note `exec` runs Vitest with the *current* working directory, so run whole suites as `cd apps/<app> && npx vitest run` or the app's own `npm run test`.

## Writing tests

These are hard rules, not preferences. A test that breaks one of them is a
defect, even when it passes.

**The default is no new test.** Add a test only for a critical path: data
loss or corruption; security or privacy; a race or a process/lifecycle seam;
a cross-machine, IPC or sync contract; money (billing, usage, limits); or the
gate itself (code that decides which tests or checks run). Validate
everything else by hand or with an agent, and add no test. A reviewer or a
review bot that asks for a test does not change this (rule 13).

**Never write these:** reads of source or repo files; pins of CSS classes,
pixels, SVG paths, exact copy or helper call order; "X stays removed"; mock
echoes; render-then-`getByText` with no interaction; a constant, enum or
config that has its own keys; a one-bug "regression:" test beside the test
that owns the contract; more `vi.mock(` than `expect(`; a test that depends
on the machine (rule 9).

0. **Do not write new tests while you build.** First make the change work and
   validate it by hand, in the running app, or with an agent-driven check
   (App Control, the browser, the iOS simulator, the CLI). New tests come in
   `/test`, after that validation. If the user asks for tests, write them.
   If an existing test breaks because you changed behavior on purpose, leave
   it for `/test`. **The one exception:** the behavior can only be validated
   by a test (a race, a pure parser, a state machine with no UI or CLI
   surface). Then write the test during the work, and say why in your report.
1. **A test must fail only when behavior breaks.** It must never fail when a
   refactor keeps the behavior. Test through the public seam: the exported
   function, the IPC handler, the service API, what the user sees and does.
2. **List the failure modes while you build.** Write down, as notes in your
   report and not as test code, the ways the contract can fail for a caller.
   `/test` tests those, not the lines you changed.
3. **Never write a tautological test.** No mock echo, no pass-through check,
   no expected value computed with the code under test, no `toBeDefined` on a
   value built two lines above.
4. **Never write a change-detector test.** No `readFileSync` of `.ts`,
   `.tsx`, `.swift`, `.css` or `.yml` to check code text or structure. No pins
   of copy, styling or internal call order.
5. **No regression test without a gap.** A bug fix gets a new test only when no
   existing test fails on the pre-fix code. First extend that test or its table.
6. **Combine before you add.** Trivial cases of one contract are one `it.each`
   table. Extend the module's test file; do not add a sibling file.
7. **Prove that each new test can fail.** Break the behavior, see the test
   fail, restore the code. A test that still passes proves nothing; delete it.
8. **Mock only at process boundaries:** file system, network, child processes,
   Electron APIs, IPC. Never mock the module under test.
9. **A test must not depend on the machine.** Its result must not change with
   the machine's uptime or speed, the wall clock, free ports, the order of
   files, or a cold import or process start inside a 1 s default wait. Fix:
   - Stub the machine reading (uptime, clock, port), or use fake timers.
   - Await the module import or the readiness event before the timed wait.
   - Wait on events, receipts or promises, never on a wall-clock sleep.
   - A ceiling timeout around a real process start is a guard, not a sleep.
10. **Do not replace service tests with end-to-end tests.** Service tests of
    races and seams (process-kill guards, multi-brain claims, token refresh
    order) are the most valuable tests here; an end-to-end run cannot reach them.
11. **No test-only production seam.** Do not add an export, flag, wrapper, or
    hook that no production caller needs.
12. **One contract, one owner.** A second test of the same contract needs a
    failure the owner cannot reach (a transport or lifecycle break).
13. **A request for a test is not a reason for a test.** When a review bot or
    a reviewer asks for "tests for this", ask the critical-path question. If
    the answer is no, decline in one line: "No test: <reason>; validated by
    <how>." The suite has more than 1,300 test files; it must shrink.

`/quality` records a coverage gap. It does not add the test. `/test` adds one
only when it can name the critical path, the failure that turns the test red,
and why no existing test already catches that.

Keep this list the same as the copy in `CLAUDE.md` and the **Test value rules**
in `.agents/skills/test/SKILL.md`. Change all three together.

## Running checks

Typecheck, lint, and tests cost real agent time. One desktop typecheck is
15–60 seconds, and agents have run typecheck about 5,800 times and tests
about 12,000 times across DAEX threads, mostly re-runs after tiny edits. These
rules apply to every agent and every skill.

1. **One check pass, at the end of `/quality`.** After every review fix is
   in, run typecheck for each package the branch touched and the test files
   that cover the touched code (colocated `*.test.ts(x)` and the tests that
   import it). Not the full suite and not all shards.
2. **Never check after every edit.** Batch the edits, then check once. After a
   failure, re-run only the files that failed.
3. **CI is the full gate.** Never run the full sharded suite locally unless
   the user asks or you are running `/finalize`.
4. **Later fixes re-check only their delta.** In `/test` and `/ship`, a fix
   re-runs only the failing CI file, or the tests and typecheck of the package
   that fix touched, once, before the push.

## Main checkout

A project's primary lane (its own folder, not a worktree) is stored with the
name "Primary". Every screen calls it **Main checkout**. This is a UI name
only:

1. Show a lane's name through `laneDisplayName(lane)`
   (`apps/desktop/src/shared/laneDisplayName.ts`), never `lane.name` alone,
   and write new copy as "main checkout", never "Primary lane".
2. Do not change the stored name, the `laneType: "primary"` value, or code
   that matches the primary lane by name (`useDraftMachineRouting.ts`).
3. A DAEX Cloud lane computer exists for its one lane. The lane lists leave
   out its main checkout (`crossMachineLanes.ts`).

## Terminology

- Use "lane" for DAEX worktrees/branches.
- Use "DAEX Cloud" for the one cloud machine. Never show an individual cloud computer, its lane-named machine, or an instance id to the person.
- An own computer is "offline" (hidden). A cloud computer is "asleep", never "offline".
- Use "computer use" for screenshot/video/GUI/browser proof flows.

## Style preferences

- Prefer direct, operational language over marketing phrasing.
- Keep user-facing copy concrete and stateful: say what changed, what is blocked, and what the next action is.
- Use sentence case for headings and labels unless the existing UI pattern is intentionally uppercase.

## Content boundaries

- Do not reframe DAEX as a docs site, Mintlify project, or generic template app.
- Do not store secrets in plaintext project files when an encrypted store already exists.
- Do not leave policy enforcement in prompts alone when a code path can enforce it directly.

## Releases via `asc` (App Store Connect CLI)

Release flows live behind `asc` (installed at `/opt/homebrew/bin/asc`). There's no manual IPA/cert shuffling — prefer the CLI end-to-end and consult the `asc-*` skills (`asc-xcode-build`, `asc-testflight-orchestration`, `asc-release-flow`, `asc-signing-setup`, `asc-submission-health`). Auth is keychain-backed (`asc doctor` to verify) with the API key at `~/.apple/asc/keys/AuthKey_*.p8` and `~/.asc/config.json`.

iOS signing gotchas (don't repeat these):

- The iOS project uses **automatic** signing (`CODE_SIGN_STYLE = Automatic`, `DEVELOPMENT_TEAM = VQ372F39G6`). `apps/ios/ExportOptions.plist` ships with `signingStyle = manual` + named profiles for CI/archive determinism, but local ad-hoc exports need `signingStyle = automatic` instead (drop the per-bundle profile map).
- The iOS app **embeds an App Clip** (`com.ade.ios.Clip`, target `ADEClip`) alongside the app (`com.ade.ios`) and widgets (`com.ade.ios.widgets`). A manual-signing export needs a distribution profile for **every** embedded bundle. The clip's — **`ADE App Clip App Store`** (already minted in ASC, bound to the same distribution certs as the app) — is mapped in `ExportOptions.plist`. If a manual export ever fails signing the clip, the profile is missing/expired: re-mint with `asc profiles create --name "ADE App Clip App Store" --profile-type IOS_APP_STORE --bundle 97ZL5TPJB8 --certificate <dist-cert-ids>`. `ExportOptions.auto.plist` avoids the whole issue — Xcode provisions the clip via `-allowProvisioningUpdates`.
- `asc signing fetch` only downloads provisioning profiles and the `.cer` — it does **not** include the private key. Don't expect it to make local signing work on its own.
- Local exports need the App Store Connect API key passed to `xcodebuild` so it can create/fetch missing Distribution assets on demand. Add these flags (in addition to `-allowProvisioningUpdates`):
  ```
  -authenticationKeyPath ~/.apple/asc/keys/AuthKey_WRRA7YU7RA.p8 \
  -authenticationKeyID WRRA7YU7RA \
  -authenticationKeyIssuerID 4d523a6c-e68c-49b2-8560-34e59786d8e3
  ```
  (Pull the current values from `~/.asc/config.json` rather than hard-coding.) This works even when the local keychain has only the Development cert, because xcodebuild provisions the Distribution cert via ASC.
- For the full flow, `asc publish testflight --app <APP_ID> --project apps/ios/ADE.xcodeproj --scheme ADE --version <x.y.z> --build-number <N> --export-options <auto-plist> --group "<Beta Group>" --wait` does archive + export + upload + distribute in one shot.
- After upload, `processingState = VALID` alone isn't enough for TestFlight distribution — you also need `usesNonExemptEncryption` answered (`asc builds update --build-id <ID> --uses-non-exempt-encryption=false`) and the build assigned to a beta group (`asc publish testflight --build <ID> --group "<Group>"`).

Desktop release:

- Tag a commit on `main` with `vX.Y.Z` and push the tag. `.github/workflows/release.yml` triggers, runs the `release-core.yml` job, and publishes a draft GitHub Release. The workflow requires the tagged commit to be an ancestor of `origin/main`. Assets are the macOS `.dmg` and `.zip` plus `latest-mac.yml`, the Linux AppImage and `.deb` for x64 and arm64 plus `latest-linux.yml` and `latest-linux-arm64.yml`, and the standalone runtime set (`install.sh`, `SHA256SUMS`, and the `daex-darwin-*`/`daex-linux-*` binaries with their `.native.tar.gz` archives, plus the same bytes as `ade-darwin-*`/`ade-linux-*` during the DAEX window). When the repository variable `ADE_WINDOWS_PUBLIC_RELEASE_ENABLED` is `1`, Windows builds fresh on the same tag and adds `DAEX-<VERSION>-win-x64.exe`, its `.blockmap`, `latest.yml`, `install.ps1`, and `daex-win32-x64.exe` (and `ade-win32-x64.exe`) with its `.native.tar.gz`. That variable is the only Windows switch; with it off the Windows jobs skip cleanly and do not block the macOS release.
- Draft releases stay unpublished until you flip them (`gh release edit vX.Y.Z --draft=false` or the UI). Don't publish silently.
- Main is protected by a ruleset: admin bypass is required for direct pushes, and the "strict required status checks" rule makes GitHub's "Merge pull request" button reject merges that use a non-linear history (even when the branch already contains `main`). `gh pr merge --admin` hits the same block; merging locally and pushing (admin bypass) is the fallback.

## Cursor Cloud agents only (ignore outside Cursor Cloud)

**Scope:** this section applies only to agents running in [Cursor Cloud Agents](https://cursor.com/docs/cloud-agent) (the remote Linux VM). Claude Code, Codex, local Cursor IDE and other harnesses skip it and use **Validation** above.

### Environment overview

- Use Node 24, the version in `.nvmrc` (`node:sqlite` is the primary database engine).
- Each app under `apps/` has its own `node_modules` and `package-lock.json` (no npm workspaces).
- The desktop test suite is large; CI shards it. Locally, run a single file or one CI-style shard.

### Working in DAEX lanes (worktrees)

- Inside a DAEX lane, the working directory is the lane's worktree (`<project>/.ade/worktrees/<lane-slug>/`). **Every read, edit and write targets that worktree, never the project-root checkout.**
- `grep`, `find` and search agents may print paths rooted at the main checkout. Translate them to the worktree before editing: `/Users/admin/Projects/ADE/apps/desktop/src/foo.ts` becomes `<worktree>/apps/desktop/src/foo.ts`.
- Prefer relative paths; they resolve to the worktree.
- Start dev servers (Vite, Electron) from the worktree: `cd <worktree>/apps/desktop && npm run dev:vite`.

### Running the desktop web renderer (Vite-only preview)

- `npm run dev:vite` in `apps/desktop` serves the renderer on port 5173 in a plain browser, with a browser mock for `window.ade`.
- The `predev:vite` hook seeds the mock from the project's `.ade/ade.db` (`npm run export:browser-mock-ade` does it by hand) and writes `src/renderer/browser-mock-ade-snapshot.generated.json`. From a lane worktree it finds the database in the parent project root.
- For live data from the runtime socket, use `npm run dev:vite:live` (Vite plus a browser-runtime bridge). It calls `ensureRuntime`, which may restart a stale dev runtime, so avoid it when another runtime is already on the target socket.
- Open `http://localhost:5173/work` to view the Work tab.

### Running the Electron desktop app on Linux

Linux supports the DAEX desktop and a standalone headless brain. Follow
`docs/development/linux-support.md` for isolated development, packaging,
network discovery and release verification. A lane screen uses Xvfb even when
the desktop session uses Wayland. Do not disable Chromium's sandbox globally.
