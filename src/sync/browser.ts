import { keyFromHash, SYNC_TIMEOUT_MS, type SyncService } from './service';

const POLL_MS = 30_000;

/**
 * When to sync in a browser: on start, when the tab becomes visible again,
 * when the network comes back, and every 30s while the tab is visible (to
 * pick up edits from other devices). Edits schedule their own sync.
 */
export function watchBrowser(sync: SyncService): () => void {
  const visible = () => document.visibilityState === 'visible';
  // Shown again: get edits from other devices. Hidden (switching apps on a
  // phone): upload right away.
  const onVisibility = () => void sync.sync();
  const onOnline = () => void sync.sync();
  // A sync link pasted into the address bar of an open tab.
  const onHash = () => {
    const key = takeKeyFromLocation();
    if (key) sync.setPendingJoin(key);
  };
  window.addEventListener('hashchange', onHash);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  const timer = setInterval(() => {
    if (visible() && navigator.onLine) void sync.sync();
  }, POLL_MS);
  // With sync on, ask the browser not to clear this site's storage when the
  // device runs low on space (it would take unsynced edits and the key with it).
  const persist = () => {
    if (sync.state.getState().key) void keepStorage();
  };
  persist();
  const offState = sync.state.subscribe((s, prev) => {
    if (s.key !== prev.key) persist();
  });
  return () => {
    offState();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('hashchange', onHash);
    clearInterval(timer);
  };
}

/** Take a sync key out of the address bar (`#sync=...`), so it is not left in history. */
export function takeKeyFromLocation(): string | null {
  const key = keyFromHash(window.location.hash);
  if (key) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return key;
}

/**
 * Let only one tab of this browser sync at a time. Gives up waiting after `ms`
 * (a frozen tab can keep the lock); work that has started is not cut short.
 */
export function tabLock(name = 'aletheia-sync', ms = SYNC_TIMEOUT_MS): (work: () => Promise<void>) => Promise<void> {
  return (work) => (navigator.locks ? navigator.locks.request(name, { signal: AbortSignal.timeout(ms) }, work) : work());
}

/** Ask for persistent storage (Chrome decides silently; installed apps get it). */
async function keepStorage(): Promise<void> {
  try {
    if (!navigator.storage?.persist || (await navigator.storage.persisted())) return;
    await navigator.storage.persist();
  } catch {
    // Not supported here; storage stays best-effort.
  }
}
