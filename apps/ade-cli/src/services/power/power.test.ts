import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
const { spawnMock, execFileOverride } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  execFileOverride: { current: null as ((...args: any[]) => unknown) | null },
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => spawnMock(...args),
    execFile: (...args: unknown[]) =>
      (execFileOverride.current ?? (actual.execFile as (...forwarded: unknown[]) => unknown))(...args),
  };
});

import type { MachinePower } from "../../../../desktop/src/shared/types/power";
import {
  createMachinePowerMonitor,
  type MachinePowerEvent,
} from "./machinePowerMonitor";
import {
  buildWindowsPowerQueryArgs,
  parsePmsetBatteryOutput,
  parseWindowsPowerOutput,
  readMachinePower,
} from "./machinePowerReader";
import {
  SUSPEND_GAP_THRESHOLD_MS,
  SUSPEND_GAP_TICK_MS,
  createSuspendGapDetector,
  type SuspendGapDetector,
} from "./suspendGapDetector";
import { createBrainKeepAwakeService } from "./brainKeepAwakeService";
import {
  CLOUD_MAC_PR_WATCH_REST_WAKE_MS,
  CLOUD_PR_WATCH_REST_WAKE_MS,
  CLOUD_PR_WATCH_REST_WAKE_PENDING_MS,
  prWatchRestWakeAfterMs,
} from "./cloudRestWake";
import {
  CLOUD_MAC_WAITING_ON_PERSON_GRACE_MS,
  CLOUD_OVERDUE_TIMER_IGNORE_MS,
  cloudBusyHolds,
  cloudKeepAwakePaths,
  cloudRemoteUseKind,
  createCloudKeepAwake,
  decideCloudBusy,
  holdCloudBusy,
  type CloudBusyTerminal,
  type CloudTimedWake,
} from "./cloudKeepAwake";
import { createCloudRemoteWorkHold, type CloudWorkHolder } from "./cloudRemoteWorkHold";
import { createCloudDiskGrower } from "./cloudDiskGrow";
import { createCloudSetupUpsizer } from "./cloudSetupUpsize";
import { CloudProviderError } from "../../../../desktop/src/main/services/adeCloud/cloudProvider";
import { cloudDiskGrowStatePath } from "./cloudDiskGuard";
import { cloudCatalogOf } from "../../../../desktop/src/shared/adeCloud";
import { prepareCloudComputerToStop } from "./cloudPrepareStop";
import { CLOUD_COMPUTER_REMOVING_SENTENCE, CLOUD_COMPUTER_SLEEPING_SENTENCE, CLOUD_DELETE_FREEZE_MS, CLOUD_SLEEP_FREEZE_AFTER_PREPARE_MS, cloudDeleteFreezeRefusal, cloudFreezeHolds, cloudFreezeRefusal, liftCloudDeleteFreeze } from "./cloudDeleteFreeze";
import { CLOUD_COMPUTER_SLEEPING_CODE } from "../../../../account-directory/src/cloud/contract";
import { cloudChatStoppedForRest } from "../cloudChats/cloudChatUploader";
import { pushCloudComputerWork } from "./cloudPushWork";
import { checkPushForSecrets } from "./cloudPushSecretCheck";
import { createCloudMacDriveCare } from "./cloudMacDriveCare";

// The brain's power surface as one contract: reading what the hardware says
// (machinePowerReader), noticing a suspend nobody announced (suspendGapDetector),
// and the monitor that composes both into the state the publisher ships.
// Kept in one file because the three only mean anything together — the monitor's
// behavior IS the reader's output crossed with the detector's.

// --- Reading the hardware, per platform --------------------------------

const MACBOOK_ON_BATTERY = [
  "Now drawing from 'Battery Power'",
  " -InternalBattery-0 (id=12345678)\t83%; discharging; 3:11 remaining present: true",
].join("\n");

const MACBOOK_CHARGING = [
  "Now drawing from 'AC Power'",
  " -InternalBattery-0 (id=12345678)\t47%; charging; 1:02 remaining present: true",
].join("\n");

const MAC_STUDIO = "Now drawing from 'AC Power'\n";

describe("parsePmsetBatteryOutput", () => {
  it("reads a discharging laptop", () => {
    expect(parsePmsetBatteryOutput(MACBOOK_ON_BATTERY)).toEqual({
      battery: { percent: 83, charging: false },
      onExternalPower: false,
    });
  });

  it("reads a charging laptop", () => {
    expect(parsePmsetBatteryOutput(MACBOOK_CHARGING)).toEqual({
      battery: { percent: 47, charging: true },
      onExternalPower: true,
    });
  });

  it("reports a desktop as having no battery rather than an empty one", () => {
    // The Mac Studio bug: anything that invents a percentage here shows "0%"
    // for hardware that does not exist.
    expect(parsePmsetBatteryOutput(MAC_STUDIO)).toEqual({ onExternalPower: true });
  });

  it("treats a charged laptop as not charging", () => {
    expect(parsePmsetBatteryOutput([
      "Now drawing from 'AC Power'",
      " -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true",
    ].join("\n"))).toEqual({
      battery: { percent: 100, charging: false },
      onExternalPower: true,
    });
  });

  it("treats optimized-charging 'not charging' as not charging", () => {
    // A plugged-in Mac holding at 80% under optimized battery charging prints
    // "not charging" — which contains the word the charging test looks for.
    expect(parsePmsetBatteryOutput([
      "Now drawing from 'AC Power'",
      " -InternalBattery-0 (id=1)\t80%; not charging; 0:00 remaining present: true",
    ].join("\n"))).toEqual({
      battery: { percent: 80, charging: false },
      onExternalPower: true,
    });
  });

  it("returns null for unreadable output", () => {
    expect(parsePmsetBatteryOutput(null)).toBeNull();
    expect(parsePmsetBatteryOutput("   ")).toBeNull();
  });
});

describe("parseWindowsPowerOutput", () => {
  it("reads a laptop on battery", () => {
    expect(parseWindowsPowerOutput("64|False|False")).toEqual({
      battery: { percent: 64, charging: false },
      onExternalPower: false,
    });
  });

  it("reads a laptop charging on mains", () => {
    expect(parseWindowsPowerOutput("64|True|True")).toEqual({
      battery: { percent: 64, charging: true },
      onExternalPower: true,
    });
  });

  it("reports a desktop with no battery hardware", () => {
    expect(parseWindowsPowerOutput("none")).toEqual({ onExternalPower: true });
  });

  it("tells a battery it could not read apart from a machine that has none", () => {
    // With `$ErrorActionPreference = 'SilentlyContinue'` a WMI hiccup leaves
    // both classes null, which used to print `none` — a confident "this is a
    // desktop" that the directory's whole-blob coalesce then wrote over the
    // last good laptop reading.
    expect(parseWindowsPowerOutput("unknown")).toBeNull();
  });

  it("keeps a known battery when one poll omits the percentage", () => {
    // Reaching the pipe form means a battery class DID return an instance, so
    // a missing `EstimatedChargeRemaining` is an unreadable percentage, not
    // absent hardware. Answering `{ onExternalPower }` here is the battery-less
    // shape, and it turned a laptop into a desktop for that poll.
    expect(parseWindowsPowerOutput("||True")).toBeNull();
    expect(parseWindowsPowerOutput("|True|True")).toBeNull();
  });

  it("returns null for unreadable output", () => {
    expect(parseWindowsPowerOutput(null)).toBeNull();
  });
});

