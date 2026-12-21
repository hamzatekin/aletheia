import { afterEach, describe, expect, it, vi } from 'vitest';
import { tabLock } from './browser';

describe('tabLock', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stops waiting for a tab that never lets go, without running the work', async () => {
    const names: string[] = [];
    // Web Locks when another tab holds the lock: only the signal ends the wait.
    const request = (name: string, { signal }: { signal: AbortSignal }) => {
      names.push(name);
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    vi.stubGlobal('navigator', { locks: { request } });
    const work = vi.fn(async () => {});
    await expect(tabLock('a-lock', 20)(work)).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(names).toEqual(['a-lock']);
    expect(work).not.toHaveBeenCalled();
  });

  it('runs the work directly where Web Locks are missing', async () => {
    vi.stubGlobal('navigator', {});
    const work = vi.fn(async () => {});
    await tabLock()(work);
    expect(work).toHaveBeenCalledTimes(1);
  });
});
