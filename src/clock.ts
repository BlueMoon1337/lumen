import { useEffect, useState } from 'react';
import type { TimerState, VideoClock } from './types';
import { nextOccurrence } from './util';

/** Re-renders every `ms` so clocks and countdowns stay current. */
export function useNow(ms = 250): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** How long the stage shows 0:00 after a countdown (the timer or a video) runs out, before it goes. */
export const ENDED_HOLD_MS = 5000;

/** A countdown that ran out at `endedAt`: 0:00 for ENDED_HOLD_MS, then null (nothing to show). */
const afterEnd = (endedAt: number, now: number) => (now - endedAt < ENDED_HOLD_MS ? 0 : null);

/**
 * The Timers tab's countdown as the screens show it: when it has run out, 0:00 for a few seconds
 * and then null (no timer), until it's started or reset.
 */
export function shownTimer(t: TimerState, now: number): number | null {
  if (!t.running && t.endedAt != null) return afterEnd(t.endedAt, now);
  return timerRemaining(t, now);
}

/** Time left in the live video, for the stage: 0:00 for a few seconds after it ends, then null. */
export function shownVideoClock(clock: VideoClock | undefined, now: number): number | null {
  if (!clock) return null;
  if (clock.endedAt != null && clock.endsAt == null) return afterEnd(clock.endedAt, now);
  const left = clock.endsAt != null ? clock.endsAt - now : clock.remainingMs;
  return left == null ? null : Math.max(0, left);
}

/**
 * Where a video `duration` seconds long is by its clock. One that ran out meanwhile is a moment from
 * its end, to do what it does when done.
 */
export function videoPlace({ endsAt, remainingMs }: VideoClock, duration: number, loop: boolean, now = Date.now()): number {
  if (endsAt === null) return remainingMs === null ? 0 : Math.max(0, duration - remainingMs / 1000);
  const left = (endsAt - now) / 1000;
  if (left > 0 || !duration) return Math.max(0, duration - left);
  return loop ? -left % duration : Math.max(0, duration - 0.05);
}

/**
 * Where a screen should have the live video by now, by the clock it was sent: it may have been turned
 * on partway through it. `key` and `seek` are its background's in the frame.
 */
export function screenPlace(clock: VideoClock | undefined, key: string, seek: { to: number; n: number }, duration: number, loop: boolean) {
  // Still the clock of what was up before, or of none: this one is only just starting.
  if (clock?.key !== key || !Number.isFinite(duration)) return 0;
  // Moved a moment ago, which its clock is about to say.
  return clock.seek === seek.n ? videoPlace(clock, duration, loop) : seek.to;
}

/**
 * Time left on the Timers tab's countdown. It stops at 0:00 (there's no overtime). A countdown to
 * a time of day has no length of its own: until it's started it shows the time left until then.
 */
export function timerRemaining(t: TimerState, now: number): number {
  if (t.running && t.endsAt != null) return Math.max(0, t.endsAt - now);
  if (t.mode === 'toTime') return nextOccurrence(t.targetTime, now) - now;
  return Math.max(0, t.remainingMs);
}
