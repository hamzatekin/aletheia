import { Extension, type Editor } from '@tiptap/core';
import Code from '@tiptap/extension-code';
import Image from '@tiptap/extension-image';
import { Slice, type Fragment, type Mark, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { MarkdownIt, StateCore, Token } from 'markdown-it';
import { MarkdownParser, MarkdownSerializerState, type ParseSpec } from 'prosemirror-markdown';
import { altText, dialect, linkify, markdownUtils, type MarkdownKind } from './markdown';

/**
 * Markdown in and out of the editors, with the same markdown-it dialect that
 * renders notes and items: markdown-it's tokens become editor nodes directly
 * (prosemirror-markdown's parser), and the editor's document is written back
 * by prosemirror-markdown's serializer with our own escaping. What the editor
 * shows is what the rendered note shows, and saving keeps the meaning.
 * `src/editor/markdown-doc.test.ts` checks both over the CommonMark spec.
 */

/** Inline code can sit inside a link or bold text, as in Markdown; the lowest priority makes it the innermost mark, as the serializer needs. */
export const InlineCode = Code.extend({ excludes: 'code', priority: 1 });

/** Images as Markdown writes them ("![alt](src)", inline), in notes and in items' lines alike. */
export const InlineImage = Image.configure({ inline: true, allowBase64: true, HTMLAttributes: { referrerpolicy: 'no-referrer', loading: 'lazy' } });

// ---------------------------------------------------------------- reading

/** "*a *b* c*" nests emphasis, which the editor can't: the inner pair goes, so the mark ends at the outer close. */
function unnested(children: Token[]): Token[] {
  const depth: Record<string, number> = {};
  return children.filter((t) => {
    const [tag, side] = t.type.split('_') as [string, string?];
    if (!['em', 'strong', 's'].includes(tag)) return true;
    return side === 'open' ? (depth[tag] = (depth[tag] ?? 0) + 1) === 1 : (depth[tag] = depth[tag]! - 1) === 0;
  });
}

/** A token for the paragraph a table cell holds in the editor (markdown-it puts the cell's inline content in the cell directly). */
function cellParagraph(state: StateCore, type: 'paragraph_open' | 'paragraph_close', cell: Token): Token {
  // Stryker disable next-line StringLiteral: equivalent, the editor's parser reads a token's type and level, never its tag
  const token = new state.Token(type, 'p', cell.nesting);
  // Stryker disable next-line ArithmeticOperator: equivalent, `listIsTight` only needs it above the level of a list the table is in
  token.level = cell.level + 1;
  return token;
}

/**
 * Bare links stay text in the editor (they are linked when shown, and saved
 * as typed). A table cell gets the paragraph it holds in the editor.
 */
function editorTokens(md: MarkdownIt): void {
  md.core.ruler.push('editor_tokens', (state: StateCore) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.type === 'inline' && token.children)
        token.children = unnested(token.children.filter((t) => !((t.type === 'link_open' || t.type === 'link_close') && t.markup === 'linkify')));
      if (token.type === 'th_open' || token.type === 'td_open') tokens.splice(++i, 0, cellParagraph(state, 'paragraph_open', token));
      if (token.type === 'th_close' || token.type === 'td_close') tokens.splice(i++, 0, cellParagraph(state, 'paragraph_close', token));
    }
  });
}

/**
 * A list is tight when its items' paragraphs are hidden (markdown-it's way of
 * saying no blank lines). The first paragraph of any item tells; a list with
 * none ("- > a") shows the same either way.
 */
function listIsTight(tokens: Token[], i: number): boolean {
  const level = tokens[i]!.level;
  for (let j = i + 1; tokens[j]!.level > level; j++) if (tokens[j]!.type === 'paragraph_open' && tokens[j]!.level === level + 2) return tokens[j]!.hidden;
  return true;
}

const alignOf = (token: Token) => /text-align:(left|center|right)/.exec(String(token.attrGet('style')))?.[1] ?? null;

