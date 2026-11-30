# DAEX Review Rules

DAEX-specific correctness rules for the `/quality` Track A review. These encode
bug classes DAEX has actually shipped and had to fix. Each rule is a **check**:
confirm the pattern against the real diff before raising a finding, and verify
any named service/flag still exists (this repo moves fast) rather than asserting
it from this list. Companions: the general `correctness-security-review.md`, and
`windows-quirks.md` for the Windows failure classes rule 10 governs.

---

## 1. Runtime-backed null services (the #1 production-only crash)

**Class:** A preload IPC route that calls an in-process service directly instead
of going through daemon/runtime routing crashes on a null service in
runtime-backed (production) mode. It works in dev because the in-process service
exists there; it's `null` in the runtime-backed build, so the call throws.

**Check:** For every IPC handler / preload route touched on this lane, confirm it
resolves its service through the same routing the rest of the surface uses. A
handler that reaches for an in-process singleton, or assumes a service is always
constructed, is a Blocker if that path is reachable in the runtime-backed build.

**Trace:** dev (in-process) path **and** runtime-backed/daemon path. A finding
here must show the service is null in the production mode.

## 2. Daemon action-domain wiring

**Class:** A new feature's IPC is wired only in-process and never registered in
the daemon action domain, so it crashes in every real build (the daemon never
routes it). Orchestrator mode hit exactly this.

**Check:** When a lane adds a new action/domain or a new IPC surface, verify it is
reachable through the daemon action domain / `daex actions` registry, not just the
in-process wiring. Cross-check `apps/ade-cli` (`adeRpcServer.ts`, the actions
allowlist) — if the desktop UI can call it but the CLI/headless path can't, the
daemon wiring is missing.

## 3. cr-sqlite CRR constraints

**Class:** cr-sqlite CRDT tables have hard rules that, when violated, corrupt sync
or crash on apply.

**Check:**
- **No unique index** (other than the primary key) on a CRR-tracked table — a
  secondary unique index breaks CRR. Flag any migration that adds one.
- **Operations-table / DB bloat** — watch for unbounded growth in the operations
  table and shared-DB-across-channels contention; prefer the established cleanup
  path over a new one.
- **Schema asymmetry** — desktop CRR tables and the iOS SQLite schema do not
  enforce identical foreign keys. A valid remote CRDT batch can arrive in an
  order that local foreign-key checks reject. Changes to sync payloads or schema
  must consider apply-order on the iOS side.
- A change to the static/headless runtime must still ship the cr-sqlite native
  artifact and resolve it at runtime; a missing extension surfaces as a CRR
  crash, not a clean degrade.

## 4. IPC / preload / shared / renderer contract drift

**Class:** An interface change that updates some but not all of: the main-process
handler, the `src/shared` IPC/type, the preload exposure, the renderer caller,
and the tests/mocks. Any one left behind is a runtime break.

**Check:** For each changed contract, confirm all five points moved together.
Prefer fixing the underlying service or shared type over a renderer-only
workaround. This is High unless proven harmless.

## 4.5 Project-switch safety

**Class:** A call or surface that breaks while a project tab is switching:
a read refused as a write, or a failed load rendered as an empty state.

**Check:** A new runtime action is declared `read` or `write` in
`apps/desktop/src/shared/adeActionAccess.ts`, by what it does, not its name. A
surface that loads on mount or polls says "couldn't load" with a retry when a
read fails, never an empty state, and reads again once the switch ends.

## 5. Fast-mode / serviceTiers loading is per-provider

**Class:** Model fast-mode / service-tier loading differs by provider, and a
change that treats them uniformly silently drops tiers for some providers.

**Check:** Codex always queries the app-server for tiers (its `activateRuntime`
is a no-op); Cursor/Droid gate tiers on `activateRuntime`; the CLI fast toggle
reads from the `models` surface. A change that routes
all providers through one path, or that reads tiers before `activateRuntime` for
a gating provider, is a correctness bug for the affected providers.

## 6. Subagent / runtime capability gating

**Class:** Per-runtime subagent capabilities are not uniform (Codex / Claude /
OpenCode / Cursor / Droid differ; some worker APIs are mode-gated). A change that
assumes a capability exists for all runtimes breaks the ones that lack it.

**Check:** When a lane touches subagent/worker logic, verify the capability is
gated per-runtime, not assumed globally.

## 6.5 Mobile host compatibility contract

**Class:** A new mobile app can auto-update before the user's host brain does. If
sync handshake or command routing becomes strict, the phone cannot connect long
enough to show the update banner or ask the host to update itself.

