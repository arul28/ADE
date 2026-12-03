import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LANE_SCREEN_LINUX_UNSUPPORTED_MESSAGE,
  MAC_DESKTOP_APP_OWNED_BY_OTHER_LANE_CODE,
  MAC_DESKTOP_HANDLE_EXPIRED_CODE,
  MAC_DESKTOP_INPUT_LEASE_REQUIRED_CODE,
  MAC_DESKTOP_NO_DISPLAY_CODE,
  MAC_DESKTOP_NO_WINDOW_CODE,
  MAC_DESKTOP_OUT_PATH_OUTSIDE_ROOT_CODE,
  MAC_DESKTOP_PERMISSION_REQUIRED_CODE,
  MAC_DESKTOP_UNSUPPORTED_PLATFORM_CODE,
  WINDOWS_DESKTOP_ELEVATED_WINDOW_CODE,
  WINDOWS_DESKTOP_WINDOW_ACTION_FAILED_CODE,
} from "../../desktop/src/shared/types/macDesktop";
import {
  buildCliPlan,
  formatOutput,
  macDesktopErrorHint,
  macDesktopRecordingDurationMs,
  macDesktopSocketPlacementWarning,
  parseCliArgs,
} from "./cli";

/**
 * `ade mac-desktop`: what argv produces, and what the text output says.
 *
 * Plans are read through the real `buildCliPlan`, and text through the real
 * `formatOutput`, because the two defects this guards are exactly the ones a
 * stub hides: an argument the builder silently drops (a bare `--force`-shaped
 * flag that `collectGenericObjectArgs` ignores), and a formatter that renders
 * a shape the service does not return.
 */

type ExecutePlan = Extract<ReturnType<typeof buildCliPlan>, { kind: "execute" }>;

function plan(argv: string[]): ExecutePlan {
  const built = buildCliPlan(argv);
  if (built.kind !== "execute") {
    throw new Error(`expected an execute plan for '${argv.join(" ")}', got '${built.kind}'`);
  }
  return built;
}

/** The `run_ade_action` envelope of a plan's named step. */
function actionArgs(built: ExecutePlan, key = "result"): Record<string, unknown> {
  const step = built.steps.find((entry) => entry.key === key);
  const params = step?.params as { arguments?: { domain?: string; action?: string; args?: Record<string, unknown> } };
  expect(params?.arguments?.domain).toBe("mac_desktop");
  return params?.arguments?.args ?? {};
}

function actionName(built: ExecutePlan, key = "result"): string {
  const step = built.steps.find((entry) => entry.key === key);
  const params = step?.params as { arguments?: { action?: string } };
  return params?.arguments?.action ?? "";
}

// Every lane-scoped subcommand needs a lane; the session environment is where
// a real caller's comes from.
beforeEach(() => {
  process.env.ADE_LANE_ID = "lane-1";
  process.env.ADE_CHAT_SESSION_ID = "chat-1";
});

