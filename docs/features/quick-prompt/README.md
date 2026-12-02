# Quick prompt

A key for the whole computer pops up DAEX's real Work new-chat box over
whatever app is in front: the same composer as the Work tab, with the model
picker, permission mode, reasoning effort, the machine picker (this computer,
paired machines, DAEX Cloud with its size and Linux/Mac choice, Cursor and
Devin Cloud), the lane picker, the three-dot menu, voice, attach, dropped and
pasted images, and pasted links that become chips. After Send the pop-up says
**Started** with an **Open** button; the person stays in the app they were
in, and **Open** opens the chat in a DAEX window.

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

- New chats only. There is no chat/terminal switch and no Shell button: the
  pop-up never starts a terminal or a CLI.
- Everything the Work box does for a new chat, because it is the Work box
  (`WorkStartSurface` with `popupDraftLayout`): the box and its launch shelf,
  at the top of the window, with no wordmark and no activity panel.
- Not yet: the CTO as a target, sending into an existing chat.

## How it works

| Piece | Where | Does |
|---|---|---|
| Key, window and its life | main (`services/quickPrompt/`) | Registers the key, makes, shows, hides and destroys the pop-up, binds its window session, hands opens to a project window |
| The pop-up page | DAEX's own renderer at `#/quick-prompt` (`renderer/quickPrompt/`), the app's preload | Draws the Work box for one project and reports when it has painted |
| The open listener | every project window (`components/quickPrompt/QuickPromptOpenListener.tsx`, in `AppShell`) | Opens a started chat, or a route the pop-up asked for |

### One project, its machine and its pins

At each press main reads the project window in front, else the one used last
(`quickPromptOwnerWindow` in `main.ts`), and binds the pop-up's **window
session** to that window's project: its root, its remote binding when the
project is on another machine, and the local roots that window knows
(`bindPopupSession`). The pop-up reads it with `app.getWindowSession()` like
any DAEX window, so every call the box makes is the call the Work tab makes
for that project, with the same pins: a lane's machine, a DAEX Cloud lane, a
remote project's copy. The pop-up's session lives in its own map
(`quickPromptPopupSessions`), never in the project-window maps, so nothing
that scans "the windows showing a project" (the foreground project, project
events, window titles) ever finds it.

When the press names another project than the one the warm pop-up shows, main
binds it again before the show (`popup_rebound` in the log).

### Send, Started, Open

The box launches exactly as the Work tab does (`openLaunchedDraftSession` in
`AgentChatPane`). With `onDraftLaunched` set, a chat the draft started is
handed to the pop-up instead of opening, with the pin it was started on
(`launch.pin`, else the pin `onSessionCreated` reported for it, else the
project's binding). The pop-up shows **Started**, "In {lane}" (the lane's
display name, so the primary lane is "Main checkout") and "on {machine}" for
another machine, with **Open** and **New prompt**. It hides itself after 4 s
(`sent-timeout`); the pointer over the card holds it.

**Open** sends `{ kind: "chat", sessionId, laneId, pin, projectKey }` to main
(`IPC.quickPromptPopupOpenInMain`). Main hides the pop-up (`open`), picks the
window showing that project (the owner window first, else any window whose
project has that key, else the owner), brings it forward and sends it
`IPC.quickPromptOpenInWindow`; that window runs `openChatInWork` with the pin.

A route the box asks for (the voice setup's "Settings → Chat" link sets the
hash) is caught by the pop-up's `RouteForwarder`, which keeps the pop-up on
its own route and hands the route to a project window the same way
(`{ kind: "route" }`). Nothing typed is lost.

### The window

`quickPromptWindow.ts`:

- **macOS**: a `panel` on every Space, full-screen ones too
  (`skipTransformProcessType` keeps the Dock icon steady), always on top, shown
  with `showInactive()` and then `focus()`, so it takes the keyboard while the
  app in front stays the active app. DAEX never hides itself for the pop-up
  (no `app.hide()`). When DAEX was hidden (⌘H) at the press, showing any DAEX
  window would unhide the whole app, so its project windows are ordered out
  first and come back when the person brings DAEX forward (`activate`,
  `did-become-active`) or the pop-up opens something.
