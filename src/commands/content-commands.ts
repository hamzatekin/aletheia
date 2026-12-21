import { isLive, isSelfOrDescendant } from '@/model';
import { ChangeSet, patchNode } from './changes';
import { moveChildren, orderFor } from './position';
import { Rejection, type CommandContext, type CommandOf, type Effect } from './types';

export function createNode(ctx: CommandContext, cmd: CommandOf<'createNode'>): Effect | Rejection {
  const { tree } = ctx;
  if (tree.get(cmd.id)) return new Rejection('node already exists');
  if (cmd.parentId !== null && !isLive(tree.get(cmd.parentId))) return new Rejection('parent is missing or deleted');
  const order = orderFor(tree, cmd.parentId, cmd.at ?? 'last');
  if (order === null) return new Rejection('anchor sibling not found');

  const cs = new ChangeSet(tree, ctx.now);
  cs.create({
    id: cmd.id,
    parentId: cmd.parentId,
    order,
    content: cmd.content ?? '',
    note: cmd.note ?? '',
    collapsed: false,
  });
  return { changes: cs.list(), focus: { id: cmd.id, offset: 0 } };
}

export function updateContent(ctx: CommandContext, cmd: CommandOf<'updateContent'>): Effect | Rejection {
  return patchNode(ctx, cmd.id, (node) => (node.content === cmd.content ? null : { content: cmd.content }));
}

export function updateNote(ctx: CommandContext, cmd: CommandOf<'updateNote'>): Effect | Rejection {
  return patchNode(ctx, cmd.id, (node) => (node.note === cmd.note ? null : { note: cmd.note }));
}

/**
 * Split at the caret.
 * - Caret at the start of a non-empty node: a new empty node is inserted
 *   *above*; the original keeps its content and focus stays on it.
 * - Node is expanded with children: the new node becomes its first child.
 * - Otherwise: the new node becomes the next sibling.
 */
export function splitNode(ctx: CommandContext, cmd: CommandOf<'splitNode'>): Effect | Rejection {
  const { tree } = ctx;
  const node = tree.get(cmd.id);
  if (!isLive(node)) return new Rejection('node is missing or deleted');
  if (tree.get(cmd.newId)) return new Rejection('newId already exists');

  const cs = new ChangeSet(tree, ctx.now);
  const insertAbove = cmd.left === '' && cmd.right !== '';
  const hasVisibleChildren = !node.collapsed && tree.children(node.id).length > 0;

  let parentId: string | null;
  let order: string | null;
  let content: string;
  let focus: Effect['focus'];

  if (insertAbove) {
    parentId = node.parentId;
    order = orderFor(tree, parentId, { before: node.id });
    content = '';
    focus = { id: node.id, offset: 0 };
  } else if (hasVisibleChildren) {
    parentId = node.id;
    order = orderFor(tree, parentId, 'first');
    content = cmd.right;
    focus = { id: cmd.newId, offset: 0 };
  } else {
    parentId = node.parentId;
    order = orderFor(tree, parentId, { after: node.id });
    content = cmd.right;
    focus = { id: cmd.newId, offset: 0 };
  }
  if (order === null) return new Rejection('could not place split node');

  if (!insertAbove && node.content !== cmd.left) cs.update(node.id, { content: cmd.left });
  cs.create({ id: cmd.newId, parentId, order, content, note: '', collapsed: false });

  return { changes: cs.list(), focus };
}

const JOIN_DELIMITERS = ['***', '**', '*', '___', '__', '_', '~~', '`'];

/**
 * Concatenate two inline Markdown strings. A mark closed at the end of `left`
 * and reopened at the start of `right` (as produced by splitting inside it)
 * is joined back into one span: `**ne**` + `**w**` → `**new**`.
 */
export function joinMarkdown(left: string, right: string): string {
  for (const d of JOIN_DELIMITERS) {
    if (left.endsWith(d) && right.startsWith(d)) return left.slice(0, -d.length) + right.slice(d.length);
  }
  return left + right;
}

/**
 * Merge `source` into `target`: target.content += source.content, source's
 * children move under target, source is soft-deleted. When target is the
 * source's parent the children take the source's slot; otherwise they are
 * appended after target's existing children.
 */
export function mergeNodes(ctx: CommandContext, cmd: CommandOf<'mergeNodes'>): Effect | Rejection {
  const { tree } = ctx;
  const source = tree.get(cmd.sourceId);
  const target = tree.get(cmd.targetId);
  if (!isLive(source) || !isLive(target)) return new Rejection('node is missing or deleted');
  if (source.id === target.id) return new Rejection('cannot merge a node into itself');
  if (isSelfOrDescendant(tree, source.id, target.id)) return new Rejection('cannot merge a node into its own descendant');

  const cs = new ChangeSet(tree, ctx.now);
  const caret = target.content.length;
  cs.update(target.id, { content: joinMarkdown(target.content, source.content) });

  moveChildren(cs, tree, source.id, target.id, target.id === source.parentId ? { slotOf: source.id } : 'last');
  cs.update(source.id, { deletedAt: ctx.now });

  return { changes: cs.list(), focus: { id: target.id, offset: caret } };
}
