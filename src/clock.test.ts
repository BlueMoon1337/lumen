import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screenPlace } from './clock';
import { buildFrame, mediaKey } from './frame';
import { useStore } from './store';
import type { VideoClock } from './types';

const NOW = 1_800_000_000_000;
const HALF_HOUR = 1800;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the live video on a screen turned on partway through it', () => {
  /** By a clock of the video on this screen, moved twice (to 1:30 the last time). */
  const at = (clock: Partial<VideoClock>, loop = false) =>
    screenPlace(
      { endsAt: null, remainingMs: null, key: 'm:countdown:0', seek: 2, ...clock },
      'm:countdown:0',
      { to: 90, n: 2 },
      HALF_HOUR,
      loop,
    );

  it('is where its clock says', () => {
    // 10 minutes to go, or paused with 5.
    expect(at({ endsAt: NOW + 600_000 })).toBe(1200);
    expect(at({ remainingMs: 300_000 })).toBe(1500);
    // It has ended, and holds its last frame.
    expect(at({ remainingMs: 0, endedAt: NOW - 60_000 })).toBe(HALF_HOUR);
    // A loop has gone round again since.
    expect(at({ endsAt: NOW - 12_000 }, true)).toBe(12);
  });

  it('is at its start, or where it was moved to, until its clock says so', () => {
    // The clock is still what was up before's: another video's, or this one's before it was started again.
    expect(at({ endsAt: NOW + 600_000, key: 'm:waves:0' })).toBe(0);
    expect(at({ endsAt: NOW + 600_000, key: 'm:countdown:1' })).toBe(0);
    expect(at({ key: undefined })).toBe(0);
    expect(screenPlace(undefined, 'm:countdown:0', { to: 90, n: 2 }, HALF_HOUR, false)).toBe(0);
    // Moved a moment ago.
    expect(at({ endsAt: NOW + 600_000, seek: 1 })).toBe(90);
    // One without a length can't be placed by the time it has left.
    const clock = { endsAt: NOW + 600_000, remainingMs: null, key: 'm:countdown:0', seek: 2 };
    expect(screenPlace(clock, 'm:countdown:0', { to: 90, n: 2 }, Infinity, false)).toBe(0);
  });

  it('has another key each time it’s started, which its clock goes by', () => {
    const s = () => useStore.getState();
    useStore.setState({ media: [{ id: 'countdown', name: 'Countdown', kind: 'video', mime: 'video/mp4' }] });
    s().setLiveMedia('countdown');
    const first = mediaKey(s().live);
    expect(buildFrame(s()).background?.key).toBe(first);
    s().restartMedia();
    expect(mediaKey(s().live)).not.toBe(first);
    expect(buildFrame(s()).background?.key).toBe(mediaKey(s().live));
  });
});