/** markdown-it tokens and the editor nodes and marks they become. */
const specs = (): Record<string, ParseSpec> => ({
  paragraph: { block: 'paragraph' },
  blockquote: { block: 'blockquote' },
  heading: { block: 'heading', getAttrs: (t) => ({ level: Number(t.tag.slice(1)) }) },
  bullet_list: { block: 'bulletList', getAttrs: (_t, tokens, i) => ({ tight: listIsTight(tokens, i) }) },
  ordered_list: { block: 'orderedList', getAttrs: (t, tokens, i) => ({ start: Number(t.attrGet('start') ?? 1), tight: listIsTight(tokens, i) }) },
  list_item: { block: 'listItem' },
  // The checklist rule (task-list.ts) names these tokens; it shows every item's paragraph, and says on the list whether it was tight.
  task_list: { block: 'taskList', getAttrs: (t) => ({ tight: t.attrGet('data-tight') === 'true' }) },
  task_item: { block: 'taskItem', getAttrs: (t) => ({ checked: t.attrGet('data-checked') === 'true' }) },
  code_block: { block: 'codeBlock' },
  // The info string as the renderer reads it (escapes and entities resolved).
  fence: { block: 'codeBlock', getAttrs: (t) => ({ language: markdownUtils.unescapeAll(t.info).trim() || null }) },
  hr: { node: 'horizontalRule' },
  table: { block: 'table' },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: 'tableRow' },
  th: { block: 'tableHeader', getAttrs: (t) => ({ align: alignOf(t) }) },
  td: { block: 'tableCell', getAttrs: (t) => ({ align: alignOf(t) }) },
  image: { node: 'image', getAttrs: (t) => ({ src: t.attrGet('src'), alt: altText(t.children!) || null, title: t.attrGet('title') || null }) },
  hardbreak: { node: 'hardBreak' },
  em: { mark: 'italic' },
  strong: { mark: 'bold' },
  s: { mark: 'strike' },
  link: { mark: 'link', getAttrs: (t) => ({ href: t.attrGet('href'), title: t.attrGet('title') || null }) },
  code_inline: { mark: 'code' },
});

function makeParser(schema: Schema, kind: MarkdownKind): MarkdownParser {
  // Only the token types this schema has nodes and marks for (an item's line has no blocks).
  const tokens = Object.fromEntries(
    Object.entries(specs()).filter(([, spec]) => {
      const name = spec.block ?? spec.node ?? spec.mark;
      return !name || schema.nodes[name] || schema.marks[name];
    }),
  );
  return new MarkdownParser(schema, dialect(kind).use(editorTokens), tokens);
}

const parsers = { note: new WeakMap<Schema, MarkdownParser>(), line: new WeakMap<Schema, MarkdownParser>() };

/** The editor document for some Markdown. */
export function parseMarkdown(schema: Schema, kind: MarkdownKind, text: string): PMNode {
  let parser = parsers[kind].get(schema);
  if (!parser) parsers[kind].set(schema, (parser = makeParser(schema, kind)));
  // An item's line is never more than one paragraph.
  const source = kind === 'line' ? text.replace(/\s*\n\s*/g, ' ') : text;
  try {
    return parser.parse(source);
  } catch (error) {
    // Never lose the text: show it plainly rather than not at all.
    console.error('Could not read Markdown', error);
    const lines = kind === 'line' ? [source] : source.split('\n').filter((l) => l.trim());
    return schema.topNodeType.create(
      null,
      lines.map((l) => schema.nodes.paragraph!.create(null, l ? schema.text(l) : null)),
    );
  }
}

// ---------------------------------------------------------------- writing

