import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Engine } from '@/commands';
import { repairTree, type Node } from '@/model';
import { PEER_OP, REMOTE_OP, type SyncRepository } from '@/persistence/repository';
import { createClock, type Clock } from './clock';
import { entriesForAll, entriesForChanges, mergeEntry, type OutboxEntry } from './outbox';
import { fromWire, GROUPS, overlayPending, tombstone, toWire, type PullResponse, type PushResponse, type ServerNode, type WireNode } from './wire';

type SyncStatus = 'off' | 'idle' | 'syncing' | 'offline' | 'error';

export interface SyncState {
  status: SyncStatus;
  /** This device's sync key, or null when sync is off. */
  key: string | null;
  /** The key this device used before sync was turned off here, to turn it back on. */
  lastKey: string | null;
  lastSyncedAt: number | null;
  /** While the synced notes first download (joining, or carrying on after a restart): how many have arrived so far. */
  download: { received: number } | null;
  error: string | null;
  /** A key from an opened sync link, waiting for the user to confirm joining. */
  pendingJoinKey: string | null;
}

export interface SyncApi {
  createSpace(key: string): Promise<void>;
  /** Resolves true if the space exists. */
  checkSpace(key: string): Promise<boolean>;
  /** Upload nodes. The server skips invalid ones and names them in `rejected`. */
  push(key: string, nodes: WireNode[]): Promise<PushResponse>;
  /** `snapshot` marks a first download into an empty device: 0 to begin, then the one each page returns. */
  pull(key: string, since: number, limit: number, snapshot?: number): Promise<PullResponse>;
}

/** The server answered with an error (as opposed to the network failing). */
export class SyncServerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Where the sync key is saved in the database's meta table. */
export const META_KEY = 'syncKey';
const META_LAST_KEY = 'syncLastKey';
const META_CURSOR = 'syncCursor';
/** Saved while the first download into an emptied device is unfinished, so a restart carries on with it. */
const META_FIRST = 'syncFirstDownload';
interface FirstDownload {
  snapshot: number;
  received: number;
}
const PUSH_BATCH = 200;
/** Stay well under the Worker's request body and D1's statement limits. */
const PUSH_MAX_BYTES = 800_000;
const PULL_PAGE = 500;
/** Longest wait for one request, or for another tab's sync to finish. */
export const SYNC_TIMEOUT_MS = 30_000;

export interface SyncServiceOptions {
  /** The clock the engine stamps edits with; pulled times are fed to it. */
  clock?: Clock;
  /** Wait this long after the last edit before uploading. */
  debounceMs?: number;
  /** Called after joining replaced every local node (rebuild indexes, drop focus). */
  afterReplace?: () => void;
  /**
   * Called just before pulled nodes are applied, with their ids. Save any
   * edit still held elsewhere (the row being typed in) so it counts as local.
   */
  beforeApply?: (ids: readonly string[]) => void;
  /** Runs each sync exclusively, so two tabs never sync at once (Web Locks in a browser). */
  lock?: (work: () => Promise<void>) => Promise<void>;
}

/**
 * Opt-in sync. Local-first: every edit lands in IndexedDB as before, and the
 * repository also notes it in an outbox. A sync uploads the outbox, then
 * downloads everything changed on the server since the last sync, merges it
 * field group by field group (the newest change wins), and repairs the tree
 * if two devices' edits clash (see `repairTree`).
 */
