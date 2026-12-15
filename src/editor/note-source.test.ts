// @vitest-environment happy-dom
import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { setMarkdown } from './markdown-doc';
import { noteExtensions } from './note-extensions';
import { keepSource, loadedNote, noteMarkdown, sourceBlocks } from './note-source';

describe('sourceBlocks', () => {
  it('splits a note into its top-level blocks; stray lines stay with the block above, blank lines go', () => {
    expect(sourceBlocks('Intro\n\n- a\n- b\n\n[ref]: http://x\n\n\nText')).toEqual([
      { from: 0, to: 1 },
      { from: 2, to: 6 },
      { from: 8, to: 9 },
    ]);
    expect(sourceBlocks('\n\nLate start\nsame paragraph\n> quote')).toEqual([
      { from: 0, to: 4 },
      { from: 4, to: 5 },
    ]);
    expect(sourceBlocks('')).toEqual([]);
  });
});

describe('keepSource', () => {
  const note = '> [!NOTE]\n> Keep me\n\nEdit me\n\n| a |\n|--:|\n| 1 |';
  const blocks = sourceBlocks(note);
  // What the editor writes for each block as loaded.
  const normalized = ['> [!NOTE] Keep me', 'Edit me', '| a |\n| ---: |\n| 1 |'];

  it('keeps every block the editor left alone exactly as written', () => {
    expect(keepSource(note, blocks, normalized, ['> [!NOTE] Keep me', 'Edited', '| a |\n| ---: |\n| 1 |'])).toBe(
      '> [!NOTE]\n> Keep me\n\nEdited\n\n| a |\n|--:|\n| 1 |',
    );
  });

  it('keeps the lines between neighbours that are both unchanged', () => {
    const tight = 'Steps:\n- one\n- two';
    expect(keepSource(tight, sourceBlocks(tight), ['Steps:', '- one\n- two'], ['Steps:', '- one\n- two'])).toBe(tight);
  });

  it('places added blocks and drops deleted ones', () => {
    expect(keepSource(note, blocks, normalized, ['New first', '> [!NOTE] Keep me', '| a |\n| ---: |\n| 1 |'])).toBe(
      'New first\n\n> [!NOTE]\n> Keep me\n\n| a |\n|--:|\n| 1 |',
    );
  });

  it('leaves out empty paragraphs the editor adds', () => {
    expect(keepSource(note, blocks, normalized, ['> [!NOTE] Keep me', '', 'Edit me'])).toBe('> [!NOTE]\n> Keep me\n\nEdit me');
  });

  it('gives up when nothing is left of the note as loaded', () => {
    expect(keepSource(note, blocks, normalized, ['All new'])).toBeNull();
  });
});

describe('noteMarkdown', () => {
  /** The note saved after loading `note` and editing it into what `edited` reads as. */
  function saveEdit(note: string, edited: string): string {
    const editor = new Editor({ extensions: noteExtensions });
    setMarkdown(editor, note);
    const loaded = loadedNote(editor, note);
    setMarkdown(editor, edited);
    return noteMarkdown(editor, loaded);
  }

  it('keeps blocks the edit left alone as they were written', () => {
    expect(saveEdit('* milk\n\n| a |\n|-|\n\npara', '- milk\n\n| a |\n| --- |\n\npara edited')).toBe('* milk\n\n| a |\n|-|\n\npara edited');
  });

  it('writes the whole note when a kept block would run into a new one', () => {
    // A new checklist after a "*" list: the editor writes it with "*" (it follows a list), which would join the kept "* milk" list.
    expect(saveEdit('* milk\n* eggs\n\npara', '- milk\n- eggs\n\n* [ ] call mum')).toBe('- milk\n- eggs\n\n* [ ] call mum');
    expect(saveEdit('1) a\n\npara', '1. a\n\n1) x')).toBe('1. a\n\n1) x');
  });

  it('keeps back-to-back lists as written, though the editor writes the second with "*" or ")"', () => {
    expect(saveEdit('* a\n\n- b\n\npara', '- a\n\n* b\n\npara edited')).toBe('* a\n\n- b\n\npara edited');
    expect(saveEdit('1) a\n\n1. b\n\npara', '1. a\n\n1) b\n\npara edited')).toBe('1) a\n\n1. b\n\npara edited');
  });

  it('leaves an untouched note exactly as it was', () => {
    for (const note of ['* a\n\n1) b\n\n|x|\n|-|\n\nSome *text*  \nmore', '* a\n\n- b\n\n+ c']) expect(saveEdit(note, note)).toBe(note);
  });
});
