# DAEX Notch

Status: the helper is built; the quick prompt drops from the notch for real;
peeks are drawn but not yet fed by real chats. Branch
`feat/daex-notch-system-design`.

On a Mac whose screen has a notch, DAEX uses the notch for two things only:

1. **Peek.** When a chat lands on your desk, a short animation drops out of the
   notch, says which chat and why, and goes back up on its own. A click opens
   the chat in DAEX.
2. **Quick prompt from the notch.** Option+Space grows the notch down into the
   quick prompt instead of popping it up in the middle of the screen.

Reference: Dray Island (`monorepo-labs/dray`, `apps/island`, Apache-2.0). We
take its ideas (the eared notch shape, the non-activating panel, its done pill
that times out and gives way to hover), not its code.

## What it is not

Decided with the owner on 2026-12-04, from how people really use agents and
the iPhone's Dynamic Island:

- **No status at rest.** No counts, dots, "working" glyphs or wings. With
  nothing to say, the notch is just the hardware and DAEX has no window on
  screen.
- **No answering in the notch.** No Allow/Deny, no question cards, no reply
  box for an existing chat. Answering an agent needs the chat's context; the
  notch only opens it.
- **No list of sessions, no switcher, no transcript.**

## Peek

### What fires one

A chat that **moves into Focus's top area**, on any of the account's machines
(this Mac, the person's other computers, DAEX Cloud lanes: the same set the
Work tab lists):

| Event | Reads like |
|---|---|
| Needs you | `● Needs you · wants to run a command` |
| Done | `✓ Done · 4 files changed · PR #812 checks passing` (only facts DAEX has) |
| Failed | Done in red, with the first line of the error |
| Settled automatically | `PR #812 merged · 3 chats settled` (one peek per settle, not per chat) |

Each peek names the provider (its logo), the chat title, the lane, and the
machine when it is not this Mac.

The "top area" uses Focus's own rules (`renderer/components/terminals/workLaneFocus.ts`),
so the notch never fires for something Focus would not show: Working,
snoozed and settled chats, a chat that will wake itself (a scheduled wake, a
subagent still busy), or a helper that finished while its launcher is still
busy.

A settle peeks when DAEX did it (today: `pr-sessions-auto-settled`, when a
lane's PR merges). A settle the person did by hand, on any device, does not
peek.

### When it stays quiet

- **A DAEX window is the active app.** Nothing at all; the Work list already
  shows it.
- **No notched screen.** Peeks appear only on a built-in display with a notch
  (`NSScreen.safeAreaInsets.top > 0`). With the lid closed, or on a Mac with
  no notch, DAEX's normal macOS banner does the job.
- Screen sharing or recording, macOS Focus / Do Not Disturb, and the push
  quiet hours the person already set.

### Behaviour

- Drops from the notch on a spring (about 0.35 s); the text fades in once the
  shape has grown. Shrinks back after about 5 s (a setting).
- **Hover keeps it.** The clock restarts when the pointer leaves.
- **Click opens the chat** in DAEX, on that chat's own machine (its pin; see
  **Built for remote machines** in `AGENTS.md`). A two-finger swipe up over
  the peek puts it away.
- **No global keys.** Dray takes ⌘⏎ and Esc for the whole Mac while its pill
  is up. A peek arrives unasked, so that would swallow a ⌘⏎ meant for Slack or
  an Esc meant for the editor; the peek is mouse-only.
- **Several at once are one peek.** Events within about 2 s share one peek,
  newest on top with "+N"; hover lists them all, each row opening its chat.
- **Coming back is one summary.** Events that land while the screen is locked
  or the person is idle give one peek when they return: "While you were away:
  1 needs you · 4 done".
- **One alert, not two.** While the notch shows a peek, DAEX does not also post
  its macOS banner for that event on this Mac.
- No sound by default.

## Quick prompt from the notch

