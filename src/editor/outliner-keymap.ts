import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';

/** Structural keys the editor never handles itself; they go to the outline. */
export type OutlineKey =
  | 'enter'
  | 'note'
  | 'indent'
  | 'outdent'
  | 'backspaceAtStart'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'collapse'
  | 'expand'
  | 'moveUp'
  | 'moveDown'
  | 'zoomIn'
  | 'zoomOut'
  | 'escape'
  | 'undo'
  | 'redo'
  | 'slash'
  | 'search'
  | 'selectUp'
  | 'selectDown'
  | 'selectAll'
  | 'complete'
  | 'showCompleted';

export interface OutlinerKeymapStorage {
  /** Set by the outline; returns true when the key was consumed. */
  handler: ((key: OutlineKey) => boolean) | null;
}

declare module '@tiptap/core' {
  interface Storage {
    outlinerKeymap: OutlinerKeymapStorage;
  }
}

export const OutlinerKeymap = Extension.create<Record<string, never>, OutlinerKeymapStorage>({
  name: 'outlinerKeymap',
  priority: 1000,

  addStorage() {
    return { handler: null };
  },

  addKeyboardShortcuts() {
    const send = (key: OutlineKey) => () => this.storage.handler?.(key) ?? false;
    const { editor } = this;
    const atStart = () => editor.state.selection.empty && editor.state.selection.from <= 1;
    const atEnd = () => editor.state.selection.empty && editor.state.selection.to >= editor.state.doc.content.size - 1;
    return {
      Enter: send('enter'),
      'Shift-Enter': send('note'),
      // Like WorkFlowy and Dynalist: Ctrl/⌘+Enter marks the item done, Ctrl/⌘+O shows or hides done items.
      'Mod-Enter': send('complete'),
      'Mod-o': send('showCompleted'),
      Tab: send('indent'),
      'Shift-Tab': send('outdent'),
      Backspace: () => (atStart() ? send('backspaceAtStart')() : false),
      ArrowUp: () => (editor.view.endOfTextblock('up') ? send('up')() : false),
      ArrowDown: () => (editor.view.endOfTextblock('down') ? send('down')() : false),
      ArrowLeft: () => (atStart() ? send('left')() : false),
      ArrowRight: () => (atEnd() ? send('right')() : false),
      // Like WorkFlowy: Shift+arrows select text up to the edge of the node, then whole nodes.
      'Shift-ArrowUp': () => (editor.state.selection.from <= 1 && editor.view.endOfTextblock('up') ? send('selectUp')() : false),
      'Shift-ArrowDown': () =>
        editor.state.selection.to >= editor.state.doc.content.size - 1 && editor.view.endOfTextblock('down') ? send('selectDown')() : false,
      // The first Ctrl+A selects the text; once all of it is selected, the next one selects every node.
      'Mod-a': () => {
        const { from, to } = editor.state.selection;
        return from <= 1 && to >= editor.state.doc.content.size - 1 ? send('selectAll')() : false;
      },
      'Mod-ArrowUp': send('collapse'),
      'Mod-ArrowDown': send('expand'),
      'Alt-Shift-ArrowUp': send('moveUp'),
      'Alt-Shift-ArrowDown': send('moveDown'),
      'Mod-.': send('zoomIn'),
      'Mod-,': send('zoomOut'),
      Escape: send('escape'),
      // ProseMirror swallows Mod-z/y itself (to block native undo), so the
      // outline must receive them here rather than on window.
      'Mod-z': send('undo'),
      'Shift-Mod-z': send('redo'),
      'Mod-y': send('redo'),
      'Mod-k': send('search'),
    };
  },

  addProseMirrorPlugins() {
    const storage = this.storage;
    return [
      new Plugin({
        props: {
          // Open the slash menu on the typed "/" itself rather than its key, so it
          // works on any keyboard layout (Shift/AltGr combos) and on mobile
          // keyboards whose keydown reports no key. The "/" is still inserted;
          // the outline is told once it is in the document, right before the caret.
          handleTextInput: (_view, _from, _to, text) => {
            if (text.endsWith('/')) queueMicrotask(() => storage.handler?.('slash'));
            return false;
          },
        },
      }),
    ];
  },
});