- **Windows**: a `toolbar` window (no taskbar button, not in Alt+Tab), always
  on top. Windows lets the app that received a registered hotkey take the
  foreground.
- **Linux X11**: a plain always-on-top window.

It is frameless and see-through, 720 × 740 CSS px times the page zoom, on the
display under the pointer, centred, its top a sixth of the way down, placed
while hidden. The box draws at the top and its menus open **downward**
(`preferComposerMenusBelow` in the pop-up's boot; `composerMenusOpenBelow()`
in the composer's split menus and the @ file drawer; `AnchoredMenu` flips on
its own), so every menu, the DAEX Cloud size and OS menu included, fits inside
the window. The empty part of the window lets clicks through
(`setIgnoreMouseEvents(true, { forward: true })` while the pointer is over
nothing of the box's; menus and dialogs portalled outside `#root` count as the
box). The pointer leaving the window turns click-through off, so a file
dragged in from another app reaches the box.

It shows only once its box has painted: main sends the show to the page, the
page reads its window session, applies the main window's zoom
(`ade:zoom-level`) and theme (`ade.userPreferences.v1`, read again at each
show), waits for the box to take typing plus two frames, then answers `ready`
with the show's number and its zoom; main sizes and shows the window then
(`popup_shown {cold, how, ms}`). A page that never answers is shown after 3 s
anyway, so the key never looks dead. The first show waits for the page to
say it listens (`IPC.quickPromptPopupListening`, sent by the preload when the
page subscribes), not for the load event: a dev page imports its modules
after its load event.

Life (`quickPromptWindowController.ts`): made on the first press (no
prewarm). Hidden by the key again, Escape (when no menu, list or dialog is
open; the draft stays), a click into another app, another DAEX window taking
the keyboard, **Open**, or the Started timeout. Every hide is logged with its
reason. A blur while its own file dialog is up does not hide it. After 10
minutes hidden it is destroyed with its renderer; a launch still under way in
it (`setBusy`) keeps it until that launch ends. With no project window left it
is destroyed too, so it can never be the window that keeps DAEX running. Its
page runs with `backgroundThrottling: false`, so a hidden pop-up finishes a
launch it started.

It is never a project window (`projectWindows.ts`; the audit is in the PR):

- `adeWindows()` leaves it out; `lastFocusedAdeWindowId` records project
  windows only; the window used for a capture, a deep link, a second launch,
  a desktop alert, the quit prompt, the native update dialog, a passkey
  chooser, a person check (`passwords/personCheck.ts`) and a project tab drop
  (`projectTabDragService.ts`) is never the pop-up; app commands
  (`sendAppCommand`) skip it.
- It hears main's broadcasts (a sign-out, an account change), so caches the
  account owns drop in it too. It gets no terminal output.
- It never mounts `App`: no account-settings sync or poll, no onboarding, no
  sidebar, no pages. Its calls are the Work box's own.

Security: sandboxed, context isolation on, the app's preload, no webview,
every navigation but its own page refused, windows denied. Main answers the
pop-up's channels only for its current page.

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
instead of opening the pop-up. On macOS the OS refuses nothing at all: a key
another app already registered as a global key is accepted too and shows
Ready, so there "Taken by another app" and its banner do not appear and Check
it is the only way to find the clash.

The recorder (`shared/globalAccelerator.ts`) reads the physical key
(`event.code`), since Option+Space types a no-break space on a Mac, and writes
an Electron accelerator. It needs ⌘, ⌃ or ⌥ (Ctrl or Alt elsewhere) and
refuses the OS's own chords, AltGr and Super chords, chords most apps use,
every DAEX shortcut as the person bound it and the Quick slots leader. Main
checks the shape again (`acceleratorShapeRefusal`) for every key Settings
sends and every key read from the state file. macOS needs no Accessibility or
Input Monitoring permission for this key.