describe("buildWindowsPowerQueryArgs", () => {
  it("runs a fixed, non-interactive, profile-free script", () => {
    const args = buildWindowsPowerQueryArgs();
    expect(args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
    expect(args).toHaveLength(4);
  });

  it("proves absence from Win32_Battery only, and reports its failure as unknown", () => {
    // `root/wmi\BatteryStatus` genuinely does not exist on many hosts, so its
    // error proves nothing about hardware. `Win32_Battery` is a standard CIM
    // class present everywhere that simply returns no instances on a desktop,
    // so it is the only one whose silence may be read as "no battery" — and
    // only when the query itself did not error.
    const script = buildWindowsPowerQueryArgs()[3] ?? "";
    expect(script).toContain("-ErrorVariable batteryError");
    expect(/Win32_Battery -ErrorVariable batteryError/.test(script)).toBe(true);
    expect(script).toContain("Write('unknown')");
    expect(script).toContain("Write('none')");
  });
});

describe("readMachinePower", () => {
  it("reads Linux battery and mains state straight from sysfs", async () => {
    const files: Record<string, string> = {
      "/sys/class/power_supply/BAT0/type": "Battery\n",
      "/sys/class/power_supply/BAT0/capacity": "56\n",
      "/sys/class/power_supply/BAT0/status": "Discharging\n",
      "/sys/class/power_supply/AC/type": "Mains\n",
      "/sys/class/power_supply/AC/online": "0\n",
    };
    await expect(readMachinePower({
      platform: "linux",
      readDir: () => ["AC", "BAT0"],
      readTextFile: (filePath) => files[filePath] ?? null,
    })).resolves.toEqual({
      battery: { percent: 56, charging: false },
      onExternalPower: false,
    });
  });

  it("treats a Linux host with only mains supplies as a battery-less desktop", async () => {
    const files: Record<string, string> = {
      "/sys/class/power_supply/AC/type": "Mains\n",
      "/sys/class/power_supply/AC/online": "1\n",
    };
    await expect(readMachinePower({
      platform: "linux",
      readDir: () => ["AC"],
      readTextFile: (filePath) => files[filePath] ?? null,
    })).resolves.toEqual({ onExternalPower: true });
  });

  it("infers Linux wall power from the battery when no mains supply is exposed", async () => {
    const files: Record<string, string> = {
      "/sys/class/power_supply/BAT0/type": "Battery\n",
      "/sys/class/power_supply/BAT0/capacity": "90\n",
      "/sys/class/power_supply/BAT0/status": "Charging\n",
    };
    await expect(readMachinePower({
      platform: "linux",
      readDir: () => ["BAT0"],
      readTextFile: (filePath) => files[filePath] ?? null,
    })).resolves.toEqual({
      battery: { percent: 90, charging: true },
      onExternalPower: true,
    });
  });

  it("answers null for an unreadable Linux sysfs rather than guessing", async () => {
    await expect(readMachinePower({
      platform: "linux",
      readDir: () => null,
      readTextFile: () => null,
    })).resolves.toBeNull();
    // A battery that is there but whose charge cannot be read is not a desktop:
    // "no battery" would also slow the monitor to its desktop rate.
    const files: Record<string, string> = {
      "/sys/class/power_supply/AC/type": "Mains\n",
      "/sys/class/power_supply/AC/online": "1\n",
      "/sys/class/power_supply/BAT0/type": "Battery\n",
    };
    await expect(readMachinePower({
      platform: "linux",
      readDir: () => ["AC", "BAT0"],
      readTextFile: (filePath) => files[filePath] ?? null,
    })).resolves.toBeNull();
  });

  it("hides the console window on every Windows spawn", async () => {
    const execFileText = vi.fn(async () => "none");
    await readMachinePower({ platform: "win32", execFileText });
    // The reader never spawns directly, so the guarantee under test is that it
    // routes through the one helper that sets windowsHide.
    expect(execFileText).toHaveBeenCalledTimes(1);
    const [command, args] = execFileText.mock.calls[0] as unknown as [string, string[]];
    expect(command.toLowerCase()).toContain("powershell.exe");
    expect(args).toEqual(buildWindowsPowerQueryArgs());
  });

  it("publishes nothing for a timed-out read instead of a confident wrong answer", async () => {
    // This is the whole point of the null. A failed read used to return
    // `{ onExternalPower: true }` — truthy, non-null, and indistinguishable
    // downstream from a real reading — so a single `pmset` timeout republished
    // a 20%-on-battery MacBook to the account directory as "plugged in".
    await expect(readMachinePower({
      platform: "darwin",
      execFileText: async () => null,
    })).resolves.toBeNull();
  });

  it("answers null for a timed-out Windows read too", async () => {
    await expect(readMachinePower({
      platform: "win32",
      execFileText: async () => null,
    })).resolves.toBeNull();
  });

  it("publishes nothing when Windows could not read the battery, rather than 'desktop'", async () => {
    await expect(readMachinePower({
      platform: "win32",
      execFileText: async () => "unknown",
    })).resolves.toBeNull();
    // A machine that genuinely has no battery still answers.
    await expect(readMachinePower({
      platform: "win32",
      execFileText: async () => "none",
    })).resolves.toEqual({ onExternalPower: true });
  });

  it("answers null when the platform read throws", async () => {
    await expect(readMachinePower({
      platform: "darwin",
      execFileText: async () => {
        throw new Error("pmset exploded");
      },
    })).resolves.toBeNull();
  });

  it("reports an unsupported platform as unknown, not as on external power", async () => {
    await expect(readMachinePower({ platform: "freebsd" })).resolves.toBeNull();
  });
});

// --- Noticing a suspend nobody announced -------------------------------

/**
 * Drives the detector with a clock the test moves by hand, because the whole
 * point of the detector is that wall-clock time and elapsed timer time
 * disagree — something real timers cannot reproduce.
 */
function harness(thresholdMs = SUSPEND_GAP_THRESHOLD_MS) {
  let clock = 1_000_000;
  const gaps: number[] = [];
  let pending: { handler: () => void; dueAt: number } | null = null;
  const detector = createSuspendGapDetector({
    thresholdMs,
    onGap: (gapMs) => gaps.push(gapMs),
    now: () => clock,
    setTimer: (handler, delayMs) => {
      pending = { handler, dueAt: clock + delayMs };
      return pending;
    },
    clearTimer: () => {
      pending = null;
    },
  });
  return {
    detector,
    gaps,
    /** Move the clock forward and fire the timer if it came due. */
    advance(ms: number): void {
      clock += ms;
      const due = pending;
      if (due && clock >= due.dueAt) {
        pending = null;
        due.handler();
      }
    },
    /** Move the clock without letting the timer fire — this is what sleep is. */
    sleep(ms: number): void {
      clock += ms;
    },
    isArmed: (): boolean => pending !== null,
  };
}

describe("createSuspendGapDetector", () => {
  it("stays quiet while ticks arrive on time", () => {
    const h = harness();
    h.detector.start();
    for (let tick = 0; tick < 5; tick += 1) h.advance(SUSPEND_GAP_TICK_MS);
    expect(h.gaps).toEqual([]);
    expect(h.detector.getLastGapMs()).toBeNull();
  });

  it("reports the whole absence when a tick fires minutes late", () => {
    const h = harness();
    h.detector.start();
    // The machine was out for four minutes: the tick was due 15 s in and did
    // not run until 4 min later.
    h.sleep(SUSPEND_GAP_TICK_MS + 240_000);
    h.advance(0);
    expect(h.gaps).toHaveLength(1);
    expect(h.gaps[0]).toBe(240_000 + SUSPEND_GAP_TICK_MS);
    expect(h.detector.getLastGapMs()).toBe(240_000 + SUSPEND_GAP_TICK_MS);
  });

  it("does not call a busy event loop a suspend", () => {
    const h = harness();
    h.detector.start();
    h.sleep(SUSPEND_GAP_TICK_MS + SUSPEND_GAP_THRESHOLD_MS - 1);
    h.advance(0);
    expect(h.gaps).toEqual([]);
  });

  it("keeps watching after a gap", () => {
    const h = harness();
    h.detector.start();
    h.sleep(SUSPEND_GAP_TICK_MS + 120_000);
    h.advance(0);
    h.sleep(SUSPEND_GAP_TICK_MS + 120_000);
    h.advance(0);
    expect(h.gaps).toHaveLength(2);
    expect(h.isArmed()).toBe(true);
  });

  it("lets an out-of-band check close the gap without waiting for the timer", () => {
    const h = harness();
    h.detector.start();
    // A host with its own wake signal calls check() the moment it resumes.
    h.sleep(SUSPEND_GAP_TICK_MS + 300_000);
    h.detector.check();
    expect(h.gaps).toEqual([300_000 + SUSPEND_GAP_TICK_MS]);
  });

  it("ignores an out-of-band check that arrives before the tick is due", () => {
    const h = harness();
    h.detector.start();
    h.sleep(1_000);
    h.detector.check();
    expect(h.gaps).toEqual([]);
    expect(h.isArmed()).toBe(true);
  });

  it("reports nothing once stopped, however long the machine is out", () => {
    const h = harness();
    h.detector.start();
    h.detector.stop();
    h.sleep(600_000);
    h.detector.check();
    expect(h.gaps).toEqual([]);
    expect(h.isArmed()).toBe(false);
  });
});

// --- Composing both into published state -------------------------------

type FakeGapDetector = SuspendGapDetector & {
  /** Report a gap the way a late timer tick would. */
  fire: (gapMs: number) => void;
  /** Arm a gap that `check()` will find — what an announced resume drains. */
  pendingGapMs: number | null;
  bind: (listener: (gapMs: number) => void) => void;
};

/** A detector the test fires by hand, standing in for a real missed tick. */
function fakeGapDetector(): FakeGapDetector {
  let onGap: ((gapMs: number) => void) | null = null;
  let lastGapMs: number | null = null;
  const detector: FakeGapDetector = {
    pendingGapMs: null,
    start: () => {},
    stop: () => {},
    getLastGapMs: () => lastGapMs,
    check: () => {
      if (detector.pendingGapMs === null) return;
      lastGapMs = detector.pendingGapMs;
      detector.pendingGapMs = null;
    },
    fire: (gapMs: number) => {
      lastGapMs = gapMs;
      onGap?.(gapMs);
    },
    bind: (listener) => {
      onGap = listener;
    },
  };
  return detector;
}

function monitorHarness(power: MachinePower = { onExternalPower: true }) {
  const events: MachinePowerEvent[] = [];
  const detector = fakeGapDetector();
  let clock = 5_000;
  let reading: MachinePower | null = power;
  const monitor = createMachinePowerMonitor({
    now: () => clock,
    readPower: async () => reading,
    createGapDetector: (onGap) => {
      detector.bind(onGap);
      return detector;
    },
  });
  monitor.subscribe((event) => events.push(event));
  return {
    monitor,
    events,
    detector,
    /** What the next `refreshPower()` reads back off the platform. */
    setPower(next: MachinePower | null): void {
      reading = next;
    },
    advance(ms: number): void {
      clock += ms;
    },
  };
}

describe("createMachinePowerMonitor", () => {
  it("starts awake and publishes the platform reading", async () => {
    const h = monitorHarness({ battery: { percent: 71, charging: false }, onExternalPower: false });
    await h.monitor.refreshPower();

    expect(h.monitor.getSleepState()).toBe("awake");
    expect(h.monitor.getPublication()).toEqual({
      power: { batteryPercent: 71, charging: false, onExternalPower: false },
      sleepState: "awake",
      sleepStateAt: expect.any(Number),
    });
  });

  it("publishes a battery-less machine without inventing a percentage", async () => {
    const h = monitorHarness({ onExternalPower: true });
    await h.monitor.refreshPower();

    expect(h.monitor.getPublication().power).toEqual({
      batteryPercent: null,
      charging: null,
      onExternalPower: true,
    });
  });

  it("marks the machine asleep on an announced suspend, before it goes dark", () => {
    const h = monitorHarness();
    h.monitor.noteAnnouncedSuspend();

    expect(h.monitor.getSleepState()).toBe("asleep");
    expect(h.events).toEqual([{ kind: "suspend", at: expect.any(Number), announced: true }]);
  });

  it("ignores a repeated suspend announcement", () => {
    const h = monitorHarness();
    h.monitor.noteAnnouncedSuspend();
    h.monitor.noteAnnouncedSuspend();

    expect(h.events.filter((event) => event.kind === "suspend")).toHaveLength(1);
  });

  it("wakes on an announced resume and carries the measured gap", () => {
    const h = monitorHarness();
    h.monitor.noteAnnouncedSuspend();
    h.detector.pendingGapMs = 240_000;
    h.advance(240_000);
    h.monitor.noteAnnouncedResume();

    expect(h.monitor.getSleepState()).toBe("awake");
    expect(h.monitor.getSuspendGapMs()).toBe(240_000);
    expect(h.events.at(-1)).toEqual({
      kind: "resume",
      at: expect.any(Number),
      gapMs: 240_000,
      announced: true,
    });
  });

  it("emits exactly one resume when the detector and the announcement agree", () => {
    const h = monitorHarness();
    h.monitor.noteAnnouncedSuspend();
    h.detector.pendingGapMs = 90_000;
    h.monitor.noteAnnouncedResume();

    expect(h.events.filter((event) => event.kind === "resume")).toHaveLength(1);
  });

  it("times a short announced sleep by its own announcement, not by an older gap", () => {
    // The detector records only gaps it MEASURED, and a 40-second nap never
    // clears the 60s threshold — so `getLastGapMs()` is still holding last
    // night's four-hour sleep. Reporting that would render "Resumed · paused
    // 4h" for a 40-second lid close and persist the wrong number into the
    // transcript forever.
    const h = monitorHarness();
    h.detector.fire(4 * 60 * 60_000);
    h.monitor.noteAnnouncedSuspend();
    h.advance(40_000);
    h.monitor.noteAnnouncedResume();

    expect(h.monitor.getSuspendGapMs()).toBe(40_000);
    expect(h.events.at(-1)).toMatchObject({ kind: "resume", gapMs: 40_000, announced: true });
  });

  it("falls back to the detector when the resume was announced but the suspend was not", () => {
    const h = monitorHarness();
    h.detector.pendingGapMs = 300_000;
    h.monitor.noteAnnouncedResume();

    expect(h.monitor.getSuspendGapMs()).toBe(300_000);
  });

  it("detects a sleep it was never told about from the heartbeat gap alone", () => {
    // The Linux and headless-brain path: no platform suspend hook exists, so
    // the missed tick is the only evidence there ever was.
    const h = monitorHarness();
    h.detector.fire(300_000);

    expect(h.monitor.getSleepState()).toBe("awake");
    expect(h.monitor.getSuspendGapMs()).toBe(300_000);
    expect(h.events.at(-1)).toEqual({
      kind: "resume",
      at: expect.any(Number),
      gapMs: 300_000,
      announced: false,
    });
  });

  it("re-anchors both stamps when a suspend is announced while still asleep", () => {
    // Reaching a second announced suspend without a resume in between means the
    // FIRST sleep's resume never arrived. The sleep starting now is the one
    // everything downstream must measure: left on the old stamp, the next
    // resume writes "paused 6h" into the transcript for a two-minute nap — the
    // exact lie the announcement stamp was added to prevent — and the state
    // keeps looking fresh to anything that age-bounds it.
    const h = monitorHarness();
    const initial = h.monitor.getSleepStateAt();
    h.advance(60_000);
    h.monitor.noteAnnouncedSuspend();
    const firstSuspendAt = h.monitor.getSleepStateAt();
    // The resume for that sleep is lost: the hop failed and the nap was too
    // short for the gap detector's 60s threshold to notice.
    h.advance(6 * 60 * 60_000);
    h.monitor.noteAnnouncedSuspend();
    const secondSuspendAt = h.monitor.getSleepStateAt();
    h.advance(120_000);
    h.monitor.noteAnnouncedResume();

    expect(firstSuspendAt).toBeGreaterThan(initial);
    expect(secondSuspendAt).toBeGreaterThan(firstSuspendAt);
    expect(h.monitor.getSuspendGapMs()).toBe(120_000);
    expect(h.events.at(-1)).toMatchObject({ kind: "resume", gapMs: 120_000 });
  });

  it("leaves sleepStateAt alone across an ordinary awake-to-awake refresh", async () => {
    // The poll runs every minute and usually finds a changed battery reading.
    // That is a power change, not a sleep transition, so the stamp must not
    // move: anything that age-bounds the published sleep state would otherwise
    // read every machine as freshly-known forever.
    const h = monitorHarness({ battery: { percent: 80, charging: true }, onExternalPower: true });
    await h.monitor.refreshPower();
    const initial = h.monitor.getSleepStateAt();

    h.advance(60_000);
    h.setPower({ battery: { percent: 61, charging: false }, onExternalPower: false });
    await h.monitor.refreshPower();

    expect(h.events.at(-1)).toMatchObject({ kind: "power-change" });
    expect(h.monitor.getSleepState()).toBe("awake");
    expect(h.monitor.getSleepStateAt()).toBe(initial);
  });

  it("ignores a duplicate resume announcement with nothing to wake from", () => {
    // The resume hop retries, and a retry after a timeout can be delivered
    // twice. The second delivery must not replay the last gap this process ever
    // measured as if it had just happened.
    const h = monitorHarness();
    h.monitor.noteAnnouncedSuspend();
    h.advance(45_000);
    h.monitor.noteAnnouncedResume();
    const afterFirst = h.events.length;
    h.advance(1_000);
    h.monitor.noteAnnouncedResume();

    expect(h.events).toHaveLength(afterFirst);
    expect(h.monitor.getSuspendGapMs()).toBe(45_000);
  });

  it("keeps the last known power when a read comes back unreadable", async () => {
    // `readMachinePower` answers null for a machine it could not read. Letting
    // that overwrite a real reading is how one `pmset` timeout republished a
    // laptop on battery as plugged in.
    let reading: MachinePower | null = { battery: { percent: 20, charging: false }, onExternalPower: false };
    const monitor = createMachinePowerMonitor({ readPower: async () => reading });
    await monitor.refreshPower();
    reading = null;
    await monitor.refreshPower();

    expect(monitor.getPower()).toEqual({
      battery: { percent: 20, charging: false },
      onExternalPower: false,
    });
    expect(monitor.getPublication().power).toMatchObject({ onExternalPower: false });
  });

  it("publishes no power at all when the machine was never readable", async () => {
    const monitor = createMachinePowerMonitor({ readPower: async () => null });
    await monitor.refreshPower();

    expect(monitor.getPower()).toBeNull();
    expect(monitor.getPublication().power).toBeNull();
  });

  it("keeps serving other subscribers when one throws", () => {
    const h = monitorHarness();
    const good = vi.fn();
    h.monitor.subscribe(() => {
      throw new Error("consumer blew up");
    });
    h.monitor.subscribe(good);
    h.monitor.noteAnnouncedSuspend();

    expect(good).toHaveBeenCalledTimes(1);
  });

  it("stops reporting once disposed", () => {
    const h = monitorHarness();
    h.monitor.dispose();
    h.monitor.noteAnnouncedSuspend();

    expect(h.events).toEqual([]);
  });
});

function fakeKeepAwakeChild() {
  return Object.assign(new EventEmitter(), {
    kill: vi.fn(() => true),
    unref: vi.fn(),
  });
}

describe("createBrainKeepAwakeService", () => {
  const children: ReturnType<typeof fakeKeepAwakeChild>[] = [];
  const services: Array<ReturnType<typeof createBrainKeepAwakeService>> = [];
  const temporaryDirectories: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    children.length = 0;
    spawnMock.mockReset();
    spawnMock.mockImplementation(() => {
      const child = fakeKeepAwakeChild();
      children.push(child);
      return child;
    });
  });

  afterEach(() => {
    for (const service of services.splice(0)) service.dispose();
    for (const directory of temporaryDirectories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
    spawnMock.mockReset();
    execFileOverride.current = null;
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  /** One poll interval of the real `start()` timer, with its async read settled. */
  const poll = () => vi.advanceTimersByTimeAsync(5_000);

  /** Starts the service the way the brain does; its first pass runs at once. */
  async function started(service: ReturnType<typeof createBrainKeepAwakeService>) {
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    return service;
  }

  function makeService(
    readActiveAgentWork: () => Promise<boolean | number>,
    options: { platform?: NodeJS.Platform; level?: "never" | "while-away" } = {},
  ) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "brain-keep-awake-test-"));
    temporaryDirectories.push(directory);
    const statePath = path.join(directory, "keep-awake.json");
    fs.writeFileSync(statePath, JSON.stringify({
      version: 1,
      preferences: { level: options.level ?? "while-away" },
      legacyMigrationComplete: true,
    }));
    const service = createBrainKeepAwakeService({
      statePath,
      platform: options.platform ?? "darwin",
      pollMs: 5_000,
      readActiveAgentWork,
    });
    services.push(service);
    return Object.assign(service, {
      savedLevel: () => JSON.parse(fs.readFileSync(statePath, "utf8")).preferences.level as string,
    });
  }

  type ExecDone = (error: Error | null, stdout: string, stderr: string) => void;

  /**
   * The Linux lock check runs through `execSystemText`, which picks its path from the real host:
   * on Windows it spawns off-thread (`offThreadSpawnEnabled`) and never reaches the mocked
   * `execFile`. Its own switch keeps the check on `execFile` on every host (setup.ts clears ADE_*).
   */
  const lockCheckOnExecFile = () => vi.stubEnv("ADE_DISABLE_OFF_THREAD_SPAWN", "1");

  it.each([
    { name: "keeps the choice when Linux grants the lock", failure: null, level: "while-away", reportsError: false },
    { name: "reports a refused Linux lock as soon as the choice is saved", failure: new Error("Access denied"), level: "never", reportsError: true },
  ])("$name", async ({ failure, level, reportsError }) => {
    lockCheckOnExecFile();
    execFileOverride.current = (_file, _args, _options, done: ExecDone) => done(failure, "", "");
    const service = makeService(async () => false, { platform: "linux", level: "never" });

    const snapshot = await service.setLevel("while-away");

    expect(snapshot.preferences.level).toBe(level);
    expect(service.savedLevel()).toBe(level);
    expect(Boolean(snapshot.levelError)).toBe(reportsError);
  });

  it("does not let a slow Linux lock check overwrite a newer choice", async () => {
    const checks: ExecDone[] = [];
    lockCheckOnExecFile();
    execFileOverride.current = (_file, _args, _options, done: ExecDone) => checks.push(done);
    const service = makeService(async () => false, { platform: "linux", level: "never" });

    const enabling = service.setLevel("while-away");
    expect(checks).toHaveLength(1);
    await service.setLevel("never");
    checks[0]!(null, "", "");
    const snapshot = await enabling;

    expect(snapshot.preferences.level).toBe("never");
    expect(service.savedLevel()).toBe("never");
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("holds one caffeinate child through repeated active polls, releases it when idle, and starts again with work", async () => {
    let active = true;
    await started(makeService(async () => active));
    await poll();
    await poll();

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock).toHaveBeenNthCalledWith(
      1,
      "/usr/bin/caffeinate",
      ["-i", "-w", String(process.pid)],
      expect.objectContaining({ stdio: "ignore", windowsHide: true }),
    );
    expect(children).toHaveLength(1);

    active = false;
    await poll();
    expect(children[0]?.kill).toHaveBeenCalledTimes(1);

    active = true;
    await poll();
    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(children[1]).not.toBe(children[0]);
  });

  it("stops a held child for Never, skips later polls, and releases another held child on dispose", async () => {
    const neverService = await started(makeService(async () => true));
    const neverChild = children[0];
    const snapshot = await neverService.setLevel("never");

    expect(snapshot.preferences.level).toBe("never");
    expect(neverChild?.kill).toHaveBeenCalledTimes(1);
    await poll();
    await poll();
    expect(spawnMock).toHaveBeenCalledTimes(1);

    const disposeService = await started(makeService(async () => true));
    const disposeChild = children[1];
    expect(spawnMock).toHaveBeenCalledTimes(2);
    disposeService.dispose();
    expect(disposeChild?.kill).toHaveBeenCalledTimes(1);
  });

  it("keeps the lock through brief activity read failures, then releases on the third and resets after success", async () => {
    let failRead = false;
    await started(makeService(() => failRead
      ? Promise.reject(new Error("activity source unavailable"))
      : Promise.resolve(true)));
    const child = children[0];

    failRead = true;
    await poll();
    await poll();
    expect(child?.kill).not.toHaveBeenCalled();

    failRead = false;
    await poll();
    expect(child?.kill).not.toHaveBeenCalled();

    failRead = true;
    await poll();
    await poll();
    expect(child?.kill).not.toHaveBeenCalled();
    await poll();
    expect(child?.kill).toHaveBeenCalledTimes(1);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });
});

