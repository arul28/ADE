# Ship Lane — Autonomous PR-to-Merge Playbook

This playbook drives a single lane (branch) from "work is ready" to "merged on `main`" without human shepherding. Any agent CLI (Claude Code, Codex, etc.) can follow it. Claude Code invokes it via the `/ship` skill; other CLIs can invoke it directly by reading this file.

## When to use

Run this playbook once per lane, when the code on the branch is done (or nearly done) and you want the agent to handle:

- First-time commit + push + PR creation (if no PR exists yet — normally `/quality` already opened it; see **Early PR and harvests**)
- Polling CI and review comments
- Fixing valid review comments and CI failures
- Rebasing when teammates merge into `main` ahead of you
- Repeating until the PR is clean, capped, or a human is required

### Optional stacked-PR mode

`/ship --stack-ready --base <direct-parent-branch>` is an opt-in mode for one
layer of a coordinator-owned stack. It runs the same loop as ordinary `/ship` —
Phase 0 through Phase 5, the same poll/decide/fix machinery, the same iteration
budget — and stops one step short of landing. The terminal success state is
`ready-stacked`: this layer is clean, current, and provably ready, and the
coordinator merges the whole stack atomically later.

Persist `mode: "stack"` and a complete `stackBinding`. Resolve the base from the
explicit flag first, an existing PR's `baseRefName` second, and non-interactive
`gh stack view --json` last. It must be the current entry's direct parent; an
ambiguous or unfetchable parent blocks the run. Never silently substitute `main`.
Quality and test scope use that direct parent.

**The lane owns its own layer. The coordinator owns the stack.**

The lane does its own work on its own entry:

- commit its layer's changes and push its own layer branch;
- create its PR against the resolved direct parent when none exists, and keep
  that PR updated;
- poll CI and review bots on the same cadence as ordinary mode;
- fix red CI and verified review findings on its own layer, one push per
  iteration;
- rerun commit-bound quality revalidation against the exact resulting head;
- repeat until its own layer is genuinely clean, then write `ready-stacked`.

The lane never does any of the following, in any phase, at any iteration count:

- merge, enable auto-merge, or delete a branch;
- rebase or restack anything — plain `git rebase`, `gh stack sync`, `gh stack
  rebase --upstack`, `gh stack push`, and `gh stack submit` are all
  coordinator-only;
- retarget a PR base, or touch another layer's branch, PR, worktree, or files;
- enter Phase 3d force-finalize, set `forceFinalize`, ignore review feedback, or
  take any other bypass-review path;
- touch release publication flags.

A red check on the lane's own layer is work to do, not a reason to stop.
Escalate only what the lane genuinely cannot do.

#### Stack escalation states

Each of these names an action only the coordinator can take. Use each one for
exactly the case described — never as a general stop at the first failure.

| `exitReason` | `status` | Use when | Coordinator action |
| --- | --- | --- | --- |
| `stack-coordinator-sync-required` | `blocked` | The resolved direct parent is no longer an ancestor of HEAD, the parent head moved, a lower layer changed, or the PR base is not the resolved direct parent. The layer needs a restack or a base retarget. | `gh stack sync --remote origin`, `gh stack rebase --upstack --remote origin`, then `gh stack submit --auto --remote origin`; retarget the base when it drifted. |
| `stack-coordinator-fix-required` | `blocked` | A verified finding whose fix must land in a *lower* layer or outside this lane's diff, or the lane spent its full iteration budget and its own layer is still red. Report the exact check names, comment ids, and evidence. | Reassign the fix to the owning layer, or take the layer over. |
| `stack-coordinator-pr-required` | `blocked` | The lane could not open or update its own PR: the parent branch does not exist on `origin`, `daex`/`gh` auth failed, or GitHub refuses the base ref. | Push the parent layer or restore auth, then re-run this lane. |
| `stack-coordinator-merged` | `blocked` | The PR was already merged externally. Not a failure — the lane has nothing left to do and deliberately skips merge confirmation and branch deletion, which belong to the coordinator's atomic merge. | None; reconcile the stack. |

`stack-coordinator-fix-required` is not a synonym for "CI is red." When the
failing check is on this layer's own code and the lane still has iteration
budget, the lane fixes it in Phase 3b and pushes.

Invoking ordinary `/ship` without `--stack-ready` keeps every existing behavior
in this playbook: `main` is the base and a green lane proceeds through Phase 3c
until it is merged or genuinely blocked.

## Execution contract

- **Autonomous.** Do not pause for user confirmation mid-loop.
- **Bounded with a force-finalize escape hatch in ordinary mode only.** Both
  modes share the 5-iteration soft cap and fix their own lane inside it. In
  ordinary merge mode the existing contract is unchanged: after 5 normal
  iterations, run the one Phase 3d force-finalize pass and land the PR or report
  a genuine policy/CI block. Stack mode never enters Phase 3d and never bypasses
  review — hard-branch on `mode == "stack"` before evaluating any force path, and
  when the budget is spent with the layer still red, exit
  `stack-coordinator-fix-required` with the outstanding checks and comment ids.
