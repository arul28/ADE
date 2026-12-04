# Changelog

All notable changes to DAEX (formerly ADE) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.138] - 2026-12-04

ADE is now DAEX. Existing projects, chats and the `ade` command keep working.

### Desktop and web

- DAEX name, icon and `daex` command (#2680); site links on daex.dev (#2956).
- DAEX Scouts: permanent helpers on every computer, the web and iPhone; each project's CTO is one (#2901).
- DAEX Cloud: Macs, the ad price and new credits, DAEX Free Models, an iPhone Duo on the cloud iPhone (#2702, #2926, #2804, #2910).
- Connected apps with read, write and delete approvals, for all projects and computers (#2879, #2940).
- Chat: backup models, model switches that keep the conversation, image annotator, newer-model suggestion, another lane's PR beside the chat (#2803, #2872, #2864, #2689, #2896).
- Providers: all 13 at their newest versions, with accounts and the computers they are on, and Copilot's Auto and model groups (#2713, #2830, #2968, #2897, #2949).
- Quick prompt, chats and alerts in the MacBook notch, one page per setting, account-wide spend cap, sign out and wipe another computer (#2883, #2886, #2975, #2957, #2808, #2788).
- Faster project switches, renamed repositories and folders keep their lanes and chats, browser and cloud wake fixes (#2715, #2939, #2947, #2863, #2944, #2859).
- Saved items and Apple Passwords in secret and sign-in cards; agents know DAEX Cloud runs Windows; screens reconnect by themselves and share one set of controls; faster settings sync; a faster web client; scout fixes (#2953, #2961, #2955, #2967, #2973, #2974, #2964, #2958, #2969, #2965).
- Project rename and move, `daex/` branches, a new Usage menu, pinned chats first, low-memory warnings, notification and markdown image fixes (#2761, #2760, #2980, #2631, #2861, #2981, #2987).
- SDK: bring your own ChatGPT or Cursor plan (#2773).

### iOS

- Scouts tab, connected apps, lane sharing, spend caps, comments on part of a reply, dev servers at phone size, answers for sleeping cloud chats, awake cloud lanes (#2901, #2887, #2798, #2808, #2665, #2963, #2983).

## [1.2.137] - 2026-11-26

### Desktop and web

- CTO: every open PR on the repository and other machines' chats, linked work closes itself, calmer Learned rows (#2652).
- Settings › Machines lists ADE Cloud; sizes say "Uses no credits" (#2651).
- Machines stay online through a hung drive; a quieter Machines menu (#2641).
- Sign-up sends Clerk legal acceptance, so new accounts complete (#2654).
- `ade issue list` without flags works; an unscoped list skips a tracker with nothing set up; the Jev bonus answers a refused request as 400 (#2655).

### iOS

- Project logos with a Windows computer; no orphaned sessions for deleted lanes (#2642).
- Sign-up sends legal acceptance (#2654).

## [1.2.136] - 2026-11-26

### Desktop and web

- CTO: learns rules and skills with a Learned row and Undo, stuck-child nudges and "Waiting on you", routine checks, inline child proof, notes archive, reactions as feedback (#2523, #2499, #2496, #2522, #2521, #2520, #2524).
- Chat: child chats report back in full and survive restarts; @ mention Linear and GitHub people; prompt history, solid bubbles (#2519, #2619, #2597).
- Settings: Deleted & Archived and Disk space pages, lane restore brings chats back, Xcode and simulators per Mac, Needs attention ignore/hide (#2638, #2623, #2621).
- ADE Cloud: launch pricing, sleeping-chat settings and @ menu, truthful screens, no wake on project open, per-account caches, real-bill free-use cap, many sleep/wake fixes (#2563, #2554, #2643, #2614, #2617, #2607, #2640, #2610, #2615, #2644, #2594, #2613, #2645).
- Plain-sentence errors everywhere; Integrations and Connections clarity; per-machine Stable/Beta (#2648, #2647, #2595, #2646, #2620, #2593).

### iOS

- Comments wake a sleeping cloud chat, @ menu while it sleeps, size-request answers, saved composer settings (#2649, #2636, #2554, #2650).

## [1.2.135] - 2026-11-25

### Desktop and web

- ADE Cloud credits: one balance on every plan, the iPhone draws only from credits, old iPhone-minutes billing removed, "When credits run out" with Keep going / Pause in the top card, notices inside the hero (#2494, #2488, #2505, #2503, #2501).
- Automations: one draft per repository, steps gated on the rule's computer, notifications that open the run (#2504).
- CTO: react or no reply, background helpers, unfolded tail kept on a fresh thread and a model switch (#2492, #2493).
- Privacy policy lists all collected data; sign-in agree line (#2498). Website: shorter cloud banner (#2497).
- Sponsored cards (testers only): Gravity's renderer, three formats, US on by default with a notice (#2495, #2490, #2506).
- Mac window buttons centred at every zoom (#2491). Windows and Linux: agents can't stop the brain they run in (#2502).

### iOS

- Credits balance and "When credits run out", automation run links, CTO reactions (#2503, #2488, #2504, #2492).

## [1.2.134] - 2026-11-24

### Desktop and web

- ADE MCP Events: outside agents get chat and PR events by poll or signed webhook; full-access apps answer cards and use secrets; `ade secrets copy`, `ade providers status` (#2486).
- ADE Cloud sponsored cards: the UK and Australia, a wider card, a no asked again after two weeks, clearer plan lists (#2487, #2485, #2484, #2477).
- PRs: one Resolve conflicts action, cancelled checks ignored, backoff for failing reads, files paged at 30 (#2479, #2472, #2469, #2459).
- Chats: Codex app-server restart, ACP session hand-over, Antigravity 404 resume and sign-in names, no split characters (#2471, #2476, #2470, #2460, #2463).
- Fixes: half-synced projects open, half-done branch renames finish, reused-pid locks, Resume only for tracked CLIs, time-zone changes, sync addresses, github.com token, atomic saves, tokens out of logs, icon links, Jira cache, web tools pane (#2481, #2462, #2465, #2467, #2466, #2461, #2457, #2458, #2464, #2474, #2473, #2482, #2454).
- Windows: brain freeze on network adapters, paired-file permissions, paired-store EPERM (#2456, #2483, #2481). Linux: Keep Awake on GNOME, AppImage update (#2453).

### iOS

- Restored queued messages, update cover, queued chip, ADE Cloud tracking choice and limit card, cloud iPhone launch waits for the screen (#2483, #2481, #2452, #2468).

## [1.2.133] - 2026-11-23

### Desktop and web

- ADE Cloud Pricing v2: unlimited Small computers, computers per plan, no GB; computer-limit card with three ways to make room (#2446, #2450).
- Free models with no paid plan, account or key (#2436).
- ADE Cloud: move a lane to your computer; typing never wakes a sleeping computer; deleted-computer lanes look asleep; account views in the CLI (#2441, #2438, #2435, #2447, #2434).
- Lanes Computer filter; feature tips wait for idle agents; quick replies show at once; draft edits survive Quit; Claude pass ends only on refusal (#2432, #2443, #2428, #2442, #2445).
- Windows update failures name their blocker; screen driver skips Input Monitoring at start; phone and Mac agree after a project switch (#2439, #2444, #2429).

### iOS

- Asleep cloud chat sends, new cloud chat launch page, wake warning, unfolded Duo lane cards, computer-limit sheet (#2440, #2430, #2445, #2448, #2450).

## [1.2.132] - 2026-11-19

### Desktop and web

- ADE Cloud iPhone: minutes, idle stop and Keep on in the pane and top bar; chat start/stop notices; older machines say to update; faster agent path (#2426).
- ADE Cloud: server-side move, free and copy with no machine of your own; kept lanes open their own page; agents never make a computer alone (#2400, #2401, #2404, #2405, #2407, #2413, #2424).
- Brain no longer freezes on many lanes; CLI messages no longer stuck; new chats keep the screen; remote Windows update can't hang (#2421, #2423, #2425, #2394).
- Sentry and ADE Web fixes (#2402, #2412, #2414, #2415, #2417, #2418, #2419).

### iOS

- Pull to list cloud computers made elsewhere; kept cloud lanes; main-thread fixes (#2407, #2410, #2422).

## [1.2.131] - 2026-11-18

### Desktop and web

- Update gate: ADE can ask a build that is too old to update before it keeps working, on every surface (#2381).
- Delete account in Settings › Account (#2381).
- ADE Cloud: approval cards for deletes and resizes in full-auto chats, drafts list models and branches, launches no longer need the tab's computer online (#2388, #2389, #2395).
- Sends to a just-slept cloud computer go to the queue; slow-link typing and macOS redraw improvements; Sentry fixes (#2364, #2369, #2373, #2329, #2331, #2374, #2377, #2378).

### iOS

- ADE Cloud managed fully from the phone with no computer connected; Hub composer cloud lanes; delete and sleep fixes (#2379, #2385, #2387, #2390, #2393, #2396, #2398, #2399).

## [1.2.130] - 2026-11-18

### Desktop and web

- ADE Cloud is one machine for every account: cloud lanes on their own computer, launches from web, phone and CLI, plans Free to Max, idle cleanup, and a redesigned ADE Cloud page (#2332, #2319, #2139, #2135, #2173, #2201, #2255, #2314, #2234, #2241, #2177, #2164, #2230).
- Save at rest: each lane's work is saved before its computer rests, and cleanups never wake a computer (#2340, #2343).
- One project tab shows every computer's work, and any computer uses any other's screens, App Control and builds (#2205, #2247, #2238, #2252, #2257, #2258).
- Passwords (#2237, #2259); a CTO that remembers (#2295, #2301); automation rules follow the account (#2161); lane sharing with the real chat (#2236, #2220, #2165).
- Provider sign-in once per account (#2171, #2172, #2341); Antigravity on `agy` (#2195); GPT-6.2 and Claude Fable 5.2 (#2335, #2148); Cursor /compact (#2130).
- Phones and ADE Web update other machines (#2330); ADE Web sign-in, chat links and Connections (#2313, #2231, #2167, #2242).
- Faster start and quieter idle (#2302, #2309, #2327); slow-link and brain-crash resilience (#2325, #2224, #2184, #2212).
- Fixes: Sentry and PostHog issues (#2154, #2176, #2342, #2343, #2240), pre-launch hardening (#2338, #2180), cloud launch and delete states (#2320, #2322, #2294, #2345), deleted project folders (#2348), Cloud images and lane lists (#2349), cloud lane relaunch, free and delete, queued message files, lane chats on a new computer, and one chat's error on another (#2351, #2354, #2355, #2356, #2357, #2358); pairing, Manage lane, terminal previews, transcript reports and cloud resize fixes (#2344, #2334, #2228, #2288, #2179, #2296, #2291, #2293, #2251, #2209, #2312), Windows and Linux fixes (#2206, #2278, #2150).
- CI, test and release tooling (#2244, #2282, #2285, #2289, #2311, #2315, #2318).

### iOS

- The Hub and project flows come from the account; CLI sessions on any computer; Duo layout fixes (#2202, #2204, #2210, #2225, #2245, #2168, #2175).
- ADE Cloud on the iPhone: cloud chats with images, sends to a sleeping lane, lane computer management and delete (#2353).
- The CLI message box stays fast while the CLI prints (#2326).

### Linux

- ADE desktop app for Linux with AppImage and .deb releases (#2137, #2150).

### Models

- Claude Fable 5.2 leads the Claude list (Medium effort by default, $8 / $40 per million tokens); Fable 5.1 moves below Haiku 5.5. Claude Agent SDK 0.3.321 (Claude Code 2.1.321), the first to know Fable 5.2.
- Requests from the CLI, MCP and agents name a model by its full name (`claude-fable-5-2` or `anthropic/claude-fable-5-2`). Short names such as `opus` or `fable` are refused with the full name to use; saved chats and settings keep working.

### SDK 0.7

- `@ade-dev/sdk` and `@ade-dev/chat-ui` are 0.7.0, with provider accounts and API credentials, isolated logins, queued messages, usage-limit events, and the single-turn `client.run()` helper.
- **Breaking:** `useMachineLogin` now defaults to `false`. Set it to `true` to reuse the host machine's Claude or Codex login.

## [1.2.129] - 2026-11-08

### Desktop and web

- Android Development on macOS, Windows and Linux: per-lane emulators, guided SDK setup, recording, Inspect, fold, Compose previews, remote viewers and `ade android` (#2045, #2069, #2072, #2073, #2098, #2107).
- ADE Cloud machines: one click from the picker, provider sign-ins, ready machines, sleep, spending cap, copy and move (#2050, #2054, #2055, #2056, #2065, #2071, #2078, #2093, #2101, #2102, #2103, #2104, #2105, #2108).
- One Integrations page with connect cards and an MCP catalogue (#2048, #2059); Settings › Keyboard and Quick slots (#2041); Recently deleted chats (#2064); sign in from the chat (#2080, #2084); comments on images and videos (#2036).
- Agents form a mesh with subagents by default (#2043); links open on the right machine and proof review over MCP (#2037); branch names and lane cleanup you choose, true Storage numbers (#2085); onboarding agent rail (#2044); What's new refresh (#2060).
- Fixes: open Sentry and PostHog issues (#2090), review of recent merges and six T3 Code bugs (#2111), Android-lane bug ledger (#2063), ADE bug ledger (#2058), Needs attention (#2112), GitHub publishing (#2097), PR cards (#2088), attachments across machines (#2042), launch failures and queued messages (#2062, #2076), calls across sleep (#2068), sync takeover (#2075), web crash handling (#2082, #2086), Worker hardening (#2053), relay and provider failures (#2087).
- Analytics, logging and CI work (#2040, #2046, #2051, #2066, #2067, #2070, #2077, #2089, #2100, #2106).

### iOS

- Full-screen live streams, Turn, posture-aware Inspect and Duo fold mirroring (#2039); Settings matches desktop and the Hub's top row sits beside the clock (#2096); model tags and the `@` menu (#2092); Duo recording fixes (#2079, #2081).

### Windows

- Agents use apps on the main screen without taking focus (#2061); brain freezes on secrets reads and `taskkill` (#2074).

## [1.2.128] - 2026-11-03

### Desktop and web

- Run commands and simulators on your other machines from one chat, with work copies, machine load and a "New work" preference; about 25 duplicate CLI spellings removed (#1999).
- Every harness runs on your existing sign-ins; Copilot, Pi and Kimi are custom harnesses; redesigned Custom editor; Droid 1.0 and CLIProxyAPI 8 (#2009).
- Run a shell code block from a reply in a new terminal and send its output to the agent (#2027).
- One restart dialog, per-track updates for every machine, Sentry beta gate, Settings opens on General (#1997); startup recovery with Go back, database copies, beta notes, old-database launch check (#2002).
- Proof demo videos and `gh` PR text repair (#1996); Focus on by default and chat counts (#1998); settling keeps background work (#1993); subagent approvals stay in the parent chat, plus agent-launch fixes (#2028).
- Performance: streaming (#2003), chat switching and typing (#1985), git process counts (#1977, #1978, #1987, #1989), idle brain (#1981), CTO chat actions (#1980), PR refresh (#1982), slow-link phone connect (#1976, #1986), Windows project open and dev-server scans (#1983, #2026).
- Fixes: 16 bugs T3 Code also fixed (#2021), Versic ledger bugs (#2024), Sentry noise, Windows new databases and iPhone freezes (#2019), browser tabs across agents (#2025), account-wide usage (#2015), Copilot SDK 1.0.28 (#1991), remote bulk lane actions (#2014), Apple runtimes (#2016), gh keychain helpers (#2018), Windows lanes and Test connection (#2017), PowerShell flash (#1995), resting chats waking (#1994), Tailscale warning (#2030), token refresh (#2035).
- Analytics, web and beta-timer work (#1973, #2000, #2010, #2011, #2012, #2013, #2020, #2022).

### iOS

- ADE Beta app beside the normal app (#2008); Beta chip (#2002); account switcher in Chat Info (#2004); scrolling menus, lighter Duo, 3D activity skyline (#2006); one permission dropdown (#2032).

## [1.2.127] - 2026-10-30

### Desktop and web

- Beta update track built from `main` every few hours; stable promotes a beta (#1971).
- Tailscale HTTPS route, Settings › Account › Connections setup and a per-computer ADE Relay switch (#1964).
- Branded Integrations pages for GitHub, Linear and Jira, with narrow-window fixes (#1967, #1968).
- ADE MCP works as one account server with a setup page that names the failure (#1970); background jobs no longer start user MCP servers on six providers (#1972); Account banner GPU fix (#1969).
- Removed ADE Code (`ade code`) and project notes (`ade notes`) (#1974, #1965).

## [1.2.126] - 2026-10-29

### Desktop and web

- One way to start a lane (new or existing branch, from the default, primary or a chosen branch), lane defaults per account, no child lanes (#1962).
- ADE MCP is one server per account with MCP Apps views and answer cards; MCP import finds provider-configured servers (#1945, #1950).
- Provider pages show a branded banner, 30-day usage and the initial context window; new What's new page and tips (#1960, #1963, #1957).
- Live effort changes for running Claude turns (#1946); liquid glass boot logo (#1952); update install from the native menu (#1943).
- One failure template for notices (#1951); menus and hover cards stay on screen (#1959); 60 fps What's new videos (#1954); agent skill and prompt fixes (#1958); slow sync spawn logging in the brain (#1961).
- Fixes for the long-chat blank gap, agent CLI brain connection, coordinator Needs you, app/brain drift and web app parity (#1955, #1956, #1949, #1953, #1947).

### iOS

- Compact iPhone Duo front-screen header and no keyboard layout loops (#1948), new lane choices (#1962) and the running-effort chip (#1946), in TestFlight build 118.

## [1.2.125] - 2026-10-27

### Desktop and web

- The desktop app takes clicks again: in 1.2.124 the window's title-bar drag area covered the whole window under Electron 44 (#1942).
- A remote update of a Mac whose ADE app is closed opens the app to install it, instead of switching the brain to a runtime macOS had not given folder permissions; a project folder the brain can't read now fails only that project (#1942).
- What's new lists a repeated release note once (#1942).
- Carries all of 1.2.124 below, which most computers could not use.

## [1.2.124] - 2026-10-27

### Desktop and web

- What's new after each update: the newest features, then the release notes (#1939).
- Much faster long chats, project switching, launch, phone connects and lane refreshes (#1931, #1932, #1933, #1934, #1937).
- Linux lane screens on Ubuntu, Debian, Fedora and Arch, x64 and arm64 (#1927, #1935); PR filters by label, author and assignee, a code/tests/docs size split and fewer GitHub requests (#1921).
- Terminal watch, default shell choice, browser certificate trust and dev-server stop (#1912); settings chips (#1910); company proxy and system CA trust on Electron 44, macOS 13+ (#1905).
- GPT-6.1 Terra and Sol (#1920); Claude Code 2.1.310, Codex 0.164.0, Cursor SDK 1.0.40 (#1649, #1650, #1578).
- Fixes across accounts, remote machines, git, the window, chat and automations (#1899, #1901, #1902, #1903, #1904, #1906, #1909, #1914, #1915, #1916, #1918, #1923, #1926).

### iOS

- PR reactions, comment edits, live checks, closing browser tabs and chat link menus (#1924), in TestFlight build 117.

### Windows

- Agent commands can use cmd switches; the sandbox never opens network paths (#1917).

## [1.2.123] - 2026-10-25

### Desktop and web

- A chat that already ran always shows its model; windows recover a lost project id; Windows out-of-memory fix; fewer false error reports (#1894).
- The model hint no longer suggests weaker models from habit alone (#1895).
- No Fast button in the prompt box until Fast mode is on; FAST chips open a Settings dialog (#1896).

### iOS

- Explained sign-in refusals no longer create error reports (#1894), in a new TestFlight build.

## [1.2.122] - 2026-10-24

### Desktop and web

- Side chats with `/side`; Kimi 2.3 and Pi 1.4 with fork and MCP; MCP secrets off the command line (#1890).
- Subagent chats move into their parent's actions pane; other-machine clone rows fixed (#1891).
- Fast mode is an account permission, off by default (#1884).
- App Control relaunches reuse one shell (#1892).
- New installs open on a wallpaper sized for their screen (#1888).
- Moving a large project no longer times out on the size check (#1893).
- `ade apple` simulator tool fixes (#1889); shorter README (#1886).

### iOS

- Settled-chat, tab bar and normal-iPhone layout fixes; subagents in the actions pane (#1889, #1891), in a new TestFlight build.

## [1.2.121] - 2026-10-23

### Desktop and web

- Agents message you on every device with `ade notify`; desktop notifications; mutes apply everywhere (#1880).
- `ade usage limits` and a read-only MCP `usage_limits` tool; accounts show as email and id (#1881).
- Chats take less space; Storage & cleanup lists chats from deleted lanes (#1882).
- Plain background on new installs; Halftone and scanline fixes (#1883).
- New link preview image and video, reorganized README (#1885).

### iOS

- One modern layout on iPhone Duo, iPad and iPhone: hinge panes, edge-bar tabs, PR view from desktop, rebuilt Files (#1887), in a new TestFlight build.

## [1.2.120] - 2026-10-23

### Desktop and web

- Polls stop dialing unreachable machines; SSH sign-in refusals stop retries (#1875).
- Sync status and Activity reads have one capped deadline; presence backs off on bad networks (#1876).
- No false crash reports at quit or shutdown; no "database is locked" on project open; private brain starts at once (#1878).
- No-project windows: strict path checks, personal chat images, no project terminals, keep-awake (#1879).
- Relay Workers retry through Cloudflare D1 and Durable Object outages (#1873).
- Fewer expected states reported to Sentry, and small Sentry-found bug fixes (#1874).

### iOS

- No main-thread hangs and readable Sentry reports (#1877), in a new TestFlight build.

## [1.2.119] - 2026-10-23

### Desktop and web

- Smart balance spreads new chats by weekly room left and current load (#1870).
- SDK MCP tokens refresh in long chats; per-server tool filters; background-agent recovery; agents answer subagent questions (#1871).
- iPhone Duo inner-screen snapshots, extra lane devices, tall/wide naming, render proof location (#1872).

### iOS

- Pending-settings chip in the composer and updated smart balance copy (#1870, #1871), in a new TestFlight build.

## [1.2.118] - 2026-10-22

### Desktop and web

- Agent taps land on turned simulator screens (iPhone Duo inner display, landscape iPhones) (#1869).
- `ade apple render` works without the Apple pane open; sharper 3D device view (#1869).
- `apple lease`, launch arguments, `--configuration`, `foreground --wait`, screenshots file proof (#1869).

## [1.2.117] - 2026-10-22

### Desktop and web

- ADE MCP typed read tools, project on every result, scoped help and project skills (#1868).
- Browser agents upload, drop, download and paste; tabs record who opened them (#1866).
- Chip menus, machine popup, `@mcp` mentions, chips open on the right machine (#1867).
- iPhone Duo turns, gets its own dock, presets show the pose (#1865).
- "What's new" shows the iPhone Duo, phone simulator and Windows desktop (#1864).

### iOS

- Chip menus and `@mcp` mentions in chat (#1867), in a new TestFlight build.

## [1.2.116] - 2026-10-21

### Desktop and web

- First-run setup, a guided tour, ADE Tips and situational suggestions (#1857).
- Manage simulator runtimes from the Apple panel; iPhone Duo folds for real (#1852).
- Project notes shared by every ADE agent; cleaner Project settings (#1855).
- Jev decides chat status, model hints, ⌘K and lane emoji, with a fallback (#1858).
- Quieter receipt notices (#1851); Focus no longer holds busy lanes open for finished chats (#1854); agents keep replies out of thinking (#1859).
- Landing page story film fixes (#1860, #1861).

### iOS

- Drive the Mac's simulator live from the phone (#1853), in a new TestFlight build.

## [1.2.115] - 2026-10-21

### Desktop and web

- Move a whole set of lanes and chats to another machine with `ade chat move --machine <machine> --all`; relationships and schedules follow, the old copy is locked, and a return continues the original chat (#1850).

### iOS

- Multi-chat machine moves ship in a new TestFlight build (#1850).

## [1.2.114] - 2026-10-20

### Desktop and web

- Windows machines stuck on 1.2.112 or 1.2.113 update again; ADE recognizes moved projects and warns when the app is root-owned (#1847).
- Send a message while an approval waits to decline it and redirect the agent (#1839).
- Lane setup finds npm on every Mac (#1846); usage auto-starts the next window after an early provider reset (#1848).
- Next-prompt suggestion fixes (#1844, #1845); CLI hints `--machine` for chats on another machine (#1842).
- Lower prompt token cost (#1835).

## [1.2.113] - 2026-10-20

### Desktop and web

- ADE MCP lets AI apps run ade on a computer through ADE Relay (#1815).
- The CTO remembers the project across threads, models and machines (#1816, #1821).
- Chat suggests the next prompt for every provider (#1840); files and chat preview Word docs, fonts, Mermaid files and more, and agent-shared media plays inline (#1841).
- Lanes drop forced package links and gain template prompts and an out-of-date banner (#1814); your MCP servers work on ADE accounts (#1836); a new landing page (#1825).
- The in-app feedback form, AI PR summaries and AI PR review summaries are gone. To report a bug or idea, ask your agent to file a GitHub issue (#1810).
- Chat, brain, lane-screen and update fixes (#1807, #1809, #1811, #1812, #1813, #1817, #1820, #1822, #1823, #1826, #1832, #1833).
- Lighter chats, terminals and brain (#1827, #1828, #1830, #1834, #1836, #1837, #1838).

### iOS

- Work live-roster and chat state fixes ship in a new TestFlight build.

## [1.2.112] - 2026-10-19

### Desktop and web

- ADE runs its own tested copy of every agent (Claude Code, Codex, OpenCode, Copilot, Cursor, Droid, Grok, Qwen, Kimi, Devin, Pi, Muse), downloaded for each machine the first time it is used, with self-update off and your existing sign-ins reused. You no longer install agent CLIs yourself, and ADE no longer runs the one on your PATH; Settings shows each copy's version and a Download or Retry button (#1805).
- Claude Code moves to a newer build on its own only when Anthropic refuses the pinned one as too old, and says so in Settings.
- Google Antigravity is a new chat provider. It runs Google's official Antigravity agent and signs in with your Google account, Gemini Enterprise, a Gemini API key or Agent Platform; from another machine you paste the sign-in's return address.
- Settings opens on an Overview with lane cleanup and project checks; moves work on an external drive (#1780).
- The Windows beta notice is gone (#1804); Copilot downloads like Claude and SDK agents run on headless ADE (#1776).
- Chat and multi-machine fixes (#1777, #1779, #1781, #1783, #1794, #1795, #1798).
- Windows brain lifecycle fixes (#1782, #1786, #1791, #1800, #1801, #1802).
- Faster startup, chat sends and listing (#1784, #1785, #1787, #1788, #1789, #1790, #1796, #1797, #1799).

## [1.2.111] - 2026-10-17

### Desktop and web

- Pasting into the prompt box keeps ADE's own formatting instead of the source's (#1775).
- Claude sign-in from the model picker runs on the composer's machine; lane new-chat keeps its lane (#1774).
- Chat fixes: warm switches keep the transcript (#1767), the Tools pane stays closed for a live terminal (#1750), CTO identity chats are recognised everywhere (#1765), and the Copilot Auto menu matches (#1746).
- Faster Files list (#1761), Lanes revisits (#1762), and session lists (#1754).
- Hosted web client: menus open beside their row (#1771), cited proofs load (#1773), and older history pages in 512 KB chunks (#1772).
- Sync and multi-machine fixes (#1751, #1755, #1757, #1758, #1764, #1766), a clean exit for a second launch (#1759), and no more piled-up compile caches (#1748).
- Path refusals no longer reveal whether an outside target exists (#1752).

## [1.2.110] - 2026-10-17

### Desktop and web

- ADE and its background service start faster by reusing compiled code (#1743, #1744).
- Copilot chats run on the GitHub Copilot SDK instead of ACP (#1714).
- Stacked PR lanes are grouped in order in the Work page (#1722), with a compact new-lane composer (#1721).
- Inspected browser elements give the agent their HTML, CSS and source file (#1719).
- Finding slash commands no longer freezes the background service on large skill folders (#1737).
- Multi-machine fixes: chats started elsewhere show as working (#1733), Tools pane stays closed (#1742), lane actions target the right machine (#1720, #1724), clearer connection and sync status (#1736, #1738, #1739), and sync-host claims are safer (#1730, #1735).
- Renderer path checks no longer leak file existence through symlinks (#1727).

## [1.2.109] - 2026-10-16

### Desktop and web

- Long chats open 12.5× faster, and a turn that touched thousands of files no longer stalls the chat (#1711).
- Older chat history pages load about 2.3× faster (#1692), and the composer re-renders far less while streaming (#1691).
- Opening a terminal or editor, or checking sign-in, no longer freezes the app for about a second (#1709).
- Background relay traffic for account settings cut about 20×, with remote changes still applied on arrival (#1682, #1696).
- Recent projects summarize 50× faster (#1661).
- Closed dialogs stop re-rendering while a chat streams (#1715, #1717), and every `ade` command starts about 145 ms faster via Node's compile cache (#1718).
- Sync to a dead host gives up in 5 s instead of about 75 s, and stale hosts are reclaimed (#1694).
- Opening a project waits out a peer's database lock instead of failing (#1693).
- Pairing names the machine and route when it stalls (#1703), and Repair appears beside the sync-host outcome that explains it (#1710).
- Account settings and sync status can no longer hang the app for 30 s (#1666, #1671).
- Search no longer wedges the background service; chats can be re-parented and keep links across a move (#1716).
- Opening a project reports why it failed (#1678), and moving a project carries its logs, proof paths and closed lanes' history (#1677).
- Branch import works from the web client (#1687).
- A missing folder or file no longer trips the path allowlist (#1668, #1670, #1702).
- ⌘-chords for the Work page, with a shortcut sheet on `?` (#1686).
- Sign in to an MCP server once, for every agent (#1688).
- Error log lines name the failure, and Sentry noise is filtered out (#1684, #1700, #1663, #1683).

## [1.2.108] - 2026-10-16

### Desktop and web

- 3D scenes, KaTeX math, and a drawing box for scenes in progress.
- Image handling in prompts: attachment chips, peek, paste rule (#1655).
- Agents and shells read as runs, not walls of cards (#1658).
- Ultrathink and ultracode controls (#1654).
- Jira Cloud and one launcher for every tracker (#1653).
- Custom providers say which models can run, and why (#1648).
- Native spreadsheet and presentation previews (#1642).
- A renamed branch updates the lane (#1659).
- New default home widget stack (#1645).
- Compact first for Codex, Pi and OpenCode after cache expiry (#1643).
- Scheduled wakes deliver once across brains (#1646).
- `ade chat` honors `--project-root` (#1644).

### iOS

- 3D scenes and math in chat.

## [1.2.107] - 2026-10-15

### Desktop and web

- Fork a chat to another provider on another machine (#1641).
- The primary lane stops showing old pull requests once back on main (#1639).
- The Focus grid stays live with the sidebar collapsed (#1640).
- Project move fixes: check agent model, banner scope, Codex trust (#1638).
- Simulator cleanup stays on its original project (#1596).
- Quiet provider checks and restored model controls (#1623).
- OpenCode 2.0.29: accounts, cloud sign-ins, lane guard (#1617).

### iOS

- The primary lane stops showing old pull requests once back on main (#1639).

## [1.2.106] - 2026-10-15

### Desktop and web

- The compaction timer counts once, and a cancelled compaction says so (#1637).

### iOS

- The compaction timer counts once, and a cancelled compaction says so (#1637).

## [1.2.105] - 2026-10-15

### Desktop and web

- Voice narrates the work while it happens (#1631).
- Model picker redesign, Codex Ultrafast, and @ menu recents (#1627).
- Balance Claude five-hour capacity across accounts (#1629).
- Spotify alongside Apple Music (#1624).
- Move a project safely to a new drive (#1633).
- Plan mode ends after approval, and Compact first queues your message (#1622, #1621).
- Machine updates never restart a current machine (#1626).
- PR reviews and attention states stay in sync (#1635).

### iOS

- Chats that work but show nothing are reported to Sentry (#1630).

## [1.2.104] - 2026-10-14

### Desktop and web

- Meta Muse Code as a first-class provider, chat and CLI (#1614).
- The resume after an install waits for the install to finish (#1618).
- Windows: live model lists, browser timeouts and chat reopening; Sentry on every surface (#1612).
- Apple Inspect selects the element you click (#1619).

## [1.2.103] - 2026-10-13

### Desktop and web

- Scenes can ask for a reply; Settings > MCP servers and MCP Apps (#1609).
- Apple Music plays on macOS, and playback resumes where it stopped (#1611).
- The update dialog says what a restart stops, and other machines can update from here (#1613).
- Claude chats follow the real prompt cache time; clearer compaction line (#1608).
- Browser commands use the browser on your machine; a cross-project search no longer freezes ADE (#1615).
- The Windows installer is built with NSIS 3.12 to stop a first-install crash (#1605).

## [1.2.102] - 2026-10-13

### Desktop and web

- Send a message into a running turn without a loaded model, and keep a chat's model across pane remounts (#1606).
- Sign a machine in from your phone with a QR code (#1603).
- Videos play in PRs, and the phone shows a PR description's pictures (#1604).

## [1.2.101] - 2026-10-12

### Desktop and web

- Find in a chat or any diff with ⌘F, plus "Find in this chat" in ⌘K (#1600).
- Claude Code mod UI (status lines, toasts, band, panes) in ADE chat, opt-in (#1601).
- Readable agent-written PRs, a "needs you" line, side-by-side proof, and Add to chat in the PRs tab (#1595).
- Chat fixes: steered turns keep their tool list, photo paste, kept chat models, browser preview sizing (#1598, #1602).
- Multi-machine chats: voice, terminal logs, sign-in and session diffs reach the owning machine (#1592).
- Sign out of non-default accounts; remove signs out first (#1593, #1599).
- Idle Claude accounts stay readable for smart balance; option to stop turns on extra usage (#1587, #1588).
- Project switching keeps the right lane, protects moved project data, and no longer breaks the simulator pane (#1589, #1594).
- Background git status no longer blocks your commits; PR Watch wakes on bot comment edits; chat-settled automation trigger (#1587).
- ADE-styled quit prompt and a Background service stop; readable Focus grid with a chats-per-page setting (#1590, #1591).
- Project tabs switch on press, 44–51 ms warm (#1585).

## [1.2.100] - 2026-10-11

### Desktop and web

- Chats and page tabs switch on press, with less navigation rendering work (#1583).
- Faster chat streaming, web startup, project switching, and file watching (#1576).
- Per-account Claude subagent prompt-cache settings; one-hour caching is opt-in (#1582).

## [1.2.99] - 2026-10-10

### Desktop and web

- Chat drafts, scheduled messages, and reusable prompts (#1572).
- Automatic compaction settings and clearer context usage (#1570).
- Account-aware chat naming that preserves names on failure (#1571).
- Fixed Home add-widget crash on macOS 27 and grid alignment (#1569).

### iOS

- Drafts, scheduled sending, reusable prompts, and context compaction parity.

## [1.2.98] - 2026-10-09

### Desktop and web

- Reliable Home and personal Browser flows (#1565).
- Large screenshot, chat ownership, Focus helper, and account secret sync fixes (#1556, #1557, #1558, #1559).
- Lower idle renders, brain stalls, and Lanes, Files, chat-switch, and web startup overhead (#1560, #1561).

### iOS

- Updated Work activity, transcript rendering, command redaction, and session grouping.

## [1.2.97] - 2026-10-08

### Desktop

- Widget dev home with one chat system, Browser tab, Apple Music, and Now Playing (#1544).
- Instant chat comments, pushed events for pinned views, half the remote event traffic (#1539).
- Automation test runs, kept drafts, and older-machine warnings (#1546).
- Chat, proof, question-decline, PR-settle, Linear agent, dictation, Focus, and watchdog fixes (#1540, #1542, #1543, #1545, #1550, #1551, #1552, #1553).

### iOS

- TestFlight build with the latest mobile changes.

## [1.2.96] - 2026-10-08

### Desktop

- Activity overhaul: one four-state model, short pushes, one Live Activity, desktop Activity panel, `ade notify` (#1524, #1526).
- Native Linear/GitHub issue viewer; move chats between machines from anywhere (#1528, #1509).
- Turn fold, background-question, utility-model, pasted-file, and stacked-PR fixes (#1530, #1531, #1535).
- `ade projects` uses the machine brain (#1532).
- Windows updates survive a reopen; brain starts over Remote Desktop (#1516, #1534).

### iOS

- Four activity states, four-tile Live Activity, push taps that land (#1525).

## [1.2.95] - 2026-10-07

### Desktop

- Computer-use action rows, `ade browser attach`, one floating preview; ADE browser without a token gate (#1514, #1523, #1527).
- Claude Haiku 5.5, provider SDK bumps, ACP tested-version checks, PR-branch automations (#1513, #1521).
- Parked subagents keep lanes Working; full-conversation session import (#1510, #1506).
- Parakeet Ultra dictation on transcribe.cpp (#1522).
- Update checks fall back to Node and report failures (#1507, #1508).
- Cloudflare relay D1 reads and writes cut sharply (#1504, #1511).

## [1.2.94] - 2026-10-07

### Desktop

- Project tabs stay on this computer's checkout; GitHub and Linear settings for every machine (#1500).
- Updates, Repair and Reset actually bring ADE back (#1501).
- iOS: stable fleet links, honest connect, remote chat models (#1502).

## [1.2.93] - 2026-10-06

### Desktop

- Webhook automations: any service can start an agent; secrets from chat (#1498).
- Work Focus, the Focus grid, and stall detection for every provider (#1494, #1496).
- Visual refresh: home dashboard, picture backgrounds, redesigned Settings (#1497).
- Account moves keep the real Claude thread (#1490).
- Mac Desktop input without moving the user's pointer; unstaged-change moves on pinned lanes (#1493, #1492).

## [1.2.92] - 2026-10-06

### Desktop

- Multi-machine connect, disconnect, switch, and send do what you tapped (#1484).
- Remote viewers see agent-opened PRs; remote Update & restart reports whether it landed (#1489, #1487).
- Interactive scenes: live in scrollback, agent self-check, live ADE data (#1485).
- Imported chats resume on any provider account (#1482).
- Lanes outside .ade/worktrees, and default-branch auto-pull in the brain (#1481, #1486, #1479).
- The brain starts when launchd leaves it pending (#1488).
- Windows performance round 2 and spawn freeze fixes (#1480, #1483).

## [1.2.91] - 2026-10-05

### Desktop

- Private Windows screens with saved sign-in, and Windows Desktop follow-ups (#1415, #1467).
- One Mac Desktop preview, Reset ADE in Settings, Settings without a project, and recordings that never wedge (#1470).
- The brain no longer runs out of memory under load; lower idle and per-turn CPU (#1469).
- ACP providers with any CLI version, harness-route composer sends, forked Codex chats, Cursor approvals (#1468, #1461, #1462, #1464).
- Work and Lanes multi-select, and the chat thread scrolls behind the composer (#1465, #1466).
- Windows brain freezes and the false driver crash loop fixed (#1473).
- Isolated ADE browser tabs, remote proof tiles, and scene still fixes (#1474).
- Every light theme is readable (#1475).
- Merging a PR whose head moved shows what landed and merges again in one click (#1476).
- Right-click a chat link to copy it or open it anywhere (#1477).
- Upgrades: Claude Agent SDK 0.3.289, Codex 0.160.0, Cursor SDK 1.0.35, OpenCode 2.0.23 (#1460, #1462, #1464, #1463).

### iOS

- Mac Desktop viewer and Work tools updates (#1470), in TestFlight as 1.1.10 build 87.

## [1.2.90] - 2026-10-05

### Desktop

- Agent wakes for PR Watch/Ship, crash resume, waits, goals, stop choices, restart session, and MCP timeouts (#1454).
- Switch a chat's account from the chat actions drawer (#1456).
- Calmer wake-up loops, a composer status strip, and lanes that follow their agent's branch (#1458).
- Smooth project switches, cheaper animations, and WebGL terminals (#1457).

### iOS

- Agent wake and session control updates (#1454).

## [1.2.89] - 2026-10-04

### Desktop

- Cross-machine orchestration for agents and the `ade` CLI (`--machine`, `--all-machines`) (#1451).
- The ADE browser follows a remote machine's localhost and dev servers (#1452).
- Accurate cost tracking with spend breakdowns, branch diff scope, and mermaid in chat (#1450).
- Lane status and Fold for busy lanes; Manual sort fix (#1448, #1449).
- Per-turn Claude cost, subagent model and effort on cards, and trustworthy router data (#1453).

### iOS

- Manage each connected machine's AI accounts from the phone (#1447).
- Clearer quiet shelves in Work (#1448).

## [1.2.88] - 2026-10-03

### Desktop

- Running and forked chats stay on their provider account (#1444).

### iOS

- Manage provider accounts from iOS and the web client (#1444).

## [1.2.87] - 2026-10-03

### Desktop

- In-app sign-in and smart load balancing for Claude Code and Codex accounts (#1435).
- Fork a chat from any turn, subagent permission ceiling, machine launch defaults, batched wakes, and queue reorder (#1441).
- Smoother long chat threads with background history loading (#1442).
- Lane-aware Commits view with graph and history links (#1430, #1434, #1437).
- Bulk right-click menu for multi-selected Work chats (#1439).
- Fixes for slash-command expansion, the handoff dialog, lane ahead/behind, App Control, and Mac Desktop (#1431-#1433, #1436, #1440).

### iOS

- Work rows follow live turn state; compact Codex diagnostics, new-chat width fix, and Custom harnesses (#1438, #1443).

## [1.2.86] - 2026-10-02

### Desktop

- Merge GitHub Stacks from ADE with the async merge API, and link a stack to one Work card (#1428, #1419).
- Thread comments on agent replies and a better Add to chat (#1422).
- Resume interrupted agents after an update install (#1418); stalled-turn banner (#1420).
- Claude Agent SDK 0.3.287 with human-origin interrupts (#1423); OpenCode fixes (#1416, #1421).
- Theme overhaul with VS Code import and per-computer appearance (#1414).
- Fixes for lane setup, Windows lane deletes, thread chips, subagent rows, and stale viewer drafts (#1413, #1417, #1424-#1427).

## [1.2.85] - 2026-10-01

### Desktop

- ADE entities in agent replies (lanes, chats, models, PRs, commits, Linear issues, skills, and more) render as live chips on desktop, in the TUI, and on iOS (#1411).
- Chat drawers fold into one status mark, dead App Control shells archive themselves, and Settings → Archive manages archived items (#1408).
- The Work filter panel is redesigned and filters by machine (#1409); the import hint stays readable at narrow widths (#1407).
- Account lists show only working logins, one row per login, and a click picks the account for new chats (#1406).
- Login Items detection, plain-language recovery, and a Hard reset for a background service that never starts (#1410).

## [1.2.84] - 2026-09-30

### Desktop

- Project right-click menus on project tabs and the start page, including Clone locally (#1403).
- Chrome-style project tab drag: reorder, tear off into a new window, and drop onto another ADE window (#1403).
- Host-side project icons that follow a project to every machine; an icon replaced by a new upload is deleted (#1403).
- The post-update dialog parses changelog pages that begin at a heading instead of flattening them into one paragraph.
- The composer model chip shows the maker's real logo, a thinking level coloured like the footer reasoning control, and each provider's own permission modes (#1400). OpenCode chips keep their reasoning tiers without opening the model picker (#1402), and a Claude chip no longer draws the harness mark twice (#1401).
- The `@` menu groups Models, Chats, Lanes, Files, and Terminals with the best match first and an in-place "+ N more" row; the `/` menu shares the same ranking across Commands, Skills, and MCP prompts (#1400).
- Smart balance runs in the brain, skips signed-out logins, and scores new chats by the room an account must burn before it resets; ADE no longer refreshes a Claude OAuth token itself, and a usage-limited chat moves to the other account in place (#1404).
- A PR pill in a chat header, session card, or lane divider opens that PR in the chat's own PR tool, with a compact switcher in the PR pane; a merged PR on a lane's branch history links back to the chat that was open when it was created (#1405).
- The efficiency report replays every chat thread, with subagent weighting (ADE-159) (#1398).

### SDK 0.5.1

- `@ade-dev/sdk` and `@ade-dev/chat-ui` move to 0.5.1 so `main` and npm agree. The delta is comments plus one autocomplete union member: the buffered-event category list no longer names `cto_voice`. No runtime behavior changed (#1397).

### Runtime 1.2.84

- The TUI uses the same `/` ranking and per-provider chip permission steps as the desktop (#1400), and the CLI resolves and serves host-side project icons (#1403).

## [1.2.83] - 2026-09-30

### SDK 0.5

- `@ade-dev/sdk` and `@ade-dev/chat-ui` 0.5.0, supporting runtime `>=1.2.82 <2.0.0`. A host hook for thread removals (`onThreadRemoved`), a model cost preference (`defaultModel({ prefer })`), attachment-root checks that keep one bad root from failing every open (`checkAttachmentRoot`, `filterAttachmentRoots`), and the retry/edit, provider-narrowing and MCP label docs from the Versic round-3 ledger (#1387).

### Runtime 1.2.83

- An embedded runtime no longer prints its role-ceiling sentence or the `brain.role_ceiling_below_cto` warning, and no longer logs "could not bound runtime log" for `launchd` files it does not have. Four lines an embedder saw on every start are gone, including two that carried the full home path (#1387).

### Desktop

- Model registry and shadow router (#1383), a rate-limited account that backs off and says so (#1384), account secrets pulled from the vault with the wrapped-FK DDL repair (#1385), Custom providers confirmed and visible (#1386), GPT-6.1 Sol and Codex 0.159 with Codex voice in every chat (#1388), Linear as a first-class pane with an Agent, Ready view, inbox and lane sync (#1393), the turn-fold postscript fix (#1394), and model chips with cross-machine handoff (#1395).

## [1.2.82] - 2026-09-29

### SDK 0.4

- `@ade-dev/sdk` and `@ade-dev/chat-ui` 0.4.0, supporting runtime `>=1.2.82 <2.0.0`. Retry and edit-last turns, validated attachment roots, thread lifecycle and model events, thread lookup, and a composable chat UI with controlled values and links (#1379).

### Runtime 1.2.82

- Provider-aware personal chat retry/edit-last, thread lifecycle notifications, runtime model updates, and attachment routing for SDK 0.4 (#1379). App Control and browser keyboard handling, hidden-page visibility, and Computer Use policy reporting are corrected (#1379).

### Desktop

- Custom providers (#1378), Codex text attachments (#1377), reliable CLI lane setup (#1376), mobile phase 4 (#1374), remote machine removal (#1375), Git pane and lane deletion improvements (#1373), OpenCode as a primary provider (#1372), and proof video posters (#1371).

## [1.2.81] - 2026-09-28

### SDK 0.3

- `@ade-dev/sdk` and `@ade-dev/chat-ui` 0.3.0, supporting runtime `>=1.2.81 <2.0.0`. Thread delete/archive/list/rename, host-owned renderer open options with an `allowModel` gate, exit/transport/restart events with opt-in auto-restart, header-value-free MCP persistence with on-read migration, `setModel` capability reports, attachment `type` and reference-only mode, paged history, and packaged-runtime resolution (#1370).

### Runtime 1.2.81

- Codex MCP tool calls now follow the permission policy and are answerable; `updateSession({ mcpServers })`; MCP header values stay out of durable state and error text; the macOS runtime packages ship a signing kit and the bundling guide signs in `afterPack` (#1370).

### Desktop

- Settings redesign and app-wide themes (#1366). Browser works for every machine's sessions (#1367). Sign-in status feeds stay alive across machine sync ticks (#1368). Claude Sonnet 5.5 and Claude/Codex model-order alignment, with a Claude Agent SDK bump (#1369).

## [1.2.80] - 2026-09-28

### Themes

- ADE theme engine, library, and gallery (#1354); advanced customizer (#1357); import and export, including VS Code themes (#1358).

### Providers

- Devin as a first-class provider (#1251). OpenCode 2.0 (#1361, #1350). Grok CLI version monitor and update (#1331, #1348). OpenCode Go limits (#1332).

### Machines

- Every machine in every tab and a new start screen (#1364). Lanes balance across machines (#1336). Auto-pull of the clean default branch (#1333). This Mac's chats stay in the Work sidebar (#1326).

### Chat

- Large pastes fold into an attachment (#1340). Unsent drafts and queued messages on session rows (#1342). ACP stderr on failure cards (#1334, #1346). Plain one-line previews (#1329).

### Usage

- Pooled live quota across machines (#1349). Claude banked resets (#1335, #1327). Header order and usage visibility settings (#1363).

### Proof

- Demo videos and one H.264 decoder (#1365). Proof in answers, drawer, and PRs (#1324).

### PRs and diffs

- Changed-file tree (#1338). Sort by blocked on me (#1341). Ignore-whitespace toggle and whitespace line fixes (#1330, #1347, #1352).

### Apple devices

- Duo hinge mode (#1344), hardware buttons (#1339), and simulator lifecycle fixes.

### Desktop

- Changelog after update and project tabs reopen (#1325). Windows editor discovery (#1328, #1345, #1353).

### iOS

- One Work list across machines, faster threads, host fleet support (#1362). Host slash commands (#1337).

### CLI

- `ade chat models` lists full model ids and providers (#1321).

## [1.2.79] - 2026-09-25

### Computer use

- One computer-use contract: App Control at the Mac Desktop level, lane isolation, and a browser access setting (#1322).

### Chat

- Finished turns fold, one task list, and sources on every client (#1306).
- Steers show at once, and subagent reports do not repeat (#1312).

### Work

- Chat activity comes from tool calls (#1320). The Work board shows every machine's chats (#1316). Configure a new lane from the composer (#1318). Session cards drop the model name (#1313).

### PRs

- The PR-to-lane flow names and reads as a lane (#1317). Drifted PRs show and Cursor automations run in full-auto (#1308). A failing CI stretch is announced once (#1314). Faster sync-status reads in Create PR (#1294).

### Lanes

- Orphan external lanes delete, and their folders can be revealed (#1315).

### Apple devices

- The tools card can claim a device (#1319).

### Providers

- Claude Opus 5.5 (`claude-opus-5-5`) is the generic Opus model, with medium effort and Fast mode. Opus 5 stays selectable. Opus 4.8 is removed from the picker and its saved ids resolve to Opus 5.
- Claude Agent SDK 0.3.280.

### iOS

- A new thread engine with desktop turn parity and bounded sync replies (#1323).

## [1.2.78] - 2026-09-24

### Mac desktop

- Each lane gets a private macOS screen that agents can drive, record, and attach as proof (#1302).

### Shell

- One project sidebar hosts Work, Lanes, Files, PRs, and Automations. Lanes is a state-grouped list plus the selected lane. Settings gains an Account section (#1304).
- Banners, toasts, and dialogs share one notice system (#1305).

### Import

- The Import dialog follows the lane the session ran in, previews the transcript, and lists Qwen, Kimi, Grok, and Copilot sessions (#1303).

### Apple devices

- A lane's simulator streams to the desktop pane, paired computers, the iPhone app, and the web client. Agent recordings are ADE's, and copied video cannot be attached as proof (#1299).

### Work

- Session status names what an active agent is doing (#1296).
- The first message in a new chat animates into the chat pane, and the composer stays until the send finishes (#1301).

### Usage

- Every turn records the requested model, the served model, tokens, cost, and quota, and the model picked in the UI is what each provider runs (#1300).

### SDK

- Session summaries report a live Codex collaboration mode (`default` or `plan`) and whether that mode was cleared. `@ade-dev/sdk` and `@ade-dev/chat-ui` are 0.2.3.

### iOS

- The iPhone app can view a lane's Mac screen and its Apple device stream, and session rows show the same activity detail as desktop.

## [1.2.77] - 2026-09-23

### Apple devices

- Apple device environment: one simulator per lane, one device pane with live stream, inspect, and recording; web and iOS stream; `ade apple` CLI (#1283).

### Pull requests

- PR detail view redesigned on desktop, iOS, and the TUI; new draft, ready, and auto-merge actions (#1292).

### Models

- Claude Opus 5.5 added and Opus 4.8 dropped (#1284); GPT-6 Sol/Luna; model directory updates without a release; Codex 0.156.0 (#1285).

### Usage

- Every signed-in account gets its own limits row in the top bar and Limits popover, with a thin ring header mark; a limited chat can continue on another account with room (#1281).

### Providers

- Claude Agent SDK 0.3.278 with suppressed session-wide allow rules, plan-mode tool gating, stdin plugin delivery, and startup-failure reasons (#1274).
- Bundled skills are delivered natively to Cursor, Qwen, and OpenCode; dead skill roots dropped; Claude skill listing deduplicated and budgeted (#1279).

### Work

- Chat handoff surfaces redesigned and moved into the session menu; auto-handoff rules pinned to the chat's machine (#1277).
- CTO project memory persists outside the chat and the git repo; brief shown as fields (#1280).
- Board Needs-you column no longer conflates ready and idle sessions (#1279).
- New-lane chats open instantly with live lane setup (#1289).

### Automations

- No hidden wall-clock cap on agent turns; opt-in stop-after and stop-when-idle limits (#1286).

### Remote connections

- PR webhook bursts no longer flap remote connections; removed computers can sign in and reconnect (#1287, #1288, #1290, #1291).

### Removed

- Review tab and AI review engine removed end to end; synced review tables retired on desktop and iOS (#1278).

## [1.2.76] - 2026-09-21

### Work

- Same-lane subagent chats nest under their parent in the by-lane Work list; nested CLI lineage survives iOS hydration (#1275).
- Work tools, chat send/history, and session clicks stay pinned to the session machine across project-tab switches; remote Browser opens are held until the pane mounts (#1269).
- New-chat usage pane matches the shelf submenu chrome; parked Work mesh pauses when Work is inactive (#1273).

### Providers

- Droid SDK 0.9.1 on desktop and the CLI, with serialized session lifecycle and fork re-open recovery (#1272).
- Codex runtime 0.155.1.
- Custom wizard lists real models from the live runtime catalog and drops its permission mode (#1271).

### Fixes

- GitHub search and REST list walks are capped to protect the hourly quota; issue polls drain oldest-first (#1270).
- Delivered steers no longer reappear as queued on iOS; mobile retries and transcript state preserved (#1268).
- Packaged CLI inlines `string-width` and gates packaged module resolution at build time (#1266).

## [1.2.75] - 2026-09-20

### Providers and accounts

- Claude and Codex accounts are first-class rows with their own config homes; the pre-existing login becomes the Default account (#1264).
- Smart balance and auto-start 5-hour windows per provider (#1264).
- API keys on every provider that can take one, multi-credential, injected per harness; the two-button custom provider form is replaced (#1264).
- Custom presets pair any harness with any model source, including a subscription through the CLIProxyAPI supervisor (#1264).
- Usage popup, iOS, and TUI show one row per account in brand colors with reset-credit redemption on Codex (#1264).

### Chat

- Codex async questions render above the composer and can be dismissed; reset credits show as a chat notice once per window (#1264).
- Claude `resume_return` dialogs render through the question card (#1264).
- Persisted chat runtime ownership; stale subagent and background rows are swept and healed (#1264).
- OpenCode steer, full-auto permissions, and image rows (#1262); Grok ACP graduated (#1259); Kimi config controls (#1261); Qwen 0.24.0 (#1263); Copilot 1.0.86 (#1260); workflow activity details (#1256).
- Orchestration mode removed; spawn machinery unchanged (#1264).

### Fixes

- YAML 1.1 booleans in slash-command discovery; scoped uncommitted turn diff; multi-question shared note; Codex rate-limit warning re-arms; `CLAUDE_CONFIG_DIR` honored; `FACTORY_HOME_OVERRIDE` (#1264).
- Work composer scopes lanes to the picked machine; "Update & restart" uses the release tag (#1257).

### CLI and TUI

- `ade providers accounts`, `ade proxy`, `ade chat models` table; `--instance`/`--preset`/`--credential` on every launch surface with merged-argument validation (#1264).


## [1.2.74] - 2026-09-17

### Account and settings

- An ADE account is required on desktop, CLI, TUI, hosted web, and iOS. A lost session reports its real state instead of falling through as a guest (#1252).
- Settings use four scopes (`account`, `account-repo`, `machine`, `machine-repo`). Account preferences upload only after a successful Worker sync; a cold empty cache does not overwrite remote rows (#1252).
- Provider API keys and Linear credentials live in a platform-encrypted vault with owner fences and retries while the brain is down. Settings survive sign-out; vault credentials do not (#1252).
- Silent receipt-backed migration finishes every vault page before it runs. Linear refresh grants stamp this machine as `refreshOwner` (#1252).
- Cursor Cloud lives in the top bar only, sized to match Linear — not a sidebar tab (#1252, #1254).

### Providers

- OpenCode sign-in is a primary provider path, including SDK-backed auth (#1253).
- Cursor SDK 1.0.31 adds inline steer on a live turn (#1250). Leftover Cursor Cloud ids no longer hide inline send on iOS (#1254).
- Codex pins 0.153.4 and defaults to GPT-6 Astra (#1230).

### Chat and Work

- One chip model everywhere, N PRs per chat, and last-used launch settings (#1248).
- CTO live voice, persistent director, work board, and auto handoff (#1249, #1237).
- Work tools, browser, and App Control rebuilt for agents (#1229).
- Provider retries stay inline; settled tools condense above the turn time line (#1244, #1240).
- Lanes and chats can be named from the ADE provider (#1223). Usage meters stay in sync across windows (#1227). Cursor chats can Read attached images (#1226).

### iOS

- Device hub with a host-encoded live view, device tools, and semantic actions (#1236).
- Hub status cards and instant chat open (#1236, hub follow-ups). Chat, attachments, and limits match the mobile upgrades (#1235).
- Recover a blocked project host from the phone (#1234). Manage-lane rename and a compact header (#1224).

## [1.2.73] - 2026-09-02

### Claude

- Stop one task without stopping the rest. Square stop on a spawn card, Chat Info row, scheduled job, or `ade chat stop-task` ends that task; siblings keep running (#1220).
- Stop has four modes: turn only, turn and queue (the default), turn and background, or all three. Default Stop no longer tears down Claude background jobs once per-task stop is available. Settling a session still backgrounds the turn (#1220).
- Don't continue parks at the plan limit. Auto-continue is on for every chat; opt out per chat. ADE parks until Claude's window resets, then notifies. A busy query is interrupted without killing background work (#1220).
- `/context` is classified by kind. Rows use `used`, `free`, `buffer`, and `deferred` — never the category name `"free"` (#1220).
- A model switch is a quiet divider, not a chat message. Classifier context is only explicit approvals and text you typed (#1220).
- Ambient housekeeping tasks stay out of activity and the Subagents roster. Permission prompts honor `default_to_no` (no recommended Allow, no Allow for Session). Terminal-only slash commands stay out of agent palettes (#1216).

### Work chat

- Queued and staged messages stay cancellable. Codex queue ids are recovered; cancel and edit failures surface instead of looking successful. Touch clients keep the controls without hover (#1214).
- Cursor mode and ADE full-auto stay separate. Clearing a Cursor mode on one client reaches the others. Droid autonomy, including AGI, survives CLI, RPC, sync, and resume (#1214).
- Subagent trees show spawn depth. Finished branches collapse. Files a subagent returned are a copyable list (#1216).
- `ade chat status` is the live turn: RUNNING, BLOCKED, or IDLE with exit 0, 1, or 2. `ade chat show` stays the session summary (#1216).

### ADE SDK

- A thread can carry its own instructions, working directory, and configuration layers. `instructions` replaces or appends to ADE's own personal-chat prompt without putting a hidden message in the transcript, `cwd` names the absolute directory the provider runs in, and `settingSources` decides which on-disk config it loads. Each one reports back what the provider actually did, so a host reads `level` instead of assuming (#1205, #1206, #1212, #1215).
- Permissions take a structured policy, not just a preset. Name tools with `allowedTools`, `deniedTools`, `autoApproveMcpServers` and a `sandboxRoot`, with a required `fallback` (#1208, #1212, #1215).
- A deny policy on Claude takes tools away instead of asking about them. Every mutating built-in the policy does not name is removed from the model's catalog, and the session reaches only the MCP servers the policy names. That holds whether or not Claude calls back into a permission prompt, which on measured builds it does not. An ask policy still relies on that prompt, and the thread says so in its own capability report rather than claiming enforcement it cannot deliver (#1208, #1212, #1215).
- A policy that would leave a hole now says so at open time. The SDK logs one line for an MCP server you injected that a deny policy blocks, and one for an allow entry naming a single MCP tool, which admits that tool's whole server on Claude. Both were silent before, and neither has a symptom you would otherwise see (#1208, #1212, #1215).
- A Codex policy has to name a directory before it approves anything on your behalf. A policy with no `sandboxRoot` approved no directory, so a sandbox escape now parks for an answer or is declined, instead of being accepted because a policy object happened to be present. Codex still raises no approval at all for work inside the chat's own working directory, so a policy governs escapes rather than everything the agent does (#1208, #1212, #1215).
- Reopening a chat by key no longer silently discards the options passed with it. A resume has always rebuilt the chat its key was created with, and it still does, but it now says which of the working directory, instructions, configuration layers, permissions, and tool servers it ignored. Believing an agent is confined to a directory and a rule set it is not confined to is the worst thing this surface can do quietly (#1212, #1215).
- A working directory is resolved to its real path before it is stored and checked. A symbolic link, or a Windows path differing only in letter case, can no longer pass a containment check that the directory it points at would fail (#1206, #1212, #1215).
- An approval can be answered. `thread.approve()` settles a blocked request, `thread.pendingApprovals()` restores the cards a reload lost, and `@ade-dev/chat-ui` draws each request inline in the transcript and settles it in place. A client without `approve` gets a read-only card instead of a throw. A request that wants prose or a choice rather than a verdict — a question, a plan, a model pick — is refused rather than answered with an Allow that would leave the turn parked (#1208, #1212, #1215).
- Claude no longer prompts by tool name. A policy replaces the substring heuristic that asked about a read-only `list_agents` and stayed silent for a destructive `delete_project`, so an MCP tool is gated by the host's rules rather than by what its name contains (#1208, #1212, #1215).
- Provider install and sign-in commands are correct and say the same thing everywhere. Settings, the model picker's empty states, the CLI, and the SDK now read one table instead of four copies, and the strings are reconciled against each vendor's own documentation. Windows users get the vendor's PowerShell installer for Claude, Cursor and Droid rather than a `curl` line that cannot work. Droid and Pi show the command that actually starts their sign-in, since neither has a non-interactive login (#1207, #1212, #1215).
- `providers.status()` reports what is actually on the machine: whether a CLI was found, its path and version, whether credentials are present, and the install and login commands ADE knows for it. Records say whether they were probed or derived from the model catalog, and provider cards say "Not detected" rather than "Not installed" when nobody looked (#1207, #1212, #1215).
- Electron embedders get a supported bridge. `@ade-dev/sdk/electron` registers the main-process handler, exposes a preload safe under `sandbox: true`, and returns a renderer client that feeds `@ade-dev/chat-ui` directly. Subscriptions are released on reload and navigation, error codes survive the boundary, and two windows never see each other's events (#1209, #1212, #1215).
- The runtime can ship inside a signed app. Released builds also publish as `@ade-dev/runtime-*` platform packages, `allowDownload: false` throws instead of reaching the network, and `doctor().runtime` reports which of the five resolution steps produced the binary plus what the OS thinks of its signature (#1210, #1212, #1215).
- A resumed chat keeps its injected MCP servers. Caller MCP servers, strict mode, and the capability report were dropped from the rehydrated session, so the first rename or status update after a restart deleted them from disk. A resumed chat also re-derives what each provider can honor rather than trusting the stored verdict, so a chat that outlives a change to those rules stops reporting the old answer (#1212, #1215).
- A chat opened in a host-supplied working directory stays in it. The directory was checked against the lane worktree and refused for being outside it, so the setting was rejected on the surface it exists for (#1206, #1212, #1215).
- Licensing is documented in one place. A new page states what the SDK package, the chat-ui package, the runtime binary, and ADE itself are licensed under, and CI now fails a release whose SPDX field, `LICENSE` file, tarball, and README disagree (#1211, #1212, #1215).
- `@ade-dev/sdk` and `@ade-dev/chat-ui` are MIT, and a proprietary app may ship the runtime binary. ADE itself, the desktop app, the CLI, and the runtime binary stay AGPL-3.0-only, but the new ADE Runtime Embedding Exception permits distributing an unmodified runtime binary inside a larger work that consumes it through the documented SDK interface. Re-signing the binary with your own identity does not count as modifying it. Modifying the runtime, or linking ADE source, keeps the AGPL in force. Every `@ade-dev/runtime-*` package now carries both documents (#1211, #1215).
- `@ade-dev/sdk` and `@ade-dev/chat-ui` are at 0.2.0. Every 0.1.x option keeps its exact behavior; everything above is additive (#1212, #1215).
- `@ade-dev/runtime*` publishes when a GitHub release is made public. `/release` undrafts; the same `release.published` event as the brew tap then packs and publishes the six platform packages at that tag's version. A separate Actions click is recovery, not the release path (#1217, #1218, #1219).

### iOS

- Work matches desktop stop and Don't continue. Four-mode stop, per-task square stop, and a Don't-continue banner. The kind-classified `/context` card stays desktop-only; the meter still decodes kind (#1220).
- Subagent trees, returned files, and queued-message controls match desktop, including touch-reachable cancel and edit (#1214, #1216).

## [1.2.72] - 2026-09-02

### Claude

- Claude chats now run Claude Code 2.1.258. ADE pins Claude Agent SDK 0.3.258 so Fable 5.1 can actually run on the shipped CLI (#1204).

### Model picker

- Grok, Kimi, Qwen, and GitHub Copilot are in the picker. Desktop, ADE Code, and iOS share the same catalog and provider order.

### Cursor Cloud

- Cloud chats send the model you picked and keep Cursor's agent name instead of swapping in a generic one (#1203).

### Work chat

- Ticks, menus, and a pending model pick stay consistent while a turn is running (#1201).

### Updates

- A newer ADE release replaces a staged update without requiring a relaunch first (#1200).

### iOS

- Work's model picker includes Grok, Kimi, Qwen, and GitHub Copilot, matching desktop.

## [1.2.71] - 2026-09-01

### Claude models

- Claude Fable 5.1 is the default Claude model. Pickers list Fable 5.1, Opus 5, Sonnet 5, Haiku 4.5, then Opus 4.8. Opus 4.8 drops the 1M suffix. Fable 5 and Opus 4.7 ids, including the old 1M aliases, resolve forward and no longer appear as rows (#1197).

### Remote machines

- A disconnected remote no longer traps a draft. ADE falls back to this computer, keeps recovery visible, and offers a guarded way to send locally (#1196).

### iOS

- Work chat stays on-screen when the keyboard opens. Following the transcript re-pins across keyboard and composer shrink; scrolling up still keeps your place (#1198).

## [1.2.70] - 2026-09-01

### Cursor chat reliability

- Cursor worker recovery keeps its replacement isolated. Each worker gets a private hook socket, even while its predecessor is shutting down, and recovery waits through the complete process teardown before starting the replacement. macOS socket paths stay within the platform limit, including installations with deep temporary directories (#1195).
- Failed starts and recycled workers remove their per-instance socket directory without deleting the durable Cursor state needed by the next worker (#1195).

### Chat handoffs

- Codex fork replay stays within the provider input limit. ADE trims the oldest transcript content when needed and discloses the truncation instead of sending an oversized replay that the app server rejects (#1193).

## [1.2.69] - 2026-08-31

### Pull requests

- The PRs tab is about the PR, not the lane. GitHub rows, checks, merge state, and the detail pane stay keyed to the pull request so a stacked or reused lane no longer swaps the review surface out from under you (#1186).
- Checks and merge metadata spend less GitHub quota. Relay caching, poller backoff, and merge-box GraphQL brakes cut repeated list/status calls that were burning the hourly budget (#1183).

### Chat recovery

- Usage-limit recovery can resume automatically. Claude and Codex sessions can schedule a durable, cancellable resume when a provider reports a reset time, with a cap on consecutive retries and clear status in the recovery card and Chat info (#1182).
- Pending questions stay visible until they are resolved. A question can outlive the turn that raised it without wedging the chat or disappearing from the Work surface (#1184).
- Settled chat activity is quieter. Completion notices fold together and settled sessions file consistently across local and paired runtimes (#1182).

### Chat streaming and attachments

- Assistant text reveals at a paced rate instead of dumping a whole buffered burst at once (#1185).
- Attachments work across local and remote sessions. ADE stages files up to 50 MB, uses a path-copy route locally and a ticketed upload route remotely, and provides composer chips plus a shared preview modal (#1182).
- Metadata refreshes use focused context. Title, lane, and status regeneration sends only the requested identity and recent assistant context (#1181).

### Updates, triage, and iOS

- macOS in-app update re-downloads vanished archives before handing off to Squirrel (#1189).
- `ade triage` creates a safe handoff for broken installations (#1182).
- iOS follows the pending-input recovery rules and the PR-centric review surface (#1184, #1186).

### ADE SDK

- `@ade-dev/sdk` and `@ade-dev/chat-ui` are on npm as an embeddable chat sidecar. Public docs are the Mintlify SDK tab. Strict MCP isolation is enforced only on Claude; read `mcpCapability` before telling users that only their tools are loaded (#1187, #1188, #1190, #1191).

## [1.2.68] - 2026-08-29

### Agent reliability

- Background helpers use the Settings model, then this session's model. If neither is usable, ADE skips the helper or chooses a deterministic fallback instead of silently picking Haiku or the first available model. Session-model aliases remain eligible for naming (#1178).
- Cursor worker recycling waits for the dying process and fails closed on timeout. A replacement worker no longer shares a poisoned socket or policy state with its predecessor (#1177).
- Cursor, Pi, and Droid send screenshot attachment paths over worker IPC. The worker reopens each file through the attachment sandbox instead of copying screenshot base64 through the parent process (#1177, #1179).

### Hosted web

- Browser zoom fills one viewport. CSS zoom now sizes the body to match the displayed viewport, keeps upward menus on their anchors, and preserves a usable Work-tab hit target at higher zoom levels (#1176).
- Hosted-web adapters tolerate test and partial-window environments. Display-preference setup no longer takes the adapter down when optional event-target methods are absent (#1176).

## [1.2.67] - 2026-08-28

### Compact from the meter

- An idle measured context dial is a compact control on Claude, Codex, and Pi: click sends `/compact` without replacing the unsent draft. Cursor, Droid, and OpenCode stay read-only (#1169).
- iOS has the same action in the usage popover. Compact never steers an active turn. ADE still auto-compacts Claude at 97% at a turn boundary; 80% is a hint (#1169).

### Name and status

- Refresh the chat title, lane name, and/or status line from the session context menu. One model call returns all three; only the selected fields apply, and in-flight edits win (#1172).
- A menu-driven title counts as manually named so quiet auto-title does not overwrite it. Primary lanes skip lane-name generation (#1172).

### Chat attachments

- HEIC and HEIF photos convert to JPEG on macOS before they hit the transcript or a provider. Windows and Linux refuse conversion instead of attaching mislabeled bytes (#1170).
- Drop files onto the whole chat surface — header, transcript, and composer — not only the composer (#1170).

### Lanes

- Lane templates can run setup scripts when a lane is created, and tear Docker down when you archive the lane (#1173).
- Settings for templates is simpler. A cancelled setup is treated as incomplete so the next open re-runs it (#1173).

### Codex approvals

- Stop, abort, teardown, and thread delete settle Codex approval cards, including a plan card that appeared after the turn already finished. Stop-only still leaves the card for you to answer (#1171).

### Linux brains

- Linux `install.sh` runtimes vendor cr-sqlite for x64 and arm64, so a signed-in Linux brain hosts CRR like macOS and Windows (#1168).

### Work search

- The command palette searches Work in any word order, with typed filters, ranked content hits, and lifecycle actions on sessions.

## [1.2.66] - 2026-08-27

### Pull requests

- React to a PR description, an issue comment, or an inline review comment from ADE, with optimistic rollback when GitHub rejects the reaction (#1166).
- Edit your own PR comments. The control appears only when a write-capable GitHub identity is available, and the backend checks PR membership and author ownership before saving (#1166).
- `ade prs comment-edit <pr> --comment <id> --body "..."` edits the same comment the UI edits, with an optional `--source issue|review` (#1166).

### Open in editor

- Lane and Work session context menus offer a detected **Open in** submenu listing installed editors (#1166).
- SSH-backed remote lanes open through allowlisted `vscode://vscode-remote/ssh-remote+...` and `zed://ssh/...` URLs. Paired transports and bindings without a hostname stay excluded, as do projectless chats (#1166).
- A single-session lane no longer shows a duplicate Open in submenu at the session root (#1166).

### Agent delegation

- Runtime system prompts steer agents to provider-native same-thread subagents for short delegation, and reserve ADE child chats for durable, scheduled, cross-provider, separate-permission, or separate-lifecycle work (#1165).
- Claude subagent rows keep their agent type and model when lifecycle frames arrive before the tool input that named them, and historical child transcripts carry the model too (#1165).
- Drilling into a native subagent transcript keeps parent and child scroll memory separate, and a pinned child view follows the tail on entry (#1165).

### Work

- Two worktree lanes on the same feature branch sit adjacent in a dashed cluster in the by-lane list. Primaries and `main`/`master` stay unclustered (#1167).
- A quiet lane stays in the inbox while its same-branch sibling is live; a fully quiet pair shelves together (#1167).

### Help and tooltips

- Removed the glossary page, glossary popovers, help chips, "Did you know?" hints, and their IPC and state plumbing. The Help menu keeps Docs, welcome replay, and tooltips (#1164).
- SmartTooltip covers more of the shell, PR, files, and account actions, and shows keyboard shortcuts where they exist (#1164).
- Tooltips support left and right placement and clamp to the viewport instead of overflowing (#1164).

## [1.2.65] - 2026-08-26

### Chats and turns

- A merged pull request no longer settles a chat whose turn is still running, and a machine-initiated settle never interrupts an active turn; user-initiated settles are unchanged (#1160).
- A still-streaming session can no longer be left marked as ended; any activity repairs the row (#1160).
- Repeated "chat finished its turn" notices fold into one row with a count, in plain language (#1160).
- A Claude usage-limit rejection settles the idle turn and its background agents, so the quota card's fork option works instead of refusing (#1162).
- Chat accent colors resolve on switch instead of showing the previous chat's colors (#1160).

### Attention notch and pill

- Real chat title, provider logo and state dot, one action button labelled Answer / Approve / Review / Open, and a close button that works and marks the item seen (#1160).
- Questions publish as questions rather than as approvals (#1160).

### OpenCode

- Reasoning is routed by part kind, so thinking no longer leaks into answer text or the transcript (#1161).
- Provider retries surface as a notice; context overflow and aborts are handled as recoverable; a dropped stream fails the turn instead of hanging; errors are de-duplicated and truncated (#1161).
- ADE's permission block no longer strips OpenCode's own temp, skill, and reference allowances (#1161).

### Lanes and composer

- Auto-created lanes no longer take branch names from a mentioned lane or a merged PR's deleted branch; lane naming uses the same model chain as chat titles (#1159).
- The `@` menu ranks rows by match quality with a kind icon per row, and mention chips stay sized to the title (#1158).
- Manage lane opens in place from Work; restyled dialog with the lane name in its color and a separate Select everything control (#1157).

### iOS and `ade code`

- iOS folds consecutive peer-completion notices with a count, admits an Answer action on question rows, and shows the chat title and provider mark in the activity drawer; a failed open no longer marks a question read (#1163).
- The TUI counts repeated completion notices instead of dropping them (#1163).
- Desktop auto-settle setting copy describes the real blocker (#1163).

### Fixes

- The Windows parent-pid query retries once on a cold-start timeout instead of refusing a teardown (#1160).

## [1.2.64] - 2026-08-25

### Codex

- Pin Codex app-server 0.149.1. Unsandboxed `!` / `/shell` are app-server RPCs with a user-shell chip; follow-ups queue during compaction or review instead of steering a turn that will reject them (#1154).
- `/memory reset` confirms first. Background terminals have an explicit stop. Interrupted or stalled compaction fail-opens instead of wedging the session.

### Prompt settings

- Changing model or provider no longer rewrites approval, sandbox, or fast-mode preferences (#1153).

### OpenCode

- One v2 SDK client. The tracked CLI no longer echoes ADE's prompt into the session (#1155).

### Chats and Work

- GitHub issues attach to a chat alongside Linear (#1147).
- Cursor Cloud fleet view on desktop, iOS, and the TUI (#1146).
- PR pane can auto-open (#1142).
- Work model catalogs follow the prompt-box machine (#1139).

### iOS

- Simulator builds stay on the lane worktree; the drawer reports what it can actually do (#1150).
- Work chat scroll and render performance; stop shipping the whole models.dev directory to the phone (#1148, #1149).

### Fixes

- Project picker recents (#1152).
- Windows brain heartbeat honors `ADE_BRAIN_HEARTBEAT_STALE_MS` (#1143).
- Storage truth chain, suspension-aware watchdogs, runtime leak and updater status (#1140).

## [1.2.63] - 2026-08-20

### GitHub connection

- The GitHub App user credential is renewed through one coordinator per credential store: a process-wide single-flight plus a cross-process lease and backoff ledger persisted inside the credential record. Parallel renewals could previously invalidate the rotating refresh token, after which every process retried the dead token without backoff until GitHub rate-limited the OAuth host (#1137).
- `github.appUserToken.v1` is file-backed and shared by the desktop app, the machine brain, and the CLI; a routed desktop store with a one-time freshness-aware adoption replaces the split safeStorage copy.
- The status model is honest: `credentialState` (missing / authorized / blocked / needs_reauth) is judged by the refresh token, never by the 8-hour access token; a paused renewal shows its retry time with no re-authorize CTA; ADE's own renewal reads as "renewing", not as a failed check; and the App panel gained a Disconnect control.
- OAuth transport errors are typed: HTTP-200 error bodies (`bad_refresh_token`) are read, `retry-after` is honored, a credential is declared dead only on a 401 or a definitive OAuth error code, and the whole refresh exchange is bounded below the lease lifetime.
- The brain watches the shared credential file and force-polls the relay after a re-authorization instead of waiting out its five-minute cooldown.
- A refresh whose store write fails keeps the rotated token in process memory, retries the persist, and never re-POSTs the spent refresh token; the account-session rotation journal likewise survives failed exchanges.

### Updates

- "Check for updates" runs when an update is already staged (#1134), and a manual check no longer discards the update that was already downloaded (#1135).

### Providers

- ADE no longer overrides the user's own provider configuration (#1136).

### Getting help

- Settings gained a Send button beside Diagnostics sharing; previously a report could only be sent from a surface that had already failed.
- Diagnostic reports no longer require an open project: the machine-scoped main log, the most recent project's log, the background service's stdout as well as stderr, and the service definition are all collected.
- The desktop main process now writes a machine-scoped log from process start (`~/.ade/runtime/desktop-main.jsonl`), so startup, deeplink, single-instance and CLI-install events are recorded even when no project is ever opened.
- Linux reports now collect the service journal instead of asking for a macOS log path that never existed there.
- A failed report save no longer claims the report is on disk.

### The `ade` terminal command

- The CLI install now runs once, is skipped when `ade` already resolves from any source, and never re-runs on every launch.

### Fixes

- Report collection no longer blocks the Electron main thread or the brain's event loop on subprocesses (Windows and Linux).
- The Windows installed-product smoke test no longer fails a passing run on a benign cleanup `taskkill`, and its process-ownership checks re-verify identity rather than trusting a recycled PID.
- The account-directory production deploy preflight now checks all four required secrets and both required vars, instead of one secret and one var.

## [1.2.62] - 2026-08-19

### Automatic diagnostic reports

- Failures now send the redacted diagnostic report on their own: project recovery, renderer crash, failed update, pairing give-up, and stuck machine publish.
- Every automatic send announces itself with a message offering View (read the exact report) and Turn off (stop future sends).
- On by default, with a Diagnostics sharing section in Settings and a truthful row in `ade doctor`; turning it off takes effect immediately across the app and the CLI.
- Budgets bound the volume: one report per failure kind per day and a small daily cap per machine, plus a fleet-wide server ceiling that refuses quietly rather than surfacing an error.
- Reports carry the same redaction as the manual report, and a refused or failed send is never shown to the user as a failure.

## [1.2.61] - 2026-08-19

### Account and machines

- Machine identity is anchored to the hardware it runs on, so reinstalling and signing back in reconnects the existing machine instead of stranding a duplicate; existing duplicates are merged.
- Pairing refusals now recover automatically in the background while signed in, and respect a machine you removed on purpose.
- Machine identity is written durably with a backup, and a corrupt identity file is repaired instead of lost.

### GitHub connection

- An unreadable saved GitHub sign-in reports itself as unreadable and routes to Repair, instead of looking identical to a fresh install.
- GitHub outages are distinguished from broken credentials.
- Foreground PR polling no longer consumes the hourly GitHub API quota: failures arm an exponential stand-down, a request reserve is held for user actions, and recovery is automatic.
- Failed check, comment, and review reads are reported as failures instead of rendering as "no checks ran".

### Errors and diagnostics

- Storage and startup failures carry coded, plain-language errors instead of raw system errnos.
- Projects stored in iCloud or Dropbox are detected before they fail.
- One-click "Send to ADE" for the redacted diagnostic report, on the desktop app, `ade report-issue --send`, and `ade code` — working even when the brain is down.

### Machine sleep

- Hosts announce suspend and resume, with a heartbeat-gap fallback, so "Asleep" is stated rather than inferred; machine rows carry battery, charging, and wall-power state.
- A turn interrupted by sleep pauses and resumes in place instead of failing; session deeplinks carry their owning machine and offer to wake it.
- Opt-in keep-awake setting with three levels, default off.

### Work and chat

- Cursor SDK chats recover from an in-stream token expiry by resuming the same agent in a fresh worker.
- Claude chats recover after a session-limit reject without forking, with a quota card and a local-lane fork.
- Cursor forks replay the full fitted transcript instead of a short conversation tail.
- Cursor chats support mid-turn steering (interrupt and continue, or send after turn).
- Chat runtimes no longer outlive the background work that pinned them; background-work elapsed is measured from when the work started, and Settle stays available on background-promoted rows.
- Handoff, the tools pane, Git/diff/terminal, iOS simulator, app control, and browser panels act on the chat's machine rather than the tab's binding.
- The @ mention popover dismisses when its query stops matching.

### Connections and sync

- Unknown-device sync rejection storms are throttled, and a pairing is dropped once every connection hop agrees it is gone.
- Lane PR badges are scoped to the current branch.
- Windows uninstall teardown retries locked files.

### iOS

- Mobile Work session cards polished.
- The iOS app is built and tested on every PR.

## [1.2.60] - 2026-08-17

### Startup and recovery

- A background service that is still starting is no longer reported as a failed setup or a project that cannot be opened, and Repair no longer interrupts one that is booting.
- The `ade` CLI no longer crashes on launch on macOS (missing JIT entitlement).

### Work and chat

- Project creation and opening now land directly in Work.
- Highlighted assistant output can become context chips for the next prompt.
- Import Sessions now reuses ADE-owned session state for more useful recovery flows.
- The new-chat import hint moved below the activity graph so it no longer overlaps the launch shelf, and the wordmark is scaled to match.

### Files

- File navigation and editing work across any connected machine.

### Connections and authentication

- The Connections pane organizes machine states and actions more clearly.
- Session-ticket failures fall back to Clerk sign-in tickets instead of stranding account recovery.

### iOS

- Composer overflow is corrected, the turn-end meter is clearer, and prompt stashes are scoped per project.

### Delivery

- Push relay production deploys now mint smoke credentials and verify authenticated paths.

## [1.2.59] - 2026-08-14

### Connections and sync

- Account-aware machine connections now provide clearer pairing, rename, and recovery states across desktop and web.
- Cursor Cloud sessions mirror into ADE, with presence- and authorization-gated inbound sync.
- Connection errors distinguish authentication, pairing, and runtime conditions; keychain repair no longer silently loses the account session.

### Work and chat

- The terminal client now has a desktop-parity work list for sessions and work rows.
- Model selection follows the machine running the chat and refreshes after Cursor authentication.
- Chat info shows each subagent's own model, with inherited fallback only when no explicit model exists.
- iOS rehydrates mobile CLI sessions from live screen state after reconnecting.

### Activity

- Desktop, iOS, and push surfaces now share canonical activity state and presentation.

## [1.2.58] - 2026-08-11

### Performance

- Chat events are compacted before syncing; heavy PR detail loads on demand instead of pre-syncing to every device.
- Compressed sync frames ship as binary; streamed replies fold before replay (up to 79% less transfer on thread open).
- iOS: instant send echo (including images), stable scroll during history loads, up to 39x faster streaming renders.
- Desktop threads prefetch older history and no longer shift while pages load.
- Fewer git subprocesses per refresh; GitHub requests back off correctly when rate-limited; never-pushed branches skip the API.
- Local database retention with paced deletes; renderer crash auto-recovery.

### Chat

- Per-turn collapsed file-change summaries with lane-relative paths and Undo; live "Editing..." indicator; no per-edit clutter.
- File names in chat open the Files tab in the chat's lane, honoring line numbers.
- Chat mention tags, prompt history, PR pane, usage tracking upgrade, pasted-image compression.

### Agents

- Pi added as a first-class agent harness.
- Background-work liveness (working/monitoring) surfaces on the Work list, top bar, dock badge, and mobile.
- Settle now stops the session's monitors, background shells, and subagent fleets (terminals stay open); unconfirmable stops are recorded visibly; a new turn aborts an in-flight settle.
- Subagent completions reliably wake the parent chat, including scheduler-started turns.

### iOS

- Pairing distinguishes "never paired" from "saved key unreadable" and offers Repair.

## [1.2.57] - 2026-08-06

### Settings

- General now covers ADE's runtime status, project health, CLI access, and privacy; clipboard-paste-into-new-chat moved to Appearance and Updates moved under About.
- Renamed tabs: Lanes, Notifications, Diagnostics, ADE Stats.

### Pull requests

- The GitHub tab redirects and restores selection faster, tracking target history per PR.

### Automations

- Queued schedule triggers are re-validated against the rule's current state before running; disabled, deleted, or rescheduled rules no longer fire on stale schedules.

### Orchestration

- Orchestrator-led chats run under a stricter, provider-native permission profile shared across Claude, Codex, Cursor, Droid, and OpenCode.

### Chat & lanes

- Fixes to remote shell swapping, cross-machine lane state, and lane/PR settlement bookkeeping.

## [1.2.56] - 2026-08-06

### Connections

- A machine with no project open is a full remote host: PIN, phone, web, and desktop pairing all run through the real hello/auth stack, and desktop `sync.*` calls fall through to the machine brain.
- Signing out keeps account-owned pairings and the relay tunnel; `invalid_grant` marks a session dead instead of deleting it; grant rotation is journaled.
- Brain heartbeat plus an identity-checked watchdog kills a wedged brain within ~90 seconds.
- Updates run as one ask-first transaction (app swap, service reinstall, brain restart, health check) with a per-step result and a remote Update & restart action.
- `hello_error` codes are the contract; connect errors are one diagnosed sentence with a one-tap Pair again.

### Activity

- A turn with live background subagents stays "working" instead of publishing as done.
- Items carry a machine-independent id, so cross-machine open works.
- Bulk acknowledgement chunks, aborts on first failure, and reports acknowledged / stale / unreached separately.
- Removing a machine purges its Activity, revokes it, and removes its push and Live Activity targets.

### Pull requests

- Lanes support multiple PRs, linked per chat session, with counts and CI/review state on lane badges.
- Previous-branch PRs remain as lane history; merge actions affect only explicitly linked sessions.

### Providers

- Grok support, plus branding for Gemini, Google Vertex, GitHub, GitLab, and TogetherAI.
- Provider settings rebuilt as a searchable catalog with per-provider connection status and auth management.

## [1.2.55] - 2026-08-05

### Added

- A signed-in machine with no project now publishes itself to your account and dials the relay. Previously the publisher's only snapshot source was a project-scoped sync host, so a headless box with an empty `~/.ade/projects.json` stayed invisible in the account. Cross-platform; a Mac that never opened a project was equally affected.
- `ade setup` owns everything after the `ade` binary exists, as one implementation both installers hand off to: numbered steps with live progress, an honest summary, and a failed step that names the fixing command.
- The download page states the two Windows prompts to expect — SmartScreen and the one-time firewall dialog — and why neither can be pre-authorized by a per-user install.

### Changed

- The this-computer card leads with identity: platform logo, inline rename that writes both the runtime and the account directory, no readiness verdict or route breakdown. Pairing moved behind a disclosure.
- Settings routes derive from the settings manifest via `settingsRouteFor(entryId)` instead of hand-written literals, and a `#hash` now outranks a disagreeing `?tab=`.
- The NSIS installer streams its PowerShell steps instead of buffering them, so the progress bar moves during the work.
- The desktop artifact download resumes via Range across runs, verifies a streamed SHA-512 instead of reading ~1 GB into memory, and serializes concurrent runs behind the shared tools lock.

### Fixed

- `ade connect` failed on every clean install. Both installers registered the brain with `ade serve --install-service`, which inherited an unset `ADE_DEFAULT_ROLE` and came up at `agent`; `ade connect` runs at `cto`. Both now register through `ade brain start`, which pins `cto`.
- `ade setup` verification no longer reports "ADE is ready" for a machine that is signed in but absent from the account.
- The Connections pane and the CLI no longer render the publisher's raw internal skip reason at users; both read one shared state-to-copy table.
- The chat turn timer froze at 0s because the ticker held a detached node after the status line remounted as an expander. Affected every platform and the web client.
- A session with an ended turn but a live background job read as a bare "Working"; it now reports "Background work" with elapsed time. Background shell commands get an in-thread row from first sighting.
- The welcome video's YouTube iframe was rejected at the packaged app's `file://` origin; it is a thumbnail link now, with the renderer CSP tightened to match.
- The installer no longer exits non-zero when an optional post-install extra flakes, no longer emits `node:sqlite` experimental warnings, and launches the desktop app detached so a Windows GUI child does not inherit the console.

## [1.2.54] - 2026-08-05

### Added

- The POSIX installer writes `~/.ade/env` and, with consent, adds one marker-guarded line to your shell profile so `ade` is on PATH in new terminals. Idempotent across re-runs; `ADE_INSTALL_NO_PATH=1` opts out; fish and unrecognized shells get a printed hint instead of an edit.

### Changed

- The "ADE command" settings card moved from Integrations to General.
- README reorganized around the four surfaces (desktop, web, terminal, mobile), with the install section split the same way. Local development detail moved to `docs/development/local-development.md`; CONTRIBUTING condensed.
- Installer and CLI sign-in prompts now say "sign in or create your ADE account".

### Fixed

- `ADE_INSTALL_NO_PATH` is now honored by `install.ps1`; it was documented but unread, and `irm ... | iex` cannot pass `-NoPath`.
- An unset `HOME` with `ADE_HOME` set, or an unwritable env file, no longer aborts the installer after the binary is in place.
- Concurrent installs can no longer interleave their shell-profile edits.
- Under `-NoPath` the printed next-step command is quoted, so it runs when the install path contains a space.
- zsh always targets `.zshrc` instead of a login-shell-only `.zprofile`.


## [1.2.53] - 2026-08-05

### Added

- One-command brain install: `curl -fsSL https://ade-app.dev/install.sh | sh` (macOS/Linux) and `irm https://ade-app.dev/install.ps1 | iex` (Windows), with checksum verification, staged rollback, background-service registration, sign-in, and optional desktop app install.
- `ade connect` — idempotent sign-in → service → machine-publish chain; `ade tools status|ensure|gc` for the shared agent-tools cache.
- Linux brain as a first-class target (x64/arm64), controllable from desktop, web, and iOS.
- Website install dialog with per-platform one-liners, direct downloads, and Homebrew; stable `/install.sh`, `/install.ps1`, and `/download/*` endpoints on ade-app.dev.

### Changed

- Agent CLIs (Codex, Claude Code, OpenCode) are fetched on first run — manifest-pinned with sha512 integrity from the npm registry — into a shared versioned cache instead of being bundled twice per install; downloads and updates shrink by hundreds of megabytes.
- Release packaging is target-only per platform/arch, enforced by pre-build purity gates and post-package size budgets (macOS ≤ 800 MiB, Windows ≤ 900 MiB).

### Fixed

- macOS auto-update crash on oversized archives (Squirrel.Mac CFData 1 GiB doubling cliff): the updater refuses oversized artifacts with a typed error, and CI prevents oversized packages from publishing.
- Cross-platform SSH provisioning of a different-platform machine downloads the exact-version runtime from release assets, checksum-verified, instead of hard-failing.
- Windows file-lock contention handling in the tools cache, per-tool fetch isolation, first-run "downloading" state for agent runtimes, and the packaged app dropped ~590 MiB of never-executed code.


## [1.2.52] - 2026-08-04

### Windows

- ADE runs on Windows as a beta: signed per-channel installers, a no-admin background brain service with a graceful RPC shutdown path, and a beta notice on every launch.
- `ade code` starts — it was launching on a runtime with no TTY and could not resolve its dependencies out of the app archive.
- Claude and Droid prompts are no longer dropped; both were passed on the Windows command line, and Claude's readiness marker never matched under ConPTY.
- Codex sessions are visible and Archive & Reclaim is unblocked; extended-length (`\\?\`) paths made ADE misread its own session directory.
- Known gaps are enumerated in `docs/development/windows-support.md` as degraded, blocked, or unavailable.

### Fixes

- The credential store no longer destroys the account session when migrating to the OS-backed store; migrated keys are pruned instead of left in both stores.
- Session deletes route to the machine that owns the session; switching machines rebinds the current tab instead of opening a second one.
- A CLI or shell launch pinned to another machine is filed under that machine.

### Performance

- The Electron main process no longer blocks ~2s on every status poll, which was the cause of window-drag and button stutter.
- `listLanes` no longer spawns 7 git processes per lane serially (21s per call on a 58-lane machine); it is now bounded-concurrency with single-flight and a short cache.
- Claude slash-command discovery is memoized; each call read 2,760 files.

### Web

- The site hero offers macOS, Windows, and iOS directly; the separate download page is removed.

### CI

- Pull requests no longer build the ~40-minute Windows installer. Pushes to `main` still do, because release packaging requires a green `ci-pass` on the exact SHA.

## [1.2.51] - 2026-08-03

### Web client

- Overhaul the pre-project experience, terminal fidelity, sync-host hardening, and CLI connection states in the hosted web client.

### Lanes

- Every git worktree of a project now auto-appears as a lane and reaps automatically when the worktree is gone from git and disk; ownership is scoped per project.
- Overhaul external-session import across Claude, Codex, Cursor, Droid, and OpenCode; add a durable imported-refs store; remove the legacy attach/multi-attach/adopt UI in favor of the unified lane model.

### Fixes

- Fix `useCopyToClipboard` flashing "Copied" even when the clipboard write failed, most consequential in the secrets panel.
- Fix the Work sidebar occasionally double-listing a session across machines; make session claiming content-scoped instead of machine-scoped.
- Respect the system reduce-motion setting renderer-wide via a global `MotionConfig`.

## [1.2.50] - 2026-08-02

### CI status accuracy

- Require an actual CI producer (or a passing required context) before the checks rollup can render green; add a `not_run` state for commits nothing verified, applied consistently across desktop, iOS, Work chat, Lanes, the graph, the ade CLI, and the TUI.
- Bring the merge checklist, agent-facing RPC summary, PR panes/pills, ade code drawer, and lane summaries onto the same canonical rollup.

### Cross-machine Work

- Fix remote-machine threads not showing their PR badge/header when the global machine selector points elsewhere; pin PR reads to the lane's owning machine.
- Disable a PR-create click that cannot run instead of letting it silently no-op.

### Fixes

- Restore the native editor context menu on macOS right-click.

## [1.2.49] - 2026-08-01

### Activity across ADE

- Rebuild Activity as an all-sessions inbox with priority tiers, filters, detail views, durable acknowledgements, per-machine muting, and consistent desktop, hosted-web, and ADE Code behavior.
- Add iOS background refresh, retry-safe acknowledgement delivery, richer activity rows, hub status, and a multi-session Lock Screen widget.
- Rework the native notch and menu-bar helper with event toasts, counts, hover cards, burst limits, deduplication, and safer presentation behavior.

### Cross-machine Work

- Treat remote CLI sessions as first-class Work sessions across routing, retention, project switching, deep links, stop actions, and error reporting.
- Add per-launch ownership markers so Codex processes cannot be adopted by the wrong machine, while preserving the owning runtime and project for foreign sessions.

### GitHub reliability

- Fail over between healthy GitHub credentials, attribute errors to the credential that handled each request, and recover cleanly from invalid or rate-limited paths.
- Reduce GitHub polling with conditional requests and cooldown-aware refresh behavior without leaving PR state stale.

## [1.2.48] - 2026-08-01

### Questions and settings

- Move blocking questions into a shared composer-anchored surface across desktop, the hosted web client, and ADE Code, with natural-height options, previews, validation, and expandable resolved-answer receipts.
- Reorganize Settings into nine task-focused tabs with per-setting `Cmd-K` search and quieter notification controls.

### Multi-machine and agent work

- Identify local and foreign machines consistently across session rows, command search, lane labels, and running composers, including offline state and handoff guidance.
- Require explicit spawned-agent relationships, report causal completion summaries and delivery failures, and support bounded inspection of registered project chats.
- Keep CTO-launched work off the primary worktree, wire live operator tools across providers, require explicit lanes for mutating Git operations, seed the first CTO turn, and surface CTO attention on iOS.

### Reliability and shipped history

- Terminalize orphaned chat turns after runtime restart, persist brain watchdog diagnostics, and remove periodic identity and port probes from the event loop.
- Heal the account-pairing deadlock between a signed-in iPhone and a previously QR/PIN-paired Mac while preserving valid pinned device trust and restoring failed machine switches.
- Preserve merged and closed PR provenance, merge facts, CI and review context, and frozen lane metadata after lane deletion across desktop and iOS.
- Require every verified quality finding to be fixed or explicitly gated before shipping.

## [1.2.47] - 2026-07-31

### Multi-machine Work

- Give each connected machine a persistent hosted-web workspace with independent project and session routing.
- Preserve the selected destination through project refreshes, machine reconnects, and session updates.
- Keep draft images and other machine-local attachments across machine switches while retaining source-machine ownership and authorization.

### Work state and lane identity

- Show an animated `Naming lane…` placeholder while automatic lane identity is still resolving, reveal the deterministic fallback only on failure, refresh renamed branches live across Lanes, Git Actions, and session hover details, and keep sidebar Working durations anchored to each chat turn.
- Show `Planning` for active plan-mode turns, compact `Working` only for background tasks after foreground work becomes idle, and neutral `Waiting` durations for scheduled wakes.
- Restore grid-membership indicators and single-session PR badges in compact session rows.
- Suppress stale prompt-stash errors only when their captured local project is no longer authorized.

### Agent and GitHub reliability

- Scope packaged ADE skills to each supported agent session, preserve user-modified legacy copies, and expose `ade skill list/show` as the universal fallback.
- Prefer explicit environment and GitHub CLI credentials before a stored PAT, keep the GitHub App read-only and dedicated to real-time PR updates, avoid false classic OAuth scope errors for App authorization, and render App rate limits as a concise cooldown instead of a raw relay error.
- Clear an explicit `Needs you` hand-raise when the user replies during an active turn, keep agent-to-agent steers from dismissing it, and give bundled agents concrete `note` / `ask` / snooze lifecycle rules so blocked idle chats do not appear Done.
- Keep agent-authored Work status lines glanceable by normalizing them to 3–6 words and at most 72 characters while preserving full blocking questions in `ade chat ask`.

## [1.2.46] - 2026-07-30

### GitHub stacked pull requests

- Replace the legacy Queue PR workflow with native GitHub stacked pull requests and GitHub-owned stack merging.
- Add durable stack reconciliation across REST reads, webhooks, retries, refreshes, restarts, rebases, merges, and unstacking.
- Show stack position, readiness, base branch, and full-stack context in the PRs tab with direct GitHub links.
- Carry stack membership through Work chats, session rows, lanes, PR badges, the hosted web client, `ade code`, and iOS.
- Add first-class `ade prs stack` commands through both headless and desktop-connected CLI paths.
- Update the bundled PR workflow skill so agents can propose reviewable stacks and ask whether to use one lane per PR or delegated execution.
- Remove legacy Queue PR services, routes, actions, storage, UI, tests, CLI commands, and documentation.

### Work and reliability

- Keep subagent completions attached to the active parent turn and refine session lifecycle rendering in the Work sidebar.
- Generate clearer task-derived lane names and keep plan-mode header icons stable.
- Add explicit automatic update preferences, fix tracked Codex initial prompt delivery, and remove stale remote-connection notices.

## [1.2.45] - 2026-07-30

### Sessions and attention

- Base attention and settlement on explicit provider lifecycle state instead of inferring it from incidental terminal or process signals.
- Preserve settlement provenance through desktop, iOS, `ade code`, CLI, operator actions, and remote-session synchronization.
- Align session cards, lifecycle controls, lane projections, and restored remote sessions on the same canonical state.
- Stop settled push runs at the provider's next safe resting boundary and read live runtime state before settling.

### Automations

- Coordinate scheduled automation claims across concurrent runtimes so one occurrence creates one run.
- Reuse persisted occurrence records through restart and retry paths instead of enqueueing duplicates.

### Deployments

- Apply pending Account Directory D1 migrations before deploying the production Worker.

## [1.2.44] - 2026-07-29

### Mobile connections
- Race LAN, Tailscale, and ADE Relay in one staggered race instead of trying relay only after the direct routes exhaust a 10s budget.
- Remember the winning route per network (relay included, previously excluded) and deprioritize endpoints that just failed.
- Skip LAN candidates when no LAN interface exists rather than burning a socket timeout on cellular.
- Complete the replacement connection before dropping the current one, and only roam to a strictly better transport; idle phones were replacing their own healthy relay connection every 30-70s.
- Upgrade back to LAN or Tailscale when Wi-Fi returns instead of staying on relay.
- Fetch the relay credential concurrently with the socket open, and give a cold Durable Object a realistic readiness window instead of double-dialing it.

### Pairing and adoption
- Keep both the old and new pairing secret valid until the phone confirms the rotation, so a dropped re-pair can no longer brick a working pairing.
- Race account-adoption routes instead of walking lan -> tailnet -> relay at 8s each.
- Latch auto-reconnect off only on an explicit user disconnect, not on any failed attempt.
- Count PIN failures per device with 10 attempts and a 2-minute cooldown; a global bucket previously blocked every device for 10 minutes.
- Apply a staged re-pair's privilege reductions immediately while elevations still wait for proof.
- Replace one opaque "Sync authentication failed" with fourteen actionable messages.

### Connection UX
- Name the active transport (via LAN / via Tailscale / via ADE Relay) in settings and the hub.
- Render a syncing-but-usable connection as Connected instead of an amber Connecting.
- Show live reachability instead of stale "recently reachable" text beside a connected badge.
- Add machine rename across desktop, iOS, and the `ade` CLI, stored as a custom name that survives heartbeats.
- Default the hub to collapsed except the active project, persist per device, and widen the machine chip.
- Show the iOS build number alongside the marketing version.

### Performance
- Negotiate deflate compression on the sync protocol: ~3x on lane and PR payloads, ~2x on chat history.
- Hydrate lanes, sessions, and pull requests concurrently on project switch.
- Restore the previous project and pane on foreground instead of returning to the hub.
- Remove the 192-line transcript ceiling with continuous top-anchored paging.
- Cut idle background load ~2x when visible and 6-19x when hidden; gate foreign-machine polling on visibility.
- Split TUI lane-status polling cadence.

### Reliability and security
- Register the relay tunnel only from the process holding sync authority; a second brain could otherwise fight the first indefinitely and silently disable relay.
- Handle relay eviction explicitly with a floored, decorrelated backoff instead of an immediate redial war.
- Dim offline machines instead of removing their lanes and chats after a brief blip.
- Report a protocol version mismatch explicitly rather than failing silently into a 15s timeout.
- Restrict WebSocket upgrades by path and origin, and partition DPoP replay nonces per device.
- Chunk oversized iOS envelopes, add chunk reassembly timeouts, and support chunked envelopes in the hosted client.
- Validate deep-link scope components, keep endpoint failure memory on desktop, and report app lifecycle to relay presence.
- Preserve monotonic chat event sequences across host rehydration.

## [1.2.43] - 2026-07-29

### Proof and chat cards

- Rendered captured proof beneath the turn that created it and added end-to-end recovery, deletion, pruning, ownership transfer, and storage cleanup across clients.
- Hardened artifact ingestion with lane authorization, real-path confinement, secret and file-type checks, atomic rollback, and retry-safe cleanup.
- Unified chat-card layout, timing, actions, CI degradation, and subagent identity while preserving rich cached state through partial failures.

### Chat history

- Fixed transcript hydration, retained runtime pinning, reconnect recovery, and event ordering across desktop, hosted web, iOS, and `ade code`.
- Preserved TUI events during hydration by capturing the history watermark before replay.

### Multi-machine Work

- Hid unreachable machines, lanes, and chats after a reconnect grace period while retaining the state required for safe divergence checks.
- Stabilized machine eligibility, runtime ownership, late-read handling, lane controls, filters, ordering, and PR context across refreshes and project changes.

### Attention and analytics

- Completed account-scoped Attention routing across desktop, hosted web, iOS, the native notch helper, and push delivery.
- Hardened push-relay authentication, migrations, expiry handling, and deterministic CI fixtures.
- Improved quota-safe PostHog activation analytics, identity lifecycle, and event ordering.

## [1.2.42] - 2026-07-28

### Attention

- Added one account-wide Attention model across desktop, the native MacBook notch helper, notifications, iOS, widgets, and Live Activities.
- Added exact machine/project destinations, acknowledgements, privacy and motion preferences, physical-notch detection, and virtual-notch/menu-bar fallbacks.
- Made Live Activity registration and delivery device-scoped and retry-safe, and kept notch snapshots current while Electron is hidden or minimized.

### Work and sessions

- Compacted settled and snoozed lanes without hiding sessions that need attention, and persisted Work/Lanes view state per project and machine.
- Filed chats created on another machine directly under their owning machine instead of showing a transient duplicate UUID lane.
- Reconciled foreign optimistic rows across stale refreshes and deletion, with the same quiet settled rendering used for local lanes.
- Fixed runtime chat-history requests that could silently discard paging options across desktop and `ade code`.

### Lanes and storage

- Added safe Archive & Reclaim and lane restore flows with conservative active/dirty/unmerged guards, exact path and branch verification, and cross-process locking.
- Added a Storage settings review surface with lane sizes, ages, ownership, reclaim estimates, and concrete blocked reasons.

### Prompt stashes

- Added atomic text-and-image stash/restore with thumbnails, viewport-safe menus, runtime-pinned image reads, and cleanup protection for live stash files.
- Hid the stash control when both the composer and stash list are empty and withheld machine-local attachment paths off-origin.

### Reliability

- Hardened account Attention D1 trigger validation and installation so remote migrations use the supported SQL ingestion path.
- Preserved stable session-scope denial reporting while retaining worker isolation and older-host compatibility.

## [1.2.41] - 2026-07-28

### Chat history

- Added complete older-history paging across desktop, hosted web, iOS, and `ade code`, using append-stable byte cursors and bounded recent snapshots.
- Preserved retry cursors across transient failures, kept foreign-project reads bound to their authorized scope, and added sliding-window behavior for very large transcripts.
- Restored visible chat minimap ticks and kept near-top history loading responsive across short and long conversations.

### Prompts and proof

- Added synced prompt stashes so useful composer text can be saved and restored across connected ADE clients.
- Surfaced computer-use proof inline with chat while preserving artifact ownership and access controls.
- Kept drafts, new chats, and existing sessions pinned to the explicitly selected machine.

### Multi-machine Work

- Unified same-repository checkouts across machines while retaining explicit machine identity and availability.
- Restored foreign-session context menus, lifecycle controls, lane actions, and chat routing throughout Work.
- Tightened project, lane, and session routing so navigation does not silently rebind the active machine.

### Mobile

- Compacted iOS Claude chat controls to leave more room for the transcript and composer.
- Added bounded, cursor-paged older history for project, personal, and foreign quick-look chats.

## [1.2.40] - 2026-07-27

### Projects, machines, and lanes

- Grouped same-repository checkouts into one project tab with a connected-machine switcher.
- Unified Work chats across connected machines and routed each chat, transcript, terminal, attachment, and action to its pinned machine without rebinding the window.
- Added machine-aware lane creation with repository availability and disk headroom, plus a guard for pushes that would hide a newer same-branch commit on another machine.
- Centralized repository and machine identity so remote caches, recent projects, tabs, lanes, and chats resolve the same project consistently.

### Pull requests

- Redesigned the PR overview into persistent, resizable rails with a pinned merge block and more space for comments and checks.
- Added Graph, List, and Failures views derived from the exact workflow YAML, including matrix collapsing, live step state, stale-head detection, failing-step excerpts, and guarded reruns.
- Added durable PR event cards for CI, reviews, conflicts, merge readiness, and merges across desktop, iOS, and `ade code`.
- Fixed GitHub rate-limit classification and stopped live PR polling from rearming its own high-frequency refresh window.

### Chats, files, and agents

- Made chat file paths reveal the correct file in the workbench and added a constrained HTML preview with source access.
- Upgraded the Claude Agent SDK harness with authoritative context metering, queue-aware stop, and an eight-second Undo action across clients.
- Added configurable and PR-aware session settlement behavior without marking unfinished sessions complete.

### Updates, sync, and mobile

- Prevented native updates from force-quitting before staging completed and added richer install, retry, and status reporting.
- Improved sync ownership validation, stale connection reclamation, diagnostics, and pairing identity continuity.
- Reduced iOS chat reopening latency and duplicate snapshot work with retained subscriptions, bounded retries, and lighter transcript rendering.

## [1.2.39] - 2026-07-27

### Work session lifecycle

- Added synced snooze and wake controls across desktop, iOS, hosted web, `ade code`, ADE CLI, and operator tools.
- Surfaced snoozed sessions early for approvals, newer failures, completed turns, and failed session exits.
- Added explicit settle and keep-active overrides with consistent validation, rollback, and bulk-action behavior across clients.

### Chats

- Made large-chat switching paint from byte-bounded caches while retaining hidden-chat subscriptions briefly to keep cached views current.
- Restored per-chat scroll position and added a new-message jump control for conversations that are not pinned to the live edge.
- Added an authoritative older-history signal across desktop, iOS, and `ade code`, removing false retry banners and protecting history during remote transitions.
- Replaced the message minimap with an accessible tick rail and added gradient collapsing for long user messages.
- Consolidated normalized tool-call telemetry into active and completed activity disclosures while preserving narration, chronological file changes, timestamps, and run duration.
- Aligned activity grouping and access across desktop, hosted web, iOS, and `ade code`, including turns with missing or mixed identifiers.

### Handoffs and imports

- Made disabled cross-machine handoffs list concrete blockers, report behind or diverged branches, and offer a destination-validated fast-forward repair.
- Displayed the model, reasoning, fast mode, and permissions that will actually be applied on the destination machine.
- Cleaned imported-session previews by removing provider wrappers and duplicate Codex mirror records, preserving started/latest anchors, and keeping bounded transcripts keyboard-scrollable.
- Hid cross-machine fork actions for providers that cannot complete them.

### Pull requests and lanes

- Redesigned the chat PR pane title bar and create flow with branch direction, ahead/behind state, target selection, and chat-title defaults.
- Persisted PR-pane state per chat through navigation and temporary remote disconnects.
- Detected lane branch drift and added guarded switch-back or keep-current-head actions.
- Matched PRs by head repository owner so same-named branches from other forks cannot attach to a lane.

### Reliability

- Prevented closed terminal streams from terminating the app and isolated Claude capability checks from user MCP servers.
- Sorted settled session tails by settle time and tightened lifecycle request/result handling across local, remote, web, TUI, and iOS paths.

## [1.2.38] - 2026-07-27

### Workspace

- Removed the Run tab and managed-process subsystem across desktop, hosted web, iOS, ADE CLI, and `ade code`.
- Added upgrade cleanup for retired process tables, CRDT metadata, and legacy run-shell sessions so older peers cannot restore removed state.
- Moved the reusable project welcome surface into project navigation.

### Chats

- Preserved streamed assistant text verbatim across interleaved non-content events and whitespace-only fragments.
- Prevented whole-message transcript renditions from duplicating matching live fragments on mobile.
- Kept transcript event sequences monotonic after restart so pending chat events hydrate reliably.

### Mobile

- Persisted per-session chat and question drafts and clear them only after host acceptance.
- Bounded, scrollable, minimizable pending-input cards with keyboard dismissal controls.
- Stabilized pending-input identity to prevent dropped or duplicate question cards.

### Desktop

- Made the new-chat hero logo shrink in short windows instead of clipping the logo and activity content.

## [1.2.37] - 2026-07-25

### Chat delivery and recovery

- Persisted accepted, processed, and unprocessed message state so a relaunch cannot make an unstarted turn look successful.
- Added **Run next**, **Edit**, and **Dismiss** to unprocessed messages, backed by a crash-safe dispatch receipt that avoids unsafe automatic retries.
- Shared the provider-neutral recovery contract across desktop, iOS, the hosted client, and `ade code`, with compatibility for older Codex hosts.
- Collapsed routine moderation checks and repeated optional MCP notices while preserving actionable integration failures.

### Machine connections and continuity

- Standardized account-machine routing on LAN → Tailscale → Relay across clients, with bounded attempts and truthful route diagnostics.
- Extended signed account adoption across reachable routes and offered nearby PIN pairing when adoption cannot complete.
- Preserved hosted and personal chat identity and history through remote-project switches, machine changes, and reconnects.

### Mobile

- Reworked PR detail into a readable single-column flow with native GitHub Markdown, chronological activity, review threads, checks, and merge controls.
- Made lane deletion dismiss immediately after host handoff, retain an updating placeholder, and return navigation cleanly while cleanup finishes.

### Models and browser

- Canonicalized Claude Opus 5 and migrated Opus aliases across desktop, iOS, OpenCode, Droid, and `ade code`, including supported reasoning tiers and controls.
- Made built-in-browser popups managed tabs with correct background activation, closure, selection, and inspection cleanup.

## [1.2.36] - 2026-07-24

### Account connections

- Fixed the "Unknown cipher" account-connect failure: sealed adoption now negotiates its AEAD (ChaCha20-Poly1305 or AES-256-GCM) inside the signed identity challenge, with the byte-identical legacy path preserved for older apps and iOS.
- Connecting to a Mac running an older ADE reports that plainly instead of failing cryptically on every route.

### Brain reliability

- Event-loop watchdog: a blocked brain (>15s) records a breadcrumb and restarts cleanly in seconds, with an in-app recovery notice; sleep/wake is never mistaken for a freeze.
- Freshness self-monitor: the brain stat-checks its installed code every five minutes and restarts itself onto new code when idle — stale brains can no longer persist.
- Verified handover: repair confirms the predecessor died and released its sync ports; zombie listeners are reaped with PID-reuse guards; port drift triggers immediate republish.
- Protocol compatibility window: newer brains connect normally instead of being quarantined.
- Cancellable slow paths: transcript pulls, GitHub calls, and provider probes observe abort signals; GitHub body reads are time-bounded; sync commands over five seconds log their action name.

### Updates

- Transactional installs: aborted updates roll back fully and surface a "didn't finish — restart to retry" banner; a hung quit escalates after ten seconds once consented.
- Idle auto-apply with a cancelable countdown; declined cancels restore the countdown honestly.
- Truthful version reporting: running vs installed vs latest for both app and brain (pid, sync port), downloaded-vs-installed distinction, and machine-card route-publish health.

### Diagnostics

- New `ade doctor`: one read-only health table covering versions, wedge history, sync-port ownership, publish health, relay, and account state.
- Publish pipeline: per-leg budgets and honest timeout classification; caller-isolated, cancellable token refreshes; bounded response reads.
- The brain writes structured rotating JSONL logs with timestamped stderr mirrors; account-directory Worker observability enabled.

## [1.2.35] - 2026-07-23

### Work sidebar: settled thread lifecycle

- Added a quiet Settled tier for finished threads (agent-declared via `ade chat settle`, user single/bulk with undo, or clean CLI exit) with a hollow status dot, collapsed sections, per-lane tails, and a "Show settled" filter; new user activity un-settles instantly and scheduled wakes re-settle at rest.
- Split attention into a loud tier (questions, approvals, `ade chat ask` — badge, notification, Dock badge) and a quiet "your move" tier for ordinary turn ends; chats whose turn dies on a runtime error now surface red.
- Added the agent-writable status surface: `ade chat note` (card status line replacing the raw output preview), `ade chat ask` (escalation), `ade chat settle/unsettle` — injected into all SDK chat providers and tracked CLIs, with clickable PR/Linear references in notes.
- Recorded settle/unsettle as product usage under the existing analytics taxonomy, synced the lifecycle to iOS and the `ade code` TUI, and fixed the Work TASKS pane dropping task updates from background agent turns.

### Machine connections

- Detected "zombie" Relay control sockets with a relay-answered JSON keepalive, reconnecting within minutes when Cloudflare silently loses the host's registration (previously the host could look healthy for hours while every incoming connection was refused).
- Verified the full Relay path end-to-end by self-dialing this machine's own connect route after every control open and bridge validation, and published the Relay endpoint to the account directory only after that probe passes; `ade sync status` and `ade doctor` now report the honest end-to-end verdict.
- Introduced the sealed `ade-adopt-v1` adoption handshake: machines publish an ed25519 identity key in their directory row, sign the adopting client's challenge over an ephemeral X25519 exchange, and exchange account credentials ChaCha20-Poly1305-sealed — enabling account adoption to fall back from Relay to Tailscale and LAN routes on desktop, `ade code remote`, and iOS.
- Surfaced account-machine connect failures in the desktop Connections panel and iOS (previously silent), with live route stage text, a connected-via route/latency note, and a one-tap jump into Nearby + PIN pairing when the machine is discoverable locally.

### Relay recovery

- Kept real Relay pipe and local-listener setup failures fail-closed for the current connection generation until a fresh tunnel is fully ready.
- Preserved an already-ready Relay route when a secondary connection attempt fails, while republishing directory state when the active route becomes blocked or recovers.
- Made sync status distinguish current bridge blockers from historical connection errors so reachability is reported truthfully.

### Orchestration

- Made worker delegation idempotent with a transactional outbox and event-driven completion; added the light-plan lifecycle and evidence UI.
- Ran finishing commands under a sandbox allowlist and made scheduled follow-ups upsert instead of duplicating.

### Mobile

- Fixed live chat hydration across projects, image attachments across composers, transcript deduplication, scheduled-work timing, exhausted reseed retries, and far-behind replica compaction.

## [1.2.34] - 2026-07-22

### Web client and sync

- Bounded initial chat hydration, prioritized visible conversations, and replaced broad startup replay with invalidation-only synchronization.
- Isolated project handoff generations, retired abandoned streams, and bounded subscriptions, transcript cursors, artwork, invalidation hints, and inactive project scopes.
- Renewed relay leases in the background and preserved verified secure routes when cloud presence is temporarily stale.
- Kept peer changes, transcript polling, role transitions, and sync-host handoff progressing while foreground chats hydrate.
- Updated desktop and CLI WebSocket parsing to bound fragmented-frame memory use, and refreshed the hosted router and project YAML parser to their patched compatible releases.

### Terminals and mobile

- Made iOS terminal snapshot recovery atomic and retained live bytes that arrive while a snapshot is being applied.
- Restored grouped Work tool activity and stable post-hello synchronization state.

### Desktop and sessions

- Coalesced and bounded project switching, lane snapshots, cleanup work, GitHub probes, and runtime process discovery under load.
- Single-flighted initial project registration so concurrent terminal input cannot amplify runtime startup work or lose input ordering.
- Moved historical usage aggregation into SQLite and isolated workers to reduce main-process memory and event-loop pressure.
- Restored exact model, reasoning, fast-mode, and permission controls for imported and resumed Codex chats without broadening access.

## [1.2.33] - 2026-07-21

### Connection reliability

- Coordinated rotating account credentials across desktop and background runtimes, rejected invalid saved sessions cleanly, refreshed directory authorization after 401 responses, and kept verified secure routes usable when cloud presence was stale.
- Made relay readiness, authorization renewal, reconnect fallback, and socket replacement atomic so a client cannot report connected before its data path is usable.
- Scoped terminal snapshot timeouts to the request and re-windowed overdue change batches without closing the peer socket or losing its cursor.

### Chats and sync

- Replaced unbounded chat-active deferral with fair, aged stream budgets so chat traffic cannot indefinitely starve session and database changes on slow links.
- Preserved late-ack safety and bounded database catch-up on iOS; surfaced the host-observed connection transport instead of a preferred-but-unused candidate.
- Enforced Cloudflare's actual WebSocket frame ceiling and hibernation-safe relay socket handling.

### Terminals

- Replaced the fatal 16 MiB transcript cap with crash-safe rolling retention and monotonic logical UTF-8 offsets.
- Added authoritative bounded terminal snapshots, ordering barriers, gap repair, overlap deduplication, and request-scoped recovery across the host, web client, and iOS.

## [1.2.32] - 2026-07-20

### Web client

- Login-path bundle cut from ~4.7 MB to ~250 KB with a build-time budget guard; hashed assets cache immutably; instant HTML splash and preconnects.
- Sign-in and the machine directory render immediately; IndexedDB maintenance is batched, bounded, and recoverable (no more indefinite "Starting ADE").
- Dead-connection watchdog, split transport/hello timeouts, overlapped credential preparation, and accurate relay close-code errors.

### ADE Relay

- Native ping/pong liveness on the Mac's relay control socket; half-open sockets after sleep or network changes recover in seconds.
- Failed connection opens are rejected in under a second via new reject signaling; close codes survive the relay boundaries.
- Machines publish directory availability immediately on relay-readiness transitions; idle relay objects stop scheduling needless sweeps.
- Directory listings are bounded and expose Server-Timing.

### iOS

- Classifies the relay's new close codes for smarter retry behavior.

## [1.2.31] - 2026-07-18

### Added

- iOS: connect, reconnect, and disconnect your Linear workspace from the Linear pane's new settings gear, using a native worker-bounce OAuth flow or an API key, with the workspace logo and status shown and controls gated for older hosts.
- Desktop: the Linear connection card now renders the workspace logo.

### Changed

- Rebuilt the Providers settings panel with runtime cards, fully-managed OpenCode subscriptions, Kimi, and custom providers.
- Added a Storage doctor and Storage tab health surface; eliminated ingress-payload bloat.
- Overhauled iOS pull-requests reliability, performance, and UI.

### Fixed

- Glitchy fork and brief handoff: seeding lag, phantom duplicate sessions, and a false 30-second timeout (ADE-122).
- Mobile settings and live provider usage.
- Claude context-usage card spamming the chat thread.
- Smart-link chip brand logos and paste centering.
- Packaged builds now ignore development Clerk configuration.

## [1.2.30] - 2026-07-17

### Fixed

- Web client no longer times out connecting to your Mac over the account relay; Files and PRs tabs load quickly via cached, coalesced reads instead of lagging per round-trip.
- Web client keeps its session across reloads, shows account identity (name and avatar) instead of a raw id, and no longer crashes right after connecting.
- Connections "This Mac" card always describes the local machine even when the window is remote-bound, scopes pairing-code management locally, and stays populated when a routed runtime is offline.

### Changed

- Relay machine-key rotation writes credentials as one atomic pair under a live-owner lock, and the relay claim is scoped to the machine identity, so concurrent brains can't clobber each other's relay connection during rotation.

### iOS

- Connection reliability improvements to how the iPhone client reaches your Mac over the relay.

## [1.2.29] - 2026-07-17

### Added

- Manage lanes without leaving the Work tab — create, switch, and clean up lanes inline.
- Usage panel links out to each provider's own usage dashboard.
- Smart-link preview badges promoted to a primary surface in the composer and messages.

### Changed

- Rewrote PR freshness: event fan-out, relay WebSocket push, unified status badges, and smoother PRs-tab transitions so PR state tracks GitHub in near real time.
- Durable scheduling (crons, wakeups, loops) now spans runtimes and retains job ownership across local and remote.
- Updated to Claude Agent SDK 0.3.211; pinned the Codex app-server to 0.144.5 with forward-compatibility for 0.145 across desktop, iOS, and the TUI.

### Fixed

- Connection reliability fixes and UX polish across desktop, web, and mobile clients.

### Security

- Verify SHA-256 of downloaded build artifacts before use.
- Use strict host matching for OAuth provider detection.
- Require a per-boot bearer token on the loopback TCP RPC listener.

## [1.2.28] - 2026-07-16

### Added

- Account page now shows the signed-in identity with a real profile picture, lists your Macs with this Mac pinned first, and supports removing a machine from your account.
- Connections panel gained a persistent "This Mac" card that owns the pairing code and phone QR code, plus revoke-with-confirmation for paired phones and browsers.

### Changed

- ADE Relay now follows account sign-in with no separate toggle; machines that previously disabled the relay are re-enabled by this release. Direct Wi-Fi/Tailscale routes remain preferred.
- The hosted web client is account sign-in only; PIN pairing and the /pair route were removed (previously paired browsers keep working).
- iOS connect flow now leads with account sign-in, followed by QR scanning and nearby discovery.
- Sign-out asks for confirmation and states plainly that directly paired devices stay connected.

### Removed

- User-facing pairing links, manual address+PIN entry (desktop and iOS), the `ade sync relay` command, and the machine-list Share card. The current Mac no longer appears in its own remote-machine list.

## [1.2.27] - 2026-07-14

### Added

- Added per-job scheduled-work management across Settings, Chat Info, ADE CLI/Code, and paired iOS Work chats.

### Changed

- Claude cron jobs, wakeups, and loops now retain their Claude Agent SDK session ownership across ADE persistence, with provider-confirmed cancellation for current owners and immediate quarantine during session rollover.
- Scheduled-work reconciliation now refreshes active recurring ownership, retires fired one-shots, prunes terminal history, and migrates legacy provisional rows safely.

### Fixed

- Stale scheduled-work mirrors can no longer keep injecting prompts into a superseding chat after compaction or relaunch.
- Legacy and orphaned jobs remain recoverable without allowing a busy or unavailable provider to block chat archive or deletion.
- iOS preserves transcript-derived scheduled work when the managed snapshot is empty and uses authoritative managed state when available.

## [1.2.26] - 2026-07-14

### Added

- Added one durable built-in browser profile per ADE installation, with persistent sign-ins and site data, independently restored tab collections, profile diagnostics, origin approvals, and authenticated agent access.
- Added consent and opt-out controls for capped, allowlisted product analytics across desktop, CLI, iOS, and web surfaces.

### Changed

- Markdown Source and CSV/TSV Source are now editable with the same save flow as code, while large directories page incrementally and bounded Files caches keep long-running sessions under control.
- Opening a linked worktree now offers to attach or jump to its lane in the owning project, including through the native Open Repository dialog, and existing worktree-as-project entries can be consolidated.
- Model pickers now share project-scoped provider authentication state; compact permission/send controls and directional reasoning transitions improve smaller chat layouts.
- The iOS usage activity carousel now uses a compact chart selector and tighter mobile spacing.

### Fixed

- Codex, OpenCode, and Cursor subagents now follow provider-native child lifecycles instead of being synthesized as stopped when a parent turn ends.
- Weekly and five-hour usage meters remain correctly classified when providers reorder quota windows.
- Deferred iOS composer focus transitions prevent a SwiftUI update from freezing the main thread during send.

## [1.2.25] - 2026-07-13

### Changed

- Typing in the chat composer no longer re-renders the conversation transcript behind it, keeping input smooth in long or busy threads.
- The Work grid now marks only the focused tile active for keyboard input while every visible tile keeps streaming, reducing idle CPU with many chats and terminals open.
- Expired Claude cache-TTL badges now clear their one-second timers instead of running them indefinitely.
- The top-bar resource-pressure meter samples CPU and memory asynchronously instead of synchronously blocking the main process, and attributes process load to disjoint roles (ADE app, provider agents, shells/terminals) in its tooltip.

### Fixed

- Runtime RPC request timeouts are isolated so a slow or unresponsive runtime connection no longer stalls unrelated requests.

## [1.2.24] - 2026-07-13

### Added

- Settings → Storage dashboard showing ADE-owned data by category, including leftover data from archived and deleted lanes, with preview-and-confirm cleanup.
- A quiet top-bar storage indicator that warns before storage gets tight and pauses new agent work only at critical capacity.
- A full-screen, plain-language project-open recovery flow with one-click repair.
- Lossless background compression of old, inactive chat and terminal history (still searchable and openable).

### Changed

- Redesigned chat handoff with a two-card menu, per-runtime forking, and cross-machine fork transport.
- Polished the CTO experience across desktop and iOS.

### Fixed

- A full disk during a database save can no longer leave a project that refuses to open; migrations are crash-safe and self-heal on the next launch.
- Chat metadata and provider thread pointers are written atomically, so an interrupted save can no longer lose a chat's history.
- A provider session that cannot be resumed no longer silently starts a blank thread; the chat keeps its transcript and offers explicit recovery actions.
- Made chat recovery steadier and bounded Codex usage scans so they no longer spike memory.

## [1.2.23] - 2026-07-12

### Changed

- Kept context usage accurate after compaction across desktop, ADE Code, and iOS.
- Strengthened Claude SDK turn lifecycle and steering for active turns, scheduled work, and subagent activity.
- Preferred independently installed Git over Apple's license-gated Git on macOS, including login-shell discovery.

### Fixed

- Moved project-transition failures from a truncated top-bar pill to a full-width, wrapping, dismissible alert.
- Explained that Apple's Xcode license prompt comes from the Git executable rather than ADE's iOS Simulator or code-signing features.
- Preserved complete remote project-add errors on iOS instead of limiting danger messages to three lines.

## [1.2.22] - 2026-07-11

### Changed

- ADE's Claude Agent SDK chats now behave like Claude Code, with correct subagent counts and no chats stopping at turn boundaries.
- Brought the iOS Work composer to parity with desktop typed-trigger behavior.

### Fixed

- Removed a leaked duplicate `claude --resume` background process from ADE Claude chats.
- Stopped a stale-credentials token-refresh storm that could rate-limit the Claude usage endpoint.
- Fixed chat keyboard dismissal on iOS.

## [1.2.21] - 2026-07-10

### Changed

- Redesigned the Stats activity module and aligned the iOS Work activity carousel with the expanded usage model.
- Kept desktop IPC, ADE CLI sync, and iOS remote models in parity for activity data.

### Fixed

- Fixed usage activity history and lifetime totals across refreshes, restarts, and paired machines.
- Added end-to-end and cross-client regression coverage for the corrected usage accounting.

## [1.2.20] - 2026-07-10

### Added

- Cross-machine session handoff to move an active session between paired machines.
- Machine-level Chats tab with a redesigned projectless-chat flow.
- Per-source Automations delivery warnings, an actionable trust banner, and per-source brand identity.
- Mobile chat UI overhaul: staged send, question cards, and artifact cards, plus an iOS usage/activity carousel.
- GPT-5.6 Max reasoning across ADE.

### Changed

- Claude chat: scalable actions pane, copy-turn, full-fidelity transcript view, and chat tags.
- Desktop auto-update now surfaces disk-space failures and recovery steps.
- Files tab is always editable; removed view-only mode.

### Fixed

- Fixed Claude chat end-chat teardown and added SessionStore self-heal.
- Made usage refresh reliable and lifetime totals accurate across clients.
- Fixed remote workspace-id staleness that could strand paired machines.
- Restored copying from macOS CLI terminals.
- Fixed Linear batch launch readiness and blank chats.
- Made Codex app-server failures recover automatically.

## [1.2.19] - 2026-07-10

### Added

- Remote sync between paired desktops so lanes, chats, and actions stay in step across machines.
- Automations engine with Linear/GitHub webhook ingress, a lane lifecycle engine, production unlock, and a rebuilt Automations tab.
- Projectless personal chats across desktop, CLI, and iOS.
- GPT-5.6 model family and Codex 0.144 support across chat, CLI, and background AI.
- Cross-client ADE stats and activity charts, including an iOS usage/activity carousel.

### Changed

- Overhauled the Claude chat lifecycle: two-row subagent transcripts, honest schedule reporting, durable wakeups that survive restarts, and refined iOS Work chat composer/timeline/message surfaces.
- Simplified and centered the post-update modal.

### Fixed

- Fixed a chat streaming text-splice bug in the Claude chat lifecycle.
- Fixed imported CLI sessions resolving to the Primary project.
- Rescued web-client pairing and marketing surfaces.

## [1.2.18] - 2026-07-09

### Changed

- Carried forward the per-architecture macOS release workflow, chat launch-control polish, terminal file-change review improvements, and redesigned iOS Work model picker from v1.2.17.

### Fixed

- Fixed per-architecture macOS packaging by allowing the after-pack hook to keep the runner-built `cpu-features` native addon when universal staging inputs are absent.

## [1.2.17] - 2026-07-09

### Changed

- Restored the macOS desktop release path to per-architecture arm64 and x64 updater assets instead of universal updater ZIPs.
- Improved chat permission mode and reasoning effort controls across desktop launch surfaces, PR resolver launch controls, native launch helpers, and mobile-facing action summaries.
- Redesigned the iOS Work model picker with clearer provider, permission, and reasoning-effort affordances.

### Fixed

- Improved terminal-driven file-change review so the primary action and supporting state are clearer across desktop and ADE Code.
- Improved provider sign-in recovery from Claude/model empty states and settings flows.

## [1.2.16] - 2026-07-08

### Changed

- Improved chat peer-message normalization, handoff notes, Codex goal state, and subagent activity parity across desktop, ADE Code, and mobile.
- Improved session stale, stopped, waiting, and running state handling across desktop and iOS Work surfaces.
- Improved iOS Work and Linear flows with refreshed mobile-created sessions, restored start-chat keyboard focus, and more reliable Linear backlog loading.

### Fixed

- Fixed packaged desktop Cursor SDK worker startup by resolving the worker through the packaged Node path and seeding/signing/permitting/pruning arch-specific native payloads for universal macOS packaging, including native addons, runtime archives, and install-time shims.
- Fixed relay-backed chat streaming backpressure so busy remote sessions are less likely to drop or stall output.
- Kept App Clip release metadata and deployment settings aligned for App Store validation.

## [1.2.15] - 2026-07-08

### Added

- Added the local-first ADE release skill, covering no-op detection, independent desktop and iOS release scope, patch-only desktop bumps, build-number-only TestFlight updates, artifact verification, and recovery rules.
- Added mobile Work chat image attachments, including attachment trays, kickoff payload support, sync-backed canonical state, and regression coverage.

### Changed

- Improved iOS relay fallback when Tailscale is unavailable, with stronger remote-model decoding and relay-backed connection tests.
- Improved mobile composer and dictation controls with safer text traits for agent prompts and clearer dictation startup/recording state.

### Fixed

- Fixed hidden configured pairing PIN state across desktop Settings, `ade sync web`, and iOS web-client pairing surfaces.
- Fixed release runtime archive validation and universal macOS packaging inputs so packaging checks expected per-architecture runtime paths and includes the Claude SDK x64 sidecar.

## [1.2.14] - 2026-07-08

### Added

- Added ADE Web pairing and remote browser access for Work, Lanes, Files, and PRs, including `ade sync web`, Settings controls, machine/project selection, and DPoP-backed pairing.
- Added Claude wake, cron, background-stream, scheduled-work, and retraction activity across desktop, ADE Code, and mobile.
- Added the ADE brain self-update foundation and documented App Clip provisioning for release operations.
- Added mobile Linear launch flow, a mobile Shell launcher, and App Clip QR pairing with handoff to the full app.

### Changed

- Improved Codex app-server and Cursor SDK reliability with newer recovery, safety, web-search, subagent, handoff, usage, structured-error, resume-state, and transcript-grouping support.
- Improved context compaction and transcript rendering with shared lifecycle helpers, event merging by compaction ID, desktop/TUI/iOS parity, and clearer activity rows.
- Improved search, deeplinks, lane snapshot invalidation, PR freshness, CLI status in Live Activity, attention capsules, and lane PR badges.
- Improved push and relay operations with per-IP rate limits, daily spend caps, structured logs, clearer notifications, relay-everywhere polish, and fewer toggles.
- Improved mobile PR details with richer overview/activity surfaces, merge/check/review state, markdown handling, widget updates, and repeat-alert protection.
- Kept the current mobile marketing version for a build-number-only iOS TestFlight update.

### Fixed

- Fixed web-client project entry, Files results, terminal live streaming, GitHub status refresh, shell chrome, and pairing-screen routing edge cases.
- Fixed Cursor SDK resume-state recovery, SDK error surfacing, mobile approval consolidation, and CLI Node requirement alignment.
- Fixed release workflow packaging expectations for per-arch macOS builds and local App Clip signing guidance.

## [1.2.13] - 2026-07-06

### Added

- Added mobile push notifications, Live Activities, APNs-backed delivery, deployed push/tunnel relay workers, per-device notification preferences, and optional cloud relay fallback.
- Added smart universal-link pairing QR payloads, Secure Enclave DPoP proofs for paired hellos, fail-closed sync ingress controls, and an offline outbox for queued mobile chat creation.
- Added cursor-relative slash command and `@file` composer chips across desktop, ADE Code, and iOS.
- Added Claude Workflow progress rows, CLI-spawned child-chat lineage, "Subagent spawned" transcript notices, and strict Mosaic v1 interactive cards for Claude-family chats.

### Changed

- Reworked CTO into one persistent-memory agent thread across desktop and iOS, with file-backed memory, daily journals, model-switch preservation, memory tools, and a simpler setup/settings flow.
- Improved ADE Code and CLI reliability with per-provider Chat/CLI mode, provider-neutral tracked CLI sessions, faster TUI rendering, safer JSON-RPC/event-buffer handling, closed-session browsing, `/secrets`, and remote sync hardening.
- Improved mobile PR details with virtualized timeline rows, desktop-style merge requirements, metadata cards, freshness reloads, and Work-row "Open in PRs tab" routing.
- Improved mobile connection, Work list, lane creation, and terminal behavior, including Tailscale-off warnings, attributed pairing revocation, bounded port probes, standalone CLI rows, remote-first lane bases, background AI lane naming, and live-tail terminal pinning.
- Improved the landing page with lighter animations, cheaper showcase transitions, and bounded media loading.
- Kept the current mobile marketing version for a build-number-only iOS TestFlight update.

### Removed

- Removed the legacy CTO worker/hiring subsystem, Linear workflow engine, pipeline builder, Team/Workflows surfaces, and dead CTO/flow CLI paths.

### Fixed

- Fixed stale quick-open cache races, partially-built quick-open index reads, unmatched composer-token dead keys, iOS suggestion cache drift, and iOS TextKit retention during composer chip usage.
- Fixed sync-host startup loops after transient cross-channel conflicts, queue handling for `host_unavailable`, old failed CLI sessions pinning hub attention, and terminal live-tail drift after keyboard or font layout changes.

## [1.2.12] - 2026-07-03

### Added

- Added cross-project chat quick-look: open a lane's chat transcript from the hub (desktop and iOS) without switching projects, streamed read-only from the brain without booting the foreign runtime, capability-gated and fail-closed on older brains.
- Added Work-tab lane creation in place with a redesigned create-lane modal and lane action toasts.
- Added repo-gated webhook-secret heal and delivery-log routes to the GitHub webhook relay to recover from webhook secret drift.

### Changed

- Improved GitHub PR freshness in installed builds: daemon-owned PR polling now starts at project startup so Work, Lanes, and PRs refresh without opening the PR tab first, and the GitHub relay is polled every 30s instead of 60s.
- Improved the mobile hub and chat surfaces with an inline keyboard composer, hydration-gated chat open, and redesigned question/approval/plan cards with hardened chat-event decoding.
- Improved Lanes tab performance via conditional CRR upserts for no-op lane-state snapshots, conditional (ifNoneMatch/notModified) lane list/detail responses with presence stamping, and per-lane detail invalidation.
- Improved GitHub App authorization status UX and restyled the post-update restart card to point release notes at the docs changelog route.
- Kept the current mobile marketing version for a build-number-only iOS TestFlight update.

### Fixed

- Fixed terminal ADE PR state (merged/closed) being overridden by a stale open GitHub snapshot in desktop and iOS lane PR chips.

## [1.2.11] - 2026-07-02

### Added

- Added `ade new chat --mode chat|cli` as the unified command for persistent Work chats and tracked provider CLI sessions, including auto-created lanes, provider/model/reasoning controls, fast-mode selection, dry-run previews, and prompt kickoff.
- Added GitHub App device-flow auth, repository permission gates, durable repository/event storage, and relay tests for webhook-backed PR sync.

### Changed

- Improved Work and chat launch reliability across start-chat-in-lane, tracked CLI naming, chat PR live refresh, Claude logout recovery, compact Claude hook errors, Codex continuation recovery, and no-op prompt handling.
- Improved Files, onboarding, browser, project secrets, and web download surfaces, including multi-lane editor tabs, removed edit-trust friction, clamped context menus, welcome-card polish, and mobile TestFlight links.
- Improved iOS Work, Hub, PR, Files, CTO, Settings, and sync flows while keeping the current mobile marketing version for a build-number-only TestFlight update.

### Removed

- Removed the old edit-trust gate from the Files workflow.

### Fixed

- Fixed mobile sync control on remote projects, iPhone handoff recovery, chunk assembly, roster hydration, and phone-started CLI session launch parity for fast-mode and reasoning settings.

## [1.2.10] - 2026-06-28

### Added

- One-time "Welcome to ADE" video gate with Help menu replay, tab tooltips, expanded Did you know hints, and updated first-run docs.

### Changed

- Upgraded ADE Code terminal rendering and tightened TUI input, approval prompts, palettes, polling, Codex initial prompt handling, PTY reads, and shell-session startup behavior.
- Improved auto-lane chat recovery, pinned project-config cache keys, stale launch UI guards, running-work notifications, and Claude auth recovery prompts.
- Improved Files workbench/editor state, search-result collapse behavior, dirty-buffer handling, recent-file tracking, and remote file event cursor updates.

### Removed

- Removed guided tour, wizard, tutorial UI, and the old tour IPC/preload/service contract in favor of passive help surfaces.

### Fixed

- Fixed iOS sync freezes during mobile actions and preserved running chat badge counts in the mobile Work flow.
- Fixed release-doc validation so the next changelog page can pass CI before its tag exists.

## [1.2.9] - 2026-06-23

### Added

- Claude chat: upgraded Agent SDK integration with long-lived and background chat timeout handling and new chat surfaces, plus a dedicated Claude login prompt that recovers stale auth in one click.
- Orchestration delegation lineage: lead↔worker and lead↔validator spawns and results are recorded as first-class manifest state — who spawned whom, with what brief and resolved model, and what came back.

### Changed

- Instant lane and chat/CLI naming: sessions get a deterministic name immediately and are upgraded to an AI name in the background, removing the 10-second race that left many stuck on the fallback name; deterministic names now strip URLs and markdown.
- Codex full-auto permission switching is fixed and hardened: queued approvals are guarded by lane path, grants are validated before they apply, and project-root permission paths resolve safely.
- Remote project tabs show the real project icon and the correct yellow machine accent instead of a blank folder glyph.
- Settings General tab reorganized: GitHub, Linear, voice input, launch prompts, completion sound, PR transcripts, project files, and environment are consolidated under branded section headers and the separate Integrations tab is removed; background-job reasoning effort is now independent, with refreshed web-renderer UX.
- Faster mobile realtime sync, including changeset-ack backpressure handling so a busy stream stays responsive.

### Fixed

- Stale lane worktree cleanup is recorded and safely retried after a delete; Files tree refreshes on external directory changes, with better external opening and previews; remote ADE Code clipboard paste; the ADE deeplink footer logo; and mobile notification, widget, and PR-navigation fixes.

## [1.2.8] - 2026-06-19

### Added

- PR merge and timeline at GitHub parity across desktop and iOS: authoritative merge-state status, a merge dialog with selectable method and editable commit message, admin bypass, update-branch, and a unified commits/reviews/checks timeline.
- Deterministic orchestration planning: an explicit planning → approval → developing state machine with structured plan specs, a real readiness gate, a structured validation-findings table, and crash-resume.
- Mobile: unified Files search, project-picker icons, a Work-tab PR status indicator, and a composer that remembers your last-used model and mode.

### Changed

- Sync host hardening: inbound peer changesets are bounded so one oversized batch can't lock the database, cluster/brain ownership is host-authoritative so a paired peer can't seize it, and socket trust plus runtime-event availability are tightened.
- iOS data layer is serialized through a single queue, eliminating apply-versus-main-actor data races and transaction interleaving.
- Unified the project recents explorer and refined pending-input cards across chat surfaces.

### Fixed

- Security/correctness sweep: forgeable validator gate, bypassable plan-approval gate, credential-store wipe on OS-key rotation, non-atomic config writes, git commit-SHA option injection, and `/open` deeplink SSRF (now origin-pinned with a fetch timeout).
- Sync gzip cap and Intel (x64) cr-sqlite packaging; iOS terminal/transcript renderer clamps hostile escape sequences so agent output can't exhaust memory.
- Lost auto-create lane / background launch on project switch, macOS traffic-light overlap when zoomed out, remote image-paste attachment routing, chat mic refreshing live after a voice-model download, ADE browser downloads and overlay layering, external-link opening in remote PR surfaces, and mobile reconnect-cancel handling.

## [1.2.7] - 2026-06-16

### Added

- ADE Code: multi-question approvals in the terminal — arrow keys choose an option and move between questions, number keys pick and submit — replacing the old single-question quick-select.
- Mobile: auto-created lanes are now named from your prompt by the host's small AI model (Chat and CLI), with a deterministic fallback if the model is offline or times out.
- iOS: the new-chat composer now matches an in-session thread (single permission dropdown when space is tight, model pill, fast-mode toggle), with fast mode honored on create.

### Changed

- ADE Code: selecting a lane no longer reflows the drawer — single-line lane cards, a shared chat row, and reserved viewport rows kill the flicker; provider glyphs and colors now match the model picker, and grid navigation escapes cleanly with Tab.
- iOS: faster Work chat scrolling, with assistant previews cached for visible rows and deferred until after the stream merges.
- Stored chat transcripts are compacted while preserving durable replay and live output.

### Removed

- macOS VM runtime, UI, and `ade vm` CLI commands.
- Mobile push notifications; the app now relies on its live sync connection, and PR actions from widgets navigate in-app.

## [1.2.6] - 2026-06-16

### Fixed

- Voice input is reachable again: the on-device dictation model now downloads straight from the chat mic and from Settings → General instead of a dead-end "ships with a future update" tooltip. The download runs in the background, survives leaving Settings, and verifies its checksum with retry.
- ADE Code: pasting an image while connected to a remote machine no longer crashes with a permission error — the image is materialized locally and uploaded to the runtime.
- Mobile sync resolves project identity aliases, so a paired phone keeps tracking the right project through hide, unhide, and forget (desktop + iOS).

## [1.2.5] - 2026-06-16

### Added

- On-device voice dictation model now downloads on first use (from Settings → Voice input) instead of being bundled, shrinking the app and every update.
- MCP servers configured for ADE now load in Claude chats, matching the ADE CLI.
- Remote ADE Code: `ade code` can launch a Work chat against a remote machine.

### Changed

- macOS now ships separate Apple Silicon and Intel builds instead of one universal bundle, roughly halving the auto-update download and fixing a case where the larger universal update could crash the macOS updater mid-download.
- The macOS release pipeline builds each architecture in parallel for faster, more reliable releases.

### Fixed

- The "stop the other ADE brain" launch-conflict instructions now work regardless of where the conflicting build is installed, and correctly stop a `launchd`-managed runtime.

## [1.2.4] - 2026-06-15

### Added

- On-device voice dictation in the chat composer on desktop (bundled whisper.cpp base.en) and iOS (on-device SpeechAnalyzer), with an inline recording pill, deterministic cleanup, and a Settings toggle.
- Mobile project actions over sync: add and switch projects from iOS, including remote add-project flows.
- Project icon thumbnails in the mobile project picker, delivered over sync.

### Changed

- Mobile chat surfaces token and context usage, preserves runtime-mode state across sessions, and tightens transcript streaming edge cases.

### Fixed

- Usage panel provider status: correct Claude and Codex logos, provider status warmed before a project opens, and no-project CLI detection aligned with settings.

## [1.2.3] - 2026-06-13

### Fixed

- Restored the packaged GitHub updater feed config in the macOS app bundle so Electron's updater can download and install newer ADE releases.
- Configured the updater feed at runtime as a fallback when the packaged config is missing.
- Added mac release validation that fails if the signed app, updater zip, or mounted DMG is missing `app-update.yml`.

## [1.2.2] - 2026-06-13

### Fixed

- Fixed onboarding lane import so project setup does not leave ADE in an incomplete state.
- Fixed iOS chat send recovery against the desktop runtime.

## [1.2.1] - 2026-06-13

### Fixed

- Fixed the macOS updater install handoff by stopping ADE's packaged background runtime service before Squirrel replaces the app bundle.
- Reduced the mac updater package by removing Linux runtime sidecars from the mac release artifact and pruning non-target native payloads from packaged Darwin apps.
- Added mac artifact validation that fails the release if non-mac runtime files are bundled again.

## [1.2.0] - 2026-06-12

### Added

- Moved ADE desktop onto the machine-runtime release architecture, including packaged runtime payloads for desktop, CLI, `ade code`, remote runtime, and iOS sync traffic.
- Reworked the Work, PRs, Files, Lanes, History, proof, browser, simulator, and mobile sync flows so the current desktop product is reflected end to end.
- Overhauled the Mintlify docs around the product ADE ships today, with simpler setup, lanes, chat, PR, CTO, mobile, provider, and troubleshooting guidance.
- Uploaded the iOS companion as a build-number-only TestFlight update on the existing iOS 1.1.10 marketing version.

### Fixed

- Hardened provider readiness, sync host election, runtime switching, credential handling, GitHub and Linear auth, computer-use permissions, and packaged launch/update paths.
- Tuned large-workload responsiveness across chat history hydration, CLI session launch, PR warm paths, terminal loading, file watching, and SQLite/CRDT sync work.
- Removed public Automations and VM documentation paths so the docs stay focused on ADE's current lanes, agents, PR, CTO, proof, browser, and mobile surfaces.

## [1.1.12] - 2026-05-06

### Added

- Broadened CLI agent support across cursor-agent, Factory Droid, and OpenCode, including model discovery, launch paths, transcript helpers, and tool-logo coverage.
- Added Codex Fast Mode plumbing through the JSON-RPC service-tier surface and the `ade chat` CLI.
- Expanded iOS connection-health presentation, Work session settings, simulator service coverage, and auto-update tests on the existing 1.1.10 TestFlight train.

### Fixed

- Tightened built-in browser UA spoofing, open-panel IPC logging, PTY ADE context env, localhost-link routing, Lanes page state handling, recent-project ordering, lane pack cleanup, and explicit Codex Fast Mode false handling.

## [1.1.11] - 2026-05-04

### Added

- Added the Add Project flow for creating, cloning, and publishing projects from the command palette and top bar.
- Added the built-in browser and resizable Work sidebar, replacing the old right-edge floating panes.
- Added persistent Path-to-Merge automation, richer PR issue rows, and state-aware PR badging across desktop and iOS.

### Fixed

- Hardened browser inspect-state resets, drawer persistence, composer pending-input locking, PR refresh races, paste handling, renderer CSP coverage, iOS simulator helpers, and PTY resume scanning.

## [1.1.10] - 2026-05-02

### Added

- Added shared desktop-to-mobile model catalog responses so iOS model choices come from the desktop catalog.
- Added an `asc`-backed internal TestFlight build path for the iOS companion.

### Fixed

- Improved Cursor SDK model handling, provider status copy, simulator live-view packaging behavior, release artifact checks, and run session title sanitization.

## [1.1.9] - 2026-05-01

### Added

- Added Cursor SDK-backed chat and the next TestFlight build for the iOS companion.

### Fixed

- Strengthened iOS Simulator control and desktop-to-mobile sync durability.

## [1.1.8] - 2026-04-30

### Added

- Added the Electron Viewer surface tying app control, sessions, and chat together.
- Added the mobile models registry, including Droid grouping alongside Claude, Codex, and Cursor.

### Changed

- Shipped a broad desktop performance pass across main-process caching, renderer dedupe, IPC bridge cleanup, and lifecycle correctness.

## [1.1.7] - 2026-04-29

### Added

- Added an in-chat iOS Simulator panel with auto-resolving visual stream.
- Added full Factory Droid ACP chat support alongside Claude, Cursor SDK, and Codex.
- Added Windows code-signing and sync parity foundations for the Windows desktop build.
- Added lane branch switching, Live Activity and Lock Screen widget polish on iOS, and on-demand context doc generation in place of legacy context packs.

## [1.1.6] - 2026-04-26

### Added

- Added first-class automation rule targeting with per-action overrides, explicit lane mode, and preset-to-template helpers.
- Added explicit proof owner routing in the ADE CLI.

### Fixed

- Locked host-role sync state to avoid stale on-disk demotions, consolidated orchestrator/CTO/PR tests, and cleaned up stale iOS host keys.

## [1.1.5] - 2026-04-25

### Added

- Added the two-way PTY bridge so iOS can drive a desktop shell.
- Added bulk session select, archive, restore, and markdown export on desktop and iOS.
- Added a one-shot `ade install` shell PATH setup and broader iOS lane/session parity.

### Fixed

- Recovered orphaned OpenCode listener ports, fixed mobile sync project-switch regressions, and corrected release publishing with explicit GitHub repo targeting.

## [1.1.4] - 2026-04-24

### Added

- Added the multi-pass review engine with adjudicated findings, suppressions, tool evidence, inline diff excerpts, and a Learnings tab.
- Added PR convergence rails on desktop and iOS, `/shipLane` orchestration, and session archive improvements.

### Fixed

- Fixed doubled assistant bubbles, reworked scroll anchoring, improved assistant thought collapse, and hardened Windows release validation plus mac/Windows asset expectations.

## [1.1.3] - 2026-04-23

### Added

- Added the automations rewrite, URL-routed rebase and merge surface, parallel multi-model Work sessions, tiled Work panes, and Windows port foundations.
- Added ADE CLI usability from a fresh `gh auth login` without duplicate credential setup.

### Changed

- Polished Files, Lanes, PRs, and Work on iOS and moved the iOS companion to TestFlight build 4.

## [1.1.2] - 2026-04-22

### Fixed

- Fixed chat continuity across project switches, tab closes, and long idle gaps.
- Improved orphan-lane sessions, sync and discovery cleanup, iOS Work timeline stability, privacy pages, and App Store review preparation.

## [1.1.1] - 2026-04-22

### Added

- Prepared the iOS privacy page, web SPA rewrite, and Work transcript polish release.

### Fixed

- Polished the iOS launch surface and root header, including centered iOS app icon handling.

## [1.1.0] - 2026-04-22

### Added

- Added Tailscale-based multi-device sync, dual-path iOS pairing, saved host routing, and a clearer sync status surface.
- Added the onboarding tutorial system, simplified computer-use proof flow, Manage Lane dialog, iOS redesign, and updated README/architecture docs.

### Fixed

- Restored plaintext WebSocket trust boundaries, cleaned up provider permission merging, automation lane targeting, and rebase/review suggestion state.

## [1.0.19] - 2026-04-21

### Added

- Added external MCP OAuth, auto-rebase suggestions, PR issue resolver, smart tooltips, and the diagnostics dashboard.
- Added legacy Cursor integration and OpenCode runtime integration for managed AI backends.

## [1.0.18] - 2026-04-14

### Changed

- Consolidated Lanes and Runs into fewer, denser screens, and moved per-turn file diffs into the chat transcript.
- Batched renderer user-preference persistence and paused the event-loop watchdog while hidden.

### Fixed

- Tightened PTY service lifecycle, process registry behavior, agent chat service organization, CTO operator tools, OAuth redirect handling, and test stability.

## [1.0.17] - 2026-04-11

### Fixed

- Reduced Work tab mount thrash, improved pane coordination, added cached renderer discovery for AI/model/project config state, and tightened file, git, main/preload, and error-boundary behavior.

## [1.0.16] - 2026-04-11

### Added

- Added OpenAI responses-based verification, scoped OpenCode tool selection, isolated OpenCode server launches, ADE CLI schema sanitization, and provider verification badges.

### Fixed

- Improved OpenAI auth error classification, refreshed OpenCode tool selection before prompts, surfaced OpenCode runtime status in Settings, and fixed OpenCode key merging.

## [1.0.15] - 2026-04-10

### Added

- Added terminal session management overhaul, terminal preferences, ADE CLI standalone chat, PR tab unification with auto bot detection, and sync host resilience.

### Fixed

- Improved file watcher behavior, PTY reattach and transcript resume, and session lifecycle reliability.

## [1.0.14] - 2026-04-09

### Added

- Added a feedback reporter with diagnostics collection and ADE CLI server improvements.

### Fixed

- Polished chat UX and hardened OpenCode runtime behavior after the 1.0.13 architecture overhaul.

## [1.0.13] - 2026-04-07

### Added

- Added direct OpenCode server integration, dynamic model discovery, local provider probing, provider task routing, CLI MCP config normalization, and expanded universal-tool tests.

### Changed

- Replaced the Vercel AI SDK unified executor with the OpenCode runtime for non-CLI providers.

### Removed

- Removed Vercel AI SDK packages and the deleted unified executor/provider resolver stack.

## [1.0.12] - 2026-04-02

### Added

- Added the next round of release, desktop, and runtime refinements from the site changelog.

### Fixed

- Improved desktop reliability and test coverage after the 1.0.11 release train.

## [1.0.11] - 2026-04-01

### Added

- Added Cursor as a first-class chat provider, cross-platform CLI executable resolution, and a large agent chat service expansion.

### Changed

- Shipped the largest release to date with 102 commits across 12 merged PRs.

## [1.0.10] - 2026-03-30

### Changed

- Shipped the 1.0.10 release after skipping 1.0.9.

### Fixed

- Folded in follow-up desktop and release fixes from the site changelog.

## [1.0.8] - 2026-03-26

### Added

- Added follow-up app, runtime, and docs improvements from the site changelog.

### Fixed

- Continued early release stabilization across desktop, sync, and tests.

## [1.0.7] - 2026-03-25

### Added

- Added early post-launch desktop and runtime improvements from the site changelog.

### Fixed

- Continued fixing release-train issues found after the initial public launch.

## [1.0.6] - 2026-03-24

### Fixed

- Incorporated all changes from unpublished v1.0.5 and fixed the macOS build path.

## [1.0.5] - 2026-03-24

### Fixed

- Improved lane rebase targeting, PR merge status, cleanup behavior, runtime packaging, MCP binary launch, fallback refs, validation, accessibility, and toast UX.

## [1.0.4] - 2026-03-24

### Added

- Added early Codex, chat, and desktop refinements from the site changelog.

### Fixed

- Fixed text batching across Codex service and renderer paths.

## [1.0.3] - 2026-03-22

### Added

- Added early launch follow-ups from the site changelog.

### Fixed

- Improved first-week desktop and documentation stability.

## [1.0.2] - 2026-03-15

### Added

- Added provider health pipeline, CTO identity presets, budget cap editor, local provider discovery tests, and expanded getting-started coverage.

### Changed

- Reworked the website, README, docs, Claude runtime probe caching, Linear OAuth defaults, orchestrator tuning, and CI permissions.

### Removed

- Removed deprecated automation, preview/test, onboarding, settings, and legacy infra surfaces.

## [1.0.1] - 2026-03-14

### Added

- Added multimodal chat attachments, CTO daily logs, ADE CLI auth service, settings sections, context doc preferences, release workflow, CODEOWNERS, run network panel, computer-use panel, docs proxy, and onboarding rewrite.

### Changed

- Improved chat composer file handling, Linear OAuth, orchestrator retention, main-process background flags, CI setup, and homepage/docs copy.

### Removed

- Removed deprecated terminal settings, docs modal, legacy onboarding, and infra packages.

## [1.0.0] - 2026-03-13

### Added

- Initial public release.

[Unreleased]: https://github.com/arul28/DAEX/compare/v1.2.138...HEAD
[1.2.138]: https://github.com/arul28/DAEX/compare/v1.2.137...v1.2.138
[1.2.137]: https://github.com/arul28/ADE/compare/v1.2.136...v1.2.137
[1.2.136]: https://github.com/arul28/ADE/compare/v1.2.135...v1.2.136
[1.2.135]: https://github.com/arul28/ADE/compare/v1.2.134...v1.2.135
[1.2.134]: https://github.com/arul28/ADE/compare/v1.2.133...v1.2.134
[1.2.133]: https://github.com/arul28/ADE/compare/v1.2.132...v1.2.133
[1.2.132]: https://github.com/arul28/ADE/compare/v1.2.131...v1.2.132
[1.2.131]: https://github.com/arul28/ADE/compare/v1.2.130...v1.2.131
[1.2.130]: https://github.com/arul28/ADE/compare/v1.2.129...v1.2.130
[1.2.129]: https://github.com/arul28/ADE/compare/v1.2.128...v1.2.129
[1.2.128]: https://github.com/arul28/ADE/compare/v1.2.127...v1.2.128
[1.2.127]: https://github.com/arul28/ADE/compare/v1.2.126...v1.2.127
[1.2.126]: https://github.com/arul28/ADE/compare/v1.2.125...v1.2.126
[1.2.125]: https://github.com/arul28/ADE/compare/v1.2.124...v1.2.125
[1.2.124]: https://github.com/arul28/ADE/compare/v1.2.123...v1.2.124
[1.2.123]: https://github.com/arul28/ADE/compare/v1.2.122...v1.2.123
[1.2.122]: https://github.com/arul28/ADE/compare/v1.2.121...v1.2.122
[1.2.121]: https://github.com/arul28/ADE/compare/v1.2.120...v1.2.121
[1.2.120]: https://github.com/arul28/ADE/compare/v1.2.119...v1.2.120
[1.2.119]: https://github.com/arul28/ADE/compare/v1.2.118...v1.2.119
[1.2.118]: https://github.com/arul28/ADE/compare/v1.2.117...v1.2.118
[1.2.117]: https://github.com/arul28/ADE/compare/v1.2.116...v1.2.117
[1.2.116]: https://github.com/arul28/ADE/compare/v1.2.115...v1.2.116
[1.2.115]: https://github.com/arul28/ADE/compare/v1.2.114...v1.2.115
[1.2.114]: https://github.com/arul28/ADE/compare/v1.2.113...v1.2.114
[1.2.113]: https://github.com/arul28/ADE/compare/v1.2.112...v1.2.113
[1.2.112]: https://github.com/arul28/ADE/compare/v1.2.111...v1.2.112
[1.2.111]: https://github.com/arul28/ADE/compare/v1.2.110...v1.2.111
[1.2.110]: https://github.com/arul28/ADE/compare/v1.2.109...v1.2.110
[1.2.109]: https://github.com/arul28/ADE/compare/v1.2.108...v1.2.109
[1.2.108]: https://github.com/arul28/ADE/compare/v1.2.107...v1.2.108
[1.2.107]: https://github.com/arul28/ADE/compare/v1.2.106...v1.2.107
[1.2.106]: https://github.com/arul28/ADE/compare/v1.2.105...v1.2.106
[1.2.105]: https://github.com/arul28/ADE/compare/v1.2.104...v1.2.105
[1.2.104]: https://github.com/arul28/ADE/compare/v1.2.103...v1.2.104
[1.2.103]: https://github.com/arul28/ADE/compare/v1.2.102...v1.2.103
[1.2.102]: https://github.com/arul28/ADE/compare/v1.2.101...v1.2.102
[1.2.101]: https://github.com/arul28/ADE/compare/v1.2.100...v1.2.101
[1.2.100]: https://github.com/arul28/ADE/compare/v1.2.99...v1.2.100
[1.2.99]: https://github.com/arul28/ADE/compare/v1.2.98...v1.2.99
[1.2.98]: https://github.com/arul28/ADE/compare/v1.2.97...v1.2.98
[1.2.97]: https://github.com/arul28/ADE/compare/v1.2.96...v1.2.97
[1.2.96]: https://github.com/arul28/ADE/compare/v1.2.95...v1.2.96
[1.2.95]: https://github.com/arul28/ADE/compare/v1.2.94...v1.2.95
[1.2.94]: https://github.com/arul28/ADE/compare/v1.2.93...v1.2.94
[1.2.93]: https://github.com/arul28/ADE/compare/v1.2.92...v1.2.93
[1.2.92]: https://github.com/arul28/ADE/compare/v1.2.91...v1.2.92
[1.2.91]: https://github.com/arul28/ADE/compare/v1.2.90...v1.2.91
[1.2.90]: https://github.com/arul28/ADE/compare/v1.2.89...v1.2.90
[1.2.89]: https://github.com/arul28/ADE/compare/v1.2.88...v1.2.89
[1.2.88]: https://github.com/arul28/ADE/compare/v1.2.87...v1.2.88
[1.2.87]: https://github.com/arul28/ADE/compare/v1.2.86...v1.2.87
[1.2.86]: https://github.com/arul28/ADE/compare/v1.2.85...v1.2.86
[1.2.85]: https://github.com/arul28/ADE/compare/v1.2.84...v1.2.85
[1.2.84]: https://github.com/arul28/ADE/compare/v1.2.83...v1.2.84
[1.2.83]: https://github.com/arul28/ADE/compare/v1.2.82...v1.2.83
[1.2.82]: https://github.com/arul28/ADE/compare/v1.2.81...v1.2.82
[1.2.81]: https://github.com/arul28/ADE/compare/v1.2.80...v1.2.81
[1.2.80]: https://github.com/arul28/ADE/compare/v1.2.79...v1.2.80
[1.2.79]: https://github.com/arul28/ADE/compare/v1.2.78...v1.2.79
[1.2.78]: https://github.com/arul28/ADE/compare/v1.2.77...v1.2.78
[1.2.77]: https://github.com/arul28/ADE/compare/v1.2.76...v1.2.77
[1.2.76]: https://github.com/arul28/ADE/compare/v1.2.75...v1.2.76
[1.2.75]: https://github.com/arul28/ADE/compare/v1.2.74...v1.2.75
[1.2.74]: https://github.com/arul28/ADE/compare/v1.2.73...v1.2.74
[1.2.73]: https://github.com/arul28/ADE/compare/v1.2.72...v1.2.73
[1.2.72]: https://github.com/arul28/ADE/compare/v1.2.71...v1.2.72
[1.2.71]: https://github.com/arul28/ADE/compare/v1.2.70...v1.2.71
[1.2.70]: https://github.com/arul28/ADE/compare/v1.2.69...v1.2.70
[1.2.69]: https://github.com/arul28/ADE/compare/v1.2.68...v1.2.69
[1.2.68]: https://github.com/arul28/ADE/compare/v1.2.67...v1.2.68
[1.2.67]: https://github.com/arul28/ADE/compare/v1.2.66...v1.2.67
[1.2.66]: https://github.com/arul28/ADE/compare/v1.2.65...v1.2.66
[1.2.65]: https://github.com/arul28/ADE/compare/v1.2.64...v1.2.65
[1.2.64]: https://github.com/arul28/ADE/compare/v1.2.63...v1.2.64
[1.2.63]: https://github.com/arul28/ADE/compare/v1.2.62...v1.2.63
[1.2.62]: https://github.com/arul28/ADE/compare/v1.2.61...v1.2.62
[1.2.61]: https://github.com/arul28/ADE/compare/v1.2.60...v1.2.61
[1.2.60]: https://github.com/arul28/ADE/compare/v1.2.59...v1.2.60
[1.2.59]: https://github.com/arul28/ADE/compare/v1.2.58...v1.2.59
[1.2.58]: https://github.com/arul28/ADE/compare/v1.2.57...v1.2.58
[1.2.57]: https://github.com/arul28/ADE/compare/v1.2.56...v1.2.57
[1.2.56]: https://github.com/arul28/ADE/compare/v1.2.55...v1.2.56
[1.2.55]: https://github.com/arul28/ADE/compare/v1.2.54...v1.2.55
[1.2.54]: https://github.com/arul28/ADE/compare/v1.2.53...v1.2.54
[1.2.53]: https://github.com/arul28/ADE/compare/v1.2.52...v1.2.53
[1.2.52]: https://github.com/arul28/ADE/compare/v1.2.51...v1.2.52
[1.2.51]: https://github.com/arul28/ADE/compare/v1.2.50...v1.2.51
[1.2.50]: https://github.com/arul28/ADE/compare/v1.2.49...v1.2.50
[1.2.49]: https://github.com/arul28/ADE/compare/v1.2.48...v1.2.49
[1.2.48]: https://github.com/arul28/ADE/compare/v1.2.47...v1.2.48
[1.2.47]: https://github.com/arul28/ADE/compare/v1.2.46...v1.2.47
[1.2.46]: https://github.com/arul28/ADE/compare/v1.2.45...v1.2.46
[1.2.45]: https://github.com/arul28/ADE/compare/v1.2.44...v1.2.45
[1.2.44]: https://github.com/arul28/ADE/compare/v1.2.43...v1.2.44
[1.2.43]: https://github.com/arul28/ADE/compare/v1.2.42...v1.2.43
[1.2.42]: https://github.com/arul28/ADE/compare/v1.2.41...v1.2.42
[1.2.41]: https://github.com/arul28/ADE/compare/v1.2.40...v1.2.41
[1.2.40]: https://github.com/arul28/ADE/compare/v1.2.39...v1.2.40
[1.2.39]: https://github.com/arul28/ADE/compare/v1.2.38...v1.2.39
[1.2.38]: https://github.com/arul28/ADE/compare/v1.2.37...v1.2.38
[1.2.37]: https://github.com/arul28/ADE/compare/v1.2.36...v1.2.37
[1.2.36]: https://github.com/arul28/ADE/compare/v1.2.35...v1.2.36
[1.2.35]: https://github.com/arul28/ADE/compare/v1.2.34...v1.2.35
[1.2.34]: https://github.com/arul28/ADE/compare/v1.2.33...v1.2.34
[1.2.33]: https://github.com/arul28/ADE/compare/v1.2.32...v1.2.33
[1.2.32]: https://github.com/arul28/ADE/compare/v1.2.31...v1.2.32
[1.2.31]: https://github.com/arul28/ADE/compare/v1.2.30...v1.2.31
[1.2.30]: https://github.com/arul28/ADE/compare/v1.2.29...v1.2.30
[1.2.29]: https://github.com/arul28/ADE/compare/v1.2.28...v1.2.29
[1.2.28]: https://github.com/arul28/ADE/compare/v1.2.27...v1.2.28
[1.2.27]: https://github.com/arul28/ADE/compare/v1.2.26...v1.2.27
[1.2.26]: https://github.com/arul28/ADE/compare/v1.2.25...v1.2.26
[1.2.25]: https://github.com/arul28/ADE/compare/v1.2.24...v1.2.25
[1.2.24]: https://github.com/arul28/ADE/compare/v1.2.23...v1.2.24
[1.2.23]: https://github.com/arul28/ADE/compare/v1.2.22...v1.2.23
[1.2.22]: https://github.com/arul28/ADE/compare/v1.2.21...v1.2.22
[1.2.21]: https://github.com/arul28/ADE/compare/v1.2.20...v1.2.21
[1.2.20]: https://github.com/arul28/ADE/compare/v1.2.19...v1.2.20
[1.2.19]: https://github.com/arul28/ADE/compare/v1.2.18...v1.2.19
[1.2.18]: https://github.com/arul28/ADE/compare/v1.2.17...v1.2.18
[1.2.17]: https://github.com/arul28/ADE/compare/v1.2.16...v1.2.17
[1.2.16]: https://github.com/arul28/ADE/compare/v1.2.15...v1.2.16
[1.2.15]: https://github.com/arul28/ADE/compare/v1.2.14...v1.2.15
[1.2.14]: https://github.com/arul28/ADE/compare/v1.2.13...v1.2.14
[1.2.13]: https://github.com/arul28/ADE/compare/v1.2.12...v1.2.13
[1.2.12]: https://github.com/arul28/ADE/compare/v1.2.11...v1.2.12
[1.2.11]: https://github.com/arul28/ADE/compare/v1.2.10...v1.2.11
[1.2.10]: https://github.com/arul28/ADE/compare/v1.2.9...v1.2.10
[1.2.9]: https://github.com/arul28/ADE/compare/v1.2.8...v1.2.9
[1.2.8]: https://github.com/arul28/ADE/compare/v1.2.7...v1.2.8
[1.2.7]: https://github.com/arul28/ADE/compare/v1.2.6...v1.2.7
[1.2.6]: https://github.com/arul28/ADE/compare/v1.2.5...v1.2.6
[1.2.5]: https://github.com/arul28/ADE/compare/v1.2.4...v1.2.5
[1.2.4]: https://github.com/arul28/ADE/compare/v1.2.3...v1.2.4
[1.2.3]: https://github.com/arul28/ADE/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/arul28/ADE/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/arul28/ADE/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/arul28/ADE/compare/v1.1.12...v1.2.0
[1.1.12]: https://github.com/arul28/ADE/compare/v1.1.11...v1.1.12
[1.1.11]: https://github.com/arul28/ADE/compare/v1.1.10...v1.1.11
[1.1.10]: https://github.com/arul28/ADE/compare/v1.1.9...v1.1.10
[1.1.9]: https://github.com/arul28/ADE/compare/v1.1.8...v1.1.9
[1.1.8]: https://github.com/arul28/ADE/compare/v1.1.7...v1.1.8
[1.1.7]: https://github.com/arul28/ADE/compare/v1.1.6...v1.1.7
[1.1.6]: https://github.com/arul28/ADE/compare/v1.1.5...v1.1.6
[1.1.5]: https://github.com/arul28/ADE/compare/v1.1.4...v1.1.5
[1.1.4]: https://github.com/arul28/ADE/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/arul28/ADE/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/arul28/ADE/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/arul28/ADE/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/arul28/ADE/compare/v1.0.19...v1.1.0
[1.0.19]: https://github.com/arul28/ADE/compare/v1.0.18...v1.0.19
[1.0.18]: https://github.com/arul28/ADE/compare/v1.0.17...v1.0.18
[1.0.17]: https://github.com/arul28/ADE/compare/v1.0.16...v1.0.17
[1.0.16]: https://github.com/arul28/ADE/compare/v1.0.15...v1.0.16
[1.0.15]: https://github.com/arul28/ADE/compare/v1.0.14...v1.0.15
[1.0.14]: https://github.com/arul28/ADE/compare/v1.0.13...v1.0.14
[1.0.13]: https://github.com/arul28/ADE/compare/v1.0.12...v1.0.13
[1.0.12]: https://github.com/arul28/ADE/compare/v1.0.11...v1.0.12
[1.0.11]: https://github.com/arul28/ADE/compare/v1.0.10...v1.0.11
[1.0.10]: https://github.com/arul28/ADE/compare/v1.0.8...v1.0.10
[1.0.8]: https://github.com/arul28/ADE/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/arul28/ADE/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/arul28/ADE/compare/v1.0.5...v1.0.6
[1.0.5]: https://github.com/arul28/ADE/compare/v1.0.4...v1.0.5
[1.0.4]: https://github.com/arul28/ADE/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/arul28/ADE/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/arul28/ADE/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/arul28/ADE/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/arul28/ADE/releases/tag/v1.0.0
