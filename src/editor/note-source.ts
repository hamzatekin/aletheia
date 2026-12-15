import type { Editor } from '@tiptap/core';
import { dialect } from './markdown';
import { parseMarkdown, serializeBlocks, serializeMarkdown } from './markdown-doc';

/**
 * The rendered note editor turns Markdown into formatted text and writes it
 * back in its own spelling: "* a" becomes "- a", "1)" becomes "1.", "|-|"
 * becomes "| --- |", a line break inside a paragraph a space, a reference
 * link an inline one. So a note is saved block by block: every top-level
 * block the user didn't change keeps its source exactly, and only edited
 * blocks are written out by the editor.
 */

/** Same block structure as the editor sees (it reads the same dialect). */
const blockParser = dialect('note');

/** A top-level block of a note: its source lines [from, to). */
interface SourceBlock {
  from: number;
  to: number;
}

/**
 * The note's top-level blocks, each running to the next one (so lines no
 * block owns, like link definitions, stay with the block above), without
 * the blank lines that follow it.
 */
export function sourceBlocks(note: string): SourceBlock[] {
  const lines = note.split('\n');
  const starts = blockParser
    .parse(note, {})
    .filter((t) => t.level === 0 && t.nesting !== -1 && t.map)
    .map((t) => t.map![0]);
  return starts.map((start, i) => {
    let to = starts[i + 1] ?? lines.length;
    while (to > start && lines[to - 1]!.trim() === '') to--;
    return { from: i === 0 ? 0 : start, to };
  });
}

/**
 * The note to save: `current` holds the editor's own Markdown for each of its
 * top-level blocks, `normalized` the editor's Markdown for each source block
 * as loaded. Blocks matching a loaded one (in order) keep their source, runs
 * of them with the lines between; the rest are the editor's. Null when no
 * block survived, so the editor's whole document is the answer.
 */
export function keepSource(note: string, blocks: SourceBlock[], normalized: string[], current: string[]): string | null {
  const match = matchInOrder(normalized, current);
  if (!match.some((j) => j !== null)) return null;
  const lines = note.split('\n');
  const out: string[] = [];
  for (let i = 0; i < current.length; i++) {
    const j = match[i];
    if (j === null || j === undefined) {
      if (current[i] !== '') out.push(current[i]!); // an empty paragraph adds nothing
      continue;
    }
    // Extend over following blocks that are still the next source blocks.
    let k = j;
    while (i + 1 < current.length && match[i + 1] === k + 1) {
      i++;
      k++;
    }
    out.push(lines.slice(blocks[j]!.from, blocks[k]!.to).join('\n'));
  }
  return out.join('\n\n');
}

/** For each item of `b`, the index of the item of `a` it pairs with in a longest common subsequence, or null. */
function matchInOrder(a: string[], b: string[]): (number | null)[] {
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const match = new Array<number | null>(m).fill(null);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) match[j++] = i++;
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) i++;
    else j++;
  }
  return match;
}

/** What the editor makes of a note it loaded: per source block, its Markdown after a round trip through the editor. */
export interface LoadedNote {
  note: string;
  blocks: SourceBlock[];
  normalized: string[];
}

export function loadedNote(editor: Editor, note: string): LoadedNote {
  const lines = note.split('\n');
  const blocks = sourceBlocks(note);
  // Each block is read on its own but written in place, as `serializeBlocks` writes the editor's: the second of two lists in a row gets "*" or ")" there.
  const docs = blocks.map((b) => parseMarkdown(editor.schema, 'note', lines.slice(b.from, b.to).join('\n')));
  const written = serializeBlocks(editor.schema.topNodeType.create(null, docs.flatMap((doc) => doc.children)));
  let at = 0;
  const normalized = docs.map((doc) => written.slice(at, (at += doc.childCount)).join('\n\n'));
  return { note, blocks, normalized };
}

/**
 * The editor's note as Markdown, keeping the source of every block it hasn't
 * changed since `loaded`, as long as the result still reads as the editor's
 * note (a kept "* a" list followed by a new list the editor writes with "*"
 * would merge with it).
 */
export function noteMarkdown(editor: Editor, loaded: LoadedNote | null): string {
  const { doc } = editor.state;
  const whole = serializeMarkdown(doc, 'note');
  if (!loaded || loaded.blocks.length === 0) return whole;
  const kept = keepSource(loaded.note, loaded.blocks, loaded.normalized, serializeBlocks(doc));
  return kept !== null && serializeMarkdown(parseMarkdown(editor.schema, 'note', kept), 'note') === whole ? kept : whole;
}
