import MiniSearch, { type SearchResult } from 'minisearch';
import type { Engine } from '@/commands';
import { plainText } from '@/editor/markdown';
import type { Node, Operation } from '@/model';

interface Doc {
  id: string;
  content: string;
  note: string;
}

interface Hit {
  id: string;
  score: number;
}

function toDoc(node: Node): Doc {
  return { id: node.id, content: plainText(node.content), note: node.note };
}

/**
 * Full-text index over content + note, kept current from engine operations.
 * Only live nodes are indexed. Built on first use (or by `warm`), so opening
 * the app doesn't wait for it.
 */
export class SearchIndex {
  private readonly mini = new MiniSearch<Doc>({
    fields: ['content', 'note'],
    storeFields: [],
    searchOptions: { boost: { content: 2 }, prefix: true, fuzzy: 0.2, combineWith: 'AND' },
  });
  private readonly unsubscribe: () => void;
  private built = false;

  constructor(private readonly engine: Engine) {
    const offOperation = engine.onOperation((op) => this.apply(op));
    const offReplace = engine.onReplace(() => (this.built = false));
    this.unsubscribe = () => (offOperation(), offReplace());
  }

  /** Build the index if a change of every node (or no search yet) left it unbuilt. */
  warm(): void {
    if (!this.built) this.rebuild();
  }

  rebuild(): void {
    this.built = true;
    this.mini.removeAll();
    const docs: Doc[] = [];
    for (const node of this.engine.tree.all()) if (node.deletedAt === null) docs.push(toDoc(node));
    this.mini.addAll(docs);
  }

  private apply(op: Operation): void {
    if (!this.built) return;
    for (const { id, after } of op.changes) {
      if (this.mini.has(id)) this.mini.discard(id);
      if (after && after.deletedAt === null) this.mini.add(toDoc(after));
    }
  }

  search(query: string, limit = 20): Hit[] {
    const q = query.trim();
    if (q === '') return [];
    this.warm();
    return this.mini.search(q).slice(0, limit).map((r: SearchResult) => ({ id: r.id as string, score: r.score }));
  }

  /** Rows matching any of `terms`, best first. */
  searchAny(terms: readonly string[], limit = 40): Hit[] {
    if (terms.length === 0) return [];
    this.warm();
    return this.mini
      .search(terms.join(' '), { combineWith: 'OR', prefix: (t) => t.length >= 5, fuzzy: (t) => (t.length >= 6 ? 0.15 : false) })
      .slice(0, limit)
      .map((r: SearchResult) => ({ id: r.id as string, score: r.score }));
  }

  get size(): number {
    this.warm();
    return this.mini.documentCount;
  }

  destroy(): void {
    this.unsubscribe();
    this.built = true; // stays as it is: a later search doesn't read the tree again
  }
}