On a notched screen (the screen the quick prompt would open on), Option+Space
grows the notch down into the quick prompt; Esc, a click away, or the key
again shrinks it back up. It is still the real Work new-chat box
(`docs/features/quick-prompt/README.md`); the notch only changes how it
arrives and leaves. After Send the box's own "Started" card shows, and the
notch shrinks around it; when that chat finishes later, that is its own peek.
Anywhere else the quick prompt keeps its centred pop-up.

1. The key goes down: main sends `compose-open` with the box's last size, and
   the black shape grows at once, which also covers a cold pop-up's load.
2. The page paints and says `ready` with its box (`QuickPromptBox`: the bar's
   row, the composer, the launch shelf, any card, in CSS pixels). Main sends
   `compose-resize`, places the window so the box's first row is the band
   beside the notch, raises it over the helper's panel (`pop-up-menu` level), and fades
   it in no sooner than 200 ms after the press, so it never pokes out of a
   shape still growing.
3. The box changes size (a second line, an attachment, the "Started" card):
   a `ResizeObserver`, only while it is on screen, sends the new box
   (`IPC.quickPromptPopupBox`) and the shape follows.
4. Any hide fades the box out over 90 ms while `compose-close` sends the shape
   back up. A press during the fade finishes the hide first.

From the notch the box is drawn as the notch's own surface, not a card inside
it (`quickPromptPopup.css`, switched by `html[data-quick-prompt-notch]`, which
the page sets from the show's `notch`): the bar's row is the band beside the
notch (project on the left wing, screenshot on the right, no plates), the
composer drops its glass card so the text sits on the black, its controls stay
quiet inline text with Send as a white pill, and the launch shelf (machine and
lane) is a last row under a hairline. The colours are pinned light-on-black in
every theme. The box starts at the screen's top, so the window may sit over
the menu bar (`enableLargerThanScreen` on the Mac pop-up), and the shape wraps
it with 4 pt at the sides and 12 at the bottom. The centred pop-up keeps its
own look.

The window's own life (made on the first press, parked, destroyed after ten
idle minutes) is unchanged; `registerQuickPrompt.ts` wraps its handle
(`notchAware`).

## Look

- Pure black, so it reads as the notch growing. The top corners flare out
  into the menu bar ("ears"); the bottom corners are continuous curves. No
  border along the top edge.
- One shape that morphs between sizes, never a window that pops in.
- Colour only for meaning, as in `docs/design/visual-language.md`: amber
  needs you, green done, red failed. Real provider logos and full machine
  names.

## How it is built

- **A native Swift helper**, `apps/desktop/native/ADENotchHelper/` (SwiftPM),
  like `ADECaptureHelper`: a child of DAEX's main process speaking NDJSON over
  stdio, exiting on stdin EOF. It draws the shape and the peek in SwiftUI in a
  non-activating `NSPanel` at status-bar level that joins all Spaces and
  full-screen apps. It decides nothing: main tells it what to show, and it
  reports clicks, hovers and dismissals.
- **Main decides.** It turns chat changes into peeks (the rules above),
  checks whether DAEX is active, and opens the chat through the normal
  deeplink and pin path. The settings live with DAEX's other machine-local
  settings.
- **The quick prompt stays Electron.** The helper draws the black shape and
  runs the spring; the quick prompt window sits inside it with a clear
  background and reports its content height, so the shape follows the box.
  The shape starts growing on the key press, which also hides the pop-up's
  cold start.
- **To settle in the spike:** where main hears "a chat entered the top area"
  for every machine. Candidates: the Work tab's account-wide rows with the
  pure `workLaneFocus` rules, or the brain's push publisher
  (`apps/ade-cli/src/services/push/pushPublisherService.ts`), which already
  turns needs-you and done into deduped iPhone alerts. Whatever we pick must
  give the same answer as Focus.

### Providers

