# Network and phone benches

Measures what DAEX costs over a slow link: a phone's cold connect and reconnect, the bytes per message
type, and (with the same proxy) a remote desktop. Results and ceilings live in
`docs/perf/macos-baseline.md`, section **Network and remote**; numbers measured on the Windows PC
(dead link, reconnect reads, slow command, the two-brain rig) are in `docs/perf/windows-baseline.md`.

| File | What it is |
|---|---|
| `slow-proxy.mjs` | TCP pass-through proxy with 3g (400 kbps, 400 ms RTT), lte (10 Mbps, 60 ms) and lan profiles. Counts bytes each way and connections. Faults: `blackhole` (hold every byte, close nothing: a host asleep, a Wi-Fi switch), `--loss <pct>` (a lost piece arrives one retransmission timeout late), `reset` (TCP RST), `drop` (FIN), a profile change mid-run, and `--schedule "<ms>:<fault>,…"`. `--control 127.0.0.1:0` serves `/stats`, `/mode?to=`, `/profile?to=`, `/reset`, `/drop` over HTTP (Windows has no SIGUSR2). No admin rights, any OS. |
| `phone-sync.bench.mts` | Headless phone. Speaks the sync protocol as the iOS app does and times each connect step through the proxy. `slow-command`: one command past the host's 60 s budget with neighbour requests on the same socket (needs `slow-git.cjs` in the brain). |
| `desktop-remote.bench.mts` | Headless remote desktop (the desktop's own paired transport and RPC client). `run`: connect, project usable, chat open, reconnect. `deadlink`: how long a dead link takes to notice, and that a 10 s stall or a busy link is not taken for dead. `--liveness legacy` is the maintenance check before ADE-255, `current` is `remoteLinkLiveness.ts`, `probe` the old timed-out-call probe (`shared/rpcLiveness.ts`, whose recent-traffic shortcut counts a frame from before the fault), `pending` a read waiting on the link with the pool's quiet-link watch, `pending-legacy` the same read with the code before it (a stream read's 30 s budget, then the probe). `pty-stream`: the bytes a desktop's push subscription carries while a shell nobody shows prints, with and without a `ptyDataIds` list. `reconnect-reads`: bytes and time of the first Work reads after a redial, with the kept read results cleared (before) or kept. |
| `slow-git.cjs` | Brain preload: makes chosen git subcommands slow (`ADE_PERF_SLOW_GIT=pull:75000`), for `slow-command`. |
| `make-synthetic-project.mts` | Seeded 1,000-chat project (20 lanes, a 1,000-turn chat, an icon). Same seed, same bytes. |
| `rig.mjs` | The rig's `up`/`down`/`reset`/`status` in Node, for Windows, macOS and Linux (`rig.sh` is zsh and macOS only). Same `machines.json`, plus each proxy's control URL. `up --no-app` starts only the brains and proxies, for the headless benches. |
| `rig.sh`, `rig-pair.mts`, `rig-scenarios.mjs` | Three-machine rig: a dev desktop paired (through its own pairing call) with two measurement brains behind slow proxies (`wan30` = 30 ms RTT), and the scenarios run on it: reload → rows from every machine, cross-machine chat switches and project tab switches, each with proxy bytes. Sources are make-real-load-copy copies; run up → measure → down in one heavy slot. See the header of `rig.sh`. |
| `make-real-load-copy.mts` | Runnable copy of a real project for real-load runs (macOS and Windows): database by SQLite backup, transcripts as APFS clones (plain copies on Windows), `git clone --local`, one worktree per active lane, every path rewritten to the copy, the copied sync cluster record cleared, the source's running chats ended and their provider resume ids dropped (a brain that opens a copy would resume them), origin pointed nowhere. Read-only on the source. Numbers only; never commit or show a copy. |
| `measure-brain.mjs` | Starts and stops an isolated sync-ON brain (never runs an agent: see the rule below). |
| `no-github.cjs`, `no-agents.cjs` | Preloads in every measurement brain and rig app: no GitHub request, no provider launch, no model connection, through Node and (in the rig app) Electron's own network stack. Each blocked attempt is a JSON line in `ADE_PERF_NO_GITHUB_LOG` / `ADE_PERF_NO_AGENTS_LOG`. |
| `no-dns.cjs` | Opt-in preload: every name lookup but loopback fails (ENOTFOUND), in Node and, in the rig app, in Chromium's resolver too. `rig.mjs up --node-options "--require <path>/no-dns.cjs"` for the app, `ADE_PERF_EXTRA_REQUIRE=<path>/no-dns.cjs` for the brains; refused names go to `ADE_PERF_NO_DNS_LOG` (brains) or `RIG_NO_DNS_LOG` (the app, which gets no `ADE_` variable it did not set). |
| `no-agents-stand-in.cjs` | What `no-agents.cjs` runs instead of a provider's program: prints `[no-agents] blocked …` and exits 1. |
| `rig-guard-kit.cjs` | What the preloads share: the `child_process` wrap (`no-github`, `no-agents`, `slow-git`), one launch reader (`launchesOf`: what a launch starts, read through `cmd /c`, PowerShell `-Command`/`-EncodedCommand`/`&`, `sh -c`, `wsl`, `shell: true`), one Electron `webRequest` filter for every guard's blocked URLs, and the report line each guard writes. |
| `scratch-path-guard.cjs` | Where `rig.mjs` (`RIG_DIR`), `measure-brain.mjs` (`--dir`) and `make-real-load-copy.mts` (`--out`) may delete and write: never the real home, a channel's ADE home (`~/.ade`, `~/.ade-alpha`, `~/.ade-beta`, and any other `~/.ade*` folder on disk), the caller's `ADE_HOME`, a project registered in one of them, or the repo. Checked before the first removal. |
| `guard-self-check.cjs` | `node scripts/perf/net/guard-self-check.cjs`: the launches each guard must block (all 13 providers' programs, `gh`, through every shell form) and ones both must pass. Classifies only; exits 1 on a miss. Run it after changing a guard. |
| `process-identity.mjs` | A pid's start time and command line. `rig.mjs` and `measure-brain.mjs` record it beside every pid they start, and stop nothing whose identity no longer matches or cannot be read (a pid the OS reused). |
| `guard-sync-port.cjs` | Preload that keeps a measurement brain from touching the machine (below). |
| `sql-trace.cjs` | Preload that times every SQLite statement and transaction in a measurement brain, with its thread (`brain-db-steps.bench.mts`). |
| `brain-rpc.mts` | Start and stop a measurement brain and talk JSON-RPC to it from a bench (`git-status-burst`, `brain-db-steps`). `--prepare <copy>` readies an older copy for a new brain (sync record cleared, running chats ended); `measure-brain.mjs cli -- projects add` refuses a copy that still has running chats. |
| `run-phone-matrix.sh` | One bench run per heavy lock, for a long matrix. |

## Run it

```bash
npm --prefix apps/ade-cli run build
D=<scratch dir>                                    # scratch, outside any repo; big files go here
cd apps/ade-cli
npx tsx ../../scripts/perf/net/make-synthetic-project.mts $D/projects/synth   # prints projectId, bigChatId
cd ../..
node scripts/perf/net/measure-brain.mjs start --dir $D          # prints {"syncPort": 8788, ...}
node scripts/perf/net/measure-brain.mjs cli --dir $D --cwd $D/projects/synth -- projects add $D/projects/synth
echo '{"pin":"424242","updatedAt":"2026-01-01T00:00:00.000Z"}' > $D/home/.ade/secrets/sync-pin.json
cd apps/ade-cli
npx tsx ../../scripts/perf/net/phone-sync.bench.mts pair --target 127.0.0.1:<syncPort> --pin 424242 --state $D/phone.json
npx tsx ../../scripts/perf/net/phone-sync.bench.mts all --target 127.0.0.1:<syncPort> --state $D/phone.json \
  --project <registry project id from pair> --chat <bigChatId> --profiles 3g,lte,lan --runs 3
cd ../.. && node scripts/perf/net/measure-brain.mjs stop --dir $D
```

### Windows (PowerShell)

The same steps, with a named pipe instead of a socket (measure-brain picks it). A desktop pairing gets
runtime RPC only from a hosted project, so let the phone host it first (`cold` once), then pair the desktop.

```powershell
npm --prefix apps/ade-cli run build
$D = Join-Path $env:TEMP 'ade-net'                 # scratch, outside any repo
Push-Location apps/ade-cli
npx tsx ../../scripts/perf/net/make-synthetic-project.mts "$D\projects\synth"   # prints projectId, bigChatId
Pop-Location
# Optional: slow `git pull` for the slow-command scenario.
$env:ADE_PERF_EXTRA_REQUIRE = (Resolve-Path scripts/perf/net/slow-git.cjs).Path; $env:ADE_PERF_SLOW_GIT = 'pull:75000'
node scripts/perf/net/measure-brain.mjs start --dir $D                           # prints {"syncPort": 8788, ...}
Remove-Item Env:ADE_PERF_EXTRA_REQUIRE, Env:ADE_PERF_SLOW_GIT
node scripts/perf/net/measure-brain.mjs cli --dir $D --cwd "$D\projects\synth" -- projects add "$D\projects\synth"
New-Item -ItemType Directory -Force "$D\home\.ade\secrets" | Out-Null
'{"pin":"424242","updatedAt":"2026-01-01T00:00:00.000Z"}' | Set-Content -NoNewline "$D\home\.ade\secrets\sync-pin.json"
Push-Location apps/ade-cli
npx tsx ../../scripts/perf/net/phone-sync.bench.mts pair --target 127.0.0.1:8788 --pin 424242 --state "$D\phone.json"
npx tsx ../../scripts/perf/net/phone-sync.bench.mts cold --target 127.0.0.1:8788 --state "$D\phone.json" --project <id> --profiles lan --runs 1
npx tsx ../../scripts/perf/net/desktop-remote.bench.mts pair --target 127.0.0.1:8788 --pin 424242 --state "$D\desktop.json"
npx tsx ../../scripts/perf/net/desktop-remote.bench.mts deadlink --target 127.0.0.1:8788 --state "$D\desktop.json" --project <id> --chat <bigChatId> --profiles lan,3g --runs 5 --warmups 2
npx tsx ../../scripts/perf/net/desktop-remote.bench.mts reconnect-reads --target 127.0.0.1:8788 --state "$D\desktop.json" --project <id> --profiles lan,3g --runs 5 --warmups 2
npx tsx ../../scripts/perf/net/phone-sync.bench.mts slow-command --target 127.0.0.1:8788 --state "$D\phone.json" --project <id> --profiles lan --runs 5 --warmups 2
Pop-Location
node scripts/perf/net/measure-brain.mjs stop --dir $D
```

The rig without bash: `$env:RIG_DIR = …; $env:RIG_STUDIO_SOURCE = …; $env:RIG_WIN_SOURCE = …; $env:RIG_LOCAL_SOURCE = …;
node scripts/perf/net/rig.mjs up` (or `up --no-app`), then `rig-scenarios.mjs --machines "$env:RIG_DIR\machines.json"`, then
always `node scripts/perf/net/rig.mjs down`. There is no `lockf` on Windows: run one heavy measurement at a time by hand.

`pair` prints the machine's project ids (the registry ids, `project_<hash>`); pass the synthetic one to
`--project`. Wrap every run in the machine's heavy lock when other agents share the machine
(`run-phone-matrix.sh` does it per run).

## A/B runs

Copy the "before" build next to `dist/` (`rsync -a --exclude '*.map' apps/ade-cli/dist/ apps/ade-cli/perfdist-before/`,
keep it out of git with `.git/info/exclude`), start one brain per build with
`measure-brain.mjs start --dir <scratch>/A --n a --cli apps/ade-cli/perfdist-before/cli.cjs` and
`--dir <scratch>/B --n b`, each with its own copy of the synthetic project, and interleave runs
(A, B, A, B) one per heavy lock. Each brain gets its own sync-host lock file, so they never see
each other. `phone-sync.bench.mts --phone legacy` acts as the app before the P1 pass and
`--phone new` as the current one; `--during-drop "<command>"` changes the project while a
reconnecting phone is away (rename a chat with the `cli` command). `desktop-remote.bench.mts
--pipelined` sends `projects.list` behind `ade/initialize`, as the desktop does now. In `--phone new` mode a
reconnect also carries its first requests in the hello (`hello.pipelined`: the chat resume, the
roster, lanes, work, PRs), declares the ack window and asks for work-list deltas; against a brain
without those features it falls back to sending them itself.

## What a phone run measures

From the moment the socket starts to open: `helloOk`, `projectRow` (the phone's project-row gate, on
iOS's 200 ms poll grid), `workUsable` (lanes and work sessions answered), `roster`, `catalog`,
`chat` (the biggest chat's first page), `prs`, `done` (all of those), and `caughtUp` (replica acked
up to hello_ok's `serverDbVersion`, capped by `--catchup-cap-ms`, 120 s by default, since a big
backlog takes minutes; past the cap it records how many versions were left). Bytes per message type:
wire (as sent, after per-envelope deflate and binary frames) and decoded (the JSON the phone parses).

**Cold**: paired, project known, nothing cached (dbVersion 0, no roster seq, no lane signature, no
chat cursor). **Reconnect**: the same phone after a 5 s drop, holding a caught-up replica, the roster
seq, the lane signature and the chat cursor.

The client copies the iOS app (`apps/ios/ADE/Services/SyncService.swift`): hello capabilities
(`changesetAck`, `chunkedEnvelopes`, `relayReauthorizeV1`, `binaryEnvelopes`, `foldedReplay`,
`mobileChatSlimV1`), per-envelope deflate (iOS cannot negotiate permessage-deflate, so the client
refuses it), `roster_subscribe` and `project_catalog_request` right after hello_ok, the project-row
gate, then `lanes.refreshSnapshots` (with the iOS arguments) and `work.listSessions {limit: 200}` in
parallel, `prs.list` then `prs.refresh` for active PRs, `chat_subscribe {maxBytes: 262144}`. It does
not apply changes to a SQLite replica, so phone-side apply time is not in these numbers; it acks
each batch as soon as it is parsed. It authenticates with a PIN pairing and paired auth without a
DPoP proof (a few hundred bytes less hello than an iPhone).

## Why the measurement brain needs all that isolation

A sync host is a machine-wide singleton, and on a machine whose installed brain is running these
are all real hazards. Each is handled by `measure-brain.mjs` plus `guard-sync-port.cjs`:

- Sync turns on only when `ADE_HOME` is `$HOME/.ade`, so the brain gets a fake `HOME`.
- The listener always tries 8787 first, and retries it every few minutes. The guard makes 8787 look
  taken, so the brain lands on 8788+ even when the installed brain restarts.
- The singleton lease scans every listener on 8787–8999 and refuses to host while another DAEX
  listens; the stale-holder reaper reads the same scan before it stops a holder. The guard answers
  those scans with "nothing", so the measurement brain never targets another process.
- The orphan reapers list every process (`ps -axo`) and SIGKILL orphaned `dns-sd` and stale brains.
  The guard answers those listings with nothing.
- The host publishes itself with `tailscale serve --tcp=<port>` and turns off forwards it thinks are
  stale. That is machine-wide config. The guard makes every `tailscale` call a no-op.
- DAEX's cloud (account server, relay, push relay, analytics, crash reports): lookups and fetches of
  `ade-app.dev`, `*.workers.dev` (where the account server and the relays live), `posthog.com` and
  `sentry.io` fail, so a scratch home never reaches production, even signed in.
- `ADE_SYNC_BIND_HOST=127.0.0.1`: no LAN listener, no Bonjour.

Also: run the CLI from inside the project you mean (`--cwd`). Run from a directory that has its own
`.ade` (such as `/tmp` on some machines), the brain registers and opens that directory's database.

## Rule: a measurement never calls GitHub

No bench, rig brain or rig app may send a request to GitHub. A dev brain on a shared home once spent
the owner's whole GitHub API budget: a dev app or measurement brain that reads the real home uses the
owner's `gh` sign-in and tokens, and its PR polls count against the owner's quota. Setting the
environment is not enough on Windows: `gh auth token` reads the Windows Credential Manager whatever
`GH_CONFIG_DIR` says, and `gh` sits at a known install path whatever `PATH` says. So `no-github.cjs`
is loaded into every measurement brain, rig app and their Node children (`measure-brain.mjs` and
`rig.mjs` add it themselves):

- any launch of `gh` runs a stand-in that prints nothing and exits 1 (`gh` "not signed in");
- `fetch`, `http(s)` and `net`/`tls` connections to GitHub hosts fail before a byte leaves, and in the
  rig app Electron's own network stack too;
- every blocked attempt is a JSON line in `ADE_PERF_NO_GITHUB_LOG`, so a run can prove nothing went
  out.

To measure GitHub traffic, use `scripts/perf/service/pr-github-requests.bench.mts`: it runs the real
PR service against a fake GitHub and counts requests. Never measure against real GitHub.

## Rule: a measurement never runs an agent

No bench, rig brain or rig app may start an agent turn, spend a provider's usage, or reach a model. A
rig brain on a copy once resumed that copy's 26 cut-off chats (17 Claude, 5 Codex, 4 OpenCode); the
provider programs started under the rig's home, and OpenCode reached a model server on the same PC.
Four layers, all on by default:

- **The copy** (`brain-rpc.mts quietCopiedProject`, run by `make-real-load-copy.mts` and by
  `--prepare`, which `rig.mjs` runs before every brain start): running chats ended and every end time
  moved out of the restart-resume window, chat records stripped of provider resume ids and of queued,
  held and scheduled sends, scheduled chat work, waiters and CTO nudges removed from `kv`, queued
  automation and Linear work removed, planned CLI reopen lists removed.
- **The brain home**: `measure-brain.mjs` (and `rig.mjs` for the app's home) writes
  `continue-after-restart.json` with `continueAfterRestart: false` (DAEX's own "Continue chats after
  restarts" setting) before every start, and sets `ADE_DISABLE_AUTOMATIONS=1`.
- **The guard**: `no-agents.cjs` in every brain, rig app and their Node children (`NODE_OPTIONS`). A launch
  of any of the 13 providers' programs (directly, through a shell line or `.cmd` shim, through node-pty, or
  DAEX's provider SDK workers) runs a stand-in that prints `[no-agents] blocked …` and exits 1; connections
  to model APIs and to local model servers' loopback ports fail. Every attempt is a line in
  `<dir>/no-agents-<n>.jsonl` (`no-agents-app.jsonl` for the rig app).
- **The proof** after a run: that file holds only `blocked` lines (or nothing), the project log has no
  `agent_chat.turn_dispatch*` / `restart_resume_armed` line, and no provider process ran.

Never sign a rig home in to a provider, and never point a bench at a project that is not a copy or a
synthetic project.

## Proxy model and limits

Per connection and direction: bytes leave no faster than the profile's rate, arrive half an RTT
later, and the upstream connect is held one RTT (a TCP handshake). Loss is modelled as TCP sees it: a
lost piece arrives one retransmission timeout late and holds what follows. A blackhole holds bytes in
both directions without a close; `pass` delivers them, as retransmission would. Not modelled: TCP slow
start, TLS, a bandwidth pool shared by connections, a real RTO backoff or keepalive. Good for comparing builds and products under one
condition; not a substitute for a real phone on a real cell network.