describe("what another client's call counts as on a cloud computer", () => {
  it.each([
    ["a desktop watches a screen", "work_tools", "noteWatching", "work"],
    ["a phone or the web watches a screen", "workTools", "noteWatching", "work"],
    ["a phone polls the tools", "workTools", "getLaneState", null],
  ])("%s", (_name, domain, action, kind) => {
    expect(cloudRemoteUseKind(domain, action, {})).toBe(kind);
  });
});

describe("cloud keep awake", () => {
  // the provider sleeps a machine after its idle timer; the brain keeps it awake
  // only by reaching the machine's own wake URL. A missed ping while work runs
  // freezes that work; a ping for the wrong machine keeps another one billing.
  it("pings this machine's wake URL while work runs or another machine just did work here, never a copied disk's, and counts an unreadable state as busy", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-keepawake-"));
    const paths = cloudKeepAwakePaths(home);
    fs.mkdirSync(paths.dir, { recursive: true });
    const writeWake = (instanceId: string) =>
      fs.writeFileSync(paths.wakeUrl, JSON.stringify({ instanceId, url: "https://wake-abc.agent37.app" }));
    const pinged: string[] = [];
    let busy: boolean | "throws" = true;
    let clock = 1_000_000;
    const keepAwake = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: "thisbox001" },
      adeHome: home,
      intervalMs: 60_000,
      now: () => clock,
      readBusy: async () => {
        if (busy === "throws") throw new Error("activity read failed");
        return { busy, reasons: busy ? ["chat"] : [] };
      },
      fetch: async (url) => {
        pinged.push(url);
        return { status: 502 };
      },
    });
    try {
      writeWake("sourcebox1"); // the disk was forked from another machine
      await keepAwake.tick();
      expect(pinged).toEqual([]);

      writeWake("thisbox001");
      await keepAwake.tick();
      expect(pinged).toEqual(["https://wake-abc.agent37.app"]);
      expect(JSON.parse(fs.readFileSync(paths.state, "utf8"))).toMatchObject({ v: 1, busy: true, hasWakeUrl: true });

      busy = false;
      await keepAwake.tick();
      expect(pinged).toHaveLength(1);

      // A command another machine ran here keeps it awake until the next
      // ping, and only that long: an idle box still sleeps.
      await keepAwake.noteUse();
      await keepAwake.tick();
      expect(pinged).toHaveLength(2);
      clock += 61_000;
      await keepAwake.tick();
      expect(pinged).toHaveLength(2);

      // No ping for a while: work near the sleep timer pings at once, not at the next tick.
      await keepAwake.noteUse();
      expect(pinged).toHaveLength(3);
      await keepAwake.tick();
      expect(pinged).toHaveLength(3);

      busy = "throws";
      await keepAwake.tick();
      expect(pinged).toHaveLength(4);
    } finally {
      keepAwake.dispose();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  // The status menu says when an idle computer sleeps; it must be the check
  // that really asks. The server sleeps the machine while that ask is still
  // open, so its answer is lost and times out after the wake: that is a sleep
  // that worked, not a failed one (a failure would read as a billing leak).
  it("reports the check that asks to sleep, and tells an ask cut off by the sleep from a failed one", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-idle-sleep-"));
    const minute = 60_000;
    let clock = 1_000_000;
    const facts: Array<{ sleepsAt: number | null; awakeSince: number }> = [];
    const askedAt: number[] = [];
    const logged: string[] = [];
    const keepAwake = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: "thisbox001" },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => ({ busy: false, reasons: [] }),
      onIdleFacts: (idle) => facts.push(idle),
      requestIdleSleep: async () => {
        askedAt.push(clock);
        if (askedAt.length === 1) {
          // The machine sleeps half an hour under the open ask, then the ask times out.
          clock += 30 * minute;
          throw new Error("The operation was aborted due to timeout");
        }
        throw new Error("502 Bad Gateway");
      },
      logger: { info: (event) => logged.push(event), warn: (event) => logged.push(event) },
    });
    const tickUntilAsked = async (asks: number) => {
      for (let i = 0; i < 10 && askedAt.length < asks; i += 1) {
        await keepAwake.tick();
        if (askedAt.length < asks) clock += minute;
      }
    };
    try {
      await keepAwake.tick();
      const firstPromise = facts.at(-1)?.sleepsAt;
      clock += minute;
      await tickUntilAsked(1);
      expect(askedAt).toEqual([firstPromise]);
      expect(logged).toContain("cloud.idle_sleep_answer_lost_to_sleep");
      expect(logged).not.toContain("cloud.idle_sleep_failed");

      // Woken: a fresh stretch awake, and a fresh three minutes.
      await keepAwake.tick();
      const woke = facts.at(-1);
      expect(woke?.awakeSince).toBe(clock);
      clock += minute;
      await tickUntilAsked(2);
      expect(askedAt[1]).toBe(woke?.sleepsAt);
      expect(askedAt[1]! - askedAt[0]!).toBeGreaterThan(30 * minute);
      // This ask failed while the machine stayed up: a real failure.
      expect(logged.filter((event) => event === "cloud.idle_sleep_failed")).toHaveLength(1);
    } finally {
      keepAwake.dispose();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  // Typing from any client keeps an awake computer up, so it never sleeps
  // under someone writing a reply; a client that never stops sending typing
  // (a stuck key, a bug) must not bill the account all day.
  it("sleeps three minutes after the last keystroke, stops counting typing 20 minutes after the last real work, and never reports typing as work", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-typing-"));
    const minute = 60_000;
    let clock = 1_000_000;
    let turnRunning = true;
    const askedAt: number[] = [];
    // The last work each rest reports to the server's idle cleanup.
    const reportedWorkAt: Array<number | null> = [];
    const keepAwake = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: "thisbox001" },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => ({ busy: turnRunning, reasons: turnRunning ? ["chat"] : [] }),
      requestIdleSleep: async () => {
        askedAt.push(clock);
      },
      reportUse: async (lastWorkAt) => {
        reportedWorkAt.push(lastWorkAt);
      },
    });
    try {
      // A turn ran and ended: real work at `workEnded`.
      await keepAwake.tick();
      const workEnded = clock;
      turnRunning = false;

      // Typing a reply for 10 minutes: never asked to sleep.
      for (let i = 0; i < 10; i += 1) {
        clock += minute;
        expect(keepAwake.noteTyping()).toBe(true);
        await keepAwake.tick();
      }
      expect(askedAt).toEqual([]);

      // Stops typing (walked away with the chat open): asked to sleep three to
      // four minutes later (the first idle check still counts the last use).
      const lastKey = clock;
      for (let i = 0; i < 6 && askedAt.length === 0; i += 1) {
        clock += minute;
        await keepAwake.tick();
      }
      expect(askedAt).toHaveLength(1);
      expect(askedAt[0]).toBeGreaterThanOrEqual(lastKey + 3 * minute);
      expect(askedAt[0]).toBeLessThanOrEqual(lastKey + 4 * minute);

      // A send wakes it again: real work restarts the guard.
      turnRunning = true;
      clock += 30 * minute;
      await keepAwake.tick();
      const sentAt = clock;
      turnRunning = false;

      // Typing that never stops counts only until 20 minutes after that work.
      for (let i = 0; i < 30 && askedAt.length === 1; i += 1) {
        clock += minute;
        keepAwake.noteTyping();
        await keepAwake.tick();
      }
      expect(keepAwake.noteTyping()).toBe(false);
      expect(askedAt).toHaveLength(2);
      expect(askedAt[1]).toBeGreaterThan(sentAt + 20 * minute);
      expect(askedAt[1]).toBeLessThanOrEqual(sentAt + 25 * minute);
      // Each rest reports the turn that ran, not the typing after it.
      expect(reportedWorkAt).toEqual([workEnded, sentAt]);
    } finally {
      keepAwake.dispose();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  // The server wakes a sleeping computer only for a timer it holds: a check
  // that sleeps before it sends a timer it just found runs hours late.
  it("sends a timer found during the rest save before it sleeps", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-timed-wake-"));
    const paths = cloudKeepAwakePaths(home);
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.wakeUrl, JSON.stringify({ instanceId: "thisbox001", url: "https://wake-abc.agent37.app" }));
    const minute = 60_000;
    let clock = 1_000_000;
    const projectTimer = clock + 60 * minute;
    const openedLateTimer = clock + 30 * minute;
    let nextWakeAt = projectTimer;
    const events: string[] = [];
    const keepAwake = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: "thisbox001" },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => ({ busy: false, reasons: [], nextWakeAt }),
      sendTimedWake: async (wake) => {
        events.push("at" in wake ? `wake ${wake.at}` : "clear");
      },
      // A project that was still opening is up by the end of the save, with an earlier timer.
      saveForRest: async () => {
        nextWakeAt = openedLateTimer;
        return null;
      },
      requestIdleSleep: async () => {
        events.push("sleep");
      },
    });
    try {
      // A check a minute: the third minute is the first idle long enough to sleep.
      for (let i = 0; i < 4; i += 1) {
        if (i > 0) clock += minute;
        await keepAwake.tick();
      }
      // Idle long enough, but the save found a timer the server doesn't hold yet.
      expect(events).toEqual([`wake ${projectTimer}`]);
      clock += minute;
      await keepAwake.tick();
      expect(events).toEqual([`wake ${projectTimer}`, `wake ${openedLateTimer}`, "sleep"]);
    } finally {
      keepAwake.dispose();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("cloud timed wakes and holds on a Mac and Linux", () => {
  // A DAEX Cloud Mac's timed wake starts a new Mac session four minutes early and
  // has no wake URL; a Linux computer's is its wake URL, two minutes early. A Mac
  // whose wake was never sent slept through its timers; one that stopped five
  // minutes before a timer started again at once for it.
  const minute = 60_000;
  const MAC = `mac${"a".repeat(32)}`;
  const LINUX = "thisbox001";
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-mac-wake-"));
  });
  afterEach(() => {
    liftCloudDeleteFreeze(Number.MAX_SAFE_INTEGER - 1);
    fs.rmSync(home, { recursive: true, force: true });
  });
  const writeWakeUrl = (instanceId: string) => {
    const paths = cloudKeepAwakePaths(home);
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.wakeUrl, JSON.stringify({ instanceId, url: "https://wake-abc.agent37.app" }));
  };

  it.each([
    ["a Mac: no URL, and a timer 5.5 minutes away keeps it up", MAC, false, true],
    ["Linux: its wake URL, and a timer 5.5 minutes away goes to the server", LINUX, true, false],
  ])("%s", async (_label, instanceId, linux, keptUp) => {
    if (linux) writeWakeUrl(instanceId);
    let clock = 1_000_000;
    const timer = clock + 5.5 * minute;
    let nextWakeAt: number | null = timer;
    const sent: CloudTimedWake[] = [];
    const keepAwake = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: instanceId },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => ({ busy: false, reasons: [], nextWakeAt }),
      sendTimedWake: async (wake) => {
        sent.push(wake);
      },
      fetch: async () => ({ status: 502 }),
    });
    try {
      await keepAwake.tick();
      expect(sent).toEqual([linux ? { instanceId, url: "https://wake-abc.agent37.app", at: timer } : { instanceId, at: timer }]);
      const state = JSON.parse(fs.readFileSync(cloudKeepAwakePaths(home).state, "utf8")) as { reasons: string[] };
      expect(state.reasons.includes("schedule")).toBe(keptUp);
      // The timer fired: cleared once, not every check.
      nextWakeAt = null;
      clock += minute;
      await keepAwake.tick();
      clock += minute;
      await keepAwake.tick();
      expect(sent.slice(1)).toEqual([{ instanceId, clear: true }]);
    } finally {
      keepAwake.dispose();
    }
  });

  // A timer that stays past due (a send that keeps retrying, from any source)
  // must not keep a paid computer up for good; one just due still fires first.
  it("keeps the computer up for a timer just due, and lets it sleep past one stuck long overdue", async () => {
    let clock = 1_000_000;
    let nextWakeAt = clock - minute;
    const asked: number[] = [];
    const keepAwake = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: MAC },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => ({ busy: false, reasons: [], nextWakeAt }),
      requestIdleSleep: async () => {
        asked.push(clock);
      },
    });
    const reasons = () => (JSON.parse(fs.readFileSync(cloudKeepAwakePaths(home).state, "utf8")) as { reasons: string[] }).reasons;
    try {
      await keepAwake.tick();
      expect(reasons()).toContain("schedule");
      nextWakeAt = clock - CLOUD_OVERDUE_TIMER_IGNORE_MS - minute;
      for (let i = 0; i < 6 && asked.length === 0; i += 1) {
        clock += minute;
        await keepAwake.tick();
      }
      expect(reasons()).not.toContain("schedule");
      expect(asked).toHaveLength(1);
    } finally {
      keepAwake.dispose();
    }
  });

  // A Mac's stop ends its session and a chat's live approval card with it; a
  // Linux sleep keeps the card. An abandoned card must not keep a Mac up all night.
  it.each([
    ["a Mac waits 15 minutes for the person's answer, then stops", MAC, CLOUD_MAC_WAITING_ON_PERSON_GRACE_MS],
    ["Linux sleeps as usual: the card stays in memory", LINUX, 0],
  ])("%s", async (_label, instanceId, graceMs) => {
    let clock = 1_000_000;
    const startedAt = clock;
    const asked: number[] = [];
    const keepAwake = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: instanceId },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => ({ busy: false, reasons: [], waitingOnPerson: true }),
      requestIdleSleep: async () => {
        asked.push(clock);
      },
    });
    try {
      for (let i = 0; i < 30 && asked.length === 0; i += 1) {
        if (i > 0) clock += minute;
        await keepAwake.tick();
      }
      expect(asked).toHaveLength(1);
      expect(asked[0]! - startedAt).toBeGreaterThanOrEqual(graceMs + 3 * minute - 5_000);
      expect(asked[0]! - startedAt).toBeLessThanOrEqual(graceMs + 4 * minute);
    } finally {
      keepAwake.dispose();
    }
  });

  // PR watches the server can't watch: the computer's own wake goes with the
  // sleep, the server's lead added, unless a timer it holds comes sooner. A
  // failed send keeps it up for the next try: asleep with no wake, the watch
  // never reads its PR again.
  it("sends the rest wake before it sleeps, keeps a sooner timer, and does not sleep when the send fails", async () => {
    writeWakeUrl(LINUX);
    let clock = 1_000_000;
    let nextWakeAt: number | null = null;
    let failSend = false;
    const events: string[] = [];
    const keepAwake = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: LINUX },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => ({ busy: false, reasons: [], nextWakeAt }),
      sendTimedWake: async (wake) => {
        if (failSend) throw new Error("502");
        events.push("at" in wake ? `wake +${(wake.at - clock) / minute}m` : "clear");
      },
      restWakeAfterMs: async () => 3 * minute,
      requestIdleSleep: async () => {
        events.push("sleep");
      },
      fetch: async () => ({ status: 502 }),
    });
    const tickUntil = async (done: () => boolean) => {
      for (let i = 0; i < 10 && !done(); i += 1) {
        await keepAwake.tick();
        if (!done()) clock += minute;
      }
    };
    try {
      failSend = true;
      await tickUntil(() => events.length > 0 || clock > 1_000_000 + 4 * minute);
      expect(events).toEqual([]);
      failSend = false;
      await tickUntil(() => events.includes("sleep"));
      // The first check that reaches the server clears what it held; the rest
      // wake is three minutes after the rest, plus the server's two-minute lead.
      expect(events).toEqual(["clear", "wake +5m", "sleep"]);
      // The server said yes and the stop is still coming: a check under the
      // freeze leaves the rest wake booked, no clear over it.
      clock += minute;
      await keepAwake.tick();
      expect(events).toEqual(["clear", "wake +5m", "sleep"]);
      // It slept and woke (a gap ends the freeze): the check after that syncs again.
      clock += 10 * minute;
      await keepAwake.tick();
      clock += minute;
      await keepAwake.tick();
      expect(events).toEqual(["clear", "wake +5m", "sleep", "clear"]);
    } finally {
      keepAwake.dispose();
    }
    liftCloudDeleteFreeze(Number.MAX_SAFE_INTEGER - 1);
    // A timer the server holds that comes sooner stands.
    events.length = 0;
    clock = 2_000_000;
    nextWakeAt = clock + 4 * minute + 60 * minute;
    const sooner = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: LINUX },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => ({ busy: false, reasons: [], nextWakeAt }),
      sendTimedWake: async (wake) => {
        events.push("at" in wake ? `wake ${wake.at}` : "clear");
      },
      restWakeAfterMs: async () => 120 * minute,
      requestIdleSleep: async () => {
        events.push("sleep");
      },
      fetch: async () => ({ status: 502 }),
    });
    try {
      for (let i = 0; i < 6 && !events.includes("sleep"); i += 1) {
        if (i > 0) clock += minute;
        await sooner.tick();
      }
      expect(events).toEqual([`wake ${nextWakeAt}`, "sleep"]);
    } finally {
      sooner.dispose();
    }
  });
});

