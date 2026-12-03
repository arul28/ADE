# Paths

A Path is a reusable list of steps that DAEX enforces once a chat starts it.
"DAEX development" is one: requirements, implement, review, PR. Each step has
instructions for the agent, the skills it should use, and one or more checks.
A step opens only when the steps it needs are done, and a checkmark holds only
while the thing it checked is unchanged.

In code a Path is a `WorkPath`, so it never reads as a file path. The data
contract is `apps/desktop/src/shared/workPaths.ts`, the pure rules are
`apps/desktop/src/shared/workPathEngine.ts`, and the runtime is
`apps/desktop/src/main/services/workPaths/`.

## Where Paths come from

DAEX lists every Path it finds, in this order (the first with an ID wins):

1. **Project:** `<project data folder>/paths/<id>/path.yml`, shared with the
   repo. The data folder is `.daex/` (or `.ade/` in a project that commits its
   `.ade/` files).
2. **Personal:** `~/.daex/paths/<id>/path.yml` on this machine.
3. **Marketplace:** Paths installed from Settings › Marketplace and enabled
   for this project or for all projects.
4. **Bundled:** Paths that ship with DAEX.

A Path is a folder. `path.yml` is the definition; the folder may also hold
scripts and a PR template.

## The definition

```yaml
schemaVersion: 1
id: release-readiness
name: Release readiness
description: Ship a desktop release with green checks, notes and a sign-off.
steps:
  - id: confirm-pr
    title: Confirm development PR
    needs:
      - path: daex-development
        step: finalize-pr
    checks:
      - id: pr-green
        title: Required PR checks pass
        type: pr-checks
        covers: [code]

  - id: notes
    title: Draft release notes
    instructions: Write the changelog entry for this release.
    skills: [release-notes]
    checks:
      - id: changelog
        title: Generate the changelog entry
        type: skill
        skill: release-notes
        covers: [code]

  - id: smoke
    title: Run packaged smoke check
    checks:
      - id: smoke-test
        title: Packaged launch smoke test
        type: script
        run: sh "$DAEX_PATH_DIR/scripts/smoke.sh"
        covers: [code]
      - id: launch-proof
        title: Attach launch proof
        type: proof
        minProof: 1
        covers: [proof]

  - id: sign-off
    title: Sign off for release
    prTemplate: pr-template.md
    checks:
      - id: owner
        title: Release owner approval
        type: approval
        covers: [code, proof]
      - id: docs
        title: Docs updated
        type: agent
        optional: true
```

- `path.yml` is at most 1 MiB, and may not use YAML aliases or repeat a key.
- `id` uses letters, numbers, dots, underscores or hyphens. A Marketplace
  Path's ID must match its catalog ID.
- Steps run in order. A step with no `needs` needs the step before it.
  `needs: []` needs nothing, so the step can start right away. A need can name
  a step in another Path (see Cross-run needs).
