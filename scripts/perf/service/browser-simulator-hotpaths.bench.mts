// Deterministic Built-in Browser, iOS/Android Stream Relay, and Emulator/AppControl hot-path benchmark.
// Measures:
//   1. Built-in browser preview stream static-page redundant emissions & bytes (12 FPS x 3s simulated clock)
//   2. AGENT_DOM_COLLECTOR_FUNCTION readyState fast-path vs full DOM scan on a 1,500-node synthetic DOM
//   3. appleStreamPacing + splitAppleStreamRecords CPU over 30,000 frames (60 fps x 500s)
//   4. AdeStartedEmulators.owns() repeated reads (500 calls against started-emulators.json)
//
// Usage (from apps/ade-cli):
//   npx tsx ../../scripts/perf/service/browser-simulator-hotpaths.bench.mts [--runs 3]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { flag, median } from "./bench-kit.mts";
import { createBuiltInBrowserPreviewStreams } from "../../../apps/desktop/src/main/services/builtInBrowser/builtInBrowserPreviewStream";
import { AGENT_DOM_COLLECTOR_FUNCTION } from "../../../apps/desktop/src/shared/agentObservation";
import { createAppleStreamViewerPacer } from "../../../apps/desktop/src/main/services/ios/appleStreamPacing";
import { splitAppleStreamRecords } from "../../../apps/desktop/src/main/services/ios/appleStreamRelay";
import {
  VIDEO_RECORD_FLAG_KEYFRAME,
  VIDEO_RECORD_HEADER_BYTES,
  VIDEO_RECORD_MAGIC,
  VIDEO_RECORD_TYPE_ACCESS_UNIT,
} from "../../../apps/desktop/src/shared/types/videoRecords";
import { AdeStartedEmulators } from "../../../apps/desktop/src/main/services/android/androidEmulatorProcess";

const runs = Math.max(1, Number(flag("--runs") ?? "3"));

async function benchPreviewStreamStatic(): Promise<{
  ticks: number;
  captures: number;
  emittedFrames: number;
  emittedBytes: number;
}> {
  let fakeNow = 1_000_000;
  let scheduledFn: (() => void) | null = null;
  let captures = 0;
  let emittedFrames = 0;
  let emittedBytes = 0;
  const staticDataUrl = `data:image/jpeg;base64,${"A".repeat(48_000)}`;
  const streams = createBuiltInBrowserPreviewStreams({
    capture: async () => {
      captures += 1;
      return { dataUrl: staticDataUrl, width: 640, height: 400 };
    },
    emit: (frame) => {
      emittedFrames += 1;
      emittedBytes += frame.dataUrl.length;
    },
    isTabAlive: () => true,
    isVisible: () => true,
    now: () => fakeNow,
    setLoopTimer: (fn) => {
      scheduledFn = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    },
    clearLoopTimer: () => {
      scheduledFn = null;
    },
  });

  streams.start("tab-1", { fps: 12, maxWidth: 640, owner: "win-1" });
  const totalTicks = 36; // 3 seconds at 12 FPS
  for (let i = 0; i < totalTicks; i += 1) {
    fakeNow += 84;
    scheduledFn?.();
    await Promise.resolve();
    await Promise.resolve();
  }
  streams.dispose();
  return { ticks: totalTicks, captures, emittedFrames, emittedBytes };
}

function benchAgentDomCollectorReadyState(): { readyStateCalls200Ms: number; domQueriesDuringReadyState: number } {
  // Minimal synthetic DOM that tracks querySelectorAll calls & innerText accesses.
  let queryCalls = 0;
  const makeEl = (tag: string, idx: number) => ({
    tagName: tag,
    nodeType: 1,
    id: `el-${idx}`,
    className: "item",
    shadowRoot: null,
    isConnected: true,
    disabled: false,
    innerText: `Button ${idx}`,
    textContent: `Button ${idx}`,
    value: "",
    getAttribute: () => null,
    hasAttribute: () => false,
    matches: () => false,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 10, top: idx * 24, width: 100, height: 20, right: 110, bottom: idx * 24 + 20 }),
    querySelectorAll: () => [],
  });
  const allNodes = Array.from({ length: 1_500 }, (_, i) => makeEl(i % 5 === 0 ? "BUTTON" : "DIV", i));
  const interactiveNodes = allNodes.filter((n) => n.tagName === "BUTTON");

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 2,
    location: { href: "http://localhost:5173/dashboard" },
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
      cursor: "pointer",
    }),
  };
  const fakeDocument = {
    readyState: "complete",
    title: "Dashboard",
    activeElement: null,
    documentElement: { scrollWidth: 1280, scrollHeight: 4000 },
    body: {
      innerText: allNodes.map((n) => n.innerText).join("\n"),
      scrollWidth: 1280,
      scrollHeight: 4000,
    },
    querySelectorAll: (sel: string) => {
      queryCalls += 1;
      return sel === "*" ? allNodes : interactiveNodes;
    },
    elementFromPoint: () => interactiveNodes[0] ?? null,
    elementsFromPoint: () => [interactiveNodes[0]].filter(Boolean),
  };

  const fakeNode = { ELEMENT_NODE: 1 };
  class FakeHTMLElement {}
  class FakeHTMLInputElement {}
  class FakeHTMLTextAreaElement {}
  class FakeHTMLSelectElement {}
  class FakeHTMLAnchorElement {}
  class FakeHTMLButtonElement {}

  // eslint-disable-next-line no-new-func
  const collector = new Function(
    "window",
    "document",
    "location",
    "Node",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLAnchorElement",
    "HTMLButtonElement",
    `return (${AGENT_DOM_COLLECTOR_FUNCTION});`,
  )(
    fakeWindow,
    fakeDocument,
    fakeWindow.location,
    fakeNode,
    FakeHTMLElement,
    FakeHTMLInputElement,
    FakeHTMLTextAreaElement,
    FakeHTMLSelectElement,
    FakeHTMLAnchorElement,
    FakeHTMLButtonElement,
  ) as (input: Record<string, unknown>) => Record<string, unknown>;

  queryCalls = 0;
  const t0 = performance.now();
  for (let i = 0; i < 200; i += 1) {
    collector({ readyState: true, maxElements: 1 });
  }
  const elapsed = performance.now() - t0;
  return { readyStateCalls200Ms: elapsed, domQueriesDuringReadyState: queryCalls };
}

