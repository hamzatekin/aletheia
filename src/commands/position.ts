import { nextSibling, orderBetween, previousSibling, type TreeReader } from '@/model';
import type { ChangeSet } from './changes';
import type { Position } from './types';

/**
 * Compute a sibling order key for placing a node under `parentId` at `at`.
 * `excludeId` is the node being placed (ignored when it is already a sibling).
 */
export function orderFor(
  tree: TreeReader,
  parentId: string | null,
  at: Position,
  excludeId?: string,
): string | null {
  const sibs = tree.children(parentId).filter((s) => s !== excludeId);
  const keyOf = (id: string | undefined): string | null => (id === undefined ? null : tree.get(id)!.order);

  if (at === 'first') return orderBetween(null, keyOf(sibs[0]));
  if (at === 'last') return orderBetween(keyOf(sibs[sibs.length - 1]), null);
  if ('after' in at) {
    const i = sibs.indexOf(at.after);
    if (i < 0) return null;
    return orderBetween(keyOf(sibs[i]), keyOf(sibs[i + 1]));
  }
  const i = sibs.indexOf(at.before);
  if (i < 0) return null;
  return orderBetween(keyOf(sibs[i - 1]), keyOf(sibs[i]));
}

/**
 * Move the children of `fromId` under `toParentId`, keeping their order: after
 * the children already there, or into the place `slotOf` has among them.
 */
export function moveChildren(cs: ChangeSet, tree: TreeReader, fromId: string, toParentId: string | null, at: 'last' | { slotOf: string }): void {
  const keyOf = (id: string | null | undefined): string | null => (id == null ? null : tree.get(id)!.order);
  let lower = keyOf(at === 'last' ? tree.children(toParentId).at(-1) : previousSibling(tree, at.slotOf));
  const upper = at === 'last' ? null : keyOf(nextSibling(tree, at.slotOf));
  for (const kid of tree.children(fromId)) {
    lower = orderBetween(lower, upper);
    cs.update(kid, { parentId: toParentId, order: lower });
  }
}
