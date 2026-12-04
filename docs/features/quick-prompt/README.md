# Quick prompt

A key for the whole computer pops up DAEX's real Work new-chat box over
whatever app is in front: the same composer as the Work tab, with the model
picker, permission mode, reasoning effort, the machine picker (this computer,
paired machines, DAEX Cloud with its size and Linux/Mac choice, Cursor and
Devin Cloud), the lane picker, the three-dot menu, voice, attach, dropped and
pasted images, and pasted links that become chips. After Send the pop-up says
**Started** with an **Open** button; the person stays in the app they were
in, and **Open** opens the chat in a DAEX window.

On a Mac it is **on by default** with Option+Space, in the normal installed app
only (Stable or Beta, which are two update tracks of one install). Alpha and
source builds run beside it, and a Mac hands one key to every app that asks, so
there it stays off until the person turns it on. A
person who turned it off keeps it off. On Windows it is **off** until the
person turns it on, with a one-click "Use Ctrl+Shift+Space" (Windows keeps
Alt+Space for the window menu, and Ctrl+Alt is AltGr on many layouts). The
switch is in **Settings › Keyboard › Quick prompt**. While it is off, nothing
is registered with the OS; no window exists before the first press.
`QUICK_PROMPT_ON_BY_DEFAULT` in `shared/quickPrompt.ts` holds the defaults; a
default key goes through the same shape check as a saved one.

macOS and Windows only. Linux and the hosted web client show the card with the
reason and no switch: the pop-up has not been built or checked on Linux
(Wayland also lets no app take a key across the desktop or place a window),
and a browser tab has no desktop process. There is no CLI or iPhone
equivalent.

A bar over the box holds the **project** new chats start in (and a menu to
change it) and a **screenshot** button.

## What it does and does not do

- New chats only. There is no chat/terminal switch and no Shell button: the
  pop-up never starts a terminal or a CLI.
- Everything the Work box does for a new chat, because it is the Work box
  (`WorkStartSurface` with `popupHost`): the box and its launch shelf, at the
  top of the window, with no wordmark and no activity panel.
- Not yet: the CTO as a target, sending into an existing chat.
- Known limit, not the pop-up's own: each preference setter saves the whole
  preferences record from the page's copy, so a setting changed in one DAEX
  window can be put back by another window that changes a different setting
  before it has read the first. Two project windows do the same today. The
  pop-up narrows it by reading the saved record again at each show.

## From the notch (macOS)

On a Mac whose built-in screen has a notch, a press over that screen grows
the notch down into a black shape at once, and the box shows inside it once
painted, fading in as the shape settles; every hide fades it out as the
notch goes back up. The shape follows the box's size (a second line, the
"Started" card). Elsewhere (an external screen, the lid closed, a Mac with
no notch) the centred pop-up is unchanged. The black shape is the notch
helper's (`native/ADENotchHelper`, `services/notch/notchHelper.ts`); the box
is still this pop-up window, placed under the notch and raised over the
helper's panel (`notchAware` in `registerQuickPrompt.ts`). Design and wire
protocol: [docs/plans/daex-notch.md](../../plans/daex-notch.md). The setting
"Quick prompt drops from the notch" (Notifications › Notch) turns it off.
`DAEX_NOTCH=0` keeps the helper off; `DAEX_NOTCH_SIMULATE=1` draws a notch on a
screen with none, for development.

## How it works

| Piece | Where | Does |
|---|---|---|
| Key, window and its life | main (`services/quickPrompt/`) | Registers the key, makes, shows, hides and destroys the pop-up, binds its window session, hands opens to a project window |
| The pop-up page | DAEX's own renderer at `#/quick-prompt` (`renderer/quickPrompt/`), the app's preload | Draws the Work box for one project and reports when it has painted |
| The open listener | every project window (`components/quickPrompt/QuickPromptOpenListener.tsx`, in `AppShell`) | Opens a started chat, or a route or in-app link the pop-up asked for |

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

Each show carries the project's key as main keys a project window
(`QuickPromptShow.projectKey`, made only by `windowTarget` in `main.ts`). The
page never derives one; it hands that key back with an open. When the press
names another project than the one the warm pop-up shows, main binds it again
before the show (`popup_rebound` in the log).

