import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLastTyping } from '@/app/last-typing';
import { createEngine, type Engine } from '@/commands';
import { newId, type Node } from '@/model';
import { MemoryRepository } from '@/persistence';
import { REMOTE_OP } from '@/persistence/repository';
import { createTreeStore } from '@/store/tree-store';
import { createClock } from '@/sync/clock';
import { httpSyncApi, SyncServerError, SyncService, type SyncApi, type SyncServiceOptions } from '@/sync/service';
import { NO_TIMES, type PullResponse, type WireNode } from '@/sync/wire';
import { handleSync, KEEP_DELETED_MS, MAX_FUTURE_MS, resetSchemaCache, type SqlDatabase } from './sync';
import { sqliteD1 } from './testing/sqlite-d1';

const KEY_A = 'a'.repeat(43);
const KEY_B = 'b'.repeat(43);

let db: SqlDatabase;
let maxSpaces = '1';
beforeEach(() => {
  resetSchemaCache();
  db = sqliteD1();
  maxSpaces = '1';
});
afterEach(() => {
  vi.useRealTimers();
});

/** fetch() that goes straight into the Worker's handler. */
const serverFetch: typeof fetch = async (input, init) => {
  const request = new Request(new URL(String(input), 'https://aletheia.test'), init);
  return handleSync(request, { DB: db, SYNC_MAX_SPACES: maxSpaces });
};
const api = (): SyncApi => httpSyncApi('', serverFetch);

