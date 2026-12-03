/**
 * The scout avatar's art and the rules for playing it (`BotAvatar.tsx`).
 *
 * The art is pre-rendered (`renderer/assets/bots/`, read through its
 * `manifest.json`): per animal, a 48 px still for 24 px and under, a 192 px
 * still that is frame 0 of every sheet, and five sheets (idle, signature,
 * thinking, done, failed) in two sizes, 96 px frames (8 x 4, 16 fps) and
 * 160 px frames (6 x 6, 18 fps), each 2 s.
 *
 * What this module keeps cheap:
 * - The first bundle holds only the 24 still URLs (strings). The 120 sheet
 *   URLs are in `botSheetUrls.ts`, a chunk loaded on the first playback, and a
 *   sheet's bytes are fetched only when it is about to play.
 * - One avatar plays at a time per playback group (`claimBotPlayback`).
 * - The off-screen and hidden-window checks are one shared
 *   IntersectionObserver and one `visibilitychange` listener, attached only
 *   while some avatar wants to move (`watchBotMotion`). A resting avatar
 *   observes nothing.
 */

import { stills as MANIFEST_STILLS, states as MANIFEST_STATES, tiers as MANIFEST_TIERS } from "../../../assets/bots/manifest.json";
import type { BotAnimal, BotAvatarState } from "../../../../shared/types/bots";

/** At this size and under the avatar is the 48 px still and never moves. */
export const BOT_AVATAR_STILL_MAX_SIZE = 24;

/** The states that have a sheet. */
export type BotClip = Exclude<BotAvatarState, "still">;
export type BotSheetTier = 96 | 160;

export function isBotLoopClip(clip: BotClip): boolean {
  return MANIFEST_STATES[clip].loop;
}

export function isBotOneShotClip(state: BotAvatarState): state is BotClip {
  return state !== "still" && !MANIFEST_STATES[state].loop;
}

/* ── Stills (in the first bundle as URLs only; never inlined as data URIs) ── */

const STILL_48 = import.meta.glob<string>("../../../assets/bots/stills-48/*.webp", {
  query: "?no-inline",
  import: "default",
  eager: true,
});
const STILL_192 = import.meta.glob<string>("../../../assets/bots/stills-192/*.webp", {
  query: "?no-inline",
  import: "default",
  eager: true,
});

function byAnimal(urls: Record<string, string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [path, url] of Object.entries(urls)) {
    const file = path.slice(path.lastIndexOf("/") + 1).replace(/\.webp$/, "");
    map.set(file, url);
  }
  return map;
}

const STILL_48_BY_ANIMAL = byAnimal(STILL_48);
const STILL_192_BY_ANIMAL = byAnimal(STILL_192);

/** The resting picture: the 48 px crop for 24 px and under, else the aligned 192 px frame 0. */
export function botStillUrl(animal: BotAnimal, size: number): string {
  const table = size <= BOT_AVATAR_STILL_MAX_SIZE ? STILL_48_BY_ANIMAL : STILL_192_BY_ANIMAL;
  return table.get(animal) ?? table.get("lion") ?? "";
}

export const BOT_STILL_DECODED_BYTES = {
  still48: MANIFEST_STILLS.still48.decodedRgbaBytes,
  still192: MANIFEST_STILLS.still192.decodedRgbaBytes,
} as const;

/* ── Sheets ── */

export type BotSheet = {
  url: string;
  tier: BotSheetTier;
  frames: number;
  cols: number;
  rows: number;
  fps: number;
  durationMs: number;
  loop: boolean;
  decodedBytes: number;
};

/**
 * The sheet size for an avatar drawn `size` CSS px wide: the 96 px frames
 * while they cover the device pixels (40 px on a 2x screen is 80 device px),
 * else the 160 px frames, the sharpest there is.
 */
export function botSheetTierFor(size: number, devicePixelRatio: number): BotSheetTier {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return size * ratio <= MANIFEST_TIERS["96"].frameSize ? 96 : 160;
}

let sheetUrlsModule: Promise<typeof import("./botSheetUrls")> | null = null;

function sheetUrls(): Promise<typeof import("./botSheetUrls")> {
  sheetUrlsModule ??= import("./botSheetUrls").catch((error: unknown) => {
    // A failed chunk load (an update swapped the files) is retried next time.
    sheetUrlsModule = null;
    throw error;
  });
  return sheetUrlsModule;
}

/** Where one sheet is and how to step it. Loads the sheet URL table on first use; never the sheet itself. */
export async function loadBotSheet(animal: BotAnimal, clip: BotClip, tier: BotSheetTier): Promise<BotSheet | null> {
  const { botSheetUrl } = await sheetUrls();
  const state = MANIFEST_STATES[clip];
  const grid = MANIFEST_TIERS[String(tier) as "96" | "160"];
  const url = botSheetUrl(grid.folder, animal, state.file);
  if (!url) return null;
  return {
    url,
    tier,
    frames: grid.frameCount,
    cols: grid.cols,
    rows: grid.rows,
    fps: grid.fps,
    durationMs: Math.round(state.durationSeconds * 1000),
    loop: state.loop,
    decodedBytes: grid.decodedRgbaBytes,
  };
}

/* ── One playback at a time ── */