export class SyncService {
  readonly state: StoreApi<SyncState>;
  private readonly clock: Clock;
  private readonly debounceMs: number;
  private readonly afterReplace: () => void;
  private readonly beforeApply: (ids: readonly string[]) => void;
  private readonly lock: (work: () => Promise<void>) => Promise<void>;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** While pulled nodes wait for the outbox read: local edits made meanwhile. */
  private recording: Map<string, OutboxEntry> | null = null;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly engine: Engine,
    private readonly repo: SyncRepository,
    private readonly api: SyncApi,
    opts: SyncServiceOptions = {},
  ) {
    this.clock = opts.clock ?? createClock();
    this.debounceMs = opts.debounceMs ?? 2000;
    this.afterReplace = opts.afterReplace ?? (() => {});
    this.beforeApply = opts.beforeApply ?? (() => {});
    this.lock = opts.lock ?? ((work) => work());
    this.state = createStore<SyncState>(() => ({ status: 'off', key: null, lastKey: null, lastSyncedAt: null, error: null, pendingJoinKey: null, download: null }));
    this.unsubscribe = engine.onOperation((op) => {
      if (op.type === REMOTE_OP || op.type === PEER_OP) return;
      if (this.recording) {
        for (const e of entriesForChanges(op.changes, op.timestamp)) this.recording.set(e.nodeId, mergeEntry(this.recording.get(e.nodeId), e));
      }
      if (this.key) this.schedule();
    });
  }

  private get key(): string | null {
    return this.state.getState().key;
  }

  /** Resume sync if this device has it turned on. */
  async start(): Promise<void> {
    const { key, lastKey } = await this.readKeys();
    this.state.setState({ lastKey });
    if (!key) return;
    this.repo.setTracking(true);
    this.state.setState({ key, status: 'idle' });
    void this.sync();
  }

  /**
   * Another tab turned sync on or off: follow it, without touching the
   * outbox or the notes (that tab already did).
   */
  async reloadKey(): Promise<void> {
    const { key, lastKey } = await this.readKeys();
    if (key === this.key) {
      this.state.setState({ lastKey });
      return;
    }
    this.cancelTimer();
    this.repo.setTracking(key !== null);
    this.state.setState(
      key ? { key, lastKey, status: 'idle', error: null, pendingJoinKey: null } : { key: null, lastKey, status: 'off', error: null, lastSyncedAt: null },
    );
    if (key) void this.sync();
  }

  /** Turn sync on with a new key, uploading this device's notes. Returns the key. */
  async enable(): Promise<string> {
    const key = generateKey();
    await this.api.createSpace(key);
    this.repo.setTracking(true);
    await this.engine.flush();
    await this.repo.enqueue(entriesForAll(this.engine.tree.all()));
    await this.activate(key);
    return key;
  }

  /**
   * Join an existing sync space. `replace` drops this device's notes and takes
   * the synced ones; `merge` uploads this device's notes into the space too.
   */
  async join(key: string, mode: 'replace' | 'merge'): Promise<void> {
    // Getting every synced note can take a while; the page shows progress meanwhile.
    this.state.setState({ download: { received: 0 } });
    try {
      if (!(await this.api.checkSpace(key))) throw new SyncServerError('That sync link is not valid on this server.', 404);
      if (mode === 'replace') {
        this.repo.setTracking(false);
        await this.engine.replaceAll([]);
        await this.repo.clearOutbox();
        this.afterReplace();
      } else {
        await this.engine.flush();
        await this.repo.enqueue(entriesForAll(this.engine.tree.all()));
      }
      this.repo.setTracking(true);
      await this.activate(key, mode === 'replace');
    } finally {
      this.state.setState({ download: null });
    }
  }

  /** The saved key (sync is on) and the key sync had before it was turned off. */
  private async readKeys(): Promise<{ key: string | null; lastKey: string | null }> {
    const key = (await this.repo.getMeta<string>(META_KEY)) ?? null;
    const lastKey = (await this.repo.getMeta<string>(META_LAST_KEY)) ?? null;
    return { key, lastKey };
  }

  /**
   * Save the key and sync from the start of the space's change feed. `empty`:
   * this device has no notes, so it can do without the old deletions.
   */
  private async activate(key: string, empty = false): Promise<void> {
    if (empty) await this.repo.setMeta(META_FIRST, { snapshot: 0, received: 0 } satisfies FirstDownload);
    else await this.repo.deleteMeta(META_FIRST);
    await this.repo.setMeta(META_CURSOR, 0);
    await this.repo.setMeta(META_KEY, key);
    this.state.setState({ key, status: 'idle', error: null, pendingJoinKey: null });
    await this.sync();
  }

  /** Turn sync back on here with the key it had, merging what changed meanwhile. */
  async resume(): Promise<void> {
    const { lastKey } = this.state.getState();
    if (!lastKey) throw new Error('This browser has no earlier sync to turn back on.');
    await this.join(lastKey, 'merge');
  }

  /**
   * Stop syncing on this device. Notes stay here; the server copy is
   * untouched. The key is kept (as `lastKey`) so sync can be turned back on.
   */
  async disable(): Promise<void> {
    this.cancelTimer();
    await this.running;
    const key = this.key;
    this.repo.setTracking(false);
    await this.repo.clearOutbox();
    await this.repo.deleteMeta(META_KEY);
    await this.repo.deleteMeta(META_CURSOR);
    await this.repo.deleteMeta(META_FIRST);
    if (key) await this.repo.setMeta(META_LAST_KEY, key);
    this.state.setState({ key: null, lastKey: key ?? this.state.getState().lastKey, status: 'off', error: null, lastSyncedAt: null });
  }

  setPendingJoin(key: string | null): void {
    this.state.setState({ pendingJoinKey: key });
  }

  /** Sync now. Concurrent calls share one run (plus one more if asked mid-run). */
  sync(): Promise<void> {
    this.cancelTimer();
    if (!this.key) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.runOnce();
        } while (this.again && this.key);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** Run `sync` after edits settle. */
  schedule(): void {
    if (!this.key) return;
    this.cancelTimer();
    this.timer = setTimeout(() => void this.sync(), this.debounceMs);
  }

  destroy(): void {
    this.cancelTimer();
    this.unsubscribe();
  }

  private cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async runOnce(): Promise<void> {
    const key = this.key!;
    this.state.setState({ status: 'syncing' });
    try {
      let pushError: SyncServerError | null = null;
      await this.lock(async () => {
        if (this.key !== key) return;
        // A refused upload must not stop downloads: pull anyway, then report it.
        try {
          await this.pushAll(key);
        } catch (error) {
          if (!(error instanceof SyncServerError)) throw error;
          pushError = error;
        }
        await this.pullAll(key);
        const fixes = repairTree(this.engine.tree, this.clock.now());
        if (fixes.length > 0) {
          this.engine.applyExternal(fixes, 'repair');
          if (!pushError) await this.pushAll(key);
        }
      });
      if (pushError) throw pushError;
      if (this.key === key) this.state.setState({ status: 'idle', error: null, lastSyncedAt: Date.now() });
    } catch (error) {
      if (this.key !== key) return;
      if (error instanceof SyncServerError) this.state.setState({ status: 'error', error: error.message });
      else this.state.setState({ status: 'offline', error: null });
    } finally {
      if (this.state.getState().download) this.state.setState({ download: null });
    }
  }

  private async pushAll(key: string): Promise<void> {
    await this.engine.flush(); // outbox entries are written with the commit
    for (let round = 0; round < 100; round++) {
      const entries = await this.repo.listOutbox(PUSH_BATCH);
      if (entries.length === 0) return;
      const wires: WireNode[] = [];
      const sent = [];
      let bytes = 0;
      for (const e of entries) {
        // The saved copy, not this tab's tree: another tab may have made the change.
        const node = e.node !== undefined ? e.node : (this.engine.tree.get(e.nodeId) ?? null);
        const wire = node ? toWire(node, e.t) : tombstone(e.nodeId, e.t.deleted ?? this.clock.now());
        const size = wire.content.length + wire.note.length + 200;
        if (wires.length > 0 && bytes + size > PUSH_MAX_BYTES) break;
        wires.push(wire);
        sent.push(e);
        bytes += size;
      }
      const { rejected } = await this.api.push(key, wires);
      // Refused nodes are dropped too; retrying them would block every later upload.
      if (rejected && rejected.length > 0) console.warn('sync: the server refused these nodes', rejected);
      await this.repo.ackOutbox(sent);
    }
  }

  private async pullAll(key: string): Promise<void> {
    let cursor = (await this.repo.getMeta<number>(META_CURSOR)) ?? 0;
    let first = await this.repo.getMeta<FirstDownload>(META_FIRST);
    if (first) this.state.setState({ download: { received: first.received } });
    for (;;) {
      const page = await this.api.pull(key, cursor, PULL_PAGE, first?.snapshot);
      if (this.key !== key) return;
      if (first) {
        // Before the nodes land: asking for a new snapshot later could skip the deletion of one of them.
        // A server from before snapshots sends none; then this is an ordinary download.
        first = page.snapshot === undefined ? undefined : { snapshot: page.snapshot, received: first.received + page.nodes.length };
        if (first) await this.repo.setMeta(META_FIRST, first);
        else await this.repo.deleteMeta(META_FIRST);
      }
      await this.applyRemote(page.nodes);
      const { download } = this.state.getState();
      if (download) this.state.setState({ download: { received: download.received + page.nodes.length } });
      await this.engine.flush(); // nodes are on disk before the cursor moves past them
      if (page.cursor !== cursor) {
        cursor = page.cursor;
        await this.repo.setMeta(META_CURSOR, cursor);
      }
      if (!page.more) break;
    }
    // Stryker disable next-line ConditionalExpression: deleting it when it isn't there changes nothing; the check only saves a write per sync
    if (first) await this.repo.deleteMeta(META_FIRST);
  }

  private async applyRemote(remote: readonly ServerNode[]): Promise<void> {
    if (remote.length === 0) return;
    for (const w of remote) for (const g of GROUPS) this.clock.observe(w.t[g] ?? 0);
    const ids = remote.map((n) => n.id);
    // Edits made while the outbox is read count as pending too, or the
    // pulled versions would overwrite them.
    const recorded = new Map<string, OutboxEntry>();
    this.recording = recorded;
    let pending: Map<string, OutboxEntry>;
    try {
      this.beforeApply(ids);
      pending = await this.repo.getOutbox(ids);
    } finally {
      this.recording = null;
    }
    for (const e of recorded.values()) pending.set(e.nodeId, mergeEntry(pending.get(e.nodeId), e));
    const nodes: Node[] = remote.map((w) => {
      const p = pending.get(w.id);
      const local = p?.node !== undefined ? (p.node ?? undefined) : this.engine.tree.get(w.id);
      return overlayPending(fromWire(w), local, p?.t, w.t);
    });
    this.engine.applyExternal(nodes, REMOTE_OP);
  }
}