describe("ade mac-desktop dispatch", () => {
  const previousLane = process.env.ADE_LANE_ID;
  const previousChat = process.env.ADE_CHAT_SESSION_ID;
  beforeEach(() => {
    process.env.ADE_LANE_ID = "lane-1";
    process.env.ADE_CHAT_SESSION_ID = "chat-1";
  });
  afterEach(() => {
    if (previousLane === undefined) delete process.env.ADE_LANE_ID;
    else process.env.ADE_LANE_ID = previousLane;
    if (previousChat === undefined) delete process.env.ADE_CHAT_SESSION_ID;
    else process.env.ADE_CHAT_SESSION_ID = previousChat;
  });

  it("does NOT steal `ade desktop`, which is the desktop-app launcher", () => {
    // `ade desktop` shipped first and opens the installed ADE app. The Mac
    // Desktop family is `ade mac-desktop`; taking the shorter word would have
    // silently changed what a shipped command does.
    expect(buildCliPlan(["desktop"]).kind).toBe("desktop");
    expect(buildCliPlan(["mac-desktop", "status"]).kind).toBe("execute");
    // Every spelling of the family reaches the same screen plan.
    for (const family of ["screen", "mac-desktop", "mac-desk", "desk", "windows-desktop", "windows-desk"]) {
      expect(actionName(plan([family, "status"])), family).toBe("getStatus");
    }
  });

  it("defaults the lane from the session environment, like ios-sim", () => {
    expect(actionArgs(plan(["mac-desktop", "observe"]))).toMatchObject({ laneId: "lane-1" });
    expect(actionArgs(plan(["mac-desktop", "observe", "--lane", "lane-9"])))
      .toMatchObject({ laneId: "lane-9" });
  });

  it("sends where the shell stands when no lane is named, so the runtime can place it", () => {
    // An OpenCode agent's shell has no ADE_LANE_ID. The runtime binds a call
    // with no chat identity to the lane worktree its callerRoot is inside, and
    // refuses the call anywhere else, so the CLI no longer refuses it first.
    delete process.env.ADE_LANE_ID;
    const previousWorkspace = process.env.ADE_WORKSPACE_ROOT;
    delete process.env.ADE_WORKSPACE_ROOT;
    try {
      const built = plan(["mac-desktop", "observe"]);
      expect(actionArgs(built)).not.toHaveProperty("laneId");
      const envelope = (built.steps[0]?.params as { arguments?: Record<string, unknown> }).arguments;
      expect(envelope).toMatchObject({ callerRoot: process.cwd(), callerRootSource: "cwd" });
      // `status` is the capability read and must answer without a lane.
      expect(actionName(plan(["mac-desktop", "status"]))).toBe("getStatus");
    } finally {
      if (previousWorkspace !== undefined) process.env.ADE_WORKSPACE_ROOT = previousWorkspace;
    }
  });

  it("maps every subcommand to its action", () => {
    const cases: Array<[string[], string]> = [
      [["mac-desktop"], "getStatus"],
      [["mac-desktop", "start"], "start"],
      [["mac-desktop", "stop"], "stop"],
      [["mac-desktop", "windows"], "listWindows"],
      [["mac-desktop", "claim", "--window", "42"], "claimWindow"],
      [["mac-desktop", "release"], "releaseWindow"],
      [["mac-desktop", "open", "Preview"], "open"],
      [["mac-desktop", "observe"], "observe"],
      [["mac-desktop", "click", "obs-a1:e:3"], "click"],
      [["mac-desktop", "type", "hi"], "type"],
      [["mac-desktop", "press", "return"], "press"],
      [["mac-desktop", "scroll", "down"], "scroll"],
      [["mac-desktop", "drag", "--from", "obs-a1:e:3", "--to", "1,2"], "drag"],
      [["mac-desktop", "wait", "--text", "Done"], "wait"],
      [["mac-desktop", "screenshot"], "screenshot"],
      [["mac-desktop", "record", "start"], "startRecording"],
      [["mac-desktop", "record", "stop"], "stopRecording"],
      [["mac-desktop", "stream"], "getStreamStatus"],
      [["mac-desktop", "lease"], "requestInputLease"],
      [["mac-desktop", "display"], "getStatus"],
      [["mac-desktop", "display", "1080p"], "start"],
      [["mac-desktop", "present", "main"], "present"],
      // The Windows verbs share the family; the service gates them by host.
      [["screen", "focus", "--window", "7"], "focusWindow"],
      [["screen", "minimize", "--window", "7"], "minimizeWindow"],
      [["screen", "close", "--window", "7"], "closeWindow"],
      [["screen", "start", "--shared", "--reason", "check the tray"], "requestSharedDesktop"],
      [["screen", "start", "--shared", "--consent"], "useSharedDesktop"],
      [["screen", "setup", "--allow-prompt"], "setupWindows"],
      [["screen", "takeover"], "takeoverWindows"],
    ];
    for (const [argv, action] of cases) {
      expect(actionName(plan(argv)), argv.join(" ")).toBe(action);
    }
  });

  it("resolves a click target from a handle, from --text, and from a point", () => {
    expect(actionArgs(plan(["mac-desktop", "click", "obs-a1:e:3"])))
      .toMatchObject({ handle: "obs-a1:e:3" });
    // `--text "<t>"` is the element, not the output mode: the trailing bare
    // `--text` is what asks for text output.
    // `--text <value>` stays a command argument and the trailing bare `--text`
    // becomes the output mode — that split is `parseCliArgs`'s, so the real
    // parser runs here rather than a hand-built command array.
    const parsed = parseCliArgs(["mac-desktop", "click", "--text", "Sign in", "--text"]);
    expect(parsed.options.text).toBe(true);
    expect(actionArgs(plan(parsed.command))).toMatchObject({ text: "Sign in" });
    expect(actionArgs(plan(["mac-desktop", "click", "--x", "900", "--y", "420"])))
      .toMatchObject({ x: 900, y: 420 });
    expect(() => buildCliPlan(["mac-desktop", "click"])).toThrow(/needs a target/);
    expect(() => buildCliPlan(["mac-desktop", "click", "--x", "900"]))
      .toThrow(/both --x and --y/);
  });

  it("carries the input-mode, button and count flags instead of dropping them", () => {
    // A bare flag `collectGenericObjectArgs` ignores is silently no-op'd, which
    // is how `claim --force` was refused as if the caller had never said it.
    expect(actionArgs(plan(["mac-desktop", "click", "obs-a1:e:3", "--real", "--right", "--double"])))
      .toMatchObject({ mode: "real", button: "right", count: 2 });
    expect(actionArgs(plan(["mac-desktop", "click", "obs-a1:e:3"])).mode).toBeUndefined();
    expect(actionArgs(plan(["mac-desktop", "press", "return", "--cmd", "--shift", "--real"])))
      .toMatchObject({ key: "return", modifiers: ["cmd", "shift"], mode: "real" });
    // The Option key is `--alt`/`--opt`, never `--option`: `ade browser` reads
    // `--option` as a value flag, and one spelling cannot be both.
    expect(actionArgs(plan(["mac-desktop", "press", "a", "--alt", "--control"])))
      .toMatchObject({ modifiers: ["option", "control"] });
    expect(actionArgs(plan(["mac-desktop", "type", "hi", "--clear", "--target", "obs-a1:e:7"])))
      .toMatchObject({ text: "hi", clear: true, target: { handle: "obs-a1:e:7" } });
    // `--submit` presses Return after the words, as `apple type --submit` does,
    // and is not read as the text.
    expect(actionArgs(plan(["mac-desktop", "type", "--submit", "reddit"])))
      .toMatchObject({ text: "reddit", submit: true });
    expect(actionArgs(plan(["mac-desktop", "type", "hi"])).submit).toBeUndefined();
    // Typed text is sent as given: a leading space is part of what to type.
    expect(actionArgs(plan(["mac-desktop", "type", " - done "])).text).toBe(" - done ");
    expect(actionArgs(plan(["mac-desktop", "key", "tab"]))).toMatchObject({ key: "tab" });
    expect(actionArgs(plan(["mac-desktop", "observe", "--map", "--limit", "50"])))
      .toMatchObject({ map: true, limit: 50 });
  });

  it("keeps a named window through the whole branch, and refuses a claim with none", () => {
    // `readNumberOption` splices, so a branch that reads `--window` twice drops
    // it on the second read and screenshots the whole display instead of the
    // window the caller named.
    expect(actionArgs(plan(["mac-desktop", "screenshot", "--window", "91"])))
      .toMatchObject({ windowId: 91 });
    expect(actionArgs(plan(["mac-desktop", "observe", "--window", "91"])))
      .toMatchObject({ windowId: 91 });
    expect(actionArgs(plan(["mac-desktop", "release", "--window", "91"])))
      .toMatchObject({ windowId: 91 });
    expect(actionArgs(plan(["mac-desktop", "claim", "--window", "91"])))
      .toMatchObject({ windowId: 91 });
    expect(() => buildCliPlan(["mac-desktop", "claim"])).toThrow(/requires --window/);
  });

  it("fences an opened app's own argv behind `--`, except a trailing output flag", () => {
    expect(actionArgs(plan(["mac-desktop", "open", "Xcode", "--", "-foo", "bar"])))
      .toMatchObject({ target: "Xcode", args: ["-foo", "bar"] });
    // `ade screen open notepad -- C:\\tmp\\a.txt --text`: the help says output
    // flags may come last, even after `--`. The rightmost one wins.
    const text = parseCliArgs(["screen", "open", "notepad", "--", "C:\\tmp\\a.txt", "--json", "--text"]);
    expect(text.options.text).toBe(true);
    expect(actionArgs(plan(text.command))).toMatchObject({ target: "notepad", args: ["C:\\tmp\\a.txt"] });
    const json = parseCliArgs(["--text", "windows-desktop", "open", "notepad", "--", "a.txt", "--json"]);
    expect(json.options.text).toBe(false);
    expect(actionArgs(plan(json.command)).args).toEqual(["a.txt"]);
    // Only the screen family: elsewhere everything after `--` is passed through.
    expect(parseCliArgs(["chat", "send", "--", "--text"]).command).toContain("--text");
  });

  it("keeps --lane out of a proof step's caption and sends it as the lane", () => {
    const built = buildCliPlan(["proof", "step", "Open", "the", "settings", "--lane", "lane-9"]);
    expect(built.kind).toBe("execute");
    const params = (built as ExecutePlan).steps[0]?.params as { name?: string; arguments?: Record<string, unknown> };
    expect(params.name).toBe("note_demo_step");
    expect(params.arguments?.text).toBe("Open the settings");
    expect(params.arguments?.laneId).toBe("lane-9");
  });

  it("validates enumerated arguments at the CLI, before a round trip", () => {
    expect(() => buildCliPlan(["mac-desktop", "scroll", "sideways"]))
      .toThrow(/unknown direction 'sideways'/);
    expect(() => buildCliPlan(["mac-desktop", "display", "720p"]))
      .toThrow(/unknown resolution '720p'/);
    expect(() => buildCliPlan(["mac-desktop", "wait"]))
      .toThrow(/--text .*--gone .*--window-title/s);
    expect(() => buildCliPlan(["mac-desktop", "drag", "--from", "obs-a1:e:3"]))
      .toThrow(/requires --from .* and --to/);
    expect(() => buildCliPlan(["mac-desktop", "nonsense"]))
      .toThrow(/'nonsense'/);
  });

  it("refuses proof without a caption, and otherwise captures, re-observes, then ingests", () => {
    expect(() => buildCliPlan(["mac-desktop", "proof"])).toThrow(/requires --caption/);
    const built = plan(["mac-desktop", "proof", "--caption", "Login works"]);
    expect(built.steps.map((step) => step.key)).toEqual(["screenshot", "observation", "result"]);
    expect(actionName(built, "screenshot")).toBe("screenshot");
    // Re-observe AFTER the capture, so the state returned is the state filed.
    expect(actionName(built, "observation")).toBe("observe");
    const ingest = built.steps.find((step) => step.key === "result");
    const params = (ingest?.params as (values: Record<string, unknown>) => Record<string, unknown>)({
      screenshot: { domain: "mac_desktop", action: "screenshot", result: { filePath: "/tmp/shot.png" } },
    });
    expect(params).toMatchObject({
      name: "ingest_computer_use_artifacts",
      arguments: {
        backendStyle: "manual",
        backendName: "ade-mac-desktop",
        toolName: "mac-desktop proof",
        inputs: [{ kind: "screenshot", title: "Login works", description: "Login works", path: "/tmp/shot.png" }],
      },
    });
  });

  it("requires a chat session for the input lease, because the approval is per chat", () => {
    delete process.env.ADE_CHAT_SESSION_ID;
    expect(() => buildCliPlan(["mac-desktop", "lease"])).toThrow(/requires --chat-session/);
  });

  /**
   * Mixed versions: a newer `ade` must never send an argument an older brain
   * drops without an error. `--local` is converted here from the brain's own
   * display origin; a flag only a newer brain honours is refused without its
   * capability.
   */
  describe("against an older brain", () => {
    const envelope = (result: unknown) => ({ domain: "mac_desktop", action: "getStatus", result });
    const status = (extra: Record<string, unknown> = {}) =>
      envelope({ display: { laneId: "lane-1", origin: { x: -2560, y: 1440 }, width: 2560, height: 1440 }, ...extra });
    const resolved = (built: ExecutePlan, values: Record<string, unknown>) => {
      const step = built.steps.find((entry) => entry.key === "result")!;
      const params = (typeof step.params === "function" ? step.params(values as never) : step.params) as {
        arguments?: { args?: Record<string, unknown> };
      };
      return params.arguments?.args ?? {};
    };

    it.each([
      [["mac-desktop", "click", "--x", "300", "--y", "200", "--local", "--real"], { x: -2260, y: 1640 }],
      [["mac-desktop", "scroll", "down", "--x", "5", "--y", "6", "--local"], { x: -2555, y: 1446 }],
      [["mac-desktop", "drag", "--from", "10,20", "--to", "30,40", "--local"], { from: { x: -2550, y: 1460 }, to: { x: -2530, y: 1480 } }],
    ])("sends %j as global points, never as `local`", (argv, expected) => {
      const args = resolved(plan(argv), { status: status() });
      expect(args).toMatchObject(expected);
      expect(JSON.stringify(args)).not.toContain("local");
    });

    it("refuses --local when there is no display to read the origin from", () => {
      expect(() => resolved(plan(["mac-desktop", "click", "--x", "1", "--y", "2", "--local"]), { status: envelope({ display: null }) }))
        .toThrow(/--local needs the lane display/);
    });

    it("refuses --new-instance unless the brain lists it, and sends it when it does", () => {
      const built = plan(["mac-desktop", "open", "/tmp/song.als", "--new-instance"]);
      expect(() => resolved(built, { status: status() })).toThrow(/does not support --new-instance/);
      expect(resolved(built, { status: status({ capabilities: ["open.newInstance"] }) })).toMatchObject({ newInstance: true });
    });

    it("refuses proof record --plain on the lane display unless the brain lists it", () => {
      const built = plan(["proof", "record", "--seconds", "5", "--plain"]);
      const step = built.steps.find((entry) => entry.key === "result")!;
      const run = (values: Record<string, unknown>) =>
        (step.params as (values: never) => { arguments?: Record<string, unknown> })(values as never);
      expect(() => run({ capabilities: status() })).toThrow(/does not support --plain/);
      expect(run({ capabilities: status({ capabilities: ["proof.plain"] }) }).arguments).toMatchObject({ plain: true });
      // A real-screen recording is real time on every brain: no check.
      expect(plan(["proof", "record", "--plain", "--real-screen"]).steps.some((entry) => entry.key === "capabilities")).toBe(false);
    });

    it("sends record start --plain under the old name too, which an older brain forwards", () => {
      expect(actionArgs(plan(["mac-desktop", "record", "start", "--plain"]))).toMatchObject({ plain: true, keepIdle: true });
    });
  });

  it("waits past the card's own budget for the lease, and exits non-zero on anything but a grant", () => {
    const built = plan(["mac-desktop", "lease", "--chat-session", "chat-1"]);
    // The card is withdrawn at 170 s and the brain answers by 180 s.
    expect(built.minTimeoutMs).toBeGreaterThan(180_000);
    const exit = built.exitCodeFromResult!;
    const envelope = (result: unknown) => ({ domain: "mac_desktop", action: "requestInputLease", result });
    expect(exit({ granted: true, code: null, lease: null })).toBe(0);
    expect(exit(envelope({ granted: false, notRequired: true, code: null, lease: null }))).toBe(0);
    for (const outcome of ["declined", "unanswered", "unasked", "no_chat", "held"]) {
      expect(exit({ granted: false, outcome, code: "MAC_DESKTOP_INPUT_LEASE_REQUIRED", lease: null }), outcome).toBe(1);
      expect(exit(envelope({ granted: false, outcome, code: "MAC_DESKTOP_INPUT_LEASE_REQUIRED", lease: null })), outcome).toBe(1);
    }
  });
});

