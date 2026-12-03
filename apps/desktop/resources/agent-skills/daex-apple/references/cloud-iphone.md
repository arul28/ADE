# DAEX Cloud iPhone: abilities, routing, Duo, landscape, limits

Read with the **DAEX Cloud iPhone** section of `SKILL.md`. Everything here is
for `ios@cloud` (or one command with `--machine cloud`).

## Models

| `--device` | Phone | Screen (points) |
| --- | --- | --- |
| `iphone` (default) | iPhone 17 Pro | 402x874 |
| `iphone-pro-max` | iPhone 17 Pro Max (the 6.9-inch App Store size) | 440x956 |
| `iphone-duo` | iPhone Duo, Apple's foldable | 466x678 closed, 951x669 open |
| `ipad` | iPad Pro | about 834x1210 |

All run iOS 27 (the Duo on iOS 27.1 or 27.2, depending on the phone). There
is no other model, runtime or UDID to pick: `daex apple start` refuses a Mac
simulator's flags by name. For another model, an older iOS or a physical
device, use a Mac (`daex devices use ios@<Mac>`).

## Abilities

Every cloud iPhone does: `snapshot` (screen as text), `act` steps, taps,
typing, swipes, `screenshot`, `record`, `launch` (build and run), `install
--app`, `relaunch`/`terminate`, `open-url`, `logs`, `appearance`,
`content-size`, `control location|push|grant|revoke|reset_permissions`, launch
arguments and `--env` values, and a Duo's `fold closed|open`.

The rest depends on which kind of phone it is:

| Ability (`--needs` name) | Commands | Kind A | Kind B |
| --- | --- | --- | --- |
| `tests` | `daex apple test` | yes | no |
| `uninstall` | `daex apple uninstall --bundle-id <id>` | yes | yes |
| `storekit` | `control storekit <file.storekit>` | yes | no |
| `locale` | `control locale <id>` | yes | no |
| `timezone` | `control timezone <tz>` | yes | no |
| `statusBar` | `control status_bar` | yes | no |
| `perf` | `daex apple perf [--seconds N]` | no | yes |
| `shake` | `control shake` | no | yes |
| `orientation` | `control orientation landscape\|portrait` | no | yes |
| `pinch` | `daex apple pinch 2 --label "Map"`, step `pinch @x,y 0.5` | no | yes |
| `foldBook` (a Duo half open) | `daex apple fold book` | yes | no (closed and open only) |
| Key chords and arrows | `daex apple key k --cmd`, `key left` | its own answer | yes |
| `snapshot --full` | the whole tree | a file link | elements off the screen too, marked `offscreen` |
| Builds | `launch` | on the phone itself (minutes count) | before the phone starts (a failed build costs no minutes) |

`daex apple status --text` names these in words; it never names who runs the
phone.

## Routing: which phone you get

- With no phone running, a command starts one. With no need, Kind A starts
  (Kind B only when Kind A is busy, on a paid plan).
- A command that needs an ability (the table above) starts a phone that has
  it: Kind A when it can, else Kind B. `daex apple start --needs a,b` picks
  ahead for several. A need no one phone does (`tests` with `perf`) is
  refused: do them on separate phones.
- **Free plan:** Kind A only. A command that needs Kind B is refused (402)
  with what a paid plan does and what to try instead (below). Don't retry it.
- **Paid plans:** Kind B is there within a monthly allowance; past it a Kind
  B start answers "busy for this account right now".
- **A running phone never changes.** A command it can't do is refused with
  "This cloud iPhone can't …": `daex apple stop`, then run the command again
  to get one that can. The stop ends its apps and their data: reinstall after.
- `status` with no phone running lists "A new cloud iPhone can also", "When a
  command needs it, a new cloud iPhone can" and "Only a paid plan's cloud
  iPhone can". With a phone running it lists what that phone does.

## When something isn't there

| Missing | Try instead (and its limit) |
| --- | --- |
| anything | A Mac's simulator does all of it: `daex machines list --projects --text`, then `daex devices use ios@<Mac>` (asks no credits; needs a Mac on the account) |
| `orientation` | A SwiftUI preview with `#Preview(traits: .landscapeLeft)`, or the `ipad` model; a layout check only, no live rotation |
| `perf` | Instruments on a Mac |
| `tests` | `daex apple test` on a Mac, or CI |
| `shake` | Call the shake handler from a debug launch argument |
| `pinch` | The app's own zoom control or a double tap |
| `locale` | `relaunch --bundle-id <id> -- -AppleLanguages "(fr)" -AppleLocale fr_FR` (the app's own strings; system UI stays English) |
| `storekit` | A Mac with the `.storekit` file |
| a screen that won't read as text | `screenshot`, then `tap x y` in the screenshot's points (pixels / 3) |

## iPhone Duo

- Boots closed, on the outer screen. `daex apple fold open` uses the inner
  screen flat, `fold book` half open (Kind A only), `fold closed` goes back.
- Each fold answers once that screen is in use and names the new size. Every
  position changes: `snapshot` again before `tap x y`.
- `daex apple posture` and `status` say which screen is in use, as this
  machine last folded it (a fold in the viewer or on another machine shows
  after the next `fold`).
- A fold with no phone running starts a Duo. On a running phone of another
  model it says to stop first; `daex apple start --device iphone-duo` after.
- For proof of a fold, `record start`, then the folds, then `record stop` (see
  the recording limit below), or a screenshot per posture.

## Landscape (`control orientation`)

- Kind B only. Landscape is one fixed side (the phone can't pick left or
  right). The home screen never turns: open an app first.
- `screenshot` comes back upright, in the landscape screen's pixels.
- An app's own screen and system alerts read as text in landscape points;
  taps by label and by `tap x y` aim at the landscape screen.
- Some apps answer no text while landscape (Safari does): the screen text says
  so. Use the screenshot and `tap x y`, or turn back to portrait to read.
- `control orientation portrait` before you stop, if a later step reads text.

## Limits

- One phone per account, shared by every chat and machine.
- Credits count from start to stop, idle minutes included; it stops by itself
  after 5 minutes with no input, at 2 hours, or when the credits run out.
- `record`: Kind B ends a recording by itself after 3 minutes (sooner, about
  a minute, on a busy screen: about 160 MB); `record stop` then saves what it
  has. Keep takes short.
- `--env` values: no spaces in a value (Kind A); pass those as launch
  arguments after `--`.
- `content-size` takes iOS's sizes: `xs` … `xxxl`, `ax-m` … `ax-xxxl`, or the
  Mac's names (`accessibility-large`); no numeric scale.
- Screenshots and recordings are filed to the proof drawer; a link from Kind
  A lasts 7 days.
