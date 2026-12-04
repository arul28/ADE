/**
 * `window.ade.androidEmulator` for the Vite-only preview (`browserMock.ts`).
 *
 * Six AVDs shaped like the owner's machines (plan §9), an SDK that is found,
 * and one lane device booted, so the Android pane renders without a brain.
 * `?mockAndroid=<scenario>` picks another state to look at:
 *
 * - `live` (default): the lane's AVD is booted and streams a drawn test screen.
 * - `picker`: the lane holds nothing.
 * - `setup`: no SDK.  `noaccel`: the SDK, no acceleration.
 * - `starting`, `off`, `crashed`, `unsupported`.
 * - `refused`: the start failed because the adb server refused the device (`ANDROID_ADB_UNAUTHORIZED`).
 * - `?mockAndroidExtras=1`: the lane also holds two extra devices (a running
 *   Pixel 10 Pro and a Galaxy Z Fold7 that is off); start, stop and promote work.
 *
 * P1 look (3D stage, brand grid):
 * - `?mockAndroidCatalog=<catalog id>` makes the lane's device that catalog
 *   device (`galaxy-s25`, `pixel-10-pro`, …), `?mockAndroidColor=<id>` its
 *   colour. With `?mockAndroid=starting` it boots on the model for 25 s.
 * - `?mockAndroidLandscape`: the stream starts turned to landscape.
 * - `?mockAndroidNoImage`: no system image, so the tiles ask for setup.
 * - `window.__adeMockAndroidRenders` keeps every render posted (titles and
 *   sizes); with `?mockAndroidRenders`, `__adeMockAndroidRenderUrls` keeps
 *   the data URLs too.
 *
 * The setup card's plan and install are in `browserMockAndroidSetup.ts`
 * (`?mockAndroidSetup=<case>`). A finished mock install makes the SDK whole.
 *
 * `?mockAndroidRemote` (in `browserMock.ts`) gives the Codex chat a work copy
 * on the Studio Mac that drives an emulator; `?mockAndroidRemote=none` has
 * that work copy hold no device yet.
 *
 * The live picture is real H.264: a canvas encoded with WebCodecs and served
 * through a `fetch` stand-in for one fake loopback address, in the same video
 * records the brain writes. A touch draws a dot where it landed (scaled from
 * device pixels), and `window.__adeMockAndroidTouches` keeps every touch, so
 * the pointer mapping can be checked by eye and by number.
 */

import { BRAND } from "../shared/brand";
import type {
  AndroidAvdListing,
  AndroidEmulatorEvent,
  AndroidEmulatorPreloadApi,
  AndroidEmulatorStatus,
  AndroidHardwareProfile,
  AndroidLaneDeviceStatus,
  AndroidSdkStatus,
  AndroidTouchEvent,
} from "../shared/types/androidEmulator";
import {
  VIDEO_RECORD_FLAG_KEYFRAME,
  VIDEO_RECORD_HEADER_BYTES,
  VIDEO_RECORD_MAGIC,
  VIDEO_RECORD_TYPE_ACCESS_UNIT,
  VIDEO_RECORD_TYPE_CONFIG,
} from "../shared/types/videoRecords";
import { createMockAndroidSetup } from "./browserMockAndroidSetup";
import { createMockAndroidTools } from "./browserMockAndroidTools";
import { createMockAndroidImages } from "./browserMockAndroidImages";
import { createMockAndroidPreferences } from "./browserMockAndroidPreferences";
import { androidCatalogColor, androidCatalogEntry, resolveAndroidCatalogProfile } from "../shared/androidDeviceCatalog";
import { mockDelay, mockParam } from "./browserMockAndroidUtil";

type Scenario = "live" | "picker" | "setup" | "noaccel" | "starting" | "off" | "crashed" | "refused" | "unsupported";

const MOCK_STREAM_PATH = "/android-mock-stream";
/** The fake loopback stream; `?mockIosLive` points the iOS mock at it too. */
export const MOCK_STREAM_URL = `http://127.0.0.1:9${MOCK_STREAM_PATH}`;
/** The same stream with a Mac's desktop drawn in it (`?mockMacScreen`). */
export const MOCK_MAC_STREAM_URL = `${MOCK_STREAM_URL}-mac`;
/** The video is the lane AVD's 1080×2400 at the brain's 1280 px long side, rounded to even. */
const VIDEO_WIDTH = 576;
const VIDEO_HEIGHT = 1280;
/** What `rotate` last set; the stream turns to it ~0.9 s later, as the brain's does. */
let mockOrientation: "portrait" | "landscape" = mockParam("mockAndroidLandscape") !== null ? "landscape" : "portrait";
const LCD = { width: 1080, height: 2400 };