The setting is per computer, in main's state file (`quickPrompt` in
`ade-state.json`): it is this machine's keyboard, and main registers the key at
launch before any window could tell it.

## Gotchas / fragile areas

- **No agent can press the key.** A key sent by `daex screen` goes to one app
  and never fires a global key on a Mac, and a Windows session with no input
  desktop takes no injected keys. Checks open the pop-up through the dev app's
  main-process inspector (`--inspect`, `controller.press()`). The real press,
  real typing in the non-activating panel, a real click passing through the
  empty part, a file dragged from Finder or Explorer and the native file
  dialog need a person at the keyboard.
- **The draft is the Work tab's.** The pop-up's box uses the Work new-chat
  draft of its project, so text left in one shows in the other.
- **Production chunks.** The pop-up's page shares the startup modules
  (`app-boot`) with the app. `rendererBoot.tsx` must stay out of that group,
  or the pop-up would start a second app in its window ("DAEX needs to reload
  this window"); `vite.bootChunks.ts` fails the build if the pop-up's chunk
  reaches it.
- **A frame after Started.** A screenshot taken right after Send can still
  show the launch shelf under the Started card for a moment on a see-through
  window; the next frame clears it.
- **Navigation events.** A `navigateToAppTarget` event raised inside the
  pop-up (none of the new-chat box's own controls raise one today) is not
  forwarded; route changes are.
- Linux X11 focus-stealing prevention (GNOME, KDE) can keep the pop-up from
  taking the keyboard; it needs a real session.

## Performance

No cost while it is off: no key, no window, no renderer, no file read (the
setting comes from main's launch read and is kept in memory), no IPC at window
mount (main pushes the key's state only while the quick prompt is on), no
timer. On: the window exists only after a press. Hidden, it runs one timer;
its renderer measured 0.0003% CPU with no wakeups over 25 s. Shown again warm
it is on screen in 12–16 ms (Mac Studio dev build); cold, 0.66–0.97 s in a
dev build. See the quick prompt rows of `docs/perf/macos-baseline.md`.

## Source file map

- `apps/desktop/src/shared/quickPrompt.ts`: settings, defaults, support,
  status, the pop-up's show/ready/open messages (`readQuickPromptOpenInMain`),
  its size and the copy.
- `apps/desktop/src/shared/quickPromptRoute.ts`: the pop-up's route, kept apart
  so the renderer's entry chunk stays small.
- `apps/desktop/src/shared/globalAccelerator.ts`: recording and checking a key
  for the whole computer.
- `apps/desktop/src/main/services/quickPrompt/`: `registerQuickPrompt.ts`
  (wiring and IPC), `quickPromptHotkey.ts`, `quickPromptWindowController.ts`
  (life, pure), `quickPromptWindow.ts` (the Electron window).
- `apps/desktop/src/main/main.ts`: the pop-up's window session
  (`quickPromptPopupSessions`, `getWindowSession`, `getActiveContext`), the
  owner window and where an open goes.
- `apps/desktop/src/main/projectWindows.ts`: which windows are project windows.
- `apps/desktop/src/renderer/quickPrompt/`: the pop-up's boot and page
  (`quickPromptPopupBoot.tsx`, `QuickPromptPopup.tsx`).
- `apps/desktop/src/renderer/lib/composerMenuSide.ts`: which side the
  composer's own menus open on.
- `apps/desktop/src/renderer/components/quickPrompt/`: the open listener and
  `useQuickPromptStatus` (Settings and the banner).
- `apps/desktop/src/renderer/components/settings/keyboard/QuickPromptSection.tsx`:
  the Settings card.

## Cross-links

- [Chat](../chat/README.md): the Work new-chat box the pop-up shows.
- [Capture gesture](../capture-gesture/README.md): the other key that works
  from any app.
- [Onboarding and settings](../onboarding-and-settings/README.md): Settings ›
  Keyboard.