describe("macDesktopErrorHint", () => {
  /**
   * The `ade screen <verb>` a hint tells the caller to run, and the action that
   * command plans. A hint is only useful if its command parses and reaches the
   * action that unblocks the code; the sentence around it is free to change.
   */
  function hintedAction(hint: string | null): string | null {
    const verb = hint?.match(/(?:daex|ade) (?:screen|mac-desktop) ([a-z-]+)/)?.[1];
    if (!verb) return null;
    const argv = ["screen", verb, ...(verb === "claim" ? ["--window", "1"] : verb === "open" ? ["Notes"] : [])];
    return actionName(plan(argv));
  }

  it.each([
    [MAC_DESKTOP_INPUT_LEASE_REQUIRED_CODE, "darwin", "requestInputLease"],
    [MAC_DESKTOP_INPUT_LEASE_REQUIRED_CODE, "win32", "requestInputLease"],
    [MAC_DESKTOP_HANDLE_EXPIRED_CODE, "darwin", "observe"],
    [MAC_DESKTOP_NO_DISPLAY_CODE, "win32", "start"],
    [MAC_DESKTOP_NO_WINDOW_CODE, "darwin", "open"],
    [MAC_DESKTOP_PERMISSION_REQUIRED_CODE, "darwin", "getStatus"],
    [MAC_DESKTOP_UNSUPPORTED_PLATFORM_CODE, "win32", "getStatus"],
  ])("turns %s on %s into a command that reaches %s", (code, host, action) => {
    const hint = macDesktopErrorHint(`${code}: detail`, host);
    expect(hint, "a hint exists for the code").toBeTruthy();
    expect(hintedAction(hint)).toBe(action);
    // The hint is the next step, not a restatement of the error.
    expect(hint).not.toContain(code);
  });

  it("names the right fix per code, and nothing for an unknown message", () => {
    expect(macDesktopErrorHint(`${MAC_DESKTOP_PERMISSION_REQUIRED_CODE}: no screen recording`, "darwin"))
      .toContain("System Settings");
    expect(macDesktopErrorHint(`${MAC_DESKTOP_APP_OWNED_BY_OTHER_LANE_CODE}: Xcode is held by lane-7`))
      .toBeTruthy();
    // A Mac-only fix (a macOS runtime) is never offered on a Windows host.
    expect(macDesktopErrorHint(`${MAC_DESKTOP_UNSUPPORTED_PLATFORM_CODE}: not here`, "win32"))
      .not.toContain("macOS runtime");
    // Both allowed roots are named: the worktree and the OS temp dir, which the
    // proof skill tells agents to write under.
    expect(macDesktopErrorHint(`${MAC_DESKTOP_OUT_PATH_OUTSIDE_ROOT_CODE}: /etc/x.png is outside both`))
      .toMatch(/lane worktree.*\$TMPDIR/);
    expect(macDesktopErrorHint(`${WINDOWS_DESKTOP_ELEVATED_WINDOW_CODE}: an administrator window is in front`))
      .toMatch(/Ask the user.*Do not close it yourself/);
    expect(macDesktopErrorHint(`${WINDOWS_DESKTOP_WINDOW_ACTION_FAILED_CODE}: focus failed`))
      .toContain("could not complete that window action");
    expect(macDesktopErrorHint("something else entirely")).toBeNull();
  });

  it("tells a lane with a display but no window to open an app, not to start", () => {
    // `press n --cmd` on an empty display used to say "run: ade mac-desktop
    // start" for a display that already existed.
    const hint = macDesktopErrorHint(
      `${MAC_DESKTOP_NO_WINDOW_CODE}: Lane lane-1 has a display but no window to send a key to.`,
    );
    expect(hint).toMatch(/daex screen open/);
    expect(hint).toMatch(/daex screen claim --window/);
    expect(hint).not.toMatch(/screen start/);
  });

  it("does not restate the lane the message already names", () => {
    // The service message carries the holding lane; a hint that repeated it
    // would print the id twice in two different sentences.
    const hint = macDesktopErrorHint(`${MAC_DESKTOP_APP_OWNED_BY_OTHER_LANE_CODE}: Xcode is held by lane-7`);
    expect(hint).not.toContain("lane-7");
  });
});