While it is on screen the pop-up runs what a DAEX window runs while in use,
and stops it while hidden: the cross-machine lane sync
(`useCrossMachineLaneSync`), so "Run on" another machine lists that machine's
lanes, and the account settings sync (`useAccountSettingsSync`), so a pick
there (a DAEX Cloud size or OS) is the account's answer on every machine.
Both start after the show's window session is applied, so they start on the
press's project. The account sync starts with `readsBrainCopy`: it reads the
brain's copy of the account's values and never forces a relay pull at a show;
the project window does the merge, and the brain keeps its copy current. At
each show the page reads every saved preference again
(`reloadSavedUserPreferences`, the star pill's own key included, and the
invite pill's) before the sync starts, because each preference setter saves
the whole record: a stale copy would put back what another window changed
meanwhile.

On macOS with every window closed (DAEX keeps running), a press opens a
project window, as the Dock icon does, instead of a pop-up with no project.

### The bar

`QuickPromptBar.tsx`.

**The project.** The menu (`QuickPromptProjectMenu.tsx`) lists the projects as
Home does (`useHomeAccountProjects`), read only while it is open. A pick calls
main's own "open project" calls for this computer, another machine or DAEX
Cloud. Main sees that the caller is the pop-up and binds only the pop-up's
session (`bindQuickPromptPopup` in `main.ts`): no DAEX window changes. The
controller keeps the pick for the next presses (`picked`, `pressTarget`) while
the DAEX window still shows the project it was picked over, until the pop-up is
destroyed (10 minutes hidden). A project that opens after a later press showed
the pop-up again is dropped (`popupMayPick`). What is typed in the box goes along to the picked project
(`draftMovedToProject`), under any draft that project already holds and never
in its place; a press on another project shows that project's own draft. A
"Run on" pick belongs to the project it was made in, and a box moved
to another project takes that project's lane (`useDraftMachineRouting`).

An **Open** carries the pop-up's project (`QuickPromptOpenInWindow.project`).
When no window shows it, the window that gets the open goes to that project
first, then opens the chat or route (`QuickPromptOpenListener.showProject`).

**Screenshot.** Main takes a picture of the display the pop-up is on
(`quickPromptScreenshot.ts`, at most 2560 px on the long side) and the page
attaches it to the box (`attachFiles`). The page draws nothing for that
moment, so the pop-up is not in the picture. On a Mac without the Screen
Recording permission a notice links to System Settings.

### Send, Started, Open

The box launches exactly as the Work tab does (`openLaunchedDraftSession` in
`AgentChatPane`). Every draft launch records the machine it was sent to on its
launch job (`DraftLaunchJob.pin`, the binding the launch went out on), and the
chat is handed to the pop-up with that pin (`QuickPromptDraftHost`): a local
launch, a new lane, a DAEX Cloud lane, and Cursor or Devin Cloud. The pop-up
shows **Started**, "In {lane}" (the lane's display name, so the primary lane
is "Main checkout") and "on {machine}" for another machine, with **Open** and
**New prompt**. It hides itself after 4 s (`sent-timeout`) unless something
holds it: the pointer on the card, the person working it with the keyboard,
or an **Open** on its way or refused (a refused Open keeps the card and its
pin until the person acts). A card that has left never arms the timer again
(an Open's answer arrives after main hid the pop-up and the card unmounted),
so it cannot hide a pop-up shown again since. The pin is never guessed: a
launch with no machine recorded shows "Started" without **Open**, and says
the chat is in the Work tab.

A new DAEX Cloud lane is the one hand-off whose machine does not exist at
Send: the chat runs on the computer its launch makes, and the tab's project
it was sent from only names the repository to clone. So it is handed over
with no pin (`QuickPromptDraftLaunch.pinFromCloudLaunch`), and the card reads
the pin from the launch, `snapshot.cloud.binding`, once the computer has the
project (the same pin Work's launch rows route by), and keeps it. Until then
**Open** is disabled and reads "Starting the DAEX Cloud computer…". Sending
the tab's project as the pin would make Work remember it for the chat, and
every call to the chat would go to this computer ("Chat session '…' was not
found") until the cloud computer's slice listed it.

**Parallel models** works in the pop-up too. Its send runs in the box as in
the Work tab (new lanes, one chat each, the prompt sent to every chat), and
is handed to the host once every chat took its prompt
(`QuickPromptDraftHost.onParallelLaunched`), never before. A failure shows in
the box as it does in the Work tab, with the new lanes cleaned up. The card
says "Started 3 chats in 3 lanes" and names the lanes, and hides like a
started chat. **Open** sends `{ kind: "route" }` with the Lanes view the Work
tab goes to after a parallel launch (`/lanes?laneIds=…&workFocus=1`), so it
goes through the same Open path (main checks the window first, a refusal
keeps the card). With lanes on another machine than the tab's, the Work tab
goes nowhere and the card offers no Open.

A send in the pop-up never changes the route itself. Every route change a
send can reach goes through the host: `openLaunchedDraftSession` hands a
chat to `onDraftLaunched` (and `suppressDraftLaunchNavigation` stops the rest),
and the parallel send hands its chats to `onParallelLaunched`. The other
routes in the chat pane need something the pop-up never has: a selected
chat (the plan hand-off, a subagent's parent), the web client (its DAEX Cloud
setup cards), or a click on a Settings link, which `RouteForwarder` hands to
a project window on purpose.

A same-lane chat, Cursor and Devin Cloud reach the pop-up only once their
launch answered. A new lane (here or on another machine) and a new DAEX Cloud
lane are handed over at once, with their launch id
(`QuickPromptDraftLaunch.launchId`), and the card follows that launch in
`chatLaunchStore` (the pop-up mounts `useChatLaunchSync`, as AppShell does):
**Starting** with the launch's status line and **Open**, no timeout; then
**Started** (the agent started) with the 4 s hide; or **It didn't start**
with the launch's error, **Retry** (`retryChatLaunch`) and **Put back**
(`cancelChatLaunch` with `restorePrompt`: the lane goes, and the prompt goes
back into the box, which stayed mounted under the card). A launch cancelled
elsewhere shows **Cancelled**. While the launch is still starting or has
failed, a hide keeps the card, and the next show opens on it. A launch that
leaves the store (a runtime without brain-owned launches hands it to the
box's own chain) brings the box back, where that chain's shelf shows it. A
launch this window started that has not answered counts as busy, so the
window is not destroyed for being idle. A launch whose result comes after the box moved to another
project goes to a notice naming its project, never over that project's box;
one still starting is followed there too (Starting, then Started, or It
didn't start with **Retry**). Failed wins over an agent that started
(`isChatLaunchSucceeded`), here and on every launch card.

**Open** sends `{ kind: "chat", sessionId, laneId, pin, projectKey }` to main
(`IPC.quickPromptPopupOpenInMain`); main refuses a chat open with no pin.
Main hides the pop-up (`open`), picks the window showing that project (the
owner window when its key matches, else any project window with that key,
else the owner), brings it forward and sends it `IPC.quickPromptOpenInWindow`;
that window runs `openChatInWork` with the pin. Work leaves the board and,
in the Focus grid, focuses the chat's tile or leaves the grid when it has none,
as a row click does (`revealInFocusGrid`). It waits to say "no tile" until
Work's lists have the chat and the sidebar has reported its queue, so a
request taken on Work's first mount never turns the saved grid setting off
against an empty queue. A reveal still waiting acts only while the Open is
the person's latest word: any press, key or wheel in that window drops it,
and so does the request's 30 s. Work mounts on its first
visit, so a window that has not shown it yet (on Settings since it opened)
has no listener for the select request: `focusWorkSession` keeps a request
nobody marked heard for 30 s, and Work takes it when it mounts
(`takePendingWorkSessionSelection`).

A route the box asks for (the voice setup's "Settings → Chat" link sets the
hash) is caught by the pop-up's `RouteForwarder`, which keeps the pop-up on
its own route and hands the route to a project window the same way
(`{ kind: "route" }`). An in-app link clicked in the box (a menu's "Settings…"
row, a lane, PR or chat chip) goes the same way, whole (`{ kind: "target" }` or
`{ kind: "deeplink" }`), so the project window opens it as if it was clicked
there. Nothing typed is lost.

A Parallel models launch holds a browser lock for its lane
(`chat/launch/parallelLaunchLock.ts`). A new-chat box cleans up the lanes of an
unfinished launch only when no window holds that lock, so opening the pop-up
never deletes the lanes of a launch still running in a project window, or the
other way round. The lock also keeps the hidden pop-up alive until its launch
ends.

### The window

`quickPromptWindow.ts`:

- **macOS**: a `panel` on every Space, full-screen ones too
  (`skipTransformProcessType` keeps the Dock icon steady), always on top, shown
  with `showInactive()` and then `focus()`, so it takes the keyboard while the
  app in front stays the active app. DAEX never hides itself for the pop-up
  (no `app.hide()`). When DAEX was hidden (⌘H) at the press, showing any DAEX
  window would unhide the whole app, so its project windows are ordered out
  first. They stay out, even after the pop-up is destroyed, until the person
  brings DAEX forward (`activate`, `did-become-active`) or the pop-up opens
  something; closing the pop-up never puts them over the app in use. Brought
  forward, the window used last comes back with the keyboard (`show()`) and
  the rest behind it (`showInactive()`). Brought forward while the pop-up is
  up (a Dock click), they come back when the pop-up hides without an open and
  DAEX is still the active app, so DAEX is never active with no window.
- **Windows**: a `toolbar` window (no taskbar button, not in Alt+Tab), always
  on top. Windows lets the app that received a registered hotkey take the
  foreground.

It is frameless and see-through, 720 × 790 CSS px times the page zoom, on the
display under the pointer, centred, its top a sixth of the way down, placed
while hidden. The box draws at the top. The composer's own menus (More
controls, Send and Stop options, scheduling) open above their trigger and
flip below when the window has no room above, measured
before paint as `PermissionModePicker` and `AnchoredMenu` do, so in the pop-up
every menu, the DAEX Cloud size and OS menu included, opens downward inside
the window, and in a DAEX window nothing changes. The empty part of the window
lets clicks through (`setIgnoreMouseEvents(true, { forward: true })` while the
pointer is over nothing of the box's; menus and dialogs portalled outside
`#root` count as the box). The pointer leaving the window turns click-through
off, so a file dragged in from another app reaches the box.

It shows only once its box has painted: main sends the show to the page, the
page reads its window session, applies the main window's zoom
(`ade:zoom-level`) and every saved preference, waits for the box to take
typing plus two frames, then answers `ready` with the show's number and its
zoom; main sizes and shows the window then (`popup_shown {cold, ms}`), so a
reply that comes late still places it at its own zoom. A window is never
shown without its box: a page that has its show and does not answer within
8 s is destroyed (`popup_ready_timeout`), so the next press starts fresh,
unless a launch is under way in it (it is parked hidden instead). A show is
sent only once the page says it listens (`IPC.quickPromptPopupListening`,
sent by the preload when the page subscribes), not at the load event (a dev
page imports its modules after it); a page still loading gets up to 60 s
from the press.

Life (`quickPromptWindowController.ts`): made on the first press (no
prewarm). Hidden by the key again, Escape (when no menu, list or dialog is
open; the draft stays), a click into another app, another DAEX window taking
the keyboard, **Open**, or the Started timeout. Every hide is logged with its
reason. A blur while its own file dialog is up does not hide it. After 10
minutes hidden it is destroyed with its renderer; a launch still under way in
it (`setBusy`) keeps it until that launch ends. A press undone before the page
loaded goes on the same idle clock, and a page that fails to load destroys
the window. With no project window left it is destroyed too, so it can never
be the window that keeps DAEX running. Its page runs with
`backgroundThrottling: false`, so a hidden pop-up finishes a launch it
started. A quit saves its draft with the project windows' drafts.

It is never a project window (`projectWindows.ts`). Every place main picks
"a DAEX window" leaves it out:

| Where | Picks | The pop-up |
|---|---|---|
| `adeWindows()` (`main.ts`) | windows that count: "the last window", the link notice, the empty window for a remote Activity project, saving repository tabs | left out, like the cloud phone views |
| `sendAppCommand` (`main.ts`) | the window a menu command goes to (zoom, find, close tab) | dropped: it follows the main window's zoom, and Escape closes it |
| `lastFocusedAdeWindowId`, the front window (`main.ts`) | the window used last | project windows only |
| Desktop alerts (`main.ts`) | "is DAEX in front", the window a click opens | the focused project window |
| PTY output (`main.ts`) | windows that get terminal output | skipped |
| Broadcasts (`main.ts`) | every window | included: a sign-out or an account change drops the account's caches there too |
| Update dialog, native update install (`main.ts`), quit prompt (`quitPrompt.ts`), passkey chooser (`builtInBrowserWebAuthn.ts`), person check (`passwords/personCheck.ts`) | a native dialog's parent | the focused window other than the pop-up (`focusedWindowExceptPopup`), else a project window |
| Deep links (`protocolHandler.ts`), a second launch, the capture gesture, a file to open (`main.ts`) | the window to show something in | a project window |
| Project tab drop (`projectTabDragService.ts`) | the window a dragged tab lands in | never |
| Sentry's "is any window visible" | for error reports only | counted (left as is) |

It never mounts `App`: no onboarding, no sidebar, no pages. Its calls are the
Work box's own, plus the two syncs above, which run only while it is on screen.

Security: sandboxed, context isolation on, the app's preload, no webview,
every navigation but its own page refused, windows denied. Main answers the
pop-up's channels only for its current page.

### The key

`quickPromptHotkey.ts`: registered at launch only when the quick prompt is
on. A change asks the OS for the new key first and keeps the old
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
  draft of its project, so text left in one shows in the other. Each box
  reads the draft again when another window saves it (`storage` event in
  `AgentChatPane`): a send in Work clears the pop-up's box, a send from the
  pop-up clears Work's, and an edit in either shows in the other. Every saved
  field counts (text, files, context, lane target, model and controls),
  compared without the save time (`composerDraftContent`), and a read-back of
  the same draft keeps what only that window holds (a new lane's recipe). The
  same holds between two project windows.
- **Production chunks.** The pop-up's page shares the startup modules
  (`app-boot`) with the app. `rendererBoot.tsx` must stay out of that group,
  or the pop-up would start a second app in its window ("DAEX needs to reload
  this window"); `vite.bootChunks.ts` fails the build if the pop-up's chunk
  reaches it.
- **A frame after Started.** A screenshot taken right after Send can still
  show the launch shelf under the Started card for a moment on a see-through
  window; the next frame clears it.

## Performance

No cost while it is off: no key, no window, no renderer, no file read (the
setting comes from main's launch read and is kept in memory), no IPC at window
mount (main pushes the key's state only while the quick prompt is on), no
timer. On, the window exists only after a press; hidden, it runs one timer and
no syncs. The measured cold and warm opens, memory and hidden CPU are the
quick prompt rows of [the macOS baseline](../../perf/macos-baseline.md).

## Source file map

- `apps/desktop/src/shared/quickPrompt.ts`: settings, defaults, support,
  status, the pop-up's show/ready/hide/open messages
  (`readQuickPromptOpenInMain`, `readQuickPromptPopupHideReason`), its size
  and the copy.
- `apps/desktop/src/shared/quickPromptRoute.ts`: the pop-up's route, kept apart
  so the renderer's entry chunk stays small.
- `apps/desktop/src/shared/displayZoom.ts`: the display zoom main sizes the
  pop-up by.
- `apps/desktop/src/shared/globalAccelerator.ts`: recording and checking a key
  for the whole computer.
- `apps/desktop/src/main/services/quickPrompt/`: `registerQuickPrompt.ts`
  (wiring, IPC, where an open goes), `quickPromptHotkey.ts`,
  `quickPromptWindowController.ts` (life, pure), `quickPromptWindow.ts` (the
  Electron window, and the windows a hidden DAEX keeps off screen),
  `quickPromptScreenshot.ts`.
- `apps/desktop/src/main/main.ts`: the pop-up's window session
  (`quickPromptPopupSessions`, `getWindowSession`, `getActiveContext`), the
  owner window and each window's project key.
- `apps/desktop/src/main/projectWindows.ts`: which windows are project windows.
- `apps/desktop/src/renderer/quickPrompt/`: the pop-up's boot and page
  (`quickPromptPopupBoot.tsx`, `QuickPromptPopup.tsx`) and the bar
  (`QuickPromptBar.tsx`, `QuickPromptProjectMenu.tsx`).
- `apps/desktop/src/renderer/components/chat/AgentChatPane.tsx`:
  `QuickPromptDraftHost`, and the launch paths that hand a chat to it.
- `apps/desktop/src/renderer/components/quickPrompt/`: the open listener, the
  taken-key banner and `useQuickPromptStatus` (Settings and the banner).
- `apps/desktop/src/renderer/components/settings/keyboard/QuickPromptSection.tsx`:
  the Settings card.

## Cross-links

- [Chat](../chat/README.md): the Work new-chat box the pop-up shows.
- [Capture gesture](../capture-gesture/README.md): the other key that works
  from any app.
- [Onboarding and settings](../onboarding-and-settings/README.md): Settings ›
  Keyboard.
