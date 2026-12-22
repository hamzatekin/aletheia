import { flush } from 'solid-js';
import { ancestorIds } from '@/model';
import { toggleFilterRow as toggledFilter } from '@/search/filter';
import type { ActionContext } from './context';

/** The in-place search (Ctrl/⌘+F) that filters the page. */
export function filterActions(ctx: ActionContext) {
  const { ui, session, rootId, tree, expandCollapsed, hideCompleted } = ctx;

  const openFilter = () => {
    session.flush();
    ui.blur();
    ui.setSelection(null);
    if (!ui.getState().filter) ui.setFilter({ query: '', keep: new Set(), open: new Map() });
    // Now, not a frame later: letters typed meanwhile would be lost, or selected and typed over.
    flush();
    const input = document.querySelector<HTMLInputElement>('[data-testid="filter-input"]');
    input?.focus();
    input?.select();
  };

  const closeFilter = () => {
    if (!ui.getState().filter) return;
    const { focus } = ui.getState();
    ui.setFilter(null);
    // The edited row may now sit under a collapsed parent: open the way to it, as the search did.
    const root = rootId();
    if (focus && focus.id !== root) {
      const chain = ancestorIds(tree, focus.id);
      expandCollapsed(root === null ? chain : chain.slice(0, Math.max(0, chain.indexOf(root))));
    }
  };

  const toggleFilterRow = (id: string) => {
    const filter = ui.getState().filter;
    if (!filter) return;
    session.flush();
    ui.setFilter(toggledFilter(tree, rootId(), filter, id, hideCompleted()));
    ctx.keepCaretVisible();
  };

  return { openFilter, closeFilter, toggleFilterRow };
}

export type FilterActions = ReturnType<typeof filterActions>;
