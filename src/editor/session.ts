import { CLIP_TYPE } from '@/io/clipboard';
import { Editor } from '@tiptap/core';
import type { EditorView } from '@tiptap/pm/view';
import type { Engine } from '@/commands';
import type { Caret } from '@/store/ui-store';
import { plainText } from './markdown';
import { getMarkdown, serializeMarkdown, setMarkdown } from './markdown-doc';
import { flushOpenNotes } from './note-flush';
import { lineExtensions } from './line-extensions';
import { OutlinerKeymap, type OutlineKey } from './outliner-keymap';
import { BOTTOM_BAR_CLEARANCE_PX, TOP_BAR_CLEARANCE_PX } from '@/ui/bars';
import { isCoarsePointer } from '@/ui/media';

/** Typing is saved this long after the last keystroke (and on flush). */
export const SAVE_DELAY_MS = 400;

/** Room kept below the caret: on touch screens the editing bar above the keyboard covers the bottom of the window. */
const bottomClearance = () => (isCoarsePointer() ? BOTTOM_BAR_CLEARANCE_PX : 5);

/** Scrolls the page down until `y` (from the top of the window) is above the keyboard and the editing bar. */
export function scrollAboveBars(y: number): void {
  const vv = window.visualViewport;
  const below = y - ((vv ? vv.offsetTop + vv.height : window.innerHeight) - bottomClearance());
  if (below > 0) window.scrollBy(0, below);
}

/**
 * Runs `fn` once the outline has grown to fit a row that just grew, a frame later. Until then the page can be too
 * short to scroll a row at its end above the keyboard.
 */
export const afterOutlineGrows = (fn: () => void): void => void requestAnimationFrame(() => requestAnimationFrame(fn));

/**
 * Editor props that keep the caret clear of the solid bar at the top of the window and, on touch screens, of the
 * editing bar above the keyboard. The bottom is read on each scroll, so a tablet that docks a keyboard follows.
 */
export const CLEAR_OF_BARS = {
  scrollThreshold: {
    top: TOP_BAR_CLEARANCE_PX,
    right: 0,
    get bottom() {
      return isCoarsePointer() ? BOTTOM_BAR_CLEARANCE_PX : 0;
    },
    left: 0,
  },
  scrollMargin: {
    top: TOP_BAR_CLEARANCE_PX,
    right: 5,
    get bottom() {
      return bottomClearance();
    },
    left: 5,
  },
  // ProseMirror scrolls first; where the page was too short for it, the rest follows once the outline has grown.
  handleScrollToSelection: (view: EditorView) => {
    afterOutlineGrows(() => {
      if (!view.isDestroyed && view.hasFocus()) scrollAboveBars(view.coordsAtPos(view.state.selection.head).bottom);
    });
    return false;
  },
};

/**
 * The one Tiptap instance. It is mounted into whichever row is focused and
 * moved on focus change. Content edits are saved through the engine after a
 * short idle delay, and always before any structural command (`flush`).
 */
export class EditorSession {
  readonly editor: Editor;
  /** Node whose content the editor currently holds. */
  nodeId: string | null = null;
  /** Markdown last synchronised with the store (loaded or saved). */
  private known = '';
  /**
   * The editor's own serialization of `known`. Parsing normalises things
   * Markdown cannot express (trailing spaces), so a plain round trip must not
   * count as an edit.
   */
  private loaded = '';
  /** Runs while there is typing not saved yet. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The store's text changed from outside (another tab) while there was unsaved typing, which stays. */
  private missed = false;
  private mounted = false;
  /** Multi-line paste and copied nodes go to the outline (one node per line). */
  pasteHandler: ((text: string, json: string | null) => boolean) | null = null;

  constructor(private readonly engine: Engine) {
    // Undo/redo (or any command) may change the loaded node's content
    // behind the editor's back; reload it so the view matches the store.
    engine.onOperation((op) => {
      if (this.nodeId === null || !this.mounted) return;
      const change = op.changes.find((c) => c.id === this.nodeId);
      if (!change) return;
      const content = change.after?.content;
      if (content === undefined || content === this.known) return;
      if (this.timer !== null) this.missed = true;
      else this.load(this.nodeId, content);
    });
    this.editor = new Editor({
      element: null,
      injectCSS: false,
      extensions: [...lineExtensions, OutlinerKeymap],
      editorProps: {
        attributes: { class: 'node-content outline-none', spellcheck: 'true' },
        ...CLEAR_OF_BARS,
        handlePaste: (_view, event) => {
          const text = event.clipboardData?.getData('text/plain') ?? '';
          const json = event.clipboardData?.getData(CLIP_TYPE) || null;
          return this.pasteHandler?.(text, json) ?? false;
        },
      },
      onUpdate: () => this.schedule(),
    });
  }

