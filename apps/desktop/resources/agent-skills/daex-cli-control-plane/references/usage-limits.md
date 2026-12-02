# Usage limits

## Usage limits: waiting out a reset

When a provider rejects a turn for a usage limit, DAEX parks the chat and re-sends
a `continue` prompt on its own once the published reset passes. Nothing is lost —
subagents restart with the resumed turn — so the default answer is to wait.

`daex chat status <session> --text` prints a `resume` line whenever a limit is
live, next to `tool` / `queued` / `ask`:

```
  resume     resumes 2026-09-07T23:31:30Z (in 3 min) · usage limit · attempts 1/2
  resume     resuming now · usage limit · attempts 1/2
  resume     paused after 2 tries · turn auto-resume back on to try at <reset>
  resume     won't auto-resume (opted out)
  resume     usage limit · no reset time
```

`--json` carries the raw `usageLimitResume` object under `summary`. The line is
absent when no limit is live, and the exit codes are unchanged (0 running,
1 idle, 2 blocked).

```bash
daex chat resume-now <session> --text         # alias: daex chat resume
```

`resume-now` cancels the armed row, clears the paused streak, and sends the same
`continue` prompt immediately as an ordinary turn: `Resume sent · turn <turnId>`.
It exits 1 with a one-line reason when the host reports no live usage limit.
Use it only when you know the limit has actually lifted early — calling it while
the limit is still live burns the attempt and re-parks the chat. Action:
`chat.resumeUsageLimitNow`. To stop auto-resuming altogether, or to turn it back
on after a pause, use `chat.updateSession` with `autoContinueAtUsageLimit`.

## Usage limits: when the user asks about them

Don't track usage limits on your own. Read them only when the user asks you to:
"work until 5% is left", "start it on the account with the most room",
"split this across my machines", "how much Claude do I have left?".

```bash
daex usage limits --text                       # this machine, every account
daex usage limits --provider claude --text     # one provider
daex usage limits --machine "Mac mini" --text  # another machine (must be online)
daex usage limits --all-machines --text        # every machine in one table
daex chat status "$DAEX_CHAT_SESSION_ID" --text # `account` row: the account you run on
```

Each row is one window of one account: `account` is the id
`daex chat create --instance` takes (Claude and Codex, the providers with several
logins), then `left`, `resets`, and `pace` (`lasts to reset` or
`runs out in 3h`). `(this chat)` marks your own account and `(next chat)` the
account smart balance would start a new chat on; with smart balance on, a chat
started without `--instance` goes there by itself. A `note` says when a row can't
be trusted or used: `signed out` (can't take a chat), `login expired` (renews on
its next chat), a failed check showing the last numbers, or a reading more than
10 minutes old. `--json` gives the same report with ISO times and minutes.

The numbers are the machine's cached poll (about every 1–5 minutes), so read them
between steps rather than in a loop. Common requests:

- **Work until X% is left, then continue after the reset.** Check between steps.
  At X%, finish the step you are in, then
  `daex chat scheduled-work create --at <the window's reset time> --prompt "Limits reset; continue <task>"`
  and stop. Reset times come from `--json` (`windows[].resetsAt`).
- **Start a chat on the account with the most room.**
  `daex chat create --lane <lane> --provider claude --instance <account> --model <id> --prompt "…"`.
- **Use another machine's accounts.** Read them with `--machine <name>`, then
  start the chat there: `daex chat create --machine <name> --lane <lane there> --provider claude --instance <account> --model <id> …`.
  An offline machine answers with an error and can't take chats either.

The same login on two machines is one quota; `--all-machines` says so under the
table. Providers without a limits source (Droid, Qwen, Pi, Devin, Antigravity,
generic ACP) are not listed.

## Continuing on another account

When the user asks to keep going now on another account, move the same chat
(same thread, nothing restarted) instead of starting a new one:

```bash
daex chat continue-on-account <session>                 # an account that still has room; exit 1 when none has
daex chat switch-account <session> --account <email>    # a specific Claude or Codex account
```

## Fallback chain: other models at a limit

A chat can carry a fallback chain: backup models, in order, after its own
model. At a usage limit DAEX waits for the limited turn to end, moves the same
chat (whole conversation) to the next step that can run, and continues the
task. It never asks and only goes down. Set one when the user asks ("if Claude
runs out, go on with Codex"); name another chat only when they ask.

```bash
daex chat fallback show --text                                   # your own chat; or: show <session>
daex chat fallback set --step openai/gpt-6.2-sol:high --step anthropic/claude-sonnet-5-5@auto --end wait --text
daex chat fallback set <session> --step openai/gpt-6.2-sol --end stop --return-when-reset --text
daex chat fallback set --step openai/gpt-6.2-sol --on overloaded,model_unavailable --text
daex chat fallback clear --text
```

- `--on <trigger,...>` (comma list or repeated; `all` for every one) picks
  which failures move the chat besides a usage limit (always on):
  `overloaded`, `model_unavailable`, `budget`, `access` (signed out, or the
  plan does not allow the model), `cli_missing`. Without `--on`, `set` keeps
  the chain's current ones; `show` prints them ("Moves on: …"). In
  `--input-json` it is `chain.triggers`. A non-limit failure has no reset:
  the left model counts as failed for 30 minutes (return uses that; at the
  chain's end, `--end wait` tries it once more then, and stops if that try
  fails too). A Stop, a tool error or any other failure never moves the chat.

- `--step "<model>[:effort][@account|@auto]"`, repeated in order, at most 6.
  Model ids come from `daex chat models --text`. `@account` (an email or id)
  and `@auto` (most room left) work only on Claude and Codex steps; with no
  `@` the step runs on that provider's default account.
- `--end wait` (default) waits for the reset and auto-resumes when no step is
  left; `--end stop` shows the limit and waits for the user.
- `--return-when-reset` goes back to the model the chain left once its limit
  resets (between turns; after 30 minutes when no reset time is known).
- Smart balance, when on, moves accounts first and keeps the model.
- A step is skipped (the chat's notice says why) when its provider is not
  signed in here, the switch is refused (MCP servers it cannot honour), it is
  the same model on the account that just hit the limit, or this chat left it
  at a limit that has not reset. Another model on the same account may run.
- Setting a chain on a chat that is already paused at a limit moves it now;
  when no step can run, the pause stays as it was.
- Changing the chat's model (`daex chat update --model`) removes the chain; the
  update's JSON carries `fallbackChainRemoved`, and `--text` says so.
- The chain moves with the chat to another machine (when the model is kept).
- The CTO's chat carries one too (its settings call it Fallback chain); its
  steps must be Claude, Codex, Cursor, OpenCode or Copilot models. A chain
  migrated from the CTO's old backup list has every trigger on.
- Not for subagents, side chats, or provider CLIs in a terminal. "Don't
  continue" does not stop a chain.

| Provider | Can fall from | Can fall to | Account rule |
|---|---|---|---|
| Claude | yes | yes | account or `@auto` |
| Codex | yes | yes | account or `@auto` |
| Cursor | yes | yes | no |
| OpenCode | yes | yes | no |
| Copilot | yes | yes | no |
| Droid | yes (429 / rate-limit errors) | yes | no |
| Antigravity | yes | yes | no |
| Pi, Muse, Qwen, Kimi, Grok, Devin | no (no usage-limit signal) | yes, as the last step that runs | no |
