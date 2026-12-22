import { describe, expect, it } from 'vitest';
import type { Node } from '@/model';
import { fixture } from '@/test/helpers';
import { createLastTyping } from './last-typing';

const KEY = 'typing';

/** localStorage in memory; `full` refuses writes. */
function memoryStorage(full = false) {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error('full');
      map.set(k, v);
    },
    removeItem: (k: string) => void map.delete(k),
  } as Storage;
  return { map, storage };
}

/** Two items as they are on disk, and a page that closes while one is being typed in. */
function setup() {
  const f = fixture(['Plant a tree', 'Other']);
  const { map, storage } = memoryStorage();
  const last = createLastTyping(f.engine, KEY, () => storage);
  const onDisk = Object.values(f.ids).map((id) => f.engine.tree.get(id)!);
  const id = f.ids['Plant a tree']!;
  const type = (content: string, item = id) => last.save(() => f.engine.execute({ type: 'updateContent', id: item, content }));
  /** The next start reads the disk, which missed the typing. */
  const restart = () => f.engine.applyPeer(onDisk.map((after) => ({ id: after.id, after })));
  const node = (): Node | undefined => f.engine.tree.get(id);
  return { f, id, map, last, type, restart, node, before: onDisk[0]! };
}

describe('last typing', () => {
  it('puts back a line the database missed, dated when it was typed, and only once', async () => {
    const t = setup();
    t.type('Plant a tree soon');
    const typedAt = t.node()!.updatedAt;
    t.restart();
    expect(t.node()).toEqual(t.before);
    const ops: [string, number][] = [];
    t.f.engine.onOperation((op) => ops.push([op.type, op.timestamp]));
    await t.last.restore();
    expect(t.node()).toEqual({ ...t.before, content: 'Plant a tree soon', updatedAt: typedAt });
    expect(ops).toEqual([['restoreTyping', typedAt]]);
    expect((await t.f.repo.loadAllNodes()).find((n) => n.id === t.id)).toEqual(t.node());
    expect([...t.map]).toEqual([]);
    t.restart();
    await t.last.restore();
    expect(t.node()).toEqual(t.before);
  });

  it('puts back a note', async () => {
    const t = setup();
    t.last.save(() => t.f.engine.execute({ type: 'updateNote', id: t.id, note: 'in spring' }));
    const typedAt = t.node()!.updatedAt;
    t.restart();
    await t.last.restore();
    expect(t.node()).toEqual({ ...t.before, note: 'in spring', updatedAt: typedAt });
  });

  it('keeps what two tabs closing together left', async () => {
    const t = setup();
    t.type('Plant a tree soon');
    t.type('Other too', t.f.ids['Other']);
    t.restart();
    await t.last.restore();
    expect(t.f.kids(null)).toEqual(['Plant a tree soon', 'Other too']);
  });

  it('forgets it only once the database has it, and keeps what is added meanwhile', async () => {
    const t = setup();
    t.type('Plant a tree soon');
    t.restart();
    const kept = t.map.get(KEY);
    const restoring = t.last.restore();
    expect(t.node()!.content).toBe('Plant a tree soon');
    expect(t.map.get(KEY)).toBe(kept);
    const base = t.node()!.updatedAt;
    t.type('Plant a tree sooner');
    await restoring;
    expect(JSON.parse(t.map.get(KEY)!)).toEqual([{ id: t.id, base, at: t.node()!.updatedAt, content: 'Plant a tree sooner', note: '' }]);
  });

  it('leaves an item changed since, deleted or gone', async () => {
    for (const since of [{ content: 'Changed elsewhere', updatedAt: 9_000_000 }, { deletedAt: 9_000_000 }, null]) {
      const t = setup();
      t.type('Plant a tree soon');
      const now = since && { ...t.before, ...since };
      t.f.engine.applyPeer([{ id: t.id, after: now }]);
      await t.last.restore();
      expect(t.node()).toEqual(now ?? undefined);
      expect([...t.map]).toEqual([]);
    }
  });

  it('keeps nothing when nothing was being typed, and ignores junk', async () => {
    const t = setup();
    t.last.save(() => {});
    expect([...t.map]).toEqual([]);
    for (const junk of ['{junk', '"text"']) {
      t.map.set(KEY, junk);
      await t.last.restore();
      expect(t.node()).toEqual(t.before);
    }
  });

  it('still hands typing to the engine where storage is full, missing or blocked', async () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    for (const storage of [() => memoryStorage(true).storage, () => null, blocked]) {
      const t = setup();
      const last = createLastTyping(t.f.engine, KEY, storage);
      last.save(() => t.f.engine.execute({ type: 'updateContent', id: t.id, content: 'Kept' }));
      await last.restore();
      expect(t.node()!.content).toBe('Kept');
    }
  });
});
