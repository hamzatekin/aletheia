import { COLORS, HEADINGS, isLive, isSelfOrDescendant, nextSibling, previousSibling, type TreeReader } from '@/model';
import { ChangeSet, patchNode } from './changes';
import { orderFor } from './position';
import { Rejection, type Command, type CommandContext, type CommandOf, type Effect, type Position } from './types';

function moveTo(
  ctx: CommandContext,
  id: string,
  parentId: string | null,
  at: Position,
  extra?: (cs: ChangeSet) => void,
): Effect | Rejection {
  const { tree } = ctx;
  const node = tree.get(id);
  if (!isLive(node)) return new Rejection('node is missing or deleted');
  if (parentId !== null) {
    if (!isLive(tree.get(parentId))) return new Rejection('target parent is missing or deleted');
    if (isSelfOrDescendant(tree, id, parentId)) return new Rejection('cannot move a node into itself or its descendant');
  }
  const order = orderFor(tree, parentId, at, id);
  if (order === null) return new Rejection('anchor sibling not found');

  const cs = new ChangeSet(tree, ctx.now);
  cs.update(id, { parentId, order });
  extra?.(cs);

  return { changes: cs.list(), focus: { id, offset: 0 } };
}

export function moveNode(ctx: CommandContext, cmd: CommandOf<'moveNode'>): Effect | Rejection {
  return moveTo(ctx, cmd.id, cmd.parentId, cmd.at ?? 'last');
}

/** Become the last child of the previous sibling (which is expanded so the node stays visible). */
export function indent(ctx: CommandContext, cmd: CommandOf<'indent'>): Effect | Rejection {
  const node = ctx.tree.get(cmd.id);
  if (!isLive(node)) return new Rejection('node is missing or deleted');
  const prev = previousSibling(ctx.tree, cmd.id);
  if (prev === null) return new Rejection('cannot indent the first child');
  return moveTo(ctx, cmd.id, prev, 'last', (cs) => {
    if (ctx.tree.get(prev)!.collapsed) cs.update(prev, { collapsed: false });
  });
}

/** Become the sibling right after the current parent. Following siblings stay put. */
export function outdent(ctx: CommandContext, cmd: CommandOf<'outdent'>): Effect | Rejection {
  const node = ctx.tree.get(cmd.id);
  if (!isLive(node)) return new Rejection('node is missing or deleted');
  if (node.parentId === null) return new Rejection('cannot outdent a top-level node');
  const parent = ctx.tree.get(node.parentId)!;
  return moveTo(ctx, cmd.id, parent.parentId, { after: parent.id });
}

export function toggleCollapse(ctx: CommandContext, cmd: CommandOf<'toggleCollapse'>): Effect | Rejection {
  return patchNode(ctx, cmd.id, (node) => {
    const collapsed = cmd.collapsed ?? !node.collapsed;
    return collapsed === node.collapsed ? null : { collapsed };
  });
}

export function toggleStar(ctx: CommandContext, cmd: CommandOf<'toggleStar'>): Effect | Rejection {
  return patchNode(ctx, cmd.id, (node) => {
    const starred = cmd.starred ?? node.starredAt == null;
    return starred === (node.starredAt != null) ? null : { starredAt: starred ? ctx.now : null };
  });
}

export function toggleComplete(ctx: CommandContext, cmd: CommandOf<'toggleComplete'>): Effect | Rejection {
  return patchNode(ctx, cmd.id, (node) => {
    const completed = cmd.completed ?? node.completedAt == null;
    return completed === (node.completedAt != null) ? null : { completedAt: completed ? ctx.now : null };
  });
}

export function setHeading(ctx: CommandContext, cmd: CommandOf<'setHeading'>): Effect | Rejection {
  return patchNode(ctx, cmd.id, (node) => {
    if (cmd.heading !== null && !(HEADINGS as readonly number[]).includes(cmd.heading)) return new Rejection('unknown heading');
    return cmd.heading === (node.heading ?? null) ? null : { heading: cmd.heading };
  });
}

export function setColor(ctx: CommandContext, cmd: CommandOf<'setColor'>): Effect | Rejection {
  return patchNode(ctx, cmd.id, (node) => {
    if (cmd.color !== null && !(COLORS as readonly string[]).includes(cmd.color)) return new Rejection('unknown color');
    return cmd.color === (node.color ?? null) ? null : { color: cmd.color };
  });
}

/** Sibling-order helpers used by Alt+Shift+Up/Down. */
export function moveUpCommand(tree: TreeReader, id: string): Command | null {
  const node = tree.get(id);
  const prev = previousSibling(tree, id);
  if (!node || prev === null) return null;
  return { type: 'moveNode', id, parentId: node.parentId, at: { before: prev } };
}

export function moveDownCommand(tree: TreeReader, id: string): Command | null {
  const node = tree.get(id);
  const next = nextSibling(tree, id);
  if (!node || next === null) return null;
  return { type: 'moveNode', id, parentId: node.parentId, at: { after: next } };
}