/** 32 random bytes, base64url. The key is the only credential, so it is long. */
function generateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** `https://host/#sync=KEY`. The key sits in the fragment, which browsers never send to the server. */
export function syncLink(origin: string, key: string): string {
  return `${origin}/#sync=${key}`;
}

/** The key from a sync link's fragment, if there is one. */
export function keyFromHash(hash: string): string | null {
  const m = /(?:^#|&)sync=([A-Za-z0-9_-]{32,})/.exec(hash);
  return m ? m[1]! : null;
}

/**
 * `fetch` that gives up after `ms`, reading the answer included. A phone that
 * suspends the app mid-request can leave it unanswered for ever, and every
 * later sync waits for the running one.
 */
export function fetchWithTimeout(ms: number): typeof fetch {
  return (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(ms) });
}

/**
 * `fetch` that asks again after each of `waits` (ms) while the server answers
 * with an error of its own (5xx): one failed database call there is usually
 * over a moment later. Every sync request is safe to repeat; an upload merged
 * twice changes nothing more, as each change carries its time.
 */
export function fetchWithRetry(fetchFn: typeof fetch, waits: readonly number[] = [1000, 3000]): typeof fetch {
  return async (input, init) => {
    let res = await fetchFn(input, init);
    for (const ms of waits) {
      if (res.status < 500) break;
      await new Promise((r) => setTimeout(r, ms));
      res = await fetchFn(input, init);
    }
    return res;
  };
}