**Check:** When a lane touches `apps/desktop/src/shared/types/sync.ts`,
`syncHostService`, `syncRemoteCommandService`, iOS `SyncService`, mobile-facing
remote commands, or host update flows, verify:

- `hello_ok` remains additive. Missing new feature flags must degrade to limited
  capability mode, not reject the WebSocket connection.
- `apps/desktop/src/shared/syncMobileCompatibility.ts` includes every host
  command the DAEX iPhone app requires, and the brain advertises missing required actions
  through `features.mobileCompatibility`.
- A raise of `MIN_SUPPORTED_MOBILE_APP_VERSION` / `_BUILD` goes no higher than
  the normal DAEX app's newest TestFlight build. Betas ship the raise to
  machines first, and the normal app only updates at a stable release, so a
  higher minimum locks it out of every Beta machine. Raising it is a
  merge-blocking product decision when no such build exists yet.
- iOS gates unsupported actions locally before queueing/sending them and keeps
  the connection alive for update guidance.
- Tests cover legacy hosts that omit `mobileCompatibility` and hosts that report
  missing required actions.

## 7. Node / test-env discipline

**Check:** Desktop/renderer tests run under **Node 24** (`.nvmrc`); Node 25 or
newer breaks `window.localStorage` and produces spurious renderer failures —
do not "fix" those by editing the tests. Each app has its own lockfile (the five
Workers share the root one); a `package.json` change without a regenerated
`package-lock.json` is a CI break.

## 8. Worktree path discipline

**Check:** This session runs in a lane worktree (`.ade/worktrees/<lane>/`). Any
edit, generated file, or state path that lands under the project-root checkout
instead of the worktree is wrong — the change ends up on the wrong branch. Flag
absolute paths in the diff that escape the worktree.

## 9. Merge / release policy awareness (advisory, for /ship & /release)

**Check:** `main` is guarded by a ruleset — `gh pr merge` (even `--admin`) can be
rejected for non-linear history; the fallback is a local admin-bypass push. This
isn't a code finding but flag any automation that assumes a plain merge will
succeed.

## 10. Windows foundation parity

**Class:** Windows parity is a **default requirement** for all new code, not a
conditional check on obviously-platform-shaped diffs. The regressions that ship
are the ones in code nobody classified as path-or-process work. Every diff gets
Windows review; `windows-quirks.md` is the failure-class list and names the
canonical helper for each one. A capability that cannot work on Windows is a
`/quality` gate row (gate reason three), never a silent divergence.

**Check:** When a lane touches path construction, process launch, executable
lookup, local IPC, SQLite/native artifacts, service lifecycle, or Computer Use,
these foundation-specific checks apply on top of the default review:

- Windows service health means the channel runtime answers on the expected
  per-user pipe with the recorded PID; a live supervisor alone is not health.
  Verify bounded restart backoff, stale/reused PID diagnostics, and Stable/Beta
  identity after packaged channel defaults are applied.
- Named pipes must be scoped by canonical DAEX home, channel/service, and current
  user identity and retain intended-user listen restrictions. `.exe` resolution
  and structured argv must not be replaced with shell-string parsing.
- Native Windows CI must load the actual CR-SQLite DLL and exercise a CRR
  mutation when packaging/native paths change. Preserve the macOS dylib, Linux
  graceful-degrade, launchd/systemd, and Unix socket contracts.
- Gate exact capabilities: Windows can block native screenshot/video/OS GUI
  control while App Control and proof ingestion remain available. Do not widen
  a native Computer Use limitation into a product-wide platform block.
- Treat clean-host Stable/Beta coexistence, second-account pipe denial,
  reboot/restart, installed updates, and GUI artifacts as external proof. Code
  or mocked tests cannot close those gates.

## 11. Surface coverage sweep

**Class:** A change that works on the one path the author tested and is missing
everywhere else — the single most common defect shape in multi-client, 
multi-provider repos. This is the review-side enforcement of the AGENTS.md
"Hit every DAEX surface" checklist.

**Check:** For each behavior the diff adds or changes, walk the checklist and
demand an answer per entry — present, deliberately excluded (where is that
recorded?), or missed:

- **Entry points:** desktop UI, `daex` CLI, deeplinks, command
  palette, keybindings. A behavior wired into one entry point but reachable
  from others is a finding.
- **Clients:** desktop, hosted web, iOS. Logic duplicated into one client
  instead of the shared service/type layer is a finding.
- **Providers:** Claude / Codex / Cursor / OpenCode / Droid. A provider-shaped
  feature needs a per-adapter decision; silence for an adapter is a finding,
  an explicit capability gate is not.
