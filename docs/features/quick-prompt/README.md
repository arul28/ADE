# Quick prompt

A key for the whole computer opens a small box over whatever app is in front.
What you write there goes to the CTO of the project open in DAEX, and the box
closes with a short "Sent to the CTO" row and an **Open in DAEX** button.

It is **off on every platform** until the person turns it on in
**Settings › Keyboard › Quick prompt**. Nothing is registered with the OS and
no window exists before then. The suggested key is Option+Space on macOS;
Windows and Linux X11 get a one-click "Use Ctrl+Shift+Space" (Windows keeps
Alt+Space for the window menu, and Ctrl+Alt is AltGr on many layouts).
`QUICK_PROMPT_ON_BY_DEFAULT` in `shared/quickPrompt.ts` is the rollout switch;
a default-on key still goes through the same shape check as a saved one.

Desktop only. Linux Wayland and the hosted web client show the card with the
reason and no switch: Wayland lets no app take a key across the desktop or
place a window, and a browser tab has no desktop process. There is no CLI or
iPhone equivalent.

## What ships in the first version

- The CTO target only. `QuickPromptTarget` is a union so "new chat" and
  "an existing chat" can be added; no UI for them ships.
- Text (at most 100,000 characters; a longer message is refused, never cut)
  and files (attach, paste or drop; at most 5, each within the chat
  attachment limit). The files are read in the box (paste, drop) or by main
  (the file dialog, so the box never gets a path; main reads at most the
  limit plus one byte, off its main thread, and refuses anything but a
  regular file) and travel inline to the project window, which saves them on
  the CTO's machine.
- A **Full auto** tag in the box: the CTO always works with full access on its
  own computer.
- Not in this version: the new-chat target and its pickers, the screenshot
  button, the microphone, slash commands, starting a CLI.

## How it works

Three pieces, one relay between them.

| Piece | Where | Does |
|---|---|---|
| Key and box window | main (`services/quickPrompt/`) | Registers the key, makes and hides the box, relays its requests |
| The box | its own small renderer (`renderer/quickPrompt/`) with its own preload | Shows where the message goes; text, files, send |
| The host | every project window (`components/quickPrompt/QuickPromptHost.tsx`, in `AppShell`) | Reads the project and the CTO's home, sends |