describe("ade mac-desktop text output", () => {
  it("prints the capability, the display, and the windows footer", () => {
    const text = formatOutput(
      {
        platform: "darwin",
        supported: true,
        unsupportedReason: null,
        driver: { state: "running", message: "ready" },
        permissions: { screenRecording: "granted", accessibility: "denied" },
        displayMode: "virtual",
        display: { name: "ADE · lane one", displayId: 7, mode: "virtual", width: 2560, height: 1440 },
        windows: [{ id: 91, appName: "Preview", title: "shot.png" }],
        lease: null,
        stream: { running: true, idle: true, fps: 3, bitrateKbps: 900, lastError: null },
        recording: null,
        lanes: [{ laneId: "lane-1", laneName: "lane one", displayId: 7, windowCount: 1, streaming: true }],
        hostIsLocal: true,
      },
      { text: true } as never,
      "mac-desktop-status",
    );
    expect(text).toContain("DAEX Mac Desktop");
    expect(text).toContain("2560x1440");
    expect(text).toContain("accessibility");
    expect(text).toContain("denied");
    expect(text).toContain("running (idle rate) @ 3fps");
    expect(text).toContain("#91 Preview — shot.png");
    expect(text).not.toContain(LANE_SCREEN_LINUX_UNSUPPORTED_MESSAGE);

    // Linux has no lane screen: the answer leads with that, not a table of empty rows.
    const linux = formatOutput(
      { platform: "linux", supported: false, unsupportedReason: null, display: null, windows: [], lanes: [] },
      { text: true } as never,
      "mac-desktop-status",
    );
    expect(linux.startsWith(LANE_SCREEN_LINUX_UNSUPPORTED_MESSAGE)).toBe(true);
  });

  it("marks administrator windows and explains the Windows private sign-in", () => {
    const elevatedWindow = {
      id: 71,
      appName: "wsl.exe",
      title: "Administrator: Ubuntu",
      laneId: "lane-1",
      origin: "adopted",
      onDisplayId: 8,
      elevated: true,
    };
    const status = formatOutput(
      {
        platform: "win32",
        supported: true,
        display: {
          name: "Windows private",
          displayId: 8,
          mode: "virtual",
          width: 1920,
          height: 1080,
          seatMode: "private",
        },
        windows: [elevatedWindow],
        lanes: [],
      },
      { text: true } as never,
      "mac-desktop-status",
    );
    expect(status).toContain("wsl.exe [admin]");
    expect(status).toContain("Warning: An administrator window is on this screen");
    expect(status).toContain("This private seat is a real sign-in; sign-in tasks and startup apps run there too.");

    const sharedStatus = formatOutput(
      {
        platform: "win32",
        supported: true,
        display: { name: "Windows shared", displayId: 8, mode: "offscreen-region", width: 1920, height: 1080, seatMode: "shared" },
        windows: [elevatedWindow],
        lanes: [],
      },
      { text: true } as never,
      "mac-desktop-status",
    );
    expect(sharedStatus).not.toContain("Warning: An administrator window is on this screen");
    expect(sharedStatus).not.toContain("This private seat is a real sign-in");

    const windows = formatOutput(
      { windows: [elevatedWindow] },
      { text: true } as never,
      "mac-desktop-windows",
    );
    expect(windows).toContain("[admin] wsl.exe");
    expect(windows).toContain("DAEX cannot click, type into, focus past or minimize it");
  });

  it("prints stop's quit apps and left-open sentences in full", () => {
    expect(plan(["mac-desktop", "stop"]).formatter).toBe("mac-desktop-stop");
    const message = "TextEdit did not quit, even when forced. It moved to your screen.";
    const text = formatOutput(
      {
        stopped: true,
        releasedWindows: 2,
        quitApps: ["Safari", "Preview"],
        appsLeftOpen: [{ pid: 88, appName: "TextEdit", message }],
      },
      { text: true } as never,
      "mac-desktop-stop",
    );
    expect(text).toContain("stopped");
    expect(text).toContain("yes");
    expect(text).toContain("released windows");
    expect(text).toContain("Quit  Safari, Preview");
    expect(text).toContain(message);
    expect(text).not.toContain("pid");
  });

  it("prints observations as a numbered handle list with the truncation note", () => {
    const text = formatOutput(
      {
        observation: {
          id: "obs-a1",
          laneId: "lane-1",
          screenshotPath: "/tmp/obs.png",
          mapPath: "/tmp/obs-map.png",
          display: { width: 2560, height: 1440, scale: 2 },
          elementCount: 412,
          truncated: true,
          elements: [
            {
              index: 3,
              handle: "obs-a1:e:3",
              role: "AXButton",
              subrole: null,
              title: "Sign in",
              center: { x: 912.4, y: 430.2 },
              enabled: true,
              focused: false,
            },
            {
              index: 4,
              handle: "obs-a1:e:4",
              role: "AXTextField",
              subrole: "AXSecureTextField",
              label: "Password",
              center: { x: 900, y: 380 },
              enabled: false,
              focused: true,
            },
          ],
          windows: [{ id: 91, appName: "Safari", title: "Sign in" }],
        },
      },
      { text: true } as never,
      "mac-desktop-observation",
    );
    expect(text).toContain('[3] AXButton "Sign in" (912,430)');
    expect(text).toContain('[4] AXTextField/AXSecureTextField "Password" (900,380) [disabled] [focused]');
    expect(text).toContain("/tmp/obs-map.png");
    expect(text).toMatch(/Truncated: 2 of 412 elements shown/);
    expect(text).toContain("#91 Safari — Sign in");
  });

  it("names the app that stopped answering instead of advising --limit", () => {
    const observation = (extra: Record<string, unknown>) => formatOutput(
      {
        observation: {
          id: "obs-b2",
          laneId: "lane-1",
          display: { width: 2560, height: 1440, scale: 2 },
          elementCount: 0,
          truncated: true,
          elements: [],
          windows: [{ id: 91, appName: "TextEdit", title: "Open" }],
          ...extra,
        },
      },
      { text: true } as never,
      "mac-desktop-observation",
    );
    const stalled = observation({ truncatedReason: "stalled", stalledApps: ["TextEdit"] });
    expect(stalled).toContain("Incomplete: TextEdit did not answer accessibility");
    expect(stalled).not.toContain("raise --limit");
    expect(observation({ truncatedReason: "timeout", stalledApps: [] })).toContain("ran out of time after 0 elements");
  });

  it("prints an action result as what it hit, whether it changed anything, and the state that followed", () => {
    const text = formatOutput(
      {
        platform: "darwin",
        ok: true,
        action: "click",
        mode: "accessibility",
        effect: { status: "unconfirmed", reason: "nothing on screen changed" },
        resolved: {
          index: 3,
          handle: "obs-a1:e:3",
          role: "AXButton",
          title: "Sign in",
          center: { x: 912, y: 430 },
          enabled: true,
        },
        observation: {
          id: "obs-a2",
          laneId: "lane-1",
          screenshotPath: "/tmp/obs2.png",
          elementCount: 1,
          truncated: false,
          elements: [{ index: 0, handle: "obs-a2:e:0", role: "AXStaticText", title: "Welcome", center: { x: 10, y: 10 } }],
          windows: [],
        },
      },
      { text: true } as never,
      "mac-desktop-action",
    );
    expect(text).toContain("DAEX Mac Desktop action");
    expect(text.split("\n").slice(0, 2)).toEqual([
      'hit: AXButton "Sign in" (obs-a1:e:3)',
      "effect: unconfirmed — nothing on screen changed; observe again before you continue",
    ]);
    // The follow-up observation rides along, so no second round trip is needed.
    expect(text).toContain('[0] AXStaticText "Welcome" (10,10)');
    expect(text).toContain("windows  (none parked)");
  });
});

