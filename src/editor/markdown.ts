import markdownIt, { type MarkdownIt, type RendererRule, type Token } from 'markdown-it';
import { taskLists } from './task-list';

/** What some Markdown is: a note (blocks) or an item's line (inline Markdown only). */
export type MarkdownKind = 'note' | 'line';

/** Bare links: http(s):// and e-mail addresses, but not file names like "README.md". */
function bareLinks(m: MarkdownIt): void {
  m.set({ linkify: true });
  m.linkify.set({ fuzzyLink: false });
}

/**
 * The Markdown every reader here starts from (the renderers below, the
 * editors in markdown-doc.ts, the block splitter in note-source.ts):
 * markdown-it's default (tables, strikethrough, images, code) plus task
 * lists and bare links, no raw HTML, no soft-break-to-<br>. A node's own
 * line takes inline Markdown only.
 */
export function dialect(kind: MarkdownKind): MarkdownIt {
  const m = markdownIt({ html: false, breaks: false }).use(bareLinks);
  // An item's line is one line of inline Markdown: every block rule but the paragraph is off.
  return kind === 'note' ? m.use(taskLists) : m.disable(['table', 'code', 'fence', 'blockquote', 'hr', 'list', 'reference', 'html_block', 'heading', 'lheading']);
}

const md: MarkdownIt = dialect('note');
const mdInline: MarkdownIt = dialect('line');

/** markdown-it's own text helpers, and the matcher that finds the bare links shown, for writing Markdown that reads back the same (markdown-doc.ts). */
export const { utils: markdownUtils, linkify } = md;

/** An image's alt text as the renderer writes it: the plain text of the tokens between "![" and "]". */
export const altText = (tokens: Token[]): string => md.renderer.renderInlineAsText(tokens, md.options, {});

// Links open in a new tab; the editor owns clicks inside the outline.
for (const m of [md, mdInline]) {
  const defaultLinkOpen: RendererRule =
    m.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  m.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    tokens[idx]!.attrSet('target', '_blank');
    tokens[idx]!.attrSet('rel', 'noopener noreferrer');
    return defaultLinkOpen(tokens, idx, options, env, self);
  };
}

// Images load lazily and don't tell their server which page showed them.
const defaultImage: RendererRule = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  tokens[idx]!.attrSet('referrerpolicy', 'no-referrer');
  tokens[idx]!.attrSet('loading', 'lazy');
  return defaultImage(tokens, idx, options, env, self);
};

// Code blocks wrap long lines, except ones drawn with box characters
// (terminal tables), which only line up unwrapped.
const defaultFence: RendererRule = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const html = defaultFence(tokens, idx, options, env, self);
  return /[─-╿]/.test(tokens[idx]!.content) ? html.replace('<pre>', '<pre class="nowrap">') : html;
};

/** Inline Markdown → HTML (no wrapping <p>). Not sanitized. */
export function inlineToHtml(content: string): string {
  return mdInline.renderInline(content);
}

/** Block Markdown → HTML. Not sanitized. */
export function blockToHtml(note: string): string {
  return md.render(note);
}

/** Plain text of inline Markdown (marks stripped). Used for titles and search. */
export function plainText(content: string): string {
  const tokens = mdInline.parseInline(content, {});
  let out = '';
  for (const block of tokens) {
    for (const t of block.children ?? []) {
      if (t.type === 'text' || t.type === 'code_inline') out += t.content;
      else if (t.type === 'softbreak' || t.type === 'hardbreak') out += ' ';
    }
  }
  return out;
}

/** What to call a row in a list: its text, or "Untitled" when it has none. */
export function titleOf(content = ''): string {
  return plainText(content).trim() || 'Untitled';
}
