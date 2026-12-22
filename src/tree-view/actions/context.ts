import type { Command, Engine, Outcome } from '@/commands';
import type { EditorSession } from '@/editor/session';
import { ancestorIds, type TreeReader } from '@/model';
import { pageRows, type FilteredRow } from '@/search/filter';
import type { SettingsStore } from '@/store/settings-store';
import type { UiStore } from '@/store/ui-store';
import type { Navigate } from '@/app/routing';

export interface ActionDeps {
  engine: Engine;
  ui: UiStore;
  session: EditorSession;
  /** The zoomed-in node (null: the top level), read when an action runs: the page stays mounted while you zoom. */
  rootId: () => string | null;
  navigate: Navigate;
  settings: SettingsStore;
}

/** What every group of outline actions shares: the dependencies plus row helpers. */
export interface ActionContext extends ActionDeps {
  tree: TreeReader;
  /** Whether done rows are hidden right now (Settings → Show completed off). */
  hideCompleted(): boolean;
  /** The rows on screen, in order: filtered while a search is on. */
  rowsNow(): FilteredRow[];
  previousVisible(id: string): string | null;
  nextVisible(id: string): string | null;
  /** The row above, or the page title from the first row. */
  prevOf(id: string): string | null;
  /** The row below; from the page title, the first row. */
  nextOf(id: string): string | null;
  /** Focus the node an outcome asks for. Always returns true (the key was handled). */
  applyFocus(outcome: Outcome | null): boolean;
  /** Select the rows from `anchor` to `head`, as they are on screen. */
  selectRange(anchor: string, head: string): void;
  /** After collapsing: a caret in a row that is now hidden moves to the row that hides it. */
  keepCaretVisible(): void;
  /** Expand the collapsed nodes among `ids` in one undo step. */
  expandCollapsed(ids: readonly string[]): void;
}

export function createActionContext(deps: ActionDeps): ActionContext {
  const { engine, ui, rootId, settings } = deps;
  const hideCompleted = () => !settings.getState().showCompleted;
  const tree: TreeReader = engine.tree;

  const rowsNow = () => pageRows(tree, rootId(), ui.getState().filter, hideCompleted());
  const previousVisible = (id: string): string | null => {
    const rows = rowsNow();
    const i = rows.findIndex((r) => r.id === id);
    return i > 0 ? rows[i - 1]!.id : null;
  };
  const nextVisible = (id: string): string | null => {
    const rows = rowsNow();
    const i = rows.findIndex((r) => r.id === id);
    return i >= 0 && i < rows.length - 1 ? rows[i + 1]!.id : null;
  };

  return {
    ...deps,
    tree,
    hideCompleted,
    rowsNow,
    previousVisible,
    nextVisible,
    prevOf: (id) => previousVisible(id) ?? rootId(),
    nextOf: (id) => (id === rootId() ? (rowsNow()[0]?.id ?? null) : nextVisible(id)),
    applyFocus(outcome) {
      if (outcome?.ok && outcome.focus) {
        ui.focusNode(outcome.focus.id, { kind: 'offset', offset: outcome.focus.offset });
      }
      return true;
    },
    selectRange(anchor, head) {
      const rows = rowsNow().map((r) => r.id);
      const a = rows.indexOf(anchor);
      const h = rows.indexOf(head);
      if (a < 0 || h < 0) return ui.setSelection(null);
      const ids = new Set(rows.slice(Math.min(a, h), Math.max(a, h) + 1));
      ui.setSelection({ anchor, head, ids });
    },
    keepCaretVisible() {
      const { focus } = ui.getState();
      if (!focus || focus.id === rootId()) return;
      const visible = new Set(rowsNow().map((r) => r.id));
      if (visible.has(focus.id)) return;
      const holder = ancestorIds(tree, focus.id).find((a) => visible.has(a));
      if (holder) ui.focusNode(holder, { kind: 'end' });
      else ui.blur();
    },
    expandCollapsed(ids) {
      const closed = ids.filter((id) => tree.get(id)?.collapsed);
      if (closed.length > 0) engine.batch(closed.map((id): Command => ({ type: 'toggleCollapse', id, collapsed: false })), 'expand');
    },
  };
}