The peek uses the state a Work row already has, so it works for all 13
providers on both surfaces, as far as the Work list knows each one's state:
typed events for chats, Claude Code hooks and Codex's OSC 7501 for CLIs, and
output guesses for the rest. With no actions in the notch, no provider needs
code of its own.

### Platforms

macOS with a notched display only. Windows and Linux have no notch: the
setting shows the reason and no switch, and DAEX's notifications stay as they
are.

## Settings

One short section: on/off · which events (needs you, done, failed, settled)
· how long a peek stays · sound · "Quick prompt drops from the notch".

## Performance

- Nothing on screen and no timers while there is nothing to say: the panel
  is ordered out. Target: no measurable CPU while idle, helper under 40 MB.
- A peek reaches the screen under 50 ms after main hears the event.
- Add a row to `docs/perf/macos-baseline.md` when it ships.

## The helper

`apps/desktop/native/ADENotchHelper/` (SwiftPM, macOS 14+), built by
`npm run build:notch-helper` (part of `build:mac-native`) into
`resources/native/ade-notch-helper` and shipped with the Mac app like the
capture helper (release caches, `runtimeBinaryPermissions.cjs`,
`validate-mac-artifacts.mjs`).

```bash
cd apps/desktop/native/ADENotchHelper
swift build
.build/debug/ade-notch-helper --demo --simulate-notch --loop   # every peek, made-up chats
.build/debug/ade-notch-helper --simulate-notch                 # NDJSON on stdin, as DAEX drives it
```

- `ADENotchHelperCore`: the wire protocol (`NotchCommand`, `NotchEvent`), the
  notch's measurement from `NSScreen` (`auxiliaryTopLeftArea` /
  `auxiliaryTopRightArea`, `safeAreaInsets.top`, plus the screen's top in
  Electron's points) and every state's size.
- `NotchModel`: every move. The shape grows first and the text fades in after;
  the other way round on the way out. A move started mid-flight takes over
  from wherever the shape is. The window is sized to the shape before a grow
  and after a shrink, and is off screen when nothing shows.
- `NotchViews`: a peek row draws what DAEX draws elsewhere: the provider's
  round avatar (Lobe's colours and mark sizes), the lane's branch icon and
  name in the lane's colour, the diff as green +N and red −N, and the machine
  as a chip (one of the person's computers as its kind of computer in its
  colour; DAEX Cloud as the cloud logo with its OS mark).
- `NotchController`: the panel (non-activating, never key, over the menu bar,
  every Space and full-screen apps), screen changes and the swipe.
- Commands: `peek` (with `avatar`, `laneColor`, `insertions`, `deletions`,
  `machine`), `dismiss`, `compose-open`, `compose-resize`, `compose-close`,
  `settings`, `quit`. Events: `ready` and `screen` (the notch, or null),
  `open`, `dismissed` (`timeout`, `swipe`, `open`, `dismiss`, `compose`),
  `dropped` (`no-notch`). The helper exits when stdin closes.

In main, `services/notch/notchHelper.ts` runs it (macOS only, while the quick
prompt is on, restarted up to three times). `DAEX_NOTCH=0` keeps it off;
`DAEX_NOTCH_SIMULATE=1` draws a notch on a screen that has none, for
development (`DAEX_NOTCH_SIMULATE=1 npm run dev:desktop`).

Measured on a DAEX Cloud Mac (release build, simulated notch): 0.0% CPU and
about 10 MB footprint idle, before and after a peek, with no repeating
wakeups. About 6% CPU on one core while a peek animates.

Still to check on a real notched MacBook: the shape against the hardware
notch, the menu bar's real height, full-screen apps, and how it feels at
120 Hz.

## Order of work

1. **Helper** with a simulated notch and every peek on made-up chats (built);
   check the feel on a real notched MacBook.
2. Peeks from real chat changes, opening the right chat on the right machine.
3. The quick prompt from the notch (built).
4. Settings, measurement, docs.
