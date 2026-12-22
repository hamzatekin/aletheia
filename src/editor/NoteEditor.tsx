import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { useOutline } from '@/tree-view/outline-context';
import { useNode } from '@/tree-view/use-outline';
import { notePrefs, useNotePrefs } from '@/store/note-prefs';
import { RichNoteEditor } from './RichNoteEditor';
import { keepCaretAcrossSwitch } from './caret-handoff';
import { flushNote, registerNoteFlush } from './note-flush';
import { terminalPasteMarkdown } from '@/io/terminal';
import { useFlash } from '@/ui/hooks';
import { afterOutlineGrows, SAVE_DELAY_MS, scrollAboveBars } from './session';

interface Props {
  id: string;
}

/** Edits a note, rendered (default) or as raw Markdown, under the note header. */
export function NoteEditor(props: Props) {
  const raw = useNotePrefs((s) => s.raw);
  return (
    <div class="note-box relative flow-root">
      <NoteHeader id={props.id} />
      <Show when={raw()} fallback={<RichNoteEditor id={props.id} />}>
        <RawNoteEditor id={props.id} />
      </Show>
    </div>
  );
}

const RenderedIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
    <path d="M2 3.5h12M2 8h12M2 12.5h7" />
  </svg>
);
const MarkdownIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4" />
  </svg>
);

/**
 * The icon at the upper right of every expanded note, shown the same way
 * whether the note is being read or edited, so nothing moves when you click
 * in or out. It floats, so the note's first line wraps around it and the note
 * starts right under its node instead of under a header row. It shows the
 * current mode (lines for rendered, <> for Markdown); clicking it switches.
 * `quiet` hides it until the row is hovered. While editing as Markdown it is
 * pinned over the raw textarea instead, which reserves room for it on the right.
 */
export function NoteHeader(props: { id: string; quiet?: boolean }) {
  const raw = useNotePrefs((s) => s.raw);
  const quiet = () => props.quiet ?? false;
  const overlay = () => raw() && !quiet();
  const tip = () => (raw() ? 'Markdown. Click to edit rendered' : 'Rendered. Click to edit as Markdown');
  // Hidden until the row is hovered, except on touch screens, which have no hover.
  const reveal = () => (quiet() ? 'opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100' : '');
  const button = 'flex h-5 w-5 items-center justify-center rounded text-faint transition-opacity hover:bg-hover hover:text-muted';
  return (
    <div class={['note-header flex gap-0.5', overlay() ? 'absolute top-0 right-0 z-[1]' : 'float-right ml-2']} data-testid="note-mode">
      <CopyNoteButton id={props.id} class={[button, reveal()]} />
      <button
        type="button"
        tabindex="-1"
        title={tip()}
        aria-label={tip()}
        aria-pressed={raw() ? 'true' : 'false'}
        data-testid="note-mode-toggle"
        class={[button, reveal()]}
        // Keep focus where it is; an open editor being replaced saves as it unmounts.
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          keepCaretAcrossSwitch();
          // Hold the note's height while one editor replaces the other, so the
          // page (and the virtual list's scroll anchoring) never sees it shrink.
          const box = e.currentTarget.closest<HTMLElement>('.note-box');
          if (box) {
            box.style.minHeight = `${box.getBoundingClientRect().height}px`;
            afterOutlineGrows(() => (box.style.minHeight = ''));
          }
          notePrefs.getState().setRaw(!raw());
        }}
      >
        {raw() ? <MarkdownIcon /> : <RenderedIcon />}
      </button>
    </div>
  );
}

const CopyIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
  </svg>
);
const CheckIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="m3 8.5 3.2 3L13 4.5" />
  </svg>
);