describe("ade mac-desktop misplaced --socket", () => {
  it("warns when --socket follows the subcommand, where nothing parses it", () => {
    // Only the GLOBAL prefix reads --socket, so this placement silently talks
    // to the default brain instead of the one the caller named.
    expect(macDesktopSocketPlacementWarning(["observe", "--socket", "/tmp/a.sock"]))
      .toBe("Note: put --socket before the subcommand");
    expect(macDesktopSocketPlacementWarning(["observe", "--socket=/tmp/a.sock"]))
      .toBe("Note: put --socket before the subcommand");
    expect(macDesktopSocketPlacementWarning(["observe", "--window", "91"])).toBeNull();
  });

  it("warns on stderr and still builds the plan", () => {
    const written: string[] = [];
    const original = process.stderr.write;
    (process.stderr as { write: unknown }).write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as never;
    try {
      expect(actionName(plan(["mac-desktop", "observe", "--socket", "/tmp/a.sock"])))
        .toBe("observe");
    } finally {
      (process.stderr as { write: unknown }).write = original;
    }
    expect(written.join("")).toContain("Note: put --socket before the subcommand");
  });
});

describe("mac-desktop recording duration", () => {
  it("exits non-zero when a stop ends with an error and no file, in text and JSON alike", () => {
    const failed = { running: false, lastError: "The recording was not filed. It has no frames.", filePath: null };
    for (const output of ["--text", "--json"]) {
      const parsed = parseCliArgs(["screen", "record", "stop", output]);
      const exitCode = plan(parsed.command).exitCodeFromResult;
      expect(exitCode, output).toBeTypeOf("function");
      expect(exitCode!(failed), output).toBe(1);
      // The action envelope the runtime answers with wraps the same status.
      expect(exitCode!({ domain: "mac_desktop", action: "stopRecording", result: failed }), output).toBe(1);
      // A filed recording, and a stop that found nothing running, succeed.
      expect(exitCode!({ running: false, lastError: null, filePath: "/tmp/clip.mp4" }), output).toBe(0);
      expect(exitCode!({ running: false, lastError: null, filePath: null }), output).toBe(0);
    }
  });


  it("prefers a container-measured duration over the stop-time delta", () => {
    // The driver's delta spans record start → finishWriting returned, which
    // overshoots the clip by the warm-up plus the mux.
    expect(macDesktopRecordingDurationMs({ durationMs: 21_400, containerDurationMs: 12_000 }))
      .toBe(12_000);
    expect(macDesktopRecordingDurationMs({ durationMs: 21_400 })).toBe(21_400);
    expect(macDesktopRecordingDurationMs({ durationMs: null })).toBeNull();
    expect(macDesktopRecordingDurationMs({})).toBeNull();
  });

  it("renders the recording status with the container duration", () => {
    const text = formatOutput(
      {
        laneId: "lane-1",
        running: false,
        startedAt: "2026-09-17T10:00:00.000Z",
        filePath: "/tmp/clip.mp4",
        durationMs: 21_400,
        containerDurationMs: 12_000,
        caption: "Login works",
      },
      { text: true } as never,
      "mac-desktop-recording",
    );
    expect(text).toContain("12.0s");
    expect(text).not.toContain("21.4s");
    expect(text).toContain("/tmp/clip.mp4");
  });

  it("passes --keep-idle as plain capture and keeps the duration cap", () => {
    expect(actionArgs(plan(["mac-desktop", "record", "start", "--caption", "flow"])))
      .not.toHaveProperty("keepIdle");
    const args = actionArgs(plan([
      "mac-desktop", "record", "start", "--keep-idle", "--max-seconds", "1200", "--caption", "flow",
    ]));
    expect(args).toMatchObject({ plain: true, maxSeconds: 1200, caption: "flow", chatSessionId: "chat-1" });
    expect(() => buildCliPlan(["mac-desktop", "record", "start", "--max-seconds", "0"]))
      .toThrow(/--max-seconds must be greater than 0/);
  });

  it("prints the real time, the idle cut, and a stop at the cap", () => {
    const text = formatOutput(
      {
        laneId: "lane-1",
        running: false,
        filePath: "/tmp/clip.mp4",
        durationMs: 70_000,
        wallDurationMs: 182_000,
        idleCutMs: 112_000,
        maxDurationMs: 600_000,
        stopReason: "cap",
        caption: "flow",
      },
      { text: true } as never,
      "mac-desktop-recording",
    );
    expect(text).toMatch(/real time\s+3:02 · idle cut 1:52/);
    expect(text).toMatch(/stopped\s+at its 10:00 cap/);
  });
});

