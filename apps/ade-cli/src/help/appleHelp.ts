import { APPLE_DEVICE_CLEANUP_INTERVAL_MS, APPLE_RELEASED_DEVICE_GRACE_MS } from "../../../desktop/src/shared/types/iosSimulator";
import { ADE_BANNER } from "./banner";
import { BRAND } from "../../../desktop/src/shared/brand";

const GRACE_MINUTES = Math.round(APPLE_RELEASED_DEVICE_GRACE_MS / 60_000);
const CLEANUP_MINUTES = Math.round(APPLE_DEVICE_CLEANUP_INTERVAL_MS / 60_000);

/** Help for each `ade apple` subcommand, by name. */
export const IOS_SIMULATOR_SUBCOMMAND_HELP: Record<string, string> = {
  status: `${ADE_BANNER}
  iOS Simulator: status

  Shows macOS support, Xcode and simulator-control readiness, the active booted device,
  and the drawer's active simulator session. Start here when a simulator action
  fails or when an agent needs to know whether ${BRAND.NAME} owns a running session.

    $ daex --socket apple status --text

  Flags:
    --text                 Compact human-readable readiness summary.
    --json                 Full JSON payload with tool install hints.
`,
  devices: `${ADE_BANNER}
  iOS Simulator: devices

  Lists available iOS simulator devices. Aliases: list, ls.

    $ daex --socket apple devices --text

  Flags:
    --text                 Compact table.
    --json                 Full device records.
`,
  apps: `${ADE_BANNER}
  iOS Simulator: apps

  Lists launchable app targets from root-level .xcodeproj bundles,
  apps/*/*.xcodeproj projects, DerivedData, and apps already installed on the
  selected simulator. Aliases: targets, launchable, launchables.

    $ daex --socket apple apps --device <udid> --text

  Flags:
    --device, --udid <id>  Simulator device to inspect.
    --project-root <path>  Root to scan; defaults to the lane worktree.
    --lane, --lane-id <id> Lane whose worktree to scan.
    --text                 Compact table with target ids.
`,
  launch: `${ADE_BANNER}
  iOS Simulator: launch

  Boots the simulator, resolves/builds/installs a target, launches the app, and
  claims the ${BRAND.NAME} drawer session. Use --socket when the drawer and agents should
  share one long-lived simulator service. Alias: open.

    $ daex --socket apple launch --target <id> --text
    $ daex --socket apple launch --bundle-id com.example.app --no-build --text
    $ daex --socket apple launch --configuration Release --text
    $ daex --socket apple launch --bundle-id com.ade.ios --no-build --text -- -adePreviewScreen duo-home

  Everything after "--" is passed to the app as launch arguments (put --text
  before it). The summary names the configuration it built.

  A build root with an XcodeGen project.yml and no .xcodeproj (or only one
  git does not track) runs XcodeGen first and says so; without XcodeGen the
  error says how to install it (brew install xcodegen). Same for install and test.

  --machine <name> (no --lane) builds your code there: it first matches this
  checkout, uncommitted changes included (--code as-is uses it as it is,
  --code fresh throws away changes made there). A cold build waits as long
  as it would here and prints "still running" lines to stderr meanwhile.
  --clone sets this repo up there first. The simulator session there is let
  go when this chat's turn ends (the device stays on). daex devices use
  ios@<name> sends every apple command there with no flag.

  Flags:
    --device, --udid <id>       Simulator device.
    --target, --target-id <id>  Target id from "apple apps".
    --bundle-id, --bundle <id>  Launch an installed app by bundle id.
    --app-bundle, --app <path>  Install/launch a built .app bundle.
    --project, --xcodeproj <p>  Xcode project path.
    --scheme <name>             Xcode scheme.
    --project-root <path>       Build root; defaults to the lane worktree.
    --lane, --lane-id <id>      Lane to build in and bind the session to.
    --chat-session <id>         Owner chat session for the single-owner lock.
    --no-build                  Skip xcodebuild.
    --configuration <name>      Xcode build configuration; default Debug.
    --launch-arg=<value>        One launch argument; repeatable. Same as after "--".
    --force, -f                 Take over another chat's session; the new target
                                is validated before the owner is evicted.
    --mode snapshot|live        Inspector launch mode; default live.
    --foreground                Bring Simulator.app to the front; default is background.
    --open-drawer               Also open the iOS drawer for the user.
    --follow                    Announce the wait up front; per-step progress is
                                not streamed, the summary prints at the end.
    --arg KEY=VALUE             Extra service args for advanced launch options.
`,
  proof: `${ADE_BANNER}
  iOS Simulator: proof

  Captures a simulator screenshot and files it in the chat's proof drawer.
  Alias: promote.

    $ daex --socket apple proof --caption "Settings screen after the fix" --text

  Flags:
    --caption <text>       Artifact description; also the default title.
    --title <text>         Artifact title.
    --out <path>           Screenshot path; relative to the build root.
    --device, --udid <id>  Simulator device.
    --project-root <path>  Build root; defaults to the lane worktree.
`,
  claim: `${ADE_BANNER}
  iOS Simulator: claim

  Attributes an already-running simulator session to a lane and chat. This is
  not a step in a normal launch — "launch" claims the session itself.

  Claim rewrites the owning chat, so it is an ownership call: taking a session
  another chat owns is refused with IOS_SIMULATOR_OWNED_BY_OTHER_SESSION unless
  you say you mean it. Re-attributing only the lane never trips the guard.

    $ daex --socket apple claim --lane <lane-id> --text
    $ daex --socket apple claim --lane <lane-id> --ignore-ownership --text

  Flags:
    --lane, --lane-id <id>   Required; defaults to $ADE_LANE_ID.
    --chat-session <id>      Owner chat session; defaults to $DAEX_CHAT_SESSION_ID.
    --ignore-ownership       Take a session another chat owns, deliberately. No
                             teardown: the session, its helper capture and the
                             launch lock all stay up, only the owner changes.
    --force, -f              Same bypass, spelled the way launch/shutdown spell
                             it. Unlike "shutdown --force" it resets nothing.
    --arg ignoreOwnership=true
                             The generic escape hatch; equivalent to the flags.
`,
  shutdown: `${ADE_BANNER}
  iOS Simulator: shutdown

  Stops live view state, releases the drawer session, and clears related simulator work.
  The device stays on. To power the lane's device off, use "apple stop".
  Aliases: teardown, end, end-session.

  Shutdown carries the caller's chat session ($DAEX_CHAT_SESSION_ID or
  --chat-session). Releasing a session owned by a different chat is refused.
  The check is cooperative — it stops accidents, not determined callers:
  --force gets through, so does --ignore-ownership (the bypass without the
  hard reset), and so does naming the owner's own chat session id, which
  "ios-sim status" reports to anyone who asks. Ask before evicting another chat.

    $ daex --socket apple shutdown --text
    $ daex --socket apple shutdown --force --text
    $ daex --socket apple shutdown --ignore-ownership --text

  Flags:
    --force, -f            Release a session owned by another chat, and hard-reset
                           the launch lock and the helper's capture with it.
    --ignore-ownership     Release a session owned by another chat without the
                           hard reset: no capture teardown, no launch-lock reset.
    --chat-session <id>    Caller chat session; defaults to $DAEX_CHAT_SESSION_ID.
`,
  actions: `${ADE_BANNER}
  iOS Simulator: actions

  Lists every callable ios_simulator action exposed through ${BRAND.NAME}'s generic action
  bridge. Use this when a typed subcommand is missing a niche argument.

    $ daex --socket apple actions --text
    $ daex actions run ios_simulator.getStatus --text
`,
  screenshot: `${ADE_BANNER}
  iOS Simulator: screenshot

  Captures a one-shot PNG from the simulator via simctl. Alias: capture.
  Prints the written file path; read that file instead of the data URL.
  The shot is filed as proof and the command prints its cite: line; paste
  that line to show it (attaching the same file again is refused as a
  duplicate). --no-proof takes a scratch shot that files nothing.

    $ daex --socket apple screenshot --out shot.png --text
    $ daex --socket apple screenshot --no-proof --text

  Flags:
    --out <path>           Where to write the PNG; must be under the build root (relative paths resolve there).
    --no-proof             Do not file the shot in the proof drawer.
    --device, --udid <id>  Simulator device; defaults to the active session or booted device.
    --project-root <path>  Build root; defaults to the lane worktree.
`,
  snapshot: `${ADE_BANNER}
  iOS Simulator: snapshot

  Captures screenshot + ADEInspector/accessibility elements for the current
  simulator screen. Use this before asking an agent to find the current screen
  in SwiftUI code. Aliases: screen, elements.

    $ daex --socket apple snapshot --text

  Flags:
    --device, --udid <id>  Simulator device.
    --project-root <path>  Project root for source matching.
    --arg x=<n> --arg y=<n> Optional hit-test point in screenshot pixels.
`,
  inspector: `${ADE_BANNER}
  iOS Simulator: inspector

  Reads the DEBUG ADEInspector snapshot published by the launched app. This is
  lower-level than "snapshot" and does not include screenshot/accessibility fallback.

    $ daex --socket apple inspector --text

  Flags:
    --device, --udid <id>  Simulator device.
`,
  inspect: `${ADE_BANNER}
  iOS Simulator: inspect

  Hit-tests a point and returns the best matching context item without committing
  it to the drawer composer. Aliases: hit-test, hover.

    $ daex --socket apple inspect --x 120 --y 420 --screenshot --text

  Flags:
    --x <n> --y <n>        Required screenshot-pixel coordinates.
    --device, --udid <id>  Simulator device.
    --project-root <path>  Project root for Swift source matching.
    --screenshot           Include screenshot data in the context result.
`,
  "preview-status": `${ADE_BANNER}
  iOS Simulator: preview-status

  Checks Xcode Preview Lab readiness: Xcode version, mcpbridge availability,
  Xcode running state, selected project window, setup warnings, and docs URL.
  Alias: preview-doctor.

    $ daex --socket apple preview-status --source apps/ios/ADE/Views/Home.swift --line 42 --text

  Flags:
    --project-root <path>  ${BRAND.NAME} project root.
    --source, --file <p>   Swift file used to bias preview discovery.
    --line <n>             Source line used to bias preview discovery.
`,
  previews: `${ADE_BANNER}
  iOS Simulator: previews

  Lists discoverable #Preview and PreviewProvider definitions, ranked around a
  selected Swift file when supplied. Aliases: preview-list, list-previews.

    $ daex --socket apple previews --source apps/ios/ADE/Views/Home.swift --text

  Flags:
    --project-root <path>  ${BRAND.NAME} project root.
    --source, --file <p>   Swift file to rank nearby previews.
    --line <n>             Optional source line.
`,
  "preview-match": `${ADE_BANNER}
  iOS Simulator: preview-match

  Resolves the best Preview Lab target for the current simulator/source context.
  Aliases: match-preview, resolve-preview.

    $ daex --socket apple preview-match --source apps/ios/ADE/Views/Home.swift --line 42 --text

  Flags:
    --project-root <path>  ${BRAND.NAME} project root.
    --source, --file <p>   Selected Swift file.
    --line <n>             Optional source line.
    --label <text>         Visible element label used for a suggested preview title.
    --component-id <id>    ADEInspector component id used for a suggested preview.
`,
  "preview-ensure": `${ADE_BANNER}
  iOS Simulator: preview-ensure

  Opens this lane's iOS project in Xcode when needed and waits briefly for
  Xcode MCP Preview Lab readiness. Aliases: ensure-preview, preview-workspace.

    $ daex --socket apple preview-ensure --text

  Flags:
    --project-root <path>  ${BRAND.NAME} project root.
    --source, --file <p>   Optional Swift file context.
    --line <n>             Optional source line.
    --no-open              Check readiness without opening Xcode.
    --timeout-ms <n>       Wait time for Xcode readiness; default 12000.
`,
  "preview-render": `${ADE_BANNER}
  iOS Simulator: preview-render

  Renders a SwiftUI preview through Xcode MCP and returns the snapshot path/data.
  This is the final command agents should run after finding or adding a preview.
  Aliases: render-preview, preview.

    $ daex --socket apple preview-render --source apps/ios/ADE/Views/Home.swift --index 0 --text

  Flags:
    --source, --file <p>   Required Swift source file. Absolute, project-relative,
                           or Xcode-project-relative paths are accepted.
    --index <n>            Preview definition index in the file; default 0.
    --tab, --tab-identifier <id> Xcode window tab from preview-status.
    --timeout <sec>        Render timeout, 5-240 seconds; default 120.
    --project-root <path>  ${BRAND.NAME} project root.
`,
  "preview-current": `${ADE_BANNER}
  iOS Simulator: preview-current

  Resolves and renders the Preview Lab target for the current simulator
  selection. Run "select" first, or pass --source/--line explicitly.
  Aliases: current-preview, preview-open-current, open-current-preview.

    $ daex --socket apple select --x 120 --y 420 --text
    $ daex --socket apple preview-current --text
    $ daex --socket apple preview-current --source apps/ios/ADE/Views/Home.swift --line 42 --text

  Flags:
    --source, --file <p>   Optional Swift source file; defaults to last selected element.
    --line <n>             Optional source line; defaults to last selected element.
    --label <text>         Visible element label used for a suggested preview title.
    --component-id <id>    ADEInspector component id used for a suggested preview.
    --tab, --tab-identifier <id> Xcode window tab from preview-status.
    --timeout <sec>        Render timeout, 5-240 seconds; default 120.
    --project-root <path>  ${BRAND.NAME} project root.
`,
  "preview-open": `${ADE_BANNER}
  iOS Simulator: preview-open

  Opens apps/ios/ADE.xcodeproj in Xcode so Xcode MCP Preview Lab can connect.
  Aliases: open-preview-workspace, open-xcode.

    $ daex apple preview-open --project-root <path> --text

  Flags:
    --project-root <path>  ${BRAND.NAME} project root.
`,
  "stream-start": `${ADE_BANNER}
  iOS Simulator: stream-start

  Starts ${BRAND.NAME}'s live H.264 view of the device framebuffer via the vendored
  helper. No Screen Recording grant and no Simulator.app window. There is one
  encoder now, so there is no backend to choose and no second start verb.
  Boots the device first if it is off: this is an explicit start. Viewers
  (the pane, a phone) never boot and get APPLE_DEVICE_OFF instead.
  Aliases: start-stream, stream, window-start, start-window, mirror-start,
  start-mirror, preview-start, start-preview.

    $ daex --socket apple stream-start --fps 60 --text
    $ daex --socket apple stream-start --scale-factor 0.5 --bitrate-kbps 2500 --text

  Flags:
    --device, --udid <id>       Simulator device.
    --fps <n>                   Target fps.
    --scale-factor, --scale <n> Downscale 0.1 to 1. Lower sends fewer pixels.
    --bitrate-kbps <n>          Encoder bitrate cap in kilobits per second.
    --compression-quality <n>   0.1 to 1. Lower spends fewer bits.
`,
  "stream-status": `${ADE_BANNER}
  iOS Simulator: stream-status

  Shows whether the live view is active, the refresh rate, simulator control
  status, and last error.

    $ daex --socket apple stream-status --text
`,
  "stream-stop": `${ADE_BANNER}
  iOS Simulator: stream-stop

  Stops the live view without necessarily releasing the simulator session.
  Aliases: stop-stream, live-stop, stop-live.

    $ daex --socket apple stream-stop --text
`,
  select: `${ADE_BANNER}
  iOS Simulator: select

  Hit-tests a point, emits a drawer selection event, and attaches the resulting
  iOS context to the active chat composer. Use --socket so the drawer receives it.

    $ daex --socket apple select --x 120 --y 420 --text

  Flags:
    --x <n> --y <n>        Required screenshot-pixel coordinates.
    --device, --udid <id>  Simulator device.
    --project-root <path>  Project root for Swift source matching.
`,
  tap: `${ADE_BANNER}
  iOS Simulator: tap

  Sends a tap when simulator controls are available.

    $ daex --socket apple tap --x 120 --y 420 --text
    $ daex --socket apple tap 120 420 --text

  Flags:
    --x <n> --y <n>        Required point coordinates.
    --device, --udid <id>  Simulator device.
`,
  "long-press": `${ADE_BANNER}
  iOS Simulator: long-press

  Holds a press at one point, then lifts it: what opens a context menu or
  starts a drag to reorder. A tap holds for no time at all. Aliases:
  longpress, press-and-hold.

    $ daex --socket apple long-press 120 420 --text
    $ daex --socket apple long-press --x 120 --y 420 --duration-ms 1500 --text

  Flags:
    --x <n> --y <n>        Required point coordinates (device points).
    --duration-ms <n>      How long to hold. Default 1000, from 100 to 5000.
    --device, --udid <id>  Simulator device.
`,
  drag: `${ADE_BANNER}
  iOS Simulator: drag / swipe

  Sends a swipe to the active launched app. "swipe" is an alias of drag.

    $ daex --socket apple drag --start-x 120 --start-y 700 --end-x 120 --end-y 250 --text
    $ daex --socket apple swipe 120 700 120 250 --duration-ms 250 --text

  Flags:
    --start-x <n> --start-y <n> Required start coordinates.
    --end-x <n> --end-y <n>     Required end coordinates.
    --duration-ms <n>           Swipe duration in milliseconds, at most 5000.
    --device, --udid <id>       Simulator device.
`,
  type: `${ADE_BANNER}
  iOS Simulator: type

  Types text into the active launched app. Alias: text.

    $ "$DAEX_CLI_PATH" apple type "hello" --text
    $ "$DAEX_CLI_PATH" apple type "reddit" --submit --text
    $ "$DAEX_CLI_PATH" apple type --value "hello" --text

  Flags:
    --value, --message <v> Text to type. --text <value> is also accepted for
                           compatibility, but --text by itself controls ${BRAND.NAME}'s
                           human-readable output mode.
    --submit               Press Return after the text (submits a search or form).
    --device, --udid <id>  Simulator device.
`,
  key: `${ADE_BANNER}
  iOS Simulator: key

  Presses one key as a hardware keyboard would, with modifiers held around it.

    $ "$DAEX_CLI_PATH" apple key return --text
    $ "$DAEX_CLI_PATH" apple key escape --text
    $ "$DAEX_CLI_PATH" apple key right --cmd --text
    $ "$DAEX_CLI_PATH" apple key f --cmd --text

  Keys: return (enter), escape (esc), delete (backspace), forward-delete, tab,
  space, up, down, left, right, home, end, page-up, page-down, or one letter
  or digit. To type text and then press Return, use: apple type "<text>" --submit.

  Flags:
    --cmd, --shift, --alt, --ctrl  Hold these while the key is pressed.
    --device, --udid <id>  Simulator device.
`,
  "open-device": `${ADE_BANNER}
  iOS Simulator: open-device

  Boots a simulator and opens a device session on it. Aliases: open-sim, boot.

  A device session is not an app session. It builds nothing and installs
  nothing. Use it to look at a simulator, or to drive an app that is already
  installed. Use "launch" when you want ${BRAND.NAME} to build and install your code.

  ${BRAND.NAME} shuts the device down again only when ${BRAND.NAME} booted it.

    $ daex --socket apple open-device --text
    $ daex --socket apple open-device --device <udid> --no-window --text

  Flags:
    --device, --udid <id>  Simulator device; defaults to a booted device.
    --lane, --lane-id <id> Lane to bind the device session to.
    --chat-session <id>    Owner chat session for the single-owner lock.
    --no-window            Keep the device headless; skip Simulator.app.
    --force, -f            Take a device session another chat owns.
`,
  "close-device": `${ADE_BANNER}
  iOS Simulator: close-device

  Releases this chat's device session. Alias: close-sim.

  The simulator keeps running unless ${BRAND.NAME} booted it. Pass --shutdown to shut
  down a device ${BRAND.NAME} did not boot.

  A shutdown is skipped while another chat runs an app on that device, even
  with --shutdown. Only --force goes through. --ignore-ownership does not:
  it steps around the device-session guard in your own name and nothing else.

    $ daex --socket apple close-device --text
    $ daex --socket apple close-device --shutdown --text

  Flags:
    --device, --udid <id>  Simulator device.
    --chat-session <id>    Caller chat session; defaults to $DAEX_CHAT_SESSION_ID.
    --force, -f            Release a session another chat owns, and shut the
                           device down even when another chat runs an app there.
    --ignore-ownership     Skip the device-session owner check in your own name.
                           Never shuts down a device another chat is using.
    --shutdown             Shut the device down even when ${BRAND.NAME} did not boot it.
`,
  "device-session": `${ADE_BANNER}
  iOS Simulator: device-session

  Reports the device session ${BRAND.NAME} holds: which simulator, which chat owns it,
  which lane it is bound to, when it opened, and whether ${BRAND.NAME} booted the device.
  Alias: session.

  Answers null when no device session is open. "status" reports the same record
  alongside the app session and the live view; this reads it on its own.

    $ daex --socket apple device-session --text

  Flags:
    --text                 Compact human-readable record.
    --json                 Full device session record.
`,
  settings: `${ADE_BANNER}
  iOS Simulator: settings

  Reads the device's appearance, content size, accessibility options, last set
  location, and status bar override state. Alias: device-settings.

  simctl cannot read a location or a status bar back. Those two fields report
  what ${BRAND.NAME} last set in this process, and reset when the runtime restarts.

    $ daex --socket apple settings --text

  Flags:
    --device, --udid <id>  Simulator device.
`,
  appearance: `${ADE_BANNER}
  iOS Simulator: appearance

  Switches the device between light and dark mode. Runs "simctl ui appearance".

    $ daex --socket apple appearance dark --text
    $ daex --socket apple appearance --appearance light --text

  Flags:
    --appearance light|dark  Appearance to set; a positional value works too.
    --device, --udid <id>    Simulator device.
`,
  "content-size": `${ADE_BANNER}
  iOS Simulator: content-size

  Sets the Dynamic Type size. Runs "simctl ui content_size". Alias: text-size.

    $ daex --socket apple content-size accessibility-extra-large --text

  Flags:
    --content-size, --size <name>  Size to set; a positional value works too.
                                   Values: extra-small, small, medium, large,
                                   extra-large, extra-extra-large,
                                   extra-extra-extra-large, accessibility-medium,
                                   accessibility-large, accessibility-extra-large,
                                   accessibility-extra-extra-large,
                                   accessibility-extra-extra-extra-large.
    --device, --udid <id>          Simulator device.
`,
  accessibility: `${ADE_BANNER}
  iOS Simulator: accessibility

  Turns one accessibility option on or off. Alias: a11y.

  Only increase-contrast is a "simctl ui" option. ${BRAND.NAME} writes the rest to
  com.apple.Accessibility and then posts a notifyutil notification, because a
  preference written without the notification is read by nothing until the app
  relaunches.

    $ daex --socket apple accessibility reduce-motion on --text
    $ daex --socket apple a11y --option bold-text --off --text

  Flags:
    --option <name>        Option to set; a positional value works too. Values:
                           increase-contrast, reduce-motion, reduce-transparency,
                           button-shapes (Show Borders), bold-text, invert-colors,
                           grayscale, voice-over.
    --on, --off            State to set; positional on/off works too.
    --device, --udid <id>  Simulator device.
`,
  location: `${ADE_BANNER}
  iOS Simulator: location

  Sets or clears the simulated GPS location. Runs "simctl location".

    $ daex --socket apple location 37.7749 -122.4194 --text
    $ daex --socket apple location --latitude 37.7749 --longitude -122.4194 --text
    $ daex --socket apple location --clear --text

  Flags:
    --latitude, --lat <n>  Latitude, -90 to 90; a positional value works too.
    --longitude, --lon <n> Longitude, -180 to 180; a positional value works too.
    --clear                Clear the override instead of setting one.
    --device, --udid <id>  Simulator device.
`,
  permission: `${ADE_BANNER}
  iOS Simulator: permission

  Grants, revokes, or resets one privacy permission. Runs "simctl privacy".
  Alias: privacy.

  A reset takes the whole service back to its default and needs no bundle id.
  A grant or a revoke acts on one app and needs one.

    $ daex --socket apple permission grant photos --bundle-id com.example.app --text
    $ daex --socket apple privacy reset location --text

  Flags:
    --action <name>        grant, revoke, or reset; a positional works too.
    --service <name>       Privacy service; a positional works too. Values: all,
                           calendar, contacts-limited, contacts, location,
                           location-always, photos-add, photos, media-library,
                           microphone, motion, reminders, siri.
    --bundle-id <id>       App to act on; required for grant and revoke.
    --device, --udid <id>  Simulator device.
`,
  push: `${ADE_BANNER}
  iOS Simulator: push

  Sends an APNs notification to an installed app. Runs "simctl push".

  Pass --title and --body for a simple alert. Pass --payload for a full APNs
  body. ${BRAND.NAME} fills aps.alert in from --title and --body when the payload omits
  it. The payload file is deleted after the send.

    $ daex --socket apple push --bundle-id com.example.app --title Hi --body "You have mail" --text
    $ daex --socket apple push --bundle-id com.example.app --payload '{"aps":{"badge":3}}' --text

  Flags:
    --bundle-id <id>       Required target app.
    --title <text>         Alert title.
    --body <text>          Alert body.
    --payload <json>       APNs payload as a JSON object string.
    --device, --udid <id>  Simulator device.
`,
  "open-url": `${ADE_BANNER}
  iOS Simulator: open-url

  Opens a URL or a deeplink on the device. Runs "simctl openurl".

    $ daex --socket apple open-url myapp://settings --text

  Flags:
    --url <url>            URL to open; a positional value works too.
    --device, --udid <id>  Simulator device.
`,
  terminate: `${ADE_BANNER}
  iOS Simulator: terminate

  Stops a running app on the device. Runs "simctl terminate". Alias: kill-app.

    $ daex --socket apple terminate --bundle-id com.example.app --text

  Flags:
    --bundle-id <id>       Required app to stop.
    --device, --udid <id>  Simulator device.
`,
  relaunch: `${ADE_BANNER}
  iOS Simulator: relaunch

  Restarts the app that is already installed. Runs "simctl terminate" and then
  "simctl launch". It does not build. Use "launch" to see a code change; use
  this to see the app from its first screen again.

    $ daex --socket apple relaunch --bundle-id com.example.app --text
    $ daex --socket apple relaunch --bundle-id com.ade.ios --text -- -adePreviewScreen duo-home

  Everything after "--" is passed to the app as launch arguments.

  Flags:
    --bundle-id <id>       Required app to restart.
    --launch-arg=<value>   One launch argument; repeatable.
    --device, --udid <id>  Simulator device.
`,
  uninstall: `${ADE_BANNER}
  iOS Simulator: uninstall

  Removes an app and its container from the device. Runs "simctl uninstall".
  Use it to prove a first-run flow.

  This is the one guarded device tool. It refuses a caller that is not the chat
  holding the device session. Name your chat with --chat-session, or take it
  anyway with --force.

    $ daex --socket apple uninstall --bundle-id com.example.app --text

  Flags:
    --bundle-id <id>       Required app to remove.
    --chat-session <id>    The chat asking. Defaults to $DAEX_CHAT_SESSION_ID.
    --force                Uninstall even when another chat holds the device.
    --device, --udid <id>  Simulator device.
`,
  "status-bar": `${ADE_BANNER}
  iOS Simulator: status-bar

  Overrides or clears the status bar. Runs "simctl status_bar". Set 9:41 and
  full bars before a screenshot so the shot stays stable.

    $ daex --socket apple status-bar --time 9:41 --wifi-bars 3 --battery-level 100 --text
    $ daex --socket apple status-bar --clear --text

  Flags:
    --time <text>          Displayed time, such as 9:41.
    --data-network <name>  Network label, such as wifi or 5g.
    --wifi-bars <n>        Wi-Fi bars, 0 to 3.
    --cellular-bars <n>    Cellular bars, 0 to 4.
    --battery-level <n>    Battery percentage, 0 to 100.
    --battery-state <name> charging, charged, or discharging.
    --clear                Remove the override instead of setting one.
    --device, --udid <id>  Simulator device.
`,
  "app-state": `${ADE_BANNER}
  iOS Simulator: app-state

  Reports whether an app runs right now, and its pid. Reads "launchctl list"
  on the device. A shut down device answers "not running" rather than failing.

    $ daex --socket apple app-state --bundle-id com.example.app --text

  Flags:
    --bundle-id <id>       Required app to check.
    --device, --udid <id>  Simulator device.
`,
  "log-start": `${ADE_BANNER}
  iOS Simulator: log-start

  Starts the device event log. Alias: logs-start.

  ${BRAND.NAME} streams "log stream" from the device and interleaves its own actions in
  the same order, so the log shows what ${BRAND.NAME} did between two app log lines.

    $ daex --socket apple log-start --bundle-id com.example.app --text

  The log follows one app. "log stream" reads the whole device, so a run with
  no bundle id returns every other app's rows and the system's besides.

  There is one log process per host, so this is refused for a chat that owns
  neither half of the simulator, and refused again for a chat that did not
  start the log already running — a stake in the simulator is not a stake in
  the log. A log nobody started is free to take.

  Flags:
    --device, --udid <id>  Simulator device.
    --bundle-id <id>       Required. Keep only rows from this app: its own
                           process (the installed executable) and its
                           bundle-id os_log subsystem.
    --subsystem <prefix>   Keep this os_log subsystem instead of the bundle id
                           (an app that logs as com.acme.app while its bundle
                           id is com.acme.app.dev).
    --process <name>       Keep this process instead of the app's executable.
    --chat-session <id>    Caller chat session; defaults to $DAEX_CHAT_SESSION_ID.

  print() never reaches the device log; use Logger or NSLog. When no app line
  arrives, "apple log" says so and names the filter.
    --force, -f            Start it anyway: skips both checks and takes over a
                           log another chat started.
`,
  "log-stop": `${ADE_BANNER}
  iOS Simulator: log-stop

  Stops the device event log and returns the final page. Alias: logs-stop.

  There is one log process per host, so the chat that started the running log
  is the only one that can stop it. Owning the device session or the app
  session is not enough on its own.

    $ daex --socket apple log-stop --text

  Flags:
    --chat-session <id>    Caller chat session; defaults to $DAEX_CHAT_SESSION_ID.
    --force, -f            Stop a log another chat started.
`,
  log: `${ADE_BANNER}
  iOS Simulator: log

  Reads buffered event log rows. Alias: logs.

  Each page returns a cursor. Pass it back as --since to read only new rows.
  The page also reports how many rows the ring dropped since the last read.

    $ daex --socket apple log --limit 100 --text
    $ daex --socket apple log --since 412 --text

  Flags:
    --device, --udid <id>  Simulator device.
    --since, --since-id <n> Return only rows after this id.
    --limit <n>            Maximum rows to return.
`,
  "find-element": `${ADE_BANNER}
  iOS Simulator: find-element

  Finds one on-screen element by query and reports how many matched. Alias:
  find. Run "snapshot" first to read the available refs, labels, and roles.

  A query is a claim about the app, such as "the button labelled Continue".
  A coordinate tap is a guess that the layout did not move.

    $ daex --socket apple find-element --label Continue --text
    $ daex --socket apple find --role Button --index 1 --text

  Flags:
    --ref <ref>            Element ref from a snapshot (its ref column). Refs come
                           from the identifier or the label, so they stay the same
                           between snapshots; the tree id (accessibility:0.1.2) works
                           only while the layout does not move.
    --identifier <id>      Accessibility identifier.
    --label <text>         Accessibility label, case-insensitive. With no exact match,
                           find, tap and fill take the one label that starts with
                           these words ("Work" finds "Work, 3 need you").
    --text <text>          Case-insensitive substring of the label or value.
                           --contains (or --text-match) spells the same thing without
                           meeting the --text output flag.
    --role <name>          Element role, such as Button or TextField.
    --index <n>            Which match to take when several match.
    --device, --udid <id>  Simulator device.
    --lane, --lane-id <id> Lane whose worktree backs source matching.
    --project <path>       Project root for source matching.
`,
  "tap-element": `${ADE_BANNER}
  iOS Simulator: tap-element

  Taps the element the query names. Prefer this over a coordinate tap: it
  fails loudly when the element is gone, where a coordinate tap hits whatever
  moved into that spot.

    $ daex --socket apple tap-element --label Continue --text
    $ daex --socket apple tap-element --identifier signup-submit --text
    $ daex --socket apple tap-element --text-match Everything --hold-ms 1000 --text

  When several elements match, the answer says which it used and why, lists
  the others with their points, and names the --index for the next. A tab ${BRAND.NAME}
  inferred from source (marked "(inferred)" in the snapshot) is refused, with
  the point to tap instead.

  Flags:
    --hold-ms <n>          Hold the press this long: a long press (100-5000).
    Same element query as "find-element": --ref, --identifier, --label, --text,
    --role, --index, --device, --lane, --project.
`,
  "fill-element": `${ADE_BANNER}
  iOS Simulator: fill-element

  Taps a text field, types into it, then reads the field back and prints
  typed: verified, not-seen (the text is not in the field: check the screen)
  or unknown (a secure field, or the field moved). Alias: fill.

    $ daex --socket apple fill-element --identifier email-field --value ada@example.com --text
    $ daex --socket apple fill --label Email "ada@example.com" --text

  Flags:
    --value <text>         Text to type; a positional value works too.
    --no-focus             Type without tapping the field first.
    Same element query as "find-element": --ref, --identifier, --label, --text,
    --role, --index, --device, --lane, --project.
`,
  "wait-for-element": `${ADE_BANNER}
  iOS Simulator: wait-for-element

  Waits until an element appears, or disappears with --gone. Alias: wait-for.
  Use it after a tap instead of a fixed sleep.

    $ daex --socket apple wait-for-element --label Welcome --timeout-ms 8000 --text
    $ daex --socket apple wait-for --label Spinner --gone --text

  Flags:
    --timeout-ms <n>       Wait budget; defaults to 5000 and caps at 60000.
    --gone                 Wait for the element to disappear.
    Same element query as "find-element": --ref, --identifier, --label, --text,
    --role, --index, --device, --lane, --project.
`,
  "assert-visible": `${ADE_BANNER}
  iOS Simulator: assert-visible

  Checks that an element is on screen right now. Alias: assert. Use it as the
  last step of a flow so the result states what was proven.

    $ daex --socket apple assert-visible --label "Order confirmed" --text

  Flags:
    Same element query as "find-element": --ref, --identifier, --label, --text,
    --role, --index, --device, --lane, --project.
`,
  "proof-bundle": `${ADE_BANNER}
  iOS Simulator: proof-bundle

  Captures a screenshot plus the metadata a reviewer asks for. The bundle names
  the machine, the device, the build root, the elements on screen, and the
  recent event log rows. A bare PNG answers none of that.

  The bundle leaves "log.json" out when the event log follows a different
  device from the one captured, and records the reason in the metadata rather
  than pairing one device's shot with another device's rows.

    $ daex --socket apple proof-bundle --caption "Signup succeeds" --text
    $ daex --socket apple proof-bundle --out .ade/tmp/proof --log-rows 200 --text

  Flags:
    --out <path>           Directory to write into; relative to the build root.
    --caption <text>       One line describing what the shot proves.
    --no-elements          Skip the element dump.
    --log-rows <n>         Event log rows to include.
    --device, --udid <id>  Simulator device.
    --lane, --lane-id <id> Lane whose worktree to resolve.
    --project <path>       Project root for source matching.
`,
  "device-create": `${ADE_BANNER}
  Apple device: device-create

  Makes a new, empty device for this lane from an installed runtime. Nothing
  is copied from another simulator. Defaults: the newest installed iOS runtime,
  and the device type this project used last, else the newest iPhone.
  ${BRAND.NAME} deletes the device, and all its data, when the lane is archived or
  deleted. Never downloads a runtime: APPLE_NO_INSTALLED_SIMULATORS when none
  is installed, APPLE_RUNTIME_NOT_INSTALLED when the one you named is not.
  Run "device-list --runtimes" to see what this Mac has.

    $ daex --socket apple device-create --text
    $ daex --socket apple device-create --runtime "iOS 26.3" --device-type "iPhone 17e" --text
    $ daex --socket apple device-create --from "iPhone 17 Pro" --text
    $ daex --socket apple device-create --extra --device-type "iPad Air 11-inch (M4)" --text

  --extra makes a SECOND device beside the lane's own (an iPad next to an
  iPhone Duo; at most 2, APPLE_EXTRA_DEVICE_LIMIT, or DAEX_APPLE_LANE_EXTRA_DEVICES
  in ${BRAND.NAME}'s environment, up to 8). It comes up booted, and
  any command reaches it with --device <udid|name>; without --device every
  command still drives the lane's own device. It is deleted with the lane,
  or now with "device-delete --device <udid>".

  Flags:
    --extra                      An extra device; the lane keeps its own.
    --runtime <id|name>          Runtime, e.g. "iOS 26.3".
    --device-type, --model <id|name>  Device type, e.g. "iPhone 17 Pro".
    --from, --simulator <id>     Copy this installed simulator's model and runtime (not its data).
    --name <name>                Device name; defaults to "DAEX · <lane>".
    --lane, --lane-id <id>       Lane that will own the device.
`,
  "device-cleanup": `${ADE_BANNER}
  Apple device: device-cleanup

  Runs the cleanup pass now (${BRAND.NAME} also runs it every ${CLEANUP_MINUTES} minutes):
  deletes ${BRAND.NAME} devices that no live lane holds, releases the devices of lanes
  that were archived or deleted, and drops lane records whose simulator is
  gone. It only deletes a device ${BRAND.NAME} made (one with ${BRAND.NAME}'s marker). The
  user's own simulators are never touched. Alias: cleanup.

  Idle ${BRAND.NAME} devices are powered off after 30 minutes with no use
  (DAEX_APPLE_IDLE_POWER_OFF_MINUTES; 0 turns it off). --power-off-idle
  powers off every ${BRAND.NAME} device nothing is using now.

    $ daex --socket apple device-cleanup --text
    $ daex --socket apple device-cleanup --power-off-idle --text
`,
  test: `${ADE_BANNER}
  Apple device: test

  Runs "xcodebuild test" on this lane's own device. DerivedData goes to the
  lane's cache (<worktree>/.daex/cache/ios-simulator/DerivedData, or .ade in a
  project that keeps it), which ${BRAND.NAME}
  deletes with the lane. Parallel testing is off, and one test run goes at a
  time on this Mac (APPLE_TEST_RUN_BUSY). A failing test is a result, not an
  error: the output says passed: false with the failures and the log path.
  Use this instead of running xcodebuild or "simctl create" by hand. Alias: tests.

  --text prints the counts (XCTest and Swift Testing added together), each
  failing test with its file, line and message, xcodebuild's own failure lines
  as it printed them, then the log and result bundle paths. --json carries the
  same list as failures: [{test, file, line, message}]; an XCTest name there
  (ADETests/SyncTests/testX) is what --only takes.

    $ daex --socket apple test --scheme ${BRAND.NAME} --text
    $ daex --socket apple test --target <id> --only ADETests/SyncTests --text
    $ daex --socket apple test --scheme ${BRAND.NAME} --build-only --text

  Flags:
    --target <id>                 Launch target id from "apps"; tests its project and scheme.
    --scheme <name>               Scheme to test.
    --project, --workspace <path> .xcodeproj or .xcworkspace, relative to the build root.
    --test-plan <name>            Test plan.
    --only, --only-testing <ids>  Comma-separated -only-testing identifiers.
    --skip, --skip-testing <ids>  Comma-separated -skip-testing identifiers.
    --build-only                  build-for-testing, no run.
    --timeout-ms <n>              Default 30 minutes, at most 2 hours.
    --lane, --lane-id <id>        Lane whose worktree and device to use.
`,
  "device-attach": `${ADE_BANNER}
  Apple device: device-attach

  Binds an existing installed simulator to this lane. ${BRAND.NAME} never deletes an
  attached simulator. When the lane ends, ${BRAND.NAME} powers it off and uninstalls
  only the apps ${BRAND.NAME} put on it. An agent may attach a simulator the user named,
  but never one another lane holds (APPLE_DEVICE_NOT_LANE_OWNED).

    $ daex --socket apple device-attach --simulator <udid|name> --text

  Flags:
    --simulator, --device, --udid <id>  Required installed simulator.
    --lane, --lane-id <id>              Lane to bind.
`,
  "start": `${ADE_BANNER}
  Apple device: start

  Brings the lane's device up in one step: attaches (--udid) or makes a new
  device (--runtime / --device-type / --create) when the lane owns no device
  yet, boots it if it is shut down,
  waits for simctl bootstatus, then starts the live view. Progress arrives
  as apple.device.state events (starting → booted → streaming). Unlike
  device-attach and device-create, this boots.

    $ daex --socket apple start --text
    $ daex --socket apple start --udid <udid> --text
    $ daex --socket apple start --runtime "iOS 26.3" --device-type "iPhone 17e" --text

  Flags:
    --udid, --simulator, --device <id>  Installed simulator to attach when the lane has none.
    --runtime, --device-type <value>    Make a new device from this runtime / model instead.
    --create <sourceUdid>               Make a new device with this simulator's model and runtime.
    --lane, --lane-id <id>              Lane that owns (or will own) the device.
`,
  "device-list": `${ADE_BANNER}
  Apple device: device-list

  Lists installed simulators and/or the one device this lane owns.

    $ daex --socket apple device-list --installed --text
    $ daex --socket apple device-list --runtimes --text
    $ daex --socket apple device-list --disk --text
    $ daex --socket apple device-list --text

  Flags:
    --installed            Installed simulators for a picker. ${BRAND.NAME} never downloads one.
    --runtimes             Installed runtimes and the device types each one runs.
    --disk, --storage      Disk use per device, and who each device belongs to.
    --lane, --lane-id <id> The lane whose device to report; defaults to $ADE_LANE_ID.
`,
  stop: `${ADE_BANNER}
  Apple device: stop

  Powers the lane's device off. This is the opposite of "start". It is not
  "shutdown": "shutdown" ends this chat's session and the device stays on.
  Aliases: device-stop, power-off, poweroff.

  Refused while another chat is driving the device, unless you pass --force or
  --ignore-ownership. Ask before you stop a device another chat uses.

    $ daex --socket apple stop --text
    $ daex --socket apple stop --udid <udid> --text

  Flags:
    --udid, --device <id>  Power off this simulator instead of the lane's.
    --chat-session <id>    Caller chat session; defaults to $DAEX_CHAT_SESSION_ID.
    --force, -f            Also release a session another chat owns.
    --ignore-ownership     Stop without the owner check, in your own name.
    --lane, --lane-id <id> Lane whose device to stop.
`,
  "device-detach": `${ADE_BANNER}
  Apple device: device-detach

  The lane gives up its device. Nothing is deleted now. What happens next
  depends on who made the device:

  - A simulator the user attached stays installed, keeps its power state, and
    shows as a free device in the picker. ${BRAND.NAME} uninstalls only the apps it put
    on it.
  - A device ${BRAND.NAME} made becomes a leftover. The cleanup pass deletes it after a
    ${GRACE_MINUTES}-minute grace, at its next run (every ${CLEANUP_MINUTES} minutes), so it is gone within
    about ${GRACE_MINUTES + CLEANUP_MINUTES} minutes. To keep it, attach it again before then:
    "device-attach --simulator <udid>". The answer prints the time.
    --keep (only when the user asks to keep it) leaves it as a free
    simulator that nothing deletes; the user deletes it from the picker.

  Use "device-delete" to remove the lane's ${BRAND.NAME} device now. Alias: detach.

  Refused while another chat is driving the device, like stop.

    $ daex --socket apple device-detach --text

  Flags:
    --force, -f            Detach a device another chat is driving as well.
    --ignore-ownership     Detach without the owner check. Ask first.
    --keep                 A DAEX-made device stays as a free simulator (the user asked).
    --chat-session <id>    Caller chat session; defaults to $DAEX_CHAT_SESSION_ID.
    --lane, --lane-id <id> Lane whose device to detach.
`,
  "device-promote": `${ADE_BANNER}
  Apple device: device-promote

  Makes one of the lane's extra devices (device-create --extra) the lane's own
  device: the one that streams, records, launches builds and runs tests. What
  is installed and signed in on it stays. The old lane device stays installed:
  a ${BRAND.NAME} device becomes an extra in its place, an attached simulator is
  detached back to the user.

  Refused (APPLE_LANE_DEVICE_BUSY) while the old device streams, records, runs
  tests or a launch, or another chat holds the lane's lease; and while another
  chat drives the lane's device, like stop.

    $ daex --socket apple device-promote --device <udid|name> --text

  Flags:
    --device, --udid <id>  The extra device to promote (udid or name).
    --ignore-ownership     Promote even while another chat drives the lane's device. Ask first.
    --chat-session <id>    Caller chat session; defaults to $DAEX_CHAT_SESSION_ID.
    --lane, --lane-id <id> Lane whose devices to swap.
`,
  "device-delete": `${ADE_BANNER}
  Apple device: device-delete

  Deletes this lane's ${BRAND.NAME} device and all its data. Attached devices refuse unless --force,
  and --force only detaches them — ${BRAND.NAME} never deletes a simulator it did not create.
  Refused while another chat is driving the device, like stop. --force does
  not change this; only --ignore-ownership does. To keep the simulator, use
  "device-detach".

    $ daex --socket apple device-delete --text
    $ daex --socket apple device-delete --force --text
    $ daex --socket apple device-delete --device <udid> --text   One of the lane's extra devices

  Flags:
    --device, --udid <id>  One of the lane's extra devices (device-create --extra).
    --force, -f            Detach an attached device instead of refusing.
    --ignore-ownership     Delete even while another chat is driving it. Ask first.
    --chat-session <id>    Caller chat session; defaults to $DAEX_CHAT_SESSION_ID.
    --lane, --lane-id <id> Lane whose device to delete.
`,
  "record-start": `${ADE_BANNER}
  Apple device: record-start

  Starts a manual recording of the device framebuffer. Overlays (tap rings and
  typed-text badges) follow Settings unless --overlays is passed. Starting
  while an auto recording is running converts it to manual (no restart, no gap).

  A recording becomes a demo when it stops: still stretches are cut, waits
  play faster, tap rings are drawn, and step captions (daex proof step
  "<text>") show. The camera does not zoom on a phone unless you pass --zoom. Every video ends under 10 MB.
  record-stop reports durationMs (video), wallDurationMs (real time) and
  idleCutMs. A recording stops itself after 5 minutes (stopReason "cap") or
  after 2 minutes with no input ("idle"), and is filed as proof.

    $ daex --socket apple record-start --text
    $ daex --socket apple record-start --overlays off --label "signup" --text
    $ daex --socket apple record-start --plain --max-seconds 120 --text

  Flags:
    --overlays on|off      Tap rings and typed text in the demo; default is Settings.
    --label <text>         Human label for the recording.
    --plain                File it as recorded: no cuts, zoom, rings or captions.
    --zoom                 Zoom in a little on each tap. Use it only when asked.
    --max-seconds <n>      Stop after n seconds of real time (at most and default 300).
    --lane, --lane-id <id> Lane whose device to record.
`,
  "record-stop": `${ADE_BANNER}
  Apple device: record-stop

  Stops the running recording. --discard is only allowed for a recording this
  chat owns that is not marked proof.

    $ daex --socket apple record-stop --text
    $ daex --socket apple record-stop --keep --text
    $ daex --socket apple record-stop --discard --text

  Flags:
    --keep                 Keep the file (default).
    --discard              Delete the file; refused for proof-pinned recordings.
    --lane, --lane-id <id> Lane whose recording to stop.
`,
  "record-list": `${ADE_BANNER}
  Apple device: record-list

  Lists recordings for this lane. There is no auto-delete.

    $ daex --socket apple record-list --text

  Flags:
    --lane, --lane-id <id> Lane whose recordings to list.
`,
  "record-delete": `${ADE_BANNER}
  Apple device: record-delete

  Deletes a recording this chat owns that is not marked proof. Anything else
  is refused with APPLE_RECORDING_PINNED.

    $ daex --socket apple record-delete --id <id> --text

  Flags:
    --id <id>              Recording id from record-list.
    --force, -f            Take a recording another chat owns, if the service allows.
    --lane, --lane-id <id> Lane that owns the recording.
`,
  frame: `${ADE_BANNER}
  Apple device: frame

  Grabs one decoded frame from the running stream. Cheaper than screenshot,
  which round-trips simctl. Fails with APPLE_STREAM_NOT_RUNNING when no stream
  is active; screenshot does not need one.

    $ daex --socket apple frame --text
    $ daex --socket apple frame --out shot.png --text

  Flags:
    --out, --out-path <p>  File path; relative to the build root.
    --lane, --lane-id <id> Lane whose stream to read.
`,
  button: `${ADE_BANNER}
  Apple device: button

  Presses a hardware button through the vendored helper. Shake is named so
  the column can call it, but this Xcode's simctl has no shake verb and the
  helper does not implement it — the service refuses with
  APPLE_BUTTON_UNSUPPORTED.

    $ daex --socket apple button home --text
    $ daex --socket apple button volume-up --text
    $ daex --socket apple button app-switcher --text

  Names: home, lock, volume-up, volume-down, siri, shake, app-switcher.

  app-switcher is Simulator's own App Switcher command: two home presses
  150 ms apart, sent by the helper as one command. To close an app the way a
  person does, open the switcher, then swipe the app's card up (see the
  daex-apple skill). "apple terminate --bundle-id <id>" stops an app without
  showing anything.

  Flags:
    --name, --button <n>   Button name; also accepted as the next positional.
    --device, --udid <id>  Simulator device.
    --lane, --lane-id <id> Lane whose device to press.
`,
  show: `${ADE_BANNER}
  Apple device: show

  Puts this chat's Apple device on the user's screen: the Apple tool in the
  tools pane, or the floating player with --floating. Same as "daex ui show
  apple" / "daex ui show floating-apple".

    $ daex apple show --text
    $ daex apple show --floating --text

  Prints shown, held (a window has the project open but not this chat; it opens
  when the user goes to the chat) or no_desktop (nothing was shown; exits 1).

  Flags:
    --floating             Show the floating player instead of the pane.
    --session <id>         Chat to show it in. Defaults to DAEX_CHAT_SESSION_ID.
`,
  rotate: `${ADE_BANNER}
  Apple device: rotate

  Turns the device, then reads the screen to see whether it moved.

    $ daex --socket apple rotate landscape-left --text
    $ daex --socket apple rotate --orientation portrait --text

  Orientations: portrait, portrait-upside-down, landscape-left, landscape-right.

  applied means the framebuffer was SEEN on the requested axis, not that an
  event was sent. iOS always takes the device orientation; the app on screen
  decides whether to follow it. The Home Screen and Settings are portrait-only
  on an iPhone, and no iPhone supports portrait upside down, so a rotate with
  one of those in front answers applied false with reason
  APPLE_ROTATE_NOT_ADOPTED. Turning within one axis (the two portraits, or the
  two landscapes) leaves the pixel size unchanged and reports
  verification already-on-axis, which does not confirm the exact side.

  On an iPhone Duo the phone turns the way Device Hub turns it, and the answer
  is read from the live panel (posture.displayOrientation in the result). The
  inner display takes all four orientations, upside down included; held
  portrait, its picture is landscape. The cover's Home Screen is portrait-only.
  So for a TALL picture on the open inner display, rotate landscape-left or
  landscape-right; "rotate portrait" from open flat is the phone held upright,
  which is already how it starts (verification already-on-axis), and the app
  stays wide.

  Flags:
    --orientation <o>      Orientation; also accepted as the next positional.
    --device, --udid <id>  Simulator device.
    --lane, --lane-id <id> Lane whose device to rotate.
`,
  fold: `${ADE_BANNER}
  Apple device: fold (iPhone Duo)

  Folds a foldable simulator to one of Device Hub's poses, or to an angle,
  then reads the pose back. The live view and input follow the panel that is
  on: the cover when closed, the inner display when open.

    $ daex apple fold closed --text
    $ daex apple fold open --text
    $ daex apple fold --angle 120 --text
    $ daex apple fold --sequence closed,open,tent --text

  Poses: closed (0°), open (180°), laptop (90°, landscape), book (90°,
  portrait), tent (80°, face down). --sequence runs them in order and adds a
  step caption to a running recording before each one, for demos.

  The answer names the live screen and its picture: "inner display, wide" or
  "inner display, tall". The inner display runs a quarter turn from the
  phone, so open and book (held portrait) are WIDE, laptop (held landscape)
  is TALL. For a tall, flat-open screen: fold laptop, then fold --angle 180
  (a raw angle keeps how the phone is held). "rotate portrait" turns it wide
  again.

  On a device without a hinge it answers applied false, supported false.

  Flags:
    --pose <pose>          Pose; also accepted as the next positional.
    --angle <degrees>      Hinge angle, 0 to 180, instead of a pose.
    --sequence <a,b,…>     Poses to run in order.
    --device, --udid <id>  Simulator device.
    --lane, --lane-id <id> Lane whose device to fold.
`,
  render: `${ADE_BANNER}
  Apple device: render

  Renders the device in 3D with its live screen and files the images (and an
  optional turntable video) to the proof drawer. No pane needs to be open:
  any ${BRAND.NAME} desktop window with the project open does the rendering, off screen
  (the lane's Apple pane does it when one is live; a project on another
  machine must be the window's front tab). The device must be on;
  a render never boots it. For an iPhone Duo, each pose folds the real
  simulator first.

    $ daex apple render --text
    $ daex apple render --angles front,three-quarter-right --lighting studio --text
    $ daex apple render --poses closed,laptop,open --sheet --video --text

  Flags:
    --angles <a,b>         front, three-quarter-left, three-quarter-right, current.
    --poses <a,b>          Duo only: closed, open, laptop, book, tent.
    --lighting <l>         transparent (default), studio, dusk.
    --sheet                Also file a labelled contact sheet.
    --video                Also file a 6 s turntable (WebM).
    --no-shadow            No contact shadow.
    --lane, --lane-id <id> Lane whose device to render.
`,
  lease: `${ADE_BANNER}
  Apple device: lease

  Takes a turn on one of the lane's devices when several agents share it, so
  their builds, rotates and screenshots do not land on each other. Run it
  before a run of device work, and release it after; the next agent waiting
  gets the device. It is advisory: commands work without one, and the pane is
  never blocked. A lease nobody renews lapses after --ttl (default 10 minutes).

  Each device has its own lease: the lane's device, and each extra device
  with --device <udid|name>. The token is the turn. Only the token renews it
  (lease --token <t>) and releases it; a lease call without it is a new turn
  and queues, even from the same chat. So subagents of one chat take turns
  instead of sharing one lease, and one subagent's release never frees
  another's. Give each subagent its own --holder (e.g. --holder ui-agent)
  so status shows who has it.

    $ daex apple lease --wait 300 --holder ui-agent --text   Wait up to 5 min; prints the token
    $ daex apple lease --token <t> --text                    Renew your turn
    $ daex apple lease release --token <t> --text
    $ daex apple lease --device <udid> --wait 300 --text     An extra device's own lease
    $ daex apple lease status --text

  acquired no means another holder has it (named, with when it lapses), and
  the command exits 1, so "lease --wait 300 && <device work>" never runs the
  work without the lease. release with a token that holds nothing (released
  already, lapsed, another lane's) also exits 1.

  Device commands do not renew a lease: renew with --token before --ttl runs
  out. A lease ends early when its chat is archived or deleted, and a waiting
  call that is killed leaves the line. Leases live in the brain's memory: a
  brain restart ends them all.

  Flags:
    --wait <seconds>       How long to wait in line; default 0 (answer at once). Max 540.
    --ttl <seconds>        How long the lease lasts unless renewed; default 600.
    --holder <name>        Who is asking, as status shows it; defaults to this chat (or, with
                           no chat, this shell). Subagents of one chat each pass their own.
    --token <t>            The token the lease printed: renews it, or with release, ends it.
    --device <udid|name>   One of the lane's extra devices; default the lane's own device.
    --lane, --lane-id <id> Lane whose device.
`,
  posture: `${ADE_BANNER}
  Apple device: posture (iPhone Duo)

  Reads a foldable simulator's hinge angle, physical orientation, Table Mode,
  active panel (activeScreenId 1 is the cover, 3 the inner display) and how
  that panel's picture sits (displayOrientation).

  Tent reads angle 80, orientation facedown, tableMode yes, activeScreenId 1:
  that is Device Hub's own Tent preset. The phone stands as a tent on its two
  outer edges, so CoreDevice calls it face down on a table, and the cover is
  the screen facing the viewer.

    $ daex apple posture --text

  Flags:
    --device, --udid <id>  Simulator device.
    --lane, --lane-id <id> Lane whose device to read.
`,
  "duo-skill": `${ADE_BANNER}
  Apple device: Apple's Duo agent skill

  Copies Apple's app-resizability agent skill (from this Mac's Xcode 27,
  \`xcrun agent skills export\`) into the lane's .agents/skills, where the
  lane's agents find it. It moves a UIKit app off UIScreen.main, the idiom and
  the interface orientation, and onto the scene life cycle, so its layout
  refills each panel of the iPhone Duo as it folds. A lane that already has
  the skill keeps its copy.

    $ daex apple duo-skill --text

  Flags:
    --lane, --lane-id <id> Lane to add the skill to.
`,
  install: `${ADE_BANNER}
  Apple device: install

  Builds the lane's app once into the lane's DerivedData and installs it on
  one of the lane's devices, usually an extra (device-create --extra), where
  "launch" is refused. The lane's own device, its stream, session and claim
  are not touched. The build is incremental, so the lane's last build is
  reused; --no-build installs that build as it is. One build runs at a time
  in a lane's DerivedData (APPLE_BUILD_BUSY). Alias: install-app.

    $ daex apple install --device <udid|name> --launch --text
    $ daex apple install --device <udid> --configuration Release --text
    $ daex apple install --device <udid> --no-build --launch --text -- -someArg 1

  Flags:
    --device <udid|name>   The extra (or the lane's own device). Default: the lane's device.
    --target <id>          Launch target id from "apps"; default the lane's first app.
    --configuration <name> Default Debug.
    --no-build             Install the lane's last build; never run xcodebuild.
    --launch               Start the app after the install (arguments after --).
    --lane, --lane-id <id> Lane whose worktree and devices to use.
`,
  window: `${ADE_BANNER}
  Apple device: window (iPad)

  Lays out the window of the app in front on an iPad in windowed mode
  (iPadOS 26+), then reads its frame back (off-screen parts included).
  --size drags the window's resize grabber, correcting until it is within 3
  points. --move X,Y drags its top strip and says where iPadOS left it: it
  snaps a window near a screen edge to that edge and keeps its bottom above
  the Dock. A window whose controls are off the screen is dragged back onto
  it before a layout. Portrait and landscape both work; a layout is checked
  against that orientation's slots, and a window larger than its slot (the
  app's minimum size) lands with a note.
  The layouts are the window's own Move & Resize and Fill & Arrange
  menu (a long press on its green button). The answer says applied, with the
  frame before and after, and exits 1 when the window did not land.
  APPLE_WINDOWING_UNAVAILABLE: no resizable window (an iPhone, or an iPad set
  to Full Screen Apps in Settings > Multitasking & Gestures).

    $ daex apple window --text                    Where the window is
    $ daex apple window --size 600x800 --text
    $ daex apple window --move 0,0 --text         Top-left corner to 0,0
    $ daex apple window --left --text             Also --right, --top, --bottom
    $ daex apple window --split --text            Also --thirds, --quarters
    $ daex apple window --fill --text
    $ daex apple window --slide-over --text

  snapshot and tap-element give screen points wherever the window is. A
  window a read could not place (one still opening) shows its rows as
  (unplaced), and tap-element refuses them: run it again.

  Flags:
    --size <W>x<H>         Points.
    --move <X>,<Y>         Points: the window's new top-left corner.
    --fill, --left, --right, --top, --bottom, --split, --thirds, --quarters, --slide-over
    --device <udid|name>   One of the lane's extra devices.
    --lane, --lane-id <id> Lane whose device to use.
`,
  "auto-record": `${ADE_BANNER}
  Apple device: auto-record

  Whether agent input on this lane starts a recording by itself (filed as
  proof when it stops). On by default. "off" keeps for the lane until "on".
  --no-record on any input command (tap, type, swipe, tap-element, ...) skips
  it for that one command. The user's "Record agent input" switch in
  Settings > Apple Development turns it off for the whole Mac. A recording
  already running still sees the input.

    $ daex apple auto-record --text               Lane and machine switch
    $ daex apple auto-record off --text
    $ daex apple auto-record on --text
    $ daex apple tap 120 420 --no-record --text

  Flags:
    --lane, --lane-id <id> Lane to set.
`,
  runtimes: `${ADE_BANNER}
  Apple runtimes

  Lists this Mac's simulator runtimes (size, the simulators on each, which a
  newer runtime fully replaces), the Xcode version and whether a newer one is
  out, and any current models no installed runtime runs. Installs what this
  Xcode needs. Removing a runtime is the person's call, from the Apple
  Development panel.

    $ daex apple runtimes --text
    $ daex apple runtimes install --text
    $ daex apple runtimes install --version 27.0 --text
    $ daex apple runtimes cancel --text

  install returns at once; the download runs on the machine that owns the
  lane. Re-run \`daex apple runtimes\` to see its progress.

  "missing" names each runtime by what its models need, not by the SDK: on
  Xcode 27.1 with iOS 27.1 installed (it runs only the iPhone Duo), every
  other iPhone needs iOS 27.0. A --version that is already installed is
  refused with APPLE_RUNTIME_ALREADY_INSTALLED, naming the version to install
  instead.

  Flags:
    --version <x.y>        A specific runtime (pins xcodebuild -buildVersion).
    --lane, --lane-id <id> Lane whose machine to act on.
`,
};