type PlaybackClaim = {
  loop: boolean;
  /** Another avatar took the turn: stop now and rest on the still. */
  onYield: () => void;
  /** The avatar that took the turn finished: a loop that was waiting plays again. */
  onResume: () => void;
};

const playbackStacks = new Map<string, PlaybackClaim[]>();

/**
 * The one-playback rule (the art's `maxConcurrentEarnedAnimations: 1`),
 * enforced here, by every `BotAvatar`, so no parent has to coordinate.
 * Within a group the newest claim plays: the one playing yields at once and
 * rests on its still. A yielded loop (idle, thinking) waits and plays again
 * when the newer one releases; a yielded one-shot is over. The default group
 * is the whole window, so a list of scouts, the scout page and its chat show
 * at most one moving avatar between them. Answers the release.
 */
export function claimBotPlayback(group: string, claim: PlaybackClaim): () => void {
  const stack = playbackStacks.get(group) ?? [];
  playbackStacks.set(group, stack);
  const top = stack[stack.length - 1];
  if (top) {
    if (!top.loop) stack.pop();
    top.onYield();
  }
  stack.push(claim);
  return () => {
    const index = stack.indexOf(claim);
    if (index < 0) return;
    const wasTop = index === stack.length - 1;
    stack.splice(index, 1);
    if (stack.length === 0) playbackStacks.delete(group);
    else if (wasTop) stack[stack.length - 1]!.onResume();
  };
}

/* ── Motion gate: reduced motion, off screen, hidden window ── */

/** The system's setting or DAEX's own (Settings › Appearance), as every DAEX animation reads it. */
export function botMotionReduced(): boolean {
  if (typeof window === "undefined") return true;
  const query = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  return Boolean(query?.matches) || document.documentElement.dataset.motion === "reduced";
}

type MotionWatch = { onScreen: boolean; notify: (canMove: boolean) => void; last: boolean };
const motionWatches = new Map<Element, MotionWatch>();
let motionObserver: IntersectionObserver | null = null;
let reducedQuery: MediaQueryList | null = null;

function pageVisible(): boolean {
  return document.visibilityState !== "hidden";
}

function report(watch: MotionWatch): void {
  const canMove = watch.onScreen && pageVisible() && !botMotionReduced();
  if (canMove === watch.last) return;
  watch.last = canMove;
  watch.notify(canMove);
}

function reportAll(): void {
  for (const watch of motionWatches.values()) report(watch);
}

function detachShared(): void {
  motionObserver?.disconnect();
  motionObserver = null;
  document.removeEventListener("visibilitychange", reportAll);
  reducedQuery?.removeEventListener("change", reportAll);
  reducedQuery = null;
}

/**
 * Tells `notify` whether `element` may move: on screen, in a shown window,
 * motion not reduced. Called only while an avatar wants to move; the shared
 * observer and listeners exist only while some avatar does. The first answer
 * comes from the observer (asynchronously), so a playback never starts on a
 * guess. Answers the stop.
 */
export function watchBotMotion(element: Element, notify: (canMove: boolean) => void): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  if (!motionObserver) {
    motionObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const watch = motionWatches.get(entry.target);
        if (!watch) continue;
        watch.onScreen = entry.isIntersecting;
        report(watch);
      }
    });
    document.addEventListener("visibilitychange", reportAll);
    reducedQuery = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    reducedQuery?.addEventListener("change", reportAll);
  }
  const watch: MotionWatch = { onScreen: false, notify, last: false };
  motionWatches.set(element, watch);
  motionObserver.observe(element);
  return () => {
    if (motionWatches.get(element) !== watch) return;
    motionWatches.delete(element);
    motionObserver?.unobserve(element);
    if (motionWatches.size === 0) detachShared();
  };
}

/* ── Stepping a sheet on the compositor ── */

/**
 * The loop's `animation-delay` that starts it on frame 0 now.
 *
 * Every infinite CSS loop is moved to time 0 of the document timeline when it
 * starts (`lib/animationPhaseAlignment.ts`). The avatar's loop then runs on the
 * compositor (`data-loop-clock="off"`, so the step clock leaves it alone).
 * Left alone, it would open on whatever frame that time gives, not on the
 * still it replaces. A delay of `now mod period - period` puts frame 0 at now
 * after that move, and it is never positive, so the loop runs at once.
 */
export function botLoopDelayMs(periodMs: number): number {
  const timeline = Number(document.timeline?.currentTime ?? Number.NaN);
  const now = Number.isFinite(timeline) ? timeline : performance.now();
  return (now % periodMs) - periodMs;
}

/**
 * Milliseconds until a running loop is back on frame 0. A loop the step clock
 * adopted (a page without the avatar's opt-out) is frozen between steps
 * (`playbackRate` 0) on the timeline's phase, so its time is read from the
 * timeline; any other from its own clock.
 */
export function botLoopMsToFrameZero(animation: Animation | undefined, periodMs: number): number {
  const effect = animation?.effect;
  if (!animation || !effect) return 0;
  const delay = Number(effect.getTiming().delay ?? 0);
  const timelineNow = Number(document.timeline?.currentTime ?? performance.now());
  const current = animation.playbackRate === 0 ? timelineNow : Number(animation.currentTime ?? Number.NaN);
  if (!Number.isFinite(current)) return 0;
  const local = current - delay;
  const into = ((local % periodMs) + periodMs) % periodMs;
  return into === 0 ? 0 : periodMs - into;
}