describe("mac-desktop observe labels", () => {
  const observation = {
    observation: {
      id: "obs-a1",
      laneId: "lane-1",
      screenshotPath: "/tmp/obs.png",
      display: { width: 1200, height: 800, scale: 2 },
      elementCount: 0,
      truncated: false,
      elements: [],
      windows: [],
    },
  };

  it("calls a whole-display observation's size `display`", () => {
    const text = formatOutput(observation, { text: true } as never, "mac-desktop-observation");
    expect(text).toMatch(/^display\s+1200x800$/m);
  });

  it("calls a --window observation's size `capture`, because it is a crop", () => {
    const text = formatOutput(
      observation,
      { text: true } as never,
      "mac-desktop-window-observation",
    );
    expect(text).toMatch(/^capture\s+1200x800$/m);
    expect(text).not.toMatch(/^display\s/m);
  });

  it("routes `observe --window` to the crop formatter and plain observe to the display one", () => {
    expect(plan(["mac-desktop", "observe"]).formatter).toBe("mac-desktop-observation");
    expect(plan(["mac-desktop", "observe", "--window", "91"]).formatter)
      .toBe("mac-desktop-window-observation");
    // The window id still reaches the service — the formatter choice must not
    // consume the flag the action needs.
    expect(actionArgs(plan(["mac-desktop", "observe", "--window", "91"])))
      .toMatchObject({ windowId: 91 });
  });
});