- Every step has at least one check. `instructions`, `skills` and
  `prTemplate` (a file in the Path's folder) are optional.
- A loop of needs is refused when the Path is read.

## Checks

| Type | Done when | Who moves it |
| --- | --- | --- |
| `agent` | The agent reports it passed. A note is optional. | The agent |
| `approval` | A person approves it in DAEX. An agent can never pass it. | A person |
| `script` | DAEX runs `run` through a POSIX shell in the lane's worktree and it exits with 0. `$DAEX_PATH_DIR` is the Path's folder, so a script that ships with the Path runs as `sh "$DAEX_PATH_DIR/scripts/smoke.sh"`. On Windows the shell is Git Bash; without it the check is blocked and says so. A script runs outside the run's write queue, so other checks and approvals are not held up, and cancelling the run stops it. The check is also blocked when the Path's folder is gone (the Path was uninstalled or rolled back). | DAEX |
| `skill` | The named skill ran. A skill that is not installed blocks the check. | The agent |
| `proof` | At least `minProof` proof items (default 1) are attached to the chat. | DAEX |
| `pr-checks` | The lane PR's required checks pass for the lane's current HEAD. An explicit recheck reads the PR's checks for that HEAD once. Other reads make no GitHub request and reuse the result recorded for the same HEAD. With no PR the check is blocked. | DAEX |

A step is done when every check is passed or waived. An `optional: true`
check may also be marked "not applicable", with a reason; for an `approval`
check only a person can do that. A check that cannot
run here (a missing skill, no PR yet) is blocked and says exactly why; it is
never skipped quietly.

`approve`, `send back` and `waive` come only from a person in the desktop app,
and so does marking an approval not applicable.
The runtime refuses them from any agent by action policy, not by trust.

## Stale checkmarks

Each result remembers what the things in its `covers` looked like when it was
recorded:

- `code`: the lane worktree's HEAD plus its uncommitted changes.
- `scope`, `design`: the run's saved scope or design document.
- `proof`: the proof attached to the chat.

When one of them changes, the check shows "Needs recheck" with what changed
("Code changed"), its step goes stale, and every step that depends on it
locks again. DAEX sends the agent one message about it ("Needs recheck: Code
changed"), once per time the step goes stale. A new passing result clears it.

A changed file larger than 16 MiB makes the code fingerprint unavailable: the
checks that cover `code` show as blocked, with that reason, until the file is
smaller, committed or ignored. A check with no `covers` never
goes stale. Old results stay in the run's history; nothing is deleted.

## Cross-run needs

`needs: [{ path: <other id>, step: <step id> }]` waits on a step of another
Path's run. When you start the Path you choose which run that is: an existing
run on the same chat or lane, or one you start. In v1 a binding can only name
a run on the same machine and project. A loop through bindings is refused at
start, with a message that names the loop.

## Several runs

A chat can run several Paths, and the same Path twice. Each run has its own
results. A run keeps the definition it started with (and its digest), so
editing or updating a Path changes new runs only.

## How an agent takes part

Paths work the same for every provider, in a chat and in a CLI, through two
generic channels:

- **A message when a step opens.** DAEX sends the run's chat an ordinary
  message through the normal send path (it waits behind a running turn and
  types at a CLI's prompt): the step, its instructions, the skills to use,
  each check, and the exact command that reports it. One message per opening.
- **`daex paths`.** The agent reports with the CLI. It defaults to the chat in
  `$DAEX_CHAT_SESSION_ID`. A `--note` on a report is optional. An agent can act
  only on runs of its own chat, or of the chat that started it.

A Path cannot start where DAEX has no way to queue the step message. It
refuses, with the reason, on a plain shell, a Devin CLI that is closed,
a Cursor or Devin chat that runs in the provider's cloud, and the CTO chat.

```bash
daex paths list
daex paths start release-readiness --bind daex-development=<run>
daex paths status --text
daex paths report <run> <step> <check> --passed --note "Typecheck and tests pass"
daex paths report <run> <step> <check> --failed --note "Two tests fail on Windows"
daex paths not-applicable <run> <step> <check> --reason "No docs changed"
daex paths document set <run> scope --file scope.md
daex paths recheck <run> <step>
daex paths cancel <run>
```

Every command takes `--session <id>` (default `$DAEX_CHAT_SESSION_ID`),
`--machine <name>`, and `--text` or `--json`.

There is no approve or waive command. Those are a person's.

## In the app

- **Work list:** a chat's runs show directly below its row as a collapsible
  block: the Path's name, "4 of 7", then one line per step with its status and
  a short reason ("Code changed", "Waiting on Quality review"). Each run opens
  and closes on its own. A chat with no runs looks exactly as before.
- **Step detail:** click a step to see its instructions, its checks, who can
  move each one, the evidence and the history. A person can Approve, Send
  back, Waive (with a reason) or Recheck.
- **Run a Path:** right-click a chat (or an agent CLI) in the Work list and
  choose "Run a Path…". Pick a Path, see its steps and what it needs (missing
  skills, another Path's run to bind), then start. Under a chat that already
  has runs, "+ Run a Path" does the same.

## Where runs live

A run lives on its lane's machine, in a ledger of its own:
`work-path-runs.sqlite` in the project's data folder. It survives a restart
and is never synced to another machine. Every call from the app carries the
chat's machine, so a chat on another computer or on a DAEX Cloud lane reads
and acts on its runs there. The Work list reads each machine's runs once and
then follows change events; it never polls. Each run carries a revision, so
an older answer never replaces a newer one, and when a machine's event stream
may have dropped events the list reads that machine's runs again. It does not read runs from a machine that is offline
or a DAEX Cloud computer that is resting, so reading never wakes one.

## Marketplace

`path` is a Marketplace item type. In a catalog's `marketplace.json` an item
points at the Path's folder:

```json
{ "id": "release-readiness", "type": "path", "path": "paths/release-readiness" }
```

DAEX finds Marketplace Paths only through a catalog's manifest; it does not
scan a repository's folders for `path.yml`.

The review checks `path.yml` with the same parser DAEX uses at run time and
refuses an invalid Path, a Path whose ID does not match its catalog ID, or a
PR template that is not in the folder. The usual Marketplace limits apply
(file count and size, portable paths, no links, hooks or plugin config).

Before you install, the preview shows the needed skills (installed or not),
every step with its checks, and everything you are about to trust: the exact
command of every `script` check, each file of the folder that command names
(as `$DAEX_PATH_DIR/<file>` or by its relative path), and any other file
marked executable in Git. Read them; DAEX runs script checks in your lane's
worktree. Installation saves the files as ordinary (not executable) files, so
a command runs a script through its interpreter (`sh`, `node`, `python3`).

Install, enable, disable, update, rollback and uninstall work as for any
Marketplace item. Like a skill, a Path in your personal library is not used
until you enable it for a project or for all projects.

## Not in v1

- Branching and parallel steps.
- Starting a Path automatically (triggers).
- Binding a run on another machine.
- iPhone and web surfaces.
- A GitHub required status check from a Path.
- Merging from a Path.