  setKeyHandler(handler: ((key: OutlineKey) => boolean) | null): void {
    this.editor.storage.outlinerKeymap.handler = handler;
  }

  /** Called after every editor transaction (typing, selection). Returns unsubscribe. */
  onTransaction(listener: () => void): () => void {
    this.editor.on('transaction', listener);
    return () => {
      this.editor.off('transaction', listener);
    };
  }

  /** Delete text between two document positions (used to remove "/query"). */
  deleteRange(from: number, to: number): void {
    this.editor.commands.deleteRange({ from, to });
  }

  caretPos(): number {
    return this.editor.state.selection.from;
  }

  /** Text between a document position and the caret. */
  textFrom(from: number): string | null {
    const { doc, selection } = this.editor.state;
    if (!selection.empty || selection.from < from || from < 0 || from > doc.content.size) return null;
    return doc.textBetween(from, selection.from, '\n');
  }

  mount(el: HTMLElement): void {
    this.editor.mount(el);
    this.mounted = true;
  }

  unmount(): void {
    this.mounted = false;
    this.editor.unmount();
  }

  /** Load a node's Markdown into the editor (does not save the previous node; call `flush` first). */
  load(id: string, content: string): void {
    this.cancel();
    setMarkdown(this.editor, content); // emits no update, so this schedules no save
    this.nodeId = id;
    this.missed = false;
    this.known = content;
    this.loaded = this.markdown();
  }

  markdown(): string {
    return getMarkdown(this.editor);
  }

  /** Markdown of the text before and after the caret (selection is dropped). */
  split(): { left: string; right: string } {
    const { doc, selection } = this.editor.state;
    const left = serializeMarkdown(doc.cut(0, selection.from), 'line');
    const right = serializeMarkdown(doc.cut(selection.to), 'line');
    return { left, right };
  }

  /** Save now what is being typed: this line if it differs from the store, and any open note. */
  flush(): void {
    flushOpenNotes();
    this.cancel();
    if (this.nodeId === null) return;
    const md = this.markdown();
    if (md === this.loaded) {
      // What was typed was taken back again: show the change it held off.
      if (this.missed) this.load(this.nodeId, this.engine.tree.get(this.nodeId)?.content ?? '');
      return;
    }
    this.missed = false;
    this.known = md;
    this.loaded = md;
    this.engine.execute({ type: 'updateContent', id: this.nodeId, content: md });
  }

  /** Forget unsaved edits (used when a split replaces the content anyway). */
  discard(): void {
    this.cancel();
    this.missed = false;
    this.known = this.markdown();
    this.loaded = this.known;
  }

  isEmpty(): boolean {
    return this.editor.state.doc.textContent.length === 0;
  }

  /** Viewport x of the caret, for keeping the column when moving up/down. */
  caretX(): number {
    return this.editor.view.coordsAtPos(this.editor.state.selection.head).left;
  }

  /** Place the caret and focus the editor. The view must be mounted. */
  placeCaret(caret: Caret): void {
    const { editor } = this;
    const size = editor.state.doc.content.size;
    const end = Math.max(1, size - 1);
    let pos: number;
    switch (caret.kind) {
      case 'start':
        pos = 1;
        break;
      case 'end':
        pos = end;
        break;
      case 'offset':
        pos = Math.min(end, 1 + plainText(this.known.slice(0, caret.offset)).length);
        break;
      case 'line':
      case 'point': {
        const dom = editor.view.dom;
        dom.scrollIntoView({ block: 'nearest' });
        const rect = dom.getBoundingClientRect();
        const x = Math.min(Math.max(caret.x, rect.left + 1), rect.right - 1);
        const y =
          caret.kind === 'point'
            ? Math.min(Math.max(caret.y, rect.top + 1), rect.bottom - 1)
            : caret.line === 'first'
              ? rect.top + 2
              : rect.bottom - 2;
        pos = editor.view.posAtCoords({ left: x, top: y })?.pos ?? end;
        break;
      }
    }
    // Focus synchronously: Tiptap's own focus command defers to the next
    // animation frame, which would drop a keystroke typed right after Enter.
    editor.view.focus();
    if (caret.kind === 'point' && caret.word) {
      // A double-click: select the word under the pointer.
      const $pos = editor.state.doc.resolve(pos);
      const text = $pos.parent.textContent;
      const isWord = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
      let from = $pos.parentOffset;
      let to = from;
      while (isWord(text[from - 1])) from--;
      while (isWord(text[to])) to++;
      editor.commands.setTextSelection({ from: pos - ($pos.parentOffset - from), to: pos + (to - $pos.parentOffset) });
    } else editor.commands.setTextSelection(pos);
    if (caret.kind !== 'line' && caret.kind !== 'point') editor.commands.scrollIntoView();
  }

  private schedule(): void {
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, SAVE_DELAY_MS);
  }

  private cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