describe("mac-desktop off-screen fallback", () => {
  const status = (display: Record<string, unknown>) =>
    formatOutput(
      { platform: "darwin", supported: true, display, windows: [], lanes: [] },
      { text: true } as never,
      "mac-desktop-status",
    );

  it("reports no display id at all in offscreen-region mode", () => {
    const text = status({
      name: "ADE · lane one",
      displayId: 0,
      mode: "offscreen-region",
      width: 2560,
      height: 1440,
    });
    expect(text).toMatch(/^display id\s+—$/m);
    expect(text).toContain("off-screen region of the main display");
  });

  it("reports a null display id as none, not as blank", () => {
    // The service answers `displayId: null` when there is no CoreGraphics
    // display behind the lane, which is every off-screen-region display.
    const text = status({
      name: "ADE · lane one",
      displayId: null,
      mode: "offscreen-region",
      width: 2560,
      height: 1440,
    });
    expect(text).toMatch(/^display id\s+—$/m);
  });

  it("still prints a real CoreGraphics id for a virtual display", () => {
    const text = status({
      name: "ADE · lane one",
      displayId: 7,
      mode: "virtual",
      width: 2560,
      height: 1440,
    });
    expect(text).toMatch(/^display id\s+7$/m);
    expect(text).not.toContain("off-screen region");
  });
});

