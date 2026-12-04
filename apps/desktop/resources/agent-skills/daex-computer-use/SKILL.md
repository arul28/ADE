---
name: daex-computer-use
description: "Any computer use: drive an app, screen, simulator or web page; click, type, screenshot, record, or prove a UI change works. Picks the DAEX surface (`daex apple`, `daex screen` for the lane's own desktop, `daex app-control`, `daex browser`), so you never drive the user's screen."
---

# DAEX computer use

DAEX was called ADE: the CLI is `daex`, and `ade …` still works the same (older transcripts and prompts use it).

This is the one entry point for computer use in DAEX. Decide whether you need a
screen at all, then pick the surface, then follow that surface's loop.

## Wrong operating system or missing hardware?

When the check needs a system or hardware this machine does not have (Mac
window behaviour from Windows, a Windows installer from a Mac, an iPhone build
with no Mac), do not stop at "cannot be verified from here". Look first:

```bash
daex machines list --projects --text   # which machines are online, and their projects
daex devices --text                    # simulators, emulators, screens and apps on each
```

If one fits, ask the person once with `daex chat ask`, naming the machine and
why. Asking is the next step, not the end: once they say yes, drive it there
yourself with `--machine "<name>"` (or `daex devices use`). Some steps still
need a person there (a system-wide shortcut on a Mac, a permission prompt);
plan for them in the same ask. Detail and limits: `references/other-machines.md`.

If none fits, the lists end with what this account can run on DAEX Cloud
(Windows, for example, with a free 90-day trial). Read **daex-cloud**, then ask
the person, with the cost, before you start one.

## Detail files

Rarely needed detail lives next to this file. Read one when its topic comes
up (or `daex skill show daex-computer-use references/<file>`):

| Topic | File |
| --- | --- |
| Finding and using a device on another machine (`daex devices`, `--device`), and what it cannot do there | `references/other-machines.md` |
| Windows Desktop: the two seats, what needs the user, Windows specifics, proof | `references/windows-desktop.md` |
| Linux Desktop: packages, browsers, Electron apps, stalled apps | `references/linux-desktop.md` |
| Mac Desktop: `next:` hints, global and local points, documents and second copies, moving windows, panels, alerts and sheets | `references/mac-screen-details.md` |
| Staging a showcase per surface; how a recording becomes a demo; `--plain` | `references/proof-staging-and-demos.md` |

## Do you need a screen?

Go down this list and stop at the first step that answers the question:

1. **No screen.** A CLI, an API, a test, a log or the file the app writes.
   Most "does it work" questions end here.
2. **A surface that never opens a screen.** A web page or localhost →
   `daex browser`. An Electron app → `daex app-control`. An iOS app or an iOS
   SwiftUI view → `daex apple`. An Android app → `daex android`. They run in the
   background and never touch the user's
   screen, pointer or focus.
3. **The lane's own screen** (`daex screen`, on Mac, Windows and Linux),
   only for what steps 1 and 2 cannot reach:
   - a native or custom-drawn Mac app: the Mac app you are building, a DAW
     (FL Studio, Ableton, Logic), a game, a canvas or an OpenGL/Unity build;
   - real Mac window behaviour: Open and Save panels, the menu bar, dragging
     between windows or onto the Dock;
   - Safari or WebKit, or an extension in a real browser, when the user
     names it;
   - an Electron app that will not start with a debug port, so App Control
     cannot attach;
   - proof or a recording of one of the above.

A lane screen costs the user something. It adds a display to their Mac, so
macOS rearranges their screens while it is up. A permission or sign-in prompt
can open on it, where the user cannot see it. So use it only for step 3, and
stop it when you are done (see **Rules that will bite you**). On a DAEX Cloud
Mac the whole Mac is the lane's: nobody else's screens move, but still stop
the screen when you are done.

## Pick the surface

