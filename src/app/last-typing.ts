import type { Engine } from '@/commands';
import { isLive } from '@/model';

/** An item's text as typed just before a page closed. */
interface Typed {
  id: string;
  /** The item's `updatedAt` before this typing: only that version is replaced. */
  base: number;
  /** When it was typed, so a later edit on another device still wins. */
  at: number;
  content: string;
  note: string;
}

export interface LastTyping {
  /** Where it is kept: tabs hear of a change to it as a `storage` event. */
  key: string;
  /** Save what is being typed as the page closes; `flush` hands it to the engine. */
  save(flush: () => void): void;
  /** Put back typing the database missed. An item saved or changed since keeps what it has. */
  restore(): Promise<void>;
}

/**
 * A closing page drops writes to the database it has only just started. So
 * the last typing also goes to localStorage, which writes at once, until the
 * next start (or another open tab) has put it in the database.
 */
export function createLastTyping(engine: Engine, key: string, storage: () => Storage | null = () => globalThis.localStorage ?? null): LastTyping {
  // Reading `localStorage` itself throws where the browser blocks it; the app works without it.
  const read = (): Typed[] => {
    try {
      const v = JSON.parse(storage()?.getItem(key) ?? '[]') as unknown;
      return Array.isArray(v) ? (v as Typed[]) : [];
    } catch {
      return [];
    }
  };
  const write = (typed: Typed[]) => {
    try {
      if (typed.length > 0) storage()?.setItem(key, JSON.stringify(typed));
      else storage()?.removeItem(key);
    } catch {
      // Full or blocked: the database may still get it.
    }
  };

  return {
    key,
    save(flush) {
      const typed: Typed[] = [];
      const off = engine.onOperation((op) => {
        for (const { id, before, after } of op.changes)
          if (before && after) typed.push({ id, base: before.updatedAt, at: after.updatedAt, content: after.content, note: after.note });
      });
      flush();
      off();
      // Added to what another tab closing at the same time left.
      if (typed.length > 0) write([...read(), ...typed]);
    },
    async restore() {
      const typed = read();
      if (typed.length === 0) return;
      for (const { id, base, at, content, note } of typed) {
        const node = engine.tree.get(id);
        if (isLive(node) && node.updatedAt === base) engine.applyExternal([{ ...node, content, note, updatedAt: at }], 'restoreTyping', at);
      }
      // Only once the database has it: this page could close early too, and add its own meanwhile.
      await engine.flush();
      const done = new Set(typed.map((t) => JSON.stringify(t)));
      write(read().filter((t) => !done.has(JSON.stringify(t))));
    },
  };
}