describe("mac-desktop proof text output", () => {
  it("prints id, caption, path, and owners for every filed entry", () => {
    const built = plan(["mac-desktop", "proof", "--caption", "Login works"]);
    expect(built.formatter).toBe("mac-desktop-proof");
    const text = formatOutput(
      {
        artifacts: [
          {
            id: "art-1",
            kind: "screenshot",
            title: "Login works",
            description: "Login works after the fix",
            uri: "/proof/art-1.png",
          },
          { id: "art-2", kind: "screenshot", title: "Second", uri: "/proof/art-2.png" },
        ],
        links: [
          { id: "l1", artifactId: "art-1", ownerKind: "lane", ownerId: "lane-1" },
          { id: "l2", artifactId: "art-1", ownerKind: "chat_session", ownerId: "chat-1" },
        ],
        confirmation: "Filed 2 artifacts",
      },
      { text: true } as never,
      "mac-desktop-proof",
    );
    expect(text).toMatch(/^id\s+art-1$/m);
    // The caption, not the title: the caption is what the record is judged on.
    expect(text).toMatch(/^caption\s+Login works after the fix$/m);
    expect(text).toMatch(/^path\s+\/proof\/art-1\.png$/m);
    expect(text).toMatch(/^owners\s+lane:lane-1, chat_session:chat-1$/m);
    // An entry nobody linked says so rather than printing an empty column.
    expect(text).toMatch(/^owners\s+\(none\)$/m);
    expect(text).toContain("Filed 2 artifacts");
  });

  it("says so when the ingest returned no rows", () => {
    const text = formatOutput({ artifacts: [], links: [] }, { text: true } as never, "mac-desktop-proof");
    expect(text).toContain("(no artifact rows returned)");
  });
});

describe("mac-desktop action answer lines", () => {
  const action = (effect: Record<string, unknown>) =>
    formatOutput(
      {
        ok: true,
        action: "click",
        mode: "accessibility",
        resolved: { role: "AXStaticText", label: "Read more" },
        observation: null,
        effect,
      },
      { text: true } as never,
      "mac-desktop-action",
    );

  it("prints next and drops the generic observe suffix when a next step exists", () => {
    const text = action({
      status: "unconfirmed",
      reason: "nothing on screen changed",
      next: { method: "lease", reason: "ask for the lease", command: "daex mac-desktop lease --text" },
    });
    expect(text).toContain("effect: unconfirmed — nothing on screen changed");
    expect(text).not.toContain("observe again before you continue");
    expect(text).toContain("next: ask for the lease — run: daex mac-desktop lease --text");
  });

  it("keeps the generic observe suffix when the effect has no next step", () => {
    const text = action({ status: "unconfirmed", reason: "nothing on screen changed" });
    expect(text).toContain("observe again before you continue");
    expect(text).not.toContain("next:");
  });

  it("prints a next line without a run command when the step has none", () => {
    const text = action({
      status: "unconfirmed",
      reason: "nothing on screen changed",
      next: { method: "observe", reason: "wait for the label you expect" },
    });
    expect(text).toContain("next: wait for the label you expect");
    expect(text).not.toContain("— run:");
  });
});

describe("mac-desktop hover, quit formatting, and identifier fallback", () => {
  it("routes `screen hover` and `screen move` to macDesktop.move with silent:false", () => {
    const hoverPlan = plan(["screen", "hover", "--x", "320", "--y", "180"]);
    expect(hoverPlan.formatter).toBe("mac-desktop-action");
    expect(actionArgs(hoverPlan)).toMatchObject({ x: 320, y: 180, silent: false });

    const localMovePlan = plan(["screen", "move", "--x", "100", "--y", "50", "--local"]);
    expect(localMovePlan.kind).toBe("execute");
    expect(localMovePlan.steps).toHaveLength(2);
    const resultStep = localMovePlan.steps.find((entry) => entry.key === "result")!;
    expect(typeof resultStep.params).toBe("function");
    const params = (resultStep.params as (values: Record<string, unknown>) => { arguments?: { args?: Record<string, unknown> } })({
      status: { domain: "mac_desktop", action: "getStatus", result: { display: { origin: { x: -2560, y: 0 } }, capabilities: ["target.local"] } },
    });
    expect(params.arguments?.args).toMatchObject({ x: -2460, y: 50, silent: false });
    expect(params.arguments?.args?.local).toBeUndefined();

    const newerParams = (resultStep.params as (values: Record<string, unknown>) => { arguments?: { args?: Record<string, unknown> } })({
      status: { domain: "mac_desktop", action: "getStatus", result: { display: { origin: { x: -2560, y: 0 } }, capabilities: ["target.local", "move.local"] } },
    });
    expect(newerParams.arguments?.args).toMatchObject({ x: 100, y: 50, local: true, silent: false });
  });

  it("formats `screen quit` as clean text instead of truncated JSON", () => {
    const quitPlan = plan(["screen", "quit"]);
    expect(quitPlan.formatter).toBe("mac-desktop-quit");
    const text = formatOutput(
      { quit: [{ pid: 5834, appName: "MacAuditApp", bundleId: "com.test.audit", released: false }] },
      { text: true } as never,
      "mac-desktop-quit",
    );
    expect(text).toContain("Quit  1");
    expect(text).toContain("MacAuditApp (pid 5834)");
    expect(text).not.toContain('{"pid"');
  });

  it("falls back to #identifier in observe output when title, label, and value are empty", () => {
    const text = formatOutput(
      {
        id: "obs-1",
        laneId: "lane-1",
        capturedAt: "2026-12-03T00:00:00.000Z",
        screenshotPath: "/tmp/shot.png",
        display: { width: 1200, height: 800, scale: 1 },
        windows: [],
        elements: [
          { index: 9, role: "AXTextField", title: null, label: null, value: "", identifier: "nameField", center: { x: 100, y: 200 }, enabled: true, focused: false },
        ],
        elementCount: 1,
      },
      { text: true } as never,
      "mac-desktop-observation",
    );
    expect(text).toContain("[9] AXTextField #nameField (100,200)");
  });
});
