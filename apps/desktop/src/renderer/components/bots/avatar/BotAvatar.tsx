import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BotAvatarState, BotLook } from "../../../../shared/types/bots";
import { cn } from "../../ui/cn";
import {
  BOT_AVATAR_STILL_MAX_SIZE,
  botLoopDelayMs,
  botLoopMsToFrameZero,
  botMotionReduced,
  botSheetTierFor,
  botStillUrl,
  claimBotPlayback,
  isBotLoopClip,
  isBotOneShotClip,
  loadBotSheet,
  watchBotMotion,
  type BotClip,
  type BotSheet,
} from "./botSprites";
import { botSkinHue, loadSkinnedUrl, peekSkinnedUrl } from "./botSkinArt";
import "./botAvatar.css";

/**
 * A scout's face: one of twelve pre-rendered animals, drawn straight on the
 * surface with no disc or ring (`BotLook`; its colour is shown nowhere). The
 * dark animals get a faint light rim on dark surfaces so their outline holds.
 *
 * - 24 px and under: the 48 px still, a plain image. No effect, observer,
 *   timer or animation; a list of dozens of scouts costs what a list of icons
 *   costs.
 * - Larger: rests on the 192 px still (frame 0 of every sheet). A state plays
 *   as one sheet image inside a clipped window, stepped by a CSS `transform`
 *   keyframe on the compositor: no layout, no paint, no filter, no JavaScript
 *   per frame. The sheet is fetched and decoded only when it is about to
 *   play, shown once its first frame is up, and dropped (its `src` removed)
 *   the moment it stops, so its decoded memory goes with it.
 * - Loops (idle, thinking) run while `state` asks for them; one-shots
 *   (signature, done, failed) play once each time `state` becomes one, or
 *   when `playKey` changes, then hand back to the steady state. A change away
 *   from a loop waits for its next frame 0, so the face never jumps.
 * - Only one avatar moves at a time per `playbackGroup` (default: the whole
 *   window); `claimBotPlayback` enforces it, newest wins.
 * - Off screen, in a hidden window, under reduced motion (the system's or
 *   DAEX's own) and `offline`: the still only.
 * - A skin other than `natural` is the same art turned round the colour
 *   wheel (`botSkinArt.ts`): each picture is recoloured once per window and
 *   kept, the still before it shows (no flash of the natural colours), a
 *   sheet only when it is about to play. `natural` draws the shipped files.
 */

export type BotAvatarProps = {
  look: BotLook;
  /** Width and height in CSS px. Use whole numbers: a sheet frame is stepped by its own width. */
  size: number;
  /**
   * What to show. `still` and the loops (`idle`, `thinking`) hold while set;
   * a one-shot (`signature`, `done`, `failed`) plays once when it becomes the
   * state (or when `playKey` changes), then the avatar rests.
   */
  state?: BotAvatarState;
  /** Change it to play the one-shot `state` again ("play this once now"). */
  playKey?: string | number;
  /** A scout that was just made: the still scales in, then the signature move plays once. */
  entrance?: "birth" | null;
  /** The scout is being deleted: the still fades out, then `onExited`. */
  exiting?: boolean;
  onExited?: () => void;
  /**
   * The scout's home is one of the person's own computers and it cannot be
   * reached: a dimmed still that never moves. Never set it for a scout on
   * DAEX Cloud: it has no asleep or offline look.
   */
  offline?: boolean;
  /** Pointing at the avatar plays its signature move once (earned playback). */
  hoverPlays?: boolean;
  /** Avatars in one group move one at a time. Default: the whole window. */
  playbackGroup?: string;
  className?: string;
  /** Accessible label. Without it the avatar is decoration (aria-hidden). */
  title?: string;
};

const DEFAULT_GROUP = "window";

/** The animals dark enough to lose their outline on a dark surface (`botAvatar.css` gives them a faint rim). */
const DARK_ANIMALS: ReadonlySet<BotLook["animal"]> = new Set(["bear"]);

function rootStyle(size: number): React.CSSProperties {
  return { width: size, height: size };
}

function a11y(title: string | undefined) {
  return title
    ? { role: "img" as const, "aria-label": title, title }
    : { "aria-hidden": true as const };
}

/**
 * The still's address in the scout's skin: the shipped file for `natural`;
 * otherwise the recoloured copy, or null until it is made (the image stays
 * hidden meanwhile), or the shipped file if recolouring failed.
 *
 * Stored in state keyed by `(hue, url)` rather than a counter-only reducer so
 * React Compiler never memoizes a stale `null` from `peekSkinnedUrl` across
 * the async recolouring step.
 */