| What you need to drive | Surface | Skill |
|---|---|---|
| An iOS app or an iOS SwiftUI view (a native macOS app, SwiftUI or not, is step 3) | `daex apple` | **daex-apple** |
| An Android app (any machine: the lane's emulator, never `emulator -avd`) | `daex android` | **daex-android** |
| An Electron app — your dev build, or an installed one such as Slack — or anything whose DOM you need: labels, selectors, hover, its console | `daex app-control` (CDP, one session per lane, runs in the background, no cursor) | **daex-app-control** |
| A web page or a localhost URL | `daex browser` | **daex-browser** |
| A tab in the user's own browser — only when the user asks ("the tab I have open", "use my Chrome") | `daex browser attach`, then the usual `daex browser` commands; `daex browser detach` when done | **daex-browser** |
| Step 3 above, on a Mac | `daex screen` (the lane's private display) | this skill, below |
| A Windows app with no other route (on Windows) | `daex screen` (Windows Desktop) | this skill, **Windows Desktop** below |
| Any GUI app on Linux — Chrome, Firefox, an Electron or GTK/Qt app — with no other route | `daex screen` (Linux Desktop: the lane's own X display) | this skill, **Linux Desktop** below |

App Control acts through an Electron app's DOM, so labels, selectors, test ids
and hover work, and it records and proves the app's own window without a lane
screen. An installed app (Slack, a packaged build of the app you work on)
launches the same way as your dev build, with its binary and
`$DAEX_APP_CONTROL_DEBUG_FLAGS` (see **daex-app-control**). Only when the app
refuses a debug port does Mac Desktop drive an Electron window by point.

DAEX's browser is the default for web work. Attach to the user's own browser
only when they ask for it, never on your own, and tell them which machine and
tab you attached to.

Lane screens (`daex screen`) exist on macOS, Windows and Linux machines. On Linux
each lane gets its own X display, so nothing you do there touches anyone's
screen; see **Linux Desktop** below.

**No desktop attached here** (a DAEX Cloud computer, a headless Linux box):
`daex browser` has no browser to run in, so page actions fail and `open`
only reaches a DAEX Desktop that has your lane pinned. Browse on your own
screen instead: `daex screen open https://… --text`, then `daex screen
observe` / `click` / `type` as below. `daex browser open` prints this as its
`next:` line when no desktop takes the page.

**A scout** (DAEX Scouts) owns a screen of its own on its home, like a lane:
`daex screen …` with no `--lane` acts on it, and no other scout or lane can
see or drive it. With the desktop app open on its home, use `daex browser` as
usual; with none attached, use `daex screen open <url>`. The person watches
it from the scout's Computer tab. Stop it when you are done
(`daex screen stop`); it also goes when your turn ends with nothing left open,
and a page you leave open goes after an hour nobody watches it.

**Only DAEX's surfaces stay off the user's screen.** Anything else that clicks,
types or captures — an MCP server, `osascript` or System Events,
`cliclick`, `screencapture`, a browser-automation CLI, a Chrome you open
yourself — acts on the user's real screen, pointer and focus. Do not use them
for task work. When a DAEX surface cannot do a step, say which step and why,
and ask; do not switch tools silently.

Note: `daex desktop` is a different command. It launches the DAEX desktop app.

## A device on another machine

`daex devices --text` lists every simulator, emulator, screen and app on the
person's machines. `daex devices use "<kind>@<machine>"` picks one for this
chat; then the usual `daex apple|android|screen|app-control` commands act on
it. Your code there, long builds, turn end, cleanup and proof:
`references/other-machines.md`.

## The same answer on every surface

Every surface works the same way: observe, act on a handle from the last
observation, then check the result. Every acting command (click, type, press,
fill, scroll, drag) reports two lines:

- `hit:` — the element the command actually hit.
- `effect:` — `observed` (DAEX saw the screen change), `unconfirmed` (DAEX
  looked and saw no change), `not_checked` (DAEX did not look), or, in the
  browser, `waiting` (the action started a navigation that waits for the
  user to allow this chat to use the DAEX browser; observe again after they
  answer).

When the effect is `unconfirmed`, observe again before you act again or report
the step. Do not repeat the action blindly.

An `unconfirmed` answer can carry a third line, `next:`, naming the one
input method to try next (`observe`, `background_input`, `real_input`,
`lease`, `browser`) and often a command to run. Follow `next:` instead of a
guess. Today only the Mac Desktop prints it. What each value means:
`references/mac-screen-details.md`.

## Proof per surface

| Surface | Still proof | Video |
|---|---|---|
| Apple | `daex apple proof --caption "<what>"` | `daex apple record-start`, then `daex apple record-stop --keep` |
| Mac Desktop / Windows Desktop | `daex screen proof --caption "<what>"` | `daex screen record start --caption "<what>"`, then `record stop` |
| App Control | `daex app-control proof --caption "<what>"` | `daex app-control record start --caption "<what>"`, then `record stop` |
| Browser | `daex browser proof --tab <id> --caption "<what>"` | `daex browser record start --tab <id> --caption "<what>"`, then `record stop --tab <id>` |

Stage before showcase proof: close or minimize every window that is not the
subject (`daex screen windows --text`), and dismiss every banner, toast and
popup that is not the subject with the control that only hides it. Per
surface, and the steps, in `references/proof-staging-and-demos.md` and
**daex-proof-artifacts**.

`daex proof capture` and `daex proof record` capture the lane's display. They
refuse the user's real screen unless you pass `--real-screen`. Pass it only
when the user asks for proof of their own screen. The **daex-proof-artifacts**
skill covers attaching files and confirming a filing.

Each of these commands prints a `cite:` line, such as
`![Settings saved](ade-proof://<id>)`. Paste it into your answer directly under
the claim it proves: the picture shows there, and a video plays there. For a
before/after, use a `proof-compare` block (see **daex-proof-artifacts**). Caption
each item, and say what it does not show.

## Show the user

```bash
daex ui show mac-desktop     # also: apple, browser, proof, app-control
daex screen show --text
daex screen show --floating --text
daex app-control show --floating --text
```

# The lane's own screen

## Mac Desktop

Each lane owns a private macOS screen. `daex screen ...` creates it, parks
apps on it, and drives them through the Accessibility API. DAEX captures the
user's real display only through `--real-screen`, and drives their pointer only
under a lease, so background and Accessibility clicks need no ask. The one
exception is real input (`--real`), which asks for that lease below. While
a lane screen is up, macOS may rearrange the user's screens around it for this
session.

For web tasks, use `daex browser` (step 2 above). Open Safari or another browser
here only when the user names that app or asks for the Mac Desktop.

On a DAEX Cloud Mac the whole Mac is the lane's, so `daex screen` uses the
Mac's primary display directly (no private display; `daex screen status --json` says
`cloudMac: true`). That is the screen the person's live viewer streams, so
they watch the same desktop you drive. Before you launch an app that asks for
a macOS privacy grant there (camera, microphone, and so on), pre-grant it with
`nomac-permit <bundleId> camera microphone` (or `nomac-permit <bundleId> all`);
otherwise its system prompt blocks the app.

On Windows and Linux the same `daex screen` verbs drive that machine's screen;
read the short section for your system below first.
`--lane` defaults to `DAEX_LANE_ID`. In a chat, the command is pinned to that
chat's lane: `--lane` naming a different lane is refused, not silently swapped.

## Windows Desktop

On Windows, `daex screen` is Windows Desktop, with the Mac verbs below.
Start every task with `daex screen status --text` and follow its `next` line.
The default **private** seat is a separate session of the user's account, not
their screen. The **shared** seat is the user's main desktop and needs their
yes (`daex screen start --shared --reason "<what for>" --text`); never pass
`--consent` or `--allow-prompt`, and never use `--role cto`. Setup, a saved
password, a locked PC or an administrator window need the user: ask, never
do it yourself, and never ask for the password in chat. Editors such as
Notepad reopen the user's files, which can hold secrets: open a blank file
for the task. Seats, the ask-the-user table, Windows specifics and proof:
`references/windows-desktop.md`.

## Linux Desktop

On Linux the lane screen is the lane's own X display, so point clicks,
drags, keys and `--real` need no lease. Missing packages (Xvfb, AT-SPI,
ffmpeg): you cannot install them; ask the user. Browsers, Electron apps,
stalled apps, modifier keys and windows: `references/linux-desktop.md`.

## Check each step before you report it

A click, type or press that returns `ok` only means DAEX sent the input. It
does not mean the app did what you wanted. After each step that matters,
confirm it: read the screen the command printed, `daex screen wait --label
"<text>"`, `daex screen observe`, or a screenshot. Report only what you
confirmed. If a step failed, say which step, and do not describe the result
you meant to get. Before `record stop`, confirm the final state, so the video
ends on it.

## Common tasks

Use these directly; you do not need `--help` for them.

| Task | Command |
|---|---|
| Start the screen (do this first) | `daex screen start --text` |
| Open an app, file or URL | `daex screen open "Safari" --text` |
| What is on screen | `daex screen observe --text` |
| Click a control by its label | `daex screen click --text "Sign in" --text` |
| Click a point | `daex screen click --x 900 --y 420 --text` (global points; `--local` for a point read off the screenshot; add `--right` or `--double`); moves no pointer on a Mac or a private Windows seat |
| Hover / move real pointer | `daex screen hover --x 900 --y 420 --text` (alias `move`; `--local` for display-local coords; re-observes after moving; needs no lease on a DAEX Cloud Mac, Windows private seat, or Linux) |
| Type, then press Return | `daex screen type "reddit" --submit --text` |
| Press one key | `daex screen press return --text` (also `tab`, `escape`) |
| Wait for a label to appear | `daex screen wait --label "Done" --timeout 8000 --text` |
| Record a video | `daex screen record start --caption "<what>" --text`, then `record stop --text` (`--plain` keeps real time: no still stretches cut) |
| Take a screenshot | `daex screen screenshot --out shot.png --text` |
| Show the screen to the user | `daex screen show --text` (tools pane) or `--floating` |
| Close your own window | `daex screen press w --cmd --text` (Windows: `daex screen close --window <id> --text`) |
| Stop the screen (quits the apps the lane opened) | `daex screen stop --text` |
| Quit apps the lane opened, released ones too (only when asked) | `daex screen quit [<app>] --text` (any name the app goes by, a prefix of it, its bundle id or its pid) |

## Operating loop

### 1. Start the screen and put an app on it

```bash
daex screen status --text
daex screen start --text
daex screen open "Preview" --text
daex screen windows --text
```

`open` takes an app name, a bundle id, a path, or a URL; everything after `--`
is the app's own argv. Run `start` first: `open` and the rest refuse with "Start
one first" when the lane has no display. Viewing the screen does not start it,
and an idle display with no windows and no viewer closes itself after a while.
`open` starts a separate, blank copy of the app for the lane: no restored
windows, tabs or documents, and never a process shared with the user's windows.
The copy still shares that app's data with the user (cookies, history, recent
files).

A document is different: `open <file>` hands it to the lane's own copy of
the app, and DAEX refuses when the user also runs that app (macOS might give
the file to the user's copy). Open it from the lane's copy, or pass
`--new-instance`. Detail: `references/mac-screen-details.md`.

To adopt a window that is already running, claim it:

```bash
daex screen claim --window <id> --text
daex screen release --window <id> --text
```

`release` gives the window to the user. For an app the lane opened, the user
gets the whole app: all its windows move to the user's screen, the lane stops
watching it, and `stop` no longer quits it. A claimed window goes back alone.

`drag` cannot move a window; `claim` moves one onto the lane, and `present
main` / `present display` bring the lane's windows to the user's screen and
back. Detail: `references/mac-screen-details.md`.

Window ids die with their process. Re-run `windows` rather than caching one.

Panels, alerts and sheets of the lane's apps are windows too (`[panel]`,
`[modal panel]`, `[sheet of #<id>]` in `windows` and `observe`); their
elements come first, and `press` with no target goes to them. If `observe`
ends with a `Warning:` line naming a window, do not act on it: ask the user
to close it or drag it onto the lane's screen. Detail:
`references/mac-screen-details.md`.

`open` answers before the app has a window (`watching: yes`, no windows yet).
Wait for it before you observe — `daex screen wait --label "<window title>"
--timeout 8000 --text`, or re-run `windows`. A document app such as TextEdit
opens an empty untitled document. An app that opens no window when launched
bare (Preview): open a file with it, or press ⌘N (`daex screen press n
--cmd --text`) once the app is up. `MAC_DESKTOP_NO_WINDOW` means the display
exists but has no window yet: open an app or claim a window; do not run
`start` again.

### 2. Observe before you act

```bash
daex screen observe --text
daex screen observe --window <id> --map --limit 80 --text
```

An observation gives you a screenshot and a numbered element list:
`[3] AXButton "Sign in" (912,430)`. The number is a handle valid only for that
observation. **Act by handle when there is one** — a point is a guess that the
layout did not move. Add `--map` when you want a numbered image to look at.

Some apps list almost nothing: an Electron window shows its three window
buttons, and a custom-drawn app (FL Studio, Ableton, a game, a canvas) shows
its panels but not the controls inside them. Then act by point and click it
with `--x/--y`. That is still delivered to the app alone and moves no pointer.

Points are **global screen points**, not screenshot pixels: pass `--local`
for a point read off the screenshot and DAEX adds the display's origin. How
the plane works: `references/mac-screen-details.md`.

### 3. Act — the result already contains the next observation

```bash
daex screen click obs-a1b2:e:3 --text
daex screen click --text "Sign in" --text
daex screen type "ada@example.com" --clear --target obs-a1b2:e:7 --text
daex screen type "typed into whatever has focus" --text
daex screen type "reddit" --submit --target obs-a1b2:e:4 --text
daex screen press return --text
daex screen press tab --text
daex screen press return --cmd --text
daex screen scroll down --amount 5 --text
daex screen click --x 900 --y 420 --text            # a global point
daex screen click --x 300 --y 200 --local --text    # a point read off the screenshot
daex screen click --x 900 --y 420 --right --text    # context menu; --double for a double click
daex screen scroll down --x 900 --y 420 --amount 5 --text
daex screen drag --from obs-a1b2:e:3 --to 900,420 --text
daex screen wait --label "Saved" --timeout 8000 --text
```

`type --submit` presses Return after the text, to submit a search or a form.
`press` takes one key name (`return`, `tab`, `escape`, `f5`) or one character;
`key` is the same command.

Every acting command re-observes and prints what the screen looks like now,
with its `hit:` and `effect:` lines. Read them and that screen to confirm the
step worked; `ok` alone does not confirm it.
If the change takes time to show, run `wait` for a label instead of acting
again. If a handle is refused as expired, observe again and retry.

### 4. Nothing here moves the user's pointer — except `--real`

Every command above runs without approval and leaves the user's pointer,
keyboard and frontmost app alone. A handle or text target uses Accessibility.
A point click, a right or double click, a scroll at a point and a drag are
delivered to the app under the point and nowhere else (`mode background` in
the reply), so custom-drawn and Electron apps work too. A handle whose element
has no press action is clicked that way automatically. Keys and text already
go to the app alone. Two refusals: while the user has taken control of the
screen, every agent action is refused with `MAC_DESKTOP_USER_HAS_CONTROL` —
retry after they hand control back; and a window of the app the user is
working in right now (one Chrome window claimed onto the lane while they type
in another) is refused, because acting on it would take that app's keyboard
focus — ask for the lease and use `--real`, or open a separate copy.

`--real` (and `daex screen hover` / `daex screen move`) is different: it posts
through the real pointer, which jumps onto the lane's screen for every event.
On a **DAEX Cloud Mac**, a Windows private seat, or Linux, the lane owns the
screen and its pointer, so real input and `hover` need **no lease** (a remote
viewer who clicks Take Control still wins with `MAC_DESKTOP_USER_HAS_CONTROL`).
On a **local Mac**, real input sits behind a lease the user grants once per
chat. On the **Windows shared seat**, the user's consent covers supported
real-input actions (clicks, drags, keys), while agent `hover` and `move`
require a private Windows seat (or Mac / Cloud Mac / Linux). Use it only for
what background input cannot reach: a control that appears only on hover, or a
drop onto another app or the Dock. On a local Mac, tell the user their pointer
will move before you ask:

```bash
# Local Mac only (not needed on a DAEX Cloud Mac):
daex screen lease --reason "drag the file onto the Dock" --text
daex screen hover --x 900 --y 420 --text
daex screen drag --from obs-a1b2:e:3 --to 1200,1400 --real --text
```

Note on coordinates and small windows: on macOS, global screen points can have
negative `x` (for example `-2560..0`) when macOS places the virtual display
left of the main display — pass `--local` to use display-local image points.
For small windows on a 2560×1440 screen, use `--window <id>` on `observe` or
`screenshot`, or `daex proof step --focus x,y,w,h` during recordings so the
subject fills the frame.

`lease` waits up to about three minutes for the user's answer. Its `outcome`
line says what happened: granted, declined by the user, or not answered (the
card was withdrawn). Anything but a grant exits 1, so check the exit code, and
do not pipe the command into `tail` or `head` without `set -o pipefail`.

## Rules that will bite you

- **A backend the user asked for is a requirement.** If the user names a
  computer-use backend (Ghost OS, a lane screen, their own browser) and it is
  unavailable, stop and report it instead of switching to another one.
- **Never quit an app, and never touch a window you did not open.** An app
  like Safari, TextEdit or Finder is one process for all its windows, on every
  screen. ⌘Q on the lane screen also closes the user's own windows of that app.
  To finish, close your own window with `daex screen press w --cmd --text`
  (it presses the window's close button) or `release` it. ⌘W refuses a window
  the lane claimed from the user — release that one — and ⌘Q quits only an app
  the lane itself opened with `open`; for any other app it refuses. Do not
  "reset" an app the user has open to get a clean start — open a new window
  for your task instead.
- **`stop` quits the apps the lane opened, unsaved work included.** An app
  that shows a save or confirm dialog is force-quit after about three seconds.
  Save anything that matters before you stop. Windows you claimed go back to
  the user's screen; they are never quit. An app the user took with `release`
  is theirs and is not quit.
- **Stop the screen when you finish.** While it is up it is a real display
  on the user's Mac: their screens stay rearranged around it and its apps
  keep running. Once the result is confirmed and any proof is filed, close
  your own windows (the unsaved-work rule below says how), then `daex
  screen stop --text`. Every chat in a lane shares its one screen, and
  `stop` quits every app the lane opened and drops a recording in progress.
  So first check `daex screen status --text` and `daex screen windows
  --text`. Leave it running when a window you did not open or claim is there,
  or status shows a recording you did not start, a lease held by another chat,
  or a running stream (someone is watching).
  Leave it running too when the user asked to look at the result or to keep
  working in it. Whenever you leave it up, say so in your reply. When
  the user wants to keep using an app, `release` it (see above): its windows
  move to the user's screen. When the user asks you to close, clean up or
  shut down what you opened, run `daex screen quit --text` (every app the
  lane opened, including apps you released to the user; `quit <app>` for
  one), then `daex screen stop --text`, and report what quit. `stop`
  alone does not quit a released app.
- **A prompt only the user can answer stops you.** A macOS permission prompt
  (Accessibility, Screen Recording, microphone, camera, files), a password or
  a sign-in can open on the lane screen, where the user cannot see it. Do not
  try to answer it yourself. Show the screen (`daex screen show --text`),
  then ask with `daex chat ask "<which app is asking for what, and that it is
  waiting on the lane screen>"`. Before you open an app for the first time,
  say if it is likely to ask.
- **Do not leave an app waiting on unsaved work.** An app with an unsaved
  document shows a save dialog on the lane screen when it quits, and the user
  cannot see that dialog. Close your own document window without saving
  before you finish (`daex screen press w --cmd --text`, then choose
  "Don't Save"), or save it where the user asked.
- **Open a file as a document:** `daex screen open "<absolute path>"`
  opens it in its app, and `daex screen open TextEdit -- "<absolute
  path>"` opens it in that app. Do not type a file's text into a new document
  to stand in for the file: that checks nothing and leaves unsaved work.
- **`ade: Unknown command 'screen'` means your shell found an older
  `daex`,** not that the lane has no screen: a login shell can rebuild PATH and
  put an installed CLI ahead of the one this DAEX launched. Run the same command
  through the launched CLI: `"$DAEX_CLI_PATH" screen status --text`
  (PowerShell: `& $env:DAEX_CLI_PATH screen status --text`), and keep
  using it for the rest of the task.
- **Never repair DAEX from a task.** Do not start, stop or install a brain or
  service (another channel may own it), and do not `npm install` in the user's
  repo to fix DAEX's own errors. Report the error.
- **If `daex screen` still refuses after that, stop and report it.** Do not
  fall back to the user's real screen, and do not record it with `daex proof
  record --real-screen`.

- **The user can take control.** While they hold it your input is refused with
  `MAC_DESKTOP_USER_HAS_CONTROL`. Wait and retry; do not force anything.
- **Single-instance apps are one lane at a time.** Xcode, Finder and
  Simulator.app cannot be split. A second lane is refused with
  `MAC_DESKTOP_APP_OWNED_BY_OTHER_LANE`, and the message names the holder.
- **Do not fight a window that keeps leaving the display.** It is released and
  reported on purpose, the same as `release`: for an app the lane opened, the
  whole app goes to the user. Report it too.

## Capture and proof

**Clear the screen before you capture.** A capture takes whatever is on
screen. Close everything that is not the subject, with the control that only
hides it: banners and toasts (×), popups (Got it, Close, Escape), promo and
trial cards, also ones inside the page (Not now), chat popups, menus left
open. A cookie bar on a page you are testing: "Necessary only" or "Reject
all". Never Accept, Upgrade, Start trial or Delete. Keep the one the claim is
about. Before you cite the proof, look at it: if any of these is still in
it, clear the screen and capture again. Full steps:
**daex-proof-artifacts**, step 2.

```bash
daex screen screenshot --out shot.png --text
daex screen record start --caption "the fix in motion" --text
daex screen record stop --text
daex screen proof --caption "Preferences now saves the API key" --text
```

`screenshot` writes a file and files nothing. `--out` must land inside the lane
worktree or the OS temp directory (`$TMPDIR`); anywhere else is refused. `proof`
is the intentional one and **refuses without `--caption`** — a record nobody can
judge is not proof. It captures, then re-observes, and prints the state it filed.

A recording becomes a **demo** when it stops (still time cut, waits sped
up, zoom, pointer and click rings, under 10 MB). You only choose what to
record. Detail: `references/proof-staging-and-demos.md`.

- **Record the flow that shows the claim, not the whole task.** Do the setup
  first (open the app, reach the starting screen), start recording, run the
  flow, and stop as soon as the result is on screen. Saving files, retries and
  troubleshooting stay out of the video; if the flow went wrong, fix it and
  record again. A recording stops itself after 5 minutes, or after 2 minutes
  with no action. `--max-seconds <n>` sets a shorter limit.
- **Mark the steps.** While recording, run `daex proof step "<what happens
  next>"` before each part of the flow. Each step is a caption in the video
  and a chapter in DAEX's player. Keep steps short and in the user's words.
- **Wait for the result, not for a time.** Use the surface's wait command
  instead of `sleep` (for example `daex app-control wait --text-match "Saved"`
  or `daex apple wait-for-element --label "Saved"`): the recording stops as
  soon as the result shows, and a slow load still gets its time.
- **`--plain`** files the recording as it was recorded. Use it only when
  the user asks for it.

```bash
daex screen record start --caption "Preferences saves the API key" --text
daex proof step "Open Preferences"
# ... act ...
daex proof step "Save the key"
# ... act, then confirm the result on screen ...
daex screen record stop --text
```

`record stop` finalizes within about two seconds. If it fails, the status it
prints carries an `error` line and the partial file's path — report that instead
of assuming the clip exists.

If a recording fails, say so. Never attach an older recording or a copied
file in its place. DAEX refuses copied proof.

**Read that state before you rely on the record.** If the observation it
returns does not show what your caption claims, the proof is wrong: fix the
screen, then file again. Filing a caption the capture does not support is worse
than filing nothing.

## Show the screen to the user

When the user asks to see the lane screen ("show me", "open the desktop"):

```bash
daex screen show --text              # the Mac Desktop in the tools pane
daex screen show --floating --text   # the floating card over the chat
```

`daex ui show mac-desktop` and `daex ui show floating-mac-desktop` do the same.
It targets your own chat and reports what really happened:

- `shown` — it is on screen now.
- `held` — a desktop window has this project open but the user cannot see
  it yet (your chat is not in front, or the window is hidden). It opens when
  the user goes to your chat. Say so.
- `no_desktop` (exit 1) — no desktop window is open for this chat, so nothing
  was shown. Tell the user; do not claim you opened it.

`show` does not start the screen. Run `daex screen start` first.