describe("cloud idle sleep freeze", () => {
  // From the computer's last save to its sleep, nothing may land that the
  // save does not hold: work before the freeze cancels the sleep, work after
  // it is refused. And the freeze must always end, or the computer refuses
  // every send while it stays up.
  const minute = 60_000;
  const LINUX = "thisbox001";
  const MAC = `mac${"a".repeat(32)}`;
  let home: string;
  /** Monotonic time that passed with no timer firing: the brain was paused or stalled. */
  let monotonicGap = 0;
  beforeEach(() => {
    // The monotonic clock (`performance.now`) moves with the timers; `sleepFor` moves only the wall clock,
    // `pauseFor` both clocks with no timer firing (the Linux provider's pause, or a stalled event loop).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "Date", "performance"] });
    monotonicGap = 0;
    const fakeNow = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => fakeNow() + monotonicGap);
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-idle-freeze-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    liftCloudDeleteFreeze(Number.MAX_SAFE_INTEGER - 1);
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** A computer idle since its start; `ask` answers its idle-sleep ask. */
  function idleComputer(options: {
    instanceId?: string;
    ask?: (signal?: AbortSignal) => Promise<void>;
    busyAtLastLook?: boolean;
    duringSave?: (keepAwake: ReturnType<typeof createCloudKeepAwake>) => void;
    duringLastLook?: (keepAwake: ReturnType<typeof createCloudKeepAwake>) => void;
    readSleepState?: () => Promise<"running" | "sleeping">;
    reportUse?: (lastWorkAt: number | null) => void;
  } = {}) {
    let clock = 1_000_000;
    const events: string[] = [];
    let looks = 0;
    const holds = () => cloudFreezeHolds("idle", clock);
    const keepAwake: ReturnType<typeof createCloudKeepAwake> = createCloudKeepAwake({
      env: { ADE_CLOUD_INSTANCE_ID: options.instanceId ?? LINUX },
      adeHome: home,
      intervalMs: minute,
      now: () => clock,
      readBusy: async () => {
        looks += 1;
        // The tick's own read, then the last look after the save.
        const lastLook = events.includes("save");
        if (lastLook) events.push(`look frozen=${holds()}`);
        if (lastLook) options.duringLastLook?.(keepAwake);
        return { busy: lastLook && options.busyAtLastLook === true, reasons: [] };
      },
      saveForRest: async () => {
        events.push(`save frozen=${holds()}`.replace(" frozen=false", ""));
        options.duringSave?.(keepAwake);
        return "report-1";
      },
      requestIdleSleep: async (_instanceId, extras) => {
        events.push(`ask frozen=${holds()}`);
        await (options.ask?.(extras?.signal) ?? Promise.resolve());
      },
      relayLink: {
        pause: (reason) => events.push(`relay pause ${reason} frozen=${holds()}`),
        resume: (reason) => events.push(`relay resume ${reason}`),
      },
      onWoke: () => events.push(`woke frozen=${holds()}`),
      ...(options.reportUse ? { reportUse: async (lastWorkAt: number | null) => options.reportUse!(lastWorkAt) } : {}),
      ...(options.readSleepState ? { readSleepState: async () => { events.push("server read"); return await options.readSleepState!(); } } : {}),
      logger: { info: (event) => events.push(event), warn: (event) => events.push(event) },
    });
    /** The minute checks until the idle wait is over and the ask (or the cancel) ran. */
    const reachIdleStep = async () => {
      for (let i = 0; i < 4; i += 1) {
        if (i > 0) clock += minute;
        await keepAwake.tick();
      }
    };
    /** Time passes awake: the clock and the timers together, in the watch's steps. */
    const passAwake = async (ms: number) => {
      for (let left = ms; left > 0; left -= 1_000) {
        clock += 1_000;
        await vi.advanceTimersByTimeAsync(1_000);
      }
    };
    return {
      keepAwake,
      events,
      holds,
      reachIdleStep,
      passAwake,
      sleepFor: (ms: number) => { clock += ms; },
      pauseFor: (ms: number) => { clock += ms; monotonicGap += ms; },
      now: () => clock,
      looks: () => looks,
      steps: () => events.filter((event) => !event.startsWith("cloud.")),
    };
  }

  it("freezes after the rest save, looks again, closes the relay link, then asks; refused work carries computer_sleeping", async () => {
    let refusalDuringAsk: ReturnType<typeof cloudFreezeRefusal> = null;
    const computer = idleComputer({
      ask: async () => {
        refusalDuringAsk = cloudFreezeRefusal(1_000_000 + 3 * minute);
      },
    });
    try {
      await computer.reachIdleStep();
      expect(computer.steps()).toEqual([
        "save",
        "look frozen=true",
        "relay pause idle_sleep frozen=true",
        "ask frozen=true",
      ]);
      expect(refusalDuringAsk).toEqual({ message: CLOUD_COMPUTER_SLEEPING_SENTENCE, code: CLOUD_COMPUTER_SLEEPING_CODE });
      // The yes came and the sleep is on its way: still frozen.
      expect(computer.holds()).toBe(true);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it.each([
    // No last look: the check right after is for the use that came, with no freeze.
    ["used during the save", { duringSave: (keepAwake: ReturnType<typeof createCloudKeepAwake>) => void keepAwake.noteUse() }, ["save", "look frozen=false"]],
    ["busy at the last look", { busyAtLastLook: true }, ["save", "look frozen=true"]],
  ])("work %s cancels the sleep: no ask, no relay pause, and the freeze lifted", async (_name, options, steps) => {
    const computer = idleComputer(options);
    try {
      await computer.reachIdleStep();
      expect(computer.steps()).toEqual(steps);
      expect(computer.holds()).toBe(false);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it("lets in someone's work that comes during the last look, before the ask: the freeze ends at once and the computer stays awake", async () => {
    let doorAfterUse: ReturnType<typeof cloudFreezeRefusal> | undefined;
    const computer = idleComputer({
      duringLastLook: (keepAwake) => {
        // The look itself only (the check after it reads again).
        if (doorAfterUse !== undefined) return;
        // A command arrives: its use is noted, then its door runs (`syncHostService.ts`, `cli.ts`).
        void keepAwake.noteUse();
        doorAfterUse = cloudFreezeRefusal(computer.now());
      },
    });
    try {
      await computer.reachIdleStep();
      expect(doorAfterUse).toBeNull();
      // No ask and no relay pause; the check right after is for the use, with no freeze.
      expect(computer.steps()).toEqual(["save", "look frozen=true", "look frozen=false"]);
      expect(computer.holds()).toBe(false);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it("keeps refusing work once the ask went out, even when its use is noted", async () => {
    let doorAfterUse: ReturnType<typeof cloudFreezeRefusal> | undefined;
    let keepAwakeRef: ReturnType<typeof createCloudKeepAwake> | null = null;
    const computer = idleComputer({
      ask: async () => {
        void keepAwakeRef?.noteUse();
        doorAfterUse = cloudFreezeRefusal(computer.now());
      },
    });
    keepAwakeRef = computer.keepAwake;
    try {
      await computer.reachIdleStep();
      expect(doorAfterUse).toEqual({ message: CLOUD_COMPUTER_SLEEPING_SENTENCE, code: CLOUD_COMPUTER_SLEEPING_CODE });
      expect(computer.holds()).toBe(true);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it("does not count work the door refuses after the ask as use: no follow-up check (no ping into the sleep), no work reported", async () => {
    const reported: Array<number | null> = [];
    let keepAwakeRef: ReturnType<typeof createCloudKeepAwake> | null = null;
    const computer = idleComputer({
      reportUse: (lastWorkAt) => reported.push(lastWorkAt),
      ask: async () => {
        // A keystroke from the phone, refused at the door, then the server says no.
        void keepAwakeRef?.noteUse();
        throw Object.assign(new Error("This computer just got work, so it stays awake for now."), { code: "computer_busy" });
      },
    });
    keepAwakeRef = computer.keepAwake;
    try {
      await computer.reachIdleStep();
      // The ask's check ran its last look once; nothing checked again for the refused keystroke.
      expect(computer.steps().filter((step) => step.startsWith("look"))).toEqual(["look frozen=true"]);
      // The next idle stretch reports no work since the brain started.
      for (let i = 0; i < 4; i += 1) {
        computer.sleepFor(0);
        await computer.passAwake(minute);
        await computer.keepAwake.tick();
      }
      expect(reported.length).toBeGreaterThan(1);
      expect(reported.every((lastWorkAt) => lastWorkAt == null)).toBe(true);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it("lifts the freeze at once when the server refuses the ask, opens the relay link and counts a wake", async () => {
    const computer = idleComputer({
      ask: async () => {
        throw Object.assign(new Error("This computer just got work, so it stays awake for now."), { code: "computer_busy" });
      },
    });
    try {
      await computer.reachIdleStep();
      expect(computer.steps().slice(-3)).toEqual(["ask frozen=true", "relay resume refused", "woke frozen=false"]);
      expect(computer.holds()).toBe(false);
      expect(computer.events).toContain("cloud.idle_sleep_failed");
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it.each([
    ["Linux, no server read", LINUX, undefined, 90_000],
    ["Linux, the server reads it running", LINUX, "running" as const, 90_000],
    ["a Mac, the server reads it running (a stop that failed)", MAC, "running" as const, 5 * minute],
  ])("%s: lifts the freeze at the limit, as a sleep that did not happen", async (_name, instanceId, state, limit) => {
    const computer = idleComputer({ instanceId, ...(state ? { readSleepState: async () => state } : {}) });
    try {
      await computer.reachIdleStep();
      await computer.passAwake(limit - 4_000);
      expect(computer.holds()).toBe(true);
      await computer.passAwake(6_000);
      expect(computer.holds()).toBe(false);
      expect(computer.events).toContain("cloud.idle_sleep_did_not_happen");
      expect(computer.steps().slice(-2)).toEqual(["relay resume did_not_sleep", "woke frozen=false"]);
      expect(computer.steps().filter((step) => step.startsWith("ask"))).toHaveLength(1);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it.each([
    ["Linux, its sleep still under way", LINUX, 90_000, async () => "sleeping" as const],
    ["a Mac, its stop under way (NoMac saves the drive)", MAC, 5 * minute, async () => "sleeping" as const],
    ["a Mac, the server read failed", MAC, 5 * minute, async (): Promise<"sleeping"> => { throw new Error("offline"); }],
  ])("%s: past the limit the freeze holds, door shut, and lifts only once the server reads it running", async (_name, instanceId, limit, firstState) => {
    let read: () => Promise<"running" | "sleeping"> = firstState;
    const computer = idleComputer({ instanceId, readSleepState: () => read() });
    try {
      await computer.reachIdleStep();
      // Long past the limit and the first wall-clock backstop: still shut.
      await computer.passAwake(limit + 5 * minute);
      expect(computer.holds()).toBe(true);
      expect(cloudFreezeRefusal(computer.now())?.code).toBe(CLOUD_COMPUTER_SLEEPING_CODE);
      expect(computer.steps().filter((step) => step === "server read").length).toBeGreaterThan(1);
      // The stop failed after all: the server reads it running again.
      read = async () => "running";
      await computer.passAwake(32_000);
      expect(computer.holds()).toBe(false);
      expect(computer.steps().slice(-2)).toEqual(["relay resume did_not_sleep", "woke frozen=false"]);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it.each([
    ["a wake 5 s after the sleep", 5_000, "wall"],
    ["a wake half an hour after it", 30 * minute, "wall"],
    // The Linux provider pauses the VM with both clocks counting (measured: 33.964 s wall = 33.964 s monotonic).
    ["a wake 34 s after a pause that both clocks counted", 34_000, "both"],
    ["a wake half an hour after a pause that both clocks counted", 30 * minute, "both"],
  ] as const)("lifts the freeze at %s within seconds of the wake, once the server reads it running, and counts the wake once", async (_name, asleepMs, clocks) => {
    let state: "running" | "sleeping" = "sleeping";
    const computer = idleComputer({ readSleepState: async () => state });
    try {
      await computer.reachIdleStep();
      await computer.passAwake(4_000);
      // Asleep: the timers stop; the wall clock moves on, and on the Linux provider the monotonic one too. Woken, they run.
      if (clocks === "both") computer.pauseFor(asleepMs);
      else computer.sleepFor(asleepMs);
      state = "running";
      // At most 10 s awake since the yes (a short sleep); a long one is asked about at once.
      await computer.passAwake(asleepMs > 2 * minute ? 2_000 : 8_000);
      expect(computer.holds()).toBe(false);
      expect(computer.steps().slice(-2)).toEqual(["relay resume woke", "woke frozen=false"]);
      await computer.keepAwake.tick();
      expect(computer.steps().filter((step) => step.startsWith("woke"))).toHaveLength(1);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it.each([
    ["a 10 s step of the wall clock with no sleep (a time correction)", 10_000, "wall"],
    // Past the minute check's own gap rule, which then defers to the watch.
    ["a 5 minute step of the wall clock with no sleep", 5 * minute, "wall"],
    // A late look with no sleep: one server read, never a lift.
    ["a 10 s stall of the event loop", 10_000, "both"],
  ] as const)("holds the freeze through %s: the server still reads the sleep coming", async (_name, stepMs, clocks) => {
    const computer = idleComputer({ readSleepState: async () => "sleeping" });
    try {
      await computer.reachIdleStep();
      await computer.passAwake(4_000);
      if (clocks === "both") computer.pauseFor(stepMs);
      else computer.sleepFor(stepMs);
      await computer.keepAwake.tick();
      // Past the 10 s settle after the yes: the server is asked.
      await computer.passAwake(8_000);
      expect(computer.steps()).toContain("server read");
      expect(computer.events).toContain("cloud.idle_sleep_clock_step");
      expect(computer.holds()).toBe(true);
      expect(computer.steps().some((step) => step.startsWith("relay resume"))).toBe(false);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it("holds the freeze through a step of the wall clock while the ask is still open, though the server still reads the computer running", async () => {
    let answer!: () => void;
    const computer = idleComputer({
      readSleepState: async () => "running",
      ask: () => new Promise<void>((resolve) => { answer = resolve; }),
    });
    try {
      void computer.reachIdleStep();
      await computer.passAwake(4_000);
      computer.sleepFor(10_000);
      await computer.passAwake(6_000);
      expect(computer.steps()).not.toContain("server read");
      expect(computer.holds()).toBe(true);
      answer();
    } finally {
      computer.keepAwake.dispose();
    }
  });

  // The server sleeps the computer before its yes arrives: the ask's connection
  // is dead and stays open until its 3-minute timeout. Waiting for it kept the
  // relay link closed (no live updates on any device) and the checks stopped
  // for minutes after every wake.
  // The ask that rejects as soon as it is let go (as `fetch` does on abort)
  // must read as left open, never as a failed sleep.
  it.each([
    ["a wake half an hour after the sleep (the wall clock ran ahead)", 30 * minute, "wall", 2_000, false],
    ["a wake half an hour after a pause that both clocks counted", 30 * minute, "both", 2_000, false],
    ["a wake 34 s after the sleep", 34_000, "wall", 26_000, false],
    ["a wake half an hour after the sleep, with an ask that rejects on abort", 30 * minute, "wall", 2_000, true],
  ] as const)("lifts the freeze at %s with the ask still open, once the server reads it running, and stops waiting on the ask", async (_name, asleepMs, clocks, liftWithinMs, rejectsOnAbort) => {
    let state: "running" | "sleeping" = "sleeping";
    const asks: Array<{ reject: (error: Error) => void; signal: AbortSignal | undefined }> = [];
    const computer = idleComputer({
      readSleepState: async () => state,
      // The first ask's answer is lost to the sleep; a later one is answered.
      ask: (signal) => (asks.length > 0 ? Promise.resolve() : new Promise<void>((_resolve, reject) => {
        asks.push({ reject, signal });
        if (rejectsOnAbort) signal?.addEventListener("abort", () => reject(new Error("This operation was aborted")));
      })),
    });
    try {
      const idleStep = computer.reachIdleStep();
      await computer.passAwake(4_000);
      if (clocks === "both") computer.pauseFor(asleepMs);
      else computer.sleepFor(asleepMs);
      state = "running";
      await computer.passAwake(liftWithinMs);
      expect(computer.holds()).toBe(false);
      expect(computer.steps().slice(-2)).toEqual(["relay resume woke", "woke frozen=false"]);
      // The check no longer waits on the dead ask: the next check runs.
      await idleStep;
      expect(computer.events).toContain("cloud.idle_sleep_ask_left_open");
      expect(computer.events).not.toContain("cloud.idle_sleep_failed");
      // The dead ask's request is cancelled, so its connection is not held for minutes.
      expect(asks[0]!.signal?.aborted).toBe(true);
      const looks = computer.looks();
      await computer.keepAwake.tick();
      expect(computer.looks()).toBe(looks + 1);
      // The dead ask times out later: no second wake, no failed sleep, no second resume.
      asks[0]!.reject(new Error("The operation was aborted due to timeout"));
      await computer.passAwake(1_000);
      expect(computer.steps().filter((step) => step.startsWith("woke"))).toHaveLength(1);
      expect(computer.steps().filter((step) => step.startsWith("relay resume"))).toHaveLength(1);
      expect(computer.events).not.toContain("cloud.idle_sleep_failed");
      // Idle again for three minutes: the next sleep is asked for as usual.
      for (let i = 0; i < 5 && computer.steps().filter((step) => step.startsWith("ask")).length < 2; i += 1) {
        await computer.passAwake(minute);
        await computer.keepAwake.tick();
      }
      expect(computer.steps().filter((step) => step.startsWith("ask"))).toEqual(["ask frozen=true", "ask frozen=true"]);
      expect(computer.holds()).toBe(true);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it("with the ask still open, asks the server again while it reads the wake as a sleep still coming", async () => {
    let state: "running" | "sleeping" = "sleeping";
    const computer = idleComputer({
      readSleepState: async () => state,
      ask: () => new Promise<void>(() => {}),
    });
    try {
      void computer.reachIdleStep();
      await computer.passAwake(4_000);
      computer.sleepFor(30 * minute);
      // The provider reads the wake late: the first read says the sleep is still coming.
      await computer.passAwake(4_000);
      expect(computer.steps().filter((step) => step === "server read")).toHaveLength(1);
      expect(computer.holds()).toBe(true);
      state = "running";
      await computer.passAwake(32_000);
      expect(computer.holds()).toBe(false);
      expect(computer.steps().slice(-2)).toEqual(["relay resume woke", "woke frozen=false"]);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it("on a Mac, never asks the server about a drift while the ask is open: its idle stop ends the brain", async () => {
    const computer = idleComputer({
      instanceId: MAC,
      readSleepState: async () => "running",
      ask: () => new Promise<void>(() => {}),
    });
    try {
      void computer.reachIdleStep();
      await computer.passAwake(4_000);
      computer.sleepFor(5 * minute);
      await computer.passAwake(40_000);
      expect(computer.steps()).not.toContain("server read");
      expect(computer.steps().some((step) => step.startsWith("relay resume"))).toBe(false);
      expect(computer.holds()).toBe(true);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it.each([
    ["a drift", "wall"],
    // A stall's time is not time awake: it does not count toward the settle.
    ["a stall of the event loop", "both"],
  ] as const)("does not ask the server about %s in the first seconds after the yes, while the provider may still read the computer running", async (_name, clocks) => {
    const computer = idleComputer({ readSleepState: async () => "running" });
    try {
      await computer.reachIdleStep();
      await computer.passAwake(2_000);
      if (clocks === "both") computer.pauseFor(15_000);
      else computer.sleepFor(5_000);
      await computer.passAwake(4_000);
      expect(computer.steps()).not.toContain("server read");
      expect(computer.holds()).toBe(true);
    } finally {
      computer.keepAwake.dispose();
    }
  });

  it("is never carried into a new brain: a fresh start is unfrozen", async () => {
    const computer = idleComputer();
    try {
      await computer.reachIdleStep();
      expect(computer.holds()).toBe(true);
      vi.resetModules();
      const restarted = await import("./cloudDeleteFreeze");
      expect(restarted.cloudFreezeHolds("idle", 1_000_000 + 3 * minute)).toBe(false);
      expect(restarted.cloudFreezeRefusal(1_000_000 + 3 * minute)).toBeNull();
    } finally {
      computer.keepAwake.dispose();
    }
  });
});

describe("cloud remote work hold", () => {
  // Work another machine sends counts as use when it comes, which keeps the
  // computer awake for minutes. A push with a slow hook outlasts that: without
  // a hold the computer sleeps in its middle. A hold per key typed in a
  // terminal would write a file per key, and a grow that took its own
  // request's hold for other work would refuse itself forever.
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds remote work awake only once it outlasts the wait, until it answers or fails", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-remote-hold-"));
    const hold: CloudWorkHolder = async (reason, ttlMs, run) => {
      const release = holdCloudBusy(home, reason, ttlMs);
      try {
        return await run();
      } finally {
        release();
      }
    };
    const remote = createCloudRemoteWorkHold({ hold: () => hold, holdAfterMs: 10_000 });
    vi.useFakeTimers();
    try {
      await expect(remote.run(async () => "typed")).resolves.toBe("typed");
      expect(fs.existsSync(path.join(cloudKeepAwakePaths(home).dir, "holds"))).toBe(false);

      const push = deferred<string>();
      const pushed = remote.run(() => push.promise);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(cloudBusyHolds(home)).toEqual([]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(cloudBusyHolds(home)).toEqual(["remote_action"]);
      push.resolve("pushed");
      await expect(pushed).resolves.toBe("pushed");
      expect(cloudBusyHolds(home)).toEqual([]);

      const failing = deferred<string>();
      const failed = expect(remote.run(() => failing.promise)).rejects.toThrow("hook failed");
      await vi.advanceTimersByTimeAsync(11_000);
      expect(cloudBusyHolds(home)).toEqual(["remote_action"]);
      failing.reject(new Error("hook failed"));
      await failed;
      expect(cloudBusyHolds(home)).toEqual([]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("counts remote work for a grow's restart from its first moment, except the request the grow is asked from", async () => {
    const remote = createCloudRemoteWorkHold({ hold: () => async (_reason, _ttlMs, run) => await run(), holdAfterMs: 10_000 });
    vi.useFakeTimers();
    // A push that just started, long before its hold file: an agent's grow (in no request) must wait.
    const push = deferred<void>();
    const pushed = remote.run(() => push.promise);
    expect(remote.otherRunning()).toBe(true);
    push.resolve();
    await pushed;
    expect(remote.otherRunning()).toBe(false);

    // An Android start that asks for a grow, before and after its wait: never blocked by itself.
    const androidStart = deferred<void>();
    const seen: boolean[] = [];
    const start = remote.run(async () => {
      seen.push(remote.otherRunning());
      await androidStart.promise;
      seen.push(remote.otherRunning());
    });
    await vi.advanceTimersByTimeAsync(11_000);
    androidStart.resolve();
    await start;
    expect(seen).toEqual([false, false]);

    // A setup a remote launch started in the background asks for a grow while a push runs:
    // the launch that started it already answered, so the push counts.
    const secondPush = deferred<void>();
    const setupAsks = deferred<void>();
    let setupCheck: Promise<boolean> | null = null;
    await remote.run(async () => {
      setupCheck = setupAsks.promise.then(() => remote.otherRunning());
    });
    const secondPushed = remote.run(() => secondPush.promise);
    setupAsks.resolve();
    await expect(setupCheck).resolves.toBe(true);
    secondPush.resolve();
    await secondPushed;
    expect(remote.otherRunning()).toBe(false);
  });
});

describe("cloud busy terminals", () => {
  // What a terminal runs decides whether a restart (a disk grow, an update) may cut it. ADE reopens its own agent
  // CLIs after a restart; a command, or an agent CLI someone started by hand, would be cut. An `ade` command that
  // waits on its own disk grow is named apart, so that grow doesn't wait on the terminal that asked for it.
  const now = 10_000_000;
  const terminal = (patch: Partial<CloudBusyTerminal>): CloudBusyTerminal => ({
    kind: "shell", state: "running", atPrompt: false, foreground: null, foregroundArgs: null, lastOutputAt: now - 1_000, lastInputAt: 0, ...patch,
  });
  it.each<[string, CloudBusyTerminal, string[]]>([
    ["a shell at its prompt: idle", terminal({ atPrompt: true }), []],
    ["a quiet command in a shell: a restart would cut it", terminal({ foreground: "sleep", foregroundArgs: ["sleep", "300"] }), ["terminal"]],
    ["ADE's own agent CLI at work: it continues after a restart", terminal({ kind: "agent_cli", foreground: "claude" }), ["agent_cli"]],
    ["an agent CLI started by hand in a shell: a restart would cut it", terminal({ foreground: "claude", foregroundArgs: ["claude"] }), ["shell_agent_cli"]],
    ["`ade cloud resize --free` waiting on its grow", terminal({ foreground: "node", foregroundArgs: ["node", "/home/ade/.ade/bin/cli.cjs", "cloud", "resize", "--free", "8", "--reason", "room"] }), ["disk_grow_command"]],
    ["`ade android start`, whose first boot grows the disk", terminal({ foreground: "ade", foregroundArgs: ["/usr/local/bin/ade", "android", "start", "--lane", "x"] }), ["disk_grow_command"]],
    ["`ade cloud resize --request`, which grows nothing itself: a command", terminal({ foreground: "node", foregroundArgs: ["node", "cli.cjs", "cloud", "resize", "--request", "--size", "large"] }), ["terminal"]],
    ["a command untouched for an hour: idle", terminal({ foreground: "sleep", foregroundArgs: ["sleep", "9999"], lastOutputAt: now - 61 * 60_000 }), []],
  ])("%s", (_label, busyTerminal, reasons) => {
    const decided = decideCloudBusy({ chats: [], terminals: [busyTerminal], setupRunning: false, holds: [] }, now);

    expect(decided.reasons).toEqual(reasons);
    expect(decided.busy).toBe(reasons.length > 0);
    expect(decided.waitingOnPerson).toBe(false);
  });

  // A chat waits on a terminal it watches (`daex terminal watch`): the computer
  // stays up for it, at a prompt or untouched for an hour, for the watch's own lifetime.
  it.each<[string, CloudBusyTerminal]>([
    ["at its prompt", terminal({ atPrompt: true })],
    ["quiet for an hour", terminal({ foreground: "sleep", foregroundArgs: ["sleep", "9999"], lastOutputAt: now - 61 * 60_000 })],
  ])("a watched terminal %s keeps the computer up", (_label, busyTerminal) => {
    expect(decideCloudBusy({ chats: [], terminals: [busyTerminal], watchedTerminals: 1, setupRunning: false, holds: [] }, now).reasons)
      .toEqual(["terminal_watch"]);
    expect(decideCloudBusy({ chats: [], terminals: [busyTerminal], watchedTerminals: 0, setupRunning: false, holds: [] }, now).busy)
      .toBe(false);
  });
});

describe("cloud disk grow for a lane setup", () => {
  const GB = 1024 ** 3;
  const ENOSPC = "Setup ran out of disk space (no space left on device). Last error: npm error nospc ENOSPC: no space left on device, write";
  /** The disk as statfs reads it: `free` of `total`, in GB. */
  const disk = (free: number, total: number) => ({ bsize: 4096, blocks: (total * GB) / 4096, bavail: (free * GB) / 4096 }) as fs.StatsFs;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Each run: the free space it started with, the lowest it read while it ran, what the disk read when setup said ENOSPC,
  // the disk's size, and whether the server grows it when asked (default) or refuses (the plan's disk).
  it.each([
    ["a disk with room left (a tool's own limit, not the disk)", [[3.5, 3, 3, 8]], [false]],
    ["a disk that really ran short", [[3.5, 0.2, 0.2, 8]], [true]],
    ["a disk that ran short, then read roomy again once the failed install cleaned up", [[3.5, 0.1, 3.4, 8]], [true]],
    ["a second fill that peaked no higher than the first (the disk didn't grow)", [[3.5, 0.2, 0.2, 8], [3.5, 0.3, 3.2, 8]], [true, false]],
    // Leaves its files behind on failure and frees them in the next run: each run adds about the same, and fills a bigger disk.
    ["an installer that doesn't clean up, filling 4 GB, then 8, then 12", [[3.5, 0.1, 0.1, 4], [4.1, 0.1, 0.1, 8], [4.1, 0.1, 0.1, 12]], [true, true, true]],
    // The plan's disk refused the grow; the person made room and pressed Retry: the same fill asks again.
    ["a grow the server refused, then a Retry that fills the same disk", [[3.5, 0.2, 0.2, 8, "refuses"], [3.5, 0.2, 0.2, 8]], [true, true]],
    // The rollback itself can't be written on the disk that just filled: it still holds for the Retry.
    ["a refused grow whose rollback couldn't be saved, then a Retry", [[3.5, 0.2, 0.2, 8, "refuses, disk full"], [3.5, 0.2, 0.2, 8]], [true, true]],
    // Taking a refused grow back keeps the grow before it: a later fill no higher than that one's peak doesn't grow.
    ["a grow, a refused grow, then a fill no higher than the first", [[3.5, 0.2, 0.2, 8], [4.1, 0.1, 0.1, 12, "refuses"], [3.5, 0.3, 0.3, 8]], [true, true, false]],
  ] as Array<[string, Array<[number, number, number, number, ("refuses" | "refuses, disk full" | undefined)?]>, boolean[]]>)("%s", async (_label, runs, grows) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-disk-grow-"));
    try {
      vi.useFakeTimers();
      // The reserve's 4 MB never reaches the test machine's disk.
      vi.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined);
      vi.spyOn(fs.promises, "writeFile").mockResolvedValue(undefined);
      const statfs = vi.spyOn(fs, "statfsSync");
      let diskGb = 0;
      let refuse: "refuses" | "refuses, disk full" | undefined;
      let historyDiskFull = false;
      const writeFileSync = fs.writeFileSync;
      vi.spyOn(fs, "writeFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (historyDiskFull && String(file).includes("setup-disk-grows")) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
        return (writeFileSync as (...args: unknown[]) => void)(file, ...rest);
      }) as typeof fs.writeFileSync);
      // The account server: this computer's size, and a grow it starts or refuses. Anything else answers empty.
      const server = new Proxy({
        getInstance: async () => ({ resources: { cpu: 2, memory: 4, disk: diskGb }, metadata: {} }),
        getAccount: async () => { throw new Error("no catalog here"); },
        resizeInstance: async () => {
          if (refuse) historyDiskFull = refuse === "refuses, disk full";
          if (refuse) throw new CloudProviderError("The plan's disk is full.", "disk_limit", 403, { reason: "account_limit" });
          return "updating";
        },
      } as Record<string, unknown>, { get: (target, key) => (key === "then" ? undefined : target[key as string] ?? (async () => ({}))) });
      const setup = createCloudDiskGrower({ instanceId: "i-1", client: async () => server as never, path: home, adeHome: home }).setupDisk(() => true);
      const answers: boolean[] = [];
      for (const [startFree, lowFree, fullFree, total, answerOfServer] of runs) {
        diskGb = total;
        refuse = answerOfServer;
        // The person freed disk before this run: writes land again.
        historyDiskFull = false;
        statfs.mockReturnValue(disk(startFree!, total!));
        setup.setupStarting({ launchId: "launch-1" });
        // The install runs: the disk reads its low point, then whatever it reads when setup says ENOSPC.
        statfs.mockReturnValue(disk(lowFree!, total!));
        vi.advanceTimersByTime(5_000);
        statfs.mockReturnValue(disk(fullFree!, total!));
        const answer = setup.diskFull({ launchId: "launch-1", error: ENOSPC });
        // The launch saved its mark: a grow the server started counts; a refused one doesn't.
        if (answer.grow) {
          const room = await setup.makeRoom({ launchId: "launch-1", laneId: "lane-1", signal: new AbortController().signal });
          // A Retry after a refusal really reaches the server and starts its grow.
          expect(room?.state).toBe(refuse ? "refused" : "growing");
        }
        setup.setupEnded({ launchId: "launch-1" });
        answers.push(answer.grow);
      }
      expect(answers).toEqual(grows);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("a setup that fills the disk after a restart waits on the grow an earlier boot asked for, never asking twice", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-disk-grow-"));
    const controller = new AbortController();
    try {
      vi.spyOn(fs, "statfsSync").mockReturnValue(disk(0.2, 4));
      // The last boot asked for 8 GB a minute ago; the disk still reads 4.
      fs.mkdirSync(path.dirname(cloudDiskGrowStatePath(home)), { recursive: true });
      fs.writeFileSync(cloudDiskGrowStatePath(home), JSON.stringify({ v: 1, state: "growing", toGb: 8, at: Date.now() - 60_000, instanceId: "i-1", fromBytes: 4 * GB }));
      const client = vi.fn(async () => null);
      const grower = createCloudDiskGrower({ instanceId: "i-1", client, path: home, adeHome: home });

      const room = await grower.makeRoomForSetup({ stillIdle: () => true, signal: controller.signal });

      expect(room).toMatchObject({ state: "growing", detail: expect.stringContaining("8 GB") });
      expect(client).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("cloud disk grow an agent or the Android emulator asks for", () => {
  const GB = 1024 ** 3;
  const disk = (free: number, total: number) => ({ bsize: 4096, blocks: (total * GB) / 4096, bavail: (free * GB) / 4096 }) as fs.StatsFs;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // An X-Large computer with an 8 GB disk and 2.7 GB free asks for 7.2 GB free: a 16 GB disk. No plan limits disk:
  // up to the size's disk maximum it grows with nothing to ask, however much the account's computers use.
  // The computer (memory GB, disk GB, free GB), the ask, and what grows: X-Large (4/16) holds 100 GB, Large (4/8) 50,
  // which a 4 GB start in 4 GB steps can't land on, so its last whole step is 48. Last: what the next boot (a new
  // grower on the same state file, as after the grow's restart) tells the chat: the size grown to, and the `--disk`
  // asked for when it stopped short of it, so its card can say why.
  it.each<[string, number, number, number, { needFreeBytes: number } | { toGb: number }, string, number[], RegExp | null, { toGb: number; askedToGb: number | null } | null]>([
    ["--free grows to the smallest step that frees what was asked, with nothing to ask", 16, 8, 2.7, { needFreeBytes: 7.2 * GB }, "grown", [16], null, { toGb: 16, askedToGb: null }],
    ["--disk at a maximum off the step ladder grows to its last whole step, and says why", 8, 4, 3.4, { toGb: 50 }, "grown", [48], /48 GB is the most this size's disk grows to/, { toGb: 48, askedToGb: 50 }],
    ["--disk at the maximum on a disk already at its last step grows nothing, and says so", 8, 48, 3, { toGb: 50 }, "limit", [], /already 48 GB, the most/, null],
    ["--disk past the maximum is refused", 8, 4, 3.4, { toGb: 60 }, "limit", [], /grows to 50 GB/, null],
  ])("%s", async (_label, memoryGb, diskGb, freeGb, want, state, grows, message, nextBoot) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-disk-fit-"));
    try {
      const statfs = vi.spyOn(fs, "statfsSync").mockReturnValue(disk(freeGb, diskGb));
      const resized: number[] = [];
      const client = {
        getInstance: async () => ({ id: "i-1", type: "vm", resources: { cpu: 4, memory: memoryGb, disk: diskGb }, metadata: {} }),
        getAccount: async () => ({
          plan: "paid",
          rules: "paid",
          planId: "plus",
          disk: { usedGb: 78, limitGb: null },
          catalog: cloudCatalogOf(null),
        }),
        resizeInstance: async (_id: string, resources: { disk?: number }) => {
          resized.push(resources.disk ?? 0);
          // The bigger disk lands (here without the restart that would end the brain).
          statfs.mockReturnValue(disk(10.5, resources.disk ?? diskGb));
          return "running";
        },
        patchMetadata: async () => undefined,
        setInstanceMetadata: async () => undefined,
      };
      const grower = createCloudDiskGrower({ instanceId: "i-1", client: async () => client as never, path: home, adeHome: home });

      const result = await grower.growToFit({ ...want, reason: "Windows test VM", origin: "agent", chat: { chatSessionId: "chat-1", projectRoot: null }, stillIdle: () => true });

      expect(result.state).toBe(state);
      expect(resized).toEqual(grows);
      if (message) expect(result.message).toMatch(message);
      const told = createCloudDiskGrower({ instanceId: "i-1", client: async () => client as never, path: home, adeHome: home }).afterRestart();
      expect(told ? { toGb: told.toGb, askedToGb: told.askedToGb } : null).toEqual(nextBoot);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("cloud setup upsize for a lane setup that ran out of memory", () => {
  const OUT_OF_MEMORY = "Setup used nearly all of this computer's memory (4 GB), so ADE stopped it before the computer had to restart. Use a bigger size, or make setup use less memory, then retry.";

  // How the launch's record reads its size choice, what the account server answers the ask (a move it starts, its
  // 409 `size_kept`, a refusal, a lost answer), whether that run's setup moved up, and whether the next run of the
  // same launch on the same Small may ask again.
  it.each<[string, "default" | "picked" | "unreadable", "starts" | "kept" | "out_of_hours" | "lost", "growing" | "refused", boolean]>([
    ["a move the server starts", "default", "starts", "growing", false],
    ["a lost answer (the move may have happened)", "default", "lost", "growing", false],
    ["a size the server keeps (picked for the launch)", "unreadable", "kept", "refused", true],
    ["a size the launch's record says was picked: never asked", "picked", "starts", "refused", true],
    ["a move refused for hours", "default", "out_of_hours", "refused", true],
  ])("%s", async (_label, choice, answer, state, asksAgain) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-upsize-"));
    try {
      const resizes: unknown[] = [];
      const server = {
        getInstance: async () => ({ resources: { cpu: 2, memory: 4, disk: 8 }, metadata: {} }),
        getAccount: async () => { throw new Error("no catalog here"); },
        resizeInstance: async (...args: unknown[]) => {
          resizes.push(args);
          if (answer === "kept") throw new CloudProviderError("Small was picked for this launch, so ADE didn't move it up.", "size_kept", 409, { reason: "picked" });
          if (answer === "out_of_hours") throw new CloudProviderError("You're out of hours.", "out_of_hours", 402);
          if (answer === "lost") throw new CloudProviderError("ADE Cloud did not answer in time. Try again.", "timeout", 0);
          return "updating";
        },
      };
      const readLaunch = async () => {
        if (choice === "unreadable") throw new Error("network down");
        return { request: { sizeChoice: choice } };
      };
      const upsizer = createCloudSetupUpsizer({ instanceId: "i-1", client: async () => server as never, adeHome: home, memTotalMb: () => 3_900, readLaunch });
      const setup = upsizer.setupMemory(() => true);
      const controller = new AbortController();

      expect(setup.outOfMemory({ launchId: "launch-1", error: OUT_OF_MEMORY })).toEqual({ upsize: true });
      const room = await setup.moreMemory({ launchId: "launch-1", laneId: "lane-1", signal: controller.signal });
      controller.abort();

      expect(room?.state).toBe(state);
      // The move asked for is Medium, for this launch, as the computer's own; a picked size is never asked to move.
      expect(resizes).toEqual(choice === "picked" ? [] : [["i-1", { cpu: 4, memory: 8 }, { computerIdle: true, origin: "auto", launchId: "launch-1" }]]);
      if (room?.state === "refused") expect(room.error).toMatch(/^Setup used nearly all of this computer's memory .*\. \S/);
      // A move that started counts (one step per launch); one that didn't is taken back, so a Retry asks again.
      expect(createCloudSetupUpsizer({ instanceId: "i-1", client: async () => server as never, adeHome: home, memTotalMb: () => 3_900 })
        .setupMemory(() => true).outOfMemory({ launchId: "launch-1", error: OUT_OF_MEMORY }).upsize).toBe(asksAgain);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("a computer already bigger than a Small never asks to move", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-upsize-"));
    try {
      const client = vi.fn(async () => null);
      const setup = createCloudSetupUpsizer({ instanceId: "i-1", client, adeHome: home, memTotalMb: () => 7_800 }).setupMemory(() => true);
      expect(setup.outOfMemory({ launchId: "launch-1", error: OUT_OF_MEMORY })).toEqual({ upsize: false, error: OUT_OF_MEMORY });
      expect(client).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

// A plan change, an automation end or a project delete removes an awake
// computer right after its prepare and save. Work that starts between the two
// is lost with the computer, so the prepare freezes new work, and the freeze
// must end whenever the server will keep the computer.
describe("cloud prepare-stop before a delete", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    liftCloudDeleteFreeze();
  });

  /** One project runtime; `busy` turns are still running when the prepare reads it. */
  function runtimeWith(args: { busy: () => number; onInterrupt?: () => void }) {
    return {
      agentChatService: {
        interruptRunningTurns: async (options?: { onStopping?: (sessionId: string) => void }) => {
          options?.onStopping?.("chat-1");
          args.onInterrupt?.();
          return 1;
        },
        listBusyFacts: () => Array.from({ length: args.busy() }, () => ({ waitingOnPerson: false, lastActivityAt: 0 })),
      },
      ptyService: { interruptAgentClis: () => 0 },
    } as never;
  }

  // The person's Sleep freezes the same way, so the lanes' backups it saves are all the computer's work when it rests.
  it.each<[string, { forDelete: boolean; forSleep?: boolean; busy: () => number; timeoutMs: number; saveEndsAfterFreeze?: boolean }, boolean]>([
    ["confirmed for a delete: frozen until the delete", { forDelete: true, busy: () => 0, timeoutMs: 40_000 }, true],
    // Work could start once the freeze ran out, so the backups saved before that aren't all its work.
    ["a Sleep whose rest save ends after its freeze ran out: not frozen", { forDelete: false, forSleep: true, busy: () => 0, timeoutMs: 40_000, saveEndsAfterFreeze: true }, false],
    ["a turn still runs at the deadline: the server keeps it, so no freeze", { forDelete: true, busy: () => 1, timeoutMs: 1_000 }, false],
    ["confirmed for the person's Sleep: frozen until it sleeps", { forDelete: false, forSleep: true, busy: () => 0, timeoutMs: 40_000 }, true],
    ["a Sleep whose turn still runs at the deadline: no freeze, so it rests not saved", { forDelete: false, forSleep: true, busy: () => 1, timeoutMs: 1_000 }, false],
    ["neither (the 0-hours stop): no freeze", { forDelete: false, busy: () => 0, timeoutMs: 40_000 }, false],
  ])("%s", async (_label, input, frozen) => {
    let refusedDuringPrepare: string | null = null;
    const result = await prepareCloudComputerToStop({
      runtimes: [runtimeWith({ busy: input.busy, onInterrupt: () => { refusedDuringPrepare = cloudDeleteFreezeRefusal(); } })],
      timeoutMs: input.timeoutMs,
      forDelete: input.forDelete,
      forSleep: input.forSleep,
      saveForRest: async () => {
        if (input.saveEndsAfterFreeze) {
          const late = Date.now() + input.timeoutMs + CLOUD_SLEEP_FREEZE_AFTER_PREPARE_MS + 1;
          vi.spyOn(Date, "now").mockReturnValue(late);
        }
        return { sessions: 0, git: 0 };
      },
    });
    const sentence = input.forDelete ? CLOUD_COMPUTER_REMOVING_SENTENCE : input.forSleep ? CLOUD_COMPUTER_SLEEPING_SENTENCE : null;

    expect(result.frozen).toBe(frozen);
    // From the start of the prepare, so nothing starts between the interrupts and the save.
    expect(refusedDuringPrepare).toBe(sentence);
    expect(cloudDeleteFreezeRefusal()).toBe(frozen ? sentence : null);
    // A computer the server never deletes takes work again on its own.
    expect(cloudDeleteFreezeRefusal(Date.now() + CLOUD_DELETE_FREEZE_MS + 1)).toBeNull();
    // The stopped chat's saved row reads Stopped while the computer rests.
    expect(cloudChatStoppedForRest("chat-1")).toBe(true);
  });

  it("a prepare that fails part way leaves nothing frozen", async () => {
    const broken = runtimeWith({ busy: () => { throw new Error("chat service gone"); } });

    await expect(prepareCloudComputerToStop({ runtimes: [broken], timeoutMs: 40_000, forDelete: true })).rejects.toThrow("chat service gone");

    expect(cloudDeleteFreezeRefusal()).toBeNull();
  });
});

describe("cloud push-work tally reasons", () => {
  // The free and the delete on the server name the cause from `reason`; a lane
  // with no reason gets "open the lane". Only GitHub's own refusal or silence,
  // or what looks like a secret in what it would push, earns one.
  // A lane's folder is a real repository: push-work reads what it would push.
  let root = "";
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, stdio: "pipe" }).toString();
  const repo = (name: string): string => {
    const work = path.join(root, name);
    git(root, "init", "-q", "--bare", `${name}.git`);
    git(root, "init", "-q", name);
    fs.writeFileSync(path.join(work, "README.md"), "hello\n");
    git(work, "add", "-A");
    git(work, "commit", "-qm", "base");
    git(work, "push", "-q", path.join(root, `${name}.git`), "HEAD:refs/heads/main");
    git(work, "fetch", "-q", path.join(root, `${name}.git`), "+refs/heads/*:refs/remotes/origin/*");
    return work;
  };
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-push-work-"));
    repo("clean");
    const { spawn } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    spawnMock.mockImplementation(spawn);
  });
  afterAll(() => {
    spawnMock.mockReset();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const lanes = (folder = "clean") => [
    { id: "main", name: "Primary", branchRef: "main", laneType: "primary", worktreePath: path.join(root, "clean") },
    { id: "lane-1", name: "Fix login", branchRef: "ade/fix-login", laneType: "worktree", worktreePath: path.join(root, folder) },
  ];
  const calls: string[] = [];
  const project = (fail: { fetch?: Error; commit?: Error; push?: Error }, folder?: string, secrets: Record<string, string> = {}) => async () =>
    ({
      laneService: {
        invalidateListCache() {},
        list: async () => lanes(folder),
        readUnsavedWork: async (id: string) => ({ dirty: id === "lane-1", unpushedCommits: 0 }),
      },
      gitService: {
        fetch: async () => { if (fail.fetch) throw fail.fetch; },
        stageAll: async () => {},
        commit: async () => { calls.push("commit"); if (fail.commit) throw fail.commit; },
        push: async () => { calls.push("push"); if (fail.push) throw fail.push; },
      },
      projectSecretService: { valuesForProcess: () => secrets },
    }) as never;

  it.each<[string, { fetch?: Error; commit?: Error; push?: Error }, string[]]>([
    [
      "GitHub says the repository is gone at the fetch",
      { fetch: new Error("remote: Repository not found.\nfatal: repository 'https://x-access-token:t@github.com/o/r.git/' not found") },
      ["main:failed:github_refused", "lane-1:failed:github_refused"],
    ],
    [
      "GitHub isn't reachable at the fetch",
      { fetch: new Error("fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com") },
      ["main:failed:github_unreachable", "lane-1:failed:github_unreachable"],
    ],
    [
      "GitHub answers but another remote refuses the fetch",
      {
        fetch: new Error([
          "Fetching origin",
          "From https://github.com/o/r",
          "   1a2b3c4..5d6e7f8  main       -> origin/main",
          "Fetching mirror",
          "fatal: unable to access 'https://gitlab.com/o/r.git/': The requested URL returned error: 403",
          "error: could not fetch mirror",
        ].join("\n")),
      },
      ["main:failed:-", "lane-1:failed:-"],
    ],
    [
      "ssh can't find another remote's host",
      { fetch: new Error("ssh: Could not resolve hostname git.example.com: nodename nor servname provided, or not known\nfatal: Could not read from remote repository.") },
      ["main:failed:-", "lane-1:failed:-"],
    ],
    [
      "GitHub refuses the push",
      { push: new Error("remote: Permission to o/r.git denied to bot.\nfatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403") },
      ["main:clean:-", "lane-1:failed:github_refused"],
    ],
    [
      "the commit hook times out on the computer",
      { commit: Object.assign(new Error("git commit timed out"), { name: "GitTimeoutError" }) },
      ["main:clean:-", "lane-1:failed:-"],
    ],
    [
      "GitHub rejects a push that is behind",
      { push: new Error(" ! [rejected] ade/fix-login -> ade/fix-login (fetch first)") },
      ["main:clean:-", "lane-1:failed:-"],
    ],
  ])("%s", async (_label, fail, expected) => {
    const tally = await pushCloudComputerWork({ projects: [project(fail)] });

    expect(tally.lanes.map((lane) => `${lane.laneId}:${lane.state}:${lane.reason ?? "-"}`)).toEqual(expected);
  });

  it("a lane whose changes hold one of the project's secrets is neither committed nor pushed, and its index is left as it was", async () => {
    const value = "value-of-a-project-secret";
    const work = repo("leaky");
    fs.writeFileSync(path.join(work, "config.ts"), `export const key = "${Buffer.from(value).toString("base64")}";\n`);
    git(work, "add", "-A");
    fs.writeFileSync(path.join(work, "notes.md"), "not staged\n");
    calls.length = 0;

    const tally = await pushCloudComputerWork({ projects: [project({}, "leaky", { API_KEY: value })] });

    expect(tally.lanes[1]).toMatchObject({ state: "failed", reason: "secret_found", secretFiles: ["config.ts"] });
    expect(calls).toEqual([]);
    expect(git(work, "diff", "--cached", "--name-only")).toBe("config.ts\n");
  });

  // What a push sends that its plain patch doesn't show. Tokens are built here, so no scanner flags this file.
  const token = `ghp_${"Q".repeat(36)}`;
  let caseNo = 0;
  const conflictedMerge = (work: string, resolution: string) => {
    fs.writeFileSync(path.join(work, "f.txt"), "a\nb\nc\n");
    git(work, "add", "-A");
    git(work, "commit", "-qm", "f");
    git(work, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(work, "checkout", "-qb", "side");
    fs.writeFileSync(path.join(work, "f.txt"), "a\nSIDE\nc\n");
    git(work, "commit", "-qam", "side");
    git(work, "checkout", "-q", "-");
    fs.writeFileSync(path.join(work, "f.txt"), "a\nMAIN\nc\n");
    git(work, "commit", "-qam", "main");
    try { git(work, "merge", "-q", "side"); } catch { /* the conflict is the point */ }
    fs.writeFileSync(path.join(work, "f.txt"), `a\n${resolution}\nc\n`);
  };
  it.each<[string, (work: string) => void, "uncommitted" | "lastCommit", string[]]>([
    ["a merge's own conflict resolution", (work) => {
      conflictedMerge(work, token);
      git(work, "commit", "-qam", "merge");
    }, "uncommitted", ["f.txt"]],
    ["a file renamed to a key file's name", (work) => git(work, "mv", "README.md", ".env.local"), "uncommitted", [".env.local"]],
    ["an empty key file", (work) => fs.writeFileSync(path.join(work, ".env.production"), ""), "uncommitted", [".env.production"]],
    ["a file a commit hook added, read after the commit", (work) => {
      fs.writeFileSync(path.join(work, ".git", "hooks", "pre-commit"), `#!/bin/sh\necho "${token}" > gen.txt\ngit add gen.txt\n`, { mode: 0o755 });
      fs.writeFileSync(path.join(work, "a.ts"), "export const a = 1;\n");
      git(work, "add", "-A");
      git(work, "commit", "-qm", "work");
    }, "lastCommit", ["gen.txt"]],
  ])("the push check finds %s", async (_name, arrange, what, files) => {
    const work = repo(`case-${(caseNo += 1)}`);
    arrange(work);

    const check = await checkPushForSecrets(work, [], what);

    expect(check.ok ? [] : "files" in check ? check.files : check.error).toEqual(files);
  });
});

// A DAEX Cloud Mac's drive care removes download caches when the drive runs
// low. What it must never remove is the contract: a repository, DAEX's data, a
// cache that is a link into either, or a cache its tool uses right now.
describe("cloud Mac drive care", () => {
  const LOW = { type: 0, bsize: 4096, blocks: 5_000_000, bfree: 250_000, bavail: 250_000, files: 0, ffree: 0 };
  const realStatfs = fs.statfsSync;
  let root: string;
  let drive: string;
  let home: string;
  let adeHome: string;
  /** The process list each `ps` read returns, in order; the last one repeats. */
  let psReads: string[];
  const put = (file: string, body = "x") => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  const link = (target: string, at: string) => {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at);
  };
  const plist = (workspace: string, lastUsed: Date) => `<?xml version="1.0"?><plist><dict><key>LastAccessedDate</key><date>${lastUsed.toISOString()}</date><key>WorkspacePath</key><string>${workspace}</string></dict></plist>`;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ade-mac-drive-care-")));
    drive = path.join(root, "drive");
    home = path.join(root, "home");
    adeHome = path.join(home, ".ade");
    const dd = path.join(drive, ".cache", "DerivedData", "ROOT");
    link(dd, path.join(home, "Library", "Developer", "Xcode", "DerivedData"));
    // The lane's repository, with an Xcode project built today and one whose project is gone.
    put(path.join(drive, "src", "app", "App.xcodeproj", "project.pbxproj"));
    put(path.join(drive, "src", "app", ".git", "objects", "ab", "cdef"));
    put(path.join(drive, "src", "app", "node_modules", "dep", "index.js"));
    put(path.join(drive, "src", "app", ".cache", "local.bin"));
    put(path.join(dd, "App-abc", "info.plist"), plist(path.join(drive, "src", "app", "App.xcodeproj"), new Date()));
    put(path.join(dd, "App-abc", "Build", "Products", "App.app"));
    put(path.join(dd, "App-abc", "Index.noindex", "DataStore", "v5"));
    put(path.join(dd, "App-abc", "SourcePackages", "checkouts", "pkg", ".git", "HEAD"));
    put(path.join(dd, "NoPlist-xyz", "SourcePackages", "checkouts", "pkg", ".git", "HEAD"));
    put(path.join(dd, "Gone-def", "info.plist"), plist(path.join(drive, "src", "gone", "Gone.xcodeproj"), new Date()));
    // A project whose path holds "&": Xcode's plist writes it "&amp;".
    put(path.join(drive, "src", "R&D", "Lab.xcodeproj", "project.pbxproj"));
    put(path.join(dd, "Lab-ghi", "info.plist"), plist(path.join(drive, "src", "R&amp;D", "Lab.xcodeproj"), new Date()));
    put(path.join(dd, "Lab-ghi", "Build", "Products", "Lab.app"));
    put(path.join(drive, ".cache", "DerivedData", "EARLIER", "Old-123", "Build", "x"));
    // DAEX's own data.
    put(path.join(drive, ".ade", "ade.db"));
    put(path.join(drive, ".daex", "home", ".claude", "settings.json"));
    // Caches: real ones, a named one NoMac keeps, links into the repository and into DAEX's data, one off the drive.
    put(path.join(drive, ".cache", "npm", "_cacache", "index-v5", "x"));
    link(path.join(drive, ".cache", "npm"), path.join(home, ".npm"));
    put(path.join(drive, ".cache", "CocoaPods", "Pods", "x"));
    put(path.join(drive, ".cache", "ms-playwright", "chromium", "x"));
    link(path.join(drive, "src", "app"), path.join(drive, ".cache", "Yarn"));
    link(path.join(drive, ".ade"), path.join(drive, ".cache", "swiftpm"));
    // A clone outside src (an agent made it) that a cache links to whole, a person's notes another links to,
    // and a clone inside the cache folder whose git folder a third links into.
    put(path.join(drive, "elsewhere", ".git", "HEAD"));
    put(path.join(drive, "elsewhere", "work.txt"));
    fs.rmSync(path.join(drive, ".cache", "Homebrew"), { recursive: true, force: true });
    link(path.join(drive, "elsewhere"), path.join(drive, ".cache", "Homebrew"));
    put(path.join(drive, "notes", "todo.txt"));
    link(path.join(drive, "notes"), path.join(drive, ".cache", "Carthage"));
    put(path.join(drive, ".cache", "clone", ".git", "objects", "12", "3456"));
    put(path.join(drive, ".cache", "clone", "work.txt"));
    link(path.join(drive, ".cache", "clone"), path.join(drive, ".cache", "pip"));
    link(path.join(drive, ".cache", "clone", ".git", "objects"), path.join(home, ".cargo", "registry", "cache"));
    put(path.join(home, "Library", "Caches", "Homebrew", "x"));
    psReads = [""];
    vi.spyOn(fs, "statfsSync").mockImplementation(((target: fs.PathLike, ...rest: unknown[]) => (
      path.resolve(String(target)) === drive ? LOW : (realStatfs as (...args: unknown[]) => unknown)(target, ...rest)
    )) as typeof fs.statfsSync);
    execFileOverride.current = (file: string, _args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => {
      if (file === "ps") callback(null, psReads.length > 1 ? psReads.shift()! : psReads[0]!);
      else callback(null, "");
      return new EventEmitter();
    };
  });
  afterEach(() => {
    execFileOverride.current = null;
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const care = () => createCloudMacDriveCare({ drive, home, adeHome, env: { PATH: "" }, now: () => Date.now() });

  it.each([
    ["the repository's project", "drive/src/app/App.xcodeproj/project.pbxproj"],
    ["the repository's git objects", "drive/src/app/.git/objects/ab/cdef"],
    ["the lane's node_modules", "drive/src/app/node_modules/dep/index.js"],
    ["a repository's own .cache", "drive/src/app/.cache/local.bin"],
    ["DAEX's database", "drive/.ade/ade.db"],
    ["a package checkout's git in the build data in use", "drive/.cache/DerivedData/ROOT/App-abc/SourcePackages/checkouts/pkg/.git/HEAD"],
    ["a package checkout's git in a project folder with no plist", "drive/.cache/DerivedData/ROOT/NoPlist-xyz/SourcePackages/checkouts/pkg/.git/HEAD"],
    ["DAEX's agent settings", "drive/.daex/home/.claude/settings.json"],
    ["a cache NoMac keeps that is not on the list", "drive/.cache/ms-playwright/chromium/x"],
    ["a cache off the drive", "home/Library/Caches/Homebrew/x"],
    ["a clone outside src that a cache links to", "drive/elsewhere/work.txt"],
    ["a person's folder that a cache links to", "drive/notes/todo.txt"],
    ["git objects inside a cache folder that a cache links into", "drive/.cache/clone/.git/objects/12/3456"],
    ["a clone inside the cache folder that a cache links to whole", "drive/.cache/clone/work.txt"],
  ])("a very low drive's care, stage B included, keeps %s", async (_name, kept) => {
    const before = fs.readFileSync(path.join(root, kept), "utf8");

    const report = await care().check([]);

    expect(report?.stage).toBe("B");
    expect(fs.readFileSync(path.join(root, kept), "utf8")).toBe(before);
  });

  // The build data of the projects in use goes only below 10% free (stage B); a project used today keeps it in stage A.
  it.each<[string, number, string, boolean]>([
    ["12% free keeps the build of a project used today", 600_000, "drive/.cache/DerivedData/ROOT/App-abc/Build/Products/App.app", true],
    ["12% free keeps the build of a project whose path holds &", 600_000, "drive/.cache/DerivedData/ROOT/Lab-ghi/Build/Products/Lab.app", true],
    ["5% free removes the build of a project used today", 250_000, "drive/.cache/DerivedData/ROOT/App-abc/Build/Products/App.app", false],
  ])("%s", async (_name, bavail, relative, kept) => {
    vi.mocked(fs.statfsSync).mockReturnValue({ ...LOW, bavail, bfree: bavail } as never);

    const report = await care().check([]);

    expect({ stage: report?.stage, kept: fs.existsSync(path.join(root, relative)) }).toEqual({ stage: kept ? "A" : "B", kept });
    expect(fs.existsSync(path.join(drive, "src", "app", "App.xcodeproj", "project.pbxproj"))).toBe(true);
  });

  it("a low drive's care removes the download caches and old Xcode data, and keeps a cache that links into the repository or DAEX's data", async () => {
    const report = await care().check([]);

    const exists = (relative: string) => fs.existsSync(path.join(root, relative));
    expect({
      goneProject: exists("drive/.cache/DerivedData/ROOT/Gone-def"),
      earlierSession: exists("drive/.cache/DerivedData/EARLIER"),
      index: exists("drive/.cache/DerivedData/ROOT/App-abc/Index.noindex"),
      npm: exists("drive/.cache/npm/_cacache"),
      cocoapods: exists("drive/.cache/CocoaPods/Pods"),
      cocoapodsFolder: exists("drive/.cache/CocoaPods"),
      linkedIntoRepo: exists("drive/.cache/Yarn/node_modules/dep/index.js"),
      linkedIntoAde: exists("drive/.cache/swiftpm/ade.db"),
      linkedIntoGit: exists("drive/.cache/clone/.git/objects/12/3456"),
      trashLeft: fs.readdirSync(path.join(drive, ".daex-drive-care-trash")).length,
    }).toEqual({
      goneProject: false, earlierSession: false, index: false, npm: false, cocoapods: false, cocoapodsFolder: true,
      linkedIntoRepo: true, linkedIntoAde: true, linkedIntoGit: true, trashLeft: 0,
    });
    expect(JSON.parse(fs.readFileSync(path.join(adeHome, "cloud", "mac-drive-care.json"), "utf8")).stage).toBe(report?.stage);
  });

  // The list is read before each cache: a build that starts after the first cache keeps the caches it uses.
  it.each<[string, string[], { index: boolean; npm: boolean }]>([
    ["nothing runs", [""], { index: false, npm: false }],
    ["xcodebuild runs", ["/usr/bin/xcodebuild -scheme App build"], { index: true, npm: false }],
    ["npm starts after the Xcode caches went", ["", "", "node /usr/local/lib/node_modules/npm/bin/npm-cli.js ci"], { index: false, npm: true }],
    // NoMac's job runner and agents carry tool names in their arguments: only what runs counts.
    ["a node process only names xcodebuild and npm", ["/usr/local/nomac/node/bin/node /usr/local/nomac/job.js bash -lc 'xcodebuild build && npm ci'"], { index: false, npm: false }],
  ])("a tool's caches wait while it runs: %s", async (_name, reads, kept) => {
    psReads = [...reads];

    const report = await care().check([]);

    expect({
      index: fs.existsSync(path.join(drive, ".cache", "DerivedData", "ROOT", "App-abc", "Index.noindex")),
      npm: fs.existsSync(path.join(drive, ".cache", "npm", "_cacache")),
    }).toEqual(kept);
    expect(report?.items.filter((item) => "skipped" in item).map((item) => item.id)).toEqual([
      ...(kept.index ? ["xcode_old_build_data", "xcode_index"] : []),
      ...(kept.npm ? ["npm"] : []),
      ...(kept.index ? ["xcode_build_data"] : []),
    ]);
  });

  // The process list again before each folder: a build that starts between two folders keeps the rest.
  it("a build that starts between two Xcode folders keeps the folders after it", async () => {
    psReads = ["", "/usr/bin/xcodebuild -scheme App build"];

    const report = await care().check([]);

    expect({
      earlier: fs.existsSync(path.join(drive, ".cache", "DerivedData", "EARLIER")),
      goneProject: fs.existsSync(path.join(drive, ".cache", "DerivedData", "ROOT", "Gone-def")),
    }).toEqual({ earlier: false, goneProject: true });
    expect(report?.items.find((item) => item.id === "xcode_old_build_data" && "skipped" in item)).toMatchObject({ skipped: "in_use", by: "xcodebuild" });
  });

  it("a trash that is a link is never followed", async () => {
    link(path.join(drive, "src"), path.join(drive, ".daex-drive-care-trash"));

    await care().check([]);

    expect(fs.existsSync(path.join(drive, "src", "app", "App.xcodeproj", "project.pbxproj"))).toBe(true);
    expect(fs.lstatSync(path.join(drive, ".daex-drive-care-trash")).isSymbolicLink()).toBe(false);
  });

  it("with no Xcode link, no DerivedData root counts as an earlier session's", async () => {
    fs.unlinkSync(path.join(home, "Library", "Developer", "Xcode", "DerivedData"));

    await care().check([]);

    expect({
      current: fs.existsSync(path.join(drive, ".cache", "DerivedData", "ROOT", "App-abc", "Build")),
      earlier: fs.existsSync(path.join(drive, ".cache", "DerivedData", "EARLIER")),
    }).toEqual({ current: true, earlier: true });
  });

  it("stage B cleans DAEX per-worktree ios-simulator DerivedData while keeping SourcePackages and repo sources", async () => {
    vi.mocked(fs.statfsSync).mockReturnValue({ ...LOW, bavail: 400_000, bfree: 400_000 } as never);
    const dd = path.join(drive, "src", "app", ".daex", "worktrees", "lane-1", ".daex", "cache", "ios-simulator", "DerivedData");
    put(path.join(dd, "Build", "Products", "App.app", "bin"));
    put(path.join(dd, "SourcePackages", "checkouts", "Pkg", "Package.swift"));

    const report = await care().check([]);

    expect(report?.stage).toBe("B");
    expect(fs.existsSync(path.join(dd, "Build"))).toBe(false);
    expect(fs.existsSync(path.join(dd, "SourcePackages", "checkouts", "Pkg", "Package.swift"))).toBe(true);
    expect(fs.existsSync(path.join(drive, "src", "app", "App.xcodeproj", "project.pbxproj"))).toBe(true);
  });

  it.each<[string, string[], boolean, { minutesAgo: number; held: boolean } | null]>([
    ["a drive with room", [], false, null],
    ["a setup in progress", ["setup"], false, null],
    ["a low drive", ["chat"], true, null],
    // The last run, from its report on the drive (a restart keeps it): an hour apart, or 10 minutes after one a running tool held.
    ["a low drive 11 minutes after a run that left nothing", ["chat"], false, { minutesAgo: 11, held: false }],
    ["a low drive 11 minutes after a run a running tool held", ["chat"], true, { minutesAgo: 11, held: true }],
    ["a low drive 9 minutes after a run a running tool held", ["chat"], false, { minutesAgo: 9, held: true }],
  ])("a check starts a run only on a low drive with no setup, when due: %s", async (name, reasons, runs, last) => {
    if (name === "a drive with room") vi.mocked(fs.statfsSync).mockReturnValue({ ...LOW, bavail: 4_000_000, bfree: 4_000_000 } as never);
    if (last) {
      fs.mkdirSync(path.join(adeHome, "cloud"), { recursive: true });
      fs.writeFileSync(path.join(adeHome, "cloud", "mac-drive-care.json"), JSON.stringify({
        v: 1, stage: "A", at: Date.now() - last.minutesAgo * 60_000, totalBytes: 1, freeBefore: 0, freeAfter: 0,
        items: last.held ? [{ id: "xcode_index", label: "Xcode index data", skipped: "in_use", by: "Xcode" }] : [],
      }));
    }

    const started = care().check(reasons);

    expect(started != null).toBe(runs);
    await started;
  });
});

describe("prWatchRestWakeAfterMs", () => {
  const running = [{ checksPending: true }];
  const quiet = [{ checksPending: false }];
  // A list that could not be read is unknown, not empty: the computer must not sleep unwatched.
  it.each([
    ["no watches", { watches: [], serverWatched: false, onMac: false }, null],
    ["the server watches them", { watches: running, serverWatched: true, onMac: false }, null],
    ["CI running", { watches: running, serverWatched: false, onMac: false }, CLOUD_PR_WATCH_REST_WAKE_PENDING_MS],
    ["no CI running", { watches: quiet, serverWatched: false, onMac: false }, CLOUD_PR_WATCH_REST_WAKE_MS],
    ["on a Mac", { watches: running, serverWatched: false, onMac: true }, CLOUD_MAC_PR_WATCH_REST_WAKE_MS],
    ["a failed read with nothing read", { watches: [], readFailed: true, serverWatched: false, onMac: false }, CLOUD_PR_WATCH_REST_WAKE_MS],
    ["a failed read on a Mac", { watches: [], readFailed: true, serverWatched: false, onMac: true }, CLOUD_MAC_PR_WATCH_REST_WAKE_MS],
  ])("%s", (_label, args, expected) => {
    expect(prWatchRestWakeAfterMs(args)).toBe(expected);
  });
});