/** `=two` adds a newer work copy on "MacBook Pro (97)" that holds no device. */
function remoteWorkCopyEmpty(laneId: string): boolean {
  const mode = mockParam("mockAndroidRemote");
  return mode === "none" || (mode === "two" && laneId === "remote-work-97aa");
}

function scenario(): Scenario {
  try {
    const value = new URLSearchParams(window.location.search).get("mockAndroid");
    const known: Scenario[] = ["live", "picker", "setup", "noaccel", "starting", "off", "crashed", "refused", "unsupported"];
    return known.includes(value as Scenario) ? (value as Scenario) : "live";
  } catch {
    return "live";
  }
}

const PROFILES: AndroidHardwareProfile[] = [
  { id: "medium_phone", name: "Medium Phone", origin: "sdk", screenInches: 6.4, widthPx: 1080, heightPx: 2400, density: 420, formFactor: "phone" },
  { id: "small_phone", name: "Small Phone", origin: "sdk", screenInches: 4.65, widthPx: 720, heightPx: 1280, density: 320, formFactor: "phone" },
  { id: "pixel_10", name: "Pixel 10", origin: "sdk", screenInches: 6.3, widthPx: 1080, heightPx: 2424, density: 420, formFactor: "phone" },
  { id: "pixel_10_pro_fold", name: "Pixel 10 Pro Fold", origin: "sdk", screenInches: 8.0, widthPx: 2076, heightPx: 2152, density: 390, formFactor: "foldable" },
  { id: "pixel_9", name: "Pixel 9", origin: "sdk", screenInches: 6.3, widthPx: 1080, heightPx: 2424, density: 420, formFactor: "phone" },
  { id: "pixel_9_pro", name: "Pixel 9 Pro", origin: "sdk", screenInches: 6.3, widthPx: 1280, heightPx: 2856, density: 480, formFactor: "phone" },
  { id: "pixel_8a", name: "Pixel 8a", origin: "sdk", screenInches: 6.1, widthPx: 1080, heightPx: 2400, density: 420, formFactor: "phone" },
  { id: "medium_tablet", name: "Medium Tablet", origin: "sdk", screenInches: 10.1, widthPx: 2560, heightPx: 1600, density: 320, formFactor: "tablet" },
  { id: "pixel_tablet", name: "Pixel Tablet", origin: "sdk", screenInches: 10.95, widthPx: 2560, heightPx: 1600, density: 320, formFactor: "tablet" },
  { id: "pixel_9_pro_fold", name: "Pixel 9 Pro Fold", origin: "sdk", screenInches: 8.0, widthPx: 2076, heightPx: 2152, density: 390, formFactor: "foldable" },
  { id: "resizable", name: "Resizable (Experimental)", origin: "sdk", screenInches: 6.0, widthPx: 1080, heightPx: 2340, density: 420, formFactor: "phone" },
  { id: "wearos_large_round", name: "Wear OS Large Round", origin: "sdk", screenInches: 1.43, widthPx: 466, heightPx: 466, density: 320, formFactor: "wear" },
  { id: "tv_1080p", name: "Television (1080p)", origin: "sdk", screenInches: 55, widthPx: 1920, heightPx: 1080, density: 320, formFactor: "tv" },
  { id: "automotive_1024p_landscape", name: "Automotive (1024p landscape)", origin: "sdk", screenInches: 8.4, widthPx: 1024, heightPx: 768, density: 160, formFactor: "automotive" },
];

const IMAGE = {
  packageId: "system-images;android-36;google_apis_playstore;arm64-v8a",
  apiLevel: 36,
  tag: "google_apis_playstore",
  abi: "arm64-v8a",
  path: "/Users/mock/Library/Android/sdk/system-images/android-36/google_apis_playstore/arm64-v8a",
};

/** Set by a finished mock install or "Use mine…": the SDK is then whole at this folder. */
let mockSdkRoot: string | null = null;

function sdkStatus(which: Scenario): AndroidSdkStatus {
  return mockSdkRoot ? wholeSdk(mockSdkRoot, which) : scenarioSdk(which);
}

