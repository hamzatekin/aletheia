import { flush } from 'solid-js';
import { hasOpenParent, setAllCollapsedCommands } from '@/commands';
import { ancestorIds, isLive, newId } from '@/model';
import type { Caret } from '@/store/ui-store';
import type { ActionContext } from './context';

/** Moving the caret between rows, zooming, collapsing, and undo/redo. */
export function navigationActions(ctx: ActionContext) {
  const { engine, ui, session, rootId, navigate, tree } = ctx;

  const focusPrev = (id: string, caret: Caret) => {
    const prev = ctx.prevOf(id);
    if (prev !== null) ui.focusNode(prev, caret);
  };
  const focusNext = (id: string, caret: Caret) => {
    const next = ctx.nextOf(id);
    if (next !== null) ui.focusNode(next, caret);
  };

  const createFirst = () => {
    const id = newId();
    ctx.applyFocus(engine.execute({ type: 'createNode', id, parentId: rootId(), at: 'first' }));
  };

  const zoomOut = () => {
    const id = rootId();
    if (id === null) return;
    session.flush();
    const root = tree.get(id);
    navigate(root?.parentId ? `/n/${root.parentId}` : '/');
    ui.focusNode(id, { kind: 'end' });
  };

  const setAllCollapsed = (underId: string | null, collapsed: boolean, includeSelf = false) => {
    session.flush();
    const commands = setAllCollapsedCommands(tree, underId, collapsed, includeSelf);
    if (commands.length === 0) return;
    engine.batch(commands, collapsed ? 'collapseAll' : 'expandAll');
    if (collapsed) ctx.keepCaretVisible();
  };

  const toggleCollapsed = (id: string) => {
    session.flush();
    engine.execute({ type: 'toggleCollapse', id });
    ctx.keepCaretVisible();
  };

  const toggleAll = () => {
    const root = rootId();
    setAllCollapsed(root, hasOpenParent(tree, root));
  };

  const undoRedo = (which: 'undo' | 'redo') => {
    session.flush();
    const { focus, selection } = ui.getState();
    const inSelectionMode = focus === null && selection !== null;
    const outcome = which === 'undo' ? engine.undo() : engine.redo();
    if (outcome?.ok && outcome.focus && isLive(tree.get(outcome.focus.id))) {
      if (inSelectionMode) ctx.selectRange(outcome.focus.id, outcome.focus.id);
      // A change on the item whose note you're in leaves the caret in the note, as in Dynalist.
      else if (focus?.field === 'note' && focus.id === outcome.focus.id) ui.focusNode(focus.id, { kind: 'end' }, 'note');
      else ui.focusNode(outcome.focus.id, { kind: 'offset', offset: outcome.focus.offset });
    }
  };

  const revealNode = (id: string) => {
    const node = tree.get(id);
    if (!isLive(node)) return;
    session.flush();
    // Expand collapsed ancestors so the node is visible under its parent.
    ctx.expandCollapsed(ancestorIds(tree, id));
    navigate(node.parentId ? `/n/${node.parentId}` : '/');
    ui.focusNode(id, { kind: 'end' });
  };

  // Through /capture, the app icon's Add to Inbox route, which starts the
  // editor only once the new page is up, so no typed letter goes to this one.
  // Synchronously, so a tap's new editor is focused before the tap ends:
  // phones open the keyboard only for a field focused during the tap.
  const quickAdd = () => {
    session.flush();
    ui.setSelection(null);
    navigate('/capture');
    flush();
  };

  return { focusPrev, focusNext, createFirst, zoomOut, setAllCollapsed, toggleCollapsed, toggleAll, undoRedo, revealNode, quickAdd };
}

export type NavigationActions = ReturnType<typeof navigationActions>;