/** Copies the note's Markdown source, whichever way it is shown, and ticks for a moment. */
function CopyNoteButton(props: { id: string; class: JSX.ClassValue }) {
  const { engine } = useOutline();
  const [copied, flashCopied] = useFlash(1200);
  const tip = () => (copied() ? 'Copied' : 'Copy Markdown');
  return (
    <button
      type="button"
      tabindex="-1"
      title={tip()}
      aria-label={tip()}
      data-testid="note-copy"
      class={[props.class, { 'opacity-100!': copied() }]}
      // Keep focus (and the caret) in an open editor.
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        flushNote(props.id);
        const note = engine.tree.get(props.id)?.note ?? '';
        void navigator.clipboard?.writeText(note).then(flashCopied, () => {});
      }}
    >
      {copied() ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

/** The note's Markdown source in an auto-growing textarea. */
function RawNoteEditor(props: Props) {
  const { engine, ui, actions } = useOutline();
  const node = useNode(() => props.id);
  const [text, setText] = createSignal('');
  let el: HTMLTextAreaElement | undefined;
  /** Note text last synchronised with the store. */
  let known = '';
  /** What the textarea holds right now (the `text` signal lags a write until the next flush). */
  let current = '';
  /** Runs while there is typing not saved yet. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The stored note changed from outside (another tab) while there was unsaved typing, which stays. */
  let missed = false;

  const show = (stored: string) => {
    known = stored;
    current = stored;
    missed = false;
    setText(stored);
    // Now, not with the signal: a save before the next flush reads the textarea.
    el!.value = stored;
  };

  const save = (id: string, value: string) => {
    clearTimeout(timer);
    timer = undefined;
    if (value === known) {
      // What was typed was taken back again: show the change it held off.
      if (missed) show(engine.tree.get(id)?.note ?? '');
      return;
    }
    missed = false;
    known = value;
    engine.execute({ type: 'updateNote', id, note: value });
  };

  const measure = () => {
    const box = el!;
    // Measuring collapses the textarea for a moment, which can shorten the page
    // and pull the scroll position up; put it back so nothing jumps.
    const { scrollX, scrollY } = window;
    box.style.height = '0px';
    box.style.height = `${box.scrollHeight}px`;
    if (window.scrollY !== scrollY) window.scrollTo(scrollX, scrollY);
  };
  createEffect(() => text(), measure);

  /** After an edit: saved once typing pauses. The textarea grows to fit, and its end stays on screen while it is typed at. */
  const edited = (box: HTMLTextAreaElement) => {
    const { id } = props;
    current = box.value;
    setText(current);
    clearTimeout(timer);
    timer = setTimeout(() => save(id, current), SAVE_DELAY_MS);
    measure();
    // Growing drops the textarea's own scroll, by which the browser had shown a new last line: show the end.
    if (!box.value.includes('\n', box.selectionEnd)) {
      const showEnd = () => box.isConnected && scrollAboveBars(box.getBoundingClientRect().bottom);
      showEnd();
      afterOutlineGrows(showEnd);
    }
  };

  // Opens on this note's text and focuses it; on leave (or another note), saves.
  // Through a memo: effects never compare, and the parent hands over the same id again whenever its node changes.
  createEffect(
    createMemo(() => props.id),
    (id) => {
      const box = el!;
      // As stored now; the effect below follows later changes.
      show(engine.tree.get(id)?.note ?? '');
      measure();
      // Never scroll the page to show the note: it is already on screen where
      // it was clicked or opened.
      // (Selecting before focusing: on a focused textarea Chrome scrolls to the new caret.)
      const at = ui.getState().focus?.caret?.kind === 'start' ? 0 : box.value.length;
      box.setSelectionRange(at, at);
      box.focus({ preventScroll: true });
      const unregister = registerNoteFlush(id, () => save(id, current));
      return () => {
        unregister();
        save(id, current);
      };
    },
  );

  // External change (undo/redo, another device or tab). On `node` too: an undo right after typing
  // saves and reverts in one render, so the note looks unchanged.
  createEffect(
    () => node(),
    (n) => {
      const stored = n?.note ?? '';
      if (stored === known) return;
      if (timer !== undefined) missed = true;
      else show(stored);
    },
  );

  const onKeyDown = (e: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) => {
    const box = e.currentTarget;
    const id = props.id;
    const before = box.value.slice(0, box.selectionStart);
    const after = box.value.slice(box.selectionEnd);
    if (e.key === 'Escape' || (e.key === 'Enter' && e.shiftKey) || (e.key === 'ArrowUp' && !before.includes('\n'))) {
      e.preventDefault();
      save(id, box.value);
      ui.focusNode(id, { kind: 'end' });
    } else if (e.key === 'ArrowDown' && !after.includes('\n')) {
      e.preventDefault();
      save(id, box.value);
      actions.focusNext(id, { kind: 'start' });
    } else if (e.key === 'Backspace' && box.value === '') {
      e.preventDefault();
      save(id, '');
      ui.focusNode(id, { kind: 'end' });
    } else if ((e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key)) {
      e.preventDefault();
      actions[e.key.toLowerCase() === 'y' || e.shiftKey ? 'redo' : 'undo']();
    }
  };

  return (
    <textarea
      ref={el}
      value={text()}
      rows={1}
      spellcheck="true"
      data-editor="note"
      aria-label="Note"
      placeholder="Note"
      class="prose-note row-note block w-full resize-none pr-12 font-mono overflow-hidden bg-transparent text-note outline-none placeholder:text-faint"
      onInput={(e) => edited(e.currentTarget)}
      onPaste={(e) => {
        // Terminal output (box tables, Claude Code answers) pastes as the Markdown it was.
        const data = e.clipboardData;
        const markdown = terminalPasteMarkdown(data?.getData('text/plain') ?? '', data?.getData('text/html') ?? '');
        if (markdown === null) return;
        e.preventDefault();
        const box = e.currentTarget;
        box.setRangeText(markdown, box.selectionStart, box.selectionEnd, 'end');
        edited(box);
      }}
      onBlur={(e) => save(props.id, e.currentTarget.value)}
      onKeyDown={onKeyDown}
    />
  );
}