/** The serializer's own state, which its typings leave out. */
interface StateInternals {
  out: string;
  /** Inline content being gathered (a paragraph's text and its markers), written out when it ends. */
  inlineContext: { text: string; start: boolean } | null;
  inAutolink: boolean | undefined;
  inTightList: boolean;
  flushClose(size?: number): void;
}
type BaseState = MarkdownSerializerState & StateInternals;
type NodeWriter = (state: State, node: PMNode, parent: PMNode, index: number) => void;
type MarkWriter = {
  open: string | ((state: State, mark: Mark, parent: PMNode, index: number) => string);
  close: string | ((state: State, mark: Mark, parent: PMNode, index: number) => string);
  mixable?: boolean;
  expelEnclosingWhitespace?: boolean;
  escape?: boolean;
};
/** CommonMark's autolink grammar, as markdown-it reads it: what may stand between "<" and ">" as an address, or as an e-mail address. */
const AUTOLINK_URL = /^[A-Za-z][A-Za-z\d+.-]{1,31}:[^<>\x00-\x20]*$/;
const AUTOLINK_EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/** An entity or character reference starts at `i`, which markdown-it would turn into its character. */
const entityAt = (str: string, i: number) => /^&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/.test(str.slice(i));

/** A link's or image's title, quoted: markdown-it reads escapes and entities in it, so a backslash ends up escaping the closing quote ("a\"). */
const quotedTitle = (title: unknown) =>
  title ? ` "${String(title).replace(/[\\"&]/g, (m, i: number, s: string) => (m !== '&' || entityAt(s, i) ? `\\${m}` : m))}"` : '';

/** A link's or image's address: a space or a bracket would end it. */
const destination = (url: unknown) => String(url ?? '').replace(/[()\s]/g, (c) => (c === ' ' ? '%20' : `\\${c}`));

const BaseState = MarkdownSerializerState as unknown as new (
  nodes: Record<string, NodeWriter>,
  marks: Record<string, MarkWriter>,
  options: { hardBreakNodeName?: string; strict?: boolean },
) => BaseState;

/** Where a piece of text sits: in a link's text or a paragraph that would read as a link (brackets must be escaped), right before strikethrough opens or closes. */
interface TextPlace {
  brackets?: boolean;
  tildeAfter?: boolean;
}

class State extends BaseState {
  /** Text being written is in a table cell: "|" ends the cell. */
  inTable = false;

  constructor(readonly kind: MarkdownKind) {
    super(nodeWriters(), markWriters(), { hardBreakNodeName: 'hardBreak', strict: false });
  }