function useSkinnedStillUrl(url: string, hue: number): string | null {
  const key = `${hue}|${url}`;
  const [resolved, setResolved] = useState<{ key: string; src: string } | null>(() => {
    const hit = peekSkinnedUrl(url, hue, "still");
    return hit ? { key, src: hit } : null;
  });
  useEffect(() => {
    const hit = peekSkinnedUrl(url, hue, "still");
    if (hit) {
      setResolved((prev) => (prev?.key === key && prev.src === hit ? prev : { key, src: hit }));
      return undefined;
    }
    let cancelled = false;
    loadSkinnedUrl(url, hue, "still").then(
      (src) => { if (!cancelled) setResolved({ key, src }); },
      () => { if (!cancelled) setResolved({ key, src: url }); },
    );
    return () => { cancelled = true; };
  }, [url, hue, key]);
  if (resolved?.key === key) return resolved.src;
  return peekSkinnedUrl(url, hue, "still");
}

function SkinnedStill({ url, hue, size }: { url: string; hue: number; size: number }) {
  const src = useSkinnedStillUrl(url, hue);
  return (
    <img
      className="bot-av-still"
      src={src ?? undefined}
      width={size}
      height={size}
      alt=""
      draggable={false}
      decoding="async"
      style={src ? undefined : { visibility: "hidden" }}
    />
  );
}

/** The still image: a plain `<img>` for `natural`, the recoloured copy for any other skin. */
function StillImage({ look, size }: { look: BotLook; size: number }) {
  const url = botStillUrl(look.animal, size);
  const hue = botSkinHue(look.skin);
  if (hue === 0) return <img className="bot-av-still" src={url} width={size} height={size} alt="" draggable={false} decoding="async" />;
  return <SkinnedStill url={url} hue={hue} size={size} />;
}

export function BotAvatar(props: BotAvatarProps) {
  return props.size <= BOT_AVATAR_STILL_MAX_SIZE ? <BotAvatarStill {...props} /> : <BotAvatarLive {...props} />;
}

/**
 * 24 px and under: a picture. The only hook runs a delete's `onExited` at once
 * (nothing fades this small); a skin adds one recolour per window, not per avatar.
 */
function BotAvatarStill({ look, size, exiting, onExited, offline, className, title }: BotAvatarProps) {
  useEffect(() => {
    if (exiting) onExited?.();
  }, [exiting, onExited]);
  return (
    <span
      className={cn("bot-av", className)}
      data-tier="still"
      data-offline={offline ? "true" : undefined}
      data-dark-animal={DARK_ANIMALS.has(look.animal) ? "true" : undefined}
      style={rootStyle(size)}
      {...a11y(title)}
    >
      <StillImage look={look} size={size} />
    </span>
  );
}

/** What is mounted in the sheet window now. */
type Active = {
  id: number;
  clip: BotClip;
  /** The one-shot request this plays, or null for a loop. */
  oneShotId: number | null;
  sheet: BotSheet | null;
  /** The sheet is decoded and its keyframes are applied. */
  running: boolean;
  delayMs: number;
};

type Gate = "unknown" | "yes" | "no";

let nextPlaybackId = 1;