- **Reverse states:** every new way in needs the way out and the way to see it
  (snooze/unsnooze, settle/unsettle, link/unlink). A one-way door is a finding.
- **Connection modes:** local runtime, remote runtime, relay, offline,
  phone-newer-than-host. A feature that assumes local-only must say so.

Raise one finding per missed surface, severity by reachability: a reachable
crash or dead control is High; a missing deliberate-exclusion record is Low.

## 12. DAEX MCP command classification

**Class:** A new `daex` command (or alias) that nobody classified for DAEX MCP.
Connected AI apps run the real CLI, and both access levels fail closed, so an
unclassified command is refused remotely. That is safe, but it means the
command silently never reaches DAEX MCP.

**Check:** When the diff adds a top-level command or alias in
`apps/ade-cli/src/cli.ts`, or a subcommand that only reads under a command in
`READ_ONLY_COMMANDS`, require a decision in
`apps/ade-cli/src/services/remoteMcp/remoteMcpCommandPolicy.ts`:

- **Full access** — add it to `FULL_ACCESS_COMMANDS`;
- **Read only too** — also add it (or the subcommand) to `READ_ONLY_COMMANDS`;
- **Never remote** — add it to `BLOCKED_COMMANDS` with the reason. Use this for
  anything that outlives revoking the connection (credentials, sign-in, account
  machines, DAEX MCP itself), needs a terminal, or would stop the brain.

A new subcommand of an existing full-access command that mints credentials,
signs in or out, or acts on another machine needs an explicit refusal in
`checkRemoteAdeCommand`, like the `machines` and `actions` checks. Missing
classification is Low; a credential- or machine-reaching subcommand left
runnable is High. `remoteMcpCommandPolicy.test.ts` fails for any command in
`HELP_BY_COMMAND` that is in neither list.

## 13. DAEX MCP surface drift

**Class:** A change that moves what an outside agent sees through DAEX MCP
(claude.ai, ChatGPT, Grok, Cursor and other connected apps) without moving
DAEX MCP with it. Classification (rule 12) only decides whether a command runs;
this rule checks that what runs still makes sense from outside.

**Check:** when the diff touches a command a typed tool wraps
(`remoteMcpTools.ts`: chat, lanes, files, diff, git, prs, projects, usage,
machines, inbox), its JSON output, a chat or launch state, the machine roster,
or `apps/ade-cli/src/services/remoteMcp/**` itself:

- **Typed tools** still build valid argv, trim the new output shape, and their
  `next` hint and description still say what the command now does. A tool
  that changes anything is marked `write: true`, so read-only connections
  neither list it nor can call it.
- **MCP App views** (`remoteMcpApp/`) still render the result shape; a renamed
  or removed field shows as an empty card, not an error.
- **Across computers** a new action reaches the right computer through the
  tool's `machine` input (forwarding, `chat locate`), and its refusal text
  names the computer.
- **Budget**: tool text or instruction growth is deliberate and recorded in
  `remoteMcpContextBudget.json`; `evals/ade-mcp` cases still match.

By default a typed tool that now fails or misdescribes its command is
Medium, and a stale `next` hint or view field is Low; raise either by impact
(a mutating tool listed to read-only apps is High, and so is a view that
silently shows "nothing" where there is data, like an empty computer list). Whether a NEW capability deserves its own
typed tool or view is `/test`'s DAEX MCP parity pass, not a finding here.

---

## 14. Idle and poll-path bloat

**Class:** Small repeated work that raises idle CPU, memory and wakeups. DAEX
paid for it before: see **Patterns that bloat DAEX** in
`docs/perf/macos-baseline.md`.

**Check:** For each new or changed poll, timer, interval, animation, spawn,
watcher or periodic job in the diff, confirm:

- A read on a poll path is cached against a change signal or a time window.
  It does not read config, parse stored JSON or decode a token on each poll.
- Electron's main thread does not call `spawnSync` or `execFileSync` on a poll
  path.
- A periodic job in the brain uses its own small entry point, not the full CLI
  bundle.
- A looping animation or caret rests when the user is idle.
- A provider prewarm starts on intent (first keystroke), not on focus.
- A helper model call (title, summary) runs with no project instructions,
  settings or hooks.
- The first usable frame does not wait on the brain.

A poll that spawns a process or parses data on every tick is Medium. Raise it
to High if the tick runs on Electron's main thread or at 1 Hz or faster. The
perf budget in `AGENTS.md` still decides what needs a measurement.

---