  /**
   * Escape text so it reads back as itself, but only where a character
   * would otherwise mean something: "5 * 3", "snake_case", "C:\dir", "a ~ b"
   * and "[1]" stay as typed.
   */
  override esc(str: string, startOfLine: boolean, at: TextPlace = {}): string {
    const tildeBefore = this.inlineContext?.text.endsWith('~');
    let out = str.replace(/[`\\*_~[\]&<|]/g, (m: string, i: number) => {
      const before = str[i - 1];
      const after = str[i + 1];
      const space = (c: string | undefined) => c !== undefined && /\s/.test(c);
      switch (m) {
        case '_':
          // Between two letters or digits "_" can't start or end emphasis ("snake_case"); next to another "_" it can ("__init__").
          return before && after && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after) ? m : '\\_';
        case '*':
          // A "*" with spaces on both sides can't start emphasis or (mid-line) a list.
          return space(before) && space(after) ? m : '\\*';
        case '~':
          // One "~" is text ("~/dev", "a ~ b"); two make strikethrough.
          return before === '~' || after === '~' || (before === undefined && tildeBefore) || (after === undefined && at.tildeAfter) ? '\\~' : m;
        case '\\':
          // A backslash only escapes punctuation ("C:\Users" stays).
          return after === undefined || markdownUtils.isMdAsciiPunct(after.charCodeAt(0)) ? '\\\\' : m;
        case '[':
        case ']':
          return at.brackets ? `\\${m}` : m;
        case '&':
          return entityAt(str, i) ? '\\&' : m;
        case '<': {
          // An autolink ("<https://x>", "<a@b.c>"), which markdown-it links even without raw HTML.
          const address = /^<([^<>]*)>/.exec(str.slice(i));
          return address && (AUTOLINK_URL.test(address[1]!) || AUTOLINK_EMAIL.test(address[1]!)) ? '\\<' : m;
        }
        case '|':
          return this.inTable ? '\\|' : m;
        default:
          return `\\${m}`;
      }
    });
    if (startOfLine && this.kind === 'note')
      out = /^[ \t]/.test(out)
        ? // Indented, the line could continue a list item or start a code block, and " * x" a list: written as an entity, the first space or tab can't indent.
          (out[0] === '\t' ? '&#9;' : '&#32;') + out.slice(1)
        : out
            .replace(/^([-+])(?=[ \t]|$)/, '\\$1') // a bulleted list ("*" is escaped above)
            .replace(/^>/, '\\>') // a quote
            .replace(/^(#{1,6})(?=[ \t]|$)/, '\\$1') // a heading
            .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, '$1\\$2') // a numbered list
            .replace(/^([-=])(?=[-= \t]*$)/, '\\$1') // a rule or a heading underline
            .replace(/^\[([ xX])\]/, '\\[$1]'); // a checkbox
    return out;
  }

  /**
   * In a table, "|" ends the cell even inside code, and GFM takes one
   * backslash off "\|" there. A line break inside text (from "&#10;") would
   * end the paragraph.
   */
  override text(text: string, escape = true, at: TextPlace = {}): void {
    const inline = this.inlineContext;
    // Inline code in a cell. (The paragraph's gathered text, written out at its end with no inline context, was escaped already.)
    if (!escape) return super.text(inline && this.inTable ? text.replace(/\|/g, '\\|') : text, false);
    text.split('\n').forEach((line, i) => {
      if (i) super.text('&#10;', false);
      if (!inline) return super.text(line, true);
      // A line starts the paragraph or follows a line break: "# x" there would be a heading.
      const lineStart = (inline.start && !inline.text) || inline.text.endsWith('\n');
      inline.text += this.esc(line, lineStart, at);
    });
  }
}

/** Text split around its bare http(s) links; `raw` pieces are written unescaped, since escaping inside a link would cut it short. */
function bareLinkPieces(text: string): { text: string; raw: boolean }[] {
  const pieces: { text: string; raw: boolean }[] = [];
  let at = 0;
  for (const match of linkify.match(text) ?? []) {
    if (!/^[A-Za-z][A-Za-z\d+.-]*:\/\//.test(match.raw)) continue;
    // "<" right before the link would make "<https://x>" an autolink.
    const lt = text[match.index - 1] === '<' ? 1 : 0;
    if (match.index - lt > at) pieces.push({ text: text.slice(at, match.index - lt), raw: false });
    if (lt) pieces.push({ text: '\\<', raw: true });
    pieces.push({ text: match.raw, raw: true });
    at = match.lastIndex;
  }
  if (at < text.length) pieces.push({ text: text.slice(at), raw: false });
  return pieces;
}

/** How many lists of the same Markdown kind come right before this one: back-to-back lists need different markers. */
function listRun(parent: PMNode, index: number): number {
  const kind = (n: PMNode) => (n.type.name === 'orderedList' ? 'ordered' : n.type.name === 'bulletList' || n.type.name === 'taskList' ? 'bullet' : null);
  let run = 0;
  while (index - run > 0 && kind(parent.child(index - run - 1)) === kind(parent.child(index))) run++;
  return run;
}

/**
 * Whether a block can follow the one before it in a list item without a
 * blank line between them (which would make a tight list loose).
 */
function joins(prev: PMNode, block: PMNode): boolean {
  const before = prev.type.name;
  switch (block.type.name) {
    case 'paragraph':
      // After a paragraph, a quote or a list, its line would run on into that block.
      return before === 'heading' || before === 'codeBlock' || before === 'horizontalRule';
    case 'blockquote':
      return before !== 'blockquote'; // two quotes in a row would merge
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      // Under a paragraph's line, a list must start with "1." (or a bullet) and an item that isn't empty: "-" alone would underline it as a heading.
      return before !== 'paragraph' || ((block.attrs.start ?? 1) === 1 && !opensEmpty(block));
    default:
      return true;
  }
}

/** A list whose first item has nothing on its marker's line. */
function opensEmpty(list: PMNode): boolean {
  const item = list.firstChild!;
  return item.type.name === 'listItem' && item.childCount === 1 && item.firstChild!.childCount === 0;
}

/** An item's blocks from `skip` on: a bulleted item leaves out an empty first line (one that opens with a code block, a quote or a list) so the block starts on the marker's line. */
function renderItem(state: State, node: PMNode, skip = node.childCount > 1 && node.firstChild!.childCount === 0 ? 1 : 0): void {
  node.forEach((child, _o, i) => {
    if (i < skip) return;
    // Decided here, before a nested list's own writer would join it to the line above.
    if (i > skip && state.inTightList) state.flushClose(joins(node.child(i - 1), child) ? 1 : 2);
    state.render(child, node, i);
  });
}

function renderTable(state: State, node: PMNode): void {
  state.inTable = true;
  node.forEach((row, _o, i) => {
    state.write('| ');
    row.forEach((cell, _c, j) => {
      if (j) state.write(' | ');
      state.renderInline(cell.firstChild!, false);
    });
    state.write(' |');
    state.ensureNewLine();
    if (i === 0) {
      const rule = (cell: PMNode) => ({ left: ':---', center: ':---:', right: '---:' })[cell.attrs.align as string] ?? '---';
      state.write(`| ${Array.from({ length: row.childCount }, (_, j) => rule(row.child(j))).join(' | ')} |`);
      state.ensureNewLine();
    }
  });
  state.closeBlock(node);
  state.inTable = false;
}

/** Back-to-back lists alternate "-" and "*", so they stay apart; one blank line between them is then enough. */
function bulleted(state: State, node: PMNode, parent: PMNode, index: number): void {
  const run = listRun(parent, index);
  if (run) state.flushClose();
  state.renderList(node, '  ', () => (run % 2 ? '* ' : '- '));
}

const longestRun = (text: string, char: string) => Math.max(0, ...[...text.matchAll(new RegExp(`\\${char}+`, 'g'))].map((m) => m[0].length));

/** How each editor node is written. */
const nodeWriters = (): Record<string, NodeWriter> => ({
  paragraph(state, node) {
    state.renderInline(node);
    state.closeBlock(node);
  },
  heading(state, node) {
    state.write(`${'#'.repeat(node.attrs.level as number)} `);
    state.renderInline(node, false);
    // A closing run of "#" would be dropped as the heading's optional closing sequence.
    state.out = state.out.replace(/([ \t])(#+)$/, '$1\\$2');
    state.closeBlock(node);
  },
  blockquote(state, node) {
    state.wrapBlock('> ', null, node, () => state.renderContent(node));
  },
  codeBlock(state, node) {
    const text = node.textContent;
    const info = (node.attrs.language as string | null) ?? '';
    // Longer than any run of the fence character inside, so the block can't end early.
    const char = info.includes('`') ? '~' : '`';
    const fence = char.repeat(Math.max(3, longestRun(text, char) + 1));
    state.write(fence + info + '\n');
    state.text(text, false);
    state.write('\n');
    state.write(fence);
    state.closeBlock(node);
  },
  horizontalRule(state, node, parent) {
    // "- ---" would be a rule of its own, not one inside the item.
    state.write(parent.type.name === 'listItem' || parent.type.name === 'taskItem' ? '___' : '---');
    state.closeBlock(node);
  },
  bulletList: bulleted,
  taskList: bulleted,
  orderedList(state, node, parent, index) {
    const start = (node.attrs.start as number | null) ?? 1;
    const run = listRun(parent, index);
    if (run) state.flushClose();
    const delimiter = run % 2 ? ')' : '.';
    const width = String(start + node.childCount - 1).length;
    state.renderList(node, ' '.repeat(width + 2), (i) => {
      const n = String(start + i);
      return `${' '.repeat(width - n.length)}${n}${delimiter} `;
    });
  },
  listItem: (state, node) => renderItem(state, node),
  taskItem(state, node) {
    const box = node.attrs.checked ? '[x]' : '[ ]';
    // An empty first line still holds its box, and what follows goes below it as it would below a paragraph.
    state.write(node.firstChild!.childCount === 0 ? box : `${box} `);
    renderItem(state, node, 0);
  },
  table: renderTable,
  image(state, node) {
    const alt = state.esc((node.attrs.alt as string | null) ?? '', false, { brackets: true });
    state.text(`![${alt}](${destination(node.attrs.src)}${quotedTitle(node.attrs.title)})`, false);
  },
  hardBreak(state, _node, parent, index) {
    // A line break at the end of a paragraph means nothing; a table cell or a heading can't hold one.
    for (let i = index + 1; i < parent.childCount; i++)
      if (parent.child(i).type.name !== 'hardBreak') {
        state.text(state.inTable || parent.type.name === 'heading' ? ' ' : '\\\n', false);
        return;
      }
  },
  text(state, node, parent, index) {
    const text = node.text ?? '';
    if (state.inAutolink) return state.text(text, false);
    const inLink = node.marks.some((m) => m.type.name === 'link');
    // Decided on the whole paragraph: its brackets may sit in different text nodes, or around a bare link.
    const brackets = inLink || /\][([]|^\s*\[[^\]]*\]:/.test(parent.textContent);
    const struck = (n: PMNode) => n.marks.some((m) => m.type.name === 'strike');
    const strikeAfter = index + 1 < parent.childCount && struck(parent.child(index + 1)) !== struck(node);
    const pieces = inLink ? [{ text, raw: false }] : bareLinkPieces(text);
    pieces.forEach((piece, i) => state.text(piece.text, !piece.raw, { brackets, tildeAfter: i === pieces.length - 1 && strikeAfter }));
  },
});

/** "<https://x>" or "<a@b.c>": a link whose text is its address. */
function isAutolink(mark: Mark, parent: PMNode, index: number): boolean {
  const href = String(mark.attrs.href ?? '');
  const content = parent.child(index);
  if (mark.attrs.title || !content.isText || content.marks[content.marks.length - 1] !== mark) return false;
  if (index + 1 < parent.childCount && mark.isInSet(parent.child(index + 1).marks)) return false;
  const text = content.text ?? '';
  return (AUTOLINK_URL.test(href) && text === href) || (href === `mailto:${text}` && AUTOLINK_EMAIL.test(text));
}

/** Backticks around inline code: more than any run inside it, padded when the code starts or ends with a backtick or a space. */
function codeFence(node: PMNode, open: boolean): string {
  const text = node.text ?? '';
  const ticks = '`'.repeat(longestRun(text, '`') + 1);
  const pad = /^[` ]|[` ]$/.test(text) && /[^ ]/.test(text);
  return pad ? (open ? `${ticks} ` : ` ${ticks}`) : ticks;
}

/** How each editor mark is written. */
const markWriters = (): Record<string, MarkWriter> => ({
  italic: { open: '*', close: '*', mixable: true, expelEnclosingWhitespace: true },
  bold: { open: '**', close: '**', mixable: true, expelEnclosingWhitespace: true },
  strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
  link: {
    open(state, mark, parent, index) {
      state.inAutolink = isAutolink(mark, parent, index);
      return state.inAutolink ? '<' : '[';
    },
    close(state, mark) {
      const auto = state.inAutolink;
      state.inAutolink = undefined;
      if (auto) return '>';
      return `](${destination(mark.attrs.href)}${quotedTitle(mark.attrs.title)})`;
    },
    mixable: true,
  },
  code: {
    open: (_state, _mark, parent, index) => codeFence(parent.child(index), true),
    close: (_state, _mark, parent, index) => codeFence(parent.child(index - 1), false),
    escape: false,
  },
});

/** Markdown for a document. */
export function serializeMarkdown(doc: PMNode, kind: MarkdownKind): string {
  const state = new State(kind);
  state.renderContent(doc);
  return state.out.trimEnd();
}

/** Markdown for each top-level block of a note, written in place (so back-to-back lists keep their different markers). */
export function serializeBlocks(doc: PMNode): string[] {
  const state = new State('note');
  const blocks: string[] = [];
  doc.forEach((child, _o, i) => {
    state.flushClose();
    const start = state.out.length;
    state.render(child, doc, i);
    blocks.push(state.out.slice(start).trimEnd());
  });
  return blocks;
}

// ---------------------------------------------------------------- the editor side

/**
 * How far a pasted edge opens into the text at the caret: through lists to a
 * paragraph, whose text then joins the caret's line (or list item). A heading,
 * code block, quote or table stays whole.
 */
function openDepth(node: PMNode | null, side: 'firstChild' | 'lastChild'): number {
  let depth = 0;
  for (; node && /^(bulletList|orderedList|taskList|listItem|taskItem)$/.test(node.type.name); node = node[side]) depth++;
  return node?.type.name === 'paragraph' ? depth + 1 : 0;
}

const pasteSlice = (content: Fragment) => new Slice(content, openDepth(content.firstChild, 'firstChild'), openDepth(content.lastChild, 'lastChild'));

/** A slice to paste or insert for some Markdown. */
function markdownSlice(schema: Schema, kind: MarkdownKind, text: string): Slice {
  return pasteSlice(parseMarkdown(schema, kind, text).content);
}

declare module '@tiptap/core' {
  interface Storage {
    markdownDoc: { kind: MarkdownKind };
  }
}

const kindOf = (editor: Editor): MarkdownKind => editor.storage.markdownDoc.kind;

/** Replace the editor's content with some Markdown, without counting it as an edit. */
export function setMarkdown(editor: Editor, text: string): void {
  editor.commands.setContent(parseMarkdown(editor.schema, kindOf(editor), text), { emitUpdate: false });
}

/** Insert some Markdown at the caret. */
export function insertMarkdown(editor: Editor, text: string): void {
  editor.view.dispatch(editor.state.tr.replaceSelection(markdownSlice(editor.schema, kindOf(editor), text)).scrollIntoView());
}

/** The editor's content as Markdown. */
export function getMarkdown(editor: Editor): string {
  return serializeMarkdown(editor.state.doc, kindOf(editor));
}

/**
 * Tells the Markdown helpers above what the editor holds, copies selections
 * as Markdown, and (with `pasteMarkdown`) reads pasted plain text as Markdown.
 */
export const MarkdownDoc = Extension.create<{ kind: MarkdownKind; pasteMarkdown: boolean }, { kind: MarkdownKind }>({
  name: 'markdownDoc',
  addOptions: () => ({ kind: 'note', pasteMarkdown: false }),
  addStorage() {
    return { kind: this.options.kind };
  },
  addProseMirrorPlugins() {
    const { kind, pasteMarkdown } = this.options;
    const editor = this.editor;
    return [
      new Plugin({
        key: new PluginKey('markdownDoc'),
        props: {
          // Code copied from inside a code block is just that text. Otherwise as a document: the writers read their parent's type ("- ___" inside an item, "---" outside).
          clipboardTextSerializer: (slice, view) => {
            const { $from, $to } = view.state.selection;
            if ($from.parent.type.spec.code && $from.sameParent($to)) return slice.content.textBetween(0, slice.content.size);
            return serializeMarkdown(editor.schema.topNodeType.create(null, slice.content), kind);
          },
          // Shift+paste, and pasting into a code block, keep the text as it is.
          clipboardTextParser: (text, $context, plain) =>
            !pasteMarkdown || plain || $context.parent.type.spec.code ? (null as unknown as Slice) : markdownSlice(editor.schema, kind, text),
          // ProseMirror opens every pasted edge as far as it goes, which would pour a pasted heading or code block into the caret's paragraph.
          transformPasted: (slice, _view, asText) => (pasteMarkdown && asText ? pasteSlice(slice.content) : slice),
        },
      }),
    ];
  },
});

