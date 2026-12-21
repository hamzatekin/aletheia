import { createMemo } from 'solid-js';
import { hasOpenParent } from '@/commands';
import { isFiltering } from '@/search/filter';
import { useSettings } from '@/store/settings-store';
import { useTreeStore } from '@/store/tree-store';
import { useUiStore } from '@/store/ui-store';
import { useOutline } from './outline-context';
import { TOP_ICON } from '@/ui/widgets';

/** The buttons at the top right: collapse / expand all, search this page, tutorial. */
export function PageToolbar() {
  const { engine, ui, actions, rootId, settings } = useOutline();
  const structureVersion = useTreeStore(engine.store, (s) => s.structureVersion);
  const hideCompleted = useSettings(settings, (s) => !s.showCompleted);
  const anyOpen = createMemo(() => {
    structureVersion(); // follows every toggle
    return hasOpenParent(engine.tree, rootId());
  });
  // Only the page's direct children matter: a parent further down shows only under one of them.
  const anyParent = createMemo(() => {
    structureVersion();
    const { tree } = engine;
    return tree.children(rootId()).some((id) => tree.children(id).length > 0 && !(hideCompleted() && tree.get(id)?.completedAt != null));
  });

  const filtering = useUiStore(ui, (s) => isFiltering(s.filter));
  const filterOn = useUiStore(ui, (s) => s.filter !== null);

  return (
    <>
      <button
        type="button"
        onClick={() => actions.toggleAll()}
        onMouseDown={(e) => e.preventDefault()}
        disabled={!anyParent() || filtering()}
        class={[TOP_ICON, 'right-33 text-muted disabled:opacity-40']}
        aria-label={anyOpen() ? 'Collapse all' : 'Expand all'}
        title={(anyOpen() ? 'Collapse all' : 'Expand all') + ' (Ctrl+Shift+.)'}
        data-testid="toggle-all"
        data-state={anyOpen() ? 'open' : 'collapsed'}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d={anyOpen() ? 'm7 20 5-5 5 5M7 4l5 5 5-5' : 'm7 15 5 5 5-5M7 9l5-5 5 5'} />
        </svg>
      </button>
      <button
        type="button"
        onClick={() => (ui.getState().filter ? actions.closeFilter() : actions.openFilter())}
        onMouseDown={(e) => e.preventDefault()}
        class={[TOP_ICON, 'right-23 text-muted']}
        aria-label="Search"
        aria-pressed={filterOn() ? 'true' : 'false'}
        title="Search this page (Ctrl+F). Ctrl+K jumps anywhere."
        data-testid="filter-button"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" />
          <path d="m20 20-4.2-4.2" />
        </svg>
      </button>
      <button
        type="button"
        onClick={() => actions.toggleHelp(true)}
        class={[TOP_ICON, 'right-13 text-[15px] font-semibold text-muted']}
        aria-label="Tutorial"
        title="Tutorial (Ctrl+/)"
      >
        ?
      </button>
    </>
  );
}