## 15. Ads invariants

**Class:** A proof, a Free Models meter reset or a partner request that an app
can raise with no server-side bound behind it. Read **Ads invariants** in
`docs/features/ade-cloud/README.md` first.

**Check:** For each change to `gravity.ts`, `gravityAd.ts`, `adPrice.ts`,
`adProof.ts`, `sponsoredConsent.ts`, `sponsoredTurns.ts`,
`sponsoredSmall.ts`, `sponsoredCards.ts`, `sponsoredReport.ts` or
`freeModelsMeter.ts` (`apps/account-directory/src/cloud/`), name in the review:

- The card request behind each new or changed proof or meter reset (the
  turn's request, its kept answer, or the day's limit refusing it, which
  counts only a day's requests' worth; for a message, the card request on its
  own target in the last 4 hours, the proof that covers it, or the room it
  opens a window in). That an ask with no text is refused before any kept
  answer is read, and that a kept answer read again backs only from the
  turn's own request time and only the targets that request named.
- That a Free Models meter starts over at most once per turn and once per
  timed slot, whatever Pricing v3 says, and never from a state no request
  went for (a takeover the limits refused, a timed proof that failed).
- That a card request backs and clears only its own computer or phone, and
  that window-opening room is a fixed number per target and per account,
  never one that grows with the number of computers.
- That releasing a proof (a Retry, a cancel, a delete) never gives back a
  window that was used at the price with ads.
- The per-account daily bound on the server that stops each new count, and
  that it is checked in the same write that counts.
- That a count moves only when its own rows were written, once per message
  whatever its targets, so a repeat or a race never counts twice; that a
  takeover matches only the state it read; that a repeat never moves a proof
  into the Free Models window; that a window moves only while its proof row
  is still there; that every reader of `cloud_ad_proofs` that takes a row as
  a proof or a person's act leaves the marker rows out (`notMarkerSql`); and
  that a refused proof syncs the price and its refusal says the true reason
  (`no_room` only when room is the cause, with its pool and `roomAt`).
- For a timed or routed card: that it is held under `GRAVITY_CARDS` and its
  setting, needs the Pricing v3 header and Pricing v3 on the account (else
  `off`, nothing written, no timed rule in the account read), claims its
  spacing in one statement (the account's gap; a timed card's chat and
  per-computer or phone spacing, leaving marker rows out, and its turn's
  conditions: the send request kept, no reply's-end proof, the turn's own
  `ask:` mark at least the spacing old), reserves its own day's count
  (`card_request`, `routed_request`) before any proof, mark or meter start
  over, leaves no slot on a `limit`, and writes them tried twice, the proof
  first, giving the slot back on failure. That the spacing and daily numbers
  are owner settings (`gravity_timed_minutes`, `gravity_card_gap_minutes`,
  `gravity_card_daily`, `gravity_routed_daily`, `gravity_active_minutes`),
  never constants a client can move. That a timed card needs the turn's own
  send request kept on the server (12 hours, no reply's-end proof yet; one
  send ask, or one the limit refused, opens the turn for up to one card per
  spacing) and backs only the targets it named, never what the timed ask
  adds; that the turn id at the send, a presence report, a chat id, a
  `madeBy` and a lane's chat saved by its own computer are treated as the
  app's word, never as a check. That a routed card's lane comes only from
  the server's launch record, never the parent's computer, the lane's
  computer the account's, not deleted and awake in the proof's insert, the
  proof written before the partner is asked, and that its proof buys one
  window only (no backing, no cleared opening: routed rows left out of
  `lastCardSql` and the openings, case-exact); that a no-text routed ask
  answers `needs_text` only when the gap and the day's count allow a card
  now. That a turn id under any prefix the server writes (`ref:`, `ask:`,
  `rel:`, `fmr:`, `msg:`, `new:`, `cov:`) is refused in any letter case on
  every ask path whatever the settings, and server keys while either switch
  is on; that their fills and hides count as cards; that one counted request
  holds one target about 5 hours at most, whatever the client sends; and
  that with both settings off every answer, every row written and every
  report number is main's, except the fixes the PR names.

A proof or reset with no request behind it, a card request that backs or
clears another target, room that grows with computers, a refund of a used
window, or a count with no daily bound, is High.

---

## Output

Same per-finding shape as `correctness-security-review.md`: Severity / Location
(`file:line`) / Evidence (the end-to-end trace) / Fix (mark auto-applyable vs
needs-judgment). A rule firing is only a finding once you've confirmed the
pattern in the actual diff — these are where to look, not a checklist to assert.