function scenarioSdk(which: Scenario): AndroidSdkStatus {
  const found = which !== "setup";
  const root = found ? "/Users/mock/Library/Android/sdk" : null;
  return {
    found,
    root,
    source: found ? "default" : null,
    tools: [
      { id: "platform-tools", available: found, path: found ? `${root}/platform-tools/adb` : null, version: found ? "36.0.0" : null, detail: found ? null : "adb is part of the SDK's platform-tools." },
      { id: "emulator", available: found, path: found ? `${root}/emulator/emulator` : null, version: found ? "37.1.11" : null, detail: found ? null : "The Android emulator is not installed." },
      { id: "cmdline-tools", available: false, path: null, version: null, detail: `Android SDK Command-line Tools are not installed. ${BRAND.NAME} reads the hardware profiles from them (or from Android Studio); without either it can only use AVDs you already have.` },
      { id: "system-image", available: found, path: found ? IMAGE.path : null, version: found ? "API 36" : null, detail: found ? null : "No phone image for arm64-v8a is installed." },
    ],
    acceleration: which === "noaccel"
      ? { kind: "WHPX", usable: false, detail: "Windows Hypervisor Platform is off. Turn it on in Windows Features, then restart." }
      : { kind: "HVF", usable: true, detail: null },
    hostAbi: "arm64-v8a",
    avdHome: "/Users/mock/.android/avd",
    checkedAt: new Date().toISOString(),
  };
}

function wholeSdk(root: string, which: Scenario): AndroidSdkStatus {
  const base = scenarioSdk(which === "setup" ? "live" : which);
  const versions: Record<string, string> = { "platform-tools": "37.0.1", emulator: "37.2.13", "cmdline-tools": "23.0", "system-image": "API 37" };
  return {
    ...base,
    root,
    source: "setting",
    tools: base.tools.map((tool) => ({ ...tool, available: true, version: versions[tool.id] ?? tool.version, detail: null, path: tool.path?.replace("/Users/mock/Library/Android/sdk", root) ?? `${root}/${tool.id}` })),
  };
}

function avd(partial: Partial<AndroidAvdListing> & Pick<AndroidAvdListing, "name">): AndroidAvdListing {
  return {
    displayName: null,
    profileId: "medium_phone",
    apiLevel: 36,
    tag: "google_apis_playstore",
    abi: "arm64-v8a",
    lcdWidth: LCD.width,
    lcdHeight: LCD.height,
    density: 420,
    ramMb: 2_048,
    path: `/Users/mock/.android/avd/${partial.name}.avd`,
    sizeBytes: 2.1e9,
    adeCreated: false,
    running: null,
    heldByLaneId: null,
    madeForOtherLane: false,
    ...partial,
  };
}

/** A catalog device's AVD fields, as the brain writes them (`ade.catalogId`, `ade.color`, the profile's screen). */
function lookFor(catalogId: string | null, colorId: string | null): Partial<AndroidAvdListing> {
  const entry = androidCatalogEntry(catalogId);
  if (!entry) return {};
  const profile = resolveAndroidCatalogProfile(entry, PROFILES.map((item) => item.id));
  const known = PROFILES.find((item) => item.id === profile?.profileId);
  return {
    displayName: entry.name,
    profileId: profile?.profileId ?? entry.adeProfile?.id ?? entry.sdkProfileIds[0] ?? null,
    catalogId: entry.id,
    colorId: androidCatalogColor(entry, colorId).id,
    lcdWidth: known?.widthPx ?? entry.screen.widthPx,
    lcdHeight: known?.heightPx ?? entry.screen.heightPx,
    density: known?.density ?? entry.adeProfile?.density ?? 420,
  };
}

function runningOn(name: string, port: number, startedByAde: boolean) {
  return { avdName: name, serial: `emulator-${port}`, consolePort: port, adbPort: port + 1, grpcPort: 8554 + (port - 5554), pid: 40_000 + port, grpcTokenRequired: !startedByAde, startedByAde, booted: true };
}

