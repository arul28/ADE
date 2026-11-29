import { readLaneAppleDevice, type LaneDeviceStore } from "../ios/laneDeviceRows";

/**
 * The turn-time hint that tells an agent its lane has an ADE Apple device.
 *
 * The `ade-apple` skill carries the real rules, but agents only see a skill
 * index (the Cursor SDK prompt has a hard 3 KB budget), so a request like
 * "record yourself opening Safari" was answered from default knowledge:
 * `xcrun simctl io … recordVideo` and `open -a Simulator`. That opened a second
 * Simulator window on the owner's Mac and filed proof outside ADE's recorder.
 *
 * This block rides the provider-bound prompt (never the transcript) on the
 * first turn after a device is bound and again only when the bound udid
 * changes — see `lastAppleDeviceDirectiveKey` in the chat service.
 */

export type LaneAppleDeviceRef = { udid: string; name: string };

/** Which device a lane holds. Must be cheap: it runs on every send. */
export type LaneAppleDeviceLookup = (laneId: string) => LaneAppleDeviceRef | null;

/**
 * The default lookup: one row read from `lane_apple_devices`.
 *
 * Null (no lookup at all) off macOS. The table is local-only and nothing
 * creates rows off a Mac, so this is belt and braces: a Windows or Linux host
 * never pays the query and never tells an agent about a device it cannot drive.
 */
export function createLaneAppleDeviceLookup(args: {
  platform: NodeJS.Platform;
  store: Pick<LaneDeviceStore, "get"> | null | undefined;
}): LaneAppleDeviceLookup | null {
  if (args.platform !== "darwin" || !args.store) return null;
  const store = args.store;
  return (laneId) => readLaneAppleDevice(store, laneId);
}

/** A device name is user-editable; keep it to one short line with no markup. */
function cleanDeviceField(value: string, max: number): string {
  return value.replace(/[<>`"\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** The hint's lines, without the `<ade-lane-tools>` tags. Null without a udid. */
export function buildLaneAppleDeviceLines(device: LaneAppleDeviceRef): string[] | null {
  const udid = cleanDeviceField(device.udid, 64);
  if (!udid) return null;
  const name = cleanDeviceField(device.name, 80) || "Apple simulator";
  return [
    `This lane's Apple device is ${name} (${udid}), shown live in the DAEX tools pane. Drive it with \`"$DAEX_CLI_PATH" apple <command>\` (skill \`daex-apple\`; \`"$DAEX_CLI_PATH" apple --help\`); \`$DAEX_CLI_PATH\` is the DAEX that launched you.`,
    "Video proof: `\"$DAEX_CLI_PATH\" apple record-start --text`, then `\"$DAEX_CLI_PATH\" apple record-stop --text` (files to this chat's proof drawer automatically). Screenshot: `\"$DAEX_CLI_PATH\" apple screenshot --out shot.png --text`.",
    "Never run `open -a Simulator`, AppleScript/System Events, or `xcrun simctl io … recordVideo`/`screenshot` for this device.",
    "Tests: `\"$DAEX_CLI_PATH\" apple test --scheme <scheme> --text` runs xcodebuild test on this device. Never make a simulator with `simctl create`/`clone`; this lane has one. If you run `xcodebuild` yourself, pass `-derivedDataPath .ade/cache/ios-simulator/DerivedData` so the build stays in this lane.",
    "If recording fails, say so. Never attach an older recording or a file you did not just record.",
    "Check each step before you report it: an ok result only means the input was sent. Confirm with `\"$DAEX_CLI_PATH\" apple foreground`, `snapshot` or `assert-visible`, and report only what you saw. If a step did not work, say which one.",
    "Sharing this device with other agents (a coordinator and its subagents)? Take turns: `\"$DAEX_CLI_PATH\" apple lease --wait 300 --holder <your name> --text` before a run of builds, folds and shots, then `\"$DAEX_CLI_PATH\" apple lease release --token <t> --text`. The token is your turn: only it renews (`lease --token <t>`) or releases it.",
    "To show the device to the user, run `\"$DAEX_CLI_PATH\" apple show`.",
  ];
}

export function buildLaneAppleDeviceDirective(device: LaneAppleDeviceRef): string | null {
  const lines = buildLaneAppleDeviceLines(device);
  return lines ? ["<ade-lane-tools>", ...lines, "</ade-lane-tools>"].join("\n") : null;
}

/**
 * Resolve this turn's hint and its dedupe key (the bound udid).
 *
 * Never throws: a failed lookup is logged by the caller and means no hint, so
 * a broken lanes DB can never fail a send.
 */
export function resolveLaneAppleDeviceDirective(args: {
  laneId: string | null | undefined;
  lookup: LaneAppleDeviceLookup | null | undefined;
  onLookupError?: (error: unknown) => void;
}): { directive: string; key: string; lines: string[] } | null {
  const laneId = args.laneId?.trim();
  if (!laneId || !args.lookup) return null;
  let device: LaneAppleDeviceRef | null;
  try {
    device = args.lookup(laneId);
  } catch (error) {
    try {
      args.onLookupError?.(error);
    } catch {
      // Logging is best-effort.
    }
    return null;
  }
  if (!device) return null;
  const lines = buildLaneAppleDeviceLines(device);
  if (!lines) return null;
  return { directive: ["<ade-lane-tools>", ...lines, "</ade-lane-tools>"].join("\n"), key: device.udid.trim(), lines };
}