function benchAppleStreamHotpath(): { pacer30kMs: number; split30kMs: number } {
  // 1. Pacer over 30,000 frames with 120ms RTT & 1-frame-at-a-time acks
  let fakeNow = 10_000;
  const pacer = createAppleStreamViewerPacer(() => fakeNow);
  const t0 = performance.now();
  for (let i = 1; i <= 30_000; i += 1) {
    fakeNow += 16;
    pacer.admit(i % 120 === 1);
    pacer.recordSent();
    if (i > 8) pacer.ack(i - 8);
  }
  const t1 = performance.now();

  // 2. splitAppleStreamRecords over 30,000 realistic 4 KB access unit records
  const payloadSize = 4096;
  const recSize = VIDEO_RECORD_HEADER_BYTES + payloadSize;
  const batch = new Uint8Array(recSize * 10);
  const dv = new DataView(batch.buffer);
  for (let k = 0; k < 10; k += 1) {
    const off = k * recSize;
    dv.setUint32(off, VIDEO_RECORD_MAGIC);
    dv.setUint8(off + 4, VIDEO_RECORD_TYPE_ACCESS_UNIT);
    dv.setUint8(off + 5, k === 0 ? VIDEO_RECORD_FLAG_KEYFRAME : 0);
    dv.setUint32(off + 8, payloadSize);
  }
  const t2 = performance.now();
  for (let i = 0; i < 3_000; i += 1) {
    const split = splitAppleStreamRecords(batch);
    if (split.records.length !== 10 || split.rest.byteLength !== 0) throw new Error("unexpected record count");
  }
  const t3 = performance.now();
  return { pacer30kMs: t1 - t0, split30kMs: t3 - t2 };
}

function benchEmulatorOwnsReads(): { owns500Ms: number } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-perf-emu-owns-"));
  const statePath = path.join(tmpDir, "started-emulators.json");
  try {
    const store = new AdeStartedEmulators(statePath);
    for (let i = 0; i < 8; i += 1) {
      store.record({
        avdName: `ade_lane_${i}_pixel_9`,
        consolePort: 5554 + i * 2,
        pid: process.pid,
        launcherPid: process.pid,
      });
    }
    const t0 = performance.now();
    for (let i = 0; i < 500; i += 1) {
      if (!store.owns({
        avdName: `ade_lane_${i % 8}_pixel_9`,
        consolePort: 5554 + (i % 8) * 2,
        pid: process.pid,
      })) {
        throw new Error("expected owns=true");
      }
    }
    return { owns500Ms: performance.now() - t0 };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Warm up
benchAgentDomCollectorReadyState();
benchAppleStreamHotpath();

const readyStateRuns: number[] = [];
const readyStateQueriesRuns: number[] = [];
const pacerRuns: number[] = [];
const splitRuns: number[] = [];
const ownsRuns: number[] = [];
let previewSummary = { ticks: 0, captures: 0, emittedFrames: 0, emittedBytes: 0 };

for (let r = 0; r < runs; r += 1) {
  previewSummary = await benchPreviewStreamStatic();
  const dom = benchAgentDomCollectorReadyState();
  readyStateRuns.push(dom.readyStateCalls200Ms);
  readyStateQueriesRuns.push(dom.domQueriesDuringReadyState);

  const stream = benchAppleStreamHotpath();
  pacerRuns.push(stream.pacer30kMs);
  splitRuns.push(stream.split30kMs);

  const owns = benchEmulatorOwnsReads();
  ownsRuns.push(owns.owns500Ms);
}

console.log(JSON.stringify({
  platform: process.platform,
  node: process.version,
  runs,
  previewStatic3sTicks: previewSummary.ticks,
  previewStatic3sEmittedFrames: previewSummary.emittedFrames,
  previewStatic3sEmittedKb: +(previewSummary.emittedBytes / 1024).toFixed(1),
  agentDomReadyState200CallsMs: +median(readyStateRuns).toFixed(2),
  agentDomReadyStateDomQueries: Math.round(median(readyStateQueriesRuns)),
  appleStreamPacer30kMs: +median(pacerRuns).toFixed(2),
  appleStreamSplit30kMs: +median(splitRuns).toFixed(2),
  androidEmulatorOwns500Ms: +median(ownsRuns).toFixed(2),
}, null, 2));
process.exit(0);