function call(method: string, path: string, key: string | null, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  return serverFetch(`/api/sync/${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
}

function wire(id: string, fields: Partial<WireNode> = {}): WireNode {
  return { id, parentId: null, order: 'a0', content: '', note: '', collapsed: false, createdAt: 1, deletedAt: null, t: { ...NO_TIMES }, ...fields };
}

describe('sync server', () => {
  it('needs a long key, and the first key owns a one-space deployment', async () => {
    expect((await call('POST', 'space', null)).status).toBe(401);
    expect((await call('POST', 'space', 'short')).status).toBe(401);
    expect((await call('GET', 'pull', KEY_A)).status).toBe(404);
    expect(await (await call('POST', 'space', KEY_A)).json()).toEqual({ created: true });
    expect(await (await call('POST', 'space', KEY_A)).json()).toEqual({ created: false });
    expect((await call('POST', 'space', KEY_B)).status).toBe(403);
    maxSpaces = '2';
    expect((await call('POST', 'space', KEY_B)).status).toBe(200);
  });

  it('keeps spaces apart', async () => {
    maxSpaces = '2';
    await call('POST', 'space', KEY_A);
    await call('POST', 'space', KEY_B);
    await call('POST', 'push', KEY_A, { nodes: [wire('n1', { content: 'secret', t: { ...NO_TIMES, content: 5 } })] });
    const b = (await (await call('GET', 'pull?since=0', KEY_B)).json()) as PullResponse;
    expect(b.nodes).toEqual([]);
  });

  it('merges each field group by its own time', async () => {
    await call('POST', 'space', KEY_A);
    const base = { content: 1, note: 1, pos: 1, collapsed: 1, starred: 1, completed: 1, format: 1, deleted: 1 };
    await call('POST', 'push', KEY_A, { nodes: [wire('n', { content: 'v1', note: 'n1', order: 'a0', t: base })] });
    // Device 1 edits the text at t=10; device 2 moved it at t=5 and edited the text earlier (t=3).
    await call('POST', 'push', KEY_A, { nodes: [wire('n', { content: 'text from 1', order: 'a0', t: { ...NO_TIMES, content: 10 } })] });
    await call('POST', 'push', KEY_A, {
      nodes: [wire('n', { content: 'older text from 2', parentId: 'p', order: 'b0', t: { ...NO_TIMES, content: 3, pos: 5 } })],
    });
    const { nodes, cursor, more } = (await (await call('GET', 'pull?since=0', KEY_A)).json()) as PullResponse;
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({ content: 'text from 1', note: 'n1', parentId: 'p', order: 'b0', t: { content: 10, note: 1, pos: 5 } });
    expect(cursor).toBe(3);
    expect(more).toBe(false);
  });

  it('pages the change feed', async () => {
    await call('POST', 'space', KEY_A);
    const nodes = Array.from({ length: 7 }, (_, i) => wire(`n${i}`, { t: { ...NO_TIMES, content: 1 } }));
    await call('POST', 'push', KEY_A, { nodes });
    const p1 = (await (await call('GET', 'pull?since=0&limit=5', KEY_A)).json()) as PullResponse;
    expect(p1.nodes.map((n) => n.id)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
    expect(p1.more).toBe(true);
    const p2 = (await (await call('GET', `pull?since=${p1.cursor}&limit=5`, KEY_A)).json()) as PullResponse;
    expect(p2.nodes.map((n) => n.id)).toEqual(['n5', 'n6']);
    expect(p2.more).toBe(false);
  });

  it('a first download leaves out nodes deleted long ago, except those that changed after it began', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = 1_700_000_000_000;
    vi.setSystemTime(now);
    expect(KEEP_DELETED_MS).toBe(2_592_000_000); // 30 days
    const cut = now - KEEP_DELETED_MS;
    const live = (id: string) => wire(id, { t: { ...NO_TIMES, content: 1 } });
    const gone = (id: string, at: number) => wire(id, { deletedAt: at, t: { ...NO_TIMES, deleted: at } });
    const pull = async (query: string) => {
      const { nodes, ...rest } = (await (await call('GET', `pull?${query}`, KEY_A)).json()) as PullResponse;
      return { ids: nodes.map((n) => n.id), ...rest };
    };
    await call('POST', 'space', KEY_A);
    await call('POST', 'push', KEY_A, { nodes: [live('a'), gone('old', cut - 1), gone('recent', cut), live('b'), live('c'), gone('old2', 5)] });
    expect(await pull('since=0&limit=3&snapshot=0')).toEqual({ ids: ['a', 'recent', 'b'], cursor: 4, more: true, snapshot: 6 });
    // A device back from months offline uploads an old deletion of a node this one just downloaded.
    await call('POST', 'push', KEY_A, { nodes: [gone('a', 7)] });
    expect(await pull('since=4&limit=3&snapshot=6')).toEqual({ ids: ['c', 'a'], cursor: 7, more: false, snapshot: 6 });
    // Nothing left to send: the cursor still moves past what was skipped.
    expect(await pull('since=5&limit=3&snapshot=6')).toEqual({ ids: ['a'], cursor: 7, more: false, snapshot: 6 });
    expect(await pull('since=7&limit=3&snapshot=9')).toEqual({ ids: [], cursor: 9, more: false, snapshot: 9 });
    // Every other download gets every node, as before.
    expect(await pull('since=0&limit=10')).toEqual({ ids: ['old', 'recent', 'b', 'c', 'old2', 'a'], cursor: 7, more: false });
  });

  it('rejects malformed pushes', async () => {
    await call('POST', 'space', KEY_A);
    expect((await call('POST', 'push', KEY_A, { nope: 1 })).status).toBe(400);
  });

  it('skips invalid nodes but keeps the valid ones in the same push', async () => {
    await call('POST', 'space', KEY_A);
    const res = await call('POST', 'push', KEY_A, { nodes: [{ id: 'bad' }, wire('good', { content: 'ok', t: { ...NO_TIMES, content: 1 } })] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rejected: ['bad'] });
    const pulled = (await (await call('GET', 'pull?since=0', KEY_A)).json()) as PullResponse;
    expect(pulled.nodes.map((n) => n.content)).toEqual(['ok']);
  });

  it('pulls change times from a clock that runs ahead back to the server time', async () => {
    // The server's clock is set by hand: on the real one, both pushes can land in the same millisecond.
    vi.useFakeTimers({ toFake: ['Date'] });
    const server = 1_700_000_000_000;
    vi.setSystemTime(server);
    await call('POST', 'space', KEY_A);
    await call('POST', 'push', KEY_A, { nodes: [wire('n', { content: 'fast clock', t: { ...NO_TIMES, content: server + 3_600_000 } })] });
    const pulled = (await (await call('GET', 'pull?since=0', KEY_A)).json()) as PullResponse;
    expect(pulled.nodes[0]!.t.content).toBe(server + MAX_FUTURE_MS);
    // So an edit from a correct clock wins once the server's time has passed the capped time.
    vi.setSystemTime(server + MAX_FUTURE_MS + 1000);
    await call('POST', 'push', KEY_A, { nodes: [wire('n', { content: 'later', t: { ...NO_TIMES, content: Date.now() } })] });
    const again = (await (await call('GET', 'pull?since=0', KEY_A)).json()) as PullResponse;
    expect(again.nodes[0]!.content).toBe('later');
  });
});

// --- two devices ---

interface Device {
  engine: Engine;
  repo: MemoryRepository;
  sync: SyncService;
  create(content: string, parentId?: string | null): string;
  shape(): unknown[];
  find(content: string): Node;
}

/** A device (or a tab, when given another device's repository) whose wall clock starts at `start`. */
function device(start: number, repo = new MemoryRepository(), opts: SyncServiceOptions & { api?: SyncApi } = {}): Device {
  let t = start;
  const clock = createClock(() => (t += 1000));
  const engine = createEngine({ store: createTreeStore(), repository: repo, now: clock.now });
  const sync = new SyncService(engine, repo, opts.api ?? api(), { clock, debounceMs: 60_000, ...opts });
  const d: Device = {
    engine,
    repo,
    sync,
    create(content, parentId = null) {
      const id = newId();
      const r = engine.execute({ type: 'createNode', id, parentId, content, at: 'last' });
      if (!r.ok) throw new Error(r.reason);
      return id;
    },
    shape() {
      const walk = (parent: string | null): unknown[] =>
        engine.tree.children(parent).map((id) => {
          const kids = walk(id);
          const label = engine.tree.get(id)!.content;
          return kids.length > 0 ? [label, kids] : label;
        });
      return walk(null);
    },
    find(content) {
      const n = [...engine.tree.all()].find((x) => x.content === content && x.deletedAt === null);
      if (!n) throw new Error(`no live node "${content}"`);
      return n;
    },
  };
  return d;
}

async function syncBoth(a: Device, b: Device): Promise<void> {
  await a.sync.sync();
  await b.sync.sync();
  await a.sync.sync();
}

describe('sync between two devices', () => {
  it('a joining device (replace) gets the same outline, then edits flow both ways', async () => {
    const a = device(1_000_000);
    const p = a.create('Projects');
    a.create('Write', p);
    a.create('Read', p);
    a.create('Someday');
    const key = await a.sync.enable();

    const b = device(2_000_000);
    b.create('sample from first run');
    await b.sync.join(key, 'replace');
    expect(b.shape()).toEqual([['Projects', ['Write', 'Read']], 'Someday']);

    b.engine.execute({ type: 'updateContent', id: b.find('Read').id, content: 'Read more' });
    await syncBoth(a, b);
    expect(a.shape()).toEqual([['Projects', ['Write', 'Read more']], 'Someday']);
    expect(a.sync.state.getState().status).toBe('idle');
    expect(a.repo.outbox.size).toBe(0);
    expect(b.repo.outbox.size).toBe(0);
  });

  it('a device joining with replace does not get old deletions; one joining with merge still loses what they deleted', async () => {
    const a = device(1_000_000);
    const [keep, old] = [a.create('keep'), a.create('old')];
    const key = await a.sync.enable();
    // The same notes, copied before the deletion.
    const copy = new MemoryRepository();
    await copy.replaceAllNodes([...a.engine.tree.all()]);
    a.engine.execute({ type: 'deleteSubtree', id: old });
    await a.sync.sync();

    const b = device(1_000_000);
    await b.sync.join(key, 'replace');
    expect([...b.engine.tree.all()].map((n) => n.id)).toEqual([keep]);

    const c = device(1_000_000, copy);
    await c.engine.load();
    await c.sync.join(key, 'merge');
    expect(c.shape()).toEqual(['keep']);
    expect(c.engine.tree.get(old)!.deletedAt).not.toBeNull();
  });

  it('merge-join keeps both devices notes', async () => {
    const a = device(1_000_000);
    a.create('from A');
    const key = await a.sync.enable();
    const b = device(2_000_000);
    b.create('from B');
    await b.sync.join(key, 'merge');
    await a.sync.sync();
    expect(new Set(a.shape())).toEqual(new Set(['from A', 'from B']));
    expect(new Set(b.shape())).toEqual(new Set(['from A', 'from B']));
  });

  it('text edited on one device and the node moved on the other: both survive', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const box = a.create('Box');
    const key = await a.sync.enable();
    const b = device(2_000_000);
    await b.sync.join(key, 'replace');

    a.engine.execute({ type: 'updateContent', id: x, content: 'X edited on A' });
    b.engine.execute({ type: 'moveNode', id: x, parentId: box, at: 'last' });
    await syncBoth(a, b);
    expect(a.shape()).toEqual([['Box', ['X edited on A']]]);
    expect(b.shape()).toEqual(a.shape());
  });

  it('the same text edited on both: the later edit wins everywhere', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const key = await a.sync.enable();
    const b = device(2_000_000); // B's clock is ahead, so B's edit is later
    await b.sync.join(key, 'replace');
    b.engine.execute({ type: 'updateContent', id: x, content: 'from B' });
    a.engine.execute({ type: 'updateContent', id: x, content: 'from A' });
    await syncBoth(a, b);
    expect(a.shape()).toEqual(['from B']);
    expect(b.shape()).toEqual(['from B']);
  });

  it('a parent deleted on one device while a child is added on the other comes back with the child', async () => {
    const a = device(1_000_000);
    const p = a.create('Parent');
    a.create('old child', p);
    const key = await a.sync.enable();
    const b = device(2_000_000);
    await b.sync.join(key, 'replace');

    a.engine.execute({ type: 'deleteSubtree', id: p });
    b.create('new child', p);
    await syncBoth(a, b);
    await b.sync.sync();
    expect(a.shape()).toEqual([['Parent', ['new child']]]);
    expect(b.shape()).toEqual(a.shape());
  });

  it('crossed moves that would make a cycle are repaired the same way on both devices', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const y = a.create('Y');
    const key = await a.sync.enable();
    const b = device(2_000_000);
    await b.sync.join(key, 'replace');

    a.engine.execute({ type: 'moveNode', id: x, parentId: y, at: 'last' });
    b.engine.execute({ type: 'moveNode', id: y, parentId: x, at: 'last' });
    await syncBoth(a, b);
    await b.sync.sync();
    const shape = a.shape();
    expect(b.shape()).toEqual(shape);
    // One move wins; nothing is lost or left unreachable.
    expect([[['X', ['Y']]], [['Y', ['X']]]]).toContainEqual(shape);
  });

  it('undoing a creation removes the node on the other device too', async () => {
    const a = device(1_000_000);
    a.create('keep');
    const key = await a.sync.enable();
    const b = device(2_000_000);
    await b.sync.join(key, 'replace');
    a.create('oops');
    await a.sync.sync();
    await b.sync.sync();
    expect(b.shape()).toEqual(['keep', 'oops']);
    a.engine.undo();
    await syncBoth(a, b);
    expect(b.shape()).toEqual(['keep']);
  });

  it('downloads large outlines in pages', async () => {
    const a = device(1_000_000);
    for (let i = 0; i < 1234; i++) a.create(`n${i}`);
    const key = await a.sync.enable();
    const b = device(2_000_000);
    const counts: number[] = [];
    b.sync.state.subscribe((st) => {
      if (st.download) counts.push(st.download.received);
    });
    await b.sync.join(key, 'replace');
    expect(b.shape()).toHaveLength(1234);
    // Progress for the page to show while joining, cleared when done.
    expect(counts).toEqual(expect.arrayContaining([0, 500, 1000, 1234]));
    expect(b.sync.state.getState().download).toBeNull();
    expect(b.shape()).toEqual(a.shape());
  });

  it('an edit made while a download is in flight is not overwritten', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const key = await a.sync.enable();
    const b = device(2_000_000);
    await b.sync.join(key, 'replace');
    b.engine.execute({ type: 'updateContent', id: x, content: 'B typed this' });
    // B has not uploaded yet; A's older edit arrives first.
    a.engine.execute({ type: 'updateContent', id: x, content: 'A older' });
    await a.sync.sync();
    await b.engine.flush();
    const pending = await b.repo.listOutbox(10);
    expect(pending.map((e) => e.nodeId)).toEqual([x]);
    await syncBoth(a, b);
    expect(b.shape()).toEqual(['B typed this']);
    expect(a.shape()).toEqual(['B typed this']);
  });

  it('turning sync off stops recording changes', async () => {
    const a = device(1_000_000);
    a.create('X');
    await a.sync.enable();
    await a.sync.disable();
    a.create('Y');
    await a.engine.flush();
    expect(a.repo.outbox.size).toBe(0);
    expect(a.sync.state.getState().status).toBe('off');
  });

  it('reports a bad link without touching local notes', async () => {
    const a = device(1_000_000);
    a.create('X');
    await a.sync.enable();
    const b = device(2_000_000);
    b.create('mine');
    await expect(b.sync.join(KEY_B, 'replace')).rejects.toThrow(/not valid/);
    expect(b.shape()).toEqual(['mine']);
  });
});

/** A second tab of `d`'s browser: same storage, its own copy of the tree in memory. */
async function openTab(d: Device, start: number, opts: SyncServiceOptions = {}): Promise<Device> {
  const t = device(start, d.repo, opts);
  await t.engine.load();
  await t.sync.start();
  await t.sync.sync();
  return t;
}

describe('robustness', () => {
  it('a tab with an old copy of a node uploads the saved version, not its own', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const key = await a.sync.enable();
    const tab = await openTab(a, 1_500_000);
    // The first tab edits; the other tab still shows "X" and runs the next sync.
    a.engine.execute({ type: 'updateContent', id: x, content: 'edited in the first tab' });
    await a.engine.flush();
    await tab.sync.sync();
    const phone = device(2_000_000);
    await phone.sync.join(key, 'replace');
    expect(phone.shape()).toEqual(['edited in the first tab']);
  });

  it('reload shows what another tab saved, and keeps edits made while reading', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const y = a.create('Y');
    await a.engine.flush();
    const tab = device(1_500_000, a.repo);
    await tab.engine.load();
    a.engine.execute({ type: 'updateContent', id: x, content: 'X from the first tab' });
    a.engine.execute({ type: 'deleteSubtree', id: y });
    a.create('Z');
    await a.engine.flush();
    await tab.engine.reload();
    expect(tab.shape()).toEqual(a.shape());
    // Peer changes are shown, not saved again or queued for upload.
    expect(tab.engine.canUndo()).toBe(false);
  });

  it('applyPeer removes nodes and skips identical ones', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const node = a.engine.tree.get(x)!;
    expect(a.engine.applyPeer([{ id: x, after: node }])).toBeNull();
    a.engine.applyPeer([{ id: x, after: null }]);
    expect(a.shape()).toEqual([]);
  });

  it('an edit made after seeing a change wins, even from a device whose clock is behind', async () => {
    const a = device(2_000_000); // A's clock is ahead
    const x = a.create('X');
    const key = await a.sync.enable();
    a.engine.execute({ type: 'updateContent', id: x, content: 'from A' });
    await a.sync.sync();
    const b = device(1_000_000); // B's clock is far behind
    await b.sync.join(key, 'replace');
    b.engine.execute({ type: 'updateContent', id: x, content: 'B edited after seeing A' });
    await syncBoth(a, b);
    expect(a.shape()).toEqual(['B edited after seeing A']);
    expect(b.shape()).toEqual(['B edited after seeing A']);
  });

  it('downloads still run when an upload is refused, and the error is shown', async () => {
    const a = device(1_000_000);
    const key = await a.sync.enable();
    const failing: SyncApi = {
      ...api(),
      push: async () => {
        throw new SyncServerError('too big', 413);
      },
    };
    const b = device(2_000_000, new MemoryRepository(), { api: failing });
    await b.sync.join(key, 'replace');
    b.create('stuck on B');
    a.create('from A');
    await a.sync.sync();
    await b.sync.sync();
    expect(b.shape()).toEqual(['stuck on B', 'from A']);
    expect(b.sync.state.getState()).toMatchObject({ status: 'error', error: 'too big' });
    expect(b.repo.outbox.size).toBe(1);
  });

  it('text saved just before a pulled change lands is kept', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const key = await a.sync.enable();
    // B's editor holds unsaved typing; beforeApply saves it (as the app's editor does).
    let typing: string | null = null;
    let bEngine: Engine | null = null;
    const b = device(2_000_000, new MemoryRepository(), {
      beforeApply: (ids) => {
        if (typing !== null && ids.includes(x)) bEngine!.execute({ type: 'updateContent', id: x, content: typing });
        typing = null;
      },
    });
    bEngine = b.engine;
    await b.sync.join(key, 'replace');
    a.engine.execute({ type: 'updateContent', id: x, content: 'A older' });
    await a.sync.sync();
    typing = 'B was typing this';
    await b.sync.sync();
    expect(b.shape()).toEqual(['B was typing this']);
    await syncBoth(a, b);
    expect(a.shape()).toEqual(['B was typing this']);
  });

  it('typing put back after a restart does not beat an edit made on another device since', async () => {
    const phone = device(1_000_000);
    const x = phone.create('X');
    const y = phone.create('Y');
    const key = await phone.sync.enable();
    const desktop = device(2_000_000);
    await desktop.sync.join(key, 'replace');
    // The phone app closes while both are being typed in, and its database misses it.
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } as Storage;
    const onDisk = [x, y].map((id) => phone.engine.tree.get(id)!);
    createLastTyping(phone.engine, 'typing', () => storage).save(() => {
      phone.engine.execute({ type: 'updateContent', id: x, content: 'X on the phone' });
      phone.engine.execute({ type: 'updateContent', id: y, content: 'Y on the phone' });
    });
    await phone.engine.flush();
    await phone.repo.commit({ upserts: onDisk, removals: [], operation: { id: newId(), type: REMOTE_OP, input: null, changes: [], timestamp: 1 } });
    await phone.repo.clearOutbox();
    // Later, X is rewritten on the desktop. Later still, the phone starts again.
    desktop.engine.execute({ type: 'updateContent', id: x, content: 'X on the desktop' });
    await desktop.sync.sync();
    const again = device(3_000_000, phone.repo);
    await again.engine.load();
    await again.sync.start();
    expect(again.shape()).toEqual(['X', 'Y']);
    await createLastTyping(again.engine, 'typing', () => storage).restore();
    await syncBoth(again, desktop);
    expect([again.shape(), desktop.shape()]).toEqual([
      ['X on the desktop', 'Y on the phone'],
      ['X on the desktop', 'Y on the phone'],
    ]);
  });

  it('turning sync off keeps the key, so it can be turned back on', async () => {
    const a = device(1_000_000);
    a.create('X');
    const key = await a.sync.enable();
    await a.sync.disable();
    a.create('added while off');
    expect(a.sync.state.getState()).toMatchObject({ status: 'off', lastKey: key });
    await a.sync.resume();
    expect(a.sync.state.getState()).toMatchObject({ status: 'idle', key });
    const b = device(2_000_000);
    await b.sync.join(key, 'replace');
    expect(b.shape()).toEqual(['X', 'added while off']);
  });

  it('the kept key survives a restart', async () => {
    const a = device(1_000_000);
    const key = await a.sync.enable();
    await a.sync.disable();
    const again = device(1_500_000, a.repo);
    await again.sync.start();
    expect(again.sync.state.getState()).toMatchObject({ status: 'off', lastKey: key });
  });

  it('a tab follows another tab turning sync on and off', async () => {
    const a = device(1_000_000);
    const tab = await openTab(a, 1_500_000);
    const key = await a.sync.enable();
    await tab.sync.reloadKey();
    await tab.sync.sync();
    expect(tab.sync.state.getState()).toMatchObject({ status: 'idle', key });
    await a.sync.disable();
    await tab.sync.reloadKey();
    expect(tab.sync.state.getState()).toMatchObject({ status: 'off', key: null, lastKey: key });
  });
});

describe('stars', () => {
  it('sync between devices, and the newer star or unstar wins', async () => {
    const a = device(1_000_000);
    const x = a.create('X');
    const key = await a.sync.enable();
    const b = device(2_000_000);
    await b.sync.join(key, 'replace');
    a.engine.execute({ type: 'toggleStar', id: x, starred: true });
    await syncBoth(a, b);
    expect(b.find('X').starredAt).toBeGreaterThan(0);
    // B unstars later than A's star: that wins on both.
    b.engine.execute({ type: 'toggleStar', id: x, starred: false });
    await syncBoth(a, b);
    expect(a.find('X').starredAt ?? null).toBeNull();
    expect(b.find('X').starredAt ?? null).toBeNull();
  });

  it('accepts pushes from clients that predate stars without touching the star', async () => {
    await call('POST', 'space', KEY_A);
    await call('POST', 'push', KEY_A, { nodes: [wire('n', { content: 'v1', starredAt: 7, t: { ...NO_TIMES, content: 1, starred: 7 } })] });
    const { starredAt: _s, ...old } = wire('n', { content: 'v2', t: { ...NO_TIMES, content: 2 } });
    const { starred: _t, ...oldTimes } = old.t;
    expect((await call('POST', 'push', KEY_A, { nodes: [{ ...old, t: oldTimes }] })).status).toBe(200);
    const pulled = (await (await call('GET', 'pull?since=0', KEY_A)).json()) as PullResponse;
    expect(pulled.nodes[0]).toMatchObject({ content: 'v2', starredAt: 7, t: { starred: 7, content: 2 } });
  });

  it('adds the star columns to a database created before them', async () => {
    await db.batch([
      db.prepare(`CREATE TABLE spaces (id TEXT PRIMARY KEY, seq INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`),
      db.prepare(`CREATE TABLE nodes (
        space TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, created_at INTEGER NOT NULL,
        content TEXT NOT NULL, content_t INTEGER NOT NULL, note TEXT NOT NULL, note_t INTEGER NOT NULL,
        parent_id TEXT, ord TEXT NOT NULL, pos_t INTEGER NOT NULL,
        collapsed INTEGER NOT NULL, collapsed_t INTEGER NOT NULL,
        deleted_at INTEGER, deleted_t INTEGER NOT NULL, PRIMARY KEY (space, id))`),
    ]);
    await call('POST', 'space', KEY_A);
    await call('POST', 'push', KEY_A, { nodes: [wire('n', { starredAt: 5, t: { ...NO_TIMES, content: 1, starred: 5 } })] });
    const pulled = (await (await call('GET', 'pull?since=0', KEY_A)).json()) as PullResponse;
    expect(pulled.nodes[0]).toMatchObject({ starredAt: 5 });
  });
});
