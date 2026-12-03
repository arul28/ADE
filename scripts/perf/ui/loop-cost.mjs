#!/usr/bin/env node
// What a looping CSS animation costs while nothing else moves, with the
// renderer's step clock (lib/steppedLoopClock.ts) and as plain CSS.
// usage: node scripts/perf/ui/loop-cost.mjs <case>[,<case>...] [seconds] [runtime-socket]
// cases: header-pulse working-set dots duty-pulse breathe svg-spinner shimmer lane-spin thinking thinking3 bot-avatar
//
// Each case puts the app's own loop markup on the page (its real classes and
// keyframes), lets it start, and traces the whole browser for <seconds>:
// compositor ticks, frames drawn, style recalcs and timers per second. "css"
// gives the loops a ten-million iteration count, which the step clock never
// adopts, so they run as plain CSS in the same page. With a runtime socket the
// main, GPU and renderer CPU (process-cpu.mjs) are sampled over the same window.
// Run on the dev app with the debug flags of docs/perf/macos-baseline.md (a
// covered window that is not drawing measures nothing) and with no other loop
// on screen: the top-bar activity pulse runs whenever any agent is live.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "./cdp-client.mjs";
import { findPage, positionalArgs } from "./target.mjs";
import {
  GLYPH_CELL_H,
  GLYPH_CELL_W,
  GLYPH_FRAMES,
  getActivityGlyphStrip,
} from "../../../apps/desktop/src/renderer/components/ui/daexActivityGlyph.ts";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.CDP_PORT ?? 9222);
const [casesArg = "working-set", secsArg = "10", socket] = positionalArgs();
const secs = Number(secsArg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dot = (delay) => `<span class="ade-thinking-pulse inline-block h-[5px] w-[5px] rounded-full bg-emerald-300/70" style="animation-delay:${delay}s"></span>`;
const dots = `<span class="inline-flex items-center gap-1.5">${dot(0)}${dot(0.18)}${dot(0.36)}</span>`;
const dutyPulse = '<span class="inline-flex motion-safe:animate-pulse"><span class="h-2 w-2 rounded-full bg-violet-400"></span></span>';
// SessionStatusLabel: the breathe runs on the compositor, off the step clock.
const breathe = '<span data-loop-clock="off" class="motion-safe:animate-[ade-session-working-breathe_2600ms_step-end_infinite]">Working</span>';
const svgSpinner = '<svg class="animate-spin" width="14" height="14" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="2" fill="none" stroke-dasharray="20 20"/></svg>';
// The chat's working indicator (components/ui/ThinkingIndicator.tsx): an
// 80-frame 20 fps DAEX æ-morph strip built from the real `getActivityGlyphStrip`
// generator + label sheen, all stepped at 20/s on the compositor and off the
// step clock (`data-loop-clock="off"`, so "css" and "clock" measure the same thing).
const glyphStrip = (kind = "working") => getActivityGlyphStrip(kind).map((frame) => {
  const strokes = frame.strokes
    .map((s) => `<path d="${s.d}" stroke="currentColor" stroke-opacity="${s.opacity}" stroke-width="${s.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`)
    .join("");
  const eyes = (frame.eyes ?? [])
    .map((e) => `<ellipse cx="${e.cx}" cy="${e.cy}" rx="${e.rx}" ry="${e.ry}" fill="currentColor" fill-opacity="${e.opacity}"/>`)
    .join("");
  return `<g>${strokes}${eyes}</g>`;
}).join("");
const thinking = (kind = "working") => `<span class="ade-thinking-indicator inline-flex items-center gap-[0.45em] text-violet-300/80" data-loop-clock="off"><span class="ade-activity-glyph relative inline-block h-[1.2em] w-[1.6em] shrink-0 overflow-hidden"><span class="ade-thinking-glyph-strip absolute inset-y-0 left-0"><svg viewBox="0 0 ${GLYPH_CELL_W * GLYPH_FRAMES} ${GLYPH_CELL_H}" class="h-full w-full" fill="none">${glyphStrip(kind)}</svg></span></span><span class="ade-thinking-label relative min-w-0 truncate font-medium">Working<span class="ade-thinking-sheen-window" data-label="Working" aria-hidden="true"></span></span></span>`;
// A scout's avatar (components/bots/avatar/BotAvatar.tsx) as it plays its idle
// loop: one 6x6 sheet (160 tier) stepped at 18/s by `transform`, the markup
// BotAvatar renders once the sheet is decoded. Off the step clock
// (`data-loop-clock="off"`), so "css" and "clock" measure the same thing. The
// dev renderer only: the stylesheet and the art are read by their source paths.
const botAvatar = (size, animal = "fox") => `<link rel="stylesheet" href="/components/bots/avatar/botAvatar.css?direct"><span class="bot-av" data-tier="160" data-shown="true" data-loop-clock="off" style="width:${size}px;height:${size}px;--bot-av-color:var(--color-amber-400)"><span class="bot-av-body"><span class="bot-av-disc"></span><img class="bot-av-still" src="/assets/bots/stills-192/${animal}.webp" width="${size}" height="${size}" alt=""><span class="bot-av-window"><img class="bot-av-sheet" data-grid="6x6" data-run="loop" src="/assets/bots/sheets-160/${animal}-idle.webp" alt=""></span></span></span>`;
const CASES = {
  "header-pulse": '<span style="display:inline-block;width:6px;height:6px;border-radius:3px;background:#3c3;animation:activity-hdr-pulse 3s step-end infinite"></span>',
  // What a chat shows while its agent works: the thinking dots, a pulsing dot,
  // the Work list's "Working" label and the top-bar pulse.
  "working-set": `${dots}${dutyPulse}${breathe}<span style="display:inline-block;width:6px;height:6px;background:#3c3;animation:activity-hdr-pulse 3s step-end infinite"></span>`,
  dots,
  "duty-pulse": dutyPulse,
  breathe: `${breathe}${breathe}${breathe}`,
  "svg-spinner": svgSpinner,
  shimmer: '<span class="ade-thinking-shimmer font-medium">Claude is thinking</span>',
  // One running chat, and three side by side (split view, including subagent eyes).
  thinking: thinking("working"),
  thinking3: `${thinking("working")}${thinking("thinking")}${thinking("subagent")}`,
  // One scout avatar playing at 120 px (the earned playback allows one at a time).
  "bot-avatar": botAvatar(120),
  "lane-spin": `<span class="inline-flex motion-safe:animate-[spin_3s_steps(180)_infinite]">${svgSpinner.replace(' class="animate-spin"', "")}</span>`,
};
const AS_CSS = "<style>#ade-loop-cost *, #ade-loop-cost *::before, #ade-loop-cost *::after { animation-iteration-count: 10000000 !important; }</style>";

const page = await connect(findPage(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).webSocketDebuggerUrl);
const browser = await connect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
const events = [];
browser.on("Tracing.dataCollected", ({ value = [] }) => events.push(...value));
const evaluate = async (expression) => (await page.send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;

const COUNTED = {
  ticks: "ProxyImpl::ScheduledActionDraw",
  draws: "Display::DrawAndSwap",
  style: "UpdateLayoutTree",
  timers: "TimerFire",
};

async function measure(name, mode) {
  const html = (mode === "css" ? AS_CSS : "") + CASES[name];
  await evaluate(`(() => { document.getElementById("ade-loop-cost")?.remove(); const d = document.createElement("div"); d.id = "ade-loop-cost";
    d.style.cssText = "position:fixed;left:360px;top:300px;z-index:99999;display:flex;gap:16px;align-items:center;padding:12px;background:var(--color-bg);color:var(--color-fg);font-size:13px";
    d.innerHTML = ${JSON.stringify(html)}; document.body.appendChild(d); return 1 })()`);
  await sleep(3000);
  const adopted = await evaluate(`document.getAnimations().filter((a) => a.effect?.target?.closest?.("#ade-loop-cost") && a.playbackRate === 0).length`);
  events.length = 0;
  let offTraceComplete;
  const done = new Promise((resolve) => { offTraceComplete = browser.on("Tracing.tracingComplete", resolve); });
  await browser.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline.frame", "blink", "cc", "viz"] } });
  const cpu = socket
    ? new Promise((resolve) => {
      let out = "";
      const child = spawn(process.execPath, [join(here, "process-cpu.mjs"), String(secs), socket], { env: process.env });
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.on("close", () => resolve(out.split("\n")
        .map((line) => /^(main|gpu|renderer\w*): (\{.*\})$/.exec(line))
        .filter(Boolean)
        .map(([, name, json]) => `${name.replace(/\d+$/, "")} ${JSON.parse(json).cpuPct}%`)
        .join("  ")));
    })
    : Promise.resolve("");
  await sleep(secs * 1000);
  await browser.send("Tracing.end");
  await done;
  offTraceComplete();
  const counts = Object.fromEntries(Object.entries(COUNTED).map(([key, event]) => [key, Math.round(events.filter((e) => e.name === event && (e.ph === "X" || e.ph === "x")).length / secs)]));
  await evaluate(`document.getElementById("ade-loop-cost")?.remove(), 1`);
  console.log(`${name.padEnd(12)} ${mode.padEnd(5)} adopted ${adopted}  ticks ${counts.ticks}/s  draws ${counts.draws}/s  style ${counts.style}/s  timers ${counts.timers}/s  ${await cpu}`);
}

for (const name of casesArg.split(",")) {
  if (!CASES[name]) { console.error(`unknown case ${name}; cases: ${Object.keys(CASES).join(" ")}`); process.exit(2); }
  await measure(name, "css");
  await measure(name, "clock");
}
page.close();
browser.close();