/** The sync API over HTTP (same origin as the app). */
export function httpSyncApi(base = '', fetchFn: typeof fetch = fetchWithRetry(fetchWithTimeout(SYNC_TIMEOUT_MS))): SyncApi {
  const call = async (key: string, method: string, path: string, body?: unknown): Promise<Response> => {
    const init: RequestInit = { method, headers: { Authorization: `Bearer ${key}` } };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { ...init.headers, 'Content-Type': 'application/json' };
    }
    return fetchFn(`${base}/api/sync/${path}`, init);
  };
  const fail = async (res: Response): Promise<never> => {
    let message = `Sync server error (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // not JSON; keep the generic message
    }
    throw new SyncServerError(message, res.status);
  };
  return {
    async createSpace(key) {
      const res = await call(key, 'POST', 'space');
      if (!res.ok) await fail(res);
    },
    async checkSpace(key) {
      const res = await call(key, 'GET', 'space');
      if (res.status === 404) return false;
      if (!res.ok) await fail(res);
      return true;
    },
    async push(key, nodes) {
      const res = await call(key, 'POST', 'push', { nodes });
      if (!res.ok) await fail(res);
      return (await res.json()) as PushResponse;
    },
    async pull(key, since, limit, snapshot) {
      const res = await call(key, 'GET', `pull?since=${since}&limit=${limit}${snapshot === undefined ? '' : `&snapshot=${snapshot}`}`);
      if (!res.ok) await fail(res);
      return (await res.json()) as PullResponse;
    },
  };
}
