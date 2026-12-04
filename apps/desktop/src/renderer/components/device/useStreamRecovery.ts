import { useCallback, useEffect, useRef, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { subscribeMachineConnected } from "../../lib/runtimeIdentity";

/**
 * How long after its capture ends a viewer that still wants frames asks
 * again. Short, but long enough for a power-off's `stopped` event, which
 * arrives just after the stream's, to take the device away first.
 */
export const STREAM_RECOVER_DELAY_MS = 750;
/**
 * Automatic reconnects in a row before the viewer shows Reconnect.
 * Reset by the first frame, so a stream that recovers can recover again.
 */
const STREAM_RECOVER_MAX_TRIES = 3;
/** How often a viewer that shows Reconnect still asks by itself while someone watches. */
export const STREAM_RECOVER_SLOW_MS = 30_000;

type UseStreamRecoveryArgs = {
  /** The viewer wants frames. False ends every retry and forgets the failures. */
  wanted: boolean;
  /** The machine that serves the stream: its reconnect asks again at once. */
  pin: OpenProjectBinding | null;
  /** Asks the service for the stream again. */
  redial: () => void;
  /** The quick tries ran out. The tool shows its own failure. */
  onGiveUp: () => void;
  /** A new device: its failures start from zero. */
  resetKey: string | null;
};

type StreamRecovery = {
  /** The quick reconnects ran out with no frame in between. */
  gaveUp: boolean;
  /** True from the first automatic try until a frame, or until `forget`. */
  isRecovering: () => boolean;
  /** Ask again after a pause that grows with each try, or give up. */
  scheduleRecover: () => void;
  /** A frame arrived, or nothing is left to recover: the next failure starts from zero. */
  forget: () => void;
};

/*
 * A viewer that still wants frames never waits for a remount.
 *
 * The capture can end under it: another viewer's stop, a helper restart, a
 * device reset, a lost connection. The viewer asks again by itself, a few
 * times with a pause between, then slowly for as long as it is watched, and
 * the service's `startStream` either joins the capture that is running or
 * opens a new one.
 */
export function useStreamRecovery({ wanted, pin, redial, onGiveUp, resetKey }: UseStreamRecoveryArgs): StreamRecovery {
  const [gaveUp, setGaveUp] = useState(false);
  const gaveUpRef = useRef(false);
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  const redialRef = useRef(redial);
  redialRef.current = redial;
  const onGiveUpRef = useRef(onGiveUp);
  onGiveUpRef.current = onGiveUp;
  const timerRef = useRef<number | null>(null);
  const triesRef = useRef(0);

  const isRecovering = useCallback(() => triesRef.current > 0, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  // Runs once per drawn frame, so it writes state only when there is something to forget.
  const forget = useCallback(() => {
    clearTimer();
    triesRef.current = 0;
    if (!gaveUpRef.current) return;
    gaveUpRef.current = false;
    setGaveUp(false);
  }, [clearTimer]);

  const scheduleRecover = useCallback(() => {
    if (!wantedRef.current || timerRef.current != null || gaveUpRef.current) return;
    if (triesRef.current >= STREAM_RECOVER_MAX_TRIES) {
      gaveUpRef.current = true;
      setGaveUp(true);
      onGiveUpRef.current();
      return;
    }
    triesRef.current += 1;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      redialRef.current();
    }, STREAM_RECOVER_DELAY_MS * triesRef.current);
  }, []);

  useEffect(() => {
    if (!gaveUp) return undefined;
    const timer = window.setInterval(() => redialRef.current(), STREAM_RECOVER_SLOW_MS);
    return () => window.clearInterval(timer);
  }, [gaveUp]);

  const pinRef = useRef(pin);
  pinRef.current = pin;
  const pinKey = pin?.key ?? null;
  useEffect(() => {
    if (!wanted) return undefined;
    return subscribeMachineConnected(pinRef.current, () => {
      if (triesRef.current === 0) return;
      forget();
      triesRef.current = 1;
      redialRef.current();
    });
  }, [forget, pinKey, wanted]);

  // Declared before the caller's start effect, so a new start reads a clean slate.
  useEffect(() => forget, [forget, resetKey, wanted]);

  return { gaveUp, isRecovering, scheduleRecover, forget };
}
