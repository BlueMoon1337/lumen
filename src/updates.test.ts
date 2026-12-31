import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCapture } from './capture';
import { useStore } from './store';
import {
  checkForUpdates,
  diskImageError,
  installUpdate,
  looksAtDiskImages,
  newerVersion,
  progressText,
  restartTakes,
  saveToken,
  useUpdates,
} from './updates';

const found = { version: '0.3.0', current: '0.2.0', notes: '- New things', date: '2026-11-01' };

function bridge(overrides: Record<string, unknown> = {}) {
  const b = {
    hasUpdateToken: vi.fn(async () => true),
    setUpdateToken: vi.fn(async () => {}),
    checkUpdate: vi.fn(async () => found),
    installUpdate: vi.fn(async () => {}),
    onUpdateProgress: vi.fn(() => () => {}),
    ...overrides,
  };
  vi.stubGlobal('window', { lumenDesktop: b });
  return b;
}

beforeEach(() => useUpdates.setState({ status: 'idle', hasToken: true, found: null, error: null, progress: null, checkedAt: null }));
afterEach(() => vi.unstubAllGlobals());

describe('Updates', () => {
  it('finds a newer version, and says when Lumen is up to date', async () => {
    const b = bridge();
    await checkForUpdates();
    expect(useUpdates.getState()).toMatchObject({ status: 'available', found });
    b.checkUpdate.mockResolvedValueOnce(null as never);
    await checkForUpdates();
    expect(useUpdates.getState().status).toBe('none');
  });

  it('checks without a token, and again as soon as one is saved', async () => {
    const b = bridge({ hasUpdateToken: vi.fn(async () => true) });
    useUpdates.setState({ hasToken: false });
    await checkForUpdates();
    expect(b.checkUpdate).toHaveBeenCalledTimes(1);
    await saveToken('github_pat_x');
    expect(b.checkUpdate).toHaveBeenCalledTimes(2);
    expect(b.setUpdateToken).toHaveBeenCalledWith('github_pat_x');
    expect(useUpdates.getState()).toMatchObject({ hasToken: true, status: 'available' });
  });

  it('keeps a failed automatic check quiet, and shows one asked for', async () => {
    bridge({ checkUpdate: vi.fn(async () => Promise.reject('Couldn’t reach GitHub')) });
    await checkForUpdates({ quiet: true });
    expect(useUpdates.getState()).toMatchObject({ status: 'idle', error: null });
    await checkForUpdates();
    expect(useUpdates.getState()).toMatchObject({ status: 'error', error: 'Couldn’t reach GitHub' });
  });

  it('installs only an update it found, and reports a failure', async () => {
    const b = bridge({ installUpdate: vi.fn(async () => Promise.reject('signature mismatch')) });
    await installUpdate();
    expect(b.installUpdate).not.toHaveBeenCalled();
    await checkForUpdates();
    await installUpdate();
    expect(b.installUpdate).toHaveBeenCalled();
    expect(useUpdates.getState()).toMatchObject({ status: 'error', error: 'signature mismatch' });
  });

  it('shows download progress in megabytes', () => {
    expect(progressText({ received: 12_345_678, total: 40_100_000 })).toBe('12.3 MB of 40.1 MB');
    expect(progressText({ received: 1_000_000, total: null })).toBe('1.0 MB');
  });
});

describe('Restarting for an update', () => {
  it('says what it takes away', () => {
    const { live } = useStore.getState();
    const now = (on: Partial<typeof live>, recording = false) => {
      useStore.setState({ live: { ...live, ...on } });
      useCapture.setState({ recording });
      return restartTakes();
    };
    const slide = { presentationId: 'p', index: 0 };
    expect(now({})).toBe('');
    expect(now({ slide })).toBe(', which takes everything off the screens');
    expect(now({ audioId: 'song' })).toBe(', which stops the music');
    expect(now({}, true)).toBe(', which stops the recording');
    expect(now({ slide, audioId: 'song' }, true)).toBe(', which takes everything off the screens and stops the music and the recording');
    expect(now({})).toBe('');
  });
});

describe('Installing from a disk image', () => {
  it('compares versions by their numbers', () => {
    expect(newerVersion('1.0.10', '1.0.9')).toBe(true);
    expect(newerVersion('1.0.9', '1.0.10')).toBe(false);
    expect(newerVersion('1.1', '1.0.99')).toBe(true);
    expect(newerVersion('1.0', '1.0.0')).toBe(false);
  });

  it('looks at a disk image first only on an app that closes it again', () => {
    expect(looksAtDiskImages('1.0.38')).toBe(false);
    expect(looksAtDiskImages('1.0.54')).toBe(false);
    expect(looksAtDiskImages('1.0.56')).toBe(true);
    expect(looksAtDiskImages('1.1.0')).toBe(true);
    // Not known (yet): the way that works on every app.
    expect(looksAtDiskImages(undefined)).toBe(false);
  });

  it('says what to do about a disk image that’s open already', () => {
    const busy = diskImageError('That disk image couldn’t be opened: hdiutil: attach failed - Resource busy');
    expect(busy).toContain('restart the Mac');
    expect(busy).not.toContain('hdiutil');
    expect(diskImageError('There’s no Lumen on that disk image.')).toBe('There’s no Lumen on that disk image.');
  });
});
