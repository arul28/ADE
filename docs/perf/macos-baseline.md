# Performance baseline (macOS, measured)

The numbers DAEX has to stay inside. They were measured on one Mac after the
performance pass in PR #1560, and every change that can move them is
measured against this table during the work (see **Performance budget** in
`AGENTS.md` and `CLAUDE.md`).

## Machine and conditions

| | |
|---|---|
| Machine | MacBook Pro (Mac15,6), Apple M3 Pro, 12 cores, 18 GB |
| OS | macOS 27.0 (26A428) |
| Node | 22.13.1 |
| Build | dev build, `npm run dev:desktop` with its own runtime socket, sync OFF |
| Project | the ADE repository, 35 registered projects, about 10 lanes open |
| Background | 2 agent chats streaming in other lanes during idle measurements |
| Measured | 2026-10-09, main at `330996202` |

These are **macOS dev-build numbers**. The installed app with sync on also
carries remote-machine traffic, and a Windows or Linux host is not
comparable. Compare like with like: measure the same scenario, before and
after your change, on your own machine, and use this table for the
magnitudes and the ceilings. A Windows or Linux baseline goes in its own
file, not in these columns.

Numbers vary from run to run. Run a measurement twice and treat a difference
under about 20% as noise.

## The table

**Ceiling** is the line to stay under. Crossing it, or making a row more
than 25% worse than its baseline, means optimizing before the work is done
(see the rules below).

### Moving between tabs (renderer)

Measured with `route-sweep.mjs` on the second, warm visit. On a fresh dev
app the first visit also compiles the tab's modules.

| Metric | Before #1560 | Baseline | Ceiling |
|---|---|---|---|
| Longest freeze after switching tabs (sum of long tasks, 4 s) | Lanes 1,152 ms | 0–83 ms on every tab except Files (see open items) | 100 ms |
| Lanes: page elements | 22.8k | 2.1–2.9k | 5k |
| Other tabs: page elements | 1.1–1.7k | 0.9–1.9k | 3k |
| Lanes: IPC on open (perf run) | 58 calls, 9.2 s total | 39–62 calls, 2.2–7.6 s total (GitHub PR calls take 1–1.5 s each) | 70 calls; no call repeated once per row |
| Branch-diff reads per lane open | 2 | 1 | 1 |
| Commit-message reads per lane open | 20 | 0–7 (only commits without a `Co-authored-by` trailer) | one per commit without a trailer |
| Renderer JS heap, any tab | 97–133 MB | 136–165 MB | 220 MB |

### Idle (renderer, nothing typed)

Measured with `route-sweep.mjs` (idle phase), `gpu-trace.mjs`, and
`render-count.mjs`, with perf runs off.

| Metric | Before #1560 | Baseline | Ceiling |
|---|---|---|---|
| Static tabs (Lanes, CTO, History, Settings, Automations, Chats): main-thread work | 3–18 ms/s | 3–26 ms/s | 30 ms/s |
| CTO, Automations, History and the command palette after every call names its machine (account repository tabs): idle main-thread work, freeze on opening, palette search | — | idle CTO 0.3–0.7 ms/s, Automations 0.6–3.1 ms/s (one sample 9.2), History 0.4–3.3 ms/s; base in the same session 0.3–0.6, 0.6–0.8 and 0.4–0.7 ms/s; no long task on opening any of the three; History 1.8k elements; palette open plus a "PONG" search (5.5 s) 228–307 ms main-thread work with one 82–114 ms long task, median 86 ms (base 260–291 ms, 82–90 ms) (`route-sweep.mjs`, `render-count.mjs`, Mac Studio M4 Max dev build, 2026-11-12, branch `ade/account-desktop-b3-cto` at `cd39d5d3f` against base `ffcee3670`, load average ~10 from other agents, not the baseline machine) | 30 ms/s; 100 ms |
| Work with a chat streaming: main-thread work | — | 39–43 ms/s, 36–40 style recalcs/s | 60 ms/s |
| A page of 40 scout avatars at rest (`BotAvatar`): at 24 px (the still path: one image, no hooks beyond exit) and at 40 px (the live path, resting on the still): running animations, frames, main-thread work, page elements | — (new) | 0 animations, 0 compositor ticks, 0 draws, 0 style recalcs, 0 timers; 0.02-0.03 ms/s at both sizes (an empty page 0.03-0.10 ms/s); 40 images, 5-6 elements per avatar, no sheet and no observer until one plays (`idle` CDP script on `Performance.getMetrics`, 6 s settle and 20 s idle, plus a 6 s trace, 2 passes, against the Vite renderer preview in headless Chrome, 2026-12-03 on `e088741bc8` + this branch, Mac Studio M4 Max, not the baseline machine) | 0 animations; 1 ms/s |
| Work, idle Claude chat with mod UI on screen (dock with the band of three mods, 116 elements): main-thread work | — | 11–17 ms/s; 10–15 ms/s with the setting off, which is the default (Mac Studio M4 Max, 2026-10-12, not the baseline machine) | 30 ms/s |
| Settings, nothing animating: frames drawn | — | 0/s | 0/s |
| Lanes and Work after DAEX Cloud save at rest (#2340) and the send-after-sleep queue fallback (#2364, #2369, #2373), idle after load: main-thread work, page elements, long tasks on switching | — | Lanes 4.8–15.6 ms/s (29.6 on the first, compiling visit), 2,305 elements; Work 0.4–3.4 ms/s, 922–925 elements; 0 ms long tasks on every switch; 0 IPC/min idle; main 1.4%, renderer 0.9%, brain 4.7% CPU over 15 s. The dev app has no account (sync off), so saved cloud rows are not on screen here; the queue fallback adds no work until a send fails (`route-sweep.mjs`, `process-cpu.sh`, Mac Studio M4 Max dev build, 2026-11-18, branch `ade/sentry-final-pass` on `1558e890bc`, not the baseline machine) | 30 ms/s; 5k / 3k elements; 100 ms |
| Settings › Overview, Project › Lanes, Location, Computer › DAEX service, idle after load: main-thread work | — | 0.2–0.4 ms/s (Overview 6.8–9.2 ms/s in the first 26 s while its lazy reads land, then 0.3 ms/s); 1.2–1.6k page elements (Mac Studio M4 Max dev build, 2026-10-18, on top of `13d6f10c2`, not the baseline machine) | 30 ms/s |
| Settings › Machines (list with each machine's load) and one machine's page (Right now, What it can run), idle after load: main-thread work | — | list 4.7–7.6 ms/s, machine page 2.2–2.4 ms/s, no long task on opening; one `machine_stats.get` per machine on open, no poll (`route-sweep.mjs`, Mac Studio M4 Max dev build, 2026-10-30, branch `ade/machine-stats-and-preferences`, CPU 80–100% busy from other agents, not the baseline machine) | 30 ms/s |
| Settings › Integrations (home with the 95-server MCP catalogue grid; the MCP servers and GitHub pages), idle after load: main-thread work and page elements | — | 2026-11-09, 95 servers (98 tiles): 2,940 elements against 2,987 for main's 72 servers in the same setup, so 23 more tiles cost nothing; a tile is 19 elements, was 25 (a logo's copies are its own `<svg>` with no wrapping span, and tiles and cards no longer draw the floor shadow they hid), pixel-identical; idle 0.2–0.5 ms/s, no long task on opening (`route-sweep.mjs` with `CDP_PORT`, against the Vite renderer preview in headless Chrome, not the Electron dev build, Mac Studio M4 Max, branch `ade/rakazo-ideas-discussion`). Earlier, home 0.3–1.3 ms/s, 2,480 elements (77 small 3D logos; 4,043 before a straight logo drew its thin edge with fewer copies); MCP page 0.4 ms/s, 808 elements; GitHub page 0.5 ms/s, 625 elements; no long task on opening (`route-sweep.mjs`, Mac Studio M4 Max dev build, 2026-11-04, branch `ade/integration-connect-cards-81787be4` on `27ed4b1dd`, sync off, load average ~5 from other agents, not the baseline machine) | 30 ms/s; 3k elements |
| Settings › Passwords & Secrets (Logins with a login selected that has an authenticator code, so the live code counts down), idle after load: main-thread work and page elements | 2.4–2.8 ms/s, 1,083 elements (2026-11-13, `ade/passwords`) | 1.5–1.9 ms/s (Settings › Integrations in the same session 0.2–2.6 ms/s), about one layout per second from the code countdown (by design; the code is fetched again only when it runs out, every 30 s), 1,042–1,055 elements, no long task on opening. The redesign (one status bar instead of the switch and danger-zone cards) is lighter (`route-sweep.mjs` with `CDP_PORT`, against the Vite renderer preview in headless Chrome, not the Electron dev build, Mac Studio M4 Max, 2026-11-14, branch `ade/passwords-and-secrets`) | 30 ms/s; 3k elements |
| Settings › Deleted & Archived › Recently deleted (was Storage & cleanup › Recently deleted; 39-chat list with a conversation preview), idle after load: main-thread work and page elements; list and reopen latency | — | 2026-11-26, after the split into Deleted & Archived and Disk space (one list for every online machine, grouped by day, a lane's chats under its row, search): 0.1 ms/s idle (Settings › General 0.3 ms/s and Disk space 0.3 ms/s in the same pass), 2,116 page elements with the Settings frame (General 2,408, Disk space 2,299), no long task on opening, 0 IPC/min idle. Small list only: 2 deleted lanes and no deleted chats, one machine (sync off) (`route-sweep.mjs`, second pass, Mac Studio M4 Max dev build, branch `ade/storage-cleanup-usage-mismatch` on `dacd62c29c`, load average ~6 from other agents, not the baseline machine). Earlier: 0.7–3.4 ms/s, 1,204–1,207 elements, no long task on opening, no animation, 0 IPC/min idle; `chat.listDeletedChats` adds no measurable time over an empty action (551–573 ms vs 552–561 ms CLI round trip); a 48 MB Claude conversation previews in ~1.4 s and reopens in ~1.0–1.4 s (`route-sweep.mjs`, Mac Studio M4 Max dev build, 2026-11-05, branch `ade/recently-deleted-chats-ef31f148` on `aa6f998f1`, sync off, not the baseline machine) | 30 ms/s; 3k elements |
| Settings › Account (profile banner: avatar float + mesh), idle after 30 s: frames drawn, GPU swap, main-thread work | float looped forever: 240 frames/s, 54 ms/s GPU swap, 12.9 style recalcs/s, 7.9 ms/s | float stops after 3 cycles (18 s) and the mesh freezes at 20 s: 0 frames/s, 0.1 style recalcs/s, 6.6 ms/s; the first 18 s draw at the display rate like any CSS animation (Mac Studio M4 Max dev build, 2026-10-29, load average ~8 from other agents, not the baseline machine) | 0 frames/s after 30 s idle; 30 ms/s |
| Settings › DAEX Cloud (the page remake, ADE-270): time from the nav click to page content (the credits hero), first visit and second visit, and layout shift after it shows | 832–845 ms on both visits: the status read and the computers read ran one after the other and nothing was kept between visits | first visit 28–30 ms, second 18–43 ms: the two reads start together and the page opens at once from the last known state, then the fresh read lands with no shift inside the page (0.011–0.052 total, all from the Settings sidebar). A first-ever open shows a skeleton the size of the page until the account is read (`measure-load.mjs` with a 400 ms mock read per call, 3 runs, against the Vite renderer preview in headless Chrome, not the Electron dev build, Mac Studio M4 Max, 2026-11-28, branch `ade/ad-price-desktop-and-web`, load average 20–40 from other agents, not the baseline machine) | 100 ms with a last known state |
| Work and Settings › DAEX Cloud after the Mac settle re-reads and the chat queue's re-read (`ade/mac-surface-fixes`), with no Mac settling and no chat waiting: idle main-thread work, IPC, page elements, cloud reads while idle | Work 0.4–3.0 ms/s, 48–57 IPC/min, 747 elements; Settings › DAEX Cloud 1.8–2.2 ms/s, 25–39 IPC/min, 1,562 elements (base `8af73f005d`) | Work 1.4–1.7 ms/s, 46–54 IPC/min, 718–747 elements; Settings › DAEX Cloud 2.0–2.3 ms/s, 36–43 IPC/min, 1,562 elements: the same within noise. Zero `cloud.listMachines` and zero `adeCloud.chatMessages.list` while idle on both builds; each runs once when its page opens. While one Mac settles (queued, starting, saving its drive) and a surface that shows it is open: one list read every 4 s for the first minute, then every 15 s, none after 5 minutes (at most 31). A Stop now or Start click adds at most 3 reads in 15 s. A chat whose message waits for its sleeping computer: reads at 5, 15, 35 s, then every 30 s, 11 in 5 minutes, then none (`route-sweep.mjs` in a perf run with no chat streaming, 2 passes plus 2 Settings passes of 45 s per build, Mac Studio M4 Max dev build, 2026-11-28, sync off, dev account with one stopped Mac, load average 5–10 from other agents, not the baseline machine) | 30 ms/s; 0 cloud reads while idle |
| Work with the header Activity popover closed, then open on a deleted DAEX Cloud computer's rows (the "computer deleted, chats saved" label and its 5-minute re-ask, `ade/activity-opens-resting-cloud-chat`): idle main-thread work, page elements, saved-chats reads while idle | closed 2.95–3.02 ms/s, open 1.44–1.48 ms/s; 875 / 964 elements (the trial's Activity files, `21d42784ee`) | closed 2.81–3.08 ms/s, open 1.52–1.60 ms/s; 875 / 964 elements: the same within noise. 0 saved-chats reads in each 30 s window. The re-ask runs only while an Activity surface (header popover, Activity pane, detail sheet) is open and shows an offline machine's rows: one timer for the oldest ask, then one `limit: 1` saved-chats read per machine every 5 minutes; with the surface closed or no such rows, no timer (`useDeletedCloudComputers.test.ts` checks both) (a CDP script on `Performance.getMetrics` like `route-sweep.mjs`'s idle phase, 6 s settle and 30 s idle, 2 passes per build, against the Vite renderer preview with `mockDeletedCloudActivity=1` in headless Chrome, not the Electron dev build, Mac Studio M4 Max, 2026-11-28, load average 7–10 from other agents, not the baseline machine) | 30 ms/s; 0 saved-chats reads while idle |
| A chat's queued message waking its stopped DAEX Cloud computer (`ade/queue-wake-follows-list`): computer-list reads during one wake and while idle after it, desktop and DAEX Web | the list was read once at the send, before the server moved the computer, so the header stayed Waiting for a Mac (desktop) until a window focus | desktop: 62.6 IPC/min during one Mac wake (send to On, about 1.5 minutes), 16 list reads, most of them the settle re-reads every 4 s once the list shows the Mac queued or starting; the header followed Waiting for a Mac → Starting → On 8 s after the server marked the Mac on. DAEX Web, one run: 16 list reads in the 90 s from the send to On, header On 15 s after the server (the slow settle gap). After On: 0 list reads on both (the queue re-reads go on while the message waits, at most 5 minutes). Idle after the wake, Settings › DAEX Cloud 26.7–29.3 IPC/min with 0 list reads beyond the read on opening; Work with the stopped Mac's chat open 26.7–45.3 IPC/min, all its list reads from the existing rest watch for a dropped cloud connection (`crossMachineLanes.ts`, every 4 s for a minute, then the gap doubles to 30 s; not this change) (`route-sweep.mjs` in a perf run, 2 passes of 45 s, Mac Studio M4 Max dev build, and a counting proxy for DAEX Web, 2026-11-28, sync off, dev account with one Mac, load average 5–10 from other agents, not the baseline machine) | 30 ms/s; 0 list reads after On |
| A DAEX Cloud computer the server stops with no click here (its own idle sleep, no credits left, another device), its chat on screen (`ade/header-follows-server-stop`): computer-list reads while it is On and idle, and how soon the chat header follows the stop, desktop and DAEX Web | desktop with its link up: no reads while idle; the header followed only when the link dropped, 33 s after the server's idle sleep. DAEX Web: the relay held the link open and the header said Awake for 105 s after the stop | one list read a minute per window while a cloud computer is On and shown (a connected one with nothing running: the cloud watch in `crossMachineLanes.ts`; one with no link at all: `cloudLaneAwakeWatch.ts`), 0 while the window is hidden (170 s hidden with the computer awake: 0 reads). Desktop idle with the link up: 60.0 IPC/min over 4 minutes, route-sweep 52 / 65.3 IPC/min against 65.3 / 88 before (noise: the link's stream events dominate), +1 list read a minute. DAEX Web: 6.25 requests/min against 6.0 (one list read is 2 requests). Desktop with no link: 42.7 IPC/min, the same one read a minute. The header followed the server's stop in 17 s (desktop) and 29 s (DAEX Web); at most a minute plus the read (`route-sweep.mjs` in a perf run, 2 passes of 45 s, plus the perf run's IPC log and a counting proxy for DAEX Web over 4 idle minutes, the server's stop times from the power log, 2026-11-29, Mac Studio M4 Max dev build, sync off, dev account with one Linux Small computer, load average 5–10 from other agents, not the baseline machine) | 30 ms/s; at most 1 list read a minute per window while idle, 0 while hidden |
| Work and CTO with the quick prompt off, then on with its key registered and no box made yet (ADE-301): idle main-thread work, style recalcs, page elements; main, GPU, renderer and brain CPU and RSS on Work | off: Work 1.0–3.0 ms/s, CTO 1.2–2.6 ms/s, 3.8–4.0 style recalcs/s, 951 / 940 elements; main 0.2% 220 MB, GPU 0.3% 101 MB, renderer 0.2% 360 MB, brain 0.8% 229 MB | on: Work 1.1–1.2 ms/s, CTO 1.9 ms/s, 3.8–3.9 style recalcs/s, 953 / 942 elements (the 2 come from the notice stack, which changed between the runs); main 1.0% 219 MB, GPU 0.3% 103 MB, renderer 0.4% 384 MB, brain 1.4% 233 MB: the same within noise, and no quick prompt page among the CDP targets. The pop-up itself is the next row (no agent can press a global key on a Mac, so it was opened through main's inspector) Measured on `1f7a3225c`, the earlier build whose key opened a small box for the CTO; not re-measured since the key opens the Work new-chat box. On both builds nothing is made before the first press, so the "on" numbers still describe a key with no pop-up yet (`route-sweep.mjs` passes 2 and 3 of 20 s, `process-cpu.mjs` 15 s, no perf run, Mac Studio M4 Max dev build on `1f7a3225c`, 2026-12-01, the owner's ADE project on the shared home, sync off, `no-github.cjs` and `no-agents.cjs` loaded, no chat streaming in this app, load average 7–15 from other agents, not the baseline machine) | 30 ms/s |
| Quick prompt pop-up, the real Work new-chat box (ADE-301 stage 1), signed in: key press to visible (cold, the window made; warm, hidden and shown again), with DAEX active and with DAEX hidden (⌘H); its renderer's memory shown and hidden, its CPU and wakeups hidden | — (new surface; a throwaway spike of the same window measured dev cold 768–795 ms, prod cold 621–649 ms, prod warm 15–25 ms, which is no before of this code) | signed in, prod renderer: cold 307–334 ms with DAEX active (5 runs), 292–303 ms with DAEX hidden (3 runs), warm 15–17 ms (6 runs); memory 237 MB RSS shown, 208–218 MB RSS and 82 MB footprint hidden, 0.001–0.045% CPU (0% rounded) and 1 wakeup/s hidden. Signed out (isolated home, the same build less the last review fixes): prod cold 275–309 ms active, 286–301 ms hidden, warm 11–23 ms; dev renderer cold 637–708 ms (the first measurement of this code had 658–967 ms and 1,180 ms on a first open with DAEX hidden), warm 13–19 ms. All timed by main from the press to the window shown after the box has painted. The pop-up runs the account-settings sync (reading the brain's copy, no relay pull at a show) and the other-machines lane sync only while it is on screen, so hidden it polls nothing. With the feature off: no window, no renderer, no key (the row above) (the press handler the key calls, run through the main process's Node inspector, since no agent can press a global key; prod is this branch's `vite build` served by `vite preview` and loaded by the dev app's main process, so http on localhost with the dev app's HTTP cache off, where a packaged app reads `file://`; `app.getAppMetrics()` and `footprint`; Mac Studio M4 Max dev build of `f6894a6fd`'s code, 2026-12-02. Signed in: a dev app on the owner's shared home with its own brain and socket, sync off, the owner's ADE project, nothing sent, because an isolated home cannot sign in without the owner's own browser sign-in, which would also add a device to the account. Signed out: isolated home. `no-github.cjs` and `no-agents.cjs` loaded, other agents running, not the baseline machine). With the bar (project menu, screenshot), same method, signed in, prod renderer, 2026-12-03 on `bb8caf8f7`: cold 327–339 ms (5 runs), warm 12–16 ms (6 runs), 259 MB RSS shown, 128 MB hidden, 0.001% CPU hidden | cold 1 s, warm 50 ms; 0% CPU hidden |
| DAEX Notch, watching for chats with DAEX behind another app: helper CPU and memory idle, a peek's cost; the window's renderer and main while it watches | peeks off: no helper runs (unless the quick prompt uses it); renderer 0.07%, main 0.17% | helper 0% CPU, 12 MB footprint idle (16 MB after a few peeks); one peek costs 0.4 s of CPU, all of it in the half second in and the half second out (0.01 s in the 3 s it stands still); renderer 0.13%, main 0.2%: the same within noise (`ps` CPU time over 30 s, `footprint`, release helper on a simulated notch, Mac Studio M4 Max dev build of `feat/daex-notch-system-design`, 2026-12-04, sync off, `no-github.cjs` and `no-agents.cjs` loaded, 10-session throwaway project, not the baseline machine) | helper 0% idle and 40 MB; a peek 1 s of CPU |
| PRs with running checks (3 spinners): frames drawn | 63/s | 30/s | 40/s |
| PRs with running checks: GPU swap time | 118 ms/s | 57 ms/s | 80 ms/s |
| Chat list cards: re-renders | ~15/s | 0 | 0 |
| Top bar: re-renders | 28 per 15 s | 1–4 per 15 s (1 per 15 s on `ade/account-desktop-b3-cto`, 2026-11-12, same as its base) | 5 per 15 s |
| Work area: re-renders | 30 per 12 s | 2 per 12 s | 5 per 12 s |
| React commits on Work while a chat streams | — | 5.3/s | 10/s |

### Onboarding tour

The guided tour after first-run setup (`components/onboarding/tour/`). Mac
Studio dev build on its own socket, CDP 9233, 1.1× zoom, nothing streaming,
2026-10-21 on the `ade/onboarding-tiers-planning` branch; not the baseline
machine. `cdp.mjs metrics` and `gpu-trace.mjs`, 4 s windows from a Next click.

| Metric | Before (first tour) | Baseline | Ceiling |
|---|---|---|---|
| Step change between read steps: frames drawn / GPU | 187–217/s, 183–212 ms/s | 38/s, 35 ms/s | 60/s, 60 ms/s |
| Step change into a do-it step (pulse + click): frames drawn / GPU | — | 71/s, 76 ms/s | 100/s, 110 ms/s |
| Step change: main-thread work | 14–19 ms/s | 16–20 ms/s | 30 ms/s |
| Card showing, idle: main-thread work | 2.9 ms/s | 2.4 ms/s | 5 ms/s |
| Paused pill, idle: main-thread work | 4.5 ms/s | 2.5 ms/s | 5 ms/s |

### Processes (CPU and memory)

Measured with `process-cpu.sh` over 15 s on Work, idle, with 2 chats
streaming in the background, perf runs off.

| Process | Baseline CPU | Baseline RSS | Ceiling |
|---|---|---|---|
| Electron main | 10.5% | 120 MB | 15%, 200 MB |
| GPU | 3.4% | 64 MB | 10%, 150 MB |
| Renderer | 17.4% | 131 MB | 25%, 300 MB |
| Brain (`cli.cjs serve`) | 4.5% | 55 MB | 10%, 250 MB |

### Window wallpaper (scene picture)

GPU process physical footprint (`footprint -p`) with a picture scene against
the plain background, 2560×1440 window, the screen reported as 2560×1440 through
CDP `Emulation.setDeviceMetricsOverride` (`screenWidth`/`screenHeight` only),
each state after a reload and a forced GC, 3 rounds, median. The renderer's
footprint moved ±40 MB between identical reloads, so it is not a usable signal
here. Mac Studio M4 Max, isolated first-run dev app, nothing else open in it,
2026-10-25.

| Picture on a 1440p screen | Before | Baseline | Ceiling |
|---|---|---|---|
| Standard picture (3840×2400 file before, 2560×1600 copy now), over plain | +25 MB | +11 MB | +20 MB |
| Ultrawide picture (5120×1440, unchanged) | +21 MB | +20 MB | +30 MB |

### Idle, no chats, 5 min (background work)

The dev app on Work with no chat running, one window, DevTools closed, 150 s
after launch, then a 5-minute window. Child processes are counted with
`spawn-trace.cjs` loaded into the app and its brain, and summarized with
`spawn-report.mjs`; a process sampler (`process-cpu.sh`) misses them because
each lives for tens of milliseconds. Their CPU is the count times the measured
cost of one run (`gh auth token` 54 ms, `ps -axo` 17 ms, `git status` 66 ms,
most other git 9–12 ms). Measured 2026-10-20 on `2f8c10383` against its parent,
back to back, on a Mac15,6-class machine with five other dev apps and agents
running, the ADE repository open, and its lanes changing under other agents.

| Metric | Before (`45458b44e`) | Baseline | Ceiling |
|---|---|---|---|
| Child processes started (app + brain) | 762 per 5 min (152/min) | 293 per 5 min (59/min) | 400 per 5 min |
| `gh auth token` runs (brain, one per GitHub credential read before) | 207 | 5 | 12 (one per 30 s TTL) |
| Machine-wide `ps` runs (Electron main, resource usage sampler) | 152 (every 2 s) | 30 (every 10 s while calm) | 40 |
| CPU in those child processes | ~6.4% of a core | ~1.2% of a core | 2% |
| Electron main / brain process CPU (`process-cpu.sh`) | 1.7% / 4.3% | 1.3% / 4.4% | 15% / 10% (the Processes table) |
| Brain resource-pressure sample (`resourcePressureMonitor.ts`, machine brain, on the existing 5-minute watchdog tick): child processes and brain CPU per tick | — (new) | 1 `sysctl` per 5 min on macOS (1.2 ms each), 0 on Linux, 0 on Windows unless under 15% of memory is free; 2.4 ms brain CPU per tick; an episode (at most one per breach, re-armed after 30 healthy min) adds 3 spawns (`ps`, `ps`, `footprint`) and ~1.3 s off the loop. Micro-measured with `vite-node` (20 ticks, real readers) on a Mac16,9 (M4 Max), 2026-11-06; the app-level `spawn-trace`/`process-cpu.sh` pass was not run (no dev app or brain may run in this lane) | 2 spawns per 5 min; 10 ms per tick |

What is left is mostly git run by the brain as lanes change (`git remote
get-url`, `worktree list`, `rev-parse` from the lane list and the search
index's lane re-index) and a `launchctl print` service probe every 15 s
(5 ms each). On a repository nobody else is changing, the git share should
be far smaller; it was not measured that way.

On 2026-12-02, a five-minute simulated renderer run on Linux compared the
desktop responsiveness badge change with `ed9ab41fe`. It measured 10 resource IPC reads
while calm and 150 under sustained reported CPU load, both before and after.
The new badge observes Chromium long tasks and schedules a recovery timer only
during an incident. The macOS process-spawn row above retains its measured
machine baseline.

### Chat and typing

| Metric | How | Before #1560 | Baseline | Ceiling |
|---|---|---|---|---|
| Switching to a chat: time until settled | `chat-switch.mjs` | 247 ms | 56–172 ms | 250 ms |
| Switching to a chat: longest task | `chat-switch.mjs` | — | 77–100 ms | 120 ms |
| Renderer work per keystroke (dev) | `keystroke-trace.mjs` | — | ~4.5 ms (style 2.3, script 1.6) | 8 ms |
| Input to next frame, 10k plain draft with ultrathink (dev) | CDP input-to-next-rAF, 120 keys/run, 3 runs; 2026-10-16 at `d36087c5b` | — | p50 3.4 ms; p90 4.1–4.2 ms (1327×800, throwaway project, no model messages) | 8 ms |
| Composer prompt history search, warm (dev) | CDP from the shortcut or filter input to the second animation frame, 10 samples after two warm-ups. 300 synthetic prompts, 60 visible results before filtering, one after. Mac Studio M1 Max, 1327×800, sync off, 2026-11-26 at `d9fc43584` | — | Open median 34.3 ms, worst 45.1 ms. Filter median 33.4 ms, worst 34.5 ms. | — |
| Work row Settle / Snooze / Wake / Un-settle: click to the row changing (dev) | CDP: click the row's own button (Snooze picks the first menu row), then poll each animation frame until the row leaves or changes; a local shell on the local brain, 5 runs each. Measured on Windows 11 (Ryzen 9 7950X3D dev build, 2026-11-28, branch `ade/snooze-button-lag-fix`, ADE-304/ADE-279), not the baseline machine | Settle 109–110 ms, Snooze 111–128 ms (waited for the write, its change event and a list re-read; a row on another machine waited for the ~10 s union re-read) | Settle 7–12 ms, Snooze 19–21 ms, Un-settle 9–13 ms and Wake 7–11 ms (clicked in the Settled and Snoozed groups); a refused settle is back with its reason in 26 ms. The row no longer waits on the write (`state/sessionLifecycleOptimism.ts`), so a slow or remote machine does not move this number | 50 ms |
| Keystrokes slower than 16 ms (dev) | `typing.mjs` | — | 8 of 80 events | 16 of 80 |
| Component renders for 20 typed characters, median and worst of 3 (browser mock, dev) | `composer-typing-renders.mjs`, real transcript loaded; 2026-10-29 on `46c4fcff9` (the composer change; PR #1985) | 1,267 / 1,268 | 135 / 135 (composer 4 per key, plus one sidebar draft-indicator update) | 166 |
| Work chat switch, warm, dev app on the owner's real ~/.ade with two other machines connected: first changed frame median / worst long frame; component renders per switch | `interaction.mjs chats 4` (3 alternated pairs), `chat-switch-renders.mjs 9333 8`; 2026-10-29 on `20465883b` (PR #1985) | 55-65 / ~86 ms; ~2,000 renders | 50-57 / 53-70 ms; 1,235 renders | 60 ms first frame |
| Renderer busy per keystroke (production build, headless) | `scripts/perf-chat-stream.mjs` harness | 12–15 ms | 12–15 ms | 16 ms |
| Streaming: cost per event (production build) | `scripts/perf-chat-stream.mjs` | 8.1 ms | 7.7 ms | 10 ms |
| Chat code palette preparation for 300 blocks in one light theme | In-process Node 24 benchmark of Shiki theme data and cache lookup, warm median of seven samples, Mac Studio M1 Max, 2026-11-26 (PR #2633, base `18873d156`). Excludes theme resolution, Shiki initialization and rendering. | Solarized Light 1.43 ms. DAEX Light used the stock theme. | Solarized Light 0.20 ms, DAEX Light 0.17 ms. Reuse the contrast-adjusted palette for subsequent blocks. | — |
| Shell code block Run control (mounts on first hover or focus): renderer task per streamed event / first rows, dev build, a 21,670-event transcript with ~300 shell blocks, interleaved A/B | `scripts/perf-chat-stream.mjs --stream 400 --rate 30`; Mac Studio M4 Max, 2026-11-02 on `921f81d9e` (PR #2027), not the baseline machine | 3.48–4.73 ms; 2.87–3.26 s (without Run) | 3.80–4.40 ms; 2.98–3.22 s (no measurable change) | 10 ms |
| Session replay recording (analytics on; `renderer/lib/sessionReplay.ts`): renderer task per streamed event / renderer CPU while streaming; Work idle with no input, main-thread work / JS heap after GC | Browser mock + headless Chrome, `scripts/perf-chat-stream.mjs --stream 400 --rate 30` on a 580-line real transcript, 3 alternated pairs; idle: 20 s of `Performance.getMetrics` after 15 s settle, 2 pairs; replay pointed at a local mock PostHog. Mac Studio M4 Max, 2026-11-02 on `387f683d5`, not the baseline machine | off: 5.20–5.59 ms, 24.8–26.1%; idle 5.0–5.1 ms/s, 98 MB | on: 5.84–6.50 ms (+14%), 25.2–27.9%; idle 5.8–6.2 ms/s (+18%), 105 MB. With a click every 2 s idle is 7.3–7.5 ms/s (each interaction flushes a compressed chunk) | 10 ms per event; 30 ms/s idle |
| Sponsored reply slot (`SponsoredReplySlot`, under the last finished reply; renders nothing on a chat on the person's own machine): renderer task per streamed event / script per event / renderer CPU | `scripts/perf-chat-stream.mjs --stream 400 --rate 30`, browser mock, a 2,291-line real transcript, 3 alternated pairs with the slot switched off by a local edit; Mac Studio M4 Max, 2026-11-22 on branch `ade/ade-cloud-ads-gravity`, not the baseline machine | without: 3.79 / 3.96 ms (one noisy 5.41), 1.97–2.40 ms, 16.7–22.3% | with: 3.90–4.21 ms, 2.00–2.09 ms, 17.3–18.6% (no measurable change) | 10 ms per event |
| Session replay text masking (`maskTextFn` reads the nearest `data-ph-unmask`/`data-ph-mask` and scrubs shown text; was rrweb's built-in star-out): rrweb full snapshot of a Work-like page (580 chat messages, 40 lanes, sidebar, 4 banners) / renderer task per streamed chat event | Headless Chrome, rrweb from `posthog-js/dist/posthog-recorder` with the real `sessionReplay.ts` masking functions (stores stubbed with 40 lanes), 400 streamed span appends, 8 alternated pairs; Mac Studio M4 Max, 2026-11-03 on `a56a0262d` plus this change, not the baseline machine. The browser-mock `perf-chat-stream.mjs` row above was not re-run | 25.3 ms (21.0–33.8); 0.108 ms (0.089–0.114) | 26.5 ms (24.2–31.2, +5%); 0.113 ms (0.099–0.125, +4%) | within the replay row's 10 ms per event |

### Composer pickers

`SCREENCAST=1 interaction.mjs pickers 8`, warm rounds, two runs, on the Work
composer of a new chat (dev build, 2026-10-14, on `e3bf1ff82` plus the picker
redesign). "Before" is the same app session with the pre-redesign pickers.
`SCREENCAST=1` keeps a covered dev window drawing; without it a hidden window
draws no frames and every row waits out its cap.

| Metric | How | Before | Baseline | Ceiling |
|---|---|---|---|---|
| Model picker: open to first frame | `interaction.mjs pickers` | 83–88 ms | 80–82 ms | 110 ms |
| Model picker: long frames while opening | same | 57–67 ms | 65–66 ms | 85 ms |
| Model picker: switch provider rail (Cursor, 5 sub-tabs) | same | 59–63 ms | 42 ms | 80 ms |
| Model picker: switch provider rail (Anthropic) | same | 22–24 ms | 22 ms | 40 ms |
| Effort picker: open to first frame | same | 25–26 ms | 23 ms | 40 ms |
| Permission picker: open to first frame | same | 12–15 ms | 13 ms | 30 ms |

Opening the model picker is mostly React mounting the panel in the dev build
and Radix placing it (two forced layouts). Its rows are a fixed 50 px so the
virtual list never measures them; rendered rows are kept to one screen plus
four. A popover's open/close animation applies to the popper wrapper's child
only: a descendant selector made every nested Radix part with `data-state`
(each row's context-menu trigger) fade out and back on each open.

### Brain and services

Run without the app (`scripts/perf/service/`).

| Metric | Bench | Before #1560 | Baseline | Ceiling |
|---|---|---|---|---|
| `ade` command startup, agent shim path (Electron-as-node, `cli.cjs` 27 MB, one brain round trip): `--version`, `lanes list`, `chat list`, `chat note` (a rejected note, same round trips). Before: no compile cache on the shim, and every command evaluated all of `bootstrap.ts` | one-off spawn loop (11 alternated rounds per bundle), a throwaway project on a dev brain with its own socket (no bench file yet). Mac Studio M4 Max, 2026-11-09 on `d41ee85de` + this branch, load average 5-8, not the baseline machine | `--version` 346 ms, `lanes list` 375 ms, `chat list` 385 ms, `chat note` 377 ms (min 339-369); the shim set no compile cache | 100 ms, 132 ms, 123 ms, 124 ms (min 97-122, slowest round 139 ms). The same commands with `NODE_COMPILE_CACHE` set before and after (the launcher in `bin/ade`): 206 -> 100, 234 -> 132, 243 -> 123, 234 -> 124 ms. A warm compile cache alone: 346 -> 206 ms (-40%). The first call after a brain start also stops waiting on the brain's icon worker (350-480 ms, 128 ms with no worker). `bootstrap.ts` still loads on the commands that start an agent or a runtime | proposed, needs approval: 150 ms |
| `machine_stats.get` (CPU over a 200 ms sample, memory, disk; `ps`, `pmset`, `vm_stat` at most every 15 s; CLIs, Xcode, simulators at most every 3 min, in the background) | one-off `tsx` call of `createMachineStatsReader` (no bench file yet) | — | cold 206 ms (the CPU sample), cached 0 ms; 0 runs while nobody asks (Mac Studio M4 Max, 2026-10-30, not the baseline machine) | not set yet; needs approval |
| Android emulator sweep (each brain with an Android service, every 5 min: the owner file, the discovery folders, and one `ps` for start times only when there are records) and the memory guard before each emulator start (`sysctl`, two `vm_stat`s 2 s apart, `ps` + `footprint` for the running emulators) | one-off `tsx` loop over `createAndroidEmulatorLifecycle().sweep()` against this machine's real discovery folders (no bench file yet) | — (no sweep, no guard read) | sweep: 0.06 ms wall / 0.08 ms CPU with no records and 0 processes started; 2.4 ms wall / 2.0 ms CPU and 1 `ps` with a record; at most 12 sweeps per hour, so ≤ 1 extra process per 5 min (spawn row above: 293 → ≤ 294). Guard: 2.0 s wall (the paging sample), 0.1 s for the emulators' memory, once per start only. "Last used" writes the owner file at most once a minute per emulator; a touch costs < 1 µs (Mac Studio M4 Max dev build, 2026-11-06, branch `ade/unreleased-issues-triage-before-stable`, not the baseline machine) | not set yet; needs approval |
| Lane status: comparing against `origin/<base>` when the local base only trails it (`resolveCompareBase` in `laneService.ts`) | one-off `git` timing in this repo, 20 runs (no bench file yet) | — | per lane-list refresh at most 1 extra `rev-parse` of `origin/<base>` for all lanes on that base (11.8 ms median, shared through the volatile git cache), plus 1 `rev-list --count` per new pair of base commits (12.6 ms, then memoized); 0 per lane (Mac Studio M4 Max, 2026-11-09, `ade/ade-mcp-client-fixes`, not the baseline machine) | not set yet; needs approval |
| `.env` tip signal: `listIgnoredDotenvFiles` (`projects/projectRemovalState.ts`), the ignored `.env*` files of the main checkout, on the lane dependency status | one-off timing in the brain (no bench file yet) | — (no scan) | one async `git` process per dependency-status refresh of the main checkout, cached, never per render. ADE main checkout: 1 file, first run 276 ms, warm median 101 ms (58–214 ms) at load average 28; a small repo: 7 ms (Mac Studio M4 Max dev build, 2026-11-17, branch `ade/ade-without-a-computer-final` at `40bf63a5d`, not the baseline machine) | not set yet; needs approval |
| Files quick-open index build (this repo) | `file-index.bench.mts` | 17.5 s, ~540 git processes | 120–183 ms, 1 git process | 500 ms |
| Quick-open lookup | `file-index.bench.mts` | — | 2–13 ms | 50 ms |
| Project registry: one read per project (35) | `registry-read.bench.mts` | 360 ms | 0.3 ms. 2026-12-03, MacBook Pro, 51 projects, branch `fix/renamed-repo-followups`: one `list` 0.21 → 0.22 ms, one `get` 0.21 → 0.22 ms (within noise; a record reads its origin from its config file when the file settles it alone, cached 5 s, never git) | 5 ms |
| Recent-project summary: one pass over the recents, each opening its project database (10 real recents, 6 with an `ade.db`) | one-off in-process `vitest` loop over `inspectRecentProject` (no bench file yet) | — | 0.5 ms (25.3 ms before the memo, PR #1661) | 5 ms |
| Machine roster, warm (11 projects, 23 chats) | `roster.bench.mts` | 43 ms | 2.5–4.2 ms | 10 ms |
| Machine roster, cold | `roster.bench.mts` | — | 70 ms | 150 ms |
| Reading a 10 MB request, Content-Length framed | `rpc-read.bench.mts` | 240 ms | 10.8 ms | 30 ms |
| Reading a 10 MB request, JSONL | `rpc-read.bench.mts` | 99 ms | 8.7 ms | 30 ms |
| CLI PATH lookup once its cache has expired | `shell-path.bench.mts` | 1,265 ms | 2–11 ms | 20 ms |
| Idle chat runtimes: 5 chats (3 Claude Haiku, 2 Codex), one turn each, then idle; agent processes held under the brain (count, RSS) | one-off headless brain on a throwaway `ADE_HOME` and scratch project, process tree sampled every 30 s for 11 min (no bench file yet) | 20 processes, 0.7–1.1 GB, until 4.5–5 min idle; 0 by 5.5 min | 20 processes until 2 min idle; 0 by 3.5 min (ademark-idle-shutdown, 2026-10-20, not the baseline machine; measured before #1838, when each Codex chat had its own app-server) | not set yet; needs approval |
| Codex turn after an idle teardown: new (uncached) input tokens, against a warm turn's 205–215 | same run, two turns per chat after the idle window | 2,520 and 8,121 on the first turn, then up to 5,832 on the next | 223–255 on both turns | not set yet; needs approval |
| Claude turn after an idle teardown: prompt-cache read / write | same run | ~47.7k read / 67–780 written (no miss) | ~47.7k read / 930–3,528 written (no miss) | not set yet; needs approval |
| Brain cold start, spawn of `cli.cjs serve` to `ADE brain listening` (throwaway home, `--no-sync`): no compile cache → the service's compile cache; median of 9 pairs, two sessions | `brain-start.bench.mts` | — | 2,725 → 2,498 ms and 2,737 → 2,525 ms (perf/brain-compile-cache) | not set yet; needs approval |
| Settings › MCP servers: scan of the provider CLI configs (169 KB `~/.claude.json`, 17 KB Codex `config.toml`; runs in Electron main, twice per page open) | one-off `tsx` loop over `scanProviderMcpConfigs`, 20 runs (no bench file yet) | — | 4–6 ms, 18 ms cold | 25 ms |
| MCP App: file one app with the chat (218 KB page, its record, and the prune of a 40-app chat; `mcpAppStore.write`, runs in the brain once per tool call that has a page) | one-off `tsx` loop, 60 runs (no bench file yet) | — | 0.9–1.7 ms; reading one back 0.1 ms | 10 ms |
| MCP App: tool result to transcript card (list lookup, `resources/read` through the live session, file, emit), 6 KB page | timestamps of the `tool_result` and `ade_card` events in a dev-brain transcript, Claude ×4 and Codex ×2 | — | 2–10 ms (Claude, first call of a session reads the tool list); 2 ms (Codex) | 100 ms |
| Antigravity session logs (agy 1.5 SQLite, `antigravitySessionLog.ts`): the import list of agy conversations (`discoverAntigravitySessions`, limit 200), and the background watcher's reads (idle tick: two `stat` calls every 2 s while a subagent or a daemon command is open, and for 90 s after one settles; a read after a change, plus a one-row status read per open daemon command; the read at each turn's end; one preview page) | one-off bundle of the real modules run with ADE.app's Electron as Node over 252 real agy 1.4.7 logs; MacBook Pro M3 Pro, 18 GB, load average ~4, 2026-11-12, branch `ade/antigravity-agy-cli` (not the baseline machine) | list: 560-605 ms cold, longest event-loop block 86 ms; 247 ms warm (every open read every log twice) | list: 250-440 ms cold, longest block 22-32 ms (yields every 10 reads); 1.8-2.1 ms warm (each log's read and record kept while its mtime and size hold). Watcher: idle tick 2.8 µs; read after a change 0.35 ms median, 1.1 ms max; turn-end read 0.37 ms median, 2.8 ms max; preview page 0.41 ms median, 2.4 ms max | list warm 10 ms, cold block 50 ms (approved by the owner 2026-11-12) |
| Chat search across 37 registered projects (2,000 chat docs each, every doc a hit) | `search-fanout.bench.mts` | not from #1560: until 2026-10-13 the search loaded every project and blocked the brain past its 30 s watchdog | 325–341 ms, longest event-loop block 10 ms | 800 ms, block 50 ms |
| Apple stream relay, one viewer, 2.5 Mb/s 60 fps stream, second half of a 30 s run: delay from the relay's send to the viewer (p50 / p90 / p99), frames delivered per second, and delta frames delivered ahead of a keyframe (checked by sequence number). 1 Mb/s 40 ms link, plus a fast Wi-Fi link that stalls 250 ms every 2 s | `apple-stream-pacing.bench.mts` | not paced (no acks, as before): 1 Mb/s 34.9 s / 43.9 s / 45.8 s, still growing; Wi-Fi stalls 9 / 70 / 239 ms, 57 fps | paced (the viewer acks): 1 Mb/s 52 / 73 / 240 ms, 58 fps, cap 2500 → 540–675 kb/s; Wi-Fi stalls 8 / 43 / 236 ms, 60 fps, 2 frames skipped; 0 undecodable throughout (also 600 kb/s 120 ms: 133 / 319 / 392 ms; 5 Mb/s 20 ms: 30 / 31 / 162 ms, no skips) | proposed, needs approval: p50 100 ms, p90 350 ms, ≥ 50 fps, 0 undecodable |
| Apple pane, 3D view of an iPhone Duo (inner display, 2007×2853 frame), the simulator scrolling continuously (an agent drag every ~0.5 s), 20 s average: dev Electron renderer / GPU process CPU. The screen texture now follows the pane's size up to 1,600 px on its long side (was a fixed 512 wide, soft on Retina and in renders) | `ps` sampling (`%cpu` of the worktree's `--type=renderer` and `--type=gpu-process`), same window, same pane size, back to back; the chat UI was live in both runs (idle reads 24–28% / 50–61%) | 512: 36.6% / 64.4% | 1,600: 45.0% / 75.1% (Mac Studio M4 Max dev build, 2026-10-22, not the baseline machine) | not set yet; needs approval |
| `sessions.list` handler, 617 chat metadata files (synthetic, sized like a real project: 8.1 MB, p50 4.4 KB, p90 34 KB, max 152 KB). Chat-scoped (a chat pane's shells, per chat switch) / lane (`limit 200`) / unscoped (`limit 500`); median of 7 runs in each of 3 processes | `session-list.bench.mts` | — | chat-scoped 226 → 13 ms; lane 102 → 78 ms; unscoped 235 → 191 ms (main → head, with the orphan repair; medians of 3 interleaved processes). Chat metadata reads per call 500 → 0, 222 → 137, 500 → 351 | proposed, needs approval: chat-scoped 25 ms, lane 120 ms, unscoped 250 ms |
| Onboarding discovery: first-run setup's project discovery (`app.discoverOnboardingProjects`, 460 agent folders → 12 projects, 11 providers) and one cold chat list (`app.listOnboardingProjectChats`), Electron main event loop. Mac Studio M4 Max, 2026-10-21, this branch (not the baseline machine) | one-off `vite-node` script on this machine's real provider history, 1 ms interval probe + `monitorEventLoopDelay` (no bench file yet) | — | discovery: longest main-thread block 2,742 → 7 ms, total 4.7 → 5.5 s (now in a child process; the extra is its start); cold chat list: block 769–957 → 3–7 ms, total 0.85–1.7 → 1.1–1.9 s; a list after discovery 0 ms (kept in main) | proposed, needs approval: longest main-thread block 50 ms |
| Idle-lane build output cleanup (storage doctor step `fs.lane_build_output`, at most once a day): one run over a throwaway 8-lane project (git `ls-files`/`status`/`check-ignore` per lane, one `lsof -d cwd`, 8 folders removed); and the shared disk accounting (`diskUsage.measureTree`, allocated blocks + hard-link tally + pnpm store skip) against the old `stat.size` walk on this lane's `apps/desktop/node_modules` (114,573 files). Mac Studio, 2026-10-25, load average 400–800 from other agents' typechecks (not the baseline machine) | one-off `tsx` scripts driving `createStorageInsightsService` and `measureTree` (no bench file yet) | — | sweep 3.6 s for 8 lanes; accounting 3.6–9.2 s new vs 5.4–6.7 s old over 3 interleaved rounds (same file count, 3.10 GB allocated vs 2.77 GB length), longest event-loop gap 131 ms under that load. 2026-11-05 (Mac Studio M4 Max, load average ~7, at `237f83f8e` + storage-numbers): the accounting's queue no longer shifts its whole list per batch, 1.33–1.70 s → 0.90–0.93 s over 3 interleaved rounds on 119,717 files (3.25 GB, same result), longest event-loop gap 4–5 ms | sweep within its own 15 min budget; accounting within 25% of the old walk (approved by the owner 2026-10-26) |
| Storage page open and background lane sizing. Page open: `getSnapshot({ forceRefresh })` for the ADE repository (19 lane folders, 125 GB of them; project on an external APFS volume, DAEX home and temp on the internal disk). Lane sizing: the pass that measures every lane folder in full (`laneSizes`, `measureTree` with no entry cap, 4 folders at a time, 250 ms between lanes; at most every 12 h from the storage doctor, after boot for lanes never measured, and from Check again). Mac Studio M4 Max, 2026-11-05, load average ~7 (not the baseline machine) | one-off `vite-node` script driving `createStorageInsightsService` on a copy of the project database, 1 ms interval probe + `monitorEventLoopDelay` (no bench file yet) | page open 7.0 s cold / 4.0 s warm, longest event-loop gap 497 ms cold / 44 ms warm; lanes shown as ≥ 3.6 GB (`du`: 125.3 GB, 52 s) | page open with no lane measured yet 6.5 s / 4.1 s, gap 520 / 48 ms (unchanged); once measured 1.5 s / 1.5 s, gap 47 / 46 ms, lanes 125.32 GB; lane sizing pass 66 s for 17 lanes (3.02 M files, longest lane 4.8 s), longest event-loop gap 47 ms | proposed, needs approval: page open within the old row (no slower than before); lane sizing gap 50 ms |
| Lane archive rules: one lifecycle scan (`runLifecycleScanNow`) over a throwaway 10-lane project (local bare `origin`, every lane idle 10 days, 10,000 files of `node_modules` each; 2 lanes due to archive). Before: `laneService.list` with status, then per lane `getReclaimRisk` (git status, `rev-list`, `ls-remote` against the local origin, a full folder measure). After: database activity first, then `getAutoArchiveFacts` (status, reflog, `merge-base`, `rev-list`) for due lanes only. Mac Studio M4 Max, 2026-11-05, at `237f83f8e` (not the baseline machine). Re-measured 2026-11-06 after the rules moved to days and gained the archived-lane rules (free up space automatically, delete after): same project, same machine, "Archive idle lanes after 1 day"; then with every rule on (archived lanes not yet due cost one `existsSync` each; a lane that is due costs one `getAutoArchiveFacts` plus the removal itself) | one-off `tsx` script driving `createLaneService` + `createStorageInsightsService` (no bench file yet) | 958–2,159 ms (3 runs; a network `ls-remote` per lane adds its round trip on real projects) | 166–182 ms (3 runs). 2026-11-06, uncommitted on `237f83f8e`: before the change 165–175 ms, after 166–173 ms; every rule on 168–178 ms (3 runs each) | proposed, needs approval: 500 ms for 10 lanes |
| Inline image fitting off the event loop (`fitImageForProviderInline` for a turn's pasted images on every inlining provider, `encodeDisplayImage` for artifact display copies; worker threads in `providerInlineImageWorkerPool.ts`): event-loop time while 4 real screenshots (2100–3004 px PNG, 0.9–1.5 MB) are fitted one after another; a mixed set (8.7 MB translucent 3000×2000 PNG, 14 MB 4032×3024 JPEG, two RGB PNGs); 4 display copies. Linux DAEX Cloud lane computer (4 vCPU, 16 GB), Node 24.22.3, 2026-11-25, other agents running (not the baseline machine) | one-off esbuild bundle of `providerInlineImage.ts` with the worker bundle beside it (and a Node SEA with it as an asset), 5 ms interval probe + `eventLoopUtilization` (no bench file yet) | screenshots: loop busy 1,506–1,955 ms, longest block 158–228 ms (all 4 at once: 409 ms); mixed: busy 3,988 ms, longest 1,868 ms (the JPEG decode); display copies: busy 2,953 ms, longest 1,733 ms. The cloud brain once logged 2.9 s in one run (`brain.stall_profile`) | screenshots: busy 18–57 ms, longest 2–6 ms (one 68 ms gap under load), wall time unchanged (1.5–2.4 s; all 4 at once 0.9 s on two workers), identical bytes; mixed: busy 99 ms, longest 5 ms; display copies: busy 72 ms, longest 6 ms; SEA: 32 ms / 4 ms | longest event-loop block 50 ms (approved by the owner 2026-11-25) |
| DAEX Scouts host in the brain (`services/bots/`): idle brain CPU and RSS with no scout hosted here (the bots scope never starts: no runtime, no `bots/state` folder, no timer, poll or child process) and with one scout hosted (its scope runtime boots at brain start and holds the scout's one chat) | one-off headless dev test machine on a throwaway home (`--dev-test-machine`, sync on, `no-github.cjs`, `no-agents.cjs`, every outside host blocked), the same brain and home both sides, `ps` every 10 s for 240 s from 2.5 min after start (no bench file yet) | — (new) | no scout here: 0.22–0.24% CPU, RSS 52–87 MB (median ~68 MB); one scout hosted: 0.22% CPU, RSS 64–105 MB (median ~95 MB), so about +25 MB for the scope runtime and 0 extra CPU or processes at idle. A project's CTO adds nothing (it lives in its project runtime). Mac Studio M4 Max, Node 26.3, 2026-12-03, not the baseline machine | not set yet; needs approval |

On 2026-10-19, a focused Node 22 harness compared the existing 5-second
desktop poll with the brain poll after this change. Both used the same activity
summary over 35 registered projects (12 booted), with no active work, for 15 s:
the old desktop loop used 0.711% process CPU for 3 summary reads; the brain loop
used 0.082% for 4 reads. This is a service-only sample, not a full DAEX process
benchmark. The default remains `never`, so the brain adds no poll in the normal
idle baseline above; the enabled path moves the existing poll to the brain and
keeps its 5-second cadence.

### Agent prompt (Hello Tax)

Input tokens on the first turn of a chat whose only message is `hi`, DAEX versus
the bare CLI in the same folder (this repo's lane worktree), same model, same
provider home. DAEX side: a Work chat on a dev brain with its own socket
(`daex new chat --provider … --prompt hi`); bare side: the pinned CLI run by hand
with stdin closed. Claude: Haiku 5.5, CLI 0.3.300, `CLAUDE_CONFIG_DIR` set to
DAEX's account home, `claude -p hi --model haiku --output-format json`, usage of
the first assistant message in the transcript (input + cache write + cache
read). Codex: `gpt-6-luna`, CLI 0.162.1, `codex exec --json -m gpt-6-luna hi`,
the first `token_count` in the rollout. Mac Studio, 2026-10-20, on top of
`0d9211fd1` (not the baseline machine). Per-section sizes came from the request
bodies, captured through a local pass-through proxy (`ANTHROPIC_BASE_URL`).

| Metric | Bare CLI | Before | Baseline | Ceiling |
|---|---|---|---|---|
| Claude chat, first turn (`hi`) | 30,624 | 63,575 (+32,951) | 39,369 (+8,745) | +11,000 over bare |
| Codex chat, first turn (`hi`) | 27,716 | 32,324 (+4,608) | 30,258 (+2,542) | +3,200 over bare |
| Computer-use block in the first message (Mac host, lane screen available) | — | 9,775 chars with the lane directive | 2,629 chars with the lane directive | — |

Per-turn cost on the providers that have no instruction channel but the user
turn, or that got DAEX's guidance in both places: growth in input tokens from
turn 1 (`hi`) to turn 2 (`ok`), read from DAEX's own `done` usage. Before:
this repo's lane on the shared home (2026-10-20). After: a throwaway
`ADE_HOME` and scratch project (the isolation rule forbids the real one); the
growth does not depend on the repo, and Grok's own history shows turn 2 is the
bare `ok`. Droid (no API key here), Cursor (rate-limited), Kimi, Qwen and Muse
(not signed in) could not be measured.

| Metric | Before | Baseline | Ceiling |
|---|---|---|---|
| Antigravity, turn 2 growth | +5,254 | +670 | +1,000 |
| Grok, turn 2 growth (Grok's own per-turn reminders are ~900 of it) | +2,733 | +1,020 | +1,300 |
| Pi, turn 2 growth | +1,593 | +56 | +200 |
| Copilot, turn 2 growth | +818 | +44 | +200 |
| Claude, a second new chat in the same lane: tokens written to cache | 26,384 | 0 (40,916 read) | — |

Ceilings in the two tables above approved by the owner on 2026-10-20.

Most of the Claude gap was `ENABLE_TOOL_SEARCH=auto`, which DAEX forced on
every query: "auto" only defers tool schemas once they pass a share of the
context window, so every schema went inline. The bare CLI measured 30,624 with
the variable unset or `true`, 45,010 with `false` and 48,454 with `auto`. A
brain started from an older DAEX's shell inherits the variable, so DAEX now drops
it from the query environment.

Not DAEX's: the `## Skills` listing Codex builds itself (~23k chars here), the
claude.ai connector tools and `AskUserQuestion`/plan-mode tools the SDK adds in
streaming mode, and project or user skills DAEX lists for Claude (this
machine's `~/.codex` skills were 4.9k chars). A small repo pays the same
DAEX addition on a smaller base: bare Claude in a one-file repo was 22,525.

### Desktop start-up (main process)

Unpackaged build (`apps/desktop/electron.cjs` → `dist/main/main.cjs`), Electron
41.5.0 on Node 24.15.0, medians of 18 launches (two blocks of 9). Spread is the
standard deviation of the 18 values. Command: `scripts/perf/desktop-main-start.mjs`.

| Metric | Bench | Before | Baseline | Ceiling |
|---|---|---|---|---|
| Process start to bundle evaluated, no compile cache (`--mode off`; sd 14 ms) | `desktop-main-start.mjs --mode off` | — | 734 ms | not set, needs your OK |
| Process start to first window, no compile cache (sd 17–33 ms) | `desktop-main-start.mjs --mode off` | — | 1023 ms | not set, needs your OK |
| Process start to first window, warm compile cache (sd 40 ms) | `desktop-main-start.mjs --mode warm` | 1027 ms | 881 ms | not set, needs your OK |
| Process start to first window, first launch after an update (`--mode cold`) | `desktop-main-start.mjs --mode cold` | — | 1114 ms | not set, needs your OK |
| Cursor sign-in snapshot on the launch status path (`buildProviderConnections` → `getCursorSdkAuthSnapshot`): reads `~/.cursor/sdk/auth.json` instead of importing `@cursor/sdk` on the main thread. Windows 11 bench, not the macOS machine above; Electron main not measured | one-off `node` loop, 3 cold processes, Node 22.13.1 (`import()` of the SDK, then the file read) | 411–815 ms (cold SDK import) | 0.2–0.3 ms (file read) | not set, needs your OK |

#### Electron 41.5.0 → 44.9.3

Measured 2026-10-25 on a test branch, Mac Studio
M4 Max (not the baseline machine), the same branch code on both, only the
Electron binary swapped (`ELECTRON_OVERRIDE_DIST_PATH`), `--use-mock-keychain`.
Start-up: `desktop-main-start.mjs --mode warm --runs 9`. Processes: an
isolated dev app (throwaway `ADE_HOME`, user data and project) idle on the
sign-in screen, `footprint` after 60 s.

| Metric | Bench | Electron 41.5.0 | Electron 44.9.3 | Ceiling |
|---|---|---|---|---|
| Process start to first window, warm cache (median; sd 10–11 ms) | `desktop-main-start.mjs --mode warm` | 626 ms | 556 ms | not set, needs your OK |
| Process start to bundle evaluated, warm cache (median) | `desktop-main-start.mjs --mode warm` | 403 ms | 338 ms | not set, needs your OK |
| Electron main / GPU footprint, idle | `footprint` | 170 MB / 79 MB | 170–181 MB / 54 MB | the Processes table |
| App renderer footprint, idle (wallpaper differed between the runs) | `footprint` | 436 MB | 467–473 MB | the Processes table |
| Clipboard history poll read (text + flavor list; async on 44) | one-off Electron loop, 200 reads | 0.042 ms | 0.056 ms | — |

#### Brain on Node 22.22 → 24.22

Same branch, machine and date. A headless brain (`serve --no-sync`) on a
throwaway `ADE_HOME` and scratch project, tool downloads off, idle for 30 s
after its socket appears; two runs each. Node 24's V8 sizes the young
generation by machine memory, so the release runtime is built with Node 22's
16 MB cap (`execArgv` in `build-static.mjs`).

| Metric | Bench | Node 22.22.2 (`cli.cjs`) | Node 24.22.1 (`cli.cjs`, no cap) | Node 24.22.1 release runtime, capped | Ceiling |
|---|---|---|---|---|---|
| Spawn to socket listening | one-off loop | 2,595–2,645 ms | 2,484–2,528 ms | 2,502–2,511 ms | — |
| Footprint, idle 30 s | `footprint` | 226 MB | 279 MB | 224–225 MB (264 MB uncapped) | the Processes table |
| CPU time, first 30 s | `ps` | 0.97–1.01 s | 0.70–0.71 s | 0.74–0.80 s | — |

### Network and remote (phone, remote desktop, wire bytes)

Not measured with the rest of this table: Mac Studio (Mac16,9, M4 Max, 36 GB),
macOS 27.0, Node 26.3, main at `e2f42f44c`, 2026-10-26, load average 9–35 (up to
eight other agent lanes building at once; every run held the machine-wide
heavy lock, so builds did not overlap runs, but idle agents did). Sync **ON**:
a measurement brain on its own fake HOME, socket and loopback port
(`scripts/perf/net/measure-brain.mjs`), never the installed brain. Links are
shaped by `scripts/perf/net/slow-proxy.mjs`: **3G** = 400 kbps
each way, 400 ms RTT, **LTE** = 10 Mbps / 60 ms, **LAN** = unshaped. Dataset:
the seeded synthetic project (`make-synthetic-project.mts`: 1,000 chats, 20
lanes, a 1,000-turn chat of 10 MB). Medians of 3–6 runs, interleaved by profile.
How to run each: `scripts/perf/net/README.md`.

**Phone** (`phone-sync.bench.mts`, the iOS hello and request sequence; *cold* =
paired, nothing cached; *reconnect* = after a 5 s drop, caught-up replica,
roster seq, lane signature and chat cursor kept):

| Metric | 3G | LTE | LAN | Ceiling (proposed, needs approval) |
|---|---|---|---|---|
| Cold: hello_ok | 1,549 ms | 207 ms | 11 ms | 3G 1,900 ms |
| Cold: Work usable (project-row gate, then lanes + work sessions) | 3,884 ms | 1,139 ms | 1,095 ms | 3G 4,800 ms |
| Cold: biggest chat's first page | 4,636 ms | 1,221 ms | 1,103 ms | 3G 5,800 ms |
| Cold: replica caught up | not within 120 s (5,932 of 6,363 versions left) | not within 120 s | not within 120 s | must finish; no ceiling yet |
| Cold: bytes down, whole connection, first 120 s | 476 KB (4.2 MB parsed) | 832 KB (7.3 MB parsed) | 828 KB (7.3 MB parsed) | — (bounded by the 120 s cap) |
| Reconnect: biggest chat's first page | 4,573 ms | 1,060 ms | 738 ms | 3G 5,700 ms |
| Reconnect: bytes down | 116 KB (1.1 MB parsed) | 113 KB | 112 KB | 145 KB |

Where the cold bytes go (3G, first 120 s): changesets 224 KB (139 batches,
11.3k rows), `brain_status` 137 KB (one ~850 B status after every ack),
roster 57 KB (636 KB parsed), command replies 20 KB, chat page 16 KB,
hello_ok 15 KB (77 KB parsed), catalog 5 KB. Reconnect: the full roster again
(57 KB), hello_ok (15 KB), the catalog again (5 KB), the chat page again
(16 KB: the `sinceSeq` resume did not apply), lanes/work replies (17 KB).
Catch-up pace: one batch per 400 ms tick, 250 rows; with a chat open, 64 rows /
64 KB. LTE and LAN deliver the same ~22.9k rows in 120 s, so the tick, not the
link, is the limit.

**Phone, real-scale database** (`replica-catchup.bench.mts`: the production
sync host over a copy of this repo's own `.ade/ade.db`, 74 MB,
`serverDbVersion` 78.4 M; lane and PR services stubbed, nothing touches a
worktree; numbers only):

| Metric | 3G | LTE | LAN | Ceiling |
|---|---|---|---|---|
| hello_ok | 1,400 ms | 206 ms | 8 ms | — |
| Replica caught up | not within 180 s (18.5k rows, 192 batches, 892 KB) | not within 180 s (40.7k rows, 353 batches, 1.77 MB) | not within 180 s (same 40.7k rows) | must finish; no ceiling yet |
| Reseed used | no | no | no | — |

**Remote desktop** (`desktop-remote.bench.mts`: the desktop's own paired
transport and RPC client; *connected* = socket, hello, `ade/initialize`,
`projects.list`; *project usable* = lane, session and chat lists; *chat open* =
the chat pane's first history read; *reconnect* = the bootstrap again after
the link drops, plus one read. The automatic reconnect's backoff wait comes on
top and is not timed):

| Metric | 3G | LTE | LAN | Ceiling (proposed, needs approval) |
|---|---|---|---|---|
| Connected | 3,399 ms | 1,196 ms | 888 ms | 3G 4,200 ms, LAN 1,100 ms |
| Project usable | 6,128 ms | 1,584 ms | 1,216 ms | 3G 7,700 ms |
| Big chat open | 7,283 ms | 1,683 ms | 1,223 ms | 3G 9,100 ms |
| Bytes down, connect to chat open | 166 KB | 166 KB | 166 KB | 210 KB |
| Reconnect: connected + first read | 3,828 ms / 28 KB | 1,209 ms | 797 ms | 3G 4,800 ms |

**Brain event loop** (`scripts/perf/net/loop-delay-preload.cjs`, `monitorEventLoopDelay` in the
measurement brain, 5 s windows over 60 s, on the synthetic project):

| Metric | Baseline | Ceiling (proposed, needs approval) |
|---|---|---|
| Idle: loop delay p99 (worst window) / longest stall | 43 ms / **2,046 ms** (a ~2 s stall about every 30 s, 33–41% loop utilisation in those windows) | 50 ms / 200 ms |
| During a phone cold connect (LAN): p99 / longest stall | 129 ms / 2,042 ms | 150 ms / 200 ms |

The installed brain's own log shows the same stall: 140 `brain.event_loop_near_miss`
(≥ 2 s) entries, several with `lastCommand: idle`.

**Local dev app, isolated home** (`cold-start.mjs`, 3 runs, desk-synth project): launch command to
window created 14.2 s (14.2–15.3; ~9.5 s of it is the dev launcher's CLI build check and runtime
start, Electron launch to window 3.6 s). An isolated home stops at the sign-in gate, so "app mounted"
and the switch and chat-open scripts need a signed-in home; see the switch pass section.

**Phone wire budget in CI** (`apps/ade-cli/src/services/sync/syncWireBudget.test.ts`,
the real sync host on a 300-chat seeded project, no shaping; bytes only;
deterministic to 0.03%): cold connect 240.9 KB (budget 265 KB), reconnect
42.6 KB (47 KB), big chat first page 15.7 KB (17.5 KB). Lower the budgets as
the wire gets cheaper; never raise them to pass. After the P1 phone pass
(`9a775aedf`): cold 210.4 KB (budget 232 KB), reconnect 25.0 KB (27.5 KB),
chat page 15.7 KB (17.5 KB).

#### After the P1 phone and remote pass (`9a775aedf`, 2026-10-26)

Same machine, dataset, proxy and benches as above. A/B, interleaved run by
run: brain A runs the build before the pass, brain B the build after it, each
on its own copy of the synthetic project. The phone bench runs as today's
app (`--phone legacy`: drops its roster seq on a disconnect, no digest, asks
for the catalog again) or as the app in this branch (`--phone new`). The new
iOS app was **not built** for these runs (main disk under the 30 GB build
rule); its wire is copied by the bench. Medians of 3, load average 8–18.
Both brains show the ~2 s event-loop stall every ~30 s (P4's), which lands in
some runs.

| Metric (phone) | Before, today's app | After, today's app | After, new app |
|---|---|---|---|
| Cold 3G: Work usable / chat open | 4,010 / 4,763 ms | 3,833 / 4,613 ms | 3,724 / 4,474 ms |
| Cold LTE / LAN: chat open | 1,431 / 1,175 ms | 1,422 / 1,084 ms | 1,364 / 1,016 ms |
| Cold: replica caught up (3G / LTE / LAN) | never in 120 s (4.9k versions left) | 85.6 / 17.3 / 3.0 s | 85.3 / 18.2 / 3.0 s |
| Cold 3G: changeset rows delivered | 11.4k in 120 s | all 42.0k | all 42.0k |
| Reconnect 3G: chat open | 4,262 ms | 4,161 ms | 2,952 ms |
| Reconnect 3G: bytes down / parsed | 99.7 KB / 977 KB | 94.5 KB / 736 KB | **12.9 KB / 17 KB** |
| Reconnect LTE / LAN: chat open | 1,074 / 675 ms | 1,005 / 610 ms | 990 / 697 ms |
| Reconnect, one chat renamed while away, 3G: chat open / bytes | 4,278 ms / 99.9 KB | 5,799 ms (two 2 s stalls) / 95.9 KB | 3,200 ms / 30.1 KB |
| Same, roster part | 56.8 KB | 52.2 KB | 1.4 KB |

| Metric (remote desktop) | Before | After |
|---|---|---|
| Connected, 3G / LTE / LAN | 3,125 / 915 / 582 ms | 2,159 / 301 / 27 ms |
| Server time in the bootstrap RPCs, LAN | 513 ms | 11 ms |
| Project usable, LAN | 865 ms | 328 ms |
| Reconnect (bootstrap + one read), 3G / LTE / LAN | 3,562 / 2,621 / 528 ms | 2,679 / 398 / 42 ms |

Pipelining alone against the old brain (`--pipelined` on brain A): connected
3G 2,667 ms, LTE 786 ms; the old brain answers it, which is the compatibility
check. The rest of the LAN win is `projects.list`: it started one icon worker
process per project (~500 ms of Node start) on every connect.

Roster build (`roster.bench.mts` on the 1,000-chat home, 3 interleaved runs):
cold 43.5–53.0 → 44.8–45.9 ms, warm 22.6–34.0 → 23.7–30.4 ms (one 56 ms
outlier): no change from the null-free rows. Per-chat roster patches, checked
with a scratch randomized client (250 steps × 3 seeds, the iOS apply rules):
the patched client always equals the host, at 0.21–0.34 of the bytes on
40-chat projects.

#### P1 round 2: pipelined hello, ack window, work-list deltas (2026-10-26)

A/B as above: brain A runs the round-1 build (`9a775aedf`), brain B round 2;
the phone is the bench's new-app mode on both (so A also shows the new app
against an older brain falling back). Medians of 3, load average 10–14. Both
brains still stall ~2 s every ~32 s (P4's); a run that lands on a stall is
kept in the median.

| Metric (phone, new app) | Round 1 | Round 2 | Target |
|---|---|---|---|
| Reconnect 3G: chat shows | 3,219 ms | **1,359 ms** (chat first in the hello) | 1.3 s |
| Reconnect 3G: hello_ok | 1,413 ms | 1,334 ms (catalog left out when unchanged) | — |
| Reconnect 3G: Work usable | 2,795 ms | 1,882 ms (waits on the ~300 ms lane refresh, P4) | — |
| Reconnect 3G: bytes down / parsed | 30.3 KB / 272 KB | **8.0–8.9 KB / 11 KB** | 17 KB / 137 KB |
| Reconnect LTE / LAN: chat shows | 1,049 / 629 ms | 432 / 15 ms | — |
| Reconnect after one chat renamed, 3G: chat / bytes | 3,258 ms / 30.3 KB | 1,961 ms / 12.5 KB (before chat-first) | — |
| Work list after one session changed | 254 KB parsed (all 200 rows) | 1.8 KB (one row; 4 of 4 checks equal to a fresh full list) | — |
| Cold: replica caught up, 3G / LTE / LAN | 85.7 / 18.3 / 2.8 s | **21.8 / 7.4 / 2.6 s** (8-batch ack window) | — |
| Cold 3G: chat shows / bytes | 4,511 ms / 714 KB | 4,721 ms / 704 KB | 3.6 s / 89 KB |
| Today's app against the round-2 brain | — | works: cold 3G 4,591 ms, reconnect 4,151 ms, 94.7 KB (today's wire) | — |

`syncWireBudget.test.ts` still passes (cold 210.5 KB, reconnect 25.1 KB):
its test phone sends no digests and no pipelined requests, so it measures the
older-app wire, which round 2 leaves alone.

#### P1 round 3: hello on the upgrade, a priority roster, cold bundling (2026-10-26)

Brain A runs round 2 (`2b52adc0a`), brain B round 3; new-app mode on both.
Medians of 3, load average 9–13.

| Metric (phone, new app, 3G) | Round 2 | Round 3 | Target |
|---|---|---|---|
| Reconnect: hello_ok | 1,334–1,404 ms | **944 ms** (hello in the upgrade request: one round trip less) | — |
| Reconnect: chat shows | 1,359–1,429 ms | **973 ms** | 1.3 s |
| Reconnect: bytes down | 7.9–8.9 KB | 9.5 KB | 17 KB |
| Cold: hello_ok / project row / Work usable | 1,552 / 1,758 / 3,799 ms | 1,183 / 1,384 / 1,823 ms | — |
| Cold: chat shows | 4,721 ms | **2,579 ms** | 3.6 s |
| Cold: bytes down when the chat shows | ~113 KB (estimated from the trace) | **63.8 KB** | 89 KB |
| Cold: first roster / whole roster | 53 KB at 3.3 s / same | 4.1 KB at 1.3 s / 5.6 s | — |
| Cold: replica caught up | 21.8 s | 21.1 s (the window opens 3 s after hello) | — |
| LTE: cold chat / reconnect chat | 1,254 / 432 ms | 845 / 219 ms | — |

Where a cold 3G connect spends its time now: hello_ok at 1.18 s (two round
trips plus 15 KB of command descriptors a fresh install has no digest for);
the project row at 1.38 s (the first batch, never held back); Work usable at
1.82 s (the bundled lane and work replies, 20 KB); the chat at 2.58 s (one round
trip after Work, the user's tap, plus its 16 KB page). Today's app against the
round-3 brain gets today's wire (cold 3G chat 6.6 s in one run that hit a
stall; LTE 1.18 s, LAN 0.98 s).

Still open after this pass (gaps against the 3G targets):
- None of the four target rows is missed on the bench any more. Work usable on a
  reconnect still waits on the ~300 ms `lanes.refreshSnapshots` (P4).
- Cold bytes: the whole replica is now delivered (~705 KB on 3G for 42k rows);
  the change volume is the cost (P4's idle writes and terminal rows).
- The whole cold replica is ~710 KB on 3G (42k rows), downloaded in the
  background over ~21 s; there is no target for it.

#### P1 under real load (golden clone of the owner's ADE project, 2026-10-26)

A `--clone` of P0's golden copy: 78.47 M db versions, 46 lanes with real
worktrees, 132 chats, 3,526 chat records, one big chat (8.7 MB).
Measurement brain built from `fa02a7e48` plus P4's keychain-stall fix
(`0224073ec`, applied to the measurement build only). Headless phone in
new-app mode, desktop bench with the pipelined connect. Medians of 5, worst
run in brackets. `wan30` is a real two-Mac tailnet link
(`tailscale ping` 29 ms; 50 Mbps assumed). Load average 13-48 (a shared Mac).

| Scenario | 3G | wan30 | LAN | Target (3G) |
|---|---|---|---|---|
| Phone cold: Work screen (work list) | 1.54 s (1.54) | 0.11 s | 0.61 s ¹ | — |
| Phone cold: big chat first page | 3.36 s (3.64) | 0.20 s (0.21) | 0.80 s ¹ | 3.6 s |
| Phone cold: KB down when the chat shows | 101-128 | 101 | — | 89 KB |
| Phone reconnect: chat | 0.98 s (1.74 ²) | 0.11 s (0.11) | 0.04 s ¹ | 1.3 s |
| Phone reconnect: KB down | 6-20 | 5 | — | 17 KB |
| Phone relaunch without saved signatures (before) → with (after): Work screen | 1.45 → 0.98 s | 0.13 → 0.12 s | | |
| Phone relaunch: KB down, before → after | 67 → 6-9 | 66 → 5 | | |
| Desktop remote: connected / project usable / chat open | 2.04 / 5.26 / 7.49 s | 0.16 / 0.28 / 0.34 s | 0.03 / 0.10 / 0.11 s | — |
| Desktop remote: reconnect to first read | 5.02 s | 0.22 s | 0.05 s | — |

¹ single runs while tracing. ² one run: `hello_ok` 1.16 s and the work list
0.7 s after it, under load average 47; the other four 0.98-1.03 s.

Before (P0's numbers on main, same golden data): phone cold chat 11.92 s
(12.07) / 693 KB, reconnect chat 8.88 s (9.22) / 244 KB, cold Work usable
8.99 s, replica never caught up in 60 s. After, the cold replica caught up on
LAN (63.8 k rows) in 41 s.

What moved it, in order of size:
- `chat_subscribe`, `lanes.refreshSnapshots` and `prs.refresh` run as reads in
  a peer's queue, and `changeset_ack` is handled outside it. Before, the
  2.3 s lane refresh held the chat page, the PR list and every ack behind it
  (cold LAN chat 2.7 → 1.59 s).
- The first batch is not held by a reseed build (several polls on a big
  project, over the cap anyway); a too-large result is reused for 30 min; the
  first batch goes right after `hello_ok` (cold LAN project row 1.42 →
  0.61 s, chat 1.59 → 0.80 s).
- `prs.list` is conditional, null-free, and on a first load the open PRs
  only (507 PRs were 108 KB on every connect); the full list follows 5 s later.
- The work list goes first and, on a first load, as head rows (34 → 21 KB);
  the iPhone writes head rows without removing other rows.
- A phone's catch-up waits 3 s after its first batch, so batches do not sit
  in front of the chat page.
- The iPhone's project-row gate wakes on apply.

Checked and dropped, with numbers:
- Persistent zlib per phone socket: on real load 278.7 → 273.2 KB (−2%) for a
  cold connect, ≤1% on every first-screen payload. The synthetic 1.46× came
  from small batches.
- Warm relay pipe pool: a local `wrangler dev` of `apps/tunnel-relay`
  (loopback, port 18799) shows the host's pipe dial at ~46 ms (wan30 phone,
  20 ms host leg: first echo 139 ms) and hidden on 3G (pipe open 673 ms, the
  phone's own socket 826 ms). A pool saves ≤45 ms on fast links and nothing on
  slow ones, for a relay protocol change that cannot be deployed or tested
  live from here.
- Dropping superseded `context_usage` events from the chat page: ≤4 KB on
  the wire, and the iPhone's usage meter reads them in order with compaction
  events.
- SSH identity cache (r1 #12c): the only SSH targets are the owner's own
  account on this Mac and the owner's machines; a full SSH connect starts a
  runtime there. Not measured.

`daex chat read --limit 10` on the 8.7 MB chat (CLI start included): 1,433 ms
(1,080-2,128) → 563 ms (555-626), output byte-identical.

Roster on the real clone (`roster-dirty.bench.mts`): cold 104 ms, rebuild
after a database write 4.8 ms, unchanged 0 ms.

#### P1 final real-load pass (golden clone, 2026-10-26 evening)

P0's combined run, P1 `1bdc084d5` + P4 `41f0da44b` (median of 5, worst in
brackets): 3G cold → big chat 2.57 s (2.61) vs the 3.6 s target; 3G cold bytes at
the chat 85.3 KB (85.5) vs 89 KB; 3G reconnect → chat 0.98 s (0.99) / 5.9 KB
vs 1.3 s / 17 KB; LTE reconnect hello 145 ms (160). With `cbc32aa15` (a full
lane list waits behind the first chat page on a weak link), P1's own runs with
P4's fixes: 3G cold chat 2.40-2.43 s, 56.9-57.8 KB at the chat in all 5.

After the rebase onto main with P4 (`bf6bfe605`), P1 `68c349ed1`, a fresh
golden clone, the headless phone on 3G, median of 5 (worst), load average
6-15: cold → chat 2.53 s (2.65) vs the 3.6 s target; 61.8 KB at the chat (61.9) vs
89 KB; reconnect → chat 0.99 s (1.02), 4.0 KB at the chat and 8.3 KB in all
vs 1.3 s / 17 KB.

- Weak-link first chat page (owner-approved): the phone times its own
  handshake (dial to hello_ok); at 700 ms or more the first page is 96 KB, not
  256 KB (13.5 KB wire instead of 57 KB on the 8.7 MB chat). The next older
  page is prefetched and scroll-up loads 1.5 screens early; checked on the
  simulator through a 3G proxy (handshake 1,070 ms, page 98,304 B, scrolled to
  the chat's first message). LTE, Wi-Fi, LAN keep 256 KB.
- Cached lane status (owner-approved, P4's laneService): first lane answer
  1,753 ms → 45 ms (P4's numbers), exact re-check in the background, delta of
  changed lanes.
- Streaming on the iPhone (simulator, 30 s at 10 events/s into the open
  real-load chat): `SyncService` published 29 times (~1/s, mostly the last-sync
  stamp, none per token). No change needed.
- A freshly started brain: first phone hello 5-6 ms, chat 0.17 s on LAN.
- Dropped with numbers: repeated bodies on the chat page (2 KB of 284 KB);
  an ID table (43 KB decoded, folded by deflate on the wire); remote desktop
  on 3G (2.0 / 5.3 / 7.5 s; on the owner's 29 ms link 0.16 / 0.28 / 0.34 s; no
  target).

Not measured on macOS: the dead-link rows (`desktop-remote.bench.mts
deadlink`), the reads after a reconnect (`reconnect-reads`), a slow command on
a phone connection (`phone-sync.bench.mts slow-command`), the two-brain rig
rows (a warm switch to another machine's tab, session changes from another
machine) and the GitHub request counts (`pr-github-requests`). They were
measured on Windows: `docs/perf/windows-baseline.md`, **Project switch, other
machines and GitHub reads**.

### Open items (measured, over budget or unbudgeted)

- **Files tab switch:** 0–295 ms. The profile shows the kept-alive Work tab
  re-rendering (TerminalsPage, the chat composer) and the chat list's
  virtualizer forcing layout (`getBoundingClientRect`) when you switch to
  Files.
- **First Work open after launch:** (2026-10-26: older history now loads
  only on the reader's intent; see the perf-p2-chats section) a long chat
  backfilled its older history in idle slots: 114–171 pages over 8–14 s, at about 350 ms/s of main-thread
  work, once per chat per session. A page is 256 KB of raw JSONL
  (`CHAT_HISTORY_PAGE_MAX_BYTES`), and the batch reader stops at the first page
  that holds a `user_message`, which a full page almost always does — so one
  idle slot is one page, and the count is the older transcript's bytes over
  256 KB. Each page re-collapsed the whole resident transcript, with a scan of
  every row per `tool_result` on top of it (quadratic over a backfill); the
  scan is gone in `334ea36ad`. Measured with `chat-backfill.bench.mts` (new; a
  54,000-event chat over 63 pages, this machine, Node 22.13.1), before → after:
  row pipeline per backfill 2,478 ms → 1,063 ms, last page 93.3 ms → 31.4 ms,
  first page 3.7 ms → 3.5 ms, with identical pages, resident events and
  resident rows. What is left is one linear collapse pass plus the list's
  commit per page. The app-level numbers above were not re-measured.
- **Remote browser host, passive keepalive:** a desktop that has shown a chat
  from another machine keeps one runtime event subscription for that machine
  after the chat leaves the front, so it can run that chat's browser commands
  (`remoteBrowserCallHost.ts`, the four most recently shown machines). While
  the chat is in front the subscription is one the pane already holds. With the
  chat in the background, `preload.ts` now marks those subscriptions
  `passiveKeepalive: true`, slowing the remote backstop poll from 5 s
  (12 RPCs/min/machine = 48/min across 4 machines) to 45 s
  (`REMOTE_RUNTIME_EVENT_PASSIVE_KEEPALIVE_POLL_MS`, 1.33 RPCs/min/machine =
  5.3/min, -89% Relay RPCs) while keeping instant push delivery and immediate
  wake-up when an interactive pane joins the same pump.
- **GitHub calls:** `pr.getChecks` and `pr.getStatus` take 1–1.5 s each
  (network) and dominate the Lanes and PRs IPC totals.
- **Prewarmed Claude processes:** 150–420 MB each until they are reaped
  after 3 minutes idle. A new chat now starts its prewarm on the first
  keystroke, not on focus; the idle memory of this change is not in the table.
- **Typing:** a keystroke renders the composer's store reader, the composer,
  its shell and the drafts button (about 7 component renders per key in the
  browser mock). The drafts button still takes the draft text as a prop; the
  pane's chrome still renders once per streamed event.
- **A chat at its resident cap** (60,000 events or 32 MB) used to drop one
  event from the front on every flush, so every flush was a new list and the
  live merge and the row builder took the full path on every streamed event.
  It now gives up a step of the budget at a time (2026-10-16, `perf/resident-cap`;
  the two resident-cap rows in the table above). What is left on that path: a
  trim still rebuilds the rows from scratch (about 2.6 s at 32 MB for the
  file-change-heavy transcript the bench tiles), and the view-cache write walks
  the whole window to size it on every flush
  (`estimateAgentChatSessionViewBytes`, `AgentChatPane.tsx`). No real transcript
  reaches the cap — the largest is at about half the byte cap — so both are
  bench-only numbers.
- **PRs tab:** the only tab with a long task on a warm visit (54-61 ms on the
  Mac Studio): the PR body's markdown parse and the mount of about 2,300
  elements.

## Patterns that bloat DAEX

Small repeated work caused most of the idle cost that the Mac mini M4
reference pass found. No single loop was to blame. Check each pattern before
you add a poll, a timer, a spawn, a read or a background job.

- **A poll path must be cheap.** Cache a read on a poll path against a change
  signal or a time window. Do not read config, parse JSON, decode a token or
  spawn a process on every poll. Found: `git config` on every window-session
  read, and the brain parsing the same stored session JSON and JWT on every
  status read.
- **No `spawnSync` on the main thread of Electron.** A `launchctl` call on
  every status poll older than 2 s blocked the main thread. A `ps` spawn
  every 10 s for one number in the top bar cost a process each time. Cache the
  answer, or compute it from data the app already holds. A status read that
  runs only once must also be async: the sync `launchctl` and `osascript`
  read of the brain service took about 13 ms inside the wait of the first
  window. Main now uses `getRuntimeServiceStatusAsync`.
- **A helper that starts on first use also stops when idle.** If the app
  starts a child process or helper on demand, it must stop that helper when no
  caller needs it. Found: `ade-desktop-driver` ran until the brain quit, one
  for each project and one for the window recorder, at 28-55 MB RSS each. The
  brain's idle release now stops them.
- **A full walk must not go through an LRU smaller than the walk.** Each read
  pushes out an entry that the same walk needs later, so the cache never hits.
  Found: the roster read 2,012 chats through a 1,000-entry cache every 15 s,
  and up to once a second while a chat streams: 0 hits, 33-35 ms each time. A
  cache of the small fact, keyed on the file stamp, takes 3-4 ms. Size the
  cache for the walk, or keep only the fact that the walk needs.
- **A heavy SDK loads on first use.** Do not import a provider SDK statically
  in a module that the app builds at start. Found: every brain loaded the
  Claude Agent SDK at start, with or without a Claude chat (51-54 ms, about
  5 MB of heap). `claudeSdkLoader.ts` now loads it on the first query, prewarm
  or keystroke, as the Droid and Cursor loaders do.
- **A cache that is written only on exit is lost on a kill.** Also write it at
  a known good point. Found: Node writes its compile cache only on a normal
  exit, so a brain stopped by SIGKILL compiled `cli.cjs` cold again at the
  next start (207 ms cold, 27 ms warm). The brain now calls
  `flushActiveCompileCache()` once it listens, which costs about 1 ms.
- **A package that Vite bundles must not ship in the app archive too.** Put a
  package that only the renderer bundle uses in `devDependencies`. Found:
  `posthog-js` was in the renderer bundle and also in `dependencies`. It added
  about 5,400 entries and 31.5 MB to the app archive, and the archive header
  took twice as long to load at launch.
- **A bundle imports each Node built-in once.** A CommonJS bundle wraps each
  `import fs from "node:fs"` in its own `__toESM(require())` object, with one
  getter for each export of the module. Found: Electron main had 1,265 of these
  wrappers, about 63,000 getters and 4 MB of heap, made again at every launch.
  The esbuild plugin `scripts/build/sharedNodeBuiltins.ts` gives each built-in
  one wrapper for each bundle. Add it to the config of each new CommonJS
  bundle.
- **A periodic job gets its own small entry point.** The brain watchdog ran
  the full 28.8 MB CLI bundle every minute (0.58 s CPU, 243 MB). The small
  entry `watchdogCheck.cjs` costs 0.06 s and 75 MB. Never run the full CLI for
  a timer.
- **Rest a looping visual.** A blinking caret in a focused text box costs about
  60 wakeups a second. `apps/desktop/src/renderer/lib/caretRest.ts` rests the
  caret after 10 s without input, with `caret-animation: manual` in CSS. Apply
  the same rule to any other idle animation or ticker.
- **No backdrop-filter that stays on the page.** On macOS, one element with a
  `backdrop-filter` anywhere on the page, even an invisible one, makes
  Chromium redraw the whole window for every change: a streamed word, a caret,
  a timer. A long chat had about 100 (one per code block's hidden Copy
  button), plus one on each of its always-on surfaces: the composer, every
  message and tool card, the attachment chips, the new-chat shelf, a floating
  tip. So every frame of a stream or of typing was a full 1600 x 1000 redraw
  instead of the changed strip. Put the blur only on a surface that is open for
  a short time (a menu, a popover, a hover state), and give the blur the same
  condition that shows the element. A blur over a solid surface shows nothing;
  use a solid colour there. A box that stays over the scene picture keeps its
  frost with `SceneFrost` (`scene/SceneFrost.tsx`): its slice of the picture
  under a plain `filter` blur, drawn once, with no backdrop-filter. An element
  that stays shown on a touch surface (`[@media(hover:none)]`) takes a solid
  plate for the same reason. Check with the harness dirty rects or Quartz
  Debug's flash screen updates.
  A computed `backdrop-filter` of `none` does not prove the element has no
  blur: the renderer's CSS build keeps only the prefixed
  `-webkit-backdrop-filter` for a hand-written rule (lightningcss drops the
  unprefixed one), and that property paints the same blur. Read
  `getComputedStyle(el).webkitBackdropFilter` too, or count the declarations in
  the source.
- **Loops that show together step together.** Each loop that a working chat
  shows (the thinking glyph, sheen and twinkle, the context dial's pulse)
  costs a frame per step of its own unless its steps land on the same
  instants as the others. Step every 50 ms (`lib/workBeat.ts`), give every
  segment a step timing whose steps are whole beats (a hold included: no
  `ease`, no 75 ms steps), and start the loop on the beat with
  `alignLoopsToBeat` when it mounts or comes back from a rest. A loop that
  shows beside a compositor loop takes `data-loop-clock="off"`: the step clock
  seeks it from a main-thread timer, and each seek is a main frame and a
  commit (the dial's pulse cost about 5 main frames and 8 commits a second).
- **No rotating box around a moving layer.** On macOS a compositor animation
  inside a rotating ancestor made every frame a full-window redraw: the
  thinking glyph's strip moved inside a box that turned. Put the turn into the
  frames themselves (`ThinkingIndicator.tsx` computes each shape's rotation
  and scale), or keep rotating and moving layers apart, and check the dirty
  rects again.
- **A prewarm starts on intent, not on focus.** Start a provider prewarm on the
  first keystroke. A prewarm on focus holds 150-420 MB for a chat that the user
  never writes in.
- **A helper model call runs with no project context.** A side call, such as a
  chat title, must not load project instructions, settings or hooks.
- **Never block the first usable frame on the brain.** Show the cached state
  first, then hand over to the live state.
- **One effect follows the URL.** A page that writes its selection into the
  URL and also reads the URL into its selection must not let the two overwrite
  each other: they loop until the browser's navigation guard stops them, and
  each turn reloads what the URL names. Found: a deep link to a PR with no
  local row made 397 navigations and 198 detail loads in 20 s (renderer
  browser mock, Windows). The PRs page now has one URL reader, which reads the
  page's own router location, and a writer that never runs in a render where
  the URL moved: 1 navigation and 1 detail load.
- **A fallback poll does not re-read what an event feed already delivers.**
  While the feed is proven healthy, the poll reads only what the feed cannot
  carry, and the whole list rarely. Found: the cross-machine union read every
  other machine's whole session list every 10 s; one printing shell on another
  machine cost 85.3 KB down per 40 s, and a new session took 9.8 s to show.
  Session events now trigger a narrow read of the named sessions, and the 10 s
  tick reads only running rows while the feed is healthy, with the full list
  once a minute: 46-62 KB per 40 s, a new session in 0.33 s (two-brain rig,
  Windows).
- **A read cache shares the read in flight, per key.** A cache that only keeps
  finished answers lets every caller that arrives before the first answer send
  its own request, so a caller storm becomes a request storm. Found: one PR
  opened 190 times in 10 s sent 898 GitHub requests (120 counted against the
  quota). The brain now joins a PR's read in flight and reuses it for 5 s
  (`prGithubReadCache.ts`), and the renderer runs one live detail load per PR
  (`prDetailLiveLoad.ts`): 22 requests, 17 counted (`pr-github-requests`
  bench, Windows).
- **A refusal is not retried on another credential of the same user.** GitHub
  counts the quota per user, so a second token of the same user is refused the
  same way. Found: with three credentials of one user and the quota spent, one
  PR open met 12 refusals and 20 opens in 1 s met 119. After a spent quota
  `githubService.ts` now tries only a credential known to be a different user
  (`knownDifferentGithubUsers`): 2 and 9.
- **A liveness check has a timeout of its own.** A link can go silent with no
  close (a machine asleep, a Wi-Fi switch), and a check with no timeout of its
  own waits as long as the link stays silent. It must also use only the open
  connection: a check that dials wakes a sleeping DAEX Cloud computer. Found: a silent link was not noticed
  within 45 s by the maintenance check (0 of 5 runs), and a read waiting on it
  failed only after 46.0 s. `remoteLinkLiveness.ts` now pings with its own 8 s
  wait and one 6 s retry, counts anything received as proof of life, and starts
  the check when a call has waited 8 s with nothing received: noticed in
  14.0 s, the read fails in 22.0 s, and a 10 s host stall or a busy 3G link is
  still not taken for dead (`desktop-remote.bench.mts deadlink`, Windows).

For each new poll, timer or spawn, state in the PR what it costs while the app
is idle, and measure it with `process-cpu.sh` and `spawn-trace.cjs` (see
**Scripts**).

## How to measure

### Start the dev app for measuring

Use the normal detached launch (`AGENTS.md`, "Running the dev app") with the
debug flags that keep a covered window running at full speed:

```bash
export ADE_APP_CONTROL_DEBUG_FLAGS="--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling"
# Only for IPC timings. Leave it unset for idle, GPU, typing and memory.
export ADE_PERF_RUN_ID=<run-id>
node scripts/dev-detached.mjs /tmp/ade-dev-<lane>.log \
  npm run dev:desktop -- --socket /tmp/ade-runtime-<lane>.sock
```

The UI scripts talk to the renderer over CDP port 9222 (`CDP_PORT=<port>` for
a dev app launched with another `ADE_APP_CONTROL_CDP_PORT`, e.g. when another
lane's dev app already holds 9222) and pick the first
`//localhost:` page, or the packaged app's `index.html` page when no dev page
is open. Set `CDP_TARGET_URL=localhost:<port>` to the port on the log's
`dev launcher using` line when more than one window is open.

### Gotchas that wreck numbers

- **A perf run inflates idle numbers.** With `ADE_PERF_RUN_ID` set, the
  stream sampler (`renderer/perf/streamSmoothness.ts`) runs a
  `requestAnimationFrame` loop while any chat streams. That made an idle
  Settings tab draw 136 frames/s and the GPU sit at 39%. Take IPC timings
  in a perf run, and everything else without one.
- **Close extra windows.** A DevTools window or a stale restored window is
  a second renderer that draws. List the pages with
  `curl -s http://127.0.0.1:9222/json/list` and close extras with
  `curl -s http://127.0.0.1:9222/json/close/<id>`.
- **The first visit to a tab is not representative.** In dev, Vite compiles
  the tab's modules on first use. Sweep twice and keep the second pass.
- **Say what was running.** Streaming chats, running PR checks and spinners
  change idle numbers. Record them next to your numbers.

### Scripts

UI, against a running dev app (`scripts/perf/ui/`). The packaged app works too: the scripts that navigate use hash routes (`#/work`) automatically on its `file:` page, or with `--hash` / `CDP_HASH_ROUTES=1`, and `CDP_HASH_ROUTES=0` forces path routes:

| Script | Measures |
|---|---|
| `route-sweep.mjs <runId> <route>,... [idleSecs]` | Per tab: long tasks after switching, IPC calls and time (perf run only), then idle task time, style recalcs, heap, page elements and running animations |
| `process-cpu.sh <secs> <runtime-socket>` | CPU % and RSS for the main, GPU, renderer and brain processes |
| `spawn-trace.cjs` (load with `NODE_OPTIONS="--require <abs path>"`) and `spawn-report.mjs <dir> <fromMs> <toMs>` | Every child process the app and its brain start, with the call site that started it, grouped over a time window. For the Idle background-work rows |
| `loop-delay-trace.cjs` (load like `spawn-trace.cjs`) | Each process's event-loop delay (p50, p99, max at 10 ms resolution) and CPU time, one line per 5 s window in `$ADE_SPAWN_TRACE_DIR/loopdelay-<pid>.log`. For the brain loop-delay rows |
| `gpu-trace.mjs <secs>` | Frames drawn, GPU swap time and rendering phases, for the whole browser |
| `render-count.mjs <secs> reload` | React commits and which components re-render, and why (changed props or hooks) |
| `chat-switch.mjs [rounds]` | Clicks through the chat list; time until each transcript settles, and long tasks |
| `interaction.mjs lanes [rounds]` | The Lanes list from a switch: first row, first other-machine row, last PR chip, rows that changed State group, and whether a loading or empty message showed; for Work → Lanes, project A → B → A and a reload. `CAP_MS` sets the longest watch (8000 by default) |
| `interaction.mjs tabs\|chats\|projects\|pickers [rounds]` | Per tab, chat or project switch, or composer picker open (`pickers`; `SCREENCAST=1` for a covered window): time to the first frame that shows a change, time until the page stops changing (`settled`, every DOM change), and long frames in between. `content settled` ignores decoration and tickers (`data-perf-ignore`, `aria-hidden` inside `<main>`), and `content ready` is when the page's `<main>` first has new text. The rules are in `scripts/perf/ui/settle.mjs`. Finer than long tasks, which miss every frame under 50 ms |
| `press-to-paint.mjs chats\|tabs\|projects [rounds]` | The same switches from the hand: real mouse input (move, press, a held button, release) and the time from the press to the first frame that shows the new chat, page or project. `interaction.mjs` starts its clock in the click handler and cannot see the time the button is held |
| `press-to-paint.mjs projects [rounds] --route <route>` | Parks every open project on one route (`lanes`, `prs`, `files`, `settings`, `work`, …), scrolls its biggest scroller to 40%, then presses the project tabs round-robin and watches the shown page for 4 s (`WATCH_MS`): time until the page is back to 90% of the elements and text it had when it was left, whether it is the same DOM node (a remount), whether its scroll was kept, and its last change. This is what a person sees as "the page reloaded" |
| `press-to-paint.mjs rapid [runs]` | Presses several chat rows a fixed interval apart: time from the last press to the last chat's content, which earlier chats painted on the way, and the main-thread work of the whole burst |
| `typing.mjs <keys>` | Types into the composer; keystroke events slower than 16 ms |
| `composer-typing-renders.mjs --port <cdp> --transcript <chat .jsonl>` | Browser mock: component renders while 20 keys are typed into a real chat's composer, median and worst of 3, the top components, and with `--detail` which component started each render and which props changed |
| `terminal-flood.mjs <laneId> seq\|yes [secs]` | Starts a shell in the lane and floods it (16 MB `seq` or 200 MB colored `yes`) while the renderer calls `sessions.get` again 100 ms after each reply: time to finish, that round trip (p50, p95, max over answered calls, plus failures), frame gaps, long tasks, and the brain's CPU (`ADE_RUNTIME_SOCKET`) |
| `keystroke-trace.mjs <keys>` | Renderer work per keystroke, split into style, layout, paint and script |
| `cdp.mjs eval\|metrics\|profile\|shot\|anim` | One-off probes: evaluate, metrics delta, CPU profile with top functions, screenshot, running animations |
| `music-host.sh <secs>` | CPU %, RSS and physical footprint of the macOS Apple Music host and the WebKit processes it started |
| `music.mjs first-play cold\|warm`, `music.mjs pushes <secs>` | Time from Play to the first playing state, with the host stopped or running; Music state pushes a window receives |
| `music-library.mjs detail\|grid\|scroll\|memory` | Apple Music library: time to a playlist's first rows and full list, Playlists grid open and scroll (long tasks, IPC and Apple requests through the main process's inspector, artwork requests), renderer heap after opening playlists |
| `loop-cost.mjs <case>,... [secs] [socket]` | One looping animation (the app's own markup) at a time, as plain CSS and on the stepped loop clock: compositor ticks, frames drawn, style recalcs and timers per second, plus process CPU with a socket |
| `stream-render-compare.mjs --pandacode <dir> --t3 <dir> --ade-dist <dir>` | No app needed: PandaCode's open streaming bench (a 50 KB reply as 2,000 deltas of 25 B every 16 ms) against production web builds of DAEX, PandaCode and T3 Code in one headless Chrome. Main-thread time and its parts, final paint, renderer and GPU process CPU, heap, DOM mutations, and an idle baseline with a turn running (compositor draws per second). `--profile` adds a trace and CPU profile, `--ade-init`/`--ade-b-init` run A/B arms |

Brain and services, no app needed (`scripts/perf/service/`, run from
`apps/ade-cli` with `npx tsx ../../scripts/perf/service/<name>.bench.mts`):
`file-index`, `registry-read`, `roster`, `rpc-read`, `shell-path`,
`search-fanout`, `chat-transcript`, `chat-backfill`, `spawn`, `conflict-sweep`
(the conflict predictor's sweep over scratch lane worktrees: git processes,
wall time and synced row changes), `db-reads <ade.db>` (the heaviest reads
on a copy of a project database), `tree-watcher` (plus `tree-watcher-parity.mts`, a
comparison and not a timing), `codex-app-server` (macOS: Codex app-server
memory and thread start, one process per chat vs one shared),
`pr-github-requests` (the real PR service against a fake GitHub that answers
ETags: requests sent and requests counted against the quota for a PR open, a
burst of opens, 15 PRs, a rate limit and a change of GitHub user; nothing goes
to the network). They read temp copies of state and never write to `~/.ade`.
`chat-transcript` is the chat renderer's own pipeline (live merge, display
filter, row builder) run on real transcripts: one full pass as a chat opens,
then 500 events one at a time as a turn streams.
`chat-backfill` is the same pipeline as a chat's older history pages in: the
pager's byte window and turn anchoring, the capped merge, and the row build per
landed page, reported per page (`--synthetic N` builds a transcript instead of
reading one).

Network and phone, no app needed (`scripts/perf/net/`, see its README):
`slow-proxy.mjs` (3G/LTE/LAN shaping; faults `blackhole`, `--loss`,
`reset`, `drop`, a profile change mid-run, `--schedule`, and a `--control`
HTTP port for Windows), `phone-sync.bench.mts` (headless phone, cold and
reconnect; `slow-command`: one command past the host's 60 s budget with
neighbour requests on the same socket, with `slow-git.cjs` in the brain),
`replica-catchup.bench.mts` (a phone's first replica on a copy of any project
database), `desktop-remote.bench.mts` (remote desktop connect; `deadlink`
with `--liveness current|pending|probe|legacy`: how long a dead link takes to
notice, and that a stall or a busy link is not taken for dead;
`reconnect-reads`: bytes and time of the first reads after a redial;
`pty-stream`: what a hidden shell's output costs), `make-synthetic-project.mts`
(the seeded 1,000-chat project), `measure-brain.mjs` (an isolated sync-ON
brain; read the README before starting one: a bare sync brain binds 8787
first, scans and reaps other listeners, and edits `tailscale serve`),
`rig.mjs` (the rig's `up`/`down`/`reset`/`status` in Node, for Windows, macOS
and Linux; no bash), and the guards every measurement brain and rig app loads:
`no-github.cjs`, `no-agents.cjs` (with `rig-guard-kit.cjs`, checked by
`guard-self-check.cjs`), `scratch-path-guard.cjs` (where a script may delete
and write) and `process-identity.mjs` (stop only a pid whose start time and
command line still match).

Two rules every measurement follows, enforced by those guards:

- **A measurement never calls GitHub.** A dev app or brain on the shared home
  uses the owner's `gh` sign-in and spends the owner's GitHub budget; one
  spent all of it. Measure GitHub traffic with the `pr-github-requests`
  service bench and its fake GitHub.
- **A measurement never runs an agent.** No bench, rig brain or rig app starts
  a turn, spends a provider's usage or reaches a model.

Details and the proof each run leaves: `scripts/perf/net/README.md`.

Production-build chat streaming and typing:
`scripts/perf-chat-stream.mjs` (headless Chromium against `vite preview`).
To profile the brain, start its inspector with `process._debugProcess(<pid>)`
and record with the `cdp.mjs profile` command, pointing `CDP_WS` at the
inspector's WebSocket URL.

### Real-data passes

The 2026-10-26 and 2026-10-27 rows were measured on a copy of the owner's
real ADE project (78 M database versions, 47 lanes with worktrees, 132 chats,
one 8.7 MB chat) and on a three-machine setup. To repeat or extend them:

1. **Copy, never touch the live project.** `scripts/perf/net/make-real-load-copy.mts`
   reads a real project without changing it and writes a runnable copy:
   the database by SQLite backup, transcripts as APFS clones, the repo by
   `git clone --local`, one worktree per active lane. Keep one frozen copy
   and `--clone` it per run. Report numbers only: never commit, upload or
   show a copy's content, and delete copies when done.
2. **Leave the installed app alone.** Measure on isolated brains
   (`scripts/perf/net/measure-brain.mjs`: own HOME, socket and loopback port)
   and dev apps with their own `ADE_HOME` and `NO_DEVTOOLS=1`. Never bind 8787,
   write to `~/.ade`, or restart the installed brain.
3. **One heavy run at a time.** Hold one machine-wide lock (`lockf` on a
   shared file; `run-phone-matrix.sh` reads `ADE_PERF_HEAVY_LOCK`) for every
   measurement, and start only with at least 30% memory free and under 4 GB
   of swap. Run builds and tests beside it at low priority (`nice -n 15`).
   Record the load average next to the numbers.
4. **Phone:** `slow-proxy.mjs` (`3g` = 400 kbps each way, 400 ms RTT; `lte`;
   `lan`) in front of the brain, then `phone-sync.bench.mts`, or
   `run-phone-matrix.sh` for every profile. Each connect opens a fresh
   connection.
5. **Several machines:** `rig.sh up` (or `node scripts/perf/net/rig.mjs up`
   on any OS), then `rig-scenarios.mjs`, then always `rig.sh down` (or
   `rig.mjs down`), all inside one lock (see the header of `rig.sh`). The rig's
   brains and app load `no-github.cjs` and `no-agents.cjs`.
6. **Desktop:** the UI scripts above against a dev app on the copy, and the
   service benches (`db-reads`, `chat-transcript`, `chat-backfill`) on it.
7. **How a number counts.** Measure before and after on the same machine,
   the same copy and the same session, alternating A/B rounds. Two warm-ups,
   then five measured runs; report the median with the slowest run in
   brackets. A change wins only when its slowest run wins too.

Four rows came from one-off harnesses that are not kept. They are defined
here so they can be rebuilt the same way:

- **Project database first open:** a fresh process opens a fresh APFS clone
  of the 74 MB `ade.db` with `openKvDb`; time the open. One open per process,
  7 processes per round, 3 rounds alternated with the other side.
- **Startup JS:** build the production renderer, then sum the bytes on disk of
  the renderer entry and every module it imports statically (dynamic imports
  excluded).
- **Thread switch renders:** production build on the real copy. Switch
  long → medium → short chat three times, 2 s per chat, and count every
  React fiber render over the sequence with `scripts/perf/ui/render-hook.js`
  (skip bailed-out subtrees). Two warm-up launches, then five runs in one
  launch.
- **Scroll a long chat:** open the 8.7 MB chat fully loaded, send native
  wheel input over CDP through the whole chat, and time each wheel event to
  the next animation frame; report the p95 of the first pass.

## Updating this table

- **New surface or path:** add a row with the metric, the script that
  measures it, its baseline and a ceiling.
- **A number changes:** update the baseline and note the commit in the
  "Measured" line or next to the row. If you measured on a different
  machine, say so; a different machine is a new column, not a new value.
- **Ceilings:** do not raise a ceiling to make your change pass. Raising one
  needs the user's approval and a recorded reason.


## Hosted web client

Browser measurements from PR #1561, on the same MacBook Pro (Mac15,6, M3 Pro,
18 GB, macOS 27.0, Node 22.13.1) under heavy concurrent agent and build load.
These are different scenarios and load conditions from the desktop baseline
above.
Cold signed-out runs used the same localhost production build and headless
60 Hz display, with before/after load averages about 8.8–9.6. The source cold-load
capture compares `c68bbf0b1` with `5ffa4f3be`; later poller and interleaved
streaming measurements include the branch's follow-up fixes. They are recorded
in the branch review evidence (`before-after.md` and the interleaved
`after.json` capture), not a fresh idle or GPU measurement. Streaming numbers are
interleaved A/B on this same machine under load; compare like conditions.
The remote CLI terminal row was measured on 2026-11-12 on the Mac Studio
(Mac16,9) against a dev test machine on the same Mac, relay only, at commit
`154479ddc`. Each key waits for one ACK, about 35-60 ms over the relay, so the
before number grows with the length of the burst.
The chat link rows were measured on 2026-11-13 on the same Mac Studio,
headless Chrome, signed in, against the same dev test machine over the relay,
with Chrome network emulation at 150 ms RTT and 5 Mbit/s each way. The chat
has a 128 KB history (about 400 turns). Before is the client and machine
build at `e35917691`; after is the client at `357fdc7bc` and the machine at
`65ba5dca8` or later. Runs alternate before and after, at load average 9-23
on 14 cores; one before run at load 54 is left out. The local build is served
over HTTP/1.1 with six connections, so the account roster and the lazy
chunks queue before the route; that part (about 10 s) is the same on both
sides and is not in the route-to-transcript row. Before is the mean of the
two valid runs (19,276 and 25,188 ms; the old machine build answers the
startup reads one at a time, so it varies); after is the median of three
(16,855 to 16,959 ms).

| Scenario / metric | Before | Baseline after | Ceiling | How |
| --- | ---: | ---: | ---: | --- |
| Cold signed-out requests | 123 | 47 | 60 | `npm run bench:webclient` in `apps/desktop` |
| Cold signed-out transfer (KB) | 9,703 | 1,552 | 2,000 | `npm run bench:webclient` in `apps/desktop` |
| Cold signed-out JS (KB) | 8,455 | 736 | 950 | `npm run bench:webclient` in `apps/desktop` |
| Cold signed-out images (KB) | 376 | 79 | 200 | `npm run bench:webclient` in `apps/desktop` (ceiling raised 2026-11-16 for the sign-in picture, owner-approved; see "Sign-in card with a picture") |
| Cold signed-out heap after GC (MB) | 14.9 | 2.7 | 3.5 | `npm run bench:webclient` in `apps/desktop` |
| Cold signed-out gate visible (ms) | 305 | 149 | 190 | `npm run bench:webclient` in `apps/desktop` |
| Cold signed-out long-task total (ms) | 53 | 0 | 10 | `npm run bench:webclient` in `apps/desktop` |
| Fleet polls / visible minute | 30 | 7 | 9 | `npm run bench:webclient` in `apps/desktop` |
| Fleet polls / hidden minute | 30 | 0 | 0 | `npm run bench:webclient` in `apps/desktop` |
| App Control polls / visible minute | 20 | 7 | 9 | `npm run bench:webclient` in `apps/desktop` |
| App Control polls / hidden minute | 20 | 0 | 0 | `npm run bench:webclient` in `apps/desktop` |
| OAuth reads / five minutes | 300 | 108 | 140 | `npm run bench:webclient` in `apps/desktop` |
| Streaming script ms / event | 12.8 | 11.7 | 15.0 | `scripts/perf-chat-stream.mjs` |
| Remote CLI terminal: 15 keys typed 30 ms apart, last key's ACK after the first key (ms) | 1,241 | 507 | 700 | CDP key events into a Claude CLI terminal on another computer over the relay; `terminal_input` / `terminal_input_ack` frame times |
| Chat link to transcript on screen, throttled (ms, median) | 22,232 | 16,949 | 21,000 | CDP: open `/open?type=session…` for a chat on another computer; time from navigation to the chat's last line on screen |
| Chat link: route to transcript on screen, throttled (ms, median) | 11,769 | 6,122 | 7,650 | Same runs; from the `/work` route to the chat's last line on screen |
| Chat link: commands sent before the chat history | 68 | 25 | 32 | Same runs; sync `command` frames sent before `chat.getChatEventHistory` |
| Chat link: answer bytes before the chat history is done (KB) | 873 | 44 | 60 | Same runs; sum of command answers that arrive before the history answer |
| Chat link: `ai.getStatus` reads per open | 3–4 | 1 | 1 | Same runs; count of `ai.getStatus` command frames |

The zero-baseline long-task row has a small absolute ceiling rather than a
percentage margin; hidden-tab reads have a strict zero ceiling. These rows do
not change any desktop ceiling.

### Signed-out rows on the Mac Studio, 2026-11-12

A second machine (Mac Studio M4 Max, 36 GB, Chrome 155, load average 7–13
from other agents), so these do not replace the PR #1561 baselines above.
`npm run bench:webclient -- --skip-chat --runs 3` (one run for the bisect
points), medians. The ceilings stay as they are.

| Metric | Before Sentry (`8298e50a8~1`) | main `1896ab16b` | Joined branch `99be2796f` | `ade/account-web-cli-links` `75461a9ff` | Ceiling |
| --- | ---: | ---: | ---: | ---: | ---: |
| Requests | 53 | 74 | 94 | 67 | 60 |
| Transfer (KB) | 816 | 1,607 | 2,799 | 1,496 | 2,000 |
| JS (KB) | 598 | 1,358 | 1,655 | 1,252 | 950 |
| Images (KB) | 79 | 82 | 975 | 82 | 100 |
| Heap after GC (MB) | 2.5 | 3.7 | 4.6 | 3.6 | 3.5 |
| Gate visible (ms) | 89 | 110 | 233 | 88 | 190 |
| Long-task total (ms) | 0 | 0 | 0 | 0 | 10 |

Where the growth came from (bisected on main's first-parent history):

- #1612 (`8298e50a8`, Sentry on every surface): +449 KB JS, +4 requests. The
  Sentry chunk loads after the first paint, but inside the bench's window.
  Still over: it needs an owner decision (load it later, or a new ceiling
  with a recorded reason).
- #1951 (`24fe8f57c`, notices): +7 requests, +105 KB JS. The sign-in card
  imported the whole notice system for its error banner. Fixed on
  `ade/account-web-cli-links`: the banner loads only when an error shows.
- #2059 (`3d10a29f6`) and #2159 (`d5ad85b1a`): +90 KB and +34 KB JS. The
  settings manifest imports the full MCP catalogue (134 KB of source) to add
  one search entry per server, and `webclient/shell/webRoutes.ts` imports
  the manifest for `settingsRouteFor`. Still over: the fix is a small
  id/name/publisher index for the manifest, kept with the catalogue.
- The joined account-projects branch: +20 requests, +893 KB images, +297 KB
  JS. The web shell imported `requirePin` through `state/repositoryScope`,
  which pulled in the app store and its 842 KB scene image. Fixed on
  `ade/account-web-cli-links` (import from `lib/requirePin`).

Measured again after the rebase (same script, `--runs 3`, load average
4–6):

| Metric | main `aa55f74a6` | Joined branch (PR #2205) `96682f195` | `ade/account-web-cli-links` `502572197` | Ceiling |
| --- | ---: | ---: | ---: | ---: |
| Requests | 74 | 96 | 67 | 60 |
| Transfer (KB) | 1,607 | 2,475 | 1,498 | 2,000 |
| JS (KB) | 1,358 | 1,663 | 1,253 | 950 |
| Images (KB) | 82 | 642 | 82 | 100 |
| Heap after GC (MB) | 3.7 | 4.6 | 3.6 | 3.5 |
| Gate visible (ms) | 91 | 122 | 100 | 190 |

The rows still over on the branch (requests, JS, heap) are over by more on
main. The Sentry chunk alone is 445 KB of the branch's 1,253 KB JS; without
it, JS is about 808 KB, under the ceiling. The settings manifest chunk is
166 KB.

Measured again with three more fixes on `ade/account-web-cli-links` (same
script, `--runs 3` for the last column, load average 94–150 from other
agents, so the gate times are noise; the counts and bytes are not):

| Metric | PR #2205 alone `96682f195` | `502572197` | `5d6daedc5` | With the Sentry session fix | Ceiling |
| --- | ---: | ---: | ---: | ---: | ---: |
| Requests | 96 | 67 | 61 | 60 | 60 |
| Transfer (KB) | 2,475 | 1,498 | 1,318 | 1,318 | 2,000 |
| JS (KB) | 1,663 | 1,253 | 1,084 | 1,084 | 950 |
| Images (KB) | 642 | 82 | 71 | 71 | 100 |
| Heap after GC (MB) | 4.6 | 3.6 | 3.3 | 3.3 | 3.5 |
| Gate visible (ms) | 122 | 100 | 301 | 190 | 190 |

What each commit removed from PR #2205's 96 requests:

- `d2eba4d89`: the app store and its scene image (through `requirePin`), and
  the notice system on the sign-in card.
- `d9385e5b8`: the account list code loads only for a read or a link.
- `4445438e7` (67 → 63): the settings manifest and the MCP catalogue. The
  target-to-route map moved to `webTargetPaths.ts`, which only a signed-in
  boot loads.
- `5d6daedc5` (63 → 61): an empty icon link. The browser asked for
  `/favicon.ico` twice, and the SPA fallback sent the page each time.
- The Sentry session fix (61 → 60): the last request over the ceiling was a
  Sentry session envelope (release health, sent when the page goes idle).
  The session now starts with the signed-in workspace. Errors still report
  from the signed-out page: a thrown error sent an `event` envelope in a
  headless check with every Sentry request blocked.

Still over: JS (1,084 KB, ceiling 950). The Sentry SDK chunk is 445 KB of it
and loads at idle, so errors before sign-in still report. Without it, JS is
about 640 KB. Requests and heap are now at or under their ceilings.

### DAEX with no computer (web), 2026-11-16

Same Mac Studio, Chrome headless, `npm run bench:webclient -- --skip-chat
--runs 3`, medians. The A/B compares the branch base `b6eeec271` (the merge of
`ade/logged-out-page-and-sign-in`) with `ade/cloud-for-everyone-apps`
`5a26d72c8`, built and run one after the other in the same worktree.

| Metric | Base `b6eeec271` | `5a26d72c8` | Ceiling |
| --- | ---: | ---: | ---: |
| Requests | 81 | 81 | 60 |
| Transfer (KB) | 1,566 | 1,576 | 2,000 |
| JS (KB) | 1,215 | 1,225 | 950 |
| Eager JS (KB, raw) | 513 | 522 | — |
| Images (KB) | 171 | 171 | 200 |
| Heap after GC (MB) | 3.8 | 3.8 | 3.5 |
| Gate visible (ms) | 109 | 104 | 190 |
| Long-task total (ms) | 0 | 0 | 10 |

The no-computer work adds 10 KB of signed-out JS (+0.8%) and no requests.
Requests, JS and heap are over their ceilings on the base already: the base
went from 60 to 81 requests after the earlier fixes above. That growth comes
from the merged base, not from this branch, and needs its own pass.

New surfaces, signed in with a new account against a local account server
(wrangler dev, local D1):

| Surface / metric | Baseline | Ceiling | How |
| --- | ---: | ---: | --- |
| Web Home with no computer: account-server requests per idle minute | 0 | 0 | Network log, 2 min idle on Home with the Get started card |
| Setup card: launch reads while a launch runs | 1 per 3–10 s | 1 per 3 s | Backoff from 3 s to 10 s in `renderer/state/accountCloudLaunches.ts`; paused while the page is hidden, stopped when no launch is in progress. From the code, not measured live (the local server has no cloud computer provider) |

The account project page (`ProjectWelcomeNoMachine`) and its rows are gone: a
project tab with no own computer online now binds to DAEX Cloud and uses the
normal tabs.

Desktop route sweep with DAEX Cloud as the tab's machine, 2026-11-17. This is a
note, not a baseline: a small throwaway one-lane project, so the numbers sit
below the ADE-repo rows above. `route-sweep.mjs` against the dev desktop, second
warm pass, DevTools and the extra window closed, 10 s idle, nothing streaming,
load average 5–8, no perf run (so no IPC numbers):

| Route | Longest freeze after switch | Idle main-thread work | Page elements | Heap |
| --- | ---: | ---: | ---: | ---: |
| `/work` | 0 ms | 0.7 ms/s | 704 | 127 MB |
| `/lanes` | 0 ms | 0.5 ms/s | 898 | 124 MB |
| `/settings?tab=machines` | 0 ms | 0.5 ms/s | 935 | 126 MB |

All are inside the ceilings (100 ms freeze, 30 ms/s idle, 3k/5k elements, 220
MB heap). The new reads add no timers: one `accountSettings.get` per draft on
focus or a settings change, one `serverLaunchStatus` per card event, one
account key-names read per provider page open, and one `projectOverview` plus
one `diff.getChanges` per resting lane open.

### Web client speed pass (PR #2958), 2026-12-03

Same Mac Studio (M4 Max, 36 GB, Chrome 158 headless), `npm run bench:webclient -- --skip-build --skip-chat --runs 3` (medians, load average 68–75 from other agents), compared against `main` right after PR #2952 (`0982988253`). Ceilings are unchanged.

| Signed-out metric | `main` (`0982988253`) | `daex/web-client-speed` | Ceiling |
| --- | ---: | ---: | ---: |
| Startup entry graph (KB, raw) | 585.6 (44 JS) | 256.5 (7 JS) | 900 CI / 1,000 deploy |
| Cold signed-out requests | 95 | 24 | 60 |
| Cold signed-out JS (KB) | 1,292.7 | 533.2 | 950 |
| Cold signed-out transfer (KB) | 1,643.2 | 869.4 | 2,000 |
| Cold signed-out CSS (KB) | 94.7 | 91.5 | — |
| Cold signed-out heap after GC (MB) | 4.2 | 2.9 | 3.5 |
| Sign-in card visible (ms) | 120 | 89.0 | 190 |
| Long-task total (ms) | 0 | 0 | 10 |

Signed-in cold boot on Home (production build served locally in headless Chrome with seeded `IndexedDB` `oauthSession` and intercepted account routes):

| Signed-in Home metric | `main` (`0982988253`) | `daex/web-client-speed` |
| --- | ---: | ---: |
| Static HTTP requests | ~585 | 106 |
| JS HTTP requests | 544 | 86 |
| JS transferred (KB) | 7,079 | 4,203.3 |
| Heap after GC, cold (MB) | ~27 | 12.99 |
| Long-task total (ms) | >200 | 0 |
| `GET /attention/account/settings?scope=all` | 100+ | 1 |
| `PUT /attention/account/settings` (cold / warm) | 31 | 3 / 1 |
| Opening Settings (lazy delta) | ~1,600 KB | 55 JS reqs, 763.5 KB |

Key drivers (shared desktop + web wins noted): named `@sentry/react` imports (Sentry chunk 442 KB → 93 KB, same timing and reporting); `vite.phosphorPrune.ts` stripping unused `light`/`thin` SVG path variants across both Electron and web (-358 KB icons); `vite.webclientBootChunks.ts` consolidating ~220 micro-chunks in `App`/`WebClientRoot` into `webclient-app-boot` while asserting signed-out isolation; `webclient-boot`/`webclient-gate`/`webclient-sync` chunk grouping; Tailwind v4 `source(none)` in `index.css`; session-fenced 15 s cache + in-flight dedupe + microtask-batched `PUT` in `adapter/accountSettings.ts`; O(1) `Set` FIFO event dedupe in `adapter/agentChat.ts`; and lazy loading of secondary dialogs, Settings tabs, `ProviderLogos`, `adeTips`, `xterm`, `AdeDiffViewer` (Shiki), `mcpCatalogue`, `CreateLaneDialogHost`, `LinearIssueBrowser`, `ChatComputerUsePanel`, and `ChatSubagentsPanel`.

## Mac Studio (M4 Max), ADE-175 pass

A second machine, so a second set of columns and not new values for the tables
above. Every "before" and "after" here was measured on this machine, one after
the other, on main at `36aab9e76` and on the ADE-175 branch.

| | |
|---|---|
| Machine | Mac Studio (Mac16,9), Apple M4 Max, 14 cores, 36 GB, 5120x1440 display at 240 Hz |
| OS | macOS 27.0 (26A428) |
| Node | 22.22.2 |
| Build | dev build, `npm run dev:desktop` with its own runtime socket, sync OFF; headless Chrome 153 for the web client and the stream bench |
| Project | the ADE repository, three chats in the Work list |
| Background | other agents and test runs on the machine; 1-minute load average 4-9 during the timed runs |
| Measured | 2026-10-10 |

### Chat streaming and the transcript pipeline

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Streaming: script per event (9,741-event chat, 400 events at 30/s) | `npm run bench:webclient`, interleaved A/B, 3 runs | 8.0 ms | 5.7 ms | 7.5 ms |
| Streaming: main-thread task time per event | same | 10.7 ms | 8.3 ms | 10 ms |
| Streaming: renderer CPU | same | 38.4% | 30.7% | 38% |
| Streaming: React commits per event | same | 2.8 | 2.3 | 2.8 |
| Streaming: transcript row renders per event | `scripts/perf-chat-stream.mjs --render-hook` | 24 | 0.12 | 1 |
| Streaming: chat pane renders per event | same | 1.73 | 1.0 | 1.1 |
| Streaming: component renders per event | same | 452 | 154 | 200 |
| Streaming: renderer busy time for 400 events (CPU profile) | `scripts/perf-chat-stream.mjs --profile` | 3,890 ms | 2,200 ms | 2,800 ms |
| Transcript rows: cost per streamed event (five largest chats) | `chat-transcript.bench.mts` | 2.95 ms | 0.08 ms | 0.3 ms |
| Live merge: cost per streamed event | same | 0.94 ms | 0.04 ms | 0.15 ms |
| Streamed events that cost more than one 240 Hz frame (4 ms), of 2,500 | same | 340 | 4-5 | 15 |
| Transcript rows: full pass as a chat opens (7,000-13,000 events) | same | 22.0 ms | 12.1 ms | 18 ms |
| Transcript at the resident cap (32 MB, 33k events): cost per streamed event, between trims | `chat-transcript.bench.mts`, `RESIDENT_STREAM_EVENTS=300` | 1,362 ms | 0.62 ms | 2 ms |
| Transcript at the resident cap (32 MB, 33k events): cost per streamed event over 2,400 events, trims included | same, `RESIDENT_STREAM_EVENTS=2400` | 1,362 ms | 2.8 ms | 4 ms |
| Open a long chat to its first rows (fresh Chrome profile) | `npm run bench:webclient` | 287 ms | 285 ms | 360 ms |
| Composer keystroke to paint, idle, p50 (headless, 60 Hz) | same | 28.0 ms | 28.5 ms | 35 ms |

The row and merge numbers are a production-style Node run; the streaming
numbers are the dev build, where React's own work is two to three times what a
packaged build pays.

The two resident-cap rows are the same bench on a window that has filled its
budget, which no real transcript reaches: it tiles the largest real transcript
until the window is at 32 MB, each copy a later stretch of the same chat. There
a trim hands on a new list, and the live merge, the display filter and the row
builder all fall back to a full pass — so the "before" column is one whole
transcript per streamed event, 1,362 ms of it for this (file-change-heavy)
transcript, flat over the stream, and `fullRebuildMs` is what one trim costs at
that size. Trimming a step at a time (a sixteenth of the budget) makes that cost
one flush in about 2,000 rather than every flush, which is the amortized row:
2.8 ms per event against about 0.6 ms between trims. Measured 2026-10-16, branch
`perf/resident-cap`; a window at the 60,000-event cap reads the same way
(4,304 ms → 15 ms per event over 300 events).

### Find in a chat and in a diff (⌘F)

Measured 2026-10-12 on the dev build in an App Control session: the 5,031-event
"Mac Desktop Tool Planning" chat and the 1,100-event "Quit Dialog Redesign"
chat, query `the`. The A/B streaming rows are `npm run bench:webclient
--skip-build --skip-load`, before = the tree without find, 3 interleaved runs,
1-minute load average 9-11 (other agents running), so treat ±0.2 ms as noise.

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Streaming: script per event, find closed | `bench:webclient` A/B | 5.8 ms | 5.9 ms | 7.5 ms |
| Streaming: main-thread task per event, find closed | same | 8.7 ms | 8.8 ms | 10 ms |
| Streaming: React commits per event, find closed | same | 2.3 | 2.3 | 2.8 |
| Open a long chat to its first rows | same | 340 ms | 350 ms | 360 ms |
| Find: first count after typing, 5,031-event chat, cold index | in-page timer | — | 114 ms | 200 ms |
| Find: final count, same chat, cold index (3 ms slices + 300 ms recount) | same | — | 492 ms | 800 ms |
| Find: next match to painted highlight, p50 / max of 20 | same | — | 4 / 7 ms | 8 / 33 ms |
| Find open while a 50 KB reply streams: markdown parses of the streaming row | Browser mock, see below | 281-485 | 51-53 | 70 |
| Find open while a 50 KB reply streams: main-thread script time over the stream | same | 12.6-13.4 s (find closed: 8.5-9.4 s) | 8.8-9.2 s | 10.5 s |

Closed, find does no work: its layer is memoized on stable props and
subscribes to rows only while open. Indexing parses markdown in 3 ms slices, so
it never holds a 240 Hz frame.

The two streaming rows: a reply that streams while find is open changes its
row on every delta, and folding that row parses the whole reply so far. The
row is folded at the count's own pace (at most every 300 ms), and each fold
replaces the row's earlier text in the find cache, so while find stays open
the cache holds one text per reply. Before, every partial text stayed: one 50 KB reply filled the cache
to its 16 M character limit and evicted the chat's own entries. Measured
2026-11-10 on a Mac Studio M4 Max, load average 4-12: Vite dev build in
headless Chrome 155, the 5,103-event real chat, query `the`, real markdown
streamed as 1,000 deltas of 50 characters, one every 16 ms, 2 rounds each,
alternated with find closed. An 8 KB reply (the longest real message found)
went from 149 parses to 10. To rebuild it: load a real transcript into the
first mock chat (`window.__adeMockEmitChatEvent`), open find with
`setPendingChatFind`, emit `text` events with one `messageId` on a 16 ms timer
in the page, and read `ScriptDuration` from `Performance.getMetrics` before
and after. With find open, paint and pre-paint still cost about 2.2 s more
over that 17.5 s stream than with find closed (the highlight repaint, at most
every 100 ms); that part is not changed.

Ceilings of the two streaming rows approved by the owner on 2026-11-10.

### Desktop dev app

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Renderer JS heap after GC, fresh launch, with a 60 MB browser-mock snapshot in the checkout | CDP `HeapProfiler.collectGarbage` + `Performance.getMetrics` | 477 MB | 129 MB | 220 MB |
| Renderer JS heap while sweeping the tabs | `route-sweep.mjs` | 481-505 MB | 159-177 MB | 220 MB |
| Launch: longest event-loop stall logged by the renderer watchdog | dev log, `renderer.event_loop_stall` | 6,077 ms | none | 1,500 ms |
| Tab switch: long tasks, warm | `route-sweep.mjs` | 0 ms; PRs 58 ms | 0 ms; PRs 54-61 ms | 100 ms |
| Tab switch: first changed frame, warm | `interaction.mjs tabs` | 24-44 ms; PRs 80 ms | 24-45 ms; PRs 77-86 ms | 60 ms; PRs 110 ms |
| Tab switch: page settled, warm | `interaction.mjs tabs` | 35-205 ms | 33-195 ms | 250 ms |
| Chat switch: first changed frame, warm | `interaction.mjs chats` | 37-41 ms | 38-58 ms | 60 ms |
| Chat switch: time until settled, warm rounds | `chat-switch.mjs` | 15-122 ms | 16-63 ms | 250 ms |
| Renderer script per keystroke (same app session, alternating A/B, 360 keys each) | CDP `Performance.getMetrics` around typed keys | 3.05 ms | 3.18 ms | 4 ms |
| Frames drawn at idle, any tab, DevTools window closed | `gpu-trace.mjs` | 0-2/s | 0-2/s | 5/s |

Tab switches, chat switches and typing did not move: they are bound by React
mounting the tab, not by anything this pass changed. The heap rows need the
snapshot file to show a difference; without it both columns read about 130 MB.
A DevTools window draws 240 frames a second on this display by itself, so
close it before any idle or GPU number (see the gotchas above).

### Looping animations (stepped loop clock)

Measured 2026-10-20 on this machine (240 Hz) with `loop-cost.mjs`, dev build
on top of `45458b44e`, two runs of 10 s each, App Control detached, DevTools
closed. Each case puts the app's own loop markup on the page with nothing else
moving; "Before" is the same markup as plain CSS in the same page (a finite
iteration count, which the clock never adopts), "Baseline" is with the clock.
CPU is % of one core.

| Loop on screen | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Top-bar activity pulse (4 steps in 3 s): compositor ticks / renderer / GPU | `loop-cost.mjs header-pulse` | 240/s; 4.7%; 3.1% | 1/s; 1.0-1.7%; 0.9-1.0% | 5/s; 3%; 2% |
| Thinking dots (3, staggered): renderer / GPU | `loop-cost.mjs dots` | 9.4-9.8%; 6.5-7.7% | 3.9-6.3%; 3.9-4.7% | 8%; 6% |
| `animate-pulse` dot: renderer / GPU | `loop-cost.mjs duty-pulse` | 5.8-6.1%; 2.7-4.1% | 2.8-3.7%; 1.4-2.5% | 5%; 3% |
| Work list "Working" label x3: renderer / GPU | `loop-cost.mjs breathe` | 5.4-6.8%; 4.1-5.3% | 3.4-4.2%; 3.1-4.2% | 6%; 5% |
| `animate-spin` on an SVG icon: style recalcs / renderer | `loop-cost.mjs svg-spinner` | 240/s; 14.3% | 73-75/s; 7.1-7.8% | 100/s; 10% |
| "Thinking" shimmer text: style recalcs / renderer | `loop-cost.mjs shimmer` | 240-250/s; 14.6-16.6% | 61/s; 7.0% | 100/s; 10% |
| Agent working (dots, pulse dot, Working label, top-bar pulse): compositor ticks / renderer / GPU | `loop-cost.mjs working-set` | 240/s; 7.2-8.5%; 6.4-7.4% | 41-47/s; 6.2% (one run 12.4%, machine noise); 6.6% | 60/s; 10%; 9% |
| Lanes working mark (60 steps/s, compositor): not adopted, unchanged | `loop-cost.mjs lane-spin` | 240/s; 7.6%; 8.8% | same | — |
| Chat working indicator (sparkle glyph, twinkle, label sheen; 30 steps/s), one running chat: frames / GPU / renderer. Replaces the thinking dots in the chat; measured 2026-10-28 on `bf09cd4b0` + this branch, 120 Hz, load ~3 | `loop-cost.mjs thinking` | 120/s; 22-24%; 15% | 31/s; 17-18%; 14% | 31/s; 23%; 18% |
| Same, three running chats on screen (split view): the clock shares one frame for all three | `loop-cost.mjs thinking3` | 120/s; 36-40%; 13-17% | 31/s; 21%; 14-15% | 31/s; 26%; 19% |
| Chat working indicator at 20 steps/s, one working chat: window composites (`Display::DrawAndSwap`) / main frames. Before: the glyph drawn by a worker into an OffscreenCanvas, whose frames the display drew apart from the sheen's. Baseline: the CSS glyph. Measured 2026-11-16 on `495173296` + this branch, 240 Hz, standalone Electron 44 with the demo-mode renderer build, 5 s traces | Electron `contentTracing`, categories `viz,cc` | 34-38/s; 3.6-4.2/s | 21-22/s; 3.6-4.2/s | 31/s; 10/s |
| Chat working indicator (DAEX æ-morph 80-frame strip + label sheen, twinkle layer removed; 20 steps/s), 1 chat and 3 split-view chats: draws (`Display::DrawAndSwap`) / style recalcs / timers. Replaces the sparkle + twinkle glyph with 10 semantic æ-morph states (and replaces `CircleNotch animate-spin` in `ThinkingPreview` and `ContextCompactDivider`). Measured 2026-12-02 on `13d2557a5` + this branch, 2 passes × 6 s against Vite renderer in headless Chrome (`CDP_PORT=9244`) using the real `getActivityGlyphStrip()` generator (`working`, `thinking`, `subagent` with eyes), plus lazy strip generation micro-bench (0.3–11.4 ms once per kind, ~160 SVG nodes / ~37 KB cached) | `loop-cost.mjs thinking,thinking3` | 21-22/s (sparkle + twinkle) | 1 chat: 20/s, style 0/s, timers 1/s; 3 chats: 20/s, style 0/s, timers 1/s (warm pass) | 31/s; 10/s |
| Scout avatar (`components/bots/avatar/BotAvatar.tsx`) playing at 120 px: one 6x6 sheet (160 tier, 3.5 MB decoded) stepped at 18/s by `transform` on its own layer, `data-loop-clock="off"`. Draws / style recalcs / timers, renderer / GPU CPU, and decoded-image memory before, during and after. "Before" is the same loop on the step clock, which was rejected: each seek is a main-thread frame. Measured 2026-12-03 on `e088741bc8` + this branch against the Vite renderer preview in headless Chrome (60 Hz, so CSS ticks the compositor 60 times a second; a 240 Hz display ticks it 240), 2 passes of 6 s (`loop-cost.mjs`) and 2 of 15 s (`ps` CPU time of the renderer and GPU processes); memory from Chrome memory-infra dumps, Mac Studio M4 Max, load ~4, not the baseline machine | `loop-cost.mjs bot-avatar` | on the clock: 18 draws/s, 36 style recalcs/s, 18 timers/s; renderer 1.6%, GPU 1.3% | 18 draws/s, 0 style/s, 0 timers/s; renderer 0.7%, GPU 1.2-1.3% (empty page 0.0%). Memory: image cache 0.2 → 3.7 MB and tile memory 8.5 → 17.5 MB while it plays; the sheet leaves the page when playback ends, tiles are back in 17 s, Chrome's own decoded copy (purgeable) goes within 62 s, and a moderate memory-pressure notice puts every allocator back to its exact pre-play value | 18 draws/s; 0 style/s; 0 timers/s; renderer 1.5% |

Any running infinite CSS animation makes Chromium service every display
frame, whatever its `steps()` say: a compositor loop ticks the compositor and
the GPU process's display scheduler 240 times a second, a main-thread loop (an
animated SVG element, a `background-position` shimmer) restyles 240 times a
second. `lib/steppedLoopClock.ts` freezes each stepped loop that changes at
most 31 times a second (`playbackRate = 0`) and sets its time at its step
instants from one timer, so a frame happens only when a loop shows a new value.
Sampled every frame next to a plain-CSS twin, the clocked loops show the same
value on 98.5-100% of frames, never differing for more than 2 frames (8 ms).
A hidden window stops the clock (timers back to the app's own 5/s).
Faster compositor loops stay CSS: driving the 60 steps/s Lanes mark from a
timer cost the renderer more (4.3% → 8.3% in the prototype). At rest, with no
agent live, DAEX runs no loops at all (0 ticks, renderer 0.2%, GPU 0.0-0.1%),
and a covered window draws nothing, so neither number moved.

### Apple Music (the macOS player host and the Music tab)

Measured 2026-10-13 on this Mac Studio, dev build in an App Control session,
DevTools window closed, baseline at `2b449846f`. Signed out, so playback is a
30-second catalog preview (the host, MusicKit and the UI do the same work for a
full track; the FairPlay decode happens in WebKit's GPU process, which is in
the host rows). The host is new on macOS, so its rows have no before. The tab
rows are an interleaved A/B in one session, with the old progress-line
transition put back by an injected style for "before". Other agents were
running on the machine.

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Player host and its WebKit processes, playing: CPU | `music-host.sh 10` | — | 0.5-0.8% | 3% |
| Same, playing: physical footprint | same | — | 75-81 MB | 120 MB |
| Same, paused (until the 5-minute unload): CPU / footprint | same | — | 0.0-0.2% / 73-75 MB | 1% / 120 MB |
| Electron GPU process, playing, Work tab in front | `process-cpu.sh 8` | 21-28% | 1.9-2.5% | 5% |
| Renderer, playing, Work tab in front | same | 11.3-14.5% | 5.4-7.1% | 10% |
| Compositor draws, playing, Work tab in front | `gpu-trace.mjs 4` | 240/s | 2/s | 5/s |
| Electron GPU process, playing, Music tab in front | `process-cpu.sh 8` | 26% | 12% | 15% |
| Renderer, playing, Music tab in front | same | 10.4% | 4.9-5.0% | 8% |
| Music state pushes to each window, steady playback | `music.mjs pushes 12` | 0.75/s | 0/s | 0.2/s |
| First playing push after Play, host not running | `music.mjs first-play cold` | — | 0.76-1.15 s | 2 s |
| Same, host running | `music.mjs first-play warm` | — | 0.16-0.39 s | 0.6 s |
| Switching to the Music tab: long tasks / idle main thread | `route-sweep.mjs` | — | 0 ms / 0.9-2.3 ms/s | 100 ms / 30 ms/s |

**Library: playlists (paged loading and four-song covers).** Arul's real
library, 61 playlists, 37 of them with no artwork from Apple; the largest has
1,804 songs (19 pages). Same app session, signed in, DevTools closed, nothing
playing; "before" is the tree at `3e0e350fe` (grid rows: the old tile code put
back by hot reload, interleaved with the new, 3 rounds each). Cold = the main
process's 60 s Apple cache expired.

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Largest playlist, cold: first song rows on screen | `music-library.mjs detail` | 9,483 ms | 516-1,077 ms | 1,500 ms |
| Largest playlist, cold: full list | same | 9,483 ms | 2,882-3,829 ms | 9,500 ms |
| Largest playlist: Apple requests / IPC calls | same | 19 / 1 | 19 / 19 | 19 / 20 |
| Largest playlist: long tasks while it loads | same | 0 ms | 0 ms | 50 ms |
| Playlists grid, first open: long tasks | `music-library.mjs grid` | 0 ms | 0 ms | 50 ms |
| Playlists grid, first open: renderer CPU (6 s) | `process-cpu.sh 6`, mean of the runs | 6.2% (5.3-6.8) | 5.3% (3.5-6.2) | 8% |
| Playlists grid, second open: renderer CPU (6 s) | same | 3.9% (2.8-5.3) | 2.6% (0.2-5.0) | 5% |
| Playlists grid, first open: IPC calls / Apple requests | `music-library.mjs grid` | 1 / 1 | 17 / 17 (`76dff3d31`; 10 / 10 at `a123eee6a`) | 1 + one per cover tile on screen (17 / 17 in this library) |
| Playlists grid, second open: IPC calls / Apple requests | same | 1 / 0 | 1 / 0 | 1 / 0 |
| Playlists grid, first open: artwork requests / KB | same | 39 / 289 | 27-29 / 213-494 (`76dff3d31`) | 60 / 500 |
| Playlists grid, second open: artwork requests | same | 34-36 | 0-2 (`76dff3d31`) | 5 |
| Playlists grid, scroll to the end and back: long tasks | `music-library.mjs scroll` | 0 ms | 0 ms | 50 ms |
| Same scroll, first time: cover reads (limit 4) | same | 0 | 22-38 (`76dff3d31`; 25-28 at `a123eee6a`) | one per cover tile, no repeats (54 in this library) |
| Renderer JS heap after GC, five largest playlists opened | `music-library.mjs memory` | 102.6 MB | 101.3-102.3 MB | 125 MB |
| Renderer RSS, same | `ps` | 295 MB | 265-280 MB | 360 MB |

- **Full list:** the old main-process loop read the 19 pages one after
  another and returned them together. Reading them from the view one at a
  time measured 14.7-15.0 s (a page waited for the view to update before the
  next request), so the view reads the first page, then the rest four at a
  time (Apple reports the total) and appends them in order.
- **Covers** cost one `tracks` read with limit 4 per cover tile that comes on
  screen, at most four at a time, never while the window is hidden (verified:
  0 reads while hidden, 9 once visible), then nothing: a bounded LRU (300)
  serves later opens. Each cell requests Apple's artwork at its own pixel size
  (96 px here). Since `76dff3d31` a cover tile is any playlist whose artwork
  the renderer cannot load: 54 of the 61 here, 37 with none from Apple and 17
  with an uploaded cover on `*.blobstore.apple.com`, which the CSP blocks. A
  first open reads the 16 on screen and a scroll reads the rest (22-38 across
  runs, depending on how much the first open reached; every read was a
  different playlist, checked by playlist id). The blocked cover requests are
  gone: 34 per open at `a123eee6a`, 0 now.
- **`76dff3d31` re-bench** (2026-10-13, interleaved with `a123eee6a`, 3 rounds,
  main cache cold before each): long tasks 0 on open and scroll for both.
  Renderer CPU over 6 s, first open 8.0% (6.2-9.0) at `a123eee6a` vs 7.0%
  (2.7-11.5) now; second open 6.6% (4.2-8.0) vs 7.0% (4.8-10.5): no difference
  within the noise. The whole session ran hotter than the baseline run (the
  old tiles measured 6.6% on second open, against the recorded 3.9%), so the
  CPU rows above keep their baselines.
- **Ceilings raised, approved by Arul on 2026-10-13:** the first-open
  IPC/Apple row (was 14 / 14) and the scroll cover-read row (was 37) were set
  from the `a123eee6a` numbers, before uploaded-cover playlists got covers.
  `76dff3d31` reads one more page per newly covered tile (17 on first open, up
  to 38 on scroll in this library), and removes the 34 blocked artwork
  requests per open, so total requests fall and CPU is unchanged. The ceilings
  are now per tile: 1 + one read per cover tile on screen, and one read per
  cover tile over a full scroll, never repeated.
- **Not done:** a playlist's own uploaded cover (`*.blobstore.apple.com`) is
  still not shown. Allowing it would load each as a fixed 1200x1200 JPEG with
  no size parameter, under a signature that changes on every library read
  (after the 60 s cache).

The scripts default to CDP port 9222; an App Control launch picks its own, so
pass `CDP_PORT=<port>` (and edit the port in `process-cpu.sh`,
`gpu-trace.mjs` and `route-sweep.mjs`, which pin 9222).

- **The tab's progress line** restarted a 1 s linear transition on every
  position tick, so Chromium drew the whole window at display rate for as
  long as a song played, on every tab. It now steps once a second.
- **State pushes:** the host ticks the position once a second, and the main
  process forwarded each tick to every window. Renderers interpolate the
  position, so a tick that agrees with that within 1.25 s is now dropped
  (MusicKit reports whole seconds), as is a broadcast equal to the last one.
- **The host** is a WKWebView with no window on screen, which WebKit throttles
  like a background tab; 73-81 MB across the host, its WebContent, Networking
  and GPU processes. The Windows host (WebView2) measured 141 MB private.
- **The Windows Spotify host** (same `ade-music-host.exe`, `--page page-spotify`,
  Spotify's Web Playback SDK instead of MusicKit) measured on 2026-10-15 at
  `be5b0670b` on Arul's Windows 11 PC, dev build, playing a full track to DAEX's
  own Connect device: 3.5% CPU and 237.7 MB private across the host and its 9
  WebView2 children; 0.2% and 237.2 MB paused. The memory is 1.7x the Apple
  Music host's 141 MB because the SDK runs its player in an `sdk.scdn.co`
  iframe and Widevine decodes in its own process, so the tree has more
  renderers; `--renderer-process-limit=1` does not cover either. Ceiling:
  6% CPU playing, 320 MB private.
- **Open item:** while the playing song's row is on screen, its three
  equalizer bars (a CSS `steps()` animation) make Chromium update style and
  draw every frame (243 style updates/s on this 240 Hz display). Driving the
  same steps from Web Animations or from a timer cut style updates to 53-62/s
  but did not lower renderer or GPU process CPU in an A/B, so the CSS stays.

### Hosted web client

Cold signed-out load of the production build, interleaved A/B, 5 runs each
(`npm run bench:webclient -- --root <before> --compare <after>`).

| Metric | Before | Baseline | Ceiling |
|---|---:|---:|---:|
| Entry stylesheet (KB, raw) | 656.7 | 57.1 | 75 |
| Cold signed-out transfer (KB) | 1,555.8 | 736.0 | 900 |
| Cold signed-out CSS (KB) | 666.0 | 66.6 | 85 |
| Cold signed-out JS (KB) | 739.0 | 518.4 | 650 |
| Cold signed-out requests | 47 | 46 | 60 |
| Cold signed-out heap after GC (MB) | 2.7 | 2.3 | 3.0 |
| First contentful paint (ms) | 72 | 44 | 60 |
| React mounted (ms) | 51.1 | 37.8 | 48 |
| Sign-in card visible (ms) | 99.1 | 86.1 | 100 |
| DOMContentLoaded (ms) | 34.7 | 21.6 | 28 |

The sign-in screen is checked for sameness with computed styles, not by eye:
every standard property of every element (and `::before`/`::after`), old build
against new, with no difference in either set:

- 548,550 properties in ten interaction states (dark and light; default,
  hover, focus-visible, active, and a real pointer over the card);
- 403,542 properties in twelve stored-appearance states (default, light,
  follow-system in both OS modes, the legacy theme key, a retired theme id, a
  library theme, system fonts with Reduce motion, an image scene, a gradient
  scene with dots, and two flair themes).

`appStore` is out of the signed-out graph: the appearance values live in
`state/appearanceStore.ts`, which `appStore` registers with when it loads.
Not measured: the signed-in client over DAEX Relay. The bench cannot sign in,
and a measurement in DAEX's own browser would register a new device on the
account, so it waits for a go-ahead.

### Sign-in card with a picture

Measured on 2026-11-16 on the same MacBook Pro, load average 11-14, with
`npm run bench:webclient -- --skip-chat --runs 5`, interleaved. Before is
`6aafefa5a` (main). After is the sign-in branch (the custom Clerk card and
the Mountain vista picture for new visitors).

| Metric | Before | After |
|---|---:|---:|
| Cold signed-out requests | 79 | 81 |
| Cold signed-out transfer (KB) | 1,424.9 | 1,555.1 |
| Cold signed-out JS (KB) | 1,181.5 | 1,207.0 |
| Eager JS (KB, gzip) | 167.8 | 168.7 |
| Cold signed-out images (KB) | 71.4 | 171.3 |
| Cold signed-out heap after GC (MB) | 3.5 | 3.7 |
| First contentful paint (ms) | 48 | 44 |
| Sign-in card visible (ms) | 111.2 | 100.5 |
| Long-task total (ms) | 0 | 0 |

- The image increase is deliberate. A new visitor sees the picture behind the
  sign-in card: a 73 KB WebP copy (1920 px) plus the 26.5 KB thumbnail that
  gives the theme its colours. The owner approved the ceiling of 200 KB.
- The JS increase is the sign-in card and its small Clerk client. The Clerk
  SDK (about 570 KB) is not used.
- The bench serves the build from localhost. Production Clerk refuses that
  origin (CORS), so the two Clerk requests fail there and the card falls back
  to the one button. On app.ade-app.dev the card also loads the Clerk
  environment (about 2 KB).
- Main was already above the requests, transfer and JS ceilings of the table
  above before this branch (79, 1,424.9 KB and 1,181.5 KB). This branch did
  not cause that, and it needs its own pass.

### Web client startup back under its limit

Measured on 2026-12-03 on the Mac Studio, load average 9-12, with
`npm run bench:webclient -- --skip-build --skip-chat --runs 3`. Before is
`2668202c0c` (main), whose build the 1000 KB startup limit refused to deploy.

| Metric | Before | After | Ceiling |
|---|---:|---:|---:|
| Startup size, raw (KB, `check-webclient-entry.mjs`) | 1,023.6 | 585.5 | 900 in CI, 1,000 at deploy |
| Cold signed-out requests | 139 | 95 | 60 |
| Cold signed-out transfer (KB) | 2,540 | 1,643 | 2,000 |
| Cold signed-out JS (KB) | 2,186 | 1,293 | 950 |
| Cold signed-out heap after GC (MB) | 5.6 | 4.2 | 3.5 |
| Sign-in card visible (ms) | 117 | 120 | 190 |
| Long-task total (ms) | 0 | 0 | 10 |

Requests, JS and heap are still above their ceilings, as they were before this
change. The Sentry chunk is 442 KB of the JS and needs the owner decision noted
above.

### Web client speed pass (signed-out, signed-in boot, Settings)

Measured on 2026-12-03 on the Mac Studio (Chrome/158, load average 12–14).
Before is `0982988253` (main after PR #2952); after is this branch
(`daex/web-client-speed`). Ceilings are unchanged; every signed-out metric is
now under its ceiling without changing error reporting or delaying Sentry
(named `@sentry/react` imports let Rolldown tree-shake Replay/Tracing/Feedback
from 442 KB down to 93 KB).

**Signed-out cold load** (`npm run bench:webclient -- --skip-build --skip-chat --runs 3`, median):

| Metric | Before (`0982988253`) | After | Ceiling |
|---|---:|---:|---:|
| Startup size, raw (KB, `check-webclient-entry.mjs`) | 585.5 (44 JS files) | 269.2 (5 JS files) | 900 in CI, 1,000 at deploy |
| Cold signed-out requests | 95 | 49 | 60 |
| Cold signed-out transfer (KB) | 1,643.2 | 957.0 | 2,000 |
| Cold signed-out JS (KB) | 1,292.7 | 620.2 | 950 |
| Cold signed-out heap after GC (MB) | 4.2 | 3.3 | 3.5 |
| Sign-in card visible (ms) | 128.9 | 122.3 | 190 |
| Long-task total (ms) | 0 | 0 | 10 |

**Signed-in production boot & Settings** (same production `dist/web-client` in
headless Chrome with an IndexedDB-seeded test session and local CDP mock for
account-directory + push-relay, plus static chunk graphs):

| Metric | Before (`0982988253`) | After |
|---|---:|---:|
| Signed-in cold boot: static requests / JS requests | 580 / 544 | 444 / 415 |
| Signed-in cold boot: JS / total static (KB) | 7,079.2 / 8,460.9 | 4,954.5 / 6,231.6 |
| Signed-in cold boot: heap after GC (MB) | 24.57 | 18.52 |
| Signed-in cold boot: mounted (ms) / long tasks | 343.6 / 0 ms | 298.8 / 0 ms |
| Signed-in cold boot: API calls (`GET` / `PUT` `/attention/account/settings`) | 149 (108 GET, 31 PUT) | 14 (1 GET, 3 PUT) |
| Signed-in warm boot: API calls (`GET /attention/account/settings`) | 22 (10 GET) | 13 (1 GET) |
| `App` static chunk graph (raw / gzip) | 5,976.3 KB / 1,968.7 KB | 3,182.8 KB / 1,102.5 KB |
| `SettingsPage` static chunk graph (raw / gzip) | 7,845.8 KB / 2,463.1 KB | 3,018.6 KB / 986.9 KB |

### Under load: four projects open

The rows above used one project and three chats. These used four real
projects open as tabs (ADE, Versic, crumb, fleet), every chat of the ADE
project loaded (eight, the largest 13,240 events), measured as an alternating
A/B in one app session (`scripts/perf/ui/interaction.mjs`, warm rounds).

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Project switch: first changed frame (median) | `interaction.mjs projects` | 173-180 ms | 53-55 ms | 75 ms |
| Project switch: longest frame | same | 112-184 ms | 0-50 ms | 60 ms |
| Project switch: page settled | same | 240-580 ms | 96-228 ms | 300 ms |
| Project switch: component renders | render counter | 12,950 | 4,890 | 6,500 |
| Tab switch: first changed frame (median) | `interaction.mjs tabs` | 59-63 ms | 28-32 ms | 45 ms |
| Tab switch: component renders | render counter | 1,227 | 722 | 950 |
| Chat switch: first changed frame (median) | `interaction.mjs chats` | 41-43 ms | 41-47 ms | 60 ms |
| Renderer JS heap after GC | CDP | - | 205 MB | 260 MB |
| Renderer at idle: main-thread work | CDP `Performance.getMetrics`, 30 s | - | 8.6 ms/s | 30 ms/s |

Chat switches did not move. A real Haiku reply streaming into a short chat in
this state drew 240 frames a second with no frame over 6 ms.

### Production build streaming

The dev build pays for React's development checks. The same replay against
production builds of the old and the new renderer (`vite build`, a static
server, headless Chrome, site data cleared before each run, interleaved):

| Metric | Before | Baseline | Ceiling |
|---|---:|---:|---:|
| Script per streamed event | 5.6 ms | 3.4 ms | 4.5 ms |
| Main-thread task time per event | 6.7 ms | 4.4 ms | 5.8 ms |
| Renderer CPU while streaming (30 events/s) | 23.7% | 16.8% | 22% |

### Terminals: output floods and switching (2026-10-20)

Same Mac Studio, dev build with its own socket, the ADE repository open, a
dozen chats in the Work list. Before is main at `45458b44e`; baseline is the
ademark-terminals branch. One terminal floods while the renderer calls
`sessions.get` again 100 ms after each reply (`terminal-flood.mjs`).

| Metric | Script | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| `seq 1 2000000` (16 MB): time to finish | `terminal-flood.mjs <lane> seq` | not done in 120 s | 6.3-11.2 s | 15 s |
| Same: brain CPU | same | 85-107 s (still going) | 4.6-7.1 s | 10 s |
| Same: `sessions.get` p50 / max | same | 4 ms / 30 s timeout | 2-4 ms / 2.2-6.4 s | 10 ms / 8 s |
| 200 MB colored `yes`: `sessions.get` p95 over the first 120 s | `terminal-flood.mjs <lane> yes` | 23.4 s | 3 ms-6.6 s | 8 s |
| Brain's longest single task during a flood | CPU profile through the brain's inspector | 809 ms | 342 ms | 500 ms |

Before, the brain re-copied a 2M-character live tail and re-ran the resume
scan on every PTY chunk, so one flooding terminal pinned it and every other
request (opening a terminal, a chat action) timed out.

Replies also share the brain-to-desktop socket with terminal output, and a
macOS unix socket moves 8 KB per round trip, so the brain queued the flood
(19-20 MB on `seq`, 66-67 MB on 200 MB `yes`, past the 64 MB point where it
drops a client) and replies waited behind it. Flow control (a later commit
on the same branch) pauses the flooding PTYs while the desktop is over 1 MB
behind. These rows were measured with an isolated dev brain (own `ADE_HOME`,
scratch project, sync off), before and after that commit:

| Metric | Script | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| `seq` 16 MB: time to finish | `terminal-flood.mjs <lane> seq` | 6.7-7.2 s | 6.6-9.4 s | 15 s |
| Same: brain reply p95 / max | same | 1.3-1.7 s / 2.1 s | 0.16-0.49 s / 0.6-2.1 s | 1 s / 3 s |
| Same: socket backlog peak (brain inspector, `writableLength`) | same | 19-20 MB | 1.2-1.3 MB | 4 MB |
| 200 MB `yes`: time to finish | `terminal-flood.mjs <lane> yes` | 16.0-17.6 s | 17.6 s | 25 s |
| Same: brain reply p95 / max | same | 3.1-3.6 s / 4.0 s | 61 ms / 321 ms | 1 s / 2 s |
| Same: socket backlog peak | same | 66-67 MB | 1.4 MB | 4 MB |
| Echo in a second terminal during the `seq` flood, median / max | a probe that types a marker and polls the live tail | - | 27-32 ms / 0.7-1.1 s | 100 ms / 2 s |

The window sizes were picked by measurement: 512K/128K left the socket idle
between pauses and slowed the flood 2-4x; 2M/512K doubled reply waits.

Terminal switching, 16 shells each holding 12,000 colored lines, every one
shown, then every one shown again, Work to Files to Work between
measurements (a dev-only probe read xterm's buffers):

| Metric | Before | Baseline |
|---|---:|---:|
| Copies of a terminal's history in its scrollback after two visits | 2-5 | 1 |
| xterm buffer lines across the 16 terminals | 103,398 | 32,528 |
| Renderer JS heap after the second pass | 133.9 MB | 126.5 MB |
| First reveal: text on screen, median / max | 172 / 243 ms | 175 / 267 ms |
| Revisit: text on screen, median / max | 23 / 43 ms | 26 / 59 ms |

PTY host processes (isolated dev brain, `footprint` of each `ptyHostWorker`
child of the brain):

| Metric | Before | Baseline | Ceiling |
|---|---:|---:|---:|
| PTY host memory with 8 terminals open | 8 hosts, ~144 MB (18 MB each) | 1 host, 18 MB | 40 MB |
| Echo in a terminal while another in the same host floods, median / max | 27-32 ms / 0.7-1.1 s (separate hosts) | 2 ms / 562 ms | 100 ms / 2 s |

WebGL contexts of parked terminals, measured directly with DAEX's xterm and
WebGL addon in the dev renderer (8 terminals, 3,000 colored lines each). The
Work tab could not be driven: an isolated dev home stops at the sign-in gate.

| Metric | Value |
|---|---:|
| GPU process memory per WebGL context | 8-19 MB |
| Reveal with the context kept, median / max | 8 / 85-233 ms |
| Reveal with the context re-acquired, median / max | 12-14 / 28-67 ms, no long tasks |

So a terminal parked for 30 s gives its context back, and takes one again
when it is shown (about 5 ms more per reveal).

### Brain: file watchers

Before the native tree watch, every watcher on macOS polled: each path under
the watched root was checked once a second on the brain's worker threads.

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Paths still polled one minute after the Files tab closed, when the page reloaded twice while it was open | `process.getActiveResourcesInfo()` in the brain | 6,994 | 3 | 10 |
| Brain CPU in that state | `process-cpu.sh` | 5.7% | 0.6% | 2% |
| Brain CPU with two leaked watchers on a large project (29,256 paths) | same | 19-20% | - | - |
| Paths still polled 22 s after a client's connection closed with a watch open (15,958 paths) | same | never released | 3 | 10 |

A watcher that is in use used to cost the same poll. On macOS a directory tree
is now watched with one recursive native watch (`watchTree`,
`services/shared/treeWatcher.ts`); measured on this repository's root with
`tree-watcher.bench.mts`, and in the app with the Files tab open:

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Brain CPU, Files tab open on a lane worktree (6,994 paths), nothing changing | `process-cpu.sh` | 5.7% | 0.5% | 2% |
| Paths polled each second in that state | `process.getActiveResourcesInfo()` | 6,994 | 3 (and one native watch) | 10 |
| Watcher CPU at idle over 5 s, repository root | `tree-watcher.bench.mts` | 680-840 ms | 3-66 ms | 150 ms |
| Time until the watcher is ready, repository root | same | 423-438 ms | 94-97 ms | 250 ms |
| Longest event-loop block on open and close | same | 30 ms | 2 ms | 20 ms |
| The same block with chokidar's own native mode (why polling was chosen) | same, `WITH_NATIVE_CHOKIDAR=1` | 13,207 ms | not used | - |

The three config files of each open project (`ade.yaml`, `local.yaml`,
`local.secret.yaml`) went through the same 1 s poll. They now have one native
watch each (`watchFileSet`, `services/shared/fileSetWatcher.ts`). A missing
file is checked every 5 s. A watched file gets a 30 s safety stat, because a
network volume sends no native event for an edit made on another machine.
Measured 2026-11-16 on this Mac (Node 26.3) with a Node process that holds
only the watch, `proc_pid_rusage` over 20 s (before) and 90 s (after):

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Wakeups a second from the config watch of one open project, one file missing | `proc_pid_rusage` wakeups | 2.65 | 0.66 | 1 |
| The same with all three files present | same | 2.35 | 0.24 | 0.5 |

### Brain: memory a loaded brain keeps

Measured 2026-10-20 on this Mac (Node 26.3), lane `ademark-brain-memory`.
The installed brain logs its memory every five minutes as
`brain.memory_sample` (`rssBytes`, `heapUsedBytes`, `externalBytes`) in
`<ADE_HOME>/runtime/brain.jsonl`, `~/.ade/runtime/brain.jsonl` for the
installed app. That log is how the installed numbers below were read; nothing
attached to the installed brain.

The installed brain, for scale (41 registered projects, about 150 child
processes): 706 MB footprint after 9.5 h, peak 2,426 MB; `heapUsedBytes`
126 MB at start, climbing to about 480 MB by hour 9. About 580 MB of the
footprint is the V8 heap; native malloc is about 30 MB.

The dev brain rows run on a throwaway `ADE_HOME`, six throwaway projects, a
clean provider environment, an inspector on the dev brain only, and a forced
GC before each read. Load: 12 Claude Haiku chats (two turns each, large shell
output), a history read of each, 6 archived, then 11 idle minutes.

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Dev brain after the load and 11 idle minutes: heap used / footprint | `bench2.sh` style run: `cdp.mjs mem` and `footprint`, same load both sides | 115.1 MB / 245 MB | 101.9 MB / 209 MB | proposed, needs approval: 120 MB / 260 MB |
| Brain bundle source text held for the life of the process | heap snapshot, largest string | 44.0 MB (two bytes per character) | 22.0 MB (ASCII) | 23 MB |
| Chat event rings, one project: the 51 chats the installed brain served in its last 9.5 h, rebuilt from their real transcripts with the ring's caps (4,000 events, 4 M characters) | `ring-sim.mjs` (one-off, no bench file yet) | 98.5 MB, held until restart | 0 after 10 quiet minutes; 29 MB for the 23 chats active in the busiest 10 minutes measured | proposed, needs approval: 0 when every chat is quiet |
| Parsed transcript windows, one project (32 chats × 2 MB tail) | `tcache-sim.mjs` (one-off) | 47.4 MB, refilled every 10 min by the stale-run sweep | 0 when no history read in 10 min | proposed, needs approval: 0 when no reads |
| Slash-command discovery, retained per cached folder (this repository) | `disc-measure.ts` (one-off) | 1.36 MB | 0.12 MB | 0.25 MB |

Electron main's bundle had the same two-byte source: 18.7 M characters, 37 MB
held, about 19 MB as ASCII (`scripts/build/asciiBundleSource.ts` covers both
bundles). Not measured in a running app: the dev app was not launched for this
lane.

The event ring and the transcript windows were bounded by count per project
(64 and 32 chats), never by time, so a long-lived brain kept every recent
chat's history until it restarted, once per open project. A chat quiet for
10 minutes now gives both back; its transcript already holds every event, and
the idle release skips a chat whose transcript had a failed append (the count caps still apply).

The events are the same as the poller's: `tree-watcher-parity.mts` runs both
on one temp tree through 18 kinds of file operation (create, change, delete,
directory trees, renames, moves in and out, atomic saves, slow writes, bursts,
symlinked directories, ignored paths) and compares what each reports. Over
300 steps and five seeds, two things differ. A file replaced by a directory of
the same name: the poller reports one wrong `change`, the native watcher the
delete and the creates (on purpose). A file written in pieces: either watcher
may report a `change` after its `add`, depending on timing; the file's final
state is reported by both.

## Mac Studio (M4 Max), switch pass: press to content

The rows above time a switch from its click handler. A click fires on
mouse-up, and the button of a normal click is down for 60 to 120 ms first, so
those rows left out most of what the reader waits for. These rows start the
clock at the press. Chat rows, the page tabs of the project sidebar, and the
machine tabs and project tabs of the top bar switch on the press
(`lib/pressActivation.ts`). A drag of a background project tab brings its
project to the front, as a browser tab does.

| | |
|---|---|
| Machine | Mac Studio (Mac16,9), Apple M4 Max, 14 cores, 36 GB, 5120x1440 display at 240 Hz |
| Build | dev build, `npm run dev:desktop` with its own runtime socket, sync OFF |
| Project | four real projects open as tabs (ADE, Versic, crumb, fleet), five chats in the Work list of ADE |
| Input | CDP `Input.dispatchMouseEvent`: 250 ms hover, press, 90 ms hold, release |
| Background | other agents and test runs on the machine; 1-minute load average 9-19 during the timed runs |
| Measured | 2026-10-11, main at `261940374` against the switch pass (on main as `38fad326d`; the project-tab row is `bbfe4e739`), as an alternating A/B in one app session (the renderer sources swapped by hot reload), two pairs each, warm rounds |

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Chat switch: press to content (median; range over the chats) | `press-to-paint.mjs chats` | 136-137 ms (124-138) | 47-51 ms (39-51) | 70 ms |
| Page tab switch: press to content | `press-to-paint.mjs tabs` | 118-120 ms (99-142) | 24-26 ms (7-39) | 50 ms |
| Page tab switch: press to the first frame (the tab strip marks the tab) | same | 100-101 ms | 8 ms | 16 ms |
| Project switch: press to content (its own alternating A/B, 2026-10-11: before is main at `2981421d5`, baseline is the project-tab change on top of it, load average 8-17) | `press-to-paint.mjs projects` | 136-137 ms (134-142) | 44-51 ms (40-54) | 70 ms |
| Rapid chat clicks (5 chats, 120 ms apart, 40 ms hold): last press to that chat's content | `press-to-paint.mjs rapid` | 89-91 ms | 44-51 ms | 70 ms |
| Rapid chat clicks: main-thread task time of the burst | same | 506-510 ms | 511-587 ms | 750 ms |
| Warm chat switch: main-thread task time, script time (700 ms after the click, idle subtracted, median of 20) | CDP `Performance.getMetrics` | 118-126 ms, 55-56 ms | 114-116 ms, 51-52 ms | 150 ms, 70 ms |
| Chat open, cold (after a page reload): press to content | `press-to-paint.mjs chats 1` | not measured as an A/B | 89-266 ms | 350 ms |
| Renderer JS heap after GC, after a visit to all 16 chats of the four projects | CDP `HeapProfiler.collectGarbage` + `Performance.getMetrics` | 235 MB | 246 MB | 260 MB |

The rows that time from the click handler did not move (`interaction.mjs`,
same session): chats 42 ms, page tabs 26 ms, projects 48 ms to the first
changed frame.

What the profile of a warm chat switch showed (CDP trace and CPU profile, 12
to 24 switches):

- The switch is one synchronous task of about 35 ms in the dev build: about
  24 ms of React work (the pane renders about 11 times for one switch, and
  about 350 components mount for the new rows) and about 10 ms of style and
  layout that the row measurement forces. The first frame follows it.
- The history read that follows a switch must give back the event list that
  the pane holds when nothing changed, or the transcript renders a second
  time, 10 to 18 ms after the first frame. Two things keep it so:
  `mergeAgentChatHistorySnapshot` hands back the held envelope of a tool call
  that a provider sent twice, and `RuntimeRpcClient` decodes its stream with
  a `StringDecoder` (a read that is decoded alone turns a multi-byte
  character at its boundary into U+FFFD, at a different place each time).
- The history read itself takes 4 to 19 ms. A cold open is slow because of
  its first render (row build, markdown parse, mounts), not because of data.

Measured and not kept:

- A read of a chat's history when the pointer rests on its row. Cold opens
  stayed in the same range (82-512 ms with it, 89-266 ms without), because
  the read is not what a cold open waits for.
- A project tab press that switches back when the press becomes a drag of
  the tab. A project switch is not a view change only (it writes the
  recent-project order in the main process and resets per-project state), so
  the way back was a second full switch.

The ceiling of the project row is 70 ms, the same as the chat row.

Not measured: the machine tabs of the top bar (Chats, Browser, Music), which
use the same press path as the page tabs.

Open items from this pass:

- A warm chat switch is still about 45 ms from the press in the dev build.
  The next cost to remove is the number of renders of the chat pane per switch
  (about 11) and the mount of every row of the new chat.
- Showing a parked chat pane is not cheap either: the return to the Work tab,
  which shows a pane that stayed mounted, takes 24-34 ms. A pool of mounted
  chat panes would gain little until the pane renders fewer times.
- After the older history of a chat has loaded in idle slots, the next history
  read removes the repeated tool calls of those pages and renders the
  transcript once more (once per chat per session).
- The view cache keeps a chat until 128 MB of cached events are held. A
  session that visits many long chats holds all of them up to that limit; the
  heap row above is 16 chats.

### Project database identity guard

Measured on macOS arm64, Node 26.7.0, warm interleaved medians across seven
runs of 20,000 SQLite operations; implementation commit `b34127f77`
(baseline `96e4a0de6`):

| Metric | Before | After | Budget |
|---|---|---|---|
| 100-row KV list query | 32.64 μs | 35.17 μs | Existing 25% regression rule |
| Device/inode guard incremental cost per operation | — | 2.53 μs | 5 μs |

The representative query increases 7.75%. A trivial one-row KV read increases
5.48 → 8.34 μs (+2.86 μs); this small query pays the full identity-check cost.
Checks run per operation to avoid a polling window that can write to a moved
file. These service measurements do not establish Electron idle, GPU, typing,
or memory numbers. Full desktop scenarios were not measured for this change.

The desktop main process also checks each open project's `ade.db` every
5 seconds (`openProjectDataWatch.ts`); no renderer work until it fires. While
the recovery screen waits on missing data it diagnoses every 2 seconds; the
Trash lookup inside is cached for 5 seconds per project. Measured with an
ad-hoc Node loop (`fs.promises.stat(…, { bigint: true })`, 200 warm-up calls,
then the mean of 2,000) on the same machine, commit `9ee2c4ae0`:

| Metric | Before | After | Budget |
|---|---|---|---|
| Open-project data watch, per open project per 5 s tick | — | 10 μs | 100 μs |

## Mac Studio (M4 Max), Codex chats on one app-server

Same Mac Studio as above (Mac16,9, M4 Max, 36 GB, macOS 27.0), measured
2026-10-20 on the `ade/ademark-shared-codex` branch over main at `0d9211fd1`.
The dev brain ran on a throwaway `ADE_HOME` and a scratch project with sync
off; Codex 0.162.1, model `gpt-6-luna`. "Before" is the same build with
`ADE_CODEX_SHARED_APP_SERVER=0` (one app-server per chat, as on main). Main
itself, with 5 chats idle after one turn, ran 5 app-servers at 422 MB plus
43 MB of hosts.

### Codex chats: app-server processes

N Codex chats created with `daex chat create` and all mid-turn at the sample
(each runs `sleep 90` before printing its `ADE_CHAT_SESSION_ID`); physical
footprint (`footprint`) of the `codex app-server` processes under the brain
plus their `codex-code-mode-host` children. Every chat printed its own id.
Per-thread MCP servers (Lane H) and the `codex exec` side jobs (session titles)
are not in these numbers. Standalone: `scripts/perf/service/codex-app-server.bench.mts`
(no app, temp `CODEX_HOME`; `--turns` runs one short model turn per thread).

| Metric | Before | Baseline | Ceiling |
|---|---|---|---|
| 1 Codex chat | 125 MB, 1 process | 112 MB, 1 process | — |
| 5 Codex chats at once | 736 MB, 5 app-servers + 5 hosts | 240 MB, 1 app-server (168 MB on a rerun) | proposed, needs approval: 350 MB |
| 10 Codex chats at once | 1,745 MB, 10 app-servers + 4 hosts | 394 MB, 1 app-server + 2 hosts | proposed, needs approval: 600 MB |
| A later chat's thread ready (`thread/start` incl. process start), bench | 41 ms (new process); the first chat 375–484 ms | 7–8 ms | — |
| Input tokens, a new chat's first turn (`hi`), from Codex's own usage | 24,211 | 24,312 (no change: a new thread lists its skills either way) | — |
| Input tokens, a resumed chat's turn (`ok`) after Restart | 26,520 | 26,637 (+~110, unexplained) | — |

Crash check: `kill -9` of the shared app-server with 3 chats mid-turn; all
three reported `Codex app-server exited`, and each resumed its own thread on
one new process with its next message. A model and permission switch in one
chat, an approval, and an interrupt left the other chats on the process alone.
Some resumed turns waited 30–50 s for the model's first output in both
columns; that wait is not the app-server's.

## Mac Studio (M4 Max), PRs tab: GitHub requests (2026-10-26)

Dev app on its own socket, pointed at a throwaway shallow clone of
a large public repo (1,400+ open PRs, so every list walk hits the 10-page
budget), warm project database. The app starts on Lanes, waits 25 s, then
opens `#/prs?pr=23706` (42 files, 28 commits, CI finished) and sits idle for
5 minutes. Every GitHub request the brain sends is logged by a temporary
trace in its request wrapper (not committed). Before is `a2659aa41`; after is
this branch's PRs speed commits; both runs on the same clone and database,
minutes apart. Not the baseline machine.

| Metric | Before | After | Ceiling |
|---|---|---|---|
| Opening the PR: GitHub requests in its first 60 s | 57 (29 per-commit check reads) | 22 (one GraphQL rollup for the commit checks) | not set yet; needs approval |
| Opening the PR: most requests in flight at once | 19 | 6 (the process-wide cap) | 6 |
| Opening the PR: time until the overview body shows | 1,118 ms | 710–896 ms | not set yet; needs approval |
| Launch to the PRs tab: PR-list pages read | 29 (three full walks) | 14 (one full walk, then one page per refresh) | not set yet; needs approval |
| Idle with the PR open: GitHub requests per hour | 1,680 (40+ list pages, 24 CI job reads and 12 `GET /user` per 5 min) | 600 (no list walks, no job reads, 4 `GET /user`) | not set yet; needs approval |
| Idle with the PR open: requests per hour that count against the rate limit (not `304`) | 540 | 144 (merge box and review threads GraphQL reused while the PR is quiet) | not set yet; needs approval |

The list rows paint from the local cache in 80–130 ms in both, so time to
rows did not move. Most idle requests are `304 Not Modified` answers, which
GitHub does not count against the rate limit. The tab still loads the first
PR's detail when it opens without a deep link: that PR is the one on screen,
so its reads are the point, not waste.

Writing in a PR (mention search, references, checkbox permission), dev app on the
Mac Studio against a private test repo, 2026-11-09:

| Metric | Measured | Ceiling |
|---|---|---|
| A new `@` query: GraphQL requests | 1 per distinct query per repo and minute, after 180 ms of no typing (312 ms) | not set yet; needs approval |
| The same `@` query again, or five at once | 0 requests (1 ms; joined and cached 60 s) | not set yet; needs approval |
| `#` references for a repo: GraphQL requests | 1 per repo per 2 minutes, however many writers type | not set yet; needs approval |
| Opening a PR with task boxes when the viewer is not its author | 1 permission read, shared with the mention cache; 0 otherwise | not set yet; needs approval |

Account PR list read straight from GitHub (`useAccountGithubPulls`, the
direct client with the account's GitHub App sign-in), 2026-11-11. No screen
draws it yet, so this is the request budget only: the store driven by a
virtual clock for one hour against a local fake GitHub that answers ETags
like GitHub (scratch harness, not committed). Not the baseline machine.

| Metric | Measured | Ceiling |
|---|---|---|
| Visible, list unchanged, one page (40 PRs), two components on it | 61 requests per hour, 1 counts (60 are `304`) | not set yet; needs approval |
| Visible, list unchanged, three pages (120 PRs) | 180 requests per hour, 0 count | not set yet; needs approval |
| Visible, three pages, a change every 10 minutes | 180 requests per hour, 18 count | not set yet; needs approval |
| Window hidden | 0 requests and no timer; one read when it shows again | 0 |
| App not installed on the owner, visible | 14 requests per hour (a retry every 5 minutes, diagnosis cached 5 minutes) | not set yet; needs approval |
| Requests in flight | at most 6 (the desktop shares the main-process gate) | 6 |

Account issue reads through the same store (`useAccountGithubIssues`,
`useAccountGithubIssue`), 2026-11-12, measured the same way: the store on a
virtual clock for one hour, with a fake client that answers `304` after the
first read (scratch harness, not committed). No screen draws them yet.

| Metric | Measured | Ceiling |
|---|---|---|
| Issue list, unchanged, one page, two components on it | 61 requests per hour, 1 counts | not set yet; needs approval |
| One issue open (the issue and its comments), unchanged | 122 requests per hour, 2 count | not set yet; needs approval |
| Issue list, window hidden for 40 of the 60 minutes | 21 requests, 0 while hidden | 0 while hidden |
| Issue list, App not installed on the owner | 13 requests per hour (a retry every 5 minutes) | not set yet; needs approval |

Project config snapshot read (`projectConfigService.get()`) with the account
settings layer on, 2026-11-12, Mac Studio with other agents running: a
`local.yaml` with 6 test suites and the AI keys, an in-memory account store
holding the same rows, 200 reads in one process (scratch harness, not
committed). Coercion and validation answers are kept for 5 seconds.

| Metric | Measured | Ceiling |
|---|---|---|
| One snapshot read, no account layer (signed out, no remote) | 0.31 ms | not set yet; needs approval |
| One snapshot read, account layer on | 0.64 ms (3.4 ms before the 5-second cache) | not set yet; needs approval |

## iOS app: Lanes and PRs (simulator)

The iOS app is measured on its own columns: a simulator on the Mac Studio
(Mac16,9, M4 Max, 36 GB, macOS 27.0), iPhone 17 Pro on iOS 26.3, Debug
build, paired to that Mac's brain with the ADE repository open (8 lanes,
7 open / 1,247 merged / 186 closed PRs). Measured 2026-10-13 against main
`3137fc9b9`, other agents and builds running on the Mac.

How: launch with field diagnostics on
(`xcrun simctl spawn <udid> defaults write com.ade.ios adeScrollDiagnostics -bool YES`),
open the project, then run
`apps/ios/Scripts/bench-lanes-prs.sh <udid> "<lane name>" <pr number>`. It
drives a fixed ~70 s path (Lanes tab, scroll, open two lanes, PRs tab,
scroll, Merged, open a PR, its Checks and Files tabs, back) and summarizes
`Documents/scroll-diagnostics.jsonl` per step: host commands, main-thread
stalls (frames of 100 ms or more), scroll hitches, body evaluations and ready
times. "Before" is one run; "after" is the mean of two. Host latency
(GitHub through the brain) swings run to run, so ready times that wait on a
host call are context, not ceilings.

| Scenario / metric | Before | After | Ceiling |
| --- | ---: | ---: | ---: |
| Relaunch to Lanes/PRs rows (cached project) | never (stuck on skeletons) | ~1 s | 3 s |
| Main-thread stalls ≥100 ms, whole path (count) | 41 | 33 | 40 |
| Main-thread stall time, whole path (ms) | 6,432 | 5,290 | 6,600 |
| Lanes root body evaluations, whole path | 191 | 39 | 60 |
| PR list body evaluations, whole path | 106 | 30 | 45 |
| Network-discovery main-thread time per browse (ms) | 63–74 (×2 per ~30 s) | <50 (not logged) | 50 |
| Lane detail: cached content after open (ms) | 92 / 318 | 94 / 53 | 150 |
| Lane detail: fresh host detail after open (ms) | 466 / 299 | 459–574 | — (host) |
| PR detail: snapshot ready (ms) | 1,616 | 2,395–2,532 | — (host: `prs.getMobileGithubDetail` 1.3–2.2 s) |
| Host commands, whole path | 28 | 31–34 | 40 |

- Relaunch: the cached project id and the machine's id for the same checkout
  flipped back and forth during the first hydration; each flip cancelled the
  refreshes in flight and left every domain on "syncing initial data".
- Body evaluations: Lanes and PRs now take a narrowed `Equatable` input
  struct (the Work tab's pattern), so a hidden tab no longer re-renders on
  every sync publish.
- Discovery: Bonjour alternately resolving the Mac with and without its IPv6
  addresses re-saved the paired profile on every browse (46 ms) and
  republished it to every screen.
- Host commands rose by a few `prs.getGitHubSnapshot` reads that follow the
  host's own revision bumps; switching to Merged still reads it three times,
  which is the next thing to trim.

### Spotify (playing inside DAEX)

Measured 2026-10-14 on this Mac Studio, dev build in an App Control session,
signed in with Premium, DevTools closed, other agents running. Spotify's Web
Playback SDK runs in the same macOS host as Apple Music (`page-spotify`, its own
WebKit profile). Apple Music's rows above are the comparison; Spotify has no
before. "Play accepted" is from the command to the first playing state, which
Spotify's service sets when Spotify accepts the play, not when audio starts.

| Metric | How | Apple Music | Spotify | Ceiling |
|---|---|---:|---:|---:|
| Player host and its WebKit processes, playing: CPU | `music-host.sh 10`, 4 runs | 0.5-0.8% | 0.6-1.1% | 3% |
| Same, playing: physical footprint | same | 75-81 MB | 77-82 MB | 120 MB |
| Same, paused: CPU / footprint | same, 3 runs | 0.0-0.2% / 73-75 MB | 0.1-0.2% / 75 MB | 1% / 120 MB |
| Music state pushes to each window, steady playback | `music.mjs pushes 12` | 0/s | 0/s | 0.2/s |
| Tab opened, then play 2.5 s later (the player starts with the tab) | `cdp.mjs eval`: `unload`, `warm`, wait, `playItems`, 5 runs | — | 0.15-0.35 s (was 1.2-1.5 s before the player started with the tab) | 0.6 s |
| Play accepted, player not running (play the instant it starts) | `music.mjs first-play cold`, 4 runs | 0.76-1.15 s | 1.19-1.61 s | 2 s |
| Same, player running | `music.mjs first-play warm`, 3 runs | 0.16-0.39 s | 0.16-0.17 s | 0.6 s |
| Tab closed: player processes / audio output | `pgrep`, `pmset -g assertions` | 0 / none | 0 / none | 0 / none |

- `music.mjs first-play` plays five songs of a search for Spotify (it has no
  charts).
- A cold start is about 0.25 s to launch the host, 0.2 s to load the SDK,
  0.2 s until the SDK asks for a token, then 0.4-0.8 s for Spotify to register
  the device over the network. None of it can be skipped, so the player starts
  when the tab opens (like Apple Music's host) and stops after five minutes
  without playing.
- While DAEX's own player plays, the Web API is read once a minute instead of
  every 15 s: the SDK reports track, pause and position changes itself.
- The service's request budget (`spotifyService.test.ts`, fake time): a closed
  tab makes 0 requests; a device other than DAEX playing 200-second songs makes
  at most 46 reads and 6 pushes per ten minutes.
- Windows (WebView2, Widevine) is measured separately; see the Windows numbers
  in the PR.

### Apple pane: iPhone Duo (2026-10-21)

Measured 2026-10-21 on this Mac Studio (M4 Max), dev build at `da37d1019` in an App
Control session (window covered, launched with
`--disable-backgrounding-occluded-windows`, so the renderer was not throttled),
throwaway project, one iPhone Duo simulator on iOS 27.1 showing a still screen,
an App Control DevTools window open, other agents running. `process-cpu.sh 20`
with the debugging port swapped and the sim helper added; two runs each. The
Apple pane had no row before; "Pane closed" is the comparison. Renderer RSS
includes this long session and swings 50-80 MB between runs.

| Metric | How | Pane closed | Duo, 3D | Duo, flat | Ceiling |
|---|---|---:|---:|---:|---:|
| Renderer CPU | `process-cpu.sh 20` | 3.0-3.2% | 3.3-3.4% | 2.5-2.6% | 25% |
| GPU process CPU | same | 7.8-7.9% | 7.9-8.3% | 7.2-7.3% | 10% |
| Sim helper CPU / RSS (capturing the live panel) | same | 1.7% / 60 MB (an orphaned capture, see below) | 1.9% / 70 MB | 1.7% / 60 MB | 3% / 120 MB |
| Electron main / brain CPU | same | 0.4-0.9% / 0.4-1.6% | 0.5% / 0.7-0.8% | 0.4-1.7% / 0.6-1.6% | 15% / 10% |
| Renderer JS heap after load | `performance.memory` | 243 MB | 253 MB | — | +40 MB over pane closed |

- Folding (six poses in 20 s, 3D): GPU 25.5%, renderer 13.3%, helper 12.4%
  for the sweep, back to the still-screen numbers once it settles. A fold
  sweeps the hinge in 10° steps and the 3D body redraws each one; it is
  user-driven, not idle.
- Nothing new polls: pose and panel changes arrive as helper events, the
  runtime list is read on open and refresh, and the Xcode feed once a day.
- The pane's own cost over the closed baseline is about 10 MB of JS heap
  (Apple's V68 model and three.js) and the helper's capture. The heap is over
  the 220 MB "any tab" ceiling with the pane closed too, in this long dev
  session; that is not this pane.
- A reload or a closed window used to leave the capture running with no
  viewer (the stop's 1 s grace timer died with the page); it now stops on
  `pagehide`. A renderer crash still leaves it to the next viewer's stop.

### DAEX Cloud iPhone on Revyl: the viewer page (2026-11-22)

Measured 2026-11-22 on the Mac Studio (M4 Max), not the baseline machine,
branch `ade/cloud-phone-providers` on `c5b1cc00f1`, other agents running. One
live Revyl iPhone showing a still home screen. DAEX's viewer page
(`/cloud/phone/viewer`) draws Revyl's WebRTC video. Two versions of the page
were compared, run in turns, two runs each:
- **copy**: a hidden `<video>`, copied into a `<canvas>` on every video frame;
- **direct**: the `<video>` shown as it is, with a clear canvas over it for
  touches. Direct is what ships.

| Row | How | Copy | Direct (ships) | Ceiling |
|---|---|---:|---:|---:|
| Desktop pane: offscreen view host, all of its Electron processes, still screen | `ps` %CPU, 4 samples × 2 runs, real `cloudPhoneViewHost` in a bare Electron | 14.5–15.4% (one run 12.6–21.2%) | 11.3–12.1% (one run 8.9–9.5%, after an 18% first sample) | 15% |
| Desktop pane: same, Electron's own count (`app.getAppMetrics`) idle / tapping / hidden | 20 s / 10 s / 10 s windows | 1.2–1.4% / 1.5–1.7% / 1.1–1.3% | 0.9–1.0% / 1.1% / 0.8–0.9% | — |
| Desktop pane: offscreen renderer RSS | `ps` | 380–411 MB | about the same | 450 MB |
| iPhone app (Simulator, `WorkSandboxedWebView`): WebKit WebContent CPU, still screen | `top -pid`, 3 × 5 s, 2 runs | 17.7–19.2% | 1.5–1.9% | 5% |
| iPhone app (Simulator): WebKit GPU process CPU, still screen | same | 66.5–74.4% | 20.2–24.4% | 30% |

- Electron's own count leaves out the work of decoding and capturing a frame,
  so the `ps` row is the one the ceiling applies to.
- The Simulator draws WebKit in software, so its GPU process number is
  higher than a real iPhone's, which decodes the video in hardware. The
  comparison between the two versions still holds.
- The desktop host sends the pane a JPEG only when the page paints:
  2–4 frames a second on a still screen, the same for both versions.
- No poll, timer or loop in the page. Typing waits 25 ms to send keys
  together. A hidden pane stops sending frames.
- The NoMac numbers (its own page, measured on Windows) are in
  `docs/features/apple-device/ade-cloud-iphone.md`.

### Focus attention inference (2026-10-15)

Service measurement on the baseline MacBook Pro, Node 22.23.2: four representative
reply endings, 20,000 classifications per round, six interleaved warm rounds.
Baseline source: `c01b80fd2`; candidate: the Focus lifecycle fix. This measures
local classification only, excluding the optional model request.

| Metric | Before | After | Ceiling |
|---|---|---|---|
| Reply-ending classification, median per call | 0.00131 ms | 0.00136 ms | Existing 25% regression rule |

Warm service polling was measured separately with the same baseline and
candidate (`1d3b6389e`, plus query type annotations): 1,000 already-handled PRs,
no pending origins, an in-memory native SQLite database, 100 polls per round,
eight interleaved rounds with the first two discarded.

| Metric | Before | After | Ceiling |
|---|---|---|---|
| Handled PR snapshot, median per poll | 1.31 ms | 1.40 ms | Existing 25% regression rule |

The polling increase is about 7%, within the budget. The classification
difference is within measurement noise. The reported optional offer is
now decided locally, so that case does not make a model request. These service
numbers do not establish Electron idle, GPU, typing, or memory performance;
those desktop scenarios were not measured for this change.

## Mac Studio (M4 Max): MCP server processes per chat (2026-10-20)

Mac16,9, M4 Max, 36 GB, macOS 27.0. A brain-only dev runtime
(`npm run dev:runtime`) on its own socket and its own `ADE_HOME`, `--no-sync`,
with only a throwaway git project registered and every `ADE_*`,
`CLAUDE_CONFIG_DIR` and `CODEX_HOME` variable of the calling chat removed.
Codex read the real `~/.codex/config.toml` (Playwright via
`npx @playwright/mcp@latest`, `node_repl`, plus Codex's own plugin helpers);
Claude read a throwaway `CLAUDE_CONFIG_DIR` whose `.claude.json` held a
user-scope `npx @playwright/mcp@latest`, a local-scope
`npx -y xcodebuildmcp@latest mcp` and one server switched off for the folder.
Each chat was created with `daex chat create ... --prompt "Reply with exactly: ok"`;
footprint is `footprint -p` summed over every process under each chat's
runtime (`codex app-server` / `claude`), shells excluded, 45 s after the
last chat. Before is main at `0d9211fd1`, after is `338962c68`.

| Metric | How | Before | After | Ceiling |
|---|---|---|---|---|
| Codex chat: MCP processes from the user's config.toml, 5 chats | sum over the 5 runtimes | 30 processes, 1,598 MB (311–325 MB per chat; `npm exec` 181–192 MB of it) | 25 processes, 656 MB (125–136 MB per chat) | 160 MB per chat |
| Claude chat (account reading a `.claude.json`) with two `npx` servers | one runtime | 4 processes, 635 MB | 2 processes, 238 MB | 300 MB |
| One `npx @playwright/mcp@latest` server: spawn to `tools/list` answered | one-off stdio probe, 3 runs each | 1,261–1,809 ms, 2 processes, ~290 MB | 218–360 ms, 1 process, ~104 MB | 600 ms |
| Codex side job (`codex exec`, background utility such as a chat title): processes it starts | one-off sampler every 100 ms, 3 runs each | peak 5–6 (npm, Playwright, `node_repl`, plugin helpers) | peak 2–3 (Codex plugin helpers only) | 3 |

A server switched off for the folder stayed off. A Codex chat called
Playwright's `browser_navigate` through the direct launch and read the page
title back. Wall time of the side job was within noise (3.0–3.9 s against
3.3–4.3 s, one 47.8 s outlier on the old path).

## Mac Studio (M4 Max): Work with a side chat (2026-10-24)

Dev build on its own socket, sync off, a throwaway project, one Claude Haiku
chat, the Tools pane open, nothing streaming; `route-sweep.mjs none /work 12`,
two passes each. Not the baseline machine. "No side chat" is the same branch
with the feature idle, which is what `main` draws.

| Metric | No side chat | Side chat, tab closed (marks on the row and header) | Side chat tab open | Ceiling |
|---|---|---|---|---|
| Work idle: main-thread work | 0.6–2.5 ms/s | 0.6–2.1 ms/s | 0.5–2.5 ms/s | 30 ms/s |
| Work idle: renderer heap | 108–110 MB | 114–115 MB | 109–112 MB | 220 MB |
| Work idle: page elements | 628 | 642 | 823 | 3k |

Brain, `roster.bench.mts` on this machine's data (41 projects, 322 chats), two
runs each: `main`'s roster code cold 102–105 ms, warm 8.5–11.3 ms; this branch
cold 107–111 ms, warm 9.2–11.2 ms. The warm row's 10 ms ceiling was set with 11
projects and 23 chats; both builds now sit at it because of the data, not the
code. Not measured: Work while a chat streams with the side chat tab open.

## Mac Studio (M4 Max): subagents in the chat actions pane (2026-10-24)

Same machine as the ADE-175 pass. Before is main at `bb5087d1e` from a
temporary worktree; after is the `ade/mobile-settled-collapse-and-subagents`
branch. Each was a freshly launched dev app (own socket, sync off, CDP 9233)
driven through the same steps: the ADE repository, the Settled shelf open
(7 settled parents with 2 to 20 same-lane subagents), one parent chat open
with its actions pane showing. Two `route-sweep.mjs` runs and one
`render-count.mjs` window each. Other agents were running on the machine.

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Work: page elements | `route-sweep.mjs none /work 12` | 2,487 | 1,878-1,894 | 3k (Other tabs row) |
| Work: idle main-thread work | same | 0.6-5.0 ms/s | 0.9-5.1 ms/s | 30 ms/s |
| Work: renderer JS heap | same | 130-131 MB | 125-131 MB | 220 MB |
| Work: React commits while idle | `render-count.mjs 12` | 0.7-1.0/s | 0.8-1.0/s | no list or pane re-renders |
| Machine roster, warm (42 projects, 318 chats) | `roster.bench.mts`, two runs each | 15-47 ms | 10-15 ms | not set yet; needs approval |
| Machine roster, cold (same) | same | 184-204 ms | 129-133 ms | not set yet; needs approval |

The roster now also reads each chat's spawn kind and parent (from the sidecar
it already opened, or a tracked CLI row's `resume_metadata_json`); the
before/after gap is run-order noise, not a speedup.

## Linux lane screen on a 2-vCPU box (2026-10-25)

Not the macOS baseline machine: a boat.dev sandbox (Ubuntu 24.04, x86_64,
2 vCPU, 4 GB, no GPU), the helper from `native/ADEDesktopDriverLinux` built at
this branch, one lane screen at 1920x1080 with Google Chrome on a Wikipedia
article, nothing else running on that display. CPU is the sum of `utime+stime`
from `/proc` over the window, as % of one core; memory is PSS. Driven through
the helper's NDJSON wire (a Python harness on the box) for the stream and
recording rows, and through `daex screen` for the action rows. These are new
rows: the ceilings are proposals and need approval.

| Metric | How | Before (first build) | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Empty lane screen (Xvfb + openbox), memory | PSS | — | 37 MB | proposed 80 MB |
| `daex screen start` | wall clock, CLI | — | 1.6 s | proposed 3 s |
| Observe, Chrome on Wikipedia (266–383 elements) | driver `observe` | — | 0.29–0.59 s | proposed 1.5 s |
| Live stream, still screen: helper + ffmpeg | 8 s window, one reader | — | 0.4–0.7% + 0.9–1.7% | proposed 3% |
| Live stream, scrolling (~23–26 fps delivered): helper | 10 s window | 18% (frames over the X socket) | 5.3% (MIT-SHM) | proposed 10% |
| Live stream, scrolling: ffmpeg (libx264 ultrafast) | same | 22% | 25% | proposed 40% |
| Frame capture, 1920x1080 | helper timing log | 11–18 ms (GetImage) | 2 ms (MIT-SHM) | proposed 5 ms |
| Recording while scrolling: ffmpeg | 10 s window, 30 fps MP4 | 44% (superfast) | 35% (ultrafast) | proposed 50% |
| Chrome launched by `daex screen open`, scrolling | 10 s window, stream reader attached | 132% (SwiftShader compositing) | 28–34% (`--disable-gpu-compositing`) | proposed 60% |

Chrome is still the largest cost on such a box (~710 MB PSS for one tab).
Before, it composited every frame through SwiftShader, a software GL, at
115–165% of a core; the helper now launches Chromium and Electron apps with
software compositing, which draws the same pixels for about a quarter of the
CPU at the same delivered frame rate (25 fps), and WebGL still works. Over the DAEX account relay from a Mac, the
desktop app pinned to the box decoded 38 H.264 frames in a 9 s scroll window
at ~0.8 Mb/s.

## Mac Studio (M4 Max): brain, git and database (2026-10-26)

Lane `perf-p4-brain-git`. Before is `e2f42f44c`; baseline is this branch.
Not the baseline machine: a Mac Studio with only Apple's git (`/usr/bin/git`,
Git 2.54.0 Apple Git-157), load average 17-30 from other agents throughout,
so every pair was run interleaved (before, after, before, after) and each
cell is the range over the runs. Service benches run from `apps/ade-cli`
with `npx tsx ../../scripts/perf/service/<name>`; the repository rows use a
clone of this repository (7,800 files).

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| One git process through `runGit` (`rev-parse HEAD`, median of 200), macOS with only Apple's git | `spawn.bench.mts` (runGit row; `ADE_GIT_EXECUTABLE=/usr/bin/git` for before) | 9.5-11.7 ms | 4.2-6.0 ms | 8 ms |
| Lane status read on a just-created lane (`status --porcelain=v2 --branch`, each of 5 reads) | `runGit` after `worktree add` on the clone | 1,202-1,288 ms | 26-40 ms | 100 ms |
| Conflict sweep (`runPrediction({})`, 8 lanes) with no commit since the last sweep: git processes / wall / synced row changes | `conflict-sweep.bench.mts 8` | 169 / 917-1,006 ms / 72 | 25 / 40-42 ms / 0 | 40 / 150 ms / 0 |
| Same, after one lane commits | same | 169 / 919 ms / 72 | 57 / 251 ms / 16 | 80 / 500 ms / 20 |
| Turn-end change capture on a lane with 300 edited and 3,000 new files (median of 5) | `collectTurnDiffSummary`, one-off loop on the clone | 211-228 ms, 4 git processes | 129-133 ms, 3 | 200 ms |
| Terminal snapshot, one busy 160×48 terminal with 2,000 colored lines: serialize + JSON / file write (every 5 s while output flows) | one-off loop over `@xterm/headless` + `addon-serialize` | 9.5 ms (max 18) / 0.3 ms | unchanged | 30 ms |

A dev brain end to end: an isolated brain (own `ADE_HOME` and socket,
`--no-sync`, `spawn-trace.cjs` and `loop-delay-trace.cjs` loaded) on a
scratch clone of this repository with 6 new lanes and one shell printing
`date; ls -la` every 0.2 s, while a CLI asks for the lane list every 3 s for
3 minutes (an open Lanes tab's pattern). Two interleaved runs per side, load
average 13-27; the brain's database versions are read from the scratch
project's cr-sqlite clock tables.

| Metric | Before | Baseline | Ceiling |
|---|---:|---:|---:|
| Child processes the brain started per lane-list request | 22.2 (both runs) | 14.0-14.1 | 18 |
| Same, per minute (the after runs answered 29% more requests in the window) | 255-259 | 210 | 260 |
| Git processes per lane status refresh | 7 | 4 | 5 |
| Project-icon worker processes (a node and a CLI process each) per minute | 23-24 | 0 | 2 |
| `daex lanes list` from a CLI, median | 1,577-1,592 ms | 767-850 ms | 1,200 ms |
| Synced database versions per second (one busy shell) | 1.85-1.86 | 0.94-0.96 | 1.2 |
| Brain event-loop delay, p99 (median 5 s window / worst window) | 12.9-13.7 / 15.6-16.2 ms | 13.1-13.4 / 18-39.5 ms | 50 ms / 100 ms |
| Brain event-loop delay, max | 92-109 ms | 79-107 ms | 250 ms |
| Brain CPU over the window | 3.7-3.9% | 4.0-4.3% (29% more requests) | 10% (Processes table) |

The icon workers: every `projects.list` (each CLI call, each desktop and
phone connect) resolved up to 24 project icons, each in a new node process
loading the whole CLI bundle. On this machine one took 775 ms, past its
750 ms budget, so it was killed every time: no icon was ever shown and every
list paid for another worker. The worker now finishes (up to 15 s) after the
caller stops waiting, and the brain keeps its answer while the same signature
the in-process resolver trusts still holds. The database versions were the
busy shell's row: every 0.9 s output tick wrote `last_output_at` and then the
preview with `last_output_at` again, two versions sent to every synced
device; a tick that writes a preview now writes once.

The racy-index row is git distrusting every file of a checkout written in the
same second as its index. DAEX's reads never write the index back
(`GIT_OPTIONAL_LOCKS=0`), so before, every status and diff on a new lane
re-read all its files until the first `git add`. DAEX now refreshes the index
once, just past that second (`refreshNewWorktreeIndexSoon`).

Project database reads, `db-reads.bench.mts` (new) on a copy of this
repository's own `ade.db` (74 MB, 640 PR snapshots holding 30 MB), median of
8 after a first run:

| Read | Default pragmas | 64 MB page cache + 256 MB mmap | mmap only | 16 MB cache |
|---|---:|---:|---:|---:|
| Usage stats, all time (Stats page) | 28.6-49.8 ms | 29.7-30.7 ms | 27.1-27.6 ms | 28.5-29.8 ms |
| Every PR snapshot (the PRs tab reads a bounded set) | 65-83 ms | 28-31 ms | 66-68 ms | 66-69 ms |
| History, newest 500 operations | 0.5 ms | 0.5 ms | 0.5 ms | 0.5 ms |
| Conflict matrix rows | 0.3-0.4 ms | 0.3 ms | 0.3 ms | 0.3-0.4 ms |
| A phone's first sync export, 5,000 changes | 124-147 ms | 120-130 ms | 122-123 ms | 113-118 ms |
| `openKvDb` on the copy (migrations included) | 417 ms | - | - | - |

No pragma change shipped: only a cache big enough to hold the whole PR table
helped, on a read no surface makes, and a page cache is per connection, so it
would be paid once per open project in a brain that opens dozens. Moving reads
to a read-only worker connection (measured with a one-off probe on the same
copy) took the main-thread block of every-PR-snapshot from 75 ms (459 ms cold)
to 1-2 ms and of 7,800 history rows from 16-69 ms to 1-3 ms, but the longest
real read, the sync export, needs cr-sqlite's virtual table, which a plain
read-only connection does not have.

Brain event loop with sync ON, idle: P0's isolated measurement brain
(`scripts/perf/net/measure-brain.mjs` on lane `perf-p0-scoreboard`: fake
`HOME`, loopback, guard preload) on its seeded 1,000-chat project, 5 idle
minutes after the project is added, `loop-delay-trace.cjs` loaded (its
`gapMaxMs` is the longest a 50 ms timer fired late; the delay histogram alone
reported 23 ms for some of these 2 s blocks). Two interleaved runs per side.

| Metric | Before | Baseline | Ceiling |
|---|---:|---:|---:|
| Brain event-loop max, idle, sync ON | 2,048-2,052 ms | 22-40 ms | 250 ms |
| Freezes of 100 ms or more in 5 idle minutes | 8-9 (every ~32 s) | 0 | 1 |
| Brain watchdog `event_loop_near_miss` lines in that window | 9 | 0 | 0 |
| Brain event-loop p99, median 5 s window | 13.2 ms | 13.1 ms | 50 ms |

The freeze was the account lease refresh (every ~32 s) reading the encrypted
credential store, whose synchronous read asked the macOS keychain for key
material every time its 30 s miss backoff ran out: `security
find-generic-password`, then `add-generic-password` killed at its 2 s
timeout, then `find` again, on the main thread. Wherever the keychain cannot
answer (the measurement brain's fake home has none; a locked or unreachable
keychain does the same) that is 2 s every cycle. Stores are sealed with the
machine key alone now, so a read asks the keychain only when the machine key
does not open the store.

Phone reconnect's lane refresh: `lanes.refreshSnapshots` with the phone's
iOS arguments and its last signature (so every answer is `notModified`), 10
timed calls on LAN after a reconnect, P0's measurement brain on the seeded
project (20 lanes, 1,000 chats), two interleaved runs per side, load 10-11.

| Metric | Before | Baseline | Ceiling |
|---|---:|---:|---:|
| `lanes.refreshSnapshots`, not modified, median per call | 161.5-165 ms | 90.5-93.5 ms | 130 ms |
| Git processes per call | 54.9 | 15.8 | 25 |

Per lane, a refresh re-ran five git processes whose answers cannot change
without their input changing: HEAD's commit date (now keyed by the commit
the status names), ahead/behind (keyed by the two commits), the worktree
root (keyed by the folder's and its `.git` entry's identity), and the
conflict check (`ls-files -u`, keyed by the index file's identity). Only
`git status` runs every time, so edits, commits and base moves show at once.
SQLite statements are now compiled once per connection and reused; before,
compiling them was the largest single cost on the brain's main thread during
these calls (628 ms of a 40 s profile). The rest is the chat list the
snapshot builds (per-row lookups in `agentChatService.listSessions`, chat
state files) and the 500-row session list: about 44 ms of main-thread time
per call.

Chat and session lists (`b109c1239`): `scripts/perf/service/session-list.bench.mts`
(the real chat service over 617 chat metadata files, 8.1 MB), five interleaved
runs per side against `66d671759`, load 30-104, the fixture's files left 2.5 s
to settle first so both sides read them from the state-file cache. (Without
the pause the faster build finishes inside the cache's 2 s settle window and
reads every file again; that is the bench, not the brain.)

| `sessions.list` (median of 7 per run; range of 5 runs) | Before | Baseline | Ceiling |
|---|---:|---:|---:|
| 500-row window | 75-84 ms | 19-28 ms | 40 ms |
| One lane, 200 rows | 33-46 ms | 9-11 ms | 20 ms |
| Every row (764) | 105-141 ms | 28-39 ms | 60 ms |

Within one listing each row's Claude resume pointer, parent chat and move
record are read once (not once or twice per row), a non-running OpenCode
chat's `/compact` check walks the prompt folders once per listing instead of
once per row, the chat tool types come from one statement instead of one query
per type, and a row whose columns are unchanged reuses its mapped form.

Phone reconnect's lane refresh on the owner's real project: a clone of P0's
golden copy (47 active lanes, 46 worktrees of the 7,600-file repo, 78 M db
versions), P0's sync-ON measurement brain, a reconnect then 5 not-modified
`lanes.refreshSnapshots` and 5 refresh + `work.listSessions` pairs on LAN,
five interleaved runs per side (`main` e2f42f44c vs `744f102c3`), load 11-77.

| Real load, 47 lanes | Before (`main`) | Baseline | Ceiling |
|---|---:|---:|---:|
| Not-modified lane refresh, median of the 5 run medians | 1,975 ms (runs 1,901-2,399) | 1,579 ms (runs 1,515-1,766) | 2,000 ms |
| Slowest single refresh in 25 | 4,759 ms | 2,472 ms | 3,000 ms |
| Git processes per measured window | ~5,000 | ~1,100 | 1,500 |

What is left is `git status` itself: ~50 ms per real worktree (33 ms for the
tracked files, ~20 ms for the untracked walk), so 46 lanes are ~1.5 s of git
whatever the order. The untracked cache and the fsmonitor daemon do not help
while DAEX reads with `GIT_OPTIONAL_LOCKS=0` (41-58 ms per status with the
daemon). The conflict and rebase summaries now reuse the HEAD each lane's
status printed, behind counts are kept per commit pair, and the search index
lists the lanes once per pass instead of once per lane.

Brain event loop under real load while a phone connects, measured by P0
(`perf_hooks.monitorEventLoopDelay` inside the brain, 5 s windows, golden
clones of the owner's ADE project, machine load 30-50): windows holding a real
main-thread block over 1 s.

| Real load, phone connecting | Before (`main`) | Baseline (`744f102c3`) | Ceiling |
|---|---:|---:|---:|
| Windows with a block > 1 s | 51 of 352 (25 of 169 on a rerun) | 1 of 295 | 1% of windows |
| Longest block | 3.1 s | 1.1 s | 1.5 s |

The ~2 s blocks every ~30 s on `main` are the keychain read (`0224073ec`)
and synchronous shell probes that never cached a failure (`744f102c3`).

The first lane refresh after a brain starts is slower than the warm one
above (Work usable 2.2-2.7 s): each lane also fills its one-time caches (the
HEAD date, the index path, the conflict check, behind counts), 288 processes
on 47 lanes. The index path now comes from the worktree's `.git` file
(`ff8d90ce2`), 49 fewer.

Lane refresh answered from each lane's last status (`93ccf2adb`, the
owner-approved option): same real-load clone and brain, the phone asks with
the status allowed to be up to 5 minutes old, the brain answers from each
lane's last check and re-checks git behind it. The follow-up waits for that
re-check. Five interleaved runs per side, 5 refreshes each, load 12-62.

| Real load, 47 lanes | Exact status | Baseline (last status) | Ceiling |
|---|---:|---:|---:|
| First answer, median of the 5 run medians | 1,753 ms (runs 1,600-1,871) | 45 ms (runs 44-126) | 300 ms |
| Slowest first answer in 25 | 3,008 ms | 300 ms (load 62) | 1,000 ms |
| Background re-check, median | n/a | 1,700 ms (one 7.7 s at load 62) | 3,000 ms |

Only the dirty/ahead/behind numbers can be old; lane names, archive state,
parents and deleted lanes are read live. Without the option (desktop, older
phones) the answer is the exact one.

Brain, database and git against outside reference numbers, each measured
the way its source measured it, on the real-load clone (47 lanes, 505
PRs, 1,012 PR projections), `main` e2f42f44c vs this branch, 5 runs per side,
load 7-38. A statement timer and a sync-wait recorder were preloaded into the
measurement brain for F2 and the near-miss check.

| Measurement | Target | Before (`main`) | Baseline | Ceiling |
|---|---:|---:|---:|---:|
| F1 PR discovery reads, one pass (500 threads) | 4.32 ms | 3.2-3.6 ms | 3.3 ms (worst run 3.9) | 5 ms |
| F3 one `git rev-parse HEAD` through runGit, 200 runs | 2.7-3.0 ms | 6.9 ms (Xcode shim) | 3.0 ms (worst run 3.4; bare spawn here 2.6-3.2) | 4 ms |
| F4 git processes, 1 + 4 overlapping `git status --full` | 46 | 35 | 22 | 30 |
| F5 startup recovery read, 20 warm runs | 0.8 ms | 0.06 ms | 0.04-0.12 ms | 1 ms |
| F2 longest database step on the event loop while a phone connects | 12.7 ms | 73 ms (runs 52-106) | 11.1 ms (runs 9.7-52) | 60 ms |
| F2 a read beside the slowest read | 181-220 ms | <= 106 ms | <= 52 ms | 250 ms |

F2's long step on `main` is the phone's sync export (`crsql_changes`), 75-147
ms per batch on this database. The host now reads it on a second connection
with cr-sqlite loaded, in a worker thread (`exportChangesSinceOffThread`, one
export plan shared with the synchronous path): no `crsql_changes` statement
runs on the event loop in 5 real-load runs, and a 10,000-row export holds it
7.9 ms instead of 120 ms. Checked first on a copy of the real database: every
export shape byte-identical to the main connection's (truncation, suppression,
excluded tables, the oversized-group error), 221,803 rows identical while 240
commits landed during one read, 100 rounds interleaved with writes, no busy or
lock errors, and the file renames after close. The worst run's 52 ms was a
1.5 ms PR-list read under load 26 (a `crsql_db_version()` call took 29 ms in
the same run).
The search
index no longer rewrites a lane's commits and branches when they are unchanged
(each rewrite was ~500 statements and 10-86 ms on the event loop, every brain
start), and overlapping change reads of one worktree share one follow-up read
(15 -> 11 git processes in F4).

`brain.event_loop_near_miss` every ~33 s at ~2.0 s with little CPU, seen on
measurement brains: on `main` it is `security add-generic-password` timing out
(spawnSync, 2,001-2,004 ms, from the credential store's key-material read); this
branch makes no such call (0 near-misses in 10 runs vs 2 per run on `main`).

Credential reads while another DAEX process holds the store lock
(`scripts/perf/service/credential-lock.bench.mts`: a second process holds
the lock 3 s, a cold store reads one key with `getSync`, as the brain does
on its event loop for the account lease, Linear and session reads), 3 runs:

| Metric | Before | Baseline (`09e100e94`) | Ceiling |
|---|---:|---:|---:|
| Brain event loop blocked by one read | 3,004-3,011 ms (up to the 15 s lock timeout) | 0 ms | 50 ms |

The owner's installed brain logged an 11.1 s freeze at idle with 123 ms of
CPU and no page faults: a sleeping wait, which is what this lock wait is
(25 ms sleeps until the holder, often an `ade` CLI call, lets go).

## Mac Studio (M4 Max): project switch and launch (2026-10-26)

The kept Lanes and PRs pages (a parked project keeps its page mounted) and
the per-route switch rows (`press-to-paint.mjs projects --route <r>`) were
measured on Windows only, not on macOS: see `docs/perf/windows-baseline.md`,
**Project switch, other machines and GitHub reads**.

Lane `ade/perf-p3-switch-startup`, before is main at `e2f42f44c`. Not the
baseline machine; other lanes' agents and benches were running (1-minute load
average 11-36), and every run held the machine-wide perf lock. A/B runs were
interleaved (before, after, before, after) on the same machine.

**Project switch.** A dev app on its own `ADE_HOME`, user data, socket (sync
off) and CDP port, with four throwaway git projects open as tabs, each with six
lanes (five worktrees with an untracked file). `press-to-paint.mjs projects 4`
with `GAP_MS=3000`, 16 warm switches per run, so each window also holds the
work a switch schedules after it (the 1.2-1.8 s lane reads). The counts come
from `spawn-trace.cjs` in the app and its brain, a dev-only `--require` that
logs `ipcMain.handle` calls and writes of `ade-state.json`, and the app's own
`project-open.jsonl`.

| Metric (per warm switch) | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Main process: `project.open.done`, reused context (median) | `project-open.jsonl` | 27-28 ms | 7-17 ms | 25 ms |
| Git processes started (app and brain) | `spawn-trace.cjs` | 45.6-47.4 | 21.3-22.6 | 30 |
| Of those, lane status reads (`computeLaneStatus`) | same | 28.1 | 13.1 (first visit of each project only; 0 once a project was measured in the last 30 s) | — |
| Writes of `ade-state.json` (each one fsync'd, plus a directory fsync) | tracer | 3.75 | 0.94 | 1 |
| Renderer to main IPC calls | tracer | 45.9-46.5 | 44.4-44.8 | 50 |
| Press to content (median) | `press-to-paint.mjs projects` | 54-60 ms | 53-55 ms | 70 ms (the switch-pass row) |

**Under real load (2026-10-26).** The same bench on a `--clone` of P0's golden
copy of the owner's ADE project (49 lanes, 46 worktrees, 3,526 chat records,
78.5 M database versions) plus three synthetic projects as tabs; the dev app
started on Home (`--home`). Five interleaved pairs, 24 warm switches per run
(`press-to-paint.mjs projects 6`, `GAP_MS=3000`); before is `e2f42f44c`, after
is this branch. Medians of the five runs, with their range; "slowest" is the
slowest single switch across all five runs. Load average 6-21.

| Metric (per warm switch, real load) | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Press to content | `press-to-paint.mjs projects` | 57.6 ms (53.7-61.5); slowest 76 ms | 48.8 ms (46.9-54.0); slowest 62 ms | 70 ms |
| Page settled | same | 117 ms (108-120) | 69 ms (66-74) | 300 ms (the four-project row) |
| Main process, reused context | `project-open.jsonl` | 31 ms (26-32); slowest 93 ms | 9 ms (8-10); slowest 37 ms | 25 ms |
| Git processes (app and brain; includes each project's first visit, warm switches start none) | `spawn-trace.cjs` | 122 (122-125) | 69 (56-71) | 90 |
| Writes of `ade-state.json` | tracer | 4 | 1 | 1 |
| Renderer to main IPC calls | tracer | 47 (46.5-48) | 37 (36.4-37.5) | 50 |
| Closed project open (existing project, real ADE copy) | `project-open.jsonl` | 854 ms (779-1,064) | 287 ms (273-328) | not set (new row; ceilings are the owner's call) |

There is no outside target for project-switch time (only render counts for
thread switches).

The owner's installed app logs the same switch: over 809 reused-context
switches in its `project-open.jsonl` (2026-08-19 to 2026-10-24) the main
process took 39 ms at the median and 58 ms at p90, of which `git rev-parse` was
12 ms and three of the state writes were in the 27 ms `bind_window_reused`
step; a base-ref detection (44 ms, two git runs) ran beside every one of them
and was thrown away.

What changed: a switch to a project that is already open skips `git rev-parse`
and the base-ref detection (`switchProjectFromDialog`), writes the recent
entry and the workspace roots in one state write (`bindWindowToProject`), and
the renderer keeps when it last measured lane status per project, so the
1.8 s all-lanes status read after a switch runs only when that project's
status is older than 30 s (it used to run every time, beside a second read at
1.2 s).

Open items: every mounted Work surface republishes its active tool on any
binding change (8 `work_tools.setActiveTool` calls per switch, 0-1 ms each);
the root store and the project's own store each read lane status once when a
project is first visited (two reads where one would do).

**Launch.** `desktop-main-start.mjs --mode warm --keep-user-data` (7 runs) and
the same with `--project <throwaway repo>` (5 runs), two interleaved pairs.
`--keep-user-data` reuses one user-data folder across launches, as a relaunch
does; `--project` opens a startup project (`ADE_PROJECT_ROOT`), the path a
relaunch after an update (every restored tab) and `daex open` take. The bench
now passes `--use-mock-keychain`: without it the unsigned dev Electron waits on
a login-keychain prompt until the run times out.

| Metric | Bench | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Process start to bundle evaluated, relaunch (median) | `desktop-main-start.mjs --mode warm --keep-user-data` | 410-413 ms | 355-362 ms | not set (new row; ceilings are the owner's call) |
| Process start to first window, relaunch (median) | same | 693-720 ms | 648-661 ms | not set (new row; ceilings are the owner's call) |
| Process start to first window, relaunch with a startup project (median) | `... --keep-user-data --project <dir>` | 852-855 ms | 642-648 ms | not set (new row; ceilings are the owner's call) |

What changed: the login and interactive shell probes (`-lc`, `-ic`, up to
1.5 s each) no longer run before the first window once one launch has saved
their answers (`shell-path-cache.json` in user data); the saved PATH is used at
once and refreshed in the background. The first window is created before the
startup project opens and shows the "Starting DAEX" splash; its window session
answers once the project is open, so there is no welcome-screen flash. On this
Mac the shells take 20 ms (`-lc`) and 40-190 ms (`-ic`); a heavier shell setup
saves more, and a startup project behind a cold brain saves its whole open
(about 0.8 s at the median in the owner's log), per restored tab.

The closed-project open lost two waits: the brain's `projects.add` no longer
waits up to 750 ms on an icon worker the desktop never reads (the desktop asks
`withoutIcon`), and the desktop opens the project database beside the brain
registration instead of after it.

**Against outside targets (2026-10-26).** Each target measured the way its
source measured it, on a `--clone` of P0's golden copy of the owner's ADE
project. Five runs each unless noted; worst is the slowest run. Before is main
at `e2f42f44c`.

| Row | Target | Before | Baseline | Ceiling |
|---|---:|---:|---:|---:|
| Project database open, 74 MB `ade.db` (`openKvDb`, a fresh APFS clone per open, 3 alternated rounds of 7) | 50-66 ms (11 GB DB) | 147 ms, worst 185 | 55 ms, worst 61 | not set (new row; ceilings are the owner's call) |
| Project database first open in a fresh process (one open per process, 7 processes x 3 alternated rounds; 2026-10-27, before is main at `025ed6aeb`) | 50-66 ms (a single open) | 54.8 ms, worst 74.8 | 37.1 ms, worst 39.4 | not set (new row; ceilings are the owner's call) |
| Startup JS (static imports of the renderer entry, production build) | 3.94 MB | 9.19 MB | 3.88 MB | not set (new row; ceilings are the owner's call) |
| Process start to a usable composer, production build, unpackaged, startup project | 20.6 / 24.5 s (packaged Linux) | 2,687 ms, worst 3,055 | 1,839 ms, worst 2,400 | not set (new row; ceilings are the owner's call) |
| Process start to first window, same runs | — | 2,132 ms | 851 ms | not set (new row; ceilings are the owner's call) |
| Thread switch L>M>S x3, 2 s each, rendered fibers | 13,970 | 16,765, worst 16,988 | 14,138, worst 14,257 (13,620, worst 13,694, with P2's chat-pane half) | not set (new row; ceilings are the owner's call) |

Notes on the rows:

- The database open repaired nothing on an up-to-date database, but looked the
  schema up one table at a time: a correlated shadow-table subquery (22 ms per
  call, three calls) and several full `sqlite_master` scans per table in the
  CRR passes (1,582 schema rows here). One materialized user-tables query and
  one CRR-state read per pass give the same answers. `lane_worktree_locks`,
  local-only, was also rebuilt on every open (the PK retrofit stripped its
  unique index and the schema created it again).
- The first open in a process paid more than later ones: about 330
  single-table `sqlite_master` lookups (orphan-clock and PK-retrofit loops,
  retired-table checks) and 228 `pragma table_info` statements prepared one per
  table, now one name read per pass and one cached `pragma_table_info(?)`
  query. A database whose stored site id differs from the local
  `sync-site-id` file (a copied project; P0's harness copies no `secrets/`)
  wrote the id after cr-sqlite loaded, then closed, reopened and loaded the
  extension again; the id is now written before the load. What is left is
  SQLite parsing the 1,585-object schema (about 11 ms), cr-sqlite's first call
  loading its table info (about 7 ms) and the migration's data clean-ups. A
  cold `dlopen` of the extension after the machine sits idle adds 6-20 ms to
  the first process; loading it on a worker thread finished after the main
  thread did, and skipping `create ... if not exists` for names already
  present was slower than letting SQLite do it, so neither is kept.
- Startup JS: the renderer entry is a small loader; the old body loads as one
  dynamic chunk, issue/Linear/onboarding views load when first shown, and the
  Vite preload helper has its own chunk instead of sitting in the Monaco
  vendor chunk.
- The thread switch uses the owner's real chats, about 2,000 / 175 / 40
  messages, not the target's seeded 2,662 / 149 / 45, in Electron instead of headless
  Chromium. A switch used to render the Work page twice: once for the
  selection, once for the "seen" stamp a layout effect wrote right after. The
  selection's own write now stamps the row it leaves.

**Cross-machine (the three-machine rig, 2026-10-26).** P0's rig: this
branch's dev app on the "MacBook", measurement brains for "Studio" (a clone
of the owner's ADE project) and "Windows" behind proxies at 30 ms RTT; five
rounds each. KB is what the proxies carried down during the step.

| Metric | Scenario | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Studio-only project tab, switch back: KB down | `rig-scenarios.mjs projects` (unique origins) | 300 KB (worst 356) | 22 KB (worst 22) | not set (new row; ceilings are the owner's call) |
| Studio-only project tab: press to content | same | 266 ms (worst 317) | 261 ms (worst 304) | not set (new row; ceilings are the owner's call) |
| Renderer reload: KB from the Studio | `rig-scenarios.mjs start` (shared origin) | 198 KB | 0.3 KB | not set (new row; ceilings are the owner's call) |
| Idle on the local tab, other machines' polls: KB down per minute (Studio + Windows) | `rig-idle.mjs`, 2 min after a 30 s settle (shared origin) | 508 + 67 KB | 0.8 + 1.7 KB | not set (new row; ceilings are the owner's call) |
| Local tab switch (from a remote tab): usage snapshot reads, IPC bytes | `rig-scenarios.mjs projects` + main-process IPC tracer | 3 reads, 1.39 MB | 1 read, 0.46 MB | not set (new row; ceilings are the owner's call) |

What changed: remote action reads are conditional. The desktop keeps the last
large result of each call (8 KB and up, 48 kept) with the hash its host gave
it and sends the hash back; the host still runs the action and answers "not
modified" when the result would be the same bytes. The kept copies live in the
main process, so a renderer reload reuses them too. Older hosts and desktops
ignore the new fields. The switch time is not bandwidth: it stays at about
260 ms.

Every usage reader (header, balance indicator, suggestions) re-read the
machine's usage snapshot, about 460 KB, when the tab changed machine; they now
share one read while it is in flight, never across a binding change.

## Mac Studio (M4 Max): opening chats and streaming (2026-10-26, perf-p2-chats)

Mac16,9, M4 Max, 36 GB, Node 26.3; main at `e2f42f44c`, before → after on the
`ade/perf-p2-chats` branch. Other agents were running (load average 10–30).
Every number is the median of three interleaved before/after runs unless it
says otherwise. UI rows: the browser-mock renderer (`npx vite`, headless
Chrome) replaying an 8,600-event real Claude chat, and an isolated dev app
(own `ADE_HOME`, socket, CDP port, sync off) on a throwaway project with a
synthetic 1,000-turn chat (16,000 events, 12 MB of JSONL).

| Metric | How | Before | Baseline | Ceiling |
|---|---|---:|---:|---:|
| Open a 1,000-turn chat: time until it stops changing | dev app, CDP: park on a small chat, reload, open the big one | 1,729 ms | 79 ms | 1,500 ms |
| Open a 1,000-turn chat: main-thread work in the first 15 s | same, `TaskDuration` | 1,578 ms | 170 ms | 400 ms |
| Open a 1,000-turn chat: renderer heap it adds | same, after GC | +22.4 MB | +2.6 MB | +8 MB |
| Open a 1,000-turn chat: first rows | same | 83 ms | 79 ms | 150 ms |
| Streaming: component renders per event (8,600-event chat, 400 events at 30/s) | browser mock, render hook | 133.6 | 106.5 | 154 (row above) |
| Streaming: transcript row re-renders per event | same | 3.99 | 2.82 | — |
| Streaming: script per event | same | 4.74 ms | 4.47 ms | — |
| Streaming: main-thread task time per event | same | 7.45 ms | 7.20 ms | — |
| Typing: transcript list renders per keystroke | browser mock, 40 keys | 0.03 | 0.03 (unchanged) | 0.1 |
| Lanes page while a chat streams: LanesPage renders in 11 s | browser mock, 300 text events at 30/s | 28 | 0 | 2 |
| Lanes page while a chat streams: component renders in 11 s | same | 9,494 | 283 | 1,000 |
| Lanes page refresh: brain cost per refresh (617-chat fixture) | `session-list.bench.mts` fixture, `listSessions` all vs one named chat | 108.5 ms | 7.7 ms | 20 ms |
| Live command output: row cost per 4 KB chunk at 8 MB of output | `collapseChatTranscriptEventsIncrementalWithContext`, 2,048 chunks | 1.54 ms (grows 0.19 ms per MB) | 0.011 ms (flat) | 0.05 ms |
| Codex plan streaming: events for a 400-delta plan | `agentChatServiceInteractionMode` harness | 401 events, 2.75 MB | 6 events, 54 KB | one per 100 ms |
| Scene-fence scan per reveal frame, 100 KB reply | `openFence` micro-bench | 0.13 ms | ~0 (tail only) | — |

What changed:

- **Older history loads on intent.** A long chat no longer pages its whole
  transcript in after it opens. The rest loads when the reader scrolls up
  (wheel, keys, touch, scrollbar drag), opens find, points at or focuses the
  prompt rail, or recalls a prompt from the composer; a deep link pages on
  its own as before. Find opened on the 1,000-turn chat still reports
  "1000 of 1000". Until then the prompt rail shows only the prompts already
  loaded.
- **Live command output** keeps the newest 512 K characters of a running
  command and says how many earlier ones it dropped; localhost URLs are read
  one chunk at a time and kept across the trim; the row builds its detail
  text only when opened.
- **Lanes page:** no chat subscription while parked; a chat starting,
  ending, asking or changing state re-reads every chat, any other event of a
  listed chat re-reads that chat alone (`agentChat.list({ sessionIds })`; a
  brain without it returns the full list and the page picks the chat out).
  The map keeps its identity when nothing a row shows changed.
- **Codex plan deltas** coalesce on the 100 ms text clock (each carries the
  whole plan) and flush before any other event, so order is unchanged.
- **Rows:** turn-end fold and wake-chain props keep their identity; the
  streaming tail stays out of the markdown parse cache; the scene-fence scan
  reads only the tail when the settled half ends at depth zero.

Measured and dropped: `normalizePreview` per 100 ms flush (0.046 ms at a
50 KB reply; a 5× faster scan is not a real win); the 1,000-file changed-files
card (rare, not measured). Still open: the chat pane itself renders once per
streamed event and per keystroke (1.08 per event; its own render is about
15% of streaming main-thread time, most of it per-event `useMemo` folds such
as `deriveChatSources` over the whole transcript).

## Mac Studio (M4 Max): chats against outside targets, real data (2026-10-27, perf-p2-chats)

Branch `ade/perf-p2-chats` at `e4541ff72` against main `e2f42f44c`, the same machine, interleaved runs.
Data: the owner's real ADE project (P0's frozen golden copy, cloned with `make-real-load-copy --clone`):
the biggest real chat `0ae9fe83` (8,600 events, 8.7 MB) and real Claude/Codex chats for the micro-benches.
UI rows: the browser-mock renderer (same renderer code) replaying those transcripts in headless Chrome.
Each cell is the median of 5 runs, with the worst run in brackets. Each target is measured the way its
source measured it.

| # | Target | How | DAEX main | DAEX branch |
|---|---|---|---|---|
| D1 | Chat view renders per streamed reply: 18 short / 18 long | AgentChatPane renders per whole reply; real 15-line and 33-line replies streamed live | 83 (83) / 206 (209) | **10 (10) / 12 (13)** |
| D2 | A background stream re-renders only its own sidebar row (27 sidebar renders in 15 s) | another chat streams 450 events over 15 s, big chat open; Work sidebar component renders | 16 (16) | **16 (16)**; chat pane 3 → 1 |
| D3 | 500 streamed replacements into 10,000 items: 15.3 ms | 500 live tool-call resends into the last 10,000 events of a real 3,620-tool-call chat | 5.47 ms (10.6) | **5.41 ms (10.1)** |
| D4 | Timeline scan, 1,000 items: 15.48 ms | one collapse + group pass over 1,000 real events | 1.07 ms (9.2) | **1.15 ms (8.5)** |
| D5 | Coalescing: −49.9% bytes at a 25 ms delta cadence | a 4,000-character reply as 25 ms deltas vs DAEX's 100 ms coalescing, serialized envelope bytes | −72.8% | **−72.8%** |
| D6 | Scroll a large thread: 70.5 ms stopped / 111.6 ms streaming, scroll → frame p95 | wheel through the whole real big chat, wheel input → next frame, p95, first pass | 29.2 (29.3) / 43.0 (44.9) ms | **30.4 (40.0) / 42.6 (44.6) ms** |
| D7 | Typing key p99: 32–39 ms (Linux/Xvfb) | 300 keys at 40 ms into the composer of the real big chat, Event Timing keydown p99 | 24 (40) ms | **24 (32) ms** (macOS) |

Remote chats (P0's three-machine rig: this Mac as the MacBook, real-data Studio and Windows
clones, 30 ms RTT links; median of warm rounds 2-5, worst in brackets):

| Row | main | branch (`af68102dd`) |
|---|---|---|
| Warm switch back to a Studio chat, small / big | 204 / 249 KB | **7.2 (7.5) / 11 (26) KB** |
| Same, every switch after the 30 s PR cache expires | — | **5 (45) / 10 (11) KB** |
| First open of the big Studio / Windows chat | 1,786 / 1,755 KB | **102 / 102 KB** |
| Warm switch time, Studio small / big | 33 / 53 ms | 36 / 57 ms (unchanged) |

Notes:
- D2: DAEX's Work sidebar already re-rendered only the streaming chat's status label on main.
- D6: in three of the branch's five scroll runs the replayed chat filled to a shorter height; their
  timings match the full-height runs. A dedicated trace loaded the full chat.
- D7: DAEX measured on macOS, the target on Linux under Xvfb.
- D6 in Electron: the isolated dev app on this branch (`NO_DEVTOOLS=1`), the same real big chat
  fully loaded, native wheel input over CDP, wheel event → next animation frame, five valid runs:
  p95 12.4 ms (worst 15.1) on the first pass and 8.2 ms (8.2) on a repeat pass (p50 6.5 / 6.4 ms),
  against the 70.5 ms stopped target. Streaming into the real app needs a provider, so the streaming half
  stays the browser-mock number.

Two more chat rows (isolated dev app on this branch, the real big chat, 5 or 10 interleaved A/B rounds, median with the worst run in brackets):

| Row | Before | After |
|---|---|---|
| Typing, per key (60 keys at 40 ms): chat pane renders | 1 | **0** |
| Typing: component renders / script / main-thread task per key | 104.5 / 3.15 ms (3.83) / 4.57 ms (5.63) | **63.4 / 1.84 ms (3.04) / 3.34 ms (5.31)** |
| Reload into Work with the big chat: composer usable (10 rounds) | 592 ms (891) | **486 ms (802)** |
| Same: main-thread task until then | 619 ms (690) | **553 ms (636)** |

The second pair comes from loading the iOS simulator panel (three.js and the device models), the
provider sign-in modal and the turn diff viewer only when they are opened.

### E3 and E4 after the rebase onto P3 (2026-10-27, perf-p2-chats)

Branch rebased onto main `025ed6aeb` (P0, P1, P3, P4 merged). E3 is the entry plus
the static-import closure of the production renderer, bytes on disk; E4 is L→M→S ×3, 2 s each, fiber
renders over the sequence (see "Real-data passes"). E4: production build on the owner's
golden copy, two warm-up launches, then one launch with 5 measured runs, same method on both sides.

| Row | Target | Main `025ed6aeb` | Branch |
|---|---:|---:|---:|
| E3 startup JS | 3.94 MB | 3.93 MB (3,934,233 B) | **3.39 MB (3,394,834 B)** |
| E4 renders, median (worst) | 13,970 | 14,593 (15,556) | **13,657 (13,760)** |

E4 runs on the branch: 13,760 / 13,708 / 13,643 / 13,641 / 13,657. Main: 15,556 / 15,301 / 14,502 /
14,503 / 14,593. The first two runs after a launch carried ~800–900 extra renders: the top bar's
resource-pressure chip shows the live terminal CPU figure while the launch's shells are busy, and every
new figure re-rendered the whole top bar. The chip now samples on its own. The startup cut moves
`humanizeAgentIdentity` and `resolveUsageLimitResumeState` out of `chatSubagents` / `chatAutoResume` and
lazy-loads the Jira pane's issue viewer (as the GitHub pane does): 876 → 797 startup modules.

Left: the Work list's section headers still redraw (new inline handlers and children) when a session's
data changes right after launch, ~200 renders in the first run on a fresh home.

## Mac Studio (M4 Max): boot splash and the after-update "What's new" (2026-10-28)

Dev build, 240 Hz display, the owner's ADE project, warm reloads of the dev
renderer. The boot splash plays the liquid glass logo reveal; after an update
the logo flies from the splash into the "What's new" header
(`announcements/WhatsNewArrival.tsx`). Frame times are `requestAnimationFrame`
deltas read in the page; the switch frame is the one in which the splash
unmounts and the app (and the window) mount. Three to five runs each.

| Metric | Before | Baseline | Ceiling |
|---|---:|---:|---:|
| Switch frame, normal boot (no update) | — | 8-9 ms | not set (new row; ceilings are the owner's call) |
| Switch frame, after an update | 50-62 ms | 8 ms (one run of five: 25 ms) | not set (new row; ceilings are the owner's call) |
| Window mount frame, after an update (one frame later, while the logo holds) | — | 20-29 ms | not set (new row; ceilings are the owner's call) |
| Flight frames, splash to header (p50 / p95 / slowest) | — | 4.2 / 4.7-5.1 / 25-30 ms, none over 34 ms | not set (new row; ceilings are the owner's call) |

Before is the first version of the arrival, which mounted the window in the
switch frame. The window now mounts one frame after the logo and veil, while
the logo still holds still. The Work page's own first frames after the boot
(one 25-29 ms frame) are there with or without the window. One run of
five had a single 217 ms frame within 1.5 s of the switch; the other four,
and the three flight runs, had none over 34 ms.

## Mac Studio (M4 Max): a streamed reply against PandaCode and T3 Code (2026-10-30)

`scripts/perf/ui/stream-render-compare.mjs`, PandaCode's open streaming bench
(W1: a 50 KB Markdown reply as 2,000 deltas of 25 B, one every 16 ms) run on
production web builds of DAEX, PandaCode (`0336a2fb5`) and T3 Code
(`6575ce325`) in one headless Chrome 155, 3 cold runs per app and mode,
interleaved, median (min–max). DAEX on top of `ff074045a` with this branch.
Load average 10–40 from other agents during the runs. The idle rows keep a turn
running for the same 32 s and deliver nothing.

| Metric | Before (`ff074045a`, typing reveal on) | Baseline | PandaCode | T3 Code | Ceiling |
|---|---:|---:|---:|---:|---:|
| W1 main-thread task time | 5,064 ms | 1,774 (1,602–1,991) ms | 2,541 ms | 3,511 ms | not set (new row; ceilings are the owner's call) |
| W1 script | 2,074 ms | 732 (662–821) ms | 250 ms | 1,092 ms | not set |
| W1 last delivery to final paint | 602 ms | 19 (19–35) ms | 41 ms | 32 ms | not set |
| W1 renderer process CPU | 8.1 s | 3.5 (3.2–3.9) s | 3.8 s | 6.6 s | not set |
| W1 GPU process CPU | 3.6 s | 2.2 s | 3.6 s | 3.3 s | not set |
| W1 JS heap after (after GC) | 34.4 MB | 33.3 MB | 10.4 MB | 51.4 MB | not set |
| W1 DOM mutation records | 5,832 | 1,879 | 7,128 | 3,842 | not set |
| Idle with a turn running: main-thread task time | 133 ms | 131 (110–135) ms | 30 ms | 117 ms | not set |
| Idle with a turn running: GPU process CPU | 1.8 s | 2.2 (1.7–2.6) s | 1.3 s | 0.7 s | not set |
| Idle with a turn running: compositor draws per second | 38 | 39 (31–57) | 60 | 13 | not set |

What moved the streaming rows: the paced reveal off by default, the bottom pin
from the content's ResizeObserver, pin scroll positions committed only when the
list draws something different, no measure tick for a pinned reader's growing
last row, queued chat events flushed on the next animation frame, and a bounded
`summarizeInlineText`. Idle frames with a turn running fell from 173 to 55 per
32 s once `animationiteration` listeners were refused; the idle main-thread
time that is left is mostly the one-second elapsed counters (one frame with
layout and paint each second). The idle draw rate swings between 31 and 57 a
second from run to run, and the GPU row swings with it. DAEX's loops step at
30 a second (the owner turned down 15); T3 Code draws about 13 frames a
second. PandaCode's lower script and heap come from a much smaller app and a
WebAssembly Markdown parser.

## Mac Studio (M4 Max): Work tools pane, Android and Apple tools (browser mock, 2026-11-03)

Browser mock, not the baseline machine. Mac Studio (Mac16,9, M4 Max, 14
cores, 36 GB, macOS 27.0), the renderer's Vite dev server at `62538fe26`
(branch `ade/android-emulator-suite`), headless Chrome 155 at 1600×1000. The
Codex chat in the mock is open with the Tools pane beside it. Each run opens
a fresh tab and closes every other page. No perf run. One warm-up run per
case is not counted, then 3 runs. Each window is 20 s after a 6 s settle.
Main-thread work is `TaskDuration` from `Performance.getMetrics` (as in
`route-sweep.mjs`), and frames are `DrawFrame` events in a `cc`/`viz` trace
(as in `gpu-trace.mjs`). A scratch CDP script drove the clicks. The load
average was 3.5–6 from other agents.

Both live mocks draw a test picture and encode it with WebCodecs on the
page's main thread (the same encoder serves both). Part of each live number
is that mock encoder, which the real app does not have: there, the brain
sends the stream and the renderer only decodes it. Android P0 is flat only.
Apple opens in the 3D view by default, so the table has both Apple views.

| Metric | Git, Android never opened | Git, Android opened then closed | Android live (flat) | Apple live, 3D (default) | Apple live, flat | Ceiling |
|---|---:|---:|---:|---:|---:|---:|
| Main-thread work | 4.4–5.3 ms/s | 3.9–4.2 ms/s | 29.2–31.1 ms/s | 93.6–131.4 ms/s | 76.4–90.6 ms/s | 30 ms/s idle (Idle table); none set for a live device |
| Frames drawn | 2.1–2.2/s | 1.5–1.6/s | 31.5–31.8/s | 56.0–56.6/s | 31.3–31.6/s | not set |
| Renderer JS heap | 100 MB | 101 MB | 101 MB | 119–153 MB | 131–134 MB | 220 MB |
| Page elements | 721 | 721 | 713 | 747 | 747 | 3k |
| `androidEmulator` calls | 0 | 0 in 60 s after closing (the pane unmounts) | `getStreamStatus` every 3 s (the status strip's fps, only while live) | — | — | no call after the tool closes |

Opening the Android tool from Git (click to frame, 3 runs): the pane's
first frame 7–10 ms, the first decoded video frame 251–259 ms, and no long
task in the 4 s after the click. The 250 ms is mostly the mock stream's
start; the real stream start is in the Android Development feature doc.

The Apple columns above are from before `734bf16ba`. In a 10 s CPU profile,
the Android pane's own time is the mock encoder (`drawImage`, `drawScreen`,
`encode`). The Apple pane's top entries were React render work (`jsxDEV`,
`diffProperties`, `AppleDeviceRail`) that repeated while the picture played.

**Fixed in `734bf16ba`.** `useAppleDeviceStream` bumped a `frameVersion`
state on every decoded frame, so the whole Apple pane (rail, tooltips,
menus) re-rendered at the stream's frame rate: about 3,900 component renders
and 32 React commits a second. `main` has the same loop. The stream now
sets `hasFrame` once and tells the 3D view about each frame outside React.
Measured on this tree at `734bf16ba`, the same setup, 3 runs (load average
4–5):

| Metric | Apple live, 3D (default) | Apple live, flat | Ceiling |
|---|---:|---:|---:|
| Main-thread work | 79.7–85.1 ms/s | 22.6–31.3 ms/s | none set for a live device |
| Frames drawn | 31.9–32.1/s (one draw per video frame) | 31.2–31.6/s | not set |
| Renderer JS heap | 106–107 MB | 102–103 MB | 220 MB |
| React (`render-hook.js`, 5 s) | 1.4 commits/s, 24 component renders/s | 1.6 commits/s, 23 component renders/s | no pane re-render per frame |

Android live now costs about the same as Apple's flat view, and about a
third of its 3D view. What the 3D view still costs is three.js drawing the
body each frame (`getParameters`, `getProgram`, the texture upload) and the
mock encoder.

**Re-measured at `58f16b03b`,** after the Apple and Android panes moved to
one shared device layer (the stream lease, the reconnect and stop-grace
hooks, the rail, the loading card, the strips and the picker page). The
same machine, script and method: one warm-up run, then 3 runs of 20 s after
a 6 s settle. The load average was 3.5–9 (other agents). Each cell is the
median, then the range of the 3 runs.

| Metric | Git, Android never opened | Git, Android opened then closed | Android live (flat) | Apple live, 3D (default) | Apple live, flat | Ceiling |
|---|---:|---:|---:|---:|---:|---:|
| Main-thread work | 3.7 (3.5–3.7) ms/s | 3.5 (3.3–3.6) ms/s | 25.9 (24.5–26.3) ms/s | 58.8 (57.6–65.9) ms/s | 25.7 (23.4–27.8) ms/s | 30 ms/s idle (Idle table); none set for a live device |
| Frames drawn | 2.2 (2.1–2.2)/s | 1.5 (1.5–1.6)/s | 31.4 (31.3–31.8)/s | 32.2 (31.9–32.2)/s | 31.3 (31.2–31.3)/s | not set |
| Renderer JS heap | 100 MB | 101 MB | 101 MB | 107 MB | 102 MB | 220 MB |
| Page elements | 722 | 722 | 714 | 748 | 748 | 3k |
| `androidEmulator` calls | 0 | 0 after closing (the pane unmounts) | `getStreamStatus` every 3 s | — | — | no call after the tool closes |
| React (`render-hook.js`, 5 s) | — | — | — | 1.0 commits/s, 22 component renders/s | 1.2 commits/s, 22 component renders/s | no pane re-render per frame |

No row is worse than its earlier number. Git and Android live are 10–20%
lower than on 2026-11-03, and Apple flat is in the same range as after
`734bf16ba`. The Apple 3D view dropped from 79.7–85.1 to 57.6–65.9 ms/s.
No change in the move targets the 3D draw, so treat that drop as run-to-run
spread until a later run confirms it.

### Android P1 look: 3D stage, boot on the model, brand grid (2026-11-05)

Browser mock, the same machine and method as above: the renderer's Vite dev
server on this lane's tree (base `137005de8`, uncommitted P1 work), headless
Chrome 155 at 1600×1000, the Codex chat open with the Tools pane beside it.
One warm-up run, then 3 runs of 20 s after a 6 s settle. Each cell is the
median, then the range. A scratch CDP script drove the clicks. **The load
average was 18–31** (other agents, two other emulators), about 3× the
earlier passes, so read small differences as noise. The mock encoder caveat
above applies to every live column. The mock page now has more on it than on
2026-11-03, so its element counts (about 1,030 on the stage, 1,370 on the
picker) do not compare with the 714 above.

| Metric | Android live, 3D (Galaxy S25 body) | Android live, flat | Boot on the model (3D, Pixel 10 Pro) | Picker idle (stills cached) | Ceiling |
|---|---:|---:|---:|---:|---:|
| Main-thread work | 34.2 (33.6–34.5) ms/s | 19.8 (19.5–21.4) ms/s | 22.1 (20.6–24.6) ms/s | 3.0 (3.0–4.0) ms/s | 30 ms/s idle (Idle table); none set for a live device |
| Renderer JS heap | 103 MB | 101 MB | 120 MB | 102 MB | 220 MB |
| WebGL contexts the page made | 5 (4 are the page's own backdrop and glass renderers) | 4 | 5 | 5 (none for the tiles) | one for the tiles |

Android live in 3D costs about half of Apple's 3D view (57.6–65.9 ms/s
above), and the flat view did not get worse than P0 (25.9 ms/s above).

Opening the picker (6 page loads, 2 not counted, then 2 cold and 2 warm;
the time runs from navigation start, in page time):

| Metric | Cold (no stored stills) | Warm (stills in `localStorage`) | Ceiling |
|---|---:|---:|---:|
| All ten tile stills on screen | 4.29–4.36 s | 4.21–4.24 s | cold adds no more than ~0.2 s |
| WebGL contexts for the tiles | 1 (one offscreen renderer draws every still) | 0 | 1 |
| Stored stills | 16, 40 KB in all | — | 60 KB a still |
| Hovering a tile (the turn), main thread | 30.6 (30.2–32.7) ms/s | 30.2 (28.1–30.2) ms/s | none set; only while hovered |

Most of the 4.2 s is the dev page loading. Cold, the stills land about
0.1 s after the warm case, all in the same frames as the grid. The hover
turn reuses the one tile renderer (no second context) and stops on
pointer leave. After that, the page goes back to its own background work.
That work was noisy here (3–6 ms/s with spikes) because of the load.

The Tools drawer (2026-11-05, head `90b615dee`, the same mock and method, a
Work chat open with the Tools pane; load average 5–11). The App group reads
the app in front every 2 s while it is open and the window is visible:

| Metric | Live 3D, drawer closed | Live 3D, drawer open on App | Ceiling |
|---|---:|---:|---:|
| Main-thread work | 32.7 (32.3–32.8) ms/s | 34.5 (32.4–35.9) ms/s | +25% over the closed drawer |
| Renderer JS heap | 103 MB | 104 MB | 220 MB |

The open drawer adds about 1.8 ms/s. Correction (2026-11-05, P2 pass): these
two columns first said "flat". The script's view toggle looked for the wrong
label, so the stage stayed in 3D. The numbers match the 3D row above, not the
flat row.

### Android P2: Logs group, floating player (2026-11-05)

Browser mock, the same machine and method as the Tools drawer rows: head
`0ffa36786` plus the uncommitted P2 work, headless Chrome 155 at 1600×1000,
the Codex chat open with the Tools pane beside it, one warm-up run, then 3
runs of 20 s after a 6 s settle. The load average was 5–10. The mock page also
shows its App Control floating player in every column. The Logs group reads
`readLog` every 2 s with a cursor while it is open and the window is visible
(38 mock lines on screen).

| Metric | Live 3D, drawer closed | Live 3D, Logs open | Live flat, drawer closed | Live flat, Logs open | Ceiling |
|---|---:|---:|---:|---:|---:|
| Main-thread work | 35.6 (34.0–37.3) ms/s | 37.0 (36.0–37.9) ms/s | 27.1 (25.9–27.2) ms/s | 28.2 (27.9–28.7) ms/s | +25% over the closed drawer |
| Renderer JS heap | 104 MB | 105 MB | 102 MB | 103 MB | 220 MB |

The Logs group adds 1.1–1.4 ms/s, less than the App group (1.8 ms/s). Live 3D
with the drawer closed is 9% over the P1 row (32.7 ms/s), inside the 25%
budget, at a higher load average.

The floating Android player ("Float over chat"):

| Metric | Player over the chat, Tools pane closed | Player and the pane together (3D) | Ceiling |
|---|---:|---:|---:|
| Main-thread work | 24.2 (24.1–24.8) ms/s | 52.1 (46.4–52.1) ms/s | none set; the pane-closed column must stay under the flat pane |
| Renderer JS heap | 104 MB | 104 MB | 220 MB |

The player alone costs less than the flat pane (27.1 ms/s). With the pane
open too, the window decodes two pictures, which is the same design as
Apple's "Float over chat" (the pane stays open). The cost goes away when the
pane closes or the player is closed.

Not measured as rows:

- **The quick chips.** At 1600×1000 the pane body is under the chips'
  420 px minimum, so they do not show. They make one settings read when they
  show and run no timer or poll.
- **The crash pin.** It renders only while the lane's app has a crash, and
  reads nothing. The pane's status read after an Android event already
  carries `appCrash`.
- **The tools card line** ("Galaxy S25 · Running"). It makes one status read,
  then one read 400 ms after each Android event for the lane. It has no poll.
- **The brain's crash watch.** One `adb logcat -b crash` reader for each
  booted lane emulator, started from the status read. It blocks on the
  device, so it costs no CPU while the app does not crash.

### Android P3: fold, Compose previews, System images (2026-11-06)

Browser mock, the same machine and method as the P2 rows: the renderer's Vite
dev server on the merged P3 tree (`beffdfd78`, the content of #2073),
headless Chrome 155 at 1600×1000, the Codex chat open with the Tools pane
beside it, the Pixel 10 Pro Fold body, one warm-up run, then 3 runs of 20 s
after a 6 s settle. Each run started at a load average under 14. Other lanes
ran test suites during the passes, so the same open-stage case read 30.0–37.0
ms/s across three passes; read differences under ~5 ms/s as noise.

| Metric | Live 3D, open, drawer closed | Folded to 99° (after a hinge drag) | Hinge drag, 20 s without stop | Previews open, 3 rendered images | Picker, System images open | Ceiling |
|---|---:|---:|---:|---:|---:|---:|
| Main-thread work | 30.2 (30.0–31.9) ms/s | 31.2 (30.8–32.1) ms/s | 104.5 (100.6–112.2) ms/s | 28.2 (28.1–30.1) ms/s | 3.5 (3.5–3.9) ms/s | +25% over the closed drawer; none set for a drag |
| Renderer JS heap | 105 MB | 105 MB | 109–111 MB | 106 MB | 103 MB | 220 MB |

- A folded body costs the same as an open one: the fold changes the pose,
  not the draw work.
- The hinge drag redraws the 3D body on each move, so it costs about 3× the
  still stage while the pointer moves, and goes back to the still numbers
  when it stops. It is in the same range as Apple's Duo fold sweep (renderer
  13.3%, about 133 ms/s, in the Apple pane section). It is user-driven, not
  idle.
- The Previews group adds no cost after the render: the images are inline
  `data:` URLs, drawn once. It has no poll.
- The System images section reads the inventory once when it opens and again
  after an install or a removal. It has no poll. The picker stays under its
  3.0–4.0 ms/s P1 row.

Not measured as rows: the preview render (about 10 s in the brain's Android
CLI process, with no renderer work until the images arrive), a system image
download (`sdkmanager`-style unpack in the brain; 298 MB took about 40 s), and
an instrumentation test run (a Gradle process; 15–37 s on the sample app).

### Android parity with Apple: background work, Settings, recap restarts (2026-11-06)

Branch `ade/android-apple-parity`, head `161b5cdb3` plus the uncommitted
performance fixes below, against its merge base `4554bbaba` (main). Mac Studio
M4 Max, 36 GB, macOS 27.0, Node 26.3: not the baseline machine. The load
average was 4–8 from other agents unless a row says otherwise. Each A/B pair
ran back to back on the same machine.

The fixes in this pass:

- **Lane maintenance timers.** Every project's brain builds the Android
  service, and the service armed three timers (the cleanup pass at 60 s and
  every 15 min, the idle pass every 5 min) for every project, also with no
  Android use. Now the timers arm only while a lane holds an Android device
  or an emulator that DAEX started runs, and the idle pass only while such an
  emulator runs. The service checks again after each lifecycle event, and
  each pass checks again when it ends.
- **Remote cap restarts.** A cap change restarts the scrcpy session (a gap in
  the picture), and the relay's pacing can ask for a new cap every 2 s while
  a link stalls. A cap change now restarts the session at most once in 10 s,
  a raise at most once in 30 s, and a waiting change applies the rate wanted
  when the interval ends. The return to full rate for a viewer on this
  machine or a recording does not wait.
- **The join ffmpeg probe** (`ffmpeg -encoders`, before the demo video join)
  was a `spawnSync` on the brain's event loop. It is now asynchronous and
  asked once per process.
- **Rotate** answers when the turn is done. It does not wait for the
  orientation read (one adb call) that only feeds the event.
- **"Close for real" on the Android tool** used a 300 ms timer to keep the
  mini player from floating. A lane mark now does the same, and the pane
  clears the mark when it mounts again.

Brain service, no app (`createAndroidEmulatorService` with a lane row in
memory, the SDK present, 20 calls after a warm-up):

| Metric | Before (`4554bbaba`) | Branch before the fixes | Baseline (branch, fixed) | Ceiling |
|---|---:|---:|---:|---:|
| Android timers armed, a project with no Android device | 0 | 3 (60 s, 15 min, 5 min) | 0 | 0 |
| Android timers armed, a lane device with its emulator running | — | 3 | 3; the idle pass stops when the emulator stops | 3; 0 once the emulator stops and no lane holds a device |
| Service construction, first in the process / later | 1.6–2.0 / 0.04–0.07 ms | 4.5–5.4 / 0.09 ms | 2.7–3.2 / 0.08–0.09 ms (more parts to build; no synchronous file call) | 4 / 0.12 ms |
| `listDevices` (1 AVD, 2 images, 96 profiles; 15 KB of JSON) | 0.5 ms, 0 spawns | 0.5 ms | 0.5–0.7 ms, 0 spawns, also with the emulator booted | 1 ms, 0 spawns |
| `getStatus` for the lane | 0.2–0.3 ms | 0.2–0.3 ms | 0.2–0.3 ms | 0.4 ms |
| Agent tap with no stream (adb input) | 20.5–28.1 ms, 1 spawn | — | 20.5–28.1 ms, 1 spawn | 35 ms, 1 spawn |
| Join ffmpeg probe on the brain's event loop, first join in a process | — | 50–200 ms blocked (`spawnSync`) | 0 ms blocked (asynchronous) | 0 ms blocked (no synchronous spawn) |

Brain cold start (`brain-start.bench.mts`, 5 runs a variant): compile cache
306.4 → 310.5 ms, no cache 493.4 → 509.3 ms. The CLI bundle grew 115 KB
(27.05 → 27.17 MB). Both are inside the run-to-run spread of the earlier
row; read them as no change.

Remote cap restarts: a relay and a fake remote viewer on a booted emulator
(Pixel 10, 1080×2424). The link flaps 7 times (2.2 s stalled, 0.8 s good),
is quiet for 45 s, then a viewer on this machine joins and leaves. A restart
counts when the picture stops for more than 50 ms. The merge base has no
remote cap, so it has no column.

| Metric | Branch before the fixes | Baseline (branch, fixed) | Ceiling |
|---|---:|---:|---:|
| Session restarts in the run | 10 | 4 | 5 |
| Picture gap from restarts, sum (about 0.4 s each) | 4,174 ms | 1,661 ms | 2,100 ms |
| A viewer on this machine joins: to full rate (4,000 kbit/s) | 415 ms | 368 ms | 500 ms |

The cost of the fix: after a stall the cap climbs back more slowly (500
instead of 976 kbit/s 70 s into the run). The link was quiet then, so the
picture was sharp enough; a viewer on this machine still gets full rate at
once.

Dev app, idle 5 min (method of the Idle table: 150 s settle, `spawn-trace.cjs`
in the app and the brain, `process-cpu.sh`, sync off, its own socket). A
scratch project with 9 lanes and 24 ended shell sessions, the Work tab on
screen, the Android SDK present:

| Metric | Before (`4554bbaba`) | Baseline (branch, fixed) | Ceiling |
|---|---:|---:|---:|
| Child processes, no Android device in the project | 109 per 5 min | 107 per 5 min (0 Android) | 400 per 5 min (Idle table) |
| Child processes, one lane emulator booted | 107 per 5 min (0 adb) | 105 per 5 min (0 adb) | 400 per 5 min |
| Main / GPU / renderer / brain CPU, no Android | 0.3 / 1.8 / 4.2 / 0.6% | 0.3 / 1.9 / 4.2 / 0.6% | 15% / — / — / 10% |
| Main / GPU / renderer / brain CPU, emulator booted | 0.3 / 2.1 / 4.2 / 0.6% | 0.2 / 1.7 / 3.9 / 0.5% | 15% / — / — / 10% |
| Renderer JS heap after a forced GC, Work | 111 MB | 112 MB | 220 MB |

The booted emulator's own CPU (qemu, about 10% of a core) is not in these rows.
A Health page left on screen samples the processes every few seconds (97 `ps`
runs in 5 min), so compare this row only with the Work tab on screen.

Dev app switches (`interaction.mjs`, 4 rounds, warm medians, DevTools
closed; this project):

| Metric | Before (`4554bbaba`) | Baseline (branch, fixed) | Ceiling |
|---|---:|---:|---:|
| Tabs: first frame / settled / worst settled | 16.6 / 31.4 / 176.4 ms | 17.2 / 31.3 / 180.6 ms | 22 / 40 / 225 ms |
| Tabs: long frames | 0 | 0 | 0 |
| Chats (the session list, 6 cards on screen): first frame / settled | 5.9 / 6.0 ms | 6.9 / 6.9 ms | 10 / 10 ms |

With the DevTools window open, both trees showed 70–145 ms frames on
Settings and the Health page. Each frame was one DevTools session message,
not app work, and they went away with DevTools closed. Close DevTools for
these rows.

Settings › Android devices and Settings › Apple devices in the dev app (the
second visit from Work: last DOM change, then a 20 s idle window; 4 runs,
median and range; DevTools closed):

| Metric | Before (`4554bbaba`) | Baseline (branch, fixed) | Ceiling |
|---|---:|---:|---:|
| Android devices: settled / long tasks | 367 (360–372) ms / 0 | 368 (362–371) ms / 0 | 460 ms / 0 |
| Android devices: idle main-thread work | 2.6 (0.5–4.5) ms/s | 2.7 (2.3–4.0) ms/s | 30 ms/s (Idle table) |
| Android devices: page elements | 1,257 | 1,413 (the preferences and the recordings meter) | 3k (Other tabs, Moving between tabs table) |
| Apple devices: settled / idle | 367 (365–373) ms / 2.6 (2.4–3.1) ms/s | 366 (364–368) ms / 3.0 (2.4–4.5) ms/s | settled 460 ms; 30 ms/s idle (Idle table) |

Neither page polls. The Android page reads the preferences once when it opens
and again on `android.preferences.changed`; the recordings size comes with
that read.

Browser mock (the method of the P1–P3 rows: Vite on each tree, headless
Chrome 155 at 1600×1000, the Galaxy S25 body, the Tools pane open on Android;
one warm-up, then 3 alternating runs of 20 s after a 6 s settle). These mock
pages had a higher floor than the P3 day (Settings idle read 21–31 ms/s in both
trees), so compare only within this table:

| Metric | Before (`4554bbaba`) | Baseline (branch, fixed) | Ceiling |
|---|---:|---:|---:|
| Android live, 3D, Realistic body on | 41.2 (39.1–42.4) ms/s | 45.9 (44.4–48.6) ms/s, a second pass 40.2 (38.6–45.4) | +25% over before (the rule in CLAUDE.md) |
| Android live, 3D, Realistic body off (screen and edge only) | — | 41.8 (34.5–44.7) ms/s | 52 ms/s |
| Android live, flat | 27.6 (26.9–29.4) ms/s | 26.0 (25.2–30.5) ms/s | +25% over before (the rule in CLAUDE.md) |
| Renderer JS heap after a forced GC, Android live | 193 MB | 191 MB | 220 MB |
| React commits on the 3D stage | 0.9/s | 0.8/s | 2/s |

Chat streaming (`perf-chat-stream.mjs`, 400 events at 30/s into a 1,067-line
transcript, browser mock): 6.53 (5.95–7.00) → 6.39 (6.19–6.49) ms of task time
an event. The chat's "emulator running" pill mounts only in the Automations
run thread (Work and the side chat hide it). It makes one status read when it
mounts and reads again on Android events; it has no poll.

Not measured as rows:

- **Lane marks** (the Android mark on a lane's session cards): one
  `listDevices` read for each session list (0.5 ms in the brain, 0 spawns),
  again on Android inventory events. No poll. The chat switch row above
  includes them.
- **Auto record before an agent input**: no device round trip when a
  recording already runs. Otherwise one setting read and one preferences
  read, then the recording starts (the feature). The screen size is read
  once per recording.
- **Demo render**: the brain joins the recording parts with ffmpeg (the user
  asked for the video). Only the probe moved off the event loop.
- **A real-device stream in the dev app**: the encoder and relay are the
  same code as the merge base for a viewer on this machine; the mock rows
  cover the renderer.

**Re-measured at `b88155926`,** after the review fixes (the device status
pill store, the lane marks that read again on a new brain, the orientation
read on each live stream, the Android preferences, the idle power-off race).
A is the last perf pass, `a762a2269`; B is `b88155926`. The same machine,
scripts and method as above: a new scratch project with 9 lanes and 24 ended
shell sessions, DevTools closed, no perf run, one dev window, the Work tab on
screen for the idle rows. A and B ran back to back. Each pass waited for a
1-minute load average under 8 (other lanes ran `tsc` and a dev brain at
about 100% CPU); the load is in the table. Each cell is the median, then the
range. The idle GPU and renderer CPU read lower in both trees than on
2026-11-06 (0.0–0.1% against 1.9 and 4.2%), and the mock floor read higher
(flat 34–37 against 25–31 ms/s). Compare A and B only within this table.

| Metric | A (`a762a2269`) | B (`b88155926`) | Ceiling |
|---|---:|---:|---:|
| Tabs: first frame / settled / worst settled (4 rounds, warm median) | 20.0 / 38.5 / 182.4 ms (load 3.4) | 18.4 / 32.7 / 176.8 ms (load 6.2) | 22 / 40 / 225 ms |
| Tabs: long frames | 0 | 0 | 0 |
| Chats (6 cards): first frame / settled | 7.1 / 7.1 ms (worst 11.1) | 5.7 / 5.7 ms (worst 5.8) | 10 / 10 ms |
| Settings › Android devices: settled / long tasks (4 runs) | 371 (363–377) ms / 0 | 363 (361–367) ms / 0 | 460 ms / 0 |
| Settings › Android devices: idle main-thread work | 3.0 (2.2–3.4) ms/s | 2.5 (2.4–2.6) ms/s | 30 ms/s |
| Settings › Android devices: page elements | 1,392 | 1,409 | 3k |
| Settings › Apple devices: settled / idle (4 runs) | 368 (363–371) ms / 3.2 (2.9–3.3) ms/s | 369 (364–370) ms / 2.4 (2.1–2.5) ms/s | 460 ms; 30 ms/s |
| Settings › Apple devices: page elements | 1,337 | 1,354 | 3k |
| Idle 5 min, no Android: child processes | 107 (0 Android; load 4.0→3.4) | 102 (0 Android; load 23→6.2) | 400 per 5 min |
| Idle 5 min, no Android: main / GPU / renderer / brain CPU | 0.3 / 0.0 / 0.1 / 0.6% | 0.2 / 0.0 / 0.1 / 0.4% | 15% / — / — / 10% |
| Idle 5 min, one lane emulator booted (adopted from the last brain): child processes | 107 (0 adb; load 4.1→4.0) | 107 (0 adb; load 5.7→4.4) | 400 per 5 min |
| Idle 5 min, emulator booted: main / GPU / renderer / brain CPU | 0.4 / 0.0 / 0.1 / 0.6% | 0.3 / 0.0 / 0.1 / 0.6% | 15% / — / — / 10% |
| Renderer JS heap after a forced GC, Work | 116 MB; 102 MB with the emulator | 117 MB; 100–102 MB with the emulator | 220 MB |
| Mock: Android live, 3D, Realistic body on (3 runs) | 42.2 (37.7–45.2) ms/s | 43.9 (38.9–47.1) ms/s | +25% over A |
| Mock: Android live, 3D, Realistic body off | 43.9 (43.2–45.7) ms/s | 44.7 (44.3–47.7) ms/s | 52 ms/s |
| Mock: Android live, flat | 35.0 (34.0–36.7) ms/s | 36.2 (34.3–37.3) ms/s | +25% over A |
| Mock: renderer JS heap after a forced GC, Android live 3D, a new tab | 115 MB (2 runs) | 115 MB (2 runs) | 220 MB |
| Mock: React commits on the 3D stage (20 s, 2 runs) | 0.7/s | 0.7/s | 2/s |

No row is more than 25% worse than A, and no row crossed its ceiling. The
mock rows overlap within their spread (±5 ms/s). B adds 17 page elements on
each devices page; both pages now use the shared device settings cards.

Two method notes:

- **Mock heap: measure on a new tab.** In the 3-run matrix the heap after GC
  grew about 25 MB with each reload of the same tab, in both trees (A 191,
  219, 246 MB; B 211, 230, 240 MB). On a new tab both trees read 115 MB.
- **An emulator that this brain started counted as DAEX memory.** With the
  emulator a child of B's brain (qemu at 4.6–5.4 GB), the app's own memory
  read 6.3 GB, 17% of RAM. That is over the top bar's 8% pressure step, so
  its resource chip sampled every 2 s instead of every 10 s: 227 child
  processes in 5 min (148 `ps`). The same emulator adopted by a new brain is
  not in the app's tree and gave 107 in both trees. The behavior came from
  main, not from this branch. It is now fixed: the process sampler reads each
  process's file name (`ps … comm=`) and leaves the emulator launcher and its
  `qemu-system-*` subtree out of DAEX's count, the same as a simulator. The
  `ps` output grows to about 160 KB for 1,100 processes, far under its 2 MB
  limit.


### Work lane identity in Status and Time (2026-11-08)

Base `2bc519666`, uncommitted renderer change, Mac13,1 (M1 Max, 64 GB),
Node 26.7.0. One detached dev window, 1460×880 capture / 1327×800 CSS pixels,
sync off, no DevTools and no `ADE_PERF_RUN_ID`. Nine active local rows and a
collapsed four-session Settled shelf; new-chat surface and the activity skyline
visible. Other agents were running (load average 12–17); the same top-bar activity
pulse ran in both arms (~2.7 style recalculations/s).

`route-sweep.mjs <id> /work,/work 20`, with each organization already warm,
measured two visits per arm. `render-count.mjs 30 reload` measured Status
separately. Only `SessionListPane.tsx` switched between HEAD and the candidate;
the GitHub reminder port and the coordinator's separate Settings edits were
held fixed. Earlier measurements that overlapped a coordinator hot reload were
discarded. These numbers supersede the old-base measurements for this change.

| Row | Before | After | Existing ceiling |
| --- | --- | --- | --- |
| Status: main-thread work, initial two warm visits | 2.8, 2.5 ms/s | 4.8, 4.4 ms/s | 30 ms/s |
| Status: follow-up adjacent baseline/candidate, 20 s each | 3.6 ms/s | 3.8 ms/s | 30 ms/s |
| Time: main-thread work, two warm visits | 3.3, 1.7 ms/s (median 2.5) | 1.9, 3.1 ms/s (median 2.5) | 30 ms/s |
| Status: renderer heap / page elements, follow-up | 129 MB / 850 | 125 MB / 888 | 220 MB / 3k |
| Time: renderer heap / page elements, second visit | 127 MB / 862 | 123 MB / 896 | 220 MB / 3k |
| Navigation long tasks | 0 ms | 0 ms | 100 ms |
| Status: React commits in 30 s | 16 | 16 | no list churn |
| Status: SessionCard renders / callback-wrapper renders in 30 s | 2 / 9 | 1 / 9 | no list churn |

The initial Status increase exceeded the relative budget, so it was investigated
before accepting the result. A 10 s `cdp.mjs profile` sampled the preload, shell,
activity skyline and stepped animation clock, with no Work row hot loop. The
render counter showed no increase in commits or row renders (the actual card
renders had changed session props). A settled candidate `cdp.mjs metrics 20`
read 4.2 ms/s, then returning to HEAD's Work component reproduced 3.6 ms/s and
restoring the candidate read 3.8 ms/s with `route-sweep.mjs /work 20`: a 6%
difference, below the 25% limit. Layout stayed at 0/s in that pair. The initial
higher readings are retained above rather than treated as a proven row cost.

The added identity uses existing roster and lane/device data, with no new row
fetch, effect, timer or subscription. A temporary offline renderer roster was
checked separately for foreign Status and Time rows: correct lane and runtime
pin, offline guard, attached-shell filing, and **Settle local**. It was removed
before proof. No paired machine was connected; this is not a live remote,
Windows, GPU or process-footprint measurement.

### Providers and sign-ins (Cloud 4, 2026-11-11)

Dev app on the lane branch at `a14eb694c` against main at `d6b1696d9`, same
Mac (MacBook Pro M3 Pro, 18 GB), same steps for both: a fresh launch with sync
off on the throwaway project `~/Projects/ade-mac-desktop-test`, 20 s settle,
one General visit, then `route-sweep.mjs` with 20 s idle (no perf run; the
first visit of each page is dropped). Nothing streamed. DAEX Cloud is off in a
dev app with no account, so the DAEX Cloud place and the pass warning were not
on screen; their reads do not run while DAEX Cloud is off.

| Row | Before (main) | After (branch) | Ceiling |
| --- | --- | --- | --- |
| Settings › Providers, idle: main-thread work | 0.4–0.5 ms/s | 0.4–0.5 ms/s | 30 ms/s (static tabs) |
| Settings › Providers: page elements / renderer heap | 738 / 110 MB | 752 / 109 MB | 3k / 220 MB |
| Claude provider page, idle after its first visit: main-thread work | 0.5 ms/s | 0.5 ms/s | 30 ms/s |
| Claude provider page: page elements / renderer heap | 1,023 / 112 MB | 1,038 / 110 MB | 3k / 220 MB |
| Navigation long tasks (both pages) | 0 ms | 0 ms | 100 ms |
| Processes on the idle Providers page, 30 s (`process-cpu.sh`): CPU main / renderer / brain | 0.4% / 0.1% / 0.7% | 0.4% / 0.1% / 0.7% | the Processes table |
| Same: RSS main / renderer / brain | 384 / 571 / 406 MB | 383 / 565 / 357 MB | the Processes table |
| Sign-in sync pass in the brain, nothing changed, 4 sign-ins (scratch bench, fake files and fake vault) | — (new) | 0.23–0.25 ms per pass | 1 ms |

The renderer RSS is over the Processes table's 300 MB on main and on the
branch alike: a dev build with Vite modules after page visits, not this
change. One earlier branch run read 5.8 ms/s on Providers after a longer
session with Work visits; the same-steps pair above is the comparison.
The sync pass runs on the brain's existing 30 s tick; it adds no timer.

### Providers on every computer from any window (Cloud 8, 2026-11-13)

Dev app (own socket, sync off) on `ade/cloud-8-providers` at `d58d97ce9`
against `origin/ade/cloud-8` at `dbaeb1533`, on the Mac Studio M4 Max (not the
baseline machine, other agents running). The other computer is the dev test
machine "dev" (`npm run dev:machine`, same Mac, over its paired connection).
Three project windows: the ADE repository (a copy on both computers),
`local-only` (a copy here only) and `remote-only` (a copy on "dev" only, the
tab bound there). Each number is navigation to Settings › Providers until all
13 tiles are drawn and none says Checking (`measure-providers.js` over CDP; the
first open after a fresh launch includes Vite's compile).

| Window → computer | Before | After | Ceiling |
| --- | --- | --- | --- |
| DAEX → This computer | 659 ms first (compile), then 35–42 ms | 37–46 ms | 150 ms |
| DAEX → "dev" (through its copy) | 138 ms after a brain restart; warm 409–616 ms | 59–115 ms | 750 ms |
| `local-only` → This computer | 36 ms | 46–47 ms | 150 ms |
| `local-only` → "dev" (no copy there; machine route) | not reachable ("through its copy of this repository") | 1,189 ms first after a fresh launch, 227 ms warm; after a brain restart 63–117 ms | 750 ms (first open after a brain start: 1.5 s) |
| `remote-only` → This computer (machine route on this computer) | not reachable, and the page title named the other computer | 53–88 ms | 150 ms |
| `remote-only` → "dev" (the tab's machine) | 37 ms | 29 ms | 150 ms |

The ceilings (150 ms on This computer, 750 ms on another computer, 1.5 s
for the first open after a brain start) are approved by owner 2026-11-14.

The minute-long wait in the report was not the page. The installed brain's
log (`~/.ade/runtime/brain.jsonl`) has `project_root.not_answering` for every
project on the external `/Volumes/Dev` drive at 20:14–20:17 that day, with
`waitedMs` up to 48,233: the drive stalled, and every call routed through a
project on it waited for the drive. The machine route reads only `~/.ade` on
the internal disk, so a computer's own settings no longer wait on a project
folder. A read through a copy (the tab's bound remote, or a remote that holds
this repository) still waits when that copy's drive stalls; that is open.

No timer, poll or subscription is added. A machine route's first call starts
the computer's personal-chat runtime when nothing has started it yet (the
first-open row); the brain's start warms it otherwise.

#### Every computer's accounts on one page (2026-12-03)

Bridge calls one page makes when it opens, background calls left out. Browser
preview on Windows (`?mockSignIns=on&mockWhere=1`: This computer, two online
computers, one offline), before at `58c046941`. Timings were not measured (no
macOS display).

| Page | Before | After | Ceiling |
| --- | --- | --- | --- |
| Providers list | 7 | 12: two calls to each online computer | 8, and two for each online computer |
| Codex / Claude / Cursor | 18 / 19 / 13 | 16 / 16 / 12 | 19 / 19 / 13 |
| Codex on one other computer | 18 | 13, that computer only | 18 |

The list's calls to other computers never block it: This computer's cards show
first, and a page opened again shows the last answers while it asks again.

### Providers through This computer's machine route (Cloud 9, 2026-11-14)

Dev app (own socket, sync off) on `ade/cloud-9-machine` against main at
`31c7cf2fa` (its renderer checked out over the same tree in the same run, so
both passes share the app and the brain). Mac Studio M4 Max, not the baseline
machine, other agents running. The DAEX window, bound to its copy on This
computer (on the external `/Volumes/Dev` drive). Each number is navigation
from General to Settings › Providers until all 13 tiles are drawn and none
says Checking (CDP, 7 runs after a reload; the first includes Vite's compile).

| Window → computer | Before (main) | After (branch) | Ceiling |
| --- | --- | --- | --- |
| DAEX → This computer | 73 ms first, then 19–23 ms | 60 ms first, then 19–24 ms | 150 ms (approved by owner 2026-11-14) |

Main read the status through the bound copy, which a stalled project drive
holds up. The branch reads it on This computer's machine route (`~/.ade`
only); the first cut of the branch drew in 33–37 ms because that read skipped
the preload's 10 s status cache, so the cache now keeps a slot for This
computer's machine pin. Only the project's AI config still goes to the copy,
bounded at 8 s. A stalled drive was not reproduced here. No timer, poll or
subscription is added.

### Events for many machines (S3, 2026-11-12)

Dev app on `ade/account-projects-08-desktop-s3` (the S3 preload) against the
S2 tip `ec1781a66` (the old preload, checked out over the same tree). Same Mac
(Mac Studio M4 Max), same steps for both: a fresh launch with
`--first-run --keep`, the account brain on its own socket, the dev test
machine "tabs" connected, one local project tab, nothing streaming. The Work
scene has the test machine's chat "PONG-R2 reply test" open. The Lanes scene
has the test machine's lane `r-scratch` selected. IPC comes from a perf run
(`ADE_PERF_RUN_ID`), 60 s per scene, counted from `events.jsonl`. CPU and RSS
come from `process-cpu.mjs 15`, 3 runs per scene, with no perf run. The load
average of the Mac was 7–17 in all runs, so read CPU as a range.

| Row | Before (S2) | After (S3) | Ceiling |
| --- | --- | --- | --- |
| Idle, 2 machines, Work + Lanes open: runtime event IPC per minute, Work scene | 361 (local 79, remote 282) | 111 (local 79, remote 32) | 150 |
| Same, Lanes scene | 127 (local 80, remote 47) | 109 (local 79, remote 30) | 150 |
| Processes, Work scene, CPU main / renderer | 0.7–0.8% / 1.3–2.0% | 0.5–1.3% / 1.0–1.9% | the Processes table |
| Same, RSS main / renderer | 187–241 / 224–362 MB | 188–269 / 241–464 MB | the Processes table |
| Processes, Lanes scene, CPU main / renderer | 0.5–1.2% / 2.9–3.2% | 0.4–1.5% / 2.6–4.3% | the Processes table |
| Same, RSS main / renderer | 238–250 / 358–406 MB | 178–279 / 252–460 MB | the Processes table |
| Renderer JS heap after a forced GC, Lanes scene | 119.4 MB | 120.4 MB | the Processes table |

The new row counts every `streamEvents` call (local and remote) in a
60 s idle window. The local share stays at about 80 per minute: that is the
active-binding pump at its 750 ms idle rate, which S3 does not change. The
remote share was one pump for each listener (about 18 to 25 on the Work page).
S3 runs one pump for each machine, so about 2 remote pumps poll at the 5 s
idle rate. The owner approved the ceiling of 150 on 2026-11-12.

CPU and RSS show no change outside the noise of the busy Mac. Two S3 samples
on the same steps read renderer RSS 241–275 MB and 436–464 MB; the S2 samples
read 224–362 MB. The renderer RSS is over the Processes table's 300 MB on S2
and on S3 alike: a dev build after page visits. The JS heap after a forced
GC moves by 1 MB.

A stopped or disconnected test machine parks its pumps. After a stop, the log
showed no remote `streamEvents` call from +15 s to +120 s. After a manual
Disconnect, it showed none for 38 s. After Connect, the parked pumps polled
again within 0.3 s and caught up on a reply that the test machine made while
it was disconnected.

### Pins on every preload member (B2, 2026-11-12)

Dev app on `ade/account-desktop-b2-preload-pass` against the B1 head
`ad5d1ffa4` (the old preload, checked out over the same tree). Same Mac
(Mac Studio M4 Max), same steps for both: `--first-run --keep`, the account
brain on its own socket, the dev test machine "tabs" connected, one local
project tab, nothing streaming. The Lanes row is the IPC in the 4 s after a
move from Work to Lanes, from a perf run, 3 runs. The chat row is
`interaction.mjs chats 4` on the same tab.

| Row | Before (B1) | After (B2) | Ceiling |
| --- | --- | --- | --- |
| Lanes: IPC on open (perf run), 2 machines connected | 41, 44, 44 calls; 0.8–1.8 s total | 40, 39, 44 calls; 0.8–0.9 s total | 70 calls (Lanes row) |
| Work chat switch, warm, 2 machines: first changed frame median / settled median / worst long frame | 34 / 143 ms / 0 ms | 32 / 144 ms / 0 ms | 60 ms first frame |

B2 adds an optional `pin` to each member. A call with no pin takes the same
route as before, so the counts do not move. The total time of the Lanes calls
follows the GitHub PR calls, which vary from run to run.

### Repository tabs (S4, 2026-11-12)

Dev app on `ade/account-desktop-b4-repository-tabs` against the B2 head
`73d327cf4`, checked out over the same tree. Same Mac (Mac Studio M4 Max),
same steps for both: `--first-run --keep`, the account brain on its own
socket, two local project tabs (a clone of ADE and a small repo with no
origin), the test machine stopped, nothing streaming. Load average 15–80 for
both runs. A first pair that ran at load 390 is not used.

| Row | Before (B2) | After (S4) | Ceiling |
| --- | --- | --- | --- |
| Project tab switch, warm (`interaction.mjs projects 4`): first frame median / settled median / worst long frame | 36 / 145 ms / 0 ms | 34 / 82 ms / 0 ms | 60 ms first frame |
| Project tab switch, press to content (`press-to-paint.mjs projects 4`): median / settled median | 35 / 133 ms | 35 / 111 ms | — |
| Process start to first window, warm (`desktop-main-start.mjs --mode warm --runs 7`), median | 586 ms (sd 11) | 582 ms (sd 21) | not set |
| Window reload to both project tabs painted (scratch probe, 3 runs), median | 407 ms | 425 ms | — |
| Home: "+" to the first Projects row (scratch probe, 8 runs), median | 34 ms, no long task | 36 ms (second batch; first batch 46 ms right after a reload), long tasks 0–58 ms in 2 of 16 runs | — |
| Renderer JS heap after GC, two tabs idle | 221 MB | 215–222 MB | — |

S4 adds no timer and no poll. The account project list is one read at start
and on window focus (at most one in 15 s); it reads a file in the brain and
makes no server call. Home reads this computer's machine key once per app
session, and only when the account's list is loaded. A repository with copies
on two machines now keeps one open copy instead of two tabs, so a window with
such a repository mounts one project surface less.

### Settings pages read one picked copy (B3 Settings, 2026-11-12)

Dev app on `ade/account-desktop-b3-settings` against the preload pass
`ffcee3670` (its renderer checked out over the same tree in the same run, so
both passes share the app, the brain and the load). Same Mac (Mac Studio M4
Max), `--first-run --keep`, the account brain on its own socket, the dev test
machine "tabs" connected, one local project tab whose repository also has a
copy on "tabs", nothing streaming. Each page was visited once before the
pass. `route-sweep.mjs` with 20 s idle, no perf run.

| Row | Before (`ffcee3670`) | After (B3) | Ceiling |
| --- | --- | --- | --- |
| Settings › Providers, idle: main-thread work / page elements / renderer heap | 1.6 ms/s / 768 / 115 MB | 1.0 ms/s / 768 / 115 MB | 30 ms/s; 3k / 220 MB |
| Settings › General, idle | 0.7 ms/s / 647 / 118 MB | 0.5 ms/s / 647 / 117 MB | 30 ms/s; 3k / 220 MB |
| Settings › Project › Lanes, idle | 1.1 ms/s / 526 / 119 MB | 0.8 ms/s / 530 / 120 MB | 30 ms/s; 3k / 220 MB |
| Settings › Project › Storage & cleanup, idle | 0.8 ms/s / 666 / 109 MB | 1.0 ms/s / 670 / 121 MB | 30 ms/s; 3k / 220 MB |
| Settings › Project › Location, idle | 1.0 ms/s / 552 / 110 MB | 0.5 ms/s / 556 / 122 MB | 30 ms/s; 3k / 220 MB |
| Settings › Project › Secrets, idle | 0.6 ms/s / 516 / 111 MB | 0.6 ms/s / 520 / 112 MB | 30 ms/s; 3k / 220 MB |
| Settings › Integrations, idle | 0.7 ms/s / 2,415 / 112 MB | 0.7 ms/s / 2,419 / 117 MB | 30 ms/s; 3k / 220 MB |
| Navigation long tasks (all seven pages) | 0 ms | 0 ms | 100 ms |
| IPC per minute, idle (all seven pages) | 0 | 0 | — |

A project page adds the line that names its copy (4 elements). The heap
readings move by up to 12 MB in both directions between pages and passes;
that is garbage-collection timing, not a held structure. An earlier pass in
the same session with a remote tab also open read 8–12 ms/s before and
0.6–3.6 ms/s after, from load by other agents on the Mac; the pair above is
the comparison.

### Files and device tools name their copy (B3 files, 2026-11-12)

Branch `ade/account-desktop-b3-files` at `52123c331` against the B2 head
`ffcee3670` (checked out over the same tree, Vite HMR, page reloaded). Same
Mac (Mac Studio M4 Max), load average 4–6 from other agents. No perf run.
Each idle window is 20 s after a 6 s settle; main-thread work is
`TaskDuration` from `Performance.getMetrics`. One warm-up, then 3 runs.

Dev app: `--first-run --keep`, the account brain on its own socket, the dev
test machine "tabs" connected, one local project tab with the same
repository on both machines. The Files route is `route-sweep.mjs none
/work,/files 8`. The tool rows open each tool card in the Tools pane of a
local chat (no device running: the Android setup card, the Apple device
list).

| Row | Before (B2) | After (B3) | Ceiling |
| --- | --- | --- | --- |
| Files page idle: main-thread work / heap / elements | 0.8–4.1 ms/s / 122–126 MB / 1,101 | 0.9–1.9 ms/s / 117–125 MB / 1,101 | 30 ms/s, 220 MB, 3k |
| Files page: long tasks on the move from Work | 0 ms | 0 ms | 100 ms |
| Tools pane, Files tool: main-thread work / heap / elements | 1.2–1.4 ms/s / 129–137 MB / 1,237 | 1.1–1.5 ms/s / 126–133 MB / 1,237 | 30 ms/s, 220 MB, 3k |
| Tools pane, Android tool (setup card) | 1.2–1.4 ms/s / 128–134 MB / 1,012 | 1.3–2.2 ms/s (median 1.3) / 124–129 MB / 1,012 | 30 ms/s, 220 MB, 3k |
| Tools pane, Apple tool (no device) | 1.9–2.2 ms/s / 129–135 MB / 1,226 | 1.5–3.2 ms/s (median 2.1) / 126–132 MB / 1,226 | 30 ms/s, 220 MB, 3k |

Browser mock (the setup of the 2026-11-03 tools pane section, Vite at the
two commits, headless Chrome 155, 1600×1000). The calls are the same in
count before and after; after, each one carries a pin.

| Row | Before (B2) | After (B3) | Ceiling |
| --- | --- | --- | --- |
| Git tool idle: main-thread work / heap | 2.4–6.3 ms/s / 109 MB | 2.4–2.6 ms/s / 109 MB | 30 ms/s, 220 MB |
| Files tool idle: main-thread work / heap / elements | 2.4–6.6 ms/s / 109 MB / 861 | 2.9–5.2 ms/s / 109 MB / 861 | 30 ms/s, 220 MB, 3k |
| Android live (flat): main-thread work / heap / elements | 28.1–32.2 ms/s / 112–113 MB / 872 | 26.4–27.0 ms/s / 112–113 MB / 872 | none set for a live device |
| Android tool open: device calls | `getStreamStatus` ×8, `onEvent` ×3, one each of `startStream`, `resolveStreamUrl`, `recordList`, `getStatus`, `getDeviceSettings` | the same | — |
| Files tool open: file calls | one each of `listTree`, `refreshGitDecorations`, `listWorkspaces`, `onChange`, `watchChanges` | the same | — |

`file-index.bench.mts` (no service change): build 111–140 ms, lookup
0.9–6.6 ms (rows above: 500 ms and 50 ms ceilings).

The change adds no call, effect or timer. A pin equal to the tab's binding
takes the same route as no pin (B2), so the numbers stay inside the noise.

### Work calls name their machine (B3 Work, 2026-11-12)

Dev app on `ade/account-desktop-b3-work` (`08ae07477`). The "before" is the
B2 head `ffcee3670`: its renderer was checked out over the same tree and the
page reloaded, so both sides ran in the same app session. Same Mac (Mac Studio
M4 Max), `--first-run --keep`, the account brain on its own socket, the dev
test machine "tabs" connected, one local project tab, nothing streaming. The
chat row compares with the B2 run of the same script on the same steps.

| Row | Before | After (B3 Work) | Ceiling |
| --- | --- | --- | --- |
| Work chat switch, warm, 2 machines: first changed frame median / settled median / worst long frame | 32 / 144 ms / 0 ms (B2) | 37 / 145 ms / 0 ms | 60 ms first frame |
| Switching to a chat: time until settled / longest task (`chat-switch.mjs 3`, chat rows) | — | 14–48 ms / 0 ms | 250 ms / 120 ms |
| Model picker: open to first frame, warm / long frames (`interaction.mjs pickers 4`) | 32 ms / 0 ms | 25 ms / 0 ms | 110 ms / 85 ms |
| Idle, 2 machines, Work open: runtime event IPC per minute (60 s, after a reload) | 103, 104 (local 79, remote 24–25) | 105 (local 79, remote 26) | 150 (proposed) |

`chat-switch.mjs` waits up to 4 s for a chat timeline, so the two shell rows
in the list read 4,000 ms; they are left out. One idle window taken after
manual tests on three tabs (two closed just before) read 140 per minute. The
same build read 105 after a reload, so that window does not count. The DOM
node count of the chat row drops from about 900 to about 800 per chat.

### Tab restore and project flows (S5 restore, S13a/b/c, 2026-11-12)

Dev app on `ade/account-desktop-b5-project-flows` (holds the b4 restore
commits) against the S4 head `75fe3617e`, checked out over the same tree.
Same Mac (Mac Studio M4 Max), `--first-run --keep --home`, the account brain
on its own socket, the dev test machine "tabs" connected, four tabs (two
local, one repository with copies on two computers, one remote), nothing
streaming. Load average 6–12 from other agents. The Location and remove rows
are new surfaces, so they have no "before".

| Row | Before (S4) | After (b5) | Ceiling |
| --- | --- | --- | --- |
| Process start to first window, warm (`desktop-main-start.mjs --mode warm --runs 7`), median | 569 ms (sd 42) | 581 ms (sd 19) | not set |
| Settings › Location from Work to the Copies rows painted (scratch probe, 7 runs), median / worst long task | — | 23 ms / 0 ms | — |
| Remove window: request to the scope choices painted (scratch probe, 7 runs), median / worst long task | — | 18 ms / 0 ms | — |

The restore adds two IPC handlers and one state key, and no timer or poll.
The renderer sends the tab strip only when its JSON changes. The Location
copies read this computer's project list on mount, on window focus, and
after a removal or a finished copy in the same window; no poll. The
account add and remove are one server call each, on a press.

### The tab has no machine: the joined desktop branch (join, 2026-11-12)

Dev app on `ade/account-desktop-pages` at `7976f7002` (the eight desktop
branches joined, `origin/main` merged once, the direct GitHub reader added)
against the B2 head `237027ca8`, checked out over the same tree. Same Mac (Mac
Studio M4 Max), `--first-run --keep`, the account brain on its own socket, the
dev test machine "tabs" connected, nothing streaming, one reload before each
idle window. The sweep fixes made after these numbers add no timer, poll or
subscription (one more `useActiveStartOn` read on the Work draft, and one
cross-machine re-read after a bulk settle).

| Row | Before (B2) | After (join) | Ceiling |
| --- | --- | --- | --- |
| Process start to first window, warm, median | 593 ms | 557 ms | not set |
| Lanes open: IPC calls in the first window (3 runs) | 44 / 39 / 39 | 41 / 35 / 35 | — |
| PRs open: IPC calls in the first window (3 runs) | 27 / 24 / 22 | 30 / 25 / 24 | — |
| Idle `pr.getGithubSnapshot` calls, Work / PRs open (60 s) | — | 0 / 0 | 0 |
| Idle runtime events per minute, Work open | 91 | 104 | 150 (proposed) |
| Idle runtime events per minute, Lanes open | 98 | 116 | 150 (proposed) |
| Static tabs idle, renderer main thread | — | 0.8–5.6 ms/s | — |
| Tab switch median, first changed frame / settled | 26 / 88 ms | 19.9 / 58 ms | — |
| Work chat switch, warm, first changed frame / settled median | 37.9 / 147 ms | 32.7 / 144 ms | 60 ms first frame |
| Home "+" to the add window painted, median | 34 ms | 39 ms | — |
| Reload to the tab painted | 436 ms | 419 ms | — |

No row is more than 25% worse or over a ceiling. The two event rows rise
by 14% and 18%; both stay under 150. Automations reads 4.8–5.6 ms/s idle
against 2.9 before. A 30 s CPU profile shows about 0.3 ms/s of JavaScript and
1.2 ms/s of garbage collection, which is noise. Its extra renders come from
`crossMachineLanesByMachineId`: `mergeCrossMachineLanes` stores a new
`lastSyncedAtMs` about every 10 s per other machine, and the B2 head does the
same. The PRs row of the tab switch has one 52 ms long frame with 1,959 nodes
against 1,671 before; the ADE repository has more open pull requests now.
AppShell renders about 9 times in 30 s idle against 0–2 before; the cause is
not found, and it is not `useTabCopyPin` or `useActiveRepositoryReader`
(replacing both did not change the count).

### Built-in browser: Chrome identity, tab lifecycle (2026-11-12)

Dev app on `ade/browser-overhaul` (on `cd5876050`), Mac Studio (Mac16,9, M4 Max),
not the baseline machine; sync off, nothing streaming, the Browser top tab with
one page. Other agents and dev apps were running on the Mac, so differences
under about 20% are noise.

| Row | Before | After | Ceiling |
| --- | --- | --- | --- |
| Page load, 400 requests to a local page, cache off, median of 8 (two sets): the Chrome-identity header hook on every tab request (`builtInBrowserChromeIdentity.ts`) | hook off (same tree, hook commented out): 329 ms, 254 ms; Electron main 3.0 s CPU over 9 loads | hook on: 287 ms, 353 ms; Electron main 2.5 s CPU over 9 loads | no measurable change |
| Browser top tab, idle after load, warm visit (`route-sweep.mjs`) | — (new surface for this table) | 14.4–20.4 ms/s main-thread work, 0 IPC/min, 945 elements, no long task on opening | 30 ms/s |

Not measured: the remote-tab row and viewer (a 5 s `workTools.getLaneState`
poll while a chat's browser is on another machine, and a frame read every
250 ms, one in flight, only while someone watches a remote tab) need two
machines. Sleeping tabs (30 min) and the 320 MB disk-cache cap lower memory and
disk use over hours; a 15-minute window cannot show them.

### Home lists the account's projects (account list as the one source, 2026-11-12)

Dev app on `ade/account-list-single-source` at `65ed38ee6`, against the base
`e35917691` renderer checked out over the same tree, so both share the app,
the brain and the load. Mac Studio M4 Max (not the baseline machine), an
isolated home (own `ADE_HOME`, user data, socket and CDP port, sync off), a
loopback account directory with 20 account projects over 5 computers (3
offline), one project with two folders here, and 60 folders here that are on
no account project. Three project tabs open, nothing streaming. Passes
interleaved base, after, base, after; load average 10–16 for the rows below
(passes at higher load are not used). Probes: scratch CDP scripts, 8 runs a
pass, the first run after a reload is the cold one.

| Row | Before (`e35917691`) | After | Ceiling |
| --- | --- | --- | --- |
| Home "Add project" to the add form ready (input, folder and options filled), warm median | 150 ms (first screen, the tiles, 141 ms; the form one press later); long task 129 ms | 36–37 ms (form shown 30–31 ms); no long task | — |
| Home "Add project" to the add form ready, cold (first open after a reload) | 156–160 ms; long task 132–135 ms | 43–44 ms; no long task | — |
| Home: "+" to the first Projects row (the S4 probe: one frame after the row), warm median of each pass | 54.0–56.2 ms; a long frame of 62–64 ms in 5–6 of 14 runs | 48.4–51.2 ms; no long frame in 56 runs | — |
| Home: "+" to the first Projects row painted / to settled frames (6 frames under 20 ms), warm median of each pass | 27.4–28.3 ms / 133 ms | 34.0–36.6 ms / 91–116 ms | — |
| Home page elements / Projects card elements | 2,417 / 1,866 (81 rows, most hidden) | 1,422 / 871 (40 rows) | — |

The add window cost one long task of 120–200 ms on every open, in the base
too. The palette set its mode from the open intent in an effect, so the
window committed once in the default mode with the whole command list (288
rows) and removed it in the next commit. Three forced style passes of the
open (the input focus, the Radix presence animation read and a motion scroll
measure) each covered those rows: 5,000–6,600 elements a pass in a trace. The
mode now follows the open in the same render (`65ed38ee6`). With 27 project
tabs open the same open took 157–192 ms, so the cost grew with the page as
well as with the list.

Home's Projects card renders at most 40 rows inline (`INLINE_ROW_CAP`); the
"N more" dialog shows every row. A hidden row still costs style and layout on
every pass over the page. A cap of 24 measured the same as 40.

The "+" rows were measured again on `1dc88e0c4` (2026-11-13): four
interleaved pairs, 15 warm runs a pass after a warm-up pass, each pass waiting
for a 1-minute load under 16 on the 14-core machine (load 9–14 at the start
of the passes used, one after pass at 25). Two base passes that ran back to
back measured like the branch code and are left out, since the pass did not
record which renderer it measured. The base paints the first row 6–9 ms
sooner, in a frame that then runs long; the branch has no long frame,
settles sooner, and is not slower on the S4 probe. No ceiling is set for
these rows.

No timer or poll is added. Home reads this computer's folders from the
brain's project catalog (`project.listThisComputer`, one local IPC) on mount,
when the recents change, and when a brain that the last read missed connects
(one listener on the existing `app.onRuntimeStatusChanged` event; a heartbeat
of the same brain reads nothing). The recents keep 24 folders, and the
catalog lists all of them; a read that fails or finds no brain keeps the last
catalog. Home and the top bar's copies menu build their
copies from the snapshot and recents they already hold. The computers tag on
the project page reads the copies sources once on mount and on window focus
(one `listRecent`).

### Home's Projects list: folded folders, search, Settings › Projects (2026-12-01)

Dev app on `ade/projects-group-planning` against `origin/main` `d58eba409`,
on a DAEX Cloud Mac (8 GB, not the baseline machine), shared home with sync
off, 15 account projects. Counts read over CDP. Only element counts were
measured: the "+" probes need the scratch CDP rig this machine does not have.

| Row | Before (`d58eba409`) | After | Ceiling |
| --- | --- | --- | --- |
| Home Projects card elements / rows rendered | 272 / 15 (no loose folders on this Mac) | 278 / 15 with 4 loose folders (folded into one line; on main they were 4 more rows) | — |
| Projects dialog elements (15 account rows) | 261 | 261 plus the search box; a search renders only the matches | — |

No timer, poll or IPC is added to Home. The temp-folder rule and the fold
run inside the existing memoized list build; the dialog keeps its own search
state (`useDeferredValue`), builds one lowercase text per row when the lists
change, and its rows are memoized, so a key press re-renders only the
dialog's list. Settings › Projects reads nothing per project on open: the
list is the account's, "last used" comes from data the page already holds,
and the one machine call (`project.getCopySize` here, `projects.copySize`
on another machine) runs only when a row is opened, once per open, for an
online copy that is not a DAEX Cloud computer. The machine measures with the
project closed (no project runtime starts, so no PR poll and no GitHub
call), each walk bounded at 400k entries and 15 s, and keeps the answer 5
minutes per folder (64 folders at most), with one walk per folder at a time.

### One tab, every machine (one-tab-all-machines, 2026-11-13)

Dev app on `ade/one-tab-all-machines` at `01f73282e`, against the `origin/main`
renderer (`e13e36cc6`) checked out over the same tree, so both share the app,
the brains and the load. Mac Studio M4 Max (not the baseline machine), an
isolated home (own `HOME`, `ADE_HOME`, user data, socket and CDP port, sync
off), a loopback account directory and a local tunnel relay. Four dev test
brains: this computer's, "Alpha" and "Beta" (copies of the open project) and
a third with another project, all connected. One project tab open, nothing
streaming. The desktop rows are `route-sweep.mjs /work,/lanes 12` in a perf
run, four passes, the first pass left out. The web rows count the bytes each
machine's route carried through the relay, 3 minutes after a 60 s settle, with
the web page on the same project tab; the desktop page was idle on Work.

| Row | Before (`e13e36cc6`) | After | Ceiling |
| --- | --- | --- | --- |
| Lanes: IPC on open (perf run), 3 machines with the project connected | 46 / 53 / 47 calls; 0.74–0.96 s | 52 / 48 / 53 calls; 0.77–0.89 s | 70 calls (Lanes row) |
| Work: IPC on open (perf run), same | 21 / 24 / 21 calls | 26 / 29 / 23 calls | — |
| Idle IPC per minute, Work / Lanes open (perf run) | 175–255 / 235 | 170–225 / 220–250 | — |
| Idle main-thread work, Work / Lanes | 3.2–3.9 / 5.2–8.0 ms/s | 3.8–4.8 / 5.1–5.5 ms/s | 30 ms/s |
| DAEX Web, idle, N machines connected: KB down per minute (new row) | 3.1 KB down, 1.2 up (1 machine read; the tab showed the other project's lane) | 5.7 KB down, 2.8 up (4 machines, 0.9–2.4 KB each) | not set (new row; ceilings are the owner's call) |
| DAEX Web, idle, 2 and 8 machines connected: KB down / up per minute | — | 2: 9.0 / 4.4; 8: 9.4 / 5.3 | not set |

No row is more than 25% worse or over a ceiling. The Lanes and Work counts
stay in the same range: the Lanes union already read every connected machine,
and the branch adds no timer or poll on the desktop. The desktop reaches the
test brains on this Mac directly, so its relay bytes stay at 0 and the web is
the only surface whose bytes move.

DAEX Web connects to every account machine that has a copy of the open project
(the product rule: every machine's work shows in one tab). Each connected
machine costs about 1–2 KB a minute down while idle, and 8 machines cost 9.4
KB a minute in all. The 2- and 8-machine row is an earlier run of the same
branch on the 16-brain rig; its conditions differ from the 4-machine row,
so compare each row with itself. The base row is not a like-for-like pair: on the base the web tab
read one machine and showed the other project's lane under this project's
tab, the bug that this branch fixes.

What adds work, and when it runs:

- A background connect, once per account machine with a copy of the open
  project that is online and not connected (`useConnectRepositoryCopies`). It
  never wakes a sleeping cloud computer and stops at the person's Disconnect.
- The no-computer page tries one connect per computer, once, and reads the
  account machine list on mount and on window focus (desktop; 15 s cache).
- DAEX Web asks its brain to host its own project again after a restart, at
  most once every 15 s.

#### Fix round (2026-11-14)

Same branch at `2ed6cfa40` plus the fix round, against `2ed6cfa40` with the
renderer files of the fix round put back (preload and brains the same in both
arms). Mac Studio M4 Max (not the baseline machine), load average 9–22 from
other agents. Rig: this computer's dev desktop in an isolated home with 8
test brains connected, DAEX Web in Chrome with the same 8 connected, the atlas
tab open, "Plan the release" open on the web. Each arm was reloaded, given 60 s
to settle, then measured: `route-sweep.mjs /work,/lanes 12`, three passes
without a perf run and four in one (first pass left out), and the web page's
WebSocket frames over 180 s (counted in the page through CDP, uncompressed
JSON; not the relay bytes of the rows above, so compare only with each other).

| Row | Before | After | Ceiling |
| --- | --- | --- | --- |
| Lanes: IPC on open (perf run), 8 machines | 65 / 59 / 82 calls; 0.71–0.90 s | 60 / 60 / 69 calls; 0.58–0.92 s | 70 calls (Lanes row) |
| Work: IPC on open (perf run), same | 29 / 41 / 27 calls | 43 / 27 / 58 calls | — |
| Idle main-thread work, Work / Lanes (no perf run) | 25.3–25.8 / 13.1–19.3 ms/s (60 and 31 style recalcs/s) | 5.0–8.8 / 7.3–8.5 ms/s (2.7 style recalcs/s) | 30 ms/s |
| DAEX Web, idle, 8 machines: WebSocket KB down / up per minute in the page | 285.5 / 41.9 | 270.2 / 41.8 | not set |
| DAEX Web, idle: account directory reads per 3 min | 0 (one account attention read) | 0 (same) | — |

The idle Work drop is the header: on the base two chats still showed a
spinning "running" glyph from subagents that had stopped with a brain restart,
and the subagent counts now use each child's own status. The web arms send the
same commands (40 `work.listSessions` and 40 `android.status` a minute across
8 machines); the fix round adds none.

What the fix round adds, and when it runs:

- A copy whose computer did not join is tried again on a timer while the page
  is visible: 15 s after the first failure, doubling to 60 s. A tick that
  finds nothing due calls nothing. Each try reads the account machine list
  (15 s cache), so a computer that is off costs at most one directory read a
  minute, and none while the page is hidden. Measured in the F1 run: the reads
  came 30–75 s apart for 7 minutes, then stopped when the computer joined.
- A brain that reads a changed project list (on its 60 s heartbeat, which
  already ran) sends one event to its windows and its web clients. The
  desktop reads the list once more one heartbeat later when the first read
  found nothing new. No new poll.

#### Round 2 fixes (2026-11-14)

Same branch on `a587eeef6` plus the round 2 fixes, against `a587eeef6` (the
same page before the Android change). Mac Studio M4 Max (not the baseline
machine). Rig: 8 test brains plus a dev desktop brain, DAEX Web in headless
Chrome with 8 of 9 computers connected, alpha-chat open, the Tools pane
closed, page visible. Each arm was reloaded and given 20 s or more to settle,
then the page's WebSocket frames were counted for 120 s through CDP
(uncompressed JSON, KiB; compare only with each other and with the fix round
rows above).

| Row | Before | After | Ceiling |
| --- | --- | --- | --- |
| DAEX Web, idle, 8 machines: commands sent per minute | 118.5 (`work.listSessions` 44, `android.status` 40, `lanes.list` 14, `prs.list` 14) | 79.5 (`android.status` 0; the rest the same) | not set |
| DAEX Web, idle, 8 machines: WebSocket KiB down / up per minute in the page | 332.4 / 43.2 | 303.3 / 29.2 | not set |
| DAEX Web, Android tool open: `android.status` reads per 30 s | 20 | 20 (2 lanes every 3 s, as before) | — |

- `android.status`: DAEX Web made Android events by re-reading lane status
  every 3 s whenever anything listened, and the running pill, the corner card
  and the tools grid card listen in every chat. It now re-reads only while
  the Android tool or the floating player is open; the cards read once. The
  desktop gets these events from the brain and has no such poll.
- `work.listSessions` (44 a minute) is the 10 s fallback read of each of the
  7 computers other than the tab's copy (`FOREIGN_MACHINE_REFRESH_MS`); left
  as is. A per-machine change feed would replace it on DAEX Web, but on the
  desktop each feed costs a relay pump, so it is a design change, not waste.
- `brain_status` (29 a minute, 61 KiB): relay peers already get the periodic
  status every 30 s. The rest follow real changes (each brain's `devices` row
  write moves its database version, the peers' acks report it). Two frames
  only ~250 ms apart with nothing but the uptime changed were seen once
  before the brains restarted, not after; left as is.

#### Round 3 fixes (2026-11-14)

Same branch on `029f2c5b2` plus the round 3 fixes. Same rig as round 2 (8
test brains, a dev desktop brain, DAEX Web in headless Chrome with 8 of 9
computers connected). Mac Studio M4 Max (not the baseline machine). No row
above was measured again: the round adds reads that run only while a given
surface is on screen, and removes listeners. Their cost:

| Row | Before | After | Ceiling |
| --- | --- | --- | --- |
| New Tab visible: Activity snapshot reads per minute (desktop IPC, or the account `since` read on DAEX Web) | 0.5–4 (15 s, backing off to 120 s while nothing changes) | 12 (every 5 s while New Tab is visible and the window is visible), plus the 15 s poll, which is unchanged; 0 while New Tab is closed or hidden. Computed from the timer; the test directory has no Activity endpoint, so the web rig made no such request to count | not set |
| Connections panel open: account machine list reads per minute | 0 after the one on open | 3 (every 20 s while the panel is open and the window is visible) | — |
| Desktop: project list re-reads of a connected computer whose list lacks the open project's repository | 0 (read only at connect) | at most 2 a minute for each such computer, and only while that is the case; 0 in the steady state | — |
| Desktop: `connectionSnapshotChanged` IPC listeners in the window (reload, Connections opened, four chats opened) | 11, Node's `MaxListenersExceededWarning` | below 11, no warning in the same steps: every `useRemoteConnectionSnapshot` caller shares one listener and one snapshot read | — |

- New Tab's "Working now" read Activity on the 15 s poll, which backs off to
  120 s while nothing changes, so a turn that started after a quiet spell
  never showed during a 45 s run. New Tab now reads it on open and every 5 s
  while it is visible. The read carries the store's revision, so an unchanged
  snapshot answers small.
- DAEX Web parks the least recently used computer that no visible chat or
  terminal holds; this adds no read or timer.
- `daex chat status` reads each spawned child's session row once per call (a
  map lookup in the brain), only for a parent with spawned chats.

## Desktop performance pass (macOS + Windows parity, 2026-12-04)

Measured on the Mac Studio (Apple M4 Max, 14 cores, 36 GB, macOS 27.0, Node v26.3.0 / Electron 44.10.1), comparing branch base `main` (`a65fc5d6f7`) against `perf/desktop-app-performance-boost` under the same conditions. Ceilings are unchanged.

### Boot, bundles, and packaging

| Metric | How | Before (`a65fc5d6f7`) | After |
| --- | --- | ---: | ---: |
| Desktop main start, warm (`bundle` median / min) | `desktop-main-start.mjs --mode warm --runs 7` | 267 / 251 ms | 232 / 224 ms (-13.1%) |
| Desktop main start, warm (`ready` median / min) | same | 304 / 296 ms | 263 / 257 ms (-13.5%) |
| Desktop main start, warm (`window` median / min) | same | 444 / 434 ms | 388 / 377 ms (-12.6%) |
| Brain start, no-cache / compile-cache (median of 5) | `brain-start.bench.mts 5` | 467.7 / 259.0 ms | 434.7 / 248.3 ms |
| `apps/ade-cli/dist/cli.cjs` size | build output | 18,889,949 B | 18,778,444 B (-111.5 KB) |
| Desktop boot JS (`app-boot`) | `npm --prefix apps/desktop run build` | 2,138 KB | 1,933 KB (-205 KB) |
| Desktop boot CSS (`app-boot.css`) | same | 802 KB | 766 KB (-36 KB) |
| Desktop boot eager `vendor-markdown` | `dist/renderer/index.html` + `vite.bootChunks.ts` guard | 157 KB (React landed in markdown chunk) | 0 KB (isolated into `vendor-react` 137 KB) |
| Packaged `app.asar` / `asarUnpack` dead deps | `apps/desktop/package.json` | `@linear/sdk`, `@gravity-ai/ui`, `@lobehub/emojilib` in `dependencies` | moved to `devDependencies` (~9.0 MB removed) |
| Hosted web client signed-out (`bench:webclient -- --skip-chat`) | `npm --prefix apps/desktop run bench:webclient -- --skip-chat` | 256.5 KB entry graph | 262.9 KB entry graph (7 JS), 48 ms FCP, 86.2 ms gate visible, 0 ms long tasks, 2.9 MB heap |

### Services, Git, and transcript pipeline

| Metric | How | Before (`a65fc5d6f7`) | After |
| --- | --- | ---: | ---: |
| Branch diff file click (1,951 files, 15 clicks) | `branch-file-diff.bench.mts . HEAD~50 15 patch` | 3 git/click, median 136 ms (total 2,092 ms) | 1 git/click, median 10 ms (total 151 ms, 13.6× faster) |
| Conflict sweep, unchanged (8 lanes) | `conflict-sweep.bench.mts 8` | 9 git procs, 12–14 ms | 0 git procs, 3–4 ms (3.5× faster) |
| Conflict sweep, after one lane commits (8 lanes) | same | 42 git procs, 473 ms | 33 git procs, 237 ms (2.0× faster) |
| Conflict sweep, cold first pass (8 lanes) | same | 171 git procs | 153 git procs (-18 spawns) |
| `sessions.list` (unscoped / lane / chat-scoped) | `session-list.bench.mts` | 22.17 / 9.78 / 5.28 ms | 20.90 / 8.57 / 0.02 ms (264× faster chat-scoped) |
| Transcript pipeline, 5 largest real chats (mean `openMs`) | `chat-transcript.bench.mts` | 57.66 ms (`mismatches: 0`) | 51.32 ms (`mismatches: 0`, -11.0%) |
| Transcript resident-cap `below-cap` (`openMs` / `fullRebuildMs`) | same | 104.7 / 89.2 ms | 89.6 / 77.6 ms (-14.4% / -13.0%) |
| Transcript resident-cap `at-count-cap` (`openMs` / `fullRebuildMs`) | same | 101.9 / 95.0 ms | 80.0 / 76.4 ms (-21.5% / -19.6%) |
| Files quick-open index build | `file-index.bench.mts` | 146 ms | 121 ms |
| RPC 10 MB read (framed / JSONL) | `rpc-read.bench.mts` | 5.2 / 5.1 ms | 5.0 / 5.1 ms |

### Live desktop UI (isolated 1,000-chat synthetic project, 20 lanes, ~15,000 DOM nodes)

Measured on a detached dev desktop (`sync: off`, `no-github.cjs` + `no-agents.cjs`, no `ADE_PERF_RUN_ID`) opened to the seeded 1,000-chat synthetic project (`make-synthetic-project.mts`):

| Metric | How | Measured |
| --- | --- | ---: |
| Warm tab switches across all 8 tabs (median first frame / median settled / worst long frame) | `interaction.mjs tabs 4` | 25.5 ms / 51.3 ms / **0 ms** |
| Warm `/files` / `/automations` / `/cto` / `/history` / `/settings` settled | same | 17 / 25 / 29 / 51 / 42 ms (0 ms long frames) |
| Route sweep idle `taskMsPerS` across 7 tabs (8 s idle, 0 long tasks, 0 running animations) | `route-sweep.mjs ... 8` | 0.9 ms/s (PRs), 1.2 (Lanes), 2.8 (History/Settings), 3.0 (Files/Automations), 5.6 (Work) |
| Idle process CPU / RSS (10 s) | `process-cpu.mjs 10` | main 0.1% (252 MB), GPU 0.3% (111 MB), renderer 0.3% (581 MB), brain 0.2% (287 MB) |

Key changes: React Compiler (`babel-plugin-react-compiler`, target React 18) enabled across desktop and webclient builds; `vendor-react`/`runtime-helpers` chunk isolation + build-time guard keeping `vendor-markdown`/`vendor-monaco`/`vendor-terminal` out of desktop boot; lazy `UpdateRequiredScreen`, `MusicTabContent`, and web-only recovery screens; inline Cursor SVG removing `@lobehub/icons` from boot; lazy `bonjour-service`, cached `package.json` / window-state reuse, deferred `configureGithubShellShim` and `notchService` helper startup, and overlapped Windows DPAPI decrypt; `AppShell` background-hook leaf isolation, `SessionListProjectContext` removing 3 store subscriptions per `SessionCard`, and stable empty-array selector defaults; removal of persistent `backdrop-filter` across PRs, History, lane cards, Settings sidebar, and stepped cloud animations; hidden-surface layout guard in `MeasuredEventRow`, cached `getInfo()` in `AutomationsPage`, key-scoped `CtoPage` session effect, and visibility-gated idle intervals; pure-fs `readRefShaViaFs`/`resolveGitDirViaFs` + per-sweep `shaMemo` in `conflictService` and `gitOperationsService`, fs-validated `branchCompareCache` + parallel `gitShowText` in `diffService`, parallel `buildLaneStatus`, single-pass JSONL offset parsing + `WeakMap` timestamp cache + O(1)/zero-alloc hot paths in chat transcript builders, `sessions.list` zero-chat short-circuit, async/off-thread `rg` in `ctoOperatorTools`, off-thread spawns in `machinePowerReader`/`githubSshAlias`/`prService`, composite SQLite indexes on `conflict_predictions` and `pull_requests`, hoisted ICU collators, and `yaml` deduplication in `apps/ade-cli`.

## Multi-machine sync, DAEX Cloud, Cloudflare Workers, and NTFS pass (2026-12-04)

Measured on the Mac Studio (Apple M4 Max, 14 cores, 36 GB, macOS 27.0, Node v26.3.0), comparing branch base `main` (`8a4cd18f99`, right after PR #2988) against `perf/perf-sync-cloud` under identical uncontended conditions with `no-github.cjs` and `no-agents.cjs` loaded. Ceilings are unchanged.

### `sync: on` multi-RTT paired runtime (`sync-remote-rtt.bench.mts`, 1,000-chat / 20-lane synthetic project)

| Metric | Profile / How | Before (`8a4cd18f99`) | After (`perf/perf-sync-cloud`) |
| --- | --- | ---: | ---: |
| Remote chat open — RPCs / wire bytes down | `sync-remote-rtt.bench.mts` (all profiles) | 5 RPCs / 10.9 KB | **1 RPC (`chat.openBundle`) / 4.2 KB (-80% RPCs, -61% bytes)** |
| Remote chat open — wall time (`local0` / `lan40` / `relay120` / `cloud220`) | `sync-remote-rtt.bench.mts --runs 2` | 41.5 / 49.5 / 137.5 / 270.0 ms | **38.0 / 46.0 / 131.0 / 227.5 ms** (-15.7% at 220 ms RTT) |
| Idle sync chatter (`relay120`, 15 s) | same (`--idle-sec 15`) | 3 `brain_status` frames (12/min), 2.73 KB/min | **1 `brain_status` frame (unchanged periodic deduped to 30 s), 2.43 KB/min (-67% frames)** |
| Warm reconnect conditional 304s | same (4 hot reads) | 3/4 notModified (8 KB threshold) | 3/4 notModified (1 KB threshold, 96-entry cache) |

### Services, Git, and filesystem

| Metric | How | Before (`8a4cd18f99`) | After (`perf/perf-sync-cloud`) |
| --- | --- | ---: | ---: |
| Conflict sweep, cold first pass (8 lanes) | `conflict-sweep.bench.mts 8` | 153 git procs, 1,435 ms | **81 git procs, 248 ms (5.8× faster, -72 git spawns)** |
| Conflict sweep, unchanged (8 lanes) | same | 0 git procs, 30–38 ms | **0 git procs, 15–16 ms (2.2× faster)** |
| Conflict sweep, after one lane commits (8 lanes) | same | 33 git procs, 264 ms | **24 git procs, 70 ms (3.8× faster)** |
| Files quick-open index build (11,431 files) | `file-index.bench.mts` | 212 ms | **85 ms warm / 150 ms cold (2.5× faster)** |
| `sessions.list` (`unscoped` / `lane` / `chat` / `allRows`) | `session-list.bench.mts` | 23.23 / 9.90 / 0.03 / 42.49 ms (`734` reads) | **21.28 / 8.28 / 0.03 / 32.22 ms (`619` reads, -24% `allRows`, -115 reads)** |
| Brain start, no-cache / compile-cache (median of 5) | `brain-start.bench.mts 5` | 495.5 / 276.9 ms | **438.2 / 244.8 ms (-11.6%)** |
| Roster rebuild (64 projects, cold / warm) | `roster.bench.mts` | 28.2 / 4.7–5.1 ms | **28.8 / 4.9–5.2 ms** (live-DB schema `WeakMap` cache) |
| PR GitHub requests (`a` cold / `c1` 15 PRs / `e0` warm) | `pr-github-requests.bench.mts` | 16 (768 ms) / 212 (5,451 ms) / 6 (303 ms) | 16 (776 ms) / 212 (5,454 ms) / 6 (304 ms) |

Key changes: single-RTT backwards-compatible `chat.openBundle` runtime action + renderer cache seeders and resting-pin guards in `AgentChatPane`/`cloudSavedChats`; 1 KB `CONDITIONAL_ACTION_RESULT_MIN_CHARS` + 96-entry `ConditionalActionCache` + non-blocking initial latency probe in `RemoteConnectionPool`; shared `readLaneRecentCommitsShared` SWR cache (eliminating duplicate `listRecentCommits` + up to 20 serial `git.getCommitMessage` IPCs per lane open) and overlapped `rev-parse @{upstream}` in `gitOperationsService`; optional `headSha` fast-path in `pr.getActionRunsByGithub` and parallel `listSnapshots` in `PrDetailPane`/`PrsContext`; `conflictService` fast-forward `merge-tree` skip, identical-ref `diff` short-circuit, per-sweep SHA memo, and 4-way concurrency; `fileService`/`fileSearchIndexService` `git ls-files --stage` + `-t --deleted --modified --others` avoiding 11k `lstatSync`s + early-exit ancestor directory builder; `agentChatService` `persistedReadOnlyStateFacts` + `repairOrphanedChildren` skip for summarized rows + single-read `isSessionHiddenFromList`; `apps/ade-cli` sync double-encode/double-compress elimination, shared periodic account-lease memo, persisted-only command ledger writes, unchanged periodic `brain_status` dedup, and live-DB schema cache in `rosterBuilder`; cost-reducing Cloudflare Worker optimizations across `account-directory` (`GET /cloud/bootstrap`, parallelized `/account/machines` and `buildAccountState`, `seal.ts` key derivation cache, 6-way R2 part decrypt in `handleGetChat`, shared `projectKeys` in `handleProjectOverview`, `ETag`/`304` + client `If-None-Match` in `cloudApiClient.ts`), `push-relay` (parallelized `handleSnapshot` skipping item/tombstone queries at head + `ETag`/`304`, pre-filtered `deliverAttentionNotifications`, device-first `deliverAccountLiveActivity`), `tunnel-relay` (cached DO secret, idle-expiry alarm scheduling, parallel `mcpAccountObject` reads), and `webhook-relay` (parallel duplicate + mapping read).

### Work start switch and the hidden scout (2026-12-04)

Measured at `4f789350e6` on a Mac in an isolated Electron rig with the built
renderer and synthetic Work and scout data. The two arms use the same build
and fixture with the warm timer disabled or enabled. These are three
alternating passes after one warm-up per arm, with a settled idle window
after garbage collection. No perf run or agent turn was active, and the
rig blocked GitHub requests. Other jobs on this Mac made switch timing
variable, so these measurements describe the rig and do not establish a
switch latency ceiling.

| Row | Warm-up disabled | Warm-up enabled | Ceiling |
| --- | ---: | ---: | ---: |
| Work new-chat idle main-thread work, median (range) | 6.3 (3.7–7.5) ms/s | 4.7 (4.5–4.9) ms/s | 30 ms/s |
| Work new-chat renderer heap after collection, median | 36 MB | 39 MB | 220 MB |
| Work new-chat DOM elements | 771 | 1,110 | 3,000 |
| Scout composer appears after pressing the switch, median (range) | 158 (107–187) ms | 164 (91–430) ms | — |
| Additional reads during warm-up | — | One home setting read and one saved transcript read | — |

The hidden route made zero calls to `cto.ensureSession`, `cto.getState`,
`cto.getIdentity`, or to save the scout home. A displayed scout adopts its
live event stream on arrival. The hidden page reads from the saved chat once
and reuses the transcript if it is already in memory.

## Brain bundle diet, startup, NTFS hot paths, and idle polls (2026-12-04)

Measured on the Mac Studio (Apple M4 Max, 14 cores, 36 GB, macOS 27.0, Node v26.3.0), comparing branch base `main` (`8abb6d5b7e`) against `perf/perf-brain-bundle-windows-mem` under identical isolated conditions (`no-github.cjs` and `no-agents.cjs`). Ceilings are unchanged.

| Metric | How | Before (`8abb6d5b7e`) | After (`perf/perf-brain-bundle-windows-mem`) |
| --- | --- | ---: | ---: |
| `apps/ade-cli/dist/cli.cjs` size | `npm --prefix apps/ade-cli run build` | 18,914,422 B (18.04 MB) | **16,930,958 B (16.15 MB, -1.98 MB / -10.5%)** |
| `apps/ade-cli/dist/bootstrap.cjs` size | same | 14.09 MB | **12.70 MB (-1.39 MB / -9.9%)** |
| Brain start, no-cache / compile-cache (median of 5) | `brain-start.bench.mts 5` (loadavg ~13) | 462.0 / 257.1 ms (`stopMs` ~41 ms) | **420.8 / 216.4 ms (-8.9% / -15.8%, `stopMs` ~27 ms)** |
| Brain boot compile-cache modules / size | same | 197 files / 5.46 MB | **17 files / 4.43 MB (-91.4% files)** |
| Files quick-open index build | `file-index.bench.mts` | 143 ms | **107 ms** (-25.2%, `git status --porcelain=v1 -z`) |
| `sessions.list` (`unscoped` / `lane` / `chat`) | `session-list.bench.mts` | 21.54 / 9.23 / 0.03 ms | 22.40 / 10.07 / 0.04 ms (1 batched SQLite Claude pointer query vs N+1) |
| Transcript live merge, 5 largest chats (`mergeMsPerEvent` / `worstStepMs`) | `chat-transcript.bench.mts` (`mismatches: 0`) | 0.128 ms/ev | **0.083 ms/ev (-35.2%)**, `at-byte-cap` 0.035 ms/ev (`worstStepMs` 28.2 ms), `at-count-cap` `openMs` 84.0 ms |
| Background `remoteBrowserCallHost` idle poll cadence | `preload.test.ts` (4 background remote machines) | 5 s idle poll (12 RPCs/min/machine = 48/min) | **45 s passive keepalive (1.33 RPCs/min/machine = 5.3/min, -89% Relay RPCs)**; instant push & immediate wake on interactive join |

Key changes: replaced `loadDroidSdk().createSdkMcpServer` in `agentChatService.ts` with lazy `@modelcontextprotocol/sdk` `localHttpMcpServer.ts` (stripping `@factory/droid-sdk`, `zod` v3, and `libsodium-sumo` from `cli.cjs`, `bootstrap.cjs`, and desktop `main.cjs`); moved `droid`/`copilot`/`cursor`/`pi` SDK workers out of `cli.cjs` into SEA assets + sibling CJS via `sdkWorkerLoader.ts` (`build-static.mjs` embeds them as `node:sea` assets); extracted `legacyBundledSkillsCleanup.ts` so `daex serve` no longer eagerly evaluates `bootstrap.ts`; lazy-loaded `jose`, `bonjour-service`, `node-pty`, `@xterm/headless`, `@xterm/addon-serialize`, `chokidar`, and `ctoOperatorTools` (`zod`) off brain boot; memoized streaming SHA-256 in `runtimeBuildIdentity.ts` / `serviceManager/common.ts` to remove double 18 MB hashing at boot; switched worktree-root `fileService.listVisibleFilesForRoot` from single-threaded `git ls-files -t` to multi-threaded `git status --porcelain=v1 -z --untracked-files=all --no-renames --ignore-submodules=all`; batched `sessionService.listClaudeSessionPointersByChatSessionId()` in `agentChatService.createSummaryCallScope()`; replaced eager `JSON.stringify` set build in `chatHistoryMerge.ts` with zero-alloc `entry.timestamp`-bucketed `LiveIdentityIndex`; added `REMOTE_RUNTIME_EVENT_PASSIVE_KEEPALIVE_POLL_MS` (45 s) in `pinnedRuntimeEvents.ts` for background `remoteBrowserCallHost` subscriptions; added pure-fs `readHeadSymbolicRefViaFs` in `gitHeadFs.ts` and wired `readHeadSymbolicRefViaFs` / `resolveGitDirViaFs` / `readRefShaViaFs` into `laneService.ts` and `gitOperationsService.ts`; and wired `fileService.releaseIdleCaches()` into `brainIdleMemory.ts`.

## Renderer interactive performance pass (2026-12-04)

Measured on the Mac Studio (Apple M4 Max, 14 cores, 36 GB, macOS 27.0, Node v26.3.0), comparing branch base `main` (`8abb6d5b7e`, right after PR #2988 and PR #2993) against `perf/perf-renderer-interactive` under identical uncontended conditions with `sync: off`, `NO_DEVTOOLS=1`, `no-github.cjs`, and `no-agents.cjs` loaded on the seeded 1,000-chat / 20-lane synthetic project (`make-synthetic-project.mts --chats 1000 --lanes 20 --big-turns 1000 --seed 1337`). Ceilings are unchanged.

### Live desktop UI (1,000-chat / 20-lane synthetic project)

| Metric | How | Before (`8abb6d5b7e`) | After (`perf/perf-renderer-interactive`) |
| --- | --- | ---: | ---: |
| DOM nodes (`/work` / `/lanes` / `/files`) | `route-sweep.mjs ... 8` | 14,957 / 15,669 / 15,049 | **1,741 / 2,379 / 1,812 (-85% to -88%)** |
| Idle `styleRecalcPerS` on non-CTO tabs (after visiting `/cto`) | `route-sweep.mjs ... 8` | 3.7–4.2 /s | **0 /s** (`0.1 /s` on `/lanes`) |
| Idle `taskMsPerS` (`/work` / `/files` / `/automations` / `/settings`) | same | 12.5 / 0.9 / 1.0 / 1.9 ms/s | **0.5 / 0.1 / 0.1 / 0.1 ms/s (-90% to -96%)** |
| Tab switches: warm median first frame / settled / worst long frame | `interaction.mjs tabs 4` | 29.1 / 71.1 / 61.9 ms | **27.4 / 54.5 / 0 ms (-23% settle, 0 long frames)** |
| `/work` warm tab switch (first / settled / long frame) | same | 113 / 113 / 62 ms | **45 / 45 / 0 ms (-60%, 0 long frames)** |
| `/lanes` / `/automations` / `/cto` warm settled | same | 148 / 29 / 32 ms | **55 / 19 / 25 ms (-63% / -34% / -22%)** |
| Chat switch: warm median first frame / settled | `interaction.mjs chats 4` | 31.5 / 33.5 ms | **24.5 / 28.8 ms (-22% / -14%)** |
| Chat switch React renders (6 switches: total / per switch / `SessionCard` wrapper) | `chat-switch-renders.mjs 6` | 9,874 / 1,646 / 3,500 | **5,980 / 997 / 120 (-39% total, -96.6% `SessionCard`)** |
| Typing (`typing.mjs 80`: slow events / avg processing) | `typing.mjs 80` | 104 / 1.2 ms | **66 / 0.9 ms (-37% slow events, -25% avg)** |
| Keystroke trace (`EventDispatch` / `FunctionCall` per key) | `keystroke-trace.mjs 40` | 5.61 / 2.46 ms/key | **4.06 / 1.33 ms/key (-28% / -46%)** |
| Renderer JS heap before / after GC | `cdp.mjs gc` | 193 / 185 MB | **150 / 150 MB (-43 / -35 MB)** |
| Renderer process RSS (10 s idle) | `process-cpu.mjs 10` | 536 MB | **167 MB (-369 MB, -69%)** |

### Browser mock & transcript pipeline

| Metric | How | Before (`8abb6d5b7e`) | After (`perf/perf-renderer-interactive`) |
| --- | --- | ---: | ---: |
| Composer typing renders (20 chars, median of 3 / per key) | `composer-typing-renders.mjs --chars 20` | 111 (5.5 / key) | **91 (4.5 / key; `ComposerAnchorMenu` 20→0, `ComposerDrafts` memoized)** |
| Live streaming (5,414 history + 400 @ 30/s): renderer CPU / task per event / frames >33 ms | `perf-chat-stream.mjs` | 28.2% / 6.30 ms / 1 | **24.6% / 5.58 ms / 0 (-13% CPU, -11% task/ev)** |
| Transcript resident-cap `below-cap` (`trimMsPerEvent` / `msPerEvent` / `worstStepMs`) | `chat-transcript.bench.mts` | 0.395 / 0.566 / 146.8 ms | **0.121 / 0.349 / 73.8 ms (3.3× faster trim, -50% worst step)** |
| Transcript resident-cap `at-byte-cap` (`trimMsPerEvent`) | same | 0.055 ms/ev | **0.039 ms/ev (-29%)** |

Key changes: shared `IntersectionObserver` viewport chunk virtualization (`SessionListVirtualizer.tsx`) + lazy view-mode list construction + empty-handoff `AnimatePresence` guard in `SessionListPane.tsx`; parked-surface guard + `MutationObserver` wake in `steppedLoopClock.ts` (eliminating 4/s idle style recalcs across all tabs after visiting `/cto`); parked-surface guards on `AgentChatMessageList.tsx` (`measureScrollContainerHeight`, `measureListRootBox`, `measureContentColumnWidth`, `ResizeObserver`s, `read*ChatRow*`) and zero-duplicate `borderBoxSize` measurement in `MeasuredEventRow`; `FilesTab.tsx` memoization; `AgentChatPane.tsx` / `ChatTerminalWatches.tsx` / `ChatGitToolbar.tsx` / `threadCommentsStore.ts` / `TerminalsPage.tsx` referential-equality guards on chat switch; `ComposerDrafts.tsx` decoupled from raw `draft` prop (`hasDraftText` / `getDraft` / `subscribeDraftChange` + `React.memo`) and closed `ComposerAnchorMenu` gating in `AgentChatComposer.tsx`; zero-allocation `estimateJsonUtf16Bytes` + trimmed-window byte-cache seeding in `chatHistoryWindow.ts`; `O(1)` pre-joined `settledHtml` in `CodeHighlighter.tsx`; fast recursive MDAST cloner + `createRemarkCachedParse` in `remarkCachedParse.ts` wired into `PrMarkdown.tsx` alongside lazy `<details>` mounting; `TerminalView.tsx` parked/unchanged `ResizeObserver` guard, rAF-coalesced `scheduleVisibleFrameRefresh`, and `O(N)` `splice` flood trimming; parked-surface-aware `ResizeObserver` replacing `automaticLayout: true` in `CodeViewer.tsx` and `MonacoDiffView.tsx` + 24 clean-model LRU cap in `monacoModelRegistry.ts`; parked-surface `useContainerWidth` + `ctoIdentity` equality guard in `CtoPage.tsx`; and account-owned SWR warm cache (`registerAccountOwnedCache`, `isReadStillOwned`) in `AutomationsWorkspace.tsx`.

## iOS, DAEX Cloud, and Hosted Web Client follow-up pass (2026-12-05)

Measured on the Mac Studio (Apple M4 Max, 14 cores, 36 GB, macOS 27.0, Node v26.3.0, Chrome 158) on branch `perf/perf-ios-cloud-web` (rebased onto `main` `cf8bfbda19`, head `497ab652af`). Ceilings are unchanged.

### Hosted web client (`bench-webclient.mjs --skip-chat --skip-build --runs 5`, loadavg 6.1–12.5)

| Metric | How | Baseline (prior) | After (`497ab652af`, median / min) | Ceiling |
| --- | --- | ---: | ---: | ---: |
| Entry graph (`index.html` + eager JS) | `check-webclient-entry.mjs` | 262.9 KB raw | **270.1 KB raw** (7 JS, 86.4 KB gzip) | 900 KB |
| Cold signed-out requests / transfer | `bench-webclient.mjs --skip-chat --runs 5` | — | **24 reqs / 890.6 KB** (554.5 KB JS, 91.5 KB CSS, 165.9 KB img) | 60 reqs / 2,000 KB |
| DOMContentLoaded / React mounted | same | — | **41.1 / 49.3 ms** (min 24.4 / 35.8 ms) | — |
| First contentful paint (FCP) | same | 48 ms (idle Mac) | **68 ms** (min 56 ms, under loadavg 6–12.5) | — |
| Sign-in card visible (`gateVisibleMs`) | same | 86.2 ms | **89.7 ms** (min **75.6 ms**) | 100 ms |
| Cold signed-out long tasks / JS heap | same | 0 ms / 2.9 MB | **0 ms / 2.9 MB** | 10 ms / 3.5 MB |

### Cloud / Directory / Web Client / Native iOS protocol reductions (verified by unit tests + iOS simulator)

| Surface | Metric | Before | After |
| --- | --- | ---: | ---: |
| Native iOS cold launch / foreground (`AccountService` + `AccountCloudStore` + `MachineFleet`) | Worker HTTP calls | 3 serial/parallel calls (`/account/machines` + `/cloud/account` + `/cloud/instances`) | **1 conditional `GET /cloud/bootstrap`** (`If-None-Match` → `304`, `404` fallback to 3 routes, 2 s foreground debounce, 10 s bootstrap instance reuse) |
| Native iOS live Cloud iPhone sheet (`CloudPhoneSheet`) | Worker HTTP calls per 30 s tick | 3 calls (`accountStore.refresh`) | **1 conditional `GET /cloud/account`** (`If-None-Match` → `304`) |
| Native iOS + Hosted Web Client + Desktop Directory/Attention pollers | Unchanged poll payloads | Full JSON on every poll | **JWT-`sub`-scoped LRU `If-None-Match` → `304 Not Modified`** (`/account/machines`, `/cloud/account`, `/cloud/projects/overview`, `/cloud/bootstrap`, `/attention/account/snapshot`) |
| Native iOS + Hosted Web Client live remote chat open | Remote RPCs on cold open | 4–5 RPCs (`history`, `summary`, `aiStatus`, `projectConfig`, `slashCommands`) | **1 RPC (`chat.openBundle`)** on awake live brains; sibling cache readers await in-flight `openBundle` (`registerPending*Seed`); **0 wakes** on resting DAEX Cloud lanes |
| Native iOS test suite (`xcodebuild test`, iPhone 17 simulator, `-parallel-testing-enabled NO`) | Targeted suites (`CloudAccountRequestTests`, `SyncRecoveryPolicyTests`, `ProviderAccountsMachineTests`, `SyncAccountConnectRecoveryTests`) | — | **190/190 passed**, app launches cleanly on iPhone 17 simulator |

Key changes: adopted PR #2993's `GET /cloud/bootstrap` (with `404` fallback) and JWT-`sub`-scoped bounded LRU `ETag`/`If-None-Match` → `304` caching (with pre-await snapshot capture and sign-out/switch eviction) across native iOS (`AccountDirectory.swift`, `CloudServerClient.swift`, `AccountService.swift`, `AccountCloudStore.swift`, `SyncService+Cloud.swift`, `MachineFleet.swift`, `CloudPhoneSheet.swift`), desktop shared clients (`accountDirectory.ts`, `cloudApiClient.ts`, `useCloudMachines.ts`), and hosted web client (`webclient/account/client.ts`, `cloudApi.ts`, `adapter/cloud.ts`, `adapter/attention.ts`); implemented `chat.openBundle` in native iOS (`SyncService.swift`, `WorkSessionDestinationView`, `WorkChatSessionView`, `WorkComposerTypedTriggers`) and hosted web client (`adapter/agentChat.ts`) with legacy-brain missing-action caching and strict resting-cloud no-wake guards plus resting-cloud auth reset; eliminated duplicate cold-open remote RPCs via pending `openBundle` seed coordination in `remoteChatOpenBundle.ts` + `aiDiscoveryCache.ts`/`projectConfigCache.ts`/`agentChatSlashCommandsCache.ts`; and eliminated cold signed-out IndexedDB write waterfalls on the hosted web client (`IndexedDbStorage` singleton, coalesced `sessionStore.load()`, read-only pre-checks in `ensureTrustReset`/`pruneMachineCatalogs`/`pruneAccountOwnedEnvironments`, and parallel `WebSignInGate` preload).

## DAEX Cloud lifecycle, providers, backups & tunnel-relay performance pass (2026-12-05)

Measured on macOS (`perf/perf-cloud-lifecycle` vs base `cf8bfbda19`) with the deterministic Worker/brain benchmark (`scripts/perf/service/cloud-lifecycle.bench.mts`, real `apps/account-directory/migrations/*.sql` in `node:sqlite`, simulated RTTs: D1=10 ms/round-trip, R2=15 ms/op, provider=40 ms/op), plus unit/workerd tests (`apps/tunnel-relay`) and live throwaway DAEX Cloud Linux baseline trace (cold create 33.64 s, sleep 14.13 s). Zero increase in Cloudflare D1/R2/DO/Worker ops; ceilings are unchanged.

| Metric | How | Before (`cf8bfbda19`) | After (`perf/perf-cloud-lifecycle`) | Cloudflare Ops Delta |
| --- | --- | ---: | ---: | --- |
| Linux computer create (`POST /cloud/computers`) | `cloud-lifecycle.bench.mts` | 289.0 ms | **218.1 ms (-24.5%)** | D1 RT `14 → 11` (-21%), stmts `22 → 19` |
| Cold cloud boot post-approval sign-in wait (`waitSignedIn`) | `cloud-lifecycle.bench.mts` | 5,000 ms dead sleep | **0 ms (-5,000 ms / boot)** | 0 extra calls |
| Fork capsule 8-part upload + commit / commit / readPart | `cloud-lifecycle.bench.mts` | 1,094.4 / 222.7 / 41.0 ms | **815.5 (-25%) / 91.8 (-59%) / 27.7 ms (-32%)** | D1 RT `59 → 58`, R2 `18 → 18` |
| Lane backup server 4-part commit / commit / readPart | `cloud-lifecycle.bench.mts` | 493.9 / 182.3 / 42.2 ms | **284.6 (-42%) / 59.5 (-67%) / 27.6 ms (-35%)** | D1 RT `34 → 33`, R2 `10 → 10` |
| Brain lane backup upload (8 parts, bounded 4-way) | `cloud-lifecycle.bench.mts` | 257.1 ms | **94.4 ms (-63.3% / 2.7×)** | R2 PUTs `8 → 8` |
| Brain rest-save chat uploader (50 unchanged + 1 dirty) | `cloud-lifecycle.bench.mts` | 436.0 ms | **60.9 ms (-86.0% / 7.2×)** | R2 PUTs `1 → 1` |
| Server rest-save PUTs (chat + session + git summary) | `cloud-lifecycle.bench.mts` | 420.5 ms | **318.8 ms (-24.2%)** | D1 RT `24 → 23`, R2 `2 → 2` |
| Cloud minute cron tick (idle account baseline) | `cloud-lifecycle.bench.mts` | 1,020.9 ms | **921.6 ms (-9.7%)** | D1 RT `77 → 77` |
| Cloud iPhone context (`GET /cloud/phone`) | `cloud-lifecycle.bench.mts` | 223.4 ms | **130.4 ms (-41.6%)** | D1 RT `10 → 5` (-50%), stmts `10 → 8` |
| Cloud iPhone start on NoMac (`POST /cloud/phone`) | `cloud-lifecycle.bench.mts` | 382.0 ms | **266.6 ms (-30.2%)** | D1 RT `18 → 10` (-44%), stmts `20 → 16` |
| Tunnel-relay `verifySignedQuery` (200 pipe opens, cached HMAC key) | `cloud-lifecycle.bench.mts` | 6.0 ms | **5.6 ms** (cached `CryptoKey`) | 0 extra ops |
| Tunnel-relay DO warm connects (`storage.getAlarm()` reads / 5 connects) | `apps/tunnel-relay/test/relay.test.ts` | 5 reads | **1 read (-80%)** | Strictly fewer DO reads |
| Tunnel-relay wake-to-connect handoff (`?ready=2&waitMs=25000`) | `relay.workerd.test.ts` + desktop `connectWokenMachine` | 1.5 s polling loop (10–30 Worker/DO calls over 15–45 s wake + up to 1.5 s tail wait) | **1 hibernatable WS + instant push on host connect (~0 ms tail delay)** | 6–15× fewer Worker/DO requests during wake |

Key changes: batched/overlapped D1 and R2 paths across `credits.ts`, `routes.ts`, `idleCleanup.ts`, `macDrives.ts`, `macProvider.ts` (per-account serial, cross-account 4-way), `launches.ts`, `chatMessages.ts` (concurrency-2 attachment copy + stream cancel), `forkCapsules.ts`, `laneBackups.ts`, `chats.ts` (budget-aware batching), `sessionCopies.ts`, `gitSummaries.ts`, `moves.ts`, `cron.ts` (bounded concurrency + memoized `computersInJobs`), `storageSweeps.ts`, `phones.ts`, `phoneNomac.ts`, `phoneRevyl.ts`, and `phoneViewerPage.ts` (250 ms post-non-host ICE settle); shared `runWithConcurrency` + `cachedHmacSha256Key`; eliminated 2–5 s post-approval sleep and overlapped `afterJoin` with clone in `cloudBootLaunch.ts`; bounded concurrency + mtime pre-stat skipping in `cloudLaneBackup.ts`, `cloudChatRestore.ts`, `cloudRestSave.ts`, `cloudChatUploader.ts`, and `cloudSleep.ts`; reduced startup forks/redundant version probes in `ade-entrypoint.sh` and Mac `supervise.sh`/`update.sh`; cached HMAC keys in `relayShared.ts`, batched `storage.get`/`put` in `mcpAccountObject.ts`, race-safe cached DO alarm reads and hibernatable `?ready=2&waitMs=<ms>` wake-handoff in `tunnelDo.ts` wired into desktop `syncRuntimeTransport.ts` / `pairedRuntimeBootstrap.ts` / `remoteConnectionPool.ts` / `remoteConnectionService.ts`.

## Tools & streaming performance pass (2026-12-05)

Measured on the Mac Studio (Apple M4 Max, 14 cores, 36 GB, macOS 27.0, Node v26.3.0), comparing branch base `main` (`cf8bfbda19`) against `perf/perf-tools-streaming` under identical isolated conditions (`no-github.cjs` and `no-agents.cjs`). Ceilings are unchanged.

### PTY, Built-in Browser, Simulators & App Control (`scripts/perf/service/`)

| Metric | How | Before (`cf8bfbda19`) | After (`perf/perf-tools-streaming`) |
| --- | --- | ---: | ---: |
| `SupervisedPtyHost` 4 MB build flood: IPC chunks / wall time | `pty-streaming.bench.mts` | 4,652 chunks / 146.42 ms | **129 chunks (-97.2%, 36× fewer) / 143.14 ms** |
| `SupervisedPtyHost` interactive single-keystroke echo (p50 / p95) | same | 0.38 / 0.75 ms | **0.41 / 0.77 ms** (0 ms added echo delay) |
| `derivePreviewFromChunk` 4 MB ANSI flood | same | 106.73 ms | **29.92 ms (3.6× faster, -72.0%)** |
| `detectDevServersInChunk` + OSC 133 scan (4 MB flood) | same | 10.37 ms | **0.44 ms (23.6× faster, -95.8%)** |
| Static built-in browser preview stream (12 FPS × 3 s): emitted frames / payload | `browser-simulator-hotpaths.bench.mts` | 18 frames / 844.2 KB | **1 frame / 46.9 KB (-94.4%)** |
| `AGENT_DOM_COLLECTOR_FUNCTION` `readyState` (200 calls): time / DOM queries | same | 21.72 ms / 600 queries | **0.02 ms / 0 queries (~1,086× faster)** |
| `splitAppleStreamRecords` (30,000 frames) | same | 13.77 ms | **12.54 ms (-8.9%)** |
| `AdeStartedEmulators.owns()` (500 lookups) | same | 6.59 ms | **1.85 ms (3.6× faster, -71.9%)** |
| Apple stream relay pacing (`1 Mb/s 40 ms` / `5 Mb/s 20 ms` / Wi-Fi stall, 8 s) | `apple-stream-pacing.bench.mts` | — | **p50 51 / 30 / 9 ms; 60.3 / 60.8 fps; 0 undecodable** |

### Remote cross-machine PTY streaming across simulated WAN RTT (`scripts/perf/net/tools-streaming-rtt.bench.mts`)

Isolated `sync: on` host brain (`measure-brain.mjs`, `no-github.cjs`, `no-agents.cjs`, `guard-sync-port.cjs`) through `slow-proxy.mjs` across `0 / 40 / 120 / 220 ms` RTT (2 MB remote PTY flood + concurrent `session.get` RPC + 12-sample interactive keystroke echo):

| Profile | Metric | Before (`cf8bfbda19`) | After (`perf/perf-tools-streaming`) |
| --- | --- | ---: | ---: |
| `local0` (0 ms RTT) | Interactive keystroke echo p50 | 11.8 ms | **1.8 ms (-84.7%, -10.0 ms)** |
| `lan40` (40 ms RTT) | Interactive keystroke echo p50 | 55.4 ms | **44.9 ms (-19.0%, -10.5 ms)** |
| `relay120` (120 ms RTT) | Interactive keystroke echo p50 | 134.9 ms | **126.0 ms (-8.9 ms)** |
| `relay120` (120 ms RTT) | 2 MB flood wall / concurrent `session.get` RPC p50 | 287 ms / 162.8 ms | **262 ms (-8.7%) / 132.8 ms (-18.4%)** |
| `cloud220` (220 ms RTT) | Interactive keystroke echo p50 | 234.6 ms | **226.6 ms (-8.0 ms)** |

Key changes: leading-edge interactive flush + bounded burst coalescing (`6 ms` / `32 KiB`) in `ptyHostWorker.ts` and `ptyService.ts` (preserving `writeTerminal`'s 8 ms batch contract and all 13 CLI provider turn-state / OSC 7501 signals); fast-ignore SGR and backwards-scan multi-line plain/SGR bursts in `terminalPreview.ts`; fast pre-checks in `terminalSessionSignals.ts`, `devServerRegistry.ts`, and `ptyService.ts` OSC title extraction; allocation-free `visiblePlainScreenText` (`line.translateToString(true)`) across all 5 screen readers; async coalesced `writeTerminalSnapshotAsync` and in-memory `previewTerminal` fast-path; O(1) running char counter in `terminalWatchService.ts`; `pendingTerminalSnapshots` guard in `syncTerminalStreams.ts`; `ptyDataFilter` push filtering wired into `localRuntimeConnectionPool.ts` + `runtimeBridge.ts` + `ptyDataSubscriptions.ts`; leading-edge keystroke flush, `PARKED_WEBGL_RELEASE_MS` (30 s) WebGL release/reclaim, and removal of redundant `forcePtyResize` storms in `TerminalView.tsx`; frame dedup in `builtInBrowserPreviewStream.ts` and suppression of local IPC broadcast when only `"remote"` watches in `builtInBrowserTabCapabilities.ts`; `preload.ts` keeping `builtInBrowserStatusCache` warm on `preview-frame`; `readyState` fast-path + cached sort rects in `agentObservation.ts`; grace-only background throttling and rAF-coalesced inspect overlay in `builtInBrowserService.ts`; parked-surface gating on `useNativeBrowserViewBounds.ts`, `RemoteBrowserTabs.tsx`, `AppleDevicePane.tsx`, `AndroidDevicePane.tsx`, `Device3DView.tsx`, `useAppControlLiveFrame.ts`, and `ChatAppControlPanel.tsx`; async `pruneReceivedFilesAsync` in `remoteBrowserReceivedFiles.ts`; coalesced upstream `{ t: "ack", n }` frames in `h264StreamPlayer.ts`; O(1) cursor queue in `appleStreamPacing.ts` and single-`DataView` zero-copy framing in `appleStreamRelay.ts`; frozen-object WeakMap ETag caching in `conditionalActionResult.ts` + `appControlLaneController.ts`; stat-memoized `AdeStartedEmulators.load()` in `androidEmulatorProcess.ts`; async `deliverShot` in `captureHelper.ts`; and `execFileOffThread` Windows parity in `androidSdk.ts`, `androidDemoRecording.ts`, and `proofPlayableVideo.ts`.
