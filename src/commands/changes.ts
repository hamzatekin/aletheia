import { isLive, type Node, type NodeChange, type TreeReader } from '@/model';
import { Rejection, type CommandContext, type Effect } from './types';

type Patch = Partial<Omit<Node, 'id' | 'createdAt'>>;

/**
 * Accumulates node changes for one command. Reads see pending writes, so a
 * command can touch the same node twice and the change stays coalesced.
 */
export class ChangeSet {
  private readonly pending = new Map<string, NodeChange>();

  constructor(
    private readonly tree: TreeReader,
    private readonly now: number,
  ) {}

  current(id: string): Node | undefined {
    const p = this.pending.get(id);
    return p ? (p.after ?? undefined) : this.tree.get(id);
  }

  update(id: string, patch: Patch): Node {
    const before = this.current(id);
    if (!before) throw new Error(`ChangeSet.update: unknown node ${id}`);
    const after: Node = { ...before, ...patch, updatedAt: this.now };
    this.write(id, after);
    return after;
  }

  create(node: Omit<Node, 'createdAt' | 'updatedAt' | 'deletedAt'>): Node {
    if (this.current(node.id)) throw new Error(`ChangeSet.create: node ${node.id} already exists`);
    const after: Node = { ...node, createdAt: this.now, updatedAt: this.now, deletedAt: null };
    this.write(node.id, after);
    return after;
  }

  private write(id: string, after: Node): void {
    const existing = this.pending.get(id);
    if (existing) existing.after = after;
    else this.pending.set(id, { id, before: this.tree.get(id) ?? null, after });
  }

  list(): NodeChange[] {
    return [...this.pending.values()];
  }
}

/** Change fields of one live node. `patch` gives the new values, null when nothing would change, or why it can't. */
export function patchNode(ctx: CommandContext, id: string, patch: (node: Node) => Patch | Rejection | null): Effect | Rejection {
  const node = ctx.tree.get(id);
  if (!isLive(node)) return new Rejection('node is missing or deleted');
  const result = patch(node);
  if (result instanceof Rejection) return result;
  if (result === null) return { changes: [] };
  const cs = new ChangeSet(ctx.tree, ctx.now);
  cs.update(id, result);
  return { changes: cs.list() };
}