The box has no `window.ade`, no project and no machine. Main hands each of its
requests (`context`, `submit`, `open`) to one project window: the one in front,
else the one used last (`pickCaptureGestureWindow`), by request id
(`quickPromptRelay.ts`). Only project windows qualify (`projectWindows.ts`):
the windows main's window factory makes, never the startup recovery screen or
a sign-in window, which cannot answer. Only that window may answer, once. A
request ends with the answer, with "window closed" the moment that window
closes, reloads or crashes, or with a timeout (5 s for reads, 90 s for a send,
which may wake the CTO's computer). The box is never left waiting.

### The send

`sendQuickPromptToCto` (`components/quickPrompt/quickPromptCtoSend.ts`):

1. A project must be open in that window, not switching, and the one the
   message is for. Each message is bound to a project: the box's context
   carries the project's key (`selectActiveProjectStateKey`: a remote copy's
   binding key, its machine and project, else the checkout's root), the box
   sends it with the message, and a retry ("Send again", or Enter on the
   same message) carries the key of the first attempt, never the one shown
   now. Main sends the message through a window whose project in front has
   that key (else the window used last), and the host refuses a message for
   another project before any machine call ("DAEX is now on another project",
   not sent); the box then reads where a send would go now. A message whose
   earlier attempt may have reached a CTO stays bound to that project until
   the person edits it, and while it is bound the box names that project (and
   its CTO's computer) above the text, "Still goes to …", whatever project is
   in front (`quickPromptDestination`). An unconfirmed plain send also returns
   the CTO home and chat it went to (`sentTo`); a retry carries them, and the
   host refuses it before any send when the CTO's home or chat is another one
   now ("The CTO has moved…", not sent; the message stays bound until edited),
   because the send id dedupes only within one chat. The box shows only its
   latest context request's answer, so a late answer never puts another
   project on screen. A send that waits for the CTO's home (step 2) takes only
   an answer for the project it was made in.
2. The CTO's home, as the account says for this send. The host mounts
   `useCtoHome` afresh with `pullFirst` and waits, up to 8 s, for its account
   read (`accountRead`); it never uses the CTO page's cached answer, and never
   this computer's own record while that read is pending (the home may have
   moved on another device). The read is `cto.getHomeMachine({ syncFirst:
   true })` on the checkout's machine: that brain first pulls the account's
   settings (one account-settings sync: it uploads its queued writes and
   downloads what changed, a round trip to the account server), then reads its
   copy. What the pull means (`pulled`, from `ctoHomePullOutcome`, which the
   brain and the renderer's direct account path share): `ready`, the account
   answered, so the home is confirmed; `no-account`, nobody is signed in, so
   the send uses this machine's record, as the CTO page does; `failed`,
   someone is signed in and the pull did not finish (it failed, or the store
   was unavailable), so the send refuses with "DAEX couldn't confirm which
   computer the CTO runs on" rather than go on a stale copy. The store answers
   "unavailable" both when nobody is signed in and when a signed-in pull
   could not run, so whether someone is signed in decides between the two.
   The pull runs only for a send; the CTO page and the capture gesture read as
   before. With no git origin there is no account record at all, and the
   local record is used.
3. `cto.ensureSession({}, homePin)`, then each file with
   `agentChat.saveTempAttachment(…, homePin)`, then `agentChat.send` with the
   box's send id as `clientSendId`. When a turn is running, the send is refused
   and the message goes as `agentChat.steer({ sentByUser: true }, homePin)`, as
   the Work composer does; the CTO answers it as a quick reply. If the turn
   ended between the two (`isNoActiveTurnToSteerError`), the plain send runs
   once more with the same id.

**Every call carries the CTO home's pin. The tab's binding is never used as a
pin**: the CTO often lives on another computer, and a call on the tab's binding
would wake or create a CTO there. No home chosen, a home offline, or an
unconfirmed home refuses before any machine is called.

**One send id per message.** The box makes the id; every retry of the same text
and files carries it, and a new one starts after "Sent" or any edit. The
brain's send ledger makes a retry of a plain send that already landed a no-op,
so such a retry never puts the message in front of the CTO twice.

**A steer is never repeated.** A steer has no send id, so wherever a steer may
have gone out the same message is never submitted again, by any route (Enter,
the Send button, a retry), until an edit makes it a new message. The box
decides (`quickPromptMaySendAgain`), so this holds whichever window sends next
or after a reload: it refuses an unanswered steer, a message still on its way,
and a send whose window closed or stopped answering (main can't know whether
that window steered). The host window also marks the id before it steers (and
unmarks it only when the steer was certainly not delivered: queue full, or no
turn left to steer) and refuses a message it is still sending.

**Not sent or couldn't confirm.** Anything that fails before `agentChat.send`
is called is "Not sent" with **Try again**, and a request that never reached a
project window is "Not sent" too. A plain send that failed or timed out after
the call is "Couldn't confirm" with **Open the CTO** first and **Send again**
(same send id). An unanswered steer, a message still on its way, a window that
closed mid-send and no answer in 90 s are "Couldn't confirm" with **Open the
CTO** only, and say to change the message to send it again.

A CTO on DAEX Free Models is refused ("open the CTO to send this"): those
models answer only while the chat is open, and the box is not the chat, so it
does not report a viewer. The quick prompt adds no ad proof and no Free Models
meter reset.

### The window

`quickPromptWindow.ts`, one function per platform (`quickPromptWindowPlatform`):

- **macOS**: a non-activating `panel` on every Space, full-screen ones too
  (`skipTransformProcessType` keeps the Dock icon steady), always on top. If
  hiding it leaves another DAEX window with the keyboard while DAEX was not the
  active app when the box opened, DAEX hides itself so focus returns to the app
  the person was in. Only a hide the person asked for does this (Escape, the
  key again on a box that was on screen, the "Sent" row's timeout); a click
  into a DAEX window, **Open in DAEX** and a box going away never hide DAEX
  (`QuickPromptHideReason` in `quickPromptWindowController.ts`).
- **Windows**: a `toolbar` window (no taskbar button, not in Alt+Tab), always on
  top. Windows lets the app that received a registered hotkey take the
  foreground.
- **Linux X11**: a plain always-on-top window.

It opens on the display under the pointer, centred, a fifth of the way down,
placed while hidden so a move between displays of different scale never draws
at the wrong size. Its height follows its content. It paints DAEX's own window
background before its page does.

Life (`quickPromptWindowController.ts`): made on the first press (no prewarm),
shown when its page has painted, hidden on a second press, Escape, a click
elsewhere or four seconds after "Sent". After 10 minutes hidden it is destroyed
with its renderer process; the next press makes a new one. While hidden it runs
one timer and nothing else. A blur while its own file dialog is up does not hide
it (only that box: one that went away with its dialog up leaves the next box
hiding on a click away as usual). A box shown by anything else is taken as
shown, so Escape and a click away still hide it.

A dismissed draft (Escape, a click away, the key again) stays in the box while
it is warm, so a click away loses nothing. Each time the box comes back it
reads the project in front again and shows where the message would go now,
and Send waits for that answer; after 10 minutes hidden the box and its draft
are gone. Send also waits for pasted or dropped files still being read, and
while a message is going out the box takes no new files, and the file
picker and main's read of the picked files hold the send the same way (one added then
would be cleared with the sent message). Main refuses a message whose files
it would have to drop (too many, unreadable, over the limit): the text never
goes without them.

It is never a project window (`projectWindows.ts`):

- `adeWindows()` leaves it out, so it never counts as "another window" when the
  last project window closes (that close still quits).
- Main never picks it to show, focus or send to: a second launch, a link, a
  capture, a desktop alert's toast and the quit prompt pick a project window.
  A native dialog (the passkey chooser, the update dialog, the lane-delete
  quit dialog) sits on the focused window, a sign-in window included, unless
  that is the box; then on a project window.
- `lastFocusedAdeWindowId` records project windows only, and with the box in
  front DAEX is not "focused" for chat and attention notifications.
- `broadcast` and terminal output skip it, and it has an empty terminal
  subscription.
- With no project window left it is destroyed.
- Quit destroys it; a crashed renderer destroys it and the next press makes a
  new one.

Security: sandboxed, context isolation on, no webview, every navigation but its
own page refused, windows denied. Main answers the box's channels only for the
box's current page. Its channels are registered before main's IPC trace wrapper,
so they are never traced and the typed text never reaches a trace log. Nothing
is sent without Enter, the Send button, **Try again** or **Send again** on a
non-empty message, and only the OS key shows the box.

### The key

`quickPromptHotkey.ts`: registered at launch only when the person turned the
quick prompt on. A change asks the OS for the new key first and keeps the old
one if the new one is refused; the setting is saved only once the OS took the
key, so after a refusal the old key is still the saved one. It never calls
`unregisterAll` (the Mac desktop takeover's Escape shares the API). Quit gives
the key back.

A refused key shows in Settings ("Taken by another app") and, while the quick
prompt is on, as a docked banner in every project window ("⌥ Space is taken by
another app", dismissal remembered per key). An app that grabs keys itself
(Alfred, Raycast and the like) takes the key with no refusal, so Settings has
**Check it**: for 15 s (`QUICK_PROMPT_CHECK_MS`) a press reaches Settings
instead of opening the box. On macOS the OS refuses nothing at all: a key
another app already registered as a global key is accepted too and shows
Ready (seen on macOS 27 with a second Electron process holding the same
chord), so there "Taken by another app" and its banner do not appear and
Check it is the only way to find the clash.

The recorder (`shared/globalAccelerator.ts`) reads the physical key
(`event.code`), since Option+Space types a no-break space on a Mac, and writes an
Electron accelerator. It needs ⌘, ⌃ or ⌥ (Ctrl or Alt elsewhere) and refuses
the OS's own chords, AltGr and Super chords, chords most apps use (Mod+S, O, P,
T, L, Mod+arrows, Mod+Backspace, Ctrl+Tab, Alt+`, and Alt+a letter on
Windows), every DAEX shortcut as the person bound it (a key for the whole
computer reaches DAEX's windows too) and the Quick slots leader. The suggested
key and the Mac switch go through the same check. Main checks the shape again
(`acceleratorShapeRefusal`) for every key Settings sends and every key read
from the state file, so a hand-edited bare Escape is dropped, never
registered. macOS needs no Accessibility or Input Monitoring permission for
this key.

The setting is per computer, in main's state file (`quickPrompt` in
`ade-state.json`): it is this machine's keyboard, and main registers the key at
launch before any window could tell it.

## Errors the box shows

The text stays in the box for every one of them.

| Case | Label | Copy |
|---|---|---|
| No project window | Can't send yet | Open a project in DAEX first. [Open DAEX] |
| The window didn't say where it goes | Can't send yet | DAEX couldn't tell where this message would go. Try again in a moment. |
| Project switching | Not sent | DAEX is still opening this project. Try again in a moment. [Try again] |
| The window is now on another project (or switched while the send waited) | Not sent | DAEX is now on another project, so this wasn't sent. Check where it goes, then send it again. [Try again] |
| A retry whose CTO moved to another computer or chat | Not sent | The CTO has moved to another computer or chat since this message was first sent, so it wasn't sent again. Check the CTO, then change the message to send it again. [Open the CTO] |
| No CTO home chosen | Not sent | The CTO isn't set up for {project} yet. [Open the CTO] |
| Home offline | Not sent | The CTO runs on {machine}, which can't be reached right now. [Open the CTO] |
| Home not confirmed by the account in 8 s | Not sent | DAEX couldn't confirm which computer the CTO runs on. Try again. [Try again] |
| No session | Not sent | The CTO chat is still waking up. Try again in a moment. [Try again] |
| Free Models CTO | Not sent | The CTO runs on DAEX Free Models, which answer only while the chat is open. Open the CTO to send this. [Open the CTO] |
| A file refused | Not sent | {file} couldn't be attached. {reason} [Try again] |
| Steer queue full | Not sent | The CTO has too many messages waiting. Wait for its current turn to finish, then send again. [Try again] |
| Message too long | Not sent | The message is longer than 100,000 characters. Shorten it, then send. |
| A plain send failed or timed out | Couldn't confirm | DAEX couldn't confirm the message was sent. Check the CTO before sending again. [Open the CTO] [Send again] |
| Window closed mid-send, no answer in 90 s, the window failed while sending | Couldn't confirm | DAEX couldn't confirm the message was sent, and it may still reach the CTO. Check the CTO. To send it again, change the message first. [Open the CTO] |
| A steer with no answer, or its retry | Couldn't confirm | The CTO was working when this went out, and DAEX couldn't confirm it arrived. Check the CTO. To send it anyway, change the message first. [Open the CTO] |
| The same message still on its way from that window | Couldn't confirm | This message is still on its way to the CTO. Check the CTO. To send it again, change the message first. [Open the CTO] |

## Gotchas / fragile areas

- The macOS box has not been opened on a real Mac yet; only Windows has. On
  macOS 27 (Mac Studio, 2026-12-01) the key registers (the test chord and
  Option+Space both show Ready), but a key sent by
  `daex screen` goes to one app and never fires a global key, so no agent can
  open the box there: the checks below need a person at the keyboard. Linux
  has not run on a real machine.
  Before `QUICK_PROMPT_ON_BY_DEFAULT` turns on for macOS, a real Mac must show
  that the panel takes the keyboard without bringing DAEX's other windows
  forward and that focus returns to the previous app on hide (else the
  `app.hide()` fallback must be confirmed to behave); that the box works over a
  full-screen app and with Stage Manager on; that Option+Space registers and
  "Check it" sees a press with Alfred or Raycast installed; and the macOS rows
  of `docs/perf/macos-baseline.md` listed in **Performance**.
- Linux X11 focus-stealing prevention (GNOME, KDE) can keep the box from taking
  the keyboard; it needs a real session.
- A steer can still reach the CTO twice only when the person changes the
  message after "Couldn't confirm" and sends it: that is a new message by the
  person's own choice. The host's own memory of steered ids is lost when it
  reloads; the box's rule covers that.
- The CTO's home is the account's as of the pull a send makes. A move made on
  another device that has not reached the account server yet (that device
  is offline, or still uploading) is not seen. A brain older than this
  change pulls but does not report what the pull meant, so its answer counts
  as confirmed. Signed out, the send uses this machine's record, which may be
  out of date.
- A retry is held to the CTO home and chat of its first attempt only when that
  attempt reached the send call (that is the only retryable "couldn't
  confirm"). Every other "couldn't confirm" (a steer, the window closing, no
  answer in 90 s) is never sent again as it is.
- A message is bound to its project by key. When main's window maps name the
  same project differently from the renderer (a path spelled another way), the
  send goes through the window used last, which refuses it as another
  project's; the person then opens that project and sends again. A refused
  message is never sent elsewhere.
- "Open in DAEX" and "Open the CTO" open the CTO of the message's project:
  main brings forward a window showing it. When no window shows that project,
  the window used last comes forward and stays where it is, never opening
  another project's CTO.

## Performance

No cost while it is off: no key, no window, no file read (the setting comes
from main's launch read and is kept in memory), no IPC at window mount (main
pushes the key's state only while the quick prompt is on, and the preload keeps
the last push for the banner), no timer; each project window holds only its
two passive IPC listeners (the host's request listener and the preload's
status listener). On: the box exists only after a press, has no subscriptions, runs
one timer while hidden and goes after 10 minutes; no backdrop-filter, no
animation at rest, the caret rests after 10 s. Measured on Windows only so far
(see the PR); the macOS rows to measure are the Processes table (a new "quick
prompt renderer, shown / hidden" row), idle Work and CTO main-thread work (must
be unchanged), and a new "key press to visible, cold and warm" row.

## Source file map

- `apps/desktop/src/shared/quickPrompt.ts`: targets, settings, defaults, support, status, the relay's messages, the box's bridge type (`QuickPromptBridge`), the copy, and which errors are unconfirmed.
- `apps/desktop/src/shared/quickPromptRoute.ts`: the box's route, kept apart so the renderer's entry chunk stays small.
- `apps/desktop/src/shared/globalAccelerator.ts`: recording and checking a key for the whole computer (`acceleratorShapeRefusal`, `globalAcceleratorRefusal`).
- `apps/desktop/src/main/services/quickPrompt/`: `registerQuickPrompt.ts` (wiring and IPC), `quickPromptHotkey.ts`, `quickPromptWindowController.ts`, `quickPromptWindow.ts`, `quickPromptRelay.ts`.
- `apps/desktop/src/main/projectWindows.ts`: which windows are project windows, for every place main picks one.
- `apps/desktop/src/preload/quickPromptPreload.ts`: the box's preload (`window.adeQuickPrompt`, typed by `QuickPromptBridge`).
- `apps/desktop/src/renderer/quickPrompt/`: the box (`quickPromptBoot.tsx`, `QuickPromptBox.tsx`, `quickPromptBridge.ts`, `quickPrompt.css`).
- `apps/desktop/src/renderer/components/quickPrompt/`: the host, the CTO send, and `useQuickPromptStatus` (Settings and the banner).
- `apps/desktop/src/renderer/components/settings/keyboard/QuickPromptSection.tsx`: the Settings card.

## Cross-links

- [CTO](../cto/README.md): where the message lands, and its home machine.
- [Capture gesture](../capture-gesture/README.md): the other key that works from any app.
- [Onboarding and settings](../onboarding-and-settings/README.md): Settings › Keyboard.