export function createMockAndroidEmulator(): AndroidEmulatorPreloadApi {
  const which = scenario();
  const listeners = new Set<(event: AndroidEmulatorEvent) => void>();
  const emit = (event: AndroidEmulatorEvent) => {
    for (const listener of listeners) listener(event);
  };
  const touches: AndroidTouchEvent[] = [];
  (window as unknown as Record<string, unknown>).__adeMockAndroidTouches = touches;
  const typed: string[] = [];
  (window as unknown as Record<string, unknown>).__adeMockAndroidTyped = typed;
  const keys: string[] = [];
  const rotations: string[] = [];
  (window as unknown as Record<string, unknown>).__adeMockAndroidRotations = rotations;
  (window as unknown as Record<string, unknown>).__adeMockAndroidKeys = keys;

  /** The lane the pane asked about; the lane's device belongs to whichever lane that is. */
  let laneId: string | null = null;
  let laneAvd: string | null = which === "picker" ? null : "ade_lane_medium_phone";
  let laneState: AndroidLaneDeviceStatus["state"] = which === "picker" ? "none"
    : which === "starting" ? "starting"
      : which === "off" ? "off"
        : which === "crashed" || which === "refused" ? "crashed"
          : "booted";
  let streamRunning = false;
  /** The lane device's catalog look (P1): which catalog device, its colour and screen. */
  let laneLook: Partial<AndroidAvdListing> = lookFor(mockParam("mockAndroidCatalog"), mockParam("mockAndroidColor"));
  const renders: Array<{ title: string | null; bytes: number }> = [];
  (window as unknown as Record<string, unknown>).__adeMockAndroidRenders = renders;
  const renderUrls: string[] = [];
  (window as unknown as Record<string, unknown>).__adeMockAndroidRenderUrls = renderUrls;

  const otherAvds: AndroidAvdListing[] = [
    avd({ name: "versic_tablet", profileId: "pixel_tablet", apiLevel: 35, lcdWidth: 2560, lcdHeight: 1600, density: 320, heldByLaneId: "lane-b", running: runningOn("versic_tablet", 5554, false), sizeBytes: 6.4e9 }),
    avd({ name: "versic_fold", profileId: "pixel_9_pro_fold", lcdWidth: 2076, lcdHeight: 2152, density: 390, sizeBytes: 4.8e9 }),
    avd({ name: "vphone4", displayName: "Medium Phone API 36", sizeBytes: 3.2e9 }),
    avd({ name: "vphone3", profileId: "small_phone", apiLevel: 35, lcdWidth: 720, lcdHeight: 1280, density: 320, sizeBytes: 1.9e9 }),
    avd({ name: "ade_4b10d2e7_galaxy_s25", ...lookFor("galaxy-s25", "mint"), adeCreated: true, sizeBytes: 2.4e9 }),
    avd({ name: "ade_9f2c71ab_pixel_9", displayName: "ADE · fix-login", profileId: "pixel_9", lcdWidth: 1080, lcdHeight: 2424, adeCreated: true, madeForOtherLane: true, sizeBytes: 1.1e9 }),
  ];
  const laneAvdRecord = (): AndroidAvdListing | null => {
    if (!laneAvd) return null;
    const known = otherAvds.find((entry) => entry.name === laneAvd);
    if (known) return { ...known, heldByLaneId: laneId, running: laneState === "booted" ? runningOn(known.name, 5556, true) : null };
    return avd({
      name: laneAvd,
      displayName: "DAEX · android-emulator-suite",
      ...laneLook,
      adeCreated: true,
      heldByLaneId: laneId,
      running: laneState === "booted" ? runningOn(laneAvd, 5556, true) : null,
      sizeBytes: 2.6e9,
    });
  };
  /** "Keep running" on the mock lane's emulator; a stop ends it, as in the brain. */
  let keepRunning = false;
  /** `?mockAndroidExtras=1`: the lane's extra devices, each with its catalog look and power state. */
  type MockExtra = { name: string; look: Partial<AndroidAvdListing>; state: "off" | "booted" };
  let extras: MockExtra[] = mockParam("mockAndroidExtras") ? [
    { name: "ade_lane_pixel_10_pro", look: lookFor("pixel-10-pro", null), state: "booted" },
    { name: "ade_lane_galaxy_z_fold7", look: lookFor("galaxy-z-fold7", null), state: "off" },
  ] : [];
  const extraStatus = (extra: MockExtra, index: number) => {
    const record = avd({ name: extra.name, ...extra.look, adeCreated: true, heldByLaneId: laneId, running: extra.state === "booted" ? runningOn(extra.name, 5558 + index * 2, true) : null });
    return {
      device: {
        laneId: laneId ?? "lane",
        avdName: extra.name,
        origin: "created" as const,
        profileId: record.profileId,
        systemImage: IMAGE.packageId,
        createdAt: "2026-11-07T09:00:00.000Z",
        adeInstalledPackages: [],
        extra: true,
      },
      avd: record,
      state: extra.state,
      error: null,
      poweredOff: null,
    };
  };
  const findExtra = (device: string | null | undefined) => (device ? extras.find((extra) => extra.name === device || extra.look.displayName === device) ?? null : null);
  const laneStatus = (): AndroidLaneDeviceStatus => {
    const record = laneAvdRecord();
    return {
      ...(extras.length ? { extras: extras.map(extraStatus) } : {}),
      laneId: laneId ?? "lane",
      device: record ? {
        laneId: laneId ?? "lane",
        avdName: record.name,
        origin: record.adeCreated ? "created" : "attached",
        profileId: record.profileId,
        systemImage: IMAGE.packageId,
        createdAt: "2026-11-03T09:00:00.000Z",
        adeInstalledPackages: [],
      } : null,
      avd: record,
      state: record ? laneState : "none",
      error: laneState !== "crashed" ? null
        : which === "refused"
          ? { code: "ANDROID_ADB_UNAUTHORIZED", message: "adb refused Medium Phone: the adb server uses an older key.", logPath: "/Users/mock/.ade/android/logs/ade_lane_medium_phone.log" }
          : { code: "ANDROID_EMULATOR_EXITED", message: "The emulator exited during boot (exit code 1).", logPath: "/Users/mock/.ade/android/logs/ade_lane_medium_phone-2026-11-03.log" },
      keepRunning: record && laneState === "booted" ? keepRunning : null,
      idleStopMinutes: 20,
    };
  };
  /** `remote`: another machine answers (a pinned call), which can always run an emulator. */
  const status = (forLane: string | null | undefined, remote = false): AndroidEmulatorStatus => {
    const answer: Scenario = remote ? "live" : which;
    if (forLane?.startsWith("remote-work-") && remoteWorkCopyEmpty(forLane)) {
      return {
        platformSupported: true,
        unsupportedReason: null,
        sdk: sdkStatus("live"),
        lane: { laneId: forLane, device: null, avd: null, state: "none", error: null },
      };
    }
    if (forLane) laneId = forLane;
    return {
      platformSupported: answer !== "unsupported",
      unsupportedReason: answer === "unsupported" ? "This host is a 32-bit ARM Linux machine; the emulator needs x86_64 or arm64." : null,
      sdk: sdkStatus(answer),
      lane: forLane ? laneStatus() : null,
    };
  };
  const boot = (name: string) => {
    laneAvd = name;
    laneState = "starting";
    otherAvds.splice(0, otherAvds.length, ...otherAvds.filter((entry) => entry.name !== name));
    if (laneId) emit({ type: "android.device.state", laneId, state: "starting" });
    window.setTimeout(() => {
      laneState = "booted";
      if (laneId) emit({ type: "android.device.state", laneId, state: "booted" });
    }, mockParam("mockAndroidCatalog") !== null && which === "starting" ? 25_000 : 1_800);
  };
  const delay = <T,>(value: T, ms = 120) => mockDelay(value, ms);

  installMockStreamFetch(touches);

  const setup = createMockAndroidSetup({
    sdk: () => sdkStatus(which),
    status: () => status(laneId),
    emit,
    onInstalled: (root) => {
      mockSdkRoot = root;
    },
    onUseSdk: (root) => {
      mockSdkRoot = root;
    },
  });

  const tools = createMockAndroidTools({ fail: mockParam("mockAndroidTools") === "fail" });
  // P3: System images (on the setup card's install job) and "Run tests".
  const systemImages = createMockAndroidImages({
    setup,
    emit,
    avds: () => [...(laneAvdRecord() ? [laneAvdRecord()!] : []), ...otherAvds],
  });

  return {
    ...setup,
    ...tools,
    ...systemImages.api,
    // Settings › Android devices: each machine's preferences, in memory.
    ...createMockAndroidPreferences({ emit }),
    getStatus: async (args, pin) => delay(status(args?.laneId ?? null, pin?.kind === "remote"), 60),
    listDevices: async (args) => {
      if (args?.laneId) laneId = args.laneId;
      const lane = laneAvdRecord();
      const images = mockParam("mockAndroidNoImage") !== null ? [] : systemImages.installed();
      // Storage measures the folders: a slower answer, as on a real drive.
      return delay({ avds: [...(lane ? [lane] : []), ...otherAvds], profiles: PROFILES, images }, args?.measureSizes ? 700 : 140);
    },
    createDevice: async (args) => {
      laneId = args.laneId;
      laneLook = lookFor(args.catalogId ?? null, args.colorId ?? null);
      if (args.displayName) laneLook.displayName = args.displayName;
      const profile = laneLook.profileId ?? args.profileId;
      boot(`ade_${args.laneId.slice(0, 8)}_${String(profile).replace(/^ade_/u, "")}`);
      return delay(laneStatus(), 2_000);
    },
    attachDevice: async (args) => {
      laneId = args.laneId;
      boot(args.avdName);
      return delay(laneStatus(), 2_000);
    },
    start: async (args) => {
      laneId = args.laneId;
      const extra = findExtra(args.device);
      if (extra) {
        extra.state = "booted";
        return delay(laneStatus(), 1_200);
      }
      if (laneAvd) boot(laneAvd);
      return delay(laneStatus(), 2_000);
    },
    setKeepRunning: async (args) => {
      laneId = args.laneId;
      keepRunning = args.keepRunning;
      emit({ type: "android.device.state", laneId: args.laneId, state: laneState });
      return delay(laneStatus());
    },
    stop: async (args) => {
      laneId = args.laneId;
      const extra = findExtra(args.device);
      if (extra) {
        extra.state = "off";
        return delay(laneStatus());
      }
      keepRunning = false;
      laneState = "off";
      streamRunning = false;
      emit({ type: "android.device.state", laneId: args.laneId, state: "off" });
      return delay(laneStatus());
    },
    releaseDevice: async (args) => {
      laneId = args.laneId;
      // `device` names one of the lane's extras: only that one goes; the lane keeps its device.
      const extra = findExtra(args.device);
      if (extra) {
        extras = extras.filter((entry) => entry !== extra);
        emit({ type: "android.inventory.changed" });
        return delay({ released: true, deletedAvd: extra.name, extra: true });
      }
      const released = laneAvdRecord();
      if (released) otherAvds.unshift({ ...released, heldByLaneId: null, running: null });
      laneAvd = null;
      laneState = "none";
      emit({ type: "android.inventory.changed" });
      return delay({ released: Boolean(released), deletedAvd: null });
    },
    // `?mockAndroidExtras=1`: the extra and the lane's device swap places; else a promote of its own device answers with it.
    devicePromote: async (args) => {
      laneId = args.laneId;
      const extra = findExtra(args.device);
      if (extra) {
        const before = laneStatus();
        // The lane's old device, when it has one, takes the extra's place.
        const demoted: MockExtra | null = laneAvd ? { name: laneAvd, look: laneLook, state: laneState === "booted" ? "booted" : "off" } : null;
        extras = demoted ? extras.map((entry) => (entry === extra ? demoted : entry)) : extras.filter((entry) => entry !== extra);
        laneAvd = extra.name;
        laneLook = extra.look;
        laneState = extra.state === "booted" ? "booted" : "off";
        emit({ type: "android.device.state", laneId: args.laneId, state: laneState });
        emit({ type: "android.inventory.changed" });
        const lane = laneStatus();
        return delay({ device: lane.device!, previous: before.device, previousKeptAs: demoted ? "extra" as const : null, lane }, 600);
      }
      const lane = laneStatus();
      if (!lane.device || lane.device.avdName !== args.device) {
        throw new Error(`ANDROID_DEVICE_NOT_LANE_OWNED: ${args.device} is not one of this lane's extra devices.`);
      }
      return delay({ device: lane.device, previous: null, previousKeptAs: null, lane });
    },
    deleteDevice: async (args) => {
      const index = otherAvds.findIndex((entry) => entry.name === args.avdName);
      if (index >= 0) otherAvds.splice(index, 1);
      emit({ type: "android.inventory.changed" });
      return delay({ deleted: index >= 0 });
    },
    startStream: async (args) => {
      streamRunning = true;
      return delay({
        laneId: args.laneId,
        running: true,
        backend: "scrcpy" as const,
        transport: { url: MOCK_STREAM_URL, token: "mock-token", codec: "avc1.42001f", width: VIDEO_WIDTH, height: VIDEO_HEIGHT },
        fps: 60,
      });
    },
    stopStream: async (args) => {
      streamRunning = false;
      return { laneId: args.laneId, running: false, backend: null, transport: null, fps: null };
    },
    getStreamStatus: async (args) => ({
      laneId: args.laneId,
      running: streamRunning,
      backend: streamRunning ? "scrcpy" as const : null,
      transport: null,
      fps: streamRunning ? 57 + Math.round(Math.random() * 3) : null,
    }),
    sendTouch: async (args) => {
      touches.push(...args.events);
    },
    sendKey: async (args) => {
      keys.push(args.key);
    },
    sendText: async (args) => {
      typed.push(args.text);
    },
    rotate: async (args) => {
      rotations.push(args.orientation);
      // The mock streams a shape: an upside-down turn is still portrait.
      const shape = args.orientation === "portrait" || args.orientation === "portrait-upside-down" ? "portrait" : "landscape";
      window.setTimeout(() => { mockOrientation = shape; }, 900);
    },
    screenshot: async () => delay({
      path: "/Users/mock/.ade/android/screenshots/ade_lane_medium_phone-1.png",
      width: LCD.width,
      height: LCD.height,
      bytes: 812_000,
      capturedAt: new Date().toISOString(),
    }, 300),
    resolveStreamUrl: async (url) => ({ url, forwarded: false, error: null }),
    setDeviceColor: async (args) => {
      laneId = args.laneId;
      laneLook = { ...laneLook, colorId: args.colorId };
      return delay(laneStatus(), 80);
    },
    renderAck: async () => ({ ok: true }),
    renderComplete: async () => ({ ok: true }),
    attachRenderProof: async (args) => {
      renders.push({ title: args.title ?? null, bytes: Math.round((args.dataUrl.length * 3) / 4) });
      // The pictures themselves, to look at by eye (`?mockAndroidRenders`).
      if (mockParam("mockAndroidRenders") !== null) renderUrls.push(args.dataUrl);
      const index = renders.length;
      return delay({ path: `/Users/mock/.ade/android/renders/render-${index}.png`, proofArtifactId: `mock-render-${index}` }, 90);
    },
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/* ── The fake loopback stream ───────────────────────────────────────────── */

type WebCodecsEncoderScope = {
  VideoEncoder?: new (init: {
    output: (chunk: { type: "key" | "delta"; byteLength: number; copyTo: (target: Uint8Array) => void }) => void;
    error: (error: Error) => void;
  }) => {
    configure: (config: Record<string, unknown>) => void;
    encode: (frame: unknown, options?: { keyFrame?: boolean }) => void;
    flush: () => Promise<void>;
    close: () => void;
    readonly state: string;
  };
  VideoFrame?: new (source: OffscreenCanvas | HTMLCanvasElement, init: { timestamp: number }) => { close: () => void };
};

function record(type: number, flags: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(VIDEO_RECORD_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, VIDEO_RECORD_MAGIC, false);
  view.setUint8(4, type);
  view.setUint8(5, flags);
  view.setUint32(8, payload.byteLength, false);
  out.set(payload, VIDEO_RECORD_HEADER_BYTES);
  return out;
}

function drawScreen(
  context: OffscreenCanvasRenderingContext2D,
  tick: number,
  touches: AndroidTouchEvent[],
  w: number,
  h: number,
) {
  const landscape = w > h;
  const gradient = context.createLinearGradient(0, 0, w, h);
  gradient.addColorStop(0, "#0b3d2e");
  gradient.addColorStop(1, "#14213d");
  context.fillStyle = gradient;
  context.fillRect(0, 0, w, h);
  context.fillStyle = "rgba(255,255,255,0.9)";
  context.font = "600 22px sans-serif";
  const now = new Date();
  context.fillText(`${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`, 28, 42);
  context.font = "600 96px sans-serif";
  context.fillText(`${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`, 60, 300);
  context.font = "400 26px sans-serif";
  context.fillText(landscape ? "Mock emulator · 2400×1080" : "Mock emulator · 1080×2400", 64, 350 * (h / VIDEO_HEIGHT) + (landscape ? 60 : 0));
  // App icons in a 4×2 grid near the foot.
  const colors = ["#3ddc84", "#4285f4", "#ea4335", "#fbbc05", "#a142f4", "#24c1e0", "#f6aea9", "#ffffff"];
  for (let index = 0; index < 8; index += 1) {
    const col = index % 4;
    const row = Math.floor(index / 4);
    context.fillStyle = colors[index]!;
    context.beginPath();
    context.arc(w * (0.153 + col * 0.231), h * (0.703 + row * 0.117), Math.min(w, h) * 0.08, 0, Math.PI * 2);
    context.fill();
  }
  // A moving bar so the stream is never still.
  context.fillStyle = "rgba(61,220,132,0.8)";
  context.fillRect((tick * 6) % w, h - 60, 80, 6);
  // The last touches, scaled from device pixels to the video.
  const recent = touches.slice(-24);
  recent.forEach((touch, index) => {
    const x = (touch.x / (landscape ? LCD.height : LCD.width)) * w;
    const y = (touch.y / (landscape ? LCD.width : LCD.height)) * h;
    context.fillStyle = touch.action === "down" ? "rgba(255,80,80,0.95)" : touch.action === "up" ? "rgba(80,160,255,0.95)" : `rgba(255,255,255,${0.25 + (index / recent.length) * 0.6})`;
    context.beginPath();
    context.arc(x, y, touch.action === "move" ? 6 : 14, 0, Math.PI * 2);
    context.fill();
  });
}

function drawMacScreen(context: OffscreenCanvasRenderingContext2D, width: number, height: number): void {
  const sky = context.createLinearGradient(0, 0, width, height);
  sky.addColorStop(0, "#31548f");
  sky.addColorStop(1, "#b9739b");
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  context.fillStyle = "rgba(255,255,255,0.82)";
  context.fillRect(0, 0, width, 30);
  context.fillStyle = "#1c1c1e";
  context.font = "600 17px system-ui";
  context.fillText("TextEdit   File   Edit   Format   View   Window", 24, 21);
  context.fillStyle = "#fdfdfd";
  context.beginPath();
  context.roundRect(250, 130, 940, 560, 14);
  context.fill();
  for (const [index, color] of ["#ff5f57", "#febc2e", "#28c840"].entries()) {
    context.fillStyle = color;
    context.beginPath();
    context.arc(276 + index * 22, 156, 7, 0, Math.PI * 2);
    context.fill();
  }
  context.fillStyle = "#1c1c1e";
  context.font = "400 26px system-ui";
  context.fillText("Release notes", 290, 230);
  context.font = "400 19px system-ui";
  context.fillText("The agent types here.", 290, 275);
}

/** Encodes the drawn screen into the brain's video records, as a streaming body. */
function mockStreamBody(signal: AbortSignal | null | undefined, touches: AndroidTouchEvent[], mac: boolean): ReadableStream<Uint8Array> {
  const videoWidth = mac ? 1440 : VIDEO_WIDTH;
  const videoHeight = mac ? 900 : VIDEO_HEIGHT;
  const scope = globalThis as unknown as WebCodecsEncoderScope;
  let timer: number | null = null;
  let encoder: InstanceType<NonNullable<WebCodecsEncoderScope["VideoEncoder"]>> | null = null;
  const stop = () => {
    if (timer != null) window.clearInterval(timer);
    timer = null;
    try {
      if (encoder && encoder.state !== "closed") encoder.close();
    } catch {
      // Already closed.
    }
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (!scope.VideoEncoder || !scope.VideoFrame || typeof OffscreenCanvas === "undefined") {
        controller.error(new Error("This browser cannot encode the mock emulator stream."));
        return;
      }
      const codec = mac ? "avc1.420028" : "avc1.42001f";
      controller.enqueue(record(
        VIDEO_RECORD_TYPE_CONFIG,
        0,
        new TextEncoder().encode(JSON.stringify({ codec, width: videoWidth, height: videoHeight, annexB: true })),
      ));
      encoder = new scope.VideoEncoder({
        output: (chunk) => {
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          try {
            controller.enqueue(record(VIDEO_RECORD_TYPE_ACCESS_UNIT, chunk.type === "key" ? VIDEO_RECORD_FLAG_KEYFRAME : 0, bytes));
          } catch {
            stop();
          }
        },
        error: (error) => {
          stop();
          try {
            controller.error(error);
          } catch {
            // The reader already went away.
          }
        },
      });
      const configure = (width: number, height: number) => {
        encoder!.configure({ codec, width, height, bitrate: 2_000_000, framerate: 30, avc: { format: "annexb" }, latencyMode: "realtime" });
      };
      configure(videoWidth, videoHeight);
      let shape = "portrait";
      let canvas = new OffscreenCanvas(videoWidth, videoHeight);
      let context = canvas.getContext("2d")!;
      let switching = false;
      let tick = 0;
      timer = window.setInterval(() => {
        if (!encoder || encoder.state !== "configured" || switching) return;
        if (!mac && shape !== mockOrientation) {
          // A turn: the old size's frames out first, then a config record of
          // the new size, then a keyframe, the order the brain sends them in.
          switching = true;
          const next = mockOrientation;
          void encoder.flush().then(() => {
            if (!encoder || encoder.state !== "configured") return;
            const [width, height] = next === "landscape" ? [VIDEO_HEIGHT, VIDEO_WIDTH] : [VIDEO_WIDTH, VIDEO_HEIGHT];
            controller.enqueue(record(
              VIDEO_RECORD_TYPE_CONFIG,
              0,
              new TextEncoder().encode(JSON.stringify({ codec, width, height, annexB: true })),
            ));
            configure(width, height);
            canvas = new OffscreenCanvas(width, height);
            context = canvas.getContext("2d")!;
            shape = next;
            tick = Math.ceil(tick / 60) * 60;
          }).catch(stop).finally(() => { switching = false; });
          return;
        }
        if (mac) drawMacScreen(context, canvas.width, canvas.height);
        else drawScreen(context, tick, touches, canvas.width, canvas.height);
        const frame = new scope.VideoFrame!(canvas, { timestamp: tick * 33_333 });
        encoder.encode(frame, { keyFrame: tick % 60 === 0 });
        frame.close();
        tick += 1;
      }, 33);
      signal?.addEventListener("abort", stop, { once: true });
    },
    cancel() {
      stop();
    },
  });
}

let fetchInstalled = false;

/** Answers the one fake loopback address; every other request goes to the real `fetch`. */
function installMockStreamFetch(touches: AndroidTouchEvent[]) {
  if (fetchInstalled || typeof window.fetch !== "function") return;
  fetchInstalled = true;
  const realFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(MOCK_STREAM_URL)) {
      return Promise.resolve(new Response(mockStreamBody(init?.signal, touches, url.startsWith(MOCK_MAC_STREAM_URL)), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      }));
    }
    return realFetch(input, init);
  };
}