function BotAvatarLive({
  look,
  size,
  state = "still",
  playKey,
  entrance,
  exiting,
  onExited,
  offline,
  hoverPlays,
  playbackGroup = DEFAULT_GROUP,
  className,
  title,
}: BotAvatarProps) {
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const sheetRef = useRef<HTMLImageElement | null>(null);
  const tier = botSheetTierFor(size, typeof window === "undefined" ? 1 : window.devicePixelRatio);
  const skinHue = botSkinHue(look.skin);

  /* ── What is asked for ── */

  const [oneShot, setOneShot] = useState<{ clip: BotClip; id: number } | null>(null);
  const oneShotRef = useRef(oneShot);
  oneShotRef.current = oneShot;
  const playOnce = useCallback((clip: BotClip) => {
    if (botMotionReduced()) return;
    setOneShot({ clip, id: nextPlaybackId++ });
  }, []);

  const lastTriggerRef = useRef<{ state: BotAvatarState; playKey: unknown } | null>(null);
  useEffect(() => {
    const previous = lastTriggerRef.current;
    lastTriggerRef.current = { state, playKey };
    if (!isBotOneShotClip(state)) return;
    if (previous && previous.state === state && previous.playKey === playKey) return;
    playOnce(state);
  }, [state, playKey, playOnce]);

  const [entering, setEntering] = useState(() => entrance === "birth" && !botMotionReduced());

  useEffect(() => {
    if (!exiting) return;
    // Reduced motion has no fade, so no animationend comes.
    if (botMotionReduced()) onExited?.();
  }, [exiting, onExited]);

  const loopClip: BotClip | null = state === "idle" || state === "thinking" ? state : null;
  const wanted: BotClip | null = offline || exiting || entering ? null : oneShot?.clip ?? loopClip;

  /* ── What is mounted in the sheet window ── */

  const [active, setActive] = useState<Active | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const activeKeyRef = useRef<string | null>(null);
  // A loop the state no longer asks for runs on to its next frame 0, and
  // keeps its turn and its on-screen watch until then.
  const finishingLoop = !offline && !exiting && active != null && active.running && active.oneShotId == null && active.clip !== wanted;

  /* ── May it move: on screen, window shown, motion allowed ── */

  const [gate, setGate] = useState<Gate>("unknown");
  const wantsMotion = wanted != null || finishingLoop;
  useEffect(() => {
    const element = rootRef.current;
    if (!wantsMotion || !element) {
      setGate("unknown");
      return undefined;
    }
    return watchBotMotion(element, (canMove) => setGate(canMove ? "yes" : "no"));
  }, [wantsMotion]);

  // A one-shot that cannot be seen now is over; it never plays late.
  useEffect(() => {
    if (gate === "no" && oneShotRef.current) setOneShot(null);
  }, [gate]);

  /* ── One at a time ── */

  const [granted, setGranted] = useState(false);
  const claimKey = wantsMotion && gate === "yes" ? (oneShot ? `once:${oneShot.id}` : "loop") : null;
  useEffect(() => {
    if (!claimKey) {
      setGranted(false);
      return undefined;
    }
    setGranted(true);
    return claimBotPlayback(playbackGroup, {
      loop: claimKey === "loop",
      onYield: () => {
        setGranted(false);
        if (claimKey !== "loop") setOneShot(null);
      },
      onResume: () => setGranted(true),
    });
  }, [claimKey, playbackGroup]);

  const canSee = granted && gate === "yes";
  const desired: BotClip | null = canSee ? wanted : null;
  const desiredOneShotId = desired && oneShot?.clip === desired ? oneShot.id : null;
  const desiredKey = desired ? `${desired}:${desiredOneShotId ?? "loop"}` : null;

  /* ── What plays ── */


  useEffect(() => {
    const current = activeRef.current;
    const start = () => {
      activeKeyRef.current = desiredKey;
      setActive(desired ? { id: nextPlaybackId++, clip: desired, oneShotId: desiredOneShotId, sheet: null, running: false, delayMs: 0 } : null);
    };
    if (activeKeyRef.current === desiredKey) return undefined;
    // Nothing playing, or it may no longer be seen (off screen, hidden,
    // reduced motion, another avatar's turn): change at once.
    if (!current || !canSee) {
      start();
      return undefined;
    }
    // A one-shot always finishes; its animationend hands over.
    if (!isBotLoopClip(current.clip)) return undefined;
    // A loop hands over on its next frame 0, so the face never jumps.
    if (!current.running || !current.sheet) {
      start();
      return undefined;
    }
    const wait = botLoopMsToFrameZero(sheetRef.current?.getAnimations()[0], current.sheet.durationMs);
    const timer = window.setTimeout(start, Math.max(0, wait));
    return () => window.clearTimeout(timer);
  }, [canSee, desired, desiredKey, desiredOneShotId, active]);

  // Load the sheet for what plays (the URL table chunk on the first playback).
  const activeId = active?.id ?? null;
  const activeClip = active?.clip ?? null;
  useEffect(() => {
    if (activeId == null || !activeClip) return undefined;
    let cancelled = false;
    loadBotSheet(look.animal, activeClip, tier)
      .then(async (sheet) => {
        if (cancelled) return;
        if (!sheet) throw new Error("missing sheet");
        // A skin plays its own recoloured sheet, made the first time it plays
        // in this window; a failed recolour plays nothing (never the wrong colours).
        const url = skinHue === 0 ? sheet.url : await loadSkinnedUrl(sheet.url, skinHue, "sheet");
        if (cancelled) return;
        setActive((current) => (current && current.id === activeId ? { ...current, sheet: { ...sheet, url } } : current));
      })
      .catch(() => {
        if (cancelled) return;
        activeKeyRef.current = null;
        setActive((current) => (current && current.id === activeId ? null : current));
        setOneShot(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, activeClip, look.animal, skinHue, tier]);

  // Decode before it shows: the keyframes go on only once the image is ready.
  const sheetUrl = active?.sheet?.url ?? null;
  useLayoutEffect(() => {
    const image = sheetRef.current;
    if (!image || !sheetUrl || activeId == null) return undefined;
    let cancelled = false;
    image
      .decode()
      .then(() => {
        if (cancelled) return;
        setActive((current) => {
          if (!current || current.id !== activeId || !current.sheet) return current;
          return { ...current, running: true, delayMs: current.sheet.loop ? botLoopDelayMs(current.sheet.durationMs) : 0 };
        });
      })
      .catch(() => {
        if (cancelled) return;
        activeKeyRef.current = null;
        setActive((current) => (current && current.id === activeId ? null : current));
      });
    return () => {
      cancelled = true;
      // Dropping the source lets the decoded sheet go (3.5 MB at 160 px).
      image.removeAttribute("src");
    };
  }, [sheetUrl, activeId]);

  // The still shows whenever no sheet frame is up (same frame as the swap).
  const running = active?.running === true;
  useLayoutEffect(() => {
    if (!running) delete rootRef.current?.dataset.shown;
  }, [running, activeId]);

  const onSheetAnimationStart = (event: React.AnimationEvent<HTMLImageElement>) => {
    if (!event.animationName.startsWith("bot-av-grid")) return;
    const animation = event.currentTarget.getAnimations()[0];
    // The app moves every infinite loop to timeline time 0 when it starts
    // (`animationPhaseAlignment.ts`), which the loop's delay was made for; a
    // page without that does it here, so frame 0 still lands now.
    if (animation && activeRef.current?.sheet?.loop && animation.playbackRate !== 0 && animation.startTime !== 0) {
      animation.startTime = 0;
    }
    if (rootRef.current) rootRef.current.dataset.shown = "true";
  };

  const onSheetAnimationEnd = (event: React.AnimationEvent<HTMLImageElement>) => {
    if (!event.animationName.startsWith("bot-av-grid")) return;
    // A one-shot ended on frame 0, which is the still: swap back in this frame.
    if (rootRef.current) delete rootRef.current.dataset.shown;
    const ended = activeRef.current?.oneShotId ?? null;
    activeKeyRef.current = null;
    setActive(null);
    if (ended != null) setOneShot((current) => (current && current.id === ended ? null : current));
  };

  const onBodyAnimationEnd = (event: React.AnimationEvent<HTMLSpanElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.animationName === "bot-av-birth") {
      setEntering(false);
      playOnce("signature");
    } else if (event.animationName === "bot-av-exit") {
      onExited?.();
    }
  };

  const onPointerEnter = hoverPlays
    ? () => {
      if (!oneShotRef.current && !offline && !exiting) playOnce("signature");
    }
    : undefined;

  const sheet = active?.sheet ?? null;
  return (
    <span
      ref={rootRef}
      className={cn("bot-av", className)}
      data-tier={tier}
      data-entrance={entering ? "birth" : undefined}
      data-exit={exiting ? "true" : undefined}
      data-offline={offline ? "true" : undefined}
      // The sheet moves only `transform` on its own layer: free on the
      // compositor, while the step clock would seek it from a main-thread
      // timer at every frame (36 style recalcs/s measured), so it stays CSS.
      data-loop-clock="off"
      data-dark-animal={DARK_ANIMALS.has(look.animal) ? "true" : undefined}
      style={rootStyle(size)}
      onPointerEnter={onPointerEnter}
      {...a11y(title)}
    >
      <span className="bot-av-body" onAnimationEnd={onBodyAnimationEnd}>
        <StillImage look={look} size={size} />
        {sheet ? (
          <span className="bot-av-window">
            <img
              ref={sheetRef}
              className="bot-av-sheet"
              src={sheet.url}
              alt=""
              draggable={false}
              decoding="async"
              data-grid={`${sheet.cols}x${sheet.rows}`}
              data-run={active?.running ? (sheet.loop ? "loop" : "once") : undefined}
              style={active?.running && sheet.loop ? { animationDelay: `${active.delayMs}ms` } : undefined}
              onAnimationStart={onSheetAnimationStart}
              onAnimationEnd={onSheetAnimationEnd}
            />
          </span>
        ) : null}
      </span>
    </span>
  );
}
