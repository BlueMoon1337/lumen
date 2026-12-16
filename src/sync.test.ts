import { describe, expect, it } from 'vitest';
import { newerSeen } from './sync';

describe('Frames to the screens', () => {
  it('keeps the newer of two frames that arrive the other way round', () => {
    expect(newerSeen(null, 'a', 0)).toBe(false);
    expect(newerSeen({ from: 'a', n: 5 }, 'a', 6)).toBe(false);
    // Sent before the one showing: left out.
    expect(newerSeen({ from: 'a', n: 6 }, 'a', 5)).toBe(true);
    // The same one again (the answer to a new window's hello): nothing to change.
    expect(newerSeen({ from: 'a', n: 6 }, 'a', 6)).toBe(true);
    // From the operator window opened again: its count starts over, and it's shown.
    expect(newerSeen({ from: 'a', n: 60 }, 'b', 1)).toBe(false);
  });
});