- **Rebase budget rebate.** A rebase, merge-from-main, or conflict-resolution pass moves the current iteration count down by 2 before the next cap check, with a floor of 0. Example: if the lane is on iteration 4 and must rebase because `main` moved, record the rebase and continue as iteration 2. Stack mode never rebases, so it earns the rebate only when the coordinator restacks the layer and the lane resumes on the new head — the lane did not spend that iteration on its own work.
- **Scoped checks.** Never run the full test suite between iterations. For CI, fix and rerun only the failing test file(s) or failing check target. For review-only changes, rerun only directly affected existing tests, plus the narrow package typecheck/lint when the touched surface needs it.
- **One push per iteration. Wait for BOTH signals before fixing anything.** Never push a CI-only fix while review bots are still running, and never push a review-only fix while CI is still running. Both signals must be **terminal** before the iteration commits — that is, every required check has a final conclusion AND every review bot with current-head start evidence has posted or settled. This is not just an efficiency rule: **review-comment fixes routinely introduce new CI failures**, so applying them on a partial signal means the next push fails and you've thrown away the prior CI cycle. Wait for both, then dispatch ci-fix-agent and review-fix-agent in parallel with full knowledge of both, and combine their edits into one commit. If only one signal has landed when you wake, do not iterate — reschedule and sleep.
- **Absence is not a running review.** A review bot is pending only when the current head has positive start evidence: a queued/pending/in-progress check, review, trigger acknowledgement, or bot comment. Give bots one full 12-minute post-push grace window to appear. After that window, if every available DAEX and GitHub surface has zero evidence for a bot, classify it as `inactive` / `not-triggered`, treat it as terminal-neutral, and continue. Put it in `inactiveReviewBots`, not `pendingReviewBots`; never schedule a second wait solely for an unobserved bot. A branch-protection rule that requires the absent check is handled later as merge policy, not invented as bot activity.
- **Default wait is 12 minutes.** After any push, schedule the next poll ~720s out (unless CI hasn't started at all — then 270s to stay in cache). 12 minutes is the **floor** that lets both CI shards and the slower review bots (especially Greptile) finish. Re-entering before that almost always shows a partial state and produces the wrong decision. Only schedule shorter (270s) in Phase 0 immediately post-push to observe CI has kicked off.
- **Token-idle waits.** Waiting is done by the agent's native scheduler/resume primitive, or by a shell `sleep` followed by one-shot checks. Between wake-ups, agents should be asleep, not consuming model context or tokens.
- **Idempotent resume.** All state lives in `.ade/shipLane/<branch>.json`. A re-invocation reads that file and picks up where it left off.

## Fix discipline (read this; every fix-agent prompt should link here)

These two rules drive most of the cost and most of the regressions in this loop. The lead and every sub-agent must follow them.

### 1. Fix CI failures and review comments together, in one push, with both in view

Review-comment fixes routinely introduce new CI failures (different file gets touched, a mock drifts, a snapshot moves). If you push CI fixes while review-bot results are still pending, the next CI cycle re-fails on the review-driven changes and you've burned a 12-minute cycle for nothing. Same trap in reverse if you push review fixes while CI is still running.

Therefore:

- **Wait for both signals to be terminal** before doing any fix work. CI terminal = every required check has a final conclusion. Review-bots terminal = every bot with current-head start evidence has posted or settled; bots with zero evidence after the grace window are inactive/terminal-neutral. If only one signal is back, sleep — don't iterate.
- **Decide holistically.** Read the whole poll together before deciding what to change: failing CI, open review threads, review-body findings, and new comments. A review comment that asks for "guard against null at line 42" and a CI failure in a test asserting null-handling on the same function are *one* fix, not two.
- **Dispatch `ci-fix-agent` and `review-fix-agent` in parallel** (Phase 3b.3), each with its own minimum scope but in the same iteration.
- **One commit, one push.** The lead reviews the combined diff, runs the narrow checks below, and pushes once. Never one push for CI and a second push for review feedback in the same iteration.

**The one exception is a harvest** in `/quality` or `/test` (see **Early PR and harvests**). A harvest fixes finished results locally while other signals still run, because it never pushes on a partial signal — the push rule holds its commits until the remote head is terminal. Inside `/ship`, this section applies unchanged.

### 2. Never run a full test suite inside the loop — narrowest target only

Running `npm test` or a full vitest shard inside the fix loop is wrong. The full sharded run is a `/finalize` gate, not an iteration tool. Re-running 1,000 tests to verify a 5-line fix burns wall clock and prompt cache.

Therefore, when verifying a fix:

- **CI failure** → run only the failing test file: `npx vitest run path/to/that.test.ts`. If a shard reported multiple failures, run those specific files. Never re-run the whole shard.
- **Typecheck/lint/build failure** → run only the package-level command for the package whose file you touched (`cd apps/desktop && npx tsc --noEmit -p .`, etc.). Never run all three packages.
- **Review-only edits with no CI link** → run colocated/directly-affected tests when they exist (the `*.test.ts(x)` neighbor of the file you touched). Otherwise, run only the smallest package typecheck/lint that covers the touched surface. If you suspect adjacent tests might break, run only those *suspected* files — not the whole package.
- **Once per push, not once per edit.** Batch every fix for the iteration, then run the targets above once on the combined diff, right before the push. Fix agents run only the one failing file they fixed; the package typecheck runs once, by the lead. After a failure, re-run only what failed.
- **Suite-wide rerun is forbidden inside the loop.** If you genuinely think the change is broad enough to need it, that's a signal the change is out of scope for an iteration; revert the speculative parts and narrow.

`ci-fix-agent` and `review-fix-agent` prompts should both cite this section by name and forbid the agent from running anything broader than the narrowest target that proves its fix.

---

## Concurrency model

Pick the richest available and **use it fully**:

1. **Agent teams** (e.g., Claude Code `TeamCreate` with `AGENT_TEAMS` enabled): **MANDATORY when available.** Spawn a team with a lead and role-specific sub-agents (rebase, ci-fix, review-fix, conflict-resolver). Sub-agents return structured summaries so the lead's context never ingests full CI logs or comment threads.
2. **Parallel subagents** (e.g., Claude Code `Agent` tool, other CLIs with parallel task spawning): fall back here if teams aren't available. Spawn discrete subagents for ci-fix and review-fix within a single iteration. Same context-keeping rules apply.
3. **Serial** (any CLI): absolute last resort. Run phases in order, in-process. Compact aggressively.

**Subagent limits:** follow the **Subagents** rules in `AGENTS.md`. Every
fix, rebase and conflict agent is a leaf: it does not start subagents,
and its brief says so. Start a helper only when the work is real and batch
fixes into one agent per iteration; a small fix is the lead's own work. When
the user has asked to limit agents, run the loop serially (option 3).

**Rule:** the lead runs the poll itself (`node scripts/ship-poll.mjs`); its output is already the structured summary, so no poll agent is needed, and the lead never reads raw API output instead. Fix agents receive minimum scope (failing test paths + error snippets, or comment bodies + file anchors) and return patches or direct edits. The lead commits and pushes; fix agents do not.

**Waiting rule:** agents never stay alive just to wait. Fix agents perform one bounded fix task and exit. The lead schedules a wake-up or records a blocked/done state, then exits the active turn.

## Common failure modes

These are operational mistakes this playbook explicitly guards against:

1. **Do not fix on a partial signal** (inside `/ship`; a harvest fixes
   locally but never pushes on one). If CI has landed but review bots
   have not, or review bots have landed while CI is still running,
   reschedule and wait. Apply CI fixes and review-comment fixes only
   after both signals are terminal, then combine the edits into one
   commit.
2. **Normalize `SINCE` timestamps to UTC `Z`.** `git show
   --format=%cI` can return local timezone offsets while GitHub returns
   UTC timestamps. Normalize before comparing in `jq`, otherwise old
   comments can look new and trigger duplicate review-fix work.
3. **`done-clean` still merges.** A green PR with resolved review
   comments should route through Phase 3c. Only mark `done-max` when normal and
   authorized admin merge paths are genuinely blocked.
4. **Do not pass `--delete-branch` to `gh pr merge`.** It can try to
   checkout the base branch locally and fail when `main` is already
   checked out by another worktree. Delete the remote head ref after a
   successful merge, or rely on GitHub's automatic head-branch deletion.
5. **Do not commit scheduler lock drift.** If a stale
   `.claude/scheduled_tasks.lock` blocks rebase or checkout, stash that
   file instead of committing it into the lane.
6. **Do not wait forever for a bot that never started.** After one full
   12-minute grace window, zero check/review/acknowledgement/comment evidence
   means the integration is off or did not trigger for that head. Classify it
   inactive and continue; only explicit in-flight evidence belongs in
   `pendingReviewBots`.
7. **Do not escalate work the lane owns.** In stack mode, a failing check or a
   valid review comment on this layer's own code is a Phase 3b iteration, not a
   coordinator handoff. Reserve `stack-coordinator-*` for a restack, a base
   retarget, a fix that belongs to a lower layer, or an exhausted iteration
   budget.
8. **Bot status belongs to one head.** A "rate limited", "usage limit",
   "skipped" or "trial expired" notice describes the head it was posted on,
   not the PR. Classify every bot again on each poll from current-head
   evidence. A bot that was rate-limited on the first push can review the
   third one, and that review is work like any other.
9. **Never merge over an open review thread.** Phase 3c reads the unresolved
   threads one last time before merging; see 3c's pre-merge check.
10. **Do not record `ready-stacked` over a known gap.** A mandatory proof
   scenario is satisfied by a captured artifact bound to the validated head, or
   it is missing. "Ready, except the clean-host run is still outstanding" is
   `blocked` with the scenario id, not a caveat on a terminal success.

## State file

Path: `.ade/shipLane/<sanitized-branch>.json` (sanitize by replacing `/` with `__`).

```json
{
  "branch": "ade/chat-title-summaries-xyz",
  "mode": "merge",
  "baseBranch": "main",
  "prNumber": 1234,
  "iteration": 2,
  "lastPushSha": "abc123...",
  "lastPushAt": "2026-04-23T15:00:00Z",
  "qualityValidatedSha": "abc123...",
  "qualityValidatedTree": "def456...",
  "qualityValidatedBaseSha": "789abc...",
  "qualityReviewedSha": "abc123...",
  "localAhead": false,
  "addressedCommentIds": [987654, 987655],
  "addressedReviewFindings": ["cr:f1685e92a4e564f3b6f98c88"],
  "harvests": [
    { "point": "quality", "headSha": "0a1b2c...", "failedJobs": ["test-desktop (3)"],
      "commentsFixed": 2, "commentsStale": 5, "pendingReviewBots": [] }
  ],
  "status": "running",
  "startedAt": "2026-04-23T14:30:00Z",
  "lastPolledAt": "2026-04-23T15:12:00Z",
  "exitReason": null
}
```

`status` values are `prepping`, `running`, `ready-stacked`, `done-clean`,
`done-max`, and `blocked`. `prepping` means `/quality` opened the early PR and
`/ship` has not started yet. `qualityReviewedSha` is the last commit a clean
quality pass covered; every later review looks only at the delta from it.
`localAhead` is true while reviewed commits are held back by the push rule.
`addressedReviewFindings` holds the keys of review-body findings (for example
`cr:<id>`) that a fix or a rejection already handled; the poll stops reporting
them.
`lastPushAt` is the UTC time of the last push; the push rule's 12-minute grace
window counts from it. Every push in any phase updates both `lastPushSha` and
`lastPushAt`. `mode` is `merge` for ordinary `/ship` and `stack` only when
`--stack-ready` was explicitly supplied. A resumed run must reject mode/base
changes rather than accidentally switching lifecycle semantics.

Stack mode additionally requires this machine-checkable binding (full 40-hex
SHAs are abbreviated here only for readability):

```json
{
  "branch": "codex/windows-foundation",
  "mode": "stack",
  "prNumber": 1006,
  "stackBinding": {
    "stackNumber": 12,
    "position": 1,
    "stackSize": 5,
    "expectedParentBranch": "main",
    "validatedHeadSha": "1111111111111111111111111111111111111111",
    "baseSha": "2222222222222222222222222222222222222222",
    "contentTreeSha": "3333333333333333333333333333333333333333",
    "testEvidenceSha": "1111111111111111111111111111111111111111",
    "requiredProofScenarioIds": ["windows-foundation-ci"],
    "proofLinks": [{
      "scenarioId": "windows-foundation-ci",
      "url": "https://github.com/example/ADE/actions/runs/123",
      "evidenceSha": "1111111111111111111111111111111111111111"
    }],
    "deferredProofScenarios": [{
      "scenarioId": "clean-host-stable-beta-coexistence",
      "assignedToPosition": 5,
      "assignedToBranch": "codex/windows-release-proof"
    }],
    "missingProofScenarioIds": [],
    "qualityStatus": "passed",
    "testStatus": "passed"
  },
  "status": "ready-stacked"
}
```

Validate the shape before accepting the terminal state, for example:

```bash
jq -e '
  .stackBinding as $b |
  $b.validatedHeadSha as $head |
  .mode == "stack" and .status == "ready-stacked" and
  ($b.stackNumber | type == "number" and . > 0) and
  ($b.position | type == "number" and . > 0) and
  ($b.stackSize | type == "number") and $b.position <= $b.stackSize and
  ([$b.validatedHeadSha, $b.baseSha, $b.contentTreeSha, $b.testEvidenceSha]
    | all(test("^[0-9a-f]{40}$"))) and
  ($b.expectedParentBranch | length > 0) and
  ($b.requiredProofScenarioIds | type == "array" and length > 0) and
  ($b.proofLinks | type == "array") and
  ($b.deferredProofScenarios | type == "array") and
  ([$b.requiredProofScenarioIds[] as $scenario
    | any($b.proofLinks[]?; .scenarioId == $scenario and
        (.url | type == "string" and length > 0) and
        .evidenceSha == $head)] | all) and
  ([$b.deferredProofScenarios[]? | . as $d
    | ($d.scenarioId | type == "string" and length > 0) and
      ($d.assignedToBranch | type == "string" and length > 0) and
      ($d.assignedToPosition | type == "number") and
      $d.assignedToPosition > $b.position and
      $d.assignedToPosition <= $b.stackSize and
      (($b.requiredProofScenarioIds | index($d.scenarioId)) == null)] | all) and
  ($b.position < $b.stackSize or ($b.deferredProofScenarios | length) == 0) and
  (($b.missingProofScenarioIds // []) | length) == 0 and
  $b.testEvidenceSha == $b.validatedHeadSha and
  $b.qualityStatus == "passed" and
  $b.testStatus == "passed"
' "$STATE_FILE"
```

The proof clauses are the machine-checkable half of Phase 3c.0: every required
scenario carries a link bound to the validated head, every deferral names a
higher position that exists in this stack, the top layer defers nothing, and
`missingProofScenarioIds` is empty. A binding that fails any of them is
`blocked`, not `ready-stacked`.

On every resume, compare the current branch and `gh stack view --json` stack
number, size, position, direct-parent branch/SHA, head SHA, and content tree
with the binding, and require `testEvidenceSha == validatedHeadSha`. Distinguish
the two kinds of movement:

- **The lane's own push.** A commit this lane just made in Phase 0 or Phase 3b
  clears the three quality binding fields and any `ready-stacked` claim, and the
  lane rebinds them through the canonical revalidation procedure on the new
  head. This is the normal fix loop, not an escalation.
- **External movement.** A parent-head change, a lower-layer change, a rebase or
  restack the lane did not perform, a base retarget, or a head this lane did not
  push invalidates this entry and every entry above it. Clear those bindings and
  return `stack-coordinator-sync-required`.

The `iteration` value is the active turn budget counter, not a raw count of pushes. Normal fix iterations increment it by 1. Rebase/merge/conflict recovery decrements it by 2 first, then the current pass records its result. Never let it go below 0.

## Commit-bound quality revalidation

This is the single canonical procedure for every ship-loop mutation. Phase 0,
post-rebase, Phase 3b, and force-finalize supply only their commit message, diff
base, narrow test targets, and push command; they do not restate this algorithm.

1. Clear `qualityValidatedSha`, `qualityValidatedTree`, and
   `qualityValidatedBaseSha` before editing. Fetch the intended base and set
   `QUALITY_VALIDATED_BASE_SHA` to that fetched commit; it records what the
   review saw and is not a gate. In ordinary mode a head that is behind the base
   is fine: route through Phase 3a only when the head conflicts with the base
   (`git merge-tree --write-tree "$QUALITY_VALIDATED_BASE_SHA" HEAD` exits
   non-zero), then restart this procedure after the rebase. This works before
   PR creation; Phase 0 uses `main` in ordinary mode and the persisted direct
   parent in stack mode. In stack mode,
   pushing this lane's own layer branch is part of the procedure, but rebasing
   it is not: if the fetched direct parent is not an ancestor of the candidate
   head, stop here and exit `stack-coordinator-sync-required` instead of routing
   through Phase 3a.
2. Review the delta, not the whole branch again. Run both `/quality` tracks on
   the changes since `qualityReviewedSha` — the last commit whose tree a clean
   quality pass covered — plus untracked files, with the full contents of every
   touched file as context:

   ```bash
   git diff "$QUALITY_REVIEWED_SHA"      # delta since the last clean review
   git ls-files --others --exclude-standard
   ```

   Fix every accepted finding and repeat both tracks on the fix delta until a
   pass is clean. If the delta is empty, the review is already clean.

   When `qualityReviewedSha` is not usable, widen the review:
   - **After a Phase 3a rebase or merge** (`qualityReviewedSha` is no longer an
     ancestor of HEAD): set `OLD_BASE` to the merge-base before the rebase,
     `NEW_BASE` to the fetched base, and `ORIG_HEAD` to the pre-rebase head.
     Review every file with a resolved conflict, every file whose branch-side
     change differs in `git range-diff "$OLD_BASE"..ORIG_HEAD "$NEW_BASE"..HEAD`,
     and every branch file that `git diff --name-only "$OLD_BASE" "$NEW_BASE"`
     also lists. The last group catches code on the base that now interacts
     with this branch.
   - **Missing field** (an older state file): use `qualityValidatedSha` when it
     is an ancestor of HEAD.
   - **Anything else** (no usable SHA, or a non-ancestor outside Phase 3a, such
     as an amend or force-push): review the whole branch diff.
3. Build the validation scope from the union of committed, unstaged, staged,
   and untracked changes, so quality-created files cannot evade narrow tests:

   ```bash
   CHANGED=$(
     {
       git diff --name-only "${QUALITY_DIFF_BASE:-HEAD}...HEAD"
       git diff --name-only
       git diff --cached --name-only
       git ls-files --others --exclude-standard
     } | sort -u
   )
   ```

   Run only the directly affected tests/checks required by Fix discipline.
4. Stage the clean reviewed tree, capture its identity, commit once, and prove
   the commit contains exactly that tree:

   ```bash
   git add -A
   QUALITY_VALIDATED_TREE=$(git write-tree)
   git diff --cached --quiet || git commit -m "$QUALITY_COMMIT_MESSAGE"
   test "$(git rev-parse HEAD^{tree})" = "$QUALITY_VALIDATED_TREE"
   QUALITY_VALIDATED_SHA=$(git rev-parse HEAD)
   ```

5. Push with the phase-appropriate command and verify the remote branch head
   equals `QUALITY_VALIDATED_SHA`. If a PR already exists, also require its
   `headRefOid` to equal `QUALITY_VALIDATED_SHA`; its `baseRefOid` moves every
   time another PR lands and is not compared. Phase 0.5 performs the PR-field
   verification immediately after creation. Require `HEAD^{tree}` to still equal
   `QUALITY_VALIDATED_TREE` before writing all three values to ship state (in
   stack mode, also require the direct parent to be an ancestor of the head).
   Also set `qualityReviewedSha` to `QUALITY_VALIDATED_SHA`. Any later edit,
   head mismatch, or conflict with the base clears the binding and restarts
   this procedure. Base movement without a conflict does not.

**Held commits.** Step 5 pushes only when the push rule in **Early PR and
harvests** allows it. When a review bot is still in flight on the remote head,
keep the reviewed commit local, record `qualityReviewedSha`, and leave the three
binding fields empty. The next allowed push binds it through this procedure;
because the delta since `qualityReviewedSha` is empty, that costs one push and
no second review.

The exact head/base/tree checks in Phase 3c are the second half of this
contract; a green CI result never substitutes for them. GitHub creates the
final squash/merge/rebase commit, so this procedure binds the reviewed content
tree rather than claiming to know or validate that future commit OID.

### Validate the current quality binding

This is the only pre-merge binding check. Read the three values from ship state,
then require the local head SHA/tree and the PR head SHA to match them, require
the PR not to conflict with its base (`mergeStateStatus` is not `DIRTY`), and
require the quality gate to be explicitly empty. A PR that is only behind its
base passes. Any mismatch clears the binding and routes back through the
canonical revalidation procedure (via Phase 3a first when it conflicts).

### Confirm the validated merge result

This is the only clean-merge confirmation. Require the PR's final `headRefOid`
to equal `qualityValidatedSha`, resolve `mergeCommit.oid`, read that commit's
tree through the GitHub API, and require it to equal `qualityValidatedTree`.
Only then may state become `done-clean`. A head mismatch is
`merged-unvalidated-head`; a tree mismatch is `merged-unvalidated-tree`.

---

## Early PR and harvests (run by `/quality` and `/test`)

CI takes minutes and Greptile takes 15–25 minutes per push. When the PR opens
only at `/ship`, `/quality` and `/test` finish first and the first real signal
arrives after them, so every problem the bots find costs a full extra ship
iteration. The early PR moves that first round in front of `/ship`:
`/quality` opens the PR when it starts, CI and the bots run while quality
works, and each later phase reads their results and acts on them. `/ship` then
starts with one round already done and usually only closes the PR out.

The timeline for an ordinary lane:

| Point | Action | Push? |
| --- | --- | --- |
| `/quality` starts | **Open**: checkpoint commit, push, open the PR | yes — starts round 1 |
| `/quality` finishes its review | **Harvest** round 1, fix what it found, commit | only under the push rule |
| `/test` finishes | **Harvest** again (round 1 leftovers or round 2), fix, commit | only under the push rule |
| `/ship` | Poll → fix → merge, with the rounds above already done | per Phase 3b |

### Open (first step of `/quality`)

1. Refuse to run on `main`. Resolve the mode and base exactly as Phase 0.1
   does (`merge` + `main`, or `stack` + the validated direct parent). Commit
   the lane's own uncommitted work as `wip: checkpoint before quality`. If
   uncommitted changes do not belong to this lane, skip the early PR and say
   so; the lane still gets its PR in `/ship` Phase 0.
2. `git push -u origin "$CURRENT_BRANCH"`.
3. If no PR exists, open one with the **Discovery protocol** (DAEX CLI first,
   `gh` fallback) against `main`, or against the resolved direct parent in stack
   mode. Open it **ready for review, not as a draft** — review bots can skip
   drafts, and a skipped round 1 defeats the purpose. Write the PR text as a
   Brief. Its Evidence part lists what you already checked and names the
   checks still to run (`/quality`, `/test`); those phases replace that line
   with their results.
4. Post the Phase 4 pings only for a >250-file diff.
5. Write the state file. The checkpoint was not reviewed, so it binds nothing.
   - **No state file yet:** write `status: "prepping"`, `mode`, `baseBranch`,
     `prNumber`, `lastPushSha`, `lastPushAt`, `iteration: 0`,
     `localAhead: false`, empty
     `qualityReviewedSha`, and all three binding fields empty. In stack mode
     also write the `stackBinding` identity fields (stack number, size,
     position, expected parent branch) from `gh stack view --json`.
   - **A state file exists** (for example, `/quality` runs again on a lane that
     `/ship` already started): keep its `status`, `iteration`,
     `addressedCommentIds`, and `harvests`. Always update `localAhead`. Only
     when this step pushed, also update `lastPushSha` and `lastPushAt` and
     clear the three binding fields; without a push, the grace window keeps
     counting from the last real push.

Do not wait for anything. Start the quality review immediately.

### Harvest (end of `/quality`, end of `/test`)

One run of `node scripts/ship-poll.mjs --pr <n>` (the Phase 1 poll), then act
on whatever has finished. Do not wait for anything still running.

Fixing here on a partial signal is allowed. Fix discipline §1 forbids
*pushing* on a partial signal, and the push rule below still enforces that.
Harvest fixes stay local until every signal on the remote head is terminal.

- **Finished CI jobs** give their failures now, even while other jobs run. A
  finished job is final for that head.
- **Posted bot reviews and comments** are final for that head. A bot still in
  flight is recorded under `pendingReviewBots` and read at the next harvest.
  Read them from the open review threads (Phase 1.2's `daex prs comments`
  query), not only from comments newer than the last push, and do not carry a
  bot's "rate limited" status over to a later harvest (failure mode 8).
- **Drop what the phase already fixed.** For each comment, check the current
  working tree: if the requested change is present or the line is gone, record
  the id in `addressedCommentIds` as stale and move on. Most round-1 comments
  on a pre-quality head land here.
- **Treat each remaining comment as a quality finding.** Verify it against the
  real code (quality synthesis step 4), then fix it or reject it. Never trust a
  bot finding as fact. Record every handled id.
- **A request for a test is not a reason for a test.** When a bot or a
  reviewer asks for "tests for this", ask the critical-path question in
  **Writing tests** (`AGENTS.md`). If it fails, reply in one line ("No test:
  <reason>; validated by <how>.") and resolve the thread.
- **Rerun each CI failure locally** with only the failing file (Fix
  discipline §2). The phase's own edits often fixed it already. Fix the real
  failures that remain. At the `/quality` harvest, route a failure whose cause
  is the test itself into the `/test` input list instead of fixing it there.
- Record the harvest in `harvests` in the state file: point, head SHA, failed
  jobs, comment counts, pending bots.

### Push rule

A push cancels and restarts an in-flight Greptile review. So, after a harvest:

- **Push** when both of these hold:
  - at least 12 minutes have passed since `lastPushAt` (the bot grace window —
    earlier, a bot that has not started yet looks idle). An older state file
    without `lastPushAt` uses the time GitHub recorded for the push of
    `lastPushSha` (the earliest check run on that head), and falls back to its
    committer date; and
  - every CI job and every bot with start evidence on the remote head is
    terminal.

  The push starts the next round, which then runs during the next phase.
  Update `lastPushSha` and `lastPushAt`, set `localAhead: false`, and add the
  harvest entry.
- **Hold** otherwise. Commit locally, set `localAhead: true`, and continue to
  the next phase. The next harvest or `/ship` pushes the held commits together
  with its own fixes, in one push.
- Before any push — a fix, a rebase, held commits, or a rerun of a flaky job
  that ends in a rebase — run the poll again and act on everything it reports.
  A push made from a CI-only check carries open review work past the loop.
- Before any push, run **Commit-bound quality revalidation**. It reviews the
  delta since `qualityReviewedSha`. At the end of `/quality` that delta is
  usually empty, so this is only the bind and the push; a fix that the review
  cap left outside the reviewed range is reviewed here first. At the end of
  `/test` it reviews only what `/test` changed.

### What `/ship` inherits

`/ship` Phase 0 finds `status: "prepping"`, an open PR, and usually a current
binding. It skips PR creation and skips revalidation when the binding matches
HEAD, the remote head, and the PR head. Held commits are fix work for Phase 2,
so the first ship push carries them together with any new fixes.

### Visual proof on the PR

When the lane changes something a person can see, the PR carries the proof
before it merges: `daex proof publish --pr <n> <artifact-id>...` with the items
the final answer cites (see the **daex-pr-workflows** skill). Post it once, near
the end; a later push does not need a new post unless the UI changed again.

---

## Phase 0 — Setup (first invocation only)

Skip this phase if `.ade/shipLane/<branch>.json` exists with `status: running`.
If it exists with `status: prepping`, the early PR is open: run only **0.6 Adopt
the early PR**. If it exists with `status: ready-stacked`, revalidate the complete binding
first. When it still holds, print the persisted coordinator handoff and exit
without a poll, wake, push, rebase, merge, or branch deletion. When it does not,
the binding is stale: external movement exits `stack-coordinator-sync-required`,
and this lane's own newer head re-enters the loop at Phase 1 with `status`
back to `running`.

### 0.1 Detect current state

```bash
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD)
[ "$CURRENT_BRANCH" = "main" ] && { echo "refusing to ship main"; exit 1; }

gh pr view --json number,state,headRefOid,baseRefName 2>/dev/null
```

Set `SHIP_MODE=merge` and `SHIP_BASE_BRANCH=main` for ordinary `/ship`. With
`--stack-ready`, set `SHIP_MODE=stack`, resolve and validate the direct
parent as described above, and set `SHIP_BASE_BRANCH` to it. If an existing PR
is present, its `baseRefName` must equal the resolved base. Export
`ADE_REVIEW_BASE_REF="$SHIP_BASE_BRANCH"` so baseline `/quality` and `/test`
review only the incremental stack entry.

In ordinary mode, if a PR exists for the current branch, skip to 0.4 (bot
pings) with `prNumber` captured. Stack mode follows the branch below.

**Stack-mode branch:** stack mode owns its own layer branch and its own PR, and
nothing else. It runs 0.2–0.4 like any other lane:

- **PR exists.** Require its `baseRefName` to equal the resolved direct parent.
  A mismatch is `stack-coordinator-sync-required` — retargeting a base is the
  coordinator's call, not the lane's. Otherwise capture `prNumber` and continue
  to 0.4.
- **No PR exists.** Checkpoint, run the canonical Commit-bound quality
  revalidation against the direct parent, `git push -u origin "$CURRENT_BRANCH"`,
  and create the PR against `$SHIP_BASE_BRANCH`. If the parent branch is missing
  on `origin`, or PR creation fails on auth or an unusable base ref, exit
  `blocked` with `stack-coordinator-pr-required`.
- **Dirty working tree.** Changes that belong to this layer are committed like
  any other lane. Unrelated changes still exit `blocked` with
  `dirty-working-tree`.

Write the initial stack state including the `stackBinding` (stack number, size,
position, and expected parent from `gh stack view --json`), then continue to
Phase 1. The lane still never rebases, restacks, submits, retargets a base, or
merges: pushing its own layer branch is the lane's job, and every `gh stack`
command is the coordinator's.

### 0.2 Pre-push expectation (no existing PR)

Ship is a **pure merge loop** — it does not replace the baseline `/quality`,
`/test`, or `/finalize` runs. Those are separate steps in the dev loop
(`/context → work → /quality → /test → /ship`) that the author runs *before*
reaching ship. Ship assumes the lane is already reviewed, tested, and
(optionally) finalized; its only quality work is revalidation after a ship-loop
mutation so the result stays bound to the exact reviewed head and content tree.

Preconditions here:

- `git status` must be clean of foreign changes. If uncommitted changes belong
  to this lane, commit them with `ship: checkpoint before ship`. If they're
  unrelated, exit `blocked` with `exitReason: "dirty-working-tree"`.
- The lane must have completed `/quality` and `/test`. Read the final quality
  result and its `qualityReviewedSha` from the state file, the current
  conversation, or the lane handoff. A non-empty gate, a
  missing result, or an ambiguous placeholder row blocks ship; set
  `exitReason: "quality-gate-nonempty"` or `"quality-result-missing"` rather
  than assuming unknown means clean. Ship does not replace either baseline
  skill run.
- The quality result must be bound to the exact PR head, base, and content tree
  that will merge by the
  canonical Commit-bound quality revalidation procedure above. Do not infer a
  binding from a green gate summary that predates the commit.

### 0.3 Commit + push + create PR

Create the checkpoint commit first:

```bash
git add -A
git diff --cached --quiet || git commit -m "ship: prepare lane for review"
```

Fetch the selected origin base, bind it, and set `QUALITY_DIFF_BASE` to the
feature merge-base before running the canonical Commit-bound quality
revalidation procedure. `QUALITY_DIFF_BASE` scopes the narrow tests to every
committed feature file. The review itself covers only the delta since
`qualityReviewedSha`, which is usually just the `/test` changes:

```bash
git fetch origin "$SHIP_BASE_BRANCH"
QUALITY_VALIDATED_BASE_SHA=$(git rev-parse "origin/$SHIP_BASE_BRANCH")
QUALITY_DIFF_BASE=$(git merge-base HEAD "$QUALITY_VALIDATED_BASE_SHA")
QUALITY_COMMIT_MESSAGE="ship: apply initial quality revalidation"
# Push command for canonical step 5:
git push -u origin "$CURRENT_BRANCH"
```

If anything changes after the clean pass, discard all three binding values and
revalidate again.

**PR creation: prefer the DAEX CLI.** Opening the PR via `daex` registers it in DAEX's PR tracking (lane ↔ PR link, check/comment inventory, review-thread state). `gh pr create` is the fallback, not the default. Falling back too eagerly defeats the purpose — do it only after you've genuinely confirmed the DAEX path is broken.

**PR text (both creation paths — never rely on `--fill` alone).** Write the text as a Brief, per the AGENTS.md "Pull requests" section and the **daex-pr-workflows** skill:

1. **Why** — the problem, one or two plain sentences.
2. **What changed** — what is different for the person who uses it, and what deliberately did not move.
3. **Evidence** — how you checked it and what you saw: the exact focused tests/typechecks and their counts (mirror the quality/test summaries), and the checks in the running app.
4. **Not checked** — what you could not check, or "Nothing".
5. **Choices I made** — only when you settled a trade-off alone.
6. Final line — the model and harness that did the work (e.g. `Authored with <model> via <harness>.`).

Cite proof in the text (`![caption](ade-proof://<id>)`, or a `proof-compare` block for before and after); `daex prs create` and `daex prs body` upload it into the text. Never commit evidence to the repo.

The Evidence part must be true when a person reads it. The early PR opens before `/quality` and `/test` finish, so it says so; **the phase that finishes a check replaces that line** with the result (`daex prs body <pr> --body-file <file>`). A PR never merges with a placeholder in its text.

### Discovery protocol (for the agent — not a script)

The `daex` surface evolves (`ade` is the same CLI under its old name). Don't assume flag names or output shapes from this playbook; discover them live.

1. **Find the CLI.** Try in order, and stop at the first hit:
   1. `command -v daex`, then `command -v ade` (PATH).
   2. `node <repo-root>/apps/ade-cli/dist/cli.cjs` (project-local build output — present after `apps/ade-cli && npm run build`; build it yourself if absent, since ship no longer runs `/finalize` in-loop).
   If none exist, skip to the `gh` fallback at the bottom of this section. Whichever one wins, use it everywhere this playbook says `daex` for the remainder of the run, and record the resolved path under `adeBin` in the state file.
2. **Confirm the PR subcommand exists.** `daex --help` (or `daex -h`). Look for `prs` (or whatever the current noun is — the help text is authoritative, this playbook is not).
3. **Read the exact create invocation.** `daex prs --help` then `daex prs create --help`. Note the actual required flags — expect something like `--lane <id>`, `--base <branch>`, and an output format flag (`--json`, `--text`, or global `--json`). Do not trust any specific invocation this playbook gives you; trust the help output.
4. **Resolve current branch → lane id.**
   - `daex lanes list --json` (or whatever the help shows) and filter by the field that holds the branch name (commonly `branchRef` or `branch`).
   - If the branch isn't a registered lane, open it with `daex lanes create --name <name> --existing-branch <branch>`, then re-list.
   - If import's flag names differ from what you expect, re-read the help. Don't guess.
5. **Create the PR** with the exact invocation the help documented. Read any error carefully — they mean different things:
   - **Usage error** (unknown flag, missing arg) → re-read `--help`, fix, retry. Do not fall back yet.
   - **"PR already exists for lane"** → recover the existing PR number via `daex prs list --lane <id>` (or equivalent) and skip to Phase 0.4.
   - **Auth error** (token expired, permission denied) → exit with `status: blocked`, `exitReason: "ade-auth-failed"`. Do NOT silently fall back; surface to the user.
   - **Genuine internal error, reproducible after retry** → only now fall back.
6. **Capture the PR number and links.** `daex prs create --text` prints separate GitHub URL and DAEX URL rows when available; JSON output carries the same data as `githubUrl` and `adeUrl`. If the create output is missing the DAEX URL but you have the repo and PR number, run `daex link pr <owner/repo> <number> --no-clipboard` to mint it. If you can't extract the PR number reliably, run `daex prs list --lane <id> --json` as a cross-check. If the CLI's output is opaque after reasonable effort, `gh pr view --json number -q .number` is a safe cross-check since the PR now exists on GitHub.

Only after steps 1–6 have been genuinely attempted should the fallback run:

```bash
gh pr create --base "$SHIP_BASE_BRANCH" --head "$CURRENT_BRANCH" --fill
PR_NUMBER=$(gh pr view --json number -q .number)
```

Record in the state file which path was used (`prCreatedVia: "ade" | "gh"`). If the `gh` path fired, mention it in the final summary so the user can run `daex prs link --lane <lane> --number <PR_NUMBER>` to point the lane at it.

### 0.4 Post initial bot pings

See Phase 4 rules. Do not ping GitHub Copilot or `@codex`. Add `@greptile` and `@coderabbit`
only when the diff touches more than 250 files. Stack mode uses the same rules —
a stacked layer is reviewed like any other PR, and its review feedback is the
lane's to address.

### 0.5 Write initial state

After PR creation, verify its `headRefOid` matches the quality binding. If it
differs, clear all quality binding fields and revalidate the actual PR head.

```json
{
  "branch": "<CURRENT_BRANCH>",
  "mode": "<merge | stack>",
  "baseBranch": "<main | direct parent branch>",
  "prNumber": <PR_NUMBER>,
  "iteration": 0,
  "lastPushSha": "<current HEAD sha>",
  "qualityValidatedSha": "<same full current HEAD sha after clean revalidation>",
  "qualityValidatedTree": "<HEAD tree sha after clean revalidation>",
  "qualityValidatedBaseSha": "<PR base sha recorded after push>",
  "addressedCommentIds": [],
  "status": "running",
  "startedAt": "<ISO 8601 now>",
  "lastPolledAt": null,
  "exitReason": null
}
```

Then schedule the first wake-up (see Phase 5).

### 0.6 Adopt the early PR

Runs instead of 0.1–0.5 when the state file says `status: "prepping"`.

1. Resolve the mode and base as in 0.1. Require them to equal the state's
   `mode` and `baseBranch`; a mismatch is the "reject mode/base changes" rule
   of the state file section. In stack mode, complete the `stackBinding` from
   `gh stack view --json` as the 0.1 stack-mode branch does.
2. Apply the 0.2 preconditions: clean tree, and a completed `/quality` with an
   empty gate plus a completed `/test`.
3. Require the state's `prNumber` to be open and its base to equal the resolved
   base. A closed PR clears the state; restart at 0.1. A changed base is
   `stack-coordinator-sync-required` in stack mode, and a restart at 0.1 in
   merge mode.
4. If the three binding fields match local HEAD, the remote head, the PR head,
   and the PR base, keep them. Do not review again. If they do not match and
   nothing is held, clear them; the next push or Phase 3c revalidates the
   delta.
5. If HEAD is ahead of the remote head (held commits), leave them unpushed. Set
   `localAhead: true`; Phase 2 treats them as fix work, so the first Phase 3b
   push carries them with the fixes from the current round.
6. Set `status: "running"` and go straight to Phase 1. The state already holds
   `addressedCommentIds` and the harvest history, so the poll does not
   resurface handled comments.

---

## Phase 1 — Poll

Runs on every wake-up, and before every push. The poll is one command:

```bash
node scripts/ship-poll.mjs --pr "$PR_NUMBER"          # JSON summary (1.3)
node scripts/ship-poll.mjs --pr "$PR_NUMBER" --text   # the same, readable
```

It reads every surface on each run: CI, review-bot checks, every open review
thread whatever its age, findings that bots put in a review body instead of a
thread (CodeRabbit's "Outside diff range comments"), new comments since the
last push, bot notices (a bot that could not run, or has no reviews left this
hour), base movement, and held local commits. Its `next` field is the Phase 2
route: `wait`, `fix`, `rebase`, `resolve-threads`, `merge`, `merged`.

Do not hand-write a poll, and do not act on part of one. A poll that read CI
and a time-filtered comment list is how this loop missed a CodeRabbit review
that landed while CI ran, and a review-body finding that no thread query
returns. Sections 1.1 and 1.2 describe what the script reads; use them by hand
only when the script cannot run, and then run all of them.

This is a one-shot poll. Do not use `gh pr checks --watch`, shell `while` loops, repeated sleeps, or minute-by-minute status checks. If CI/review is still pending, return `ciRunning: true` or `reviewBotsRunning: true` respectively, then let Phase 5 schedule the next wake.

**Wait for both CI and review bots before iterating.** The poll must treat these as two independent signals and only report "ready to fix" when **both** are terminal:

- **CI terminal** = every required check has a final conclusion (`success`, `failure`, `cancelled`, `skipped`, `neutral`). If any required check is still `QUEUED` or `IN_PROGRESS`, CI is not terminal.
- **Review bots terminal** = every bot that started for the current head has
  either posted its review or has a settled status check. A bot has started only
  when there is positive current-head evidence: a queued/pending/in-progress
  check, a review, a trigger acknowledgement, or a bot comment. Give expected
  bots one full 12-minute post-push grace window to produce that evidence. After
  the grace window, zero evidence across the available DAEX and GitHub surfaces
  means `inactive` / `not-triggered`, which is terminal-neutral and must not
  block the loop. Expected integrations for this repo include **Greptile** and
  **CodeRabbit**, but configuration can disable or skip either one. GitHub
  Copilot is neither pinged nor expected, so its events never gate the loop.

If either signal is still in flight, return "still waiting" and let Phase 5 reschedule. **Do not push a fix on a partial signal.**

When a CLI has no native scheduler but can run shell commands, the best fallback is one shell sleep followed by one bounded check. For example:

```bash
sleep 720 && gh pr checks 185 && gh run list --branch ade/cli-prs-fixes-747d7096 --limit 5
```

The shell can sleep without spending model tokens. The agent resumes reasoning only when that command returns.

### 1.1 PR and CI state

```bash
gh pr view "$PR_NUMBER" --json state,mergeable,mergeStateStatus,headRefOid,baseRefOid,isDraft
gh pr checks "$PR_NUMBER" --watch=false --json name,state,conclusion,link
```

If any check's `state` is `IN_PROGRESS` or `QUEUED`, note CI as still running.

### 1.2 Fetch new comments since last push

Use the commit timestamp of `lastPushSha` as the `since` filter (ISO 8601). Fall back to the state file's `lastPolledAt` if the commit isn't locally available.

**Normalize to UTC `Z` form before passing to jq.** `git show --format=%cI` returns local-tz strings like `2026-04-25T04:52:10-04:00`, while GitHub's `created_at` is UTC `2026-04-25T08:52:10Z`. jq's `>` is a string compare, not a date compare — `04:52:10-04:00` < `08:52:10Z` lexicographically, so a local-tz `SINCE` returns every old comment as "new" and triggers duplicate review-fix work on the next iteration. Always convert first:

```bash
SINCE_RAW=$(git show -s --format=%cI "$LAST_PUSH_SHA" 2>/dev/null)
SINCE=$(python3 -c "import sys,datetime; print(datetime.datetime.fromisoformat(sys.argv[1]).astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'))" "$SINCE_RAW")
# SINCE now looks like 2026-04-25T08:52:10Z

gh api "repos/{owner}/{repo}/pulls/$PR_NUMBER/comments" \
  --paginate -q "[.[] | select(.created_at > \"$SINCE\")]"

gh api "repos/{owner}/{repo}/issues/$PR_NUMBER/comments" \
  --paginate -q "[.[] | select(.created_at > \"$SINCE\")]"

gh api "repos/{owner}/{repo}/pulls/$PR_NUMBER/reviews" \
  --paginate -q "[.[] | select(.submitted_at != null and .submitted_at > \"$SINCE\")]"
```

Filter out any comment whose `id` is in `addressedCommentIds`.

**Then read every open review thread, whatever its age.** The `SINCE` filter
only finds what is new. A review that lands while you wait on CI is older than
the next push (a docs fix, a rebase), so the next poll's `SINCE` drops it as
old — and nothing answers it. Every poll also lists the unresolved threads:

```bash
daex prs comments "$PR_NUMBER" --text      # "open" rows are unresolved threads
# gh fallback:
gh api graphql -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved isOutdated comments(first:1){nodes{databaseId author{login} path body}}}}}}}' \
  -F o="$OWNER" -F r="$REPO" -F n="$PR_NUMBER" \
  -q '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)'
```

An unresolved thread whose first comment id is not in `addressedCommentIds`
is fix work, even when the code it points at moved ("outdated" is not
"answered"). It goes to Phase 3b: fix it, or reply with the reason it is
rejected, then resolve the thread. A thread whose id is already in
`addressedCommentIds` but is still open was fixed and never answered: reply
with the fix commit (and the test that pins it, if one exists), then resolve
it.

**Then read the bots' review bodies.** A finding on a line outside the diff
cannot be an inline comment, so CodeRabbit lists it in the review body under
"Outside diff range comments", with a `cr-comment:v1:<id>` marker. No thread
query returns it. Each one is fix work until its key is in
`addressedReviewFindings`. Read bot notices too: Cursor Bugbot's "couldn't run
– usage limit reached" means it reviewed nothing, and Devin's "flag not posted
on this PR" means a finding exists only in the Devin app. Name both in the
summary instead of reporting the bot as clean.

### 1.3 Return structured summary

`scripts/ship-poll.mjs` prints this summary:

```json
{
  "next": "fix",
  "headSha": "<current PR head sha>",
  "baseBranch": "<SHIP_BASE_BRANCH>",
  "merged": false,
  "behindBase": false,
  "conflicting": false,
  "ciRunning": [],
  "ciFailed": [
    { "name": "test-desktop (3)", "link": "https://github.com/.../runs/123" }
  ],
  "reviewBotsRunning": false,
  "pendingReviewBots": [],
  "openThreads": [
    { "threadId": "PRRT_…", "commentId": 4186812976, "author": "coderabbitai",
      "path": "apps/desktop/src/main/services/x.ts", "outdated": false, "addressed": false }
  ],
  "reviewFindings": [
    { "key": "cr:f1685e92a4e564f3b6f98c88", "author": "coderabbitai[bot]",
      "path": "apps/desktop/src/main/services/search/searchService.ts", "line": 948,
      "title": "Invalidate the PR summary cache when a PR changes during a pass." }
  ],
  "newComments": [
    { "id": 987700, "author": "human-reviewer", "type": "issue", "body": "Consider guarding against null here." }
  ],
  "botNotices": [
    { "bot": "cursor[bot]", "notice": "Bugbot couldn't run - usage limit reached" }
  ],
  "localAhead": false
}
```

`localAhead` is `true` when local HEAD has commits that the remote branch does
not (`git rev-list --count "origin/$CURRENT_BRANCH"..HEAD` is non-zero).

`reviewBotsRunning` is `true` whenever `pendingReviewBots` is non-empty. CI is
running while `ciRunning` lists any check. It also lists each Actions run on
the head commit that is not completed: a run GitHub queued behind a full runner
queue has no checks yet, so `gh pr checks` alone reads it as done.
Populate `pendingReviewBots` only for bots with explicit current-head in-flight
evidence. Populate `inactiveReviewBots` when the 12-minute grace window has
elapsed and every available surface has zero evidence for that bot. Do not infer
that a bot is running merely because it is usually expected in this repository.

`conflicting` (`mergeStateStatus` is `DIRTY`) is the only poll field that sends
the loop to Phase 3a. `behindBase` is informational: it is true when the base has
moved past the branch (`BEHIND`, `DIRTY`, or a non-ancestor base), which is the
normal state while other PRs land, and it never triggers a rebase on its own. When resuming an older ordinary-mode state file only, map its legacy
`behindMain` value to `behindBase`; never emit both fields, and never use the
legacy field for stack state.

---

## Phase 2 — Decide

Pure logic on the poll summary:

| Condition | Action |
| --- | --- |
| `mode == "stack"` (evaluate before every ordinary row) | If externally merged, report `stack-coordinator-merged` without running merge confirmation/deletion. If the parent, base, or head moved outside this lane, clear this and upstack bindings and exit `stack-coordinator-sync-required`. If CI or review is still in flight, schedule the next wake. If both signals are terminal and fix work exists on this layer, go to **Phase 3b** and fix it. If terminal-green with nothing outstanding, go to **3c.0** only. Never enter 3a, 3c.1–3c.5, or 3d. |
| `merged == true` | Run **Confirm the validated merge result**; exit `done-clean` only when it succeeds. |
| `conflicting == true` | In ordinary mode, go to Phase 3a (rebase), apply the rebase budget rebate, then schedule/poll according to Phase 5. In stack mode this is external movement and the stack row above already routed it to `stack-coordinator-sync-required`. A PR that is only behind its base (`behindBase` without `conflicting`) does not come here; it continues down this table. |
| `ciRunning == true` OR `reviewBotsRunning == true` | Do NOT iterate on a partial signal. Go to Phase 5 (schedule next wake). This applies even if the other signal already shows failures/comments — pushing a fix now means the next CI+review cycle races the fix and you likely re-push for the other half. |
| `ciFailed` empty, `newComments` empty, `localAhead == false`, `ciRunning == false`, `reviewBotsRunning == false` | Go to **Phase 3c**. Done-clean does not mean "stop and leave for human" — it means everything is green, and the lane should land on `main`. |
| Otherwise (both signals terminal, fix work exists) | Go to Phase 3b (fix). Fix CI failures and review comments **in the same iteration / same push**. Held commits (`localAhead == true`) are fix work: when nothing else needs fixing, 3b still runs to push them. A 3b pass that only pushes held commits does not increment `iteration`. |

---

## Phase 3a — Rebase / merge

**Coordinator-only in stack mode:** if `SHIP_MODE=stack`, do not execute any
command in this phase. Clear the current and upstack bindings, set `status: "blocked"` and
`exitReason: "stack-coordinator-sync-required"`, and tell the coordinator to
inspect `gh stack view --json` then use the appropriate non-interactive
`gh stack sync --remote origin` or `gh stack rebase --upstack --remote origin`,
followed by `gh stack submit --auto --remote origin`. The lane never rebases its
own layer branch and never mutates another layer. It does push its own branch in
Phase 0 and Phase 3b — fast-forward pushes of its own commits only, never a
force push and never a restack.

```bash
git fetch origin
git rebase "origin/$SHIP_BASE_BRANCH"
```

**On conflict:** the lead resolves using full repo context. The agent has the codebase; it reads both sides of each conflict and produces a merged result. If the conflict spans many files or touches shared contracts (IPC types, DB schema, sync payloads), the lead spawns a **conflict-resolver sub-agent** with:

- The conflicted file list
- The two divergent diffs per file (`git diff :1:<path> :2:<path>` base→ours, `git diff :1:<path> :3:<path>` base→theirs)
- The branch's feature context (`git log "origin/$SHIP_BASE_BRANCH"..HEAD --oneline`)
- Explicit instruction to preserve both sides' intent rather than picking one

If rebase becomes unrecoverable (agent's own judgment):

```bash
git rebase --abort
git merge "origin/$SHIP_BASE_BRANCH"
```

Resolve merge conflicts the same way. If the merge is **still** unrecoverable, exit `blocked` with `exitReason: "conflict-unrecoverable"` and post a PR comment flagging a human, listing the files involved.

### Post-resolution validation

The rebase or merge invalidates the old quality binding. Run the canonical
Commit-bound quality revalidation procedure with `ORIG_HEAD` as
`QUALITY_DIFF_BASE`, the post-rebase commit message, and
`git push --force-with-lease` as the push command. Use its `CHANGED` union for
the scoped checks below:

```bash
# Run colocated test files that exist
for f in $(echo "$CHANGED" | grep -E '\.(ts|tsx)$'); do
  case "$f" in
    *.test.ts|*.test.tsx) echo "$f" ;;
    *.tsx)
      TEST="${f%.tsx}.test.tsx"
      [ -f "$TEST" ] && echo "$TEST"
      ;;
    *.ts)
      TEST="${f%.ts}.test.ts"
      [ -f "$TEST" ] && echo "$TEST"
      ;;
  esac
done | sort -u | xargs -r -n1 sh -c '
  TEST_FILE=${1#apps/desktop/}
  cd apps/desktop && npx vitest run "$TEST_FILE"
' sh

# If typescript touched, typecheck the package
echo "$CHANGED" | grep -q "^apps/desktop/" && (cd apps/desktop && npx tsc --noEmit -p .)
echo "$CHANGED" | grep -q "^apps/ade-cli/" && (cd apps/ade-cli && npm run typecheck)
```

Use `QUALITY_COMMIT_MESSAGE="ship: apply post-rebase quality revalidation"`.

Before bookkeeping, apply the **rebase budget rebate**:

```json
{
  "iteration": "max(0, previous iteration - 2)"
}
```

Post bot pings (Phase 4), update state (Phase 5), and schedule the next wake. Do not immediately repoll after a rebase push; let CI and review bots run while the agent is asleep.

---

## Phase 3b — Fix

**Stack mode runs this phase.** Fixing red CI and verified review findings on
its own layer is the lane's job, not the coordinator's, and a failing check is
not by itself a handoff. The scope rules:

- Edit only files inside this layer's diff against its direct parent.
- If the real fix belongs in a *lower* layer, do not reach into it. Exit
  `blocked` with `stack-coordinator-fix-required`, naming the owning layer, the
  file, and the evidence.
- Commit and push this layer branch only — no rebase, no force push, no
  `gh stack` command, no base change.
- Run the canonical Commit-bound quality revalidation with the direct parent as
  the base, so the new binding is bound to the head you just pushed.
- Clear any `ready-stacked` claim on push. The layer is `running` again until
  the new head proves clean.

### 3b.1 Parse failed CI

For each failed check:

```bash
RUN_ID=$(gh run list --branch "$CURRENT_BRANCH" --limit 1 --json databaseId -q '.[0].databaseId')
gh run view "$RUN_ID" --log-failed
```

Extract:

- Failing test file paths (grep for `FAIL` in vitest output, `error` in tsc/eslint output)
- Exact error snippets (stack trace + surrounding lines)
- Which shard (e.g., `test-desktop (3)` → failing files only ran on shard 3)

Only investigate and rerun the failing target. If a shard fails because of one file, rerun that file, not the whole shard. If a typecheck/lint/build job fails, rerun that exact package-level command only after fixing the reported files.

### 3b.2 Review-comment hygiene

Before dispatching review fixes:

- Group comments by normalized finding: same file, nearby line, same author, and materially same body. Treat repeats as one issue.
- Drop stale comments whose line no longer exists or whose requested change is already present in the current diff.
- If a review thread can be resolved with the available GitHub/DAEX tooling, resolve it as soon as the fix is present or the comment is stale/duplicate.
- Add every handled, stale, or duplicate comment id to `addressedCommentIds` so future iterations do not keep revisiting it.

Do not linger on repeated bot feedback. Fix the underlying issue once, mark old copies handled/resolved when possible, and move on.

### 3b.3 Dispatch fix sub-agents in parallel

If both CI fixes and review-comment fixes are needed, spawn them **in parallel** (each scoped to its own minimum input):

**ci-fix-agent** input:
- Failing test file paths
- Error snippets (not full logs)
- Allowed to read any source file, but MUST NOT rewrite tests unless the test is genuinely wrong
- **Must follow "Fix discipline" §2 (top of this playbook): only run the narrowest target that proves the fix.** Verify each fix with `cd <app> && npx vitest run <specific file>` (or the package-level typecheck/lint when that's the failing job). Never re-run a full shard or full suite. Never run an unrelated package's checks.
- The companion `review-fix-agent` is editing files in parallel for the same iteration; assume the combined diff will be reviewed by the lead before commit.

**review-fix-agent** input:
- List of new comments: `{id, author, body, path, line}`
- Comment filter: address **every** comment that touches code — bot bugs, bot nits, human change-requests, human style nits. A comment that asks only for a test gets a test only when it guards a critical path (**Writing tests** in `AGENTS.md`); otherwise reply "No test: <reason>; validated by <how>." and resolve it. Skip only:
  - Pure questions with no change requested
  - Praise
  - Comments whose referenced line no longer exists in the current diff
  - IDs already in `addressedCommentIds`
- Repeated comments for the same already-fixed issue
- Record every comment id it addressed, resolved, or dismissed as stale/duplicate (for the lead to merge into state)
- **Must follow "Fix discipline" §2: after editing, only run the colocated `*.test.ts(x)` neighbor of files it touched, plus the smallest package-level typecheck/lint when the touched surface needs it.** Never run a full suite or shard. If a review fix touches the same file `ci-fix-agent` is editing, the lead resolves the conflict at commit time — do not coordinate edits live.

Both agents edit files directly. They do not commit; only the lead commits.

### 3b.4 Lead verification + commit

```bash
git status
git diff --stat
```

The lead reviews the combined diff. If anything is surprising (unrelated files touched, enormous diffs), the lead can revert specific hunks with `git checkout -- <file>` before committing.

The old quality binding is now invalid. Run the canonical Commit-bound quality
revalidation procedure on the final combined tree. This is revalidation of the
ship-loop delta, not permission to skip the original full `/quality` run.

Re-run only the narrow checks that matter:

- For CI fixes, rerun the failing test file(s) or exact failing check target.
- For review-only fixes, rerun colocated/directly affected tests when they exist; otherwise run the smallest package typecheck/lint that covers the touched surface.
- Do not run the full desktop or CLI suite inside the loop.

Commit with a message that lists what was addressed:

```bash
QUALITY_COMMIT_MESSAGE="ship: iteration $N — fix $CI_JOBS, address #$COMMENT_IDS"
```

Post bot pings (Phase 4), update state (Phase 5), and schedule the next wake. Do not restart Phase 1 immediately after a push; give CI and review bots time to run while the agent is asleep.

---

## Phase 3c — Merge

Runs when Phase 2 routes here (everything terminal, no fix work, not behind, not already merged). The point of this playbook is "PR-to-merge", not "PR-to-green" — once green, the lane lands.

**Pre-merge check: the poll says `merge`.** Immediately before the merge, run
`node scripts/ship-poll.mjs` again — fresh, not from an earlier poll or a
remembered bot status — and merge only when `next` is `merge`. That means no
open review thread, no unhandled review-body finding, no new comment, and no
running or failed check on the head you are about to merge. Every
thread must be fixed, or answered with the reason it is rejected and then
resolved. One open thread routes back to Phase 3b; it is never "noise", never
"rate-limited", and never disclosed after the merge instead. The summary lists
each thread with its outcome (fixed in `<sha>` / rejected: `<reason>`).

Before resolving merge style, run the canonical **Validate the current quality
binding** procedure. A missing or mismatched binding means a later head or base
invalidated the result: rebase when needed, then return to quality revalidation
before merging. If the gate is non-empty or unavailable, exit
`blocked` with `quality-gate-nonempty` or `quality-result-missing`; never merge
and disclose deferred findings afterwards.

For a Windows-relevant diff, the bound head must have a terminal-green native
`windows-foundation` checks (one per matrix group, `windows-foundation (<group>)`). That job runs on a pull request only with the
`windows` label: add it (`gh pr edit <n> --add-label windows`) when you open
the PR, so the first push runs it. Added later, it takes effect on the next
push; a re-run replays the old event and its old labels, so push (an empty
commit works). Other PRs skip the job; it still runs on every push to `main`. Also require the packaged Windows job when the diff
changes packaging, native bundle contents, or release-contract inputs. Record
Computer Use evidence by capability: native screenshot/video/OS GUI control
may be explicitly unavailable on Windows while App Control and proof-file
ingestion remain supported and independently tested. Clean-host Stable/Beta
coexistence, second-account pipe denial, reboot/restart recovery,
signed/installed update proof, and real GUI captures are external host evidence;
list missing artifacts as blockers rather than claiming them from mocks.
"External" names the host, not who captures it: before listing one as missing,
run `daex machines list --projects --text` and `daex devices --text`, and when
a suitable machine is online, capture it there with `--machine` after one
`daex chat ask` for that machine. Only steps that need a person's hands (a
keypress no DAEX surface can make, a permission or password prompt, a
clean-host install) stay with the owner, as a short concrete list.
Cumulative full-system scenarios are assigned to the top proof PR, and a lower
layer records that assignment in `deferredProofScenarios` rather than dropping
the scenario. A scenario required at the current stack position and still
uncaptured is `blocked`, never `ready-stacked`.

### 3c.0 Finish stack-ready mode

This is the only terminal success path in stack mode, and it does not merge. It
runs after the lane has already fixed everything it owns — not instead of that
work.

Validate the full `stackBinding`: stack number, size, position, expected parent
branch, parent SHA, PR head SHA, content-tree SHA, test-evidence SHA, proof
links, deferrals, and passed quality/test status. Every required CI check and
every review bot with current-head evidence must be terminal, with no failing
required check and no unaddressed actionable comment.

Proof is the part that cannot be waived:

- Every scenario in `requiredProofScenarioIds` needs a proof link whose
  `evidenceSha` equals `validatedHeadSha`. A link bound to an older head is
  missing proof, not partial proof.
- A scenario is deferred only by an entry in `deferredProofScenarios` naming an
  `assignedToPosition` higher than this layer's and an `assignedToBranch` that
  exists in this stack. The top layer (`position == stackSize`) defers nothing.
- A scenario that is neither currently linked nor validly deferred is missing.
  Set `status: "blocked"`, list the scenario ids, and stop. `ready-stacked`
  cannot be recorded while a mandatory scenario is known-missing, with or
  without a caveat in the summary.
- Clean-host Stable/Beta coexistence, second-account pipe denial,
  reboot/restart recovery, signed installed-update proof, and real GUI captures
  are external host evidence. Each is proven by a captured artifact or it is
  missing; a passing simulated or mocked test never satisfies one.

Only when all of that holds, set `status: "ready-stacked"`, retain the state
file, print the full binding, and hand off to the coordinator. Do not execute
3c.1–3c.5 or Phase 3d. Later external movement of this branch, its parent, its
head, or a lower layer invalidates this and every higher binding and exits
`stack-coordinator-sync-required`; the lane does not rebase.

### 3c.1 Resolve repo merge style

```bash
gh api repos/{owner}/{repo} -q '{squash: .allow_squash_merge, merge: .allow_merge_commit, rebase: .allow_rebase_merge}'
```

Prefer the dominant style of the recent `main` history (look for `(#NNN)` suffixes → squash; merge-commit subjects → merge; otherwise rebase). Default to squash when ambiguous.

### 3c.2 Attempt the merge

```bash
gh pr merge "$PR_NUMBER" --squash --match-head-commit "$QUALITY_VALIDATED_SHA"
```

(Substitute `--merge` or `--rebase` per 3c.1.)

### 3c.3 Handle branch protection

If `gh pr merge` fails with `the base branch policy prohibits the merge` (typical when the repo requires a CODEOWNER review that the loop can't produce on its own, or when the ruleset requires branches to be up to date with the base and the PR is only behind), retry with admin override **only if the running user has admin rights on the repo**:

```bash
gh pr merge "$PR_NUMBER" --squash --admin --match-head-commit "$QUALITY_VALIDATED_SHA"
```

If the user is not a repo admin, do NOT use `--admin`. Exit `blocked` with
`exitReason: "merge-policy-blocked-no-authorized-path"` and post a PR comment
explaining what reviewer or admin action is needed. Do not arm persistent
auto-merge: a later push can replace the validated head while auto-merge remains
enabled, which violates the exact head/base/tree quality contract.

If the admin path is rejected too, exit with the same blocked reason. Do not
create and push a local fallback commit: that commit would bypass the reviewed
PR merge result and its CI evidence.

### 3c.4 Branch deletion

**Do NOT pass `--delete-branch` to `gh pr merge`.** That flag triggers a local `git checkout` of the base branch, which fails if `main` is checked out in another worktree (common when `/ship` runs from a per-lane worktree). Instead, delete server-side after the merge succeeds:

```bash
gh api -X DELETE "repos/{owner}/{repo}/git/refs/heads/$CURRENT_BRANCH"
```

Or simply skip deletion and rely on the repo's "Automatically delete head branches" setting if it's enabled.

### 3c.5 Confirm + finalize

Run the canonical **Confirm the validated merge result** procedure. Only when it
succeeds may the loop clear `.ade/shipLane/<branch>.json` and print the summary.
Do NOT schedule another wake-up.

---

## Phase 3d — Force-finalize (iteration 6 only)

Runs at most once per lane, only when iteration 5 has just completed and the PR is still not merged. The point of this phase is to **land** the lane — review feedback is intentionally bypassed; CI must end green.

**Hard precondition before every other check:** `SHIP_MODE` must equal `merge`.
Stack mode never enters this phase, never sets `forceFinalize`, and never
ignores review feedback. A stack lane that reaches the cap with its own layer
still red exits `blocked` with `stack-coordinator-fix-required` and the
outstanding check names and comment ids; it does not force anything. A stack
lane that reaches the cap green routes to Phase 3c.0 instead.

### 3d.1 Preconditions

- State file shows `iteration >= 5` AND `forceFinalize` is unset/false.
- `merged == false` from the latest poll.
- The previous wake's poll has BOTH signals terminal (CI conclusion known, review bots settled). If only the review-bots signal is back and CI is still running, sleep on the normal cadence and let CI settle first — force-finalize is a CI-fix pass, not a partial-signal push.

If preconditions fail (PR is merged, or this phase already ran), do not enter 3d.

### 3d.2 Snapshot review state, then ignore it

Capture every still-unaddressed `newComment.id` from the latest poll into `addressedCommentIds` in the state file. The bookkeeping is honest (we are choosing not to fix them); the next poll will not resurface them.

Do NOT spawn `review-fix-agent`. Do NOT edit code in response to review comments during this iteration.

### 3d.3 Dispatch ci-fix-agent only

Same input shape as Phase 3b.3, but with explicit constraints:

- Goal: every required check must end with conclusion `success` (or `skipped`/`neutral` if that's the historical norm for the check). No `failure`, no `cancelled`, no `timed_out`.
- Allowed fixes:
  - Production code edits to make tests pass.
  - Test edits when the production behavior is clearly correct and the test is the cause of the red signal — e.g. an outdated mock, an assertion that no longer matches an intentional UI change.
  - Lockfile re-syncs after dependency-related failures.
- Forbidden:
  - Deleting tests or whole test files.
  - Adding `.skip` / `it.skip` / `describe.skip` to side-step a failure.
  - Adding `.only` (would silently shrink coverage).
  - Disabling lint rules or relaxing tsconfig settings to clear errors.
  - Bypassing required checks via `gh pr merge --admin` without first making CI green. Admin merge is for branch-protection policy in Phase 3c, not for skipping red CI.
- Each fix is verified by re-running the narrow target (`npx vitest run <file>` / package typecheck / package lint) before reporting done.

### 3d.4 Lead commit + push

Force-finalize may bypass review comments, but it may not bypass commit-bound
quality. Run the canonical Commit-bound quality revalidation procedure with the
commit message below and a normal push:

```bash
git status
git diff --stat
QUALITY_COMMIT_MESSAGE="ship: iteration 6 (force-finalize, review skipped) — fix $CI_JOBS"
```

Run Phase 4 (a force-finalize push sends a ping only on a >250-file diff). Update state:

```json
{
  "iteration": 6,
  "forceFinalize": true,
  "lastPushSha": "<new HEAD sha>",
  "qualityValidatedSha": "<same new HEAD sha after clean revalidation>",
  "qualityValidatedTree": "<same new HEAD tree after clean revalidation>",
  "qualityValidatedBaseSha": "<same current PR base sha after clean revalidation>",
  "addressedCommentIds": [<prev>, <every still-open new-comment id>],
  "lastPolledAt": "<ISO 8601 now>",
  "status": "running"
}
```

Schedule the next wake at the normal post-push cadence (270s if CI hasn't started, otherwise 720s).

### 3d.5 Next wake — merge, do not iterate further

When the next wake polls:

- `merged == true` → run **Confirm the validated merge result**; exit `done-clean` only when it succeeds.
- `conflicting == true` → run Phase 3a (rebase) once, push, schedule next wake. Do NOT count it as a new iteration; force-finalize already ran.
- CI terminal AND green → route **immediately** through Phase 3c. Do NOT wait on review bots; review is intentionally bypassed in this phase.
- CI terminal AND any required check still failing → exit `blocked`, `exitReason: "force-finalize-ci-failed"`, post a PR comment listing the failing job names + links. Do not start a seventh iteration.
- CI still running → sleep on the normal cadence; do not act on a partial signal.

There is no second force-finalize. Iteration 6 is one shot at landing the lane.

---

## Phase 4 — Post-push bot pings

Runs after **any** push. **Never ping GitHub Copilot and never ping `@codex`** —
neither is an expected review signal for this repo, so a ping only adds noise
and a bot the loop then has to reason about. No push, initial or fix-iteration,
gets a direct review ping.

The one exception, if the PR touches more than 250 files (on any push):

```bash
FILE_COUNT=$(gh pr diff "$PR_NUMBER" --name-only | wc -l | tr -d ' ')
if [ "$FILE_COUNT" -gt 250 ]; then
  gh pr comment "$PR_NUMBER" --body "@greptile review"
  gh pr comment "$PR_NUMBER" --body "@coderabbit review"
fi
```

These are separate comments (not a single body) so each bot handler parses its own mention reliably.

On a diff of 250 files or fewer, Phase 4 posts nothing and falls straight through to Phase 5.

---

## Phase 5 — Bookkeeping + schedule next wake

### 5.1 Update state

```json
{
  "iteration": <prev + 1, after any rebase/conflict rebate>,
  "lastPushSha": "<new HEAD sha>",
  "qualityValidatedSha": "<new HEAD sha only after clean quality revalidation; otherwise null>",
  "qualityValidatedTree": "<new HEAD tree only after clean quality revalidation; otherwise null>",
  "qualityValidatedBaseSha": "<current PR base only after clean quality revalidation; otherwise null>",
  "addressedCommentIds": [<prev list>, <new ids handled this iteration>],
  "lastPolledAt": "<ISO 8601 now>",
  "status": "running"
}
```

### 5.2 Decide exit vs next wake

- `mode == "stack"` → never evaluate `forceFinalize` and never enter Phase 3d.
  When the layer is terminal-green, run Phase 3c.0: `ready-stacked` if the
  complete binding and all mandatory proof are current, `blocked` with the
  missing scenario ids otherwise. When fix work remains and `iteration < 5`,
  keep looping through Phase 3b and schedule the next wake. At `iteration >= 5`
  with the layer still red, exit `blocked` with
  `stack-coordinator-fix-required`. External movement at any point exits
  `stack-coordinator-sync-required`.
- `merged == true` → run **Confirm the validated merge result**; set `done-clean` only when it succeeds.
- `iteration >= 5` AND `forceFinalize` unset/false AND not merged → run Phase 3d (force-finalize) on the next wake's fix turn. Do not exit; the cap is not a stop sign, it's a "land it now" trigger that switches the loop into review-ignoring CI-only mode.
- `forceFinalize == true` AND CI green AND not merged → route immediately through Phase 3c. Only if Phase 3c has no authorized direct/admin path do you set `status: done-max` and leave a handoff comment.
- `forceFinalize == true` AND CI still red after the iteration-6 push → set `status: blocked`, `exitReason: "force-finalize-ci-failed"`, exit. Do not run a seventh iteration.
- Otherwise → schedule next wake.

### 5.3 Self-pace the next wake

Agent-CLI-agnostic guidance. Pick the right primitive for the harness:

- **Claude Code CLI** maps this to `ScheduleWakeup` (CLI scheduler re-invokes the command later).
- **Claude Agent SDK in DAEX Work chats** runs through the SDK `query()` stream and advances when DAEX feeds a fresh user turn into its async input pump. Background task notifications are surfaced in the stream, but they are still not a durable scheduler by themselves. In an SDK chat, either poll synchronously inside the current turn (foreground bash with one bounded `until ... ; do sleep N; done`) or stop with `status: running` written to the state file and ask the user or an external runner to re-invoke the playbook.
- **Codex in a terminal** should usually use shell `sleep ... && <one-shot checks>`.
- **Any other DAEX Work chat** has no scheduler of its own that starts a later turn. Before ending the turn while CI or review is still in flight, arm DAEX's scheduler: `daex chat scheduled-work create --in 12m --prompt "/ship"` (4m just after a push, 12m while CI or review is running, 30m when only a person is left). Pass the same `/ship` arguments this run was given. Ending the turn without that command, or without an in-turn sleep, leaves the lane idle.

Cadence (applies once you've picked a primitive):

- Just pushed, neither CI nor review has started yet → **270 seconds** (stay in prompt cache; next poll only confirms things have kicked off)
- CI running OR review bots still pending → **720 seconds** (12 min). This is the spec floor: CI shards typically finish in 3–5 min and Greptile in 5–10 min. 12 min is what lets **both** land before the next poll.
- CI terminal AND review bots terminal, now waiting on human review → **1800 seconds** (30 min; cost-efficient)
- Unknown → **720 seconds** default

**Do not re-wake at 270s after the initial push-settled poll.** 270s is only useful to confirm CI started; after that, bump to 720s so review bots can post. Re-entering every 270s before Greptile finishes is exactly how you end up pushing a CI-only fix and wasting the next review cycle.

The cadence is a hint, not a live polling budget. Prefer longer sleeps over frequent checks. Each model or CLI may expose a different way to sleep, checkpoint, or resume; use the native one when it exists. If no native scheduler exists but shell commands can run, start a shell sleep followed by one bounded poll command, then let the shell wait without model activity. If the harness has no native scheduler and is not a DAEX Work chat, write the updated state file and stop with a summary that names the next intended wake time; an external runner or human can re-invoke the playbook later. A DAEX Work chat uses `daex chat scheduled-work` instead of stopping. Do not emulate scheduling with an active model loop.

---

## Exit states

| status | meaning | next action |
| --- | --- | --- |
| `ready-stacked` | Stacked layer is green, review-terminal, quality-clean, test-clean, and every mandatory proof scenario is linked to the validated head or validly deferred to a named higher layer. The lane fixed its own layer; it never merged, rebased, retargeted a base, or ran a `gh stack` command | retain state and return the binding to the stack coordinator |
| `done-clean` | PR merged on `main` (Phase 3c succeeded, possibly after Phase 3d force-finalize) | clear state file; print summary |
| `done-max` | 5 normal iterations + 1 force-finalize iteration exhausted AND Phase 3c has no authorized direct/admin merge path | leave state file; post PR handoff comment to human |
| `blocked` | Unrecoverable conflict, missing/non-empty quality gate, API error, `force-finalize-ci-failed` (iteration 6 could not turn CI green), a missing mandatory proof scenario, or any **Stack escalation state** | leave state file; post PR comment with reason |

## Summary output (always print on exit)

```
## Ship Lane Summary

- PR: #<number> — <title>
- Branch: <branch>
- Mode/base: <merge | stack> / <base branch @ sha>
- Iterations: <0..5>
- Status: <ready-stacked | done-clean | done-max | blocked>
- Reason: <one line>

### Per-iteration log
1. pushed <sha-short> — fixed <job list>, addressed <count> comments
2. rebased onto main, pushed <sha-short>
3. ...

### Unaddressed items (if done-max / blocked)
- <comment id or CI job>: <one-line reason>
```

---

## Notes for non-Claude agent CLIs

- Replace `TeamCreate` with your native team/task spawning primitive. If none exists, run phases serially and compact aggressively between phases.
- Replace `ScheduleWakeup` with your native resume mechanism (cron, setTimeout-equivalent, agent checkpoint). If you are operating like Codex in a terminal and have no native scheduler, use shell sleep plus one-shot checks, for example `sleep 720 && gh pr checks <PR> && gh run list --branch <branch> --limit 5`.
- Everything else — `gh`, `git`, `npx vitest`, `eslint`, `tsc` — is shell, and should work identically.
- CI runs the desktop tests in **8** shards and the ade-cli tests in 2 (`.github/workflows/ci.yml`). Never run them all locally inside the loop (Fix discipline §2).
