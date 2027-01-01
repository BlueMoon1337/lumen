import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookupOnline, parseReference, STANDARD_BOOKS, type PassageRange } from './bible';

describe('an online Bible', () => {
  const range = parseReference('John 3:16', STANDARD_BOOKS) as PassageRange;
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('has so long to answer, and its request is given up then', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      signal = init.signal!;
      return new Promise(() => {});
    });
    const late = expect(lookupOnline('kjv', range)).rejects.toThrow('The online Bible service took too long to answer.');
    await vi.advanceTimersByTimeAsync(7900);
    expect(signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await late;
    expect(signal!.aborted).toBe(true);
  });

  it('that answers isn’t given up later', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      signal = init.signal!;
      return { ok: true, json: async () => ({ verses: [{ book_name: 'x', chapter: 3, verse: 16, text: 'Words.' }] }) };
    });
    expect((await lookupOnline('kjv', range)).verses[0]).toMatchObject({ book_name: 'John', text: 'Words.' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal!.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