/** Subcommand aliases that share another subcommand's help page. */
export const IOS_SIMULATOR_HELP_ALIASES: Record<string, string> = {
  list: "devices",
  ls: "devices",
  targets: "apps",
  launchable: "apps",
  launchables: "apps",
  open: "launch",
  teardown: "shutdown",
  end: "shutdown",
  "end-session": "shutdown",
  "device-stop": "stop",
  "power-off": "stop",
  poweroff: "stop",
  detach: "device-detach",
  "install-app": "install",
  windows: "window",
  autorecord: "auto-record",
  cleanup: "device-cleanup",
  tests: "test",
  capture: "screenshot",
  promote: "proof",
  screen: "snapshot",
  elements: "snapshot",
  "hit-test": "inspect",
  hover: "inspect",
  "preview-doctor": "preview-status",
  "preview-list": "previews",
  "list-previews": "previews",
  press: "button",
  "press-button": "button",
  reveal: "show",
  orientation: "rotate",
  "posture-set": "fold",
  "set-posture": "fold",
  "get-posture": "posture",
  hinge: "posture",
  runtime: "runtimes",
  "match-preview": "preview-match",
  "resolve-preview": "preview-match",
  "ensure-preview": "preview-ensure",
  "preview-workspace": "preview-ensure",
  "render-preview": "preview-render",
  preview: "preview-render",
  "current-preview": "preview-current",
  "preview-open-current": "preview-current",
  "open-current-preview": "preview-current",
  "render-current-preview": "preview-current",
  "open-preview-workspace": "preview-open",
  "open-xcode": "preview-open",
  "start-stream": "stream-start",
  stream: "stream-start",
  "window-start": "stream-start",
  "start-window": "stream-start",
  "mirror-start": "stream-start",
  "start-mirror": "stream-start",
  "preview-start": "stream-start",
  "start-preview": "stream-start",
  "stop-stream": "stream-stop",
  "live-stop": "stream-stop",
  "stop-live": "stream-stop",
  "preview-stop": "stream-stop",
  "stop-preview": "stream-stop",
  swipe: "drag",
  text: "type",
  "open-sim": "open-device",
  boot: "open-device",
  "close-sim": "close-device",
  session: "device-session",
  "device-settings": "settings",
  "text-size": "content-size",
  a11y: "accessibility",
  privacy: "permission",
  "kill-app": "terminate",
  "restart-app": "relaunch",
  "logs-start": "log-start",
  "logs-stop": "log-stop",
  logs: "log",
  find: "find-element",
  fill: "fill-element",
  "wait-for": "wait-for-element",
  assert: "assert-visible",
};
