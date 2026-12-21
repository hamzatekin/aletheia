import { deletionRoot, descendantIds, isLive, previousSibling, type Node } from '@/model';
import { moveChildren, orderFor } from './position';
import { ChangeSet } from './changes';
import { Rejection, type CommandContext, type CommandOf, type Effect } from './types';

/** Soft-delete `id` and every live descendant with the same timestamp. */
export function deleteSubtree(ctx: CommandContext, cmd: CommandOf<'deleteSubtree'>): Effect | Rejection {
  const { tree } = ctx;
  const node = tree.get(cmd.id);
  if (!isLive(node)) return new Rejection('node is missing or deleted');
  const cs = new ChangeSet(tree, ctx.now);
  const ids = [cmd.id, ...descendantIds(tree, cmd.id)];
  for (const id of ids) cs.update(id, { deletedAt: ctx.now });
  const focus = focusAfterDelete(ctx, node);
  return { changes: cs.list(), ...(focus ? { focus } : {}) };
}

/**
 * Soft-delete `id` alone: its children move up to its parent and take its
 * slot, keeping their order.
 */
export function deleteNode(ctx: CommandContext, cmd: CommandOf<'deleteNode'>): Effect | Rejection {
  const { tree } = ctx;
  const node = tree.get(cmd.id);
  if (!isLive(node)) return new Rejection('node is missing or deleted');
  const cs = new ChangeSet(tree, ctx.now);

  moveChildren(cs, tree, node.id, node.parentId, { slotOf: node.id });
  cs.update(node.id, { deletedAt: ctx.now });

  const focus = focusAfterDelete(ctx, node);
  return { changes: cs.list(), ...(focus ? { focus } : {}) };
}

/**
 * Bring back a deleted node and everything deleted with it (the same moment,
 * beneath it). If its parent is gone, it comes back at the top of Home.
 */
export function restoreNode(ctx: CommandContext, cmd: CommandOf<'restoreNode'>): Effect | Rejection {
  const { tree } = ctx;
  const node = tree.get(cmd.id);
  if (!node || node.deletedAt === null) return new Rejection('node is missing or not deleted');
  const cs = new ChangeSet(tree, ctx.now);
  const parentGone = node.parentId !== null && !isLive(tree.get(node.parentId));
  cs.update(node.id, parentGone ? { deletedAt: null, parentId: null, order: orderFor(tree, null, 'first')! } : { deletedAt: null });
  for (const n of tree.all()) {
    // Stryker disable next-line ConditionalExpression,LogicalOperator: the id and time checks only skip, cheaply, nodes deletionRoot rejects anyway
    if (n.id !== node.id && n.deletedAt === node.deletedAt && deletionRoot(tree, n).id === node.id) cs.update(n.id, { deletedAt: null });
  }
  return { changes: cs.list() };
}

/** Previous sibling, else the parent, with the caret at the end. */
function focusAfterDelete(ctx: CommandContext, node: Node): Effect['focus'] | null {
  const target = previousSibling(ctx.tree, node.id) ?? node.parentId;
  if (target === null) return null;
  return { id: target, offset: ctx.tree.get(target)!.content.length };
}
