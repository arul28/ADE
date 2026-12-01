# Quick prompt

A key for the whole computer opens a small box over whatever app is in front.
What you write there goes to the CTO of the project open in DAEX, and the box
closes with a short "Sent to the CTO" row and an **Open in DAEX** button.

It is **off on every platform** until the person turns it on in
**Settings › Keyboard › Quick prompt**. Nothing is registered with the OS and
no window exists before then. The suggested key is Option+Space on macOS;
Windows and Linux X11 get a one-click "Use Ctrl+Shift+Space" (Windows keeps
Alt+Space for the window menu, and Ctrl+Alt is AltGr on many layouts). Turning
it on by default for macOS is one line, `QUICK_PROMPT_ON_BY_DEFAULT` in
`shared/quickPrompt.ts`, once the box has been checked on a Mac (see
**Not yet checked** below).

Desktop only. Linux Wayland and the hosted web client show the card with the
reason and no switch: Wayland lets no app take a key across the desktop or
place a window, and a browser tab has no desktop process. There is no CLI or
iPhone equivalent.

## What ships in the first version

- The CTO target only. `QuickPromptTarget` is a union so "new chat" and
  "an existing chat" can be added; no UI for them ships.
- Text and files (attach, paste or drop; at most 5, each under 10 MB). The
  files are read in the box (paste, drop) or by main (the file dialog, so the
  box never gets a path) and travel inline to the project window, which saves
  them on the CTO's machine.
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
(`quickPromptRelay.ts`). Only that window may answer, once. A request ends with
the answer, with "window closed" the moment that window closes, reloads or
crashes, or with a timeout (5 s for reads, 90 s for a send, which may wake the
CTO's computer). The box is never left waiting.

### The send

`sendQuickPromptToCto` (`components/quickPrompt/quickPromptCtoSend.ts`):

1. A project must be open in that window, and not switching.
2. The CTO's home: the CTO page's answer (`state/ctoHome.ts`), else the host
   mounts `useCtoHome` for up to 8 s, the same resolution the page uses.
3. `cto.ensureSession({}, homePin)`, then each file with
   `agentChat.saveTempAttachment(…, homePin)`, then `agentChat.send` with a
   send id. When a turn is running, the send is refused and the message goes as
   `agentChat.steer({ sentByUser: true }, homePin)`, as the CTO page's composer
   does; the CTO answers it as a quick reply.

**Every call carries the CTO home's pin. The tab's binding is never used as a
pin**: the CTO often lives on another computer, and a call on the tab's binding
would wake or create a CTO there. No home chosen, a home offline, or no answer
in time refuses before any machine is called.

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
  the person was in.
- **Windows**: a `toolbar` window (no taskbar button, not in Alt+Tab), always on
  top. Windows lets the app that received a registered hotkey take the
  foreground.
- **Linux X11**: a plain always-on-top window.

It opens on the display under the pointer, centred, a fifth of the way down,
placed while hidden so a move between displays of different scale never draws
at the wrong size. Its height follows its content.

Life (`quickPromptWindowController.ts`): made on the first press (no prewarm),
shown when its page has painted, hidden on a second press, Escape, a click
elsewhere or four seconds after "Sent". After 10 minutes hidden it is destroyed
with its renderer process; the next press makes a new one. While hidden it runs
one timer and nothing else. A blur while its own file dialog is up does not hide
it.

It is never a project window:

- `adeWindows()` leaves it out, so it never counts as "another window" when the
  last project window closes (that close still quits) and is never picked to
  show something in.
- It never becomes `lastFocusedAdeWindowId`, so a capture, a link or its own
  send never goes to it.
- `broadcast` and terminal output skip it, and it has an empty terminal
  subscription.
- With no project window left it is destroyed.
- Quit destroys it; a crashed renderer destroys it and the next press makes a
  new one.

Security: sandboxed, context isolation on, no webview, every navigation but its
own page refused, windows denied. Main answers the box's channels only for that
one window. The typed text and files are redacted from IPC traces
(`ipcChannelRedaction.ts`). Nothing is sent without Enter on a non-empty
message, and only the OS key (or Settings' "Open the box") shows it.

### The key

`quickPromptHotkey.ts`: registered at launch only when the person turned the
quick prompt on. A change asks the OS for the new key first and keeps the old
one if the new one is refused. It never calls `unregisterAll` (the Mac desktop
takeover's Escape shares the API). Quit gives the key back.

A refused key shows in Settings ("Taken by another app") and as a floating
banner in every project window ("⌥ Space is taken by another app", dismissal
remembered per key). An app that grabs keys itself (Alfred, Raycast and the
like) takes the key with no refusal, so Settings has **Check it**: for 20 s a
press reaches Settings instead of opening the box.

The recorder (`shared/globalAccelerator.ts`) reads the physical key
(`event.code`), since Option+Space types a no-break space on a Mac, and writes an
Electron accelerator. It needs ⌘, ⌃ or ⌥ (Ctrl or Alt elsewhere) and refuses
the OS's own chords, AltGr chords, every DAEX shortcut (a key for the whole
computer reaches DAEX's windows too) and the Quick slots leader. macOS needs no
Accessibility or Input Monitoring permission for this key.

The setting is per computer, in main's state file (`quickPrompt` in
`ade-state.json`): it is this machine's keyboard, and main registers the key at
launch before any window could tell it.

## Errors the box shows

The text stays in the box for every one of them.

| Case | Copy |
|---|---|
| No project window | Open a project in DAEX first. |
| Project switching | DAEX is still opening this project. Try again in a moment. |
| No CTO home chosen | The CTO isn't set up for {project} yet. [Open the CTO] |
| Home offline | The CTO runs on {machine}, which can't be reached right now. [Open the CTO] |
| Home not resolved in 8 s | The CTO is still opening. Try again in a moment. [Try again] |
| No session | The CTO chat is still waking up. Try again in a moment. [Try again] |
| Free Models CTO | The CTO runs on DAEX Free Models, which answer only while the chat is open. Open the CTO to send this. |
| A file refused | {file} couldn't be attached: {reason}. |
| Steer queue full | The CTO has too many messages waiting. Wait for its current turn to finish, then send again. |
| Send failed | The message didn't go out: {reason}. [Try again] |
| Window closed mid-send | The DAEX window closed before the message went out. Your text is still here. |
| No answer in 90 s | DAEX didn't confirm the send. Open the CTO to check before you send it again. |

## Not yet checked

Written and type-checked, not yet run: the macOS and Linux paths. Before the
quick prompt is on by default on a Mac, check on a real Mac:

- the panel takes the keyboard without bringing DAEX's other windows forward,
  and focus returns to the previous app on hide (else the `app.hide()`
  fallback must be confirmed to behave);
- the box over a full-screen app and with Stage Manager on;
- Option+Space registers, and "Check it" sees a press with Alfred or Raycast
  installed;
- the macOS rows of `docs/perf/macos-baseline.md` listed in **Performance**.

Linux X11 (focus-stealing prevention on GNOME and KDE) needs a real session too.

## Performance

No idle cost while it is off. On: the host is two IPC listeners per project
window; the box exists only after a press, has no subscriptions, runs one timer
while hidden and goes after 10 minutes; no backdrop-filter, no animation at
rest, the caret rests after 10 s. Measured on Windows only so far (see the PR);
the macOS rows to measure are the Processes table (a new "quick prompt
renderer, shown / hidden" row), idle Work and CTO main-thread work (must be
unchanged), and a new "key press to visible, cold and warm" row.

## Source file map

- `apps/desktop/src/shared/quickPrompt.ts`: targets, settings, defaults, support, status, the relay's messages.
- `apps/desktop/src/shared/globalAccelerator.ts`: recording and checking a key for the whole computer.
- `apps/desktop/src/main/services/quickPrompt/`: `registerQuickPrompt.ts` (wiring and IPC), `quickPromptHotkey.ts`, `quickPromptWindowController.ts`, `quickPromptWindow.ts`, `quickPromptRelay.ts`.
- `apps/desktop/src/preload/quickPromptPreload.ts`: the box's preload (`window.adeQuickPrompt`).
- `apps/desktop/src/renderer/quickPrompt/`: the box (`quickPromptBoot.tsx`, `QuickPromptBox.tsx`, `quickPrompt.css`).
- `apps/desktop/src/renderer/components/quickPrompt/`: the host and the CTO send.
- `apps/desktop/src/renderer/components/settings/keyboard/QuickPromptSection.tsx`: the Settings card.

## Cross-links

- [CTO](../cto/README.md): where the message lands, and its home machine.
- [Capture gesture](../capture-gesture/README.md): the other key that works from any app.
- [Onboarding and settings](../onboarding-and-settings/README.md): Settings › Keyboard.
