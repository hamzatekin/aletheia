// @vitest-environment happy-dom
import { Editor, type JSONContent } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { tests as specExamples } from 'commonmark-spec';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { lineExtensions } from './line-extensions';
import { getMarkdown, insertMarkdown, MarkdownDoc, serializeBlocks, setMarkdown } from './markdown-doc';
import { noteExtensions } from './note-extensions';
import { blockToHtml, inlineToHtml } from './markdown';

/**
 * The Markdown contract of the editors, checked over every example of the
 * CommonMark spec and over everyday notes:
 * - saving: what the editor writes back reads the same as what it loaded,
 * - stable: saving that again changes nothing,
 * - shown: the editor shows what the rendered note shows.
 */

// A new editor for each test: its parser is built (and cached) during that test, so mutation testing sees what each test covers.
const noteEditor = () => new Editor({ extensions: noteExtensions });
const lineEditor = () => new Editor({ extensions: lineExtensions });

// Markdown that can't be read falls back to plain text and logs why; no test expects that unless it says so.
let errors: MockInstance<typeof console.error>;
beforeEach(() => {
  errors = vi.spyOn(console, 'error');
});
afterEach(() => {
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

function save(editor: Editor, markdown: string): string {
  setMarkdown(editor, markdown);
  return getMarkdown(editor);
}

/** Load `markdown` and put the caret at `from` (or select up to `to`). */
function caretAt(editor: Editor, markdown: string, from: number, to = from): void {
  setMarkdown(editor, markdown);
  editor.commands.setTextSelection({ from, to });
}

/** What copying the selection puts on the clipboard as text. */
const copied = (editor: Editor) => editor.view.someProp('clipboardTextSerializer', (f) => f(editor.state.selection.content(), editor.view));

/** What the editor makes of text pasted at the caret; nothing when it stays plain text. */
const pastedText = (editor: Editor, text: string, plain = false) => editor.view.someProp('clipboardTextParser', (f) => f(text, editor.state.selection.$from, plain, editor.view));

const KEEP = new Set(['href', 'src', 'alt', 'title', 'start', 'data-checked']);
/** Inline formatting: what a run of text looks like, whatever order the elements nest in. */
const MARKS = new Set(['em', 'strong', 's', 'code', 'a']);
/** Formatting that can't be seen on a space. */
const INVISIBLE_ON_SPACE = new Set(['em', 'strong']);

/** Wrappers only the editor or only the renderer has: they separate text but show nothing themselves. */
function transparent(element: Element): boolean {
  const tag = element.tagName;
  const parent = element.parentElement?.tagName ?? '';
  return (
    ['THEAD', 'TBODY'].includes(tag) ||
    (tag === 'P' && ['LI', 'TH', 'TD'].includes(parent)) ||
    (tag === 'DIV' && element.parentElement?.getAttribute('data-type') === 'taskItem')
  );
}

/**
 * Rendered HTML reduced to what a reader sees: blocks with the attributes
 * that change meaning, and inline text as runs, each with the set of
 * formatting on it. Editor-only wrappers (a table's colgroup, a cell's or list
 * item's paragraph, a checkbox's label, an empty paragraph that only holds the
 * caret) and links whose text is their address (the editor keeps those as
 * text) go.
 */
function canon(html: string): string {
  const root = document.createElement('div');
  root.innerHTML = html;
  // A checkbox's label: whether it is ticked is on the item.
  root.querySelectorAll('colgroup, label, br.ProseMirror-trailingBreak').forEach((e) => e.remove());
  root.querySelectorAll('a').forEach((a) => {
    const href = a.getAttribute('href');
    if (href === a.textContent || href === `mailto:${a.textContent}`) a.replaceWith(...a.childNodes);
  });
  root.querySelectorAll('p').forEach((p) => p.childNodes.length === 0 && p.remove());
  const out: string[] = [];
  let run: { text: string; marks: string } | null = null;
  const flush = () => {
    if (run && run.text.trim()) out.push(`${run.text.trim()}${run.marks ? `{${run.marks}}` : ''}`);
    run = null;
  };
  const walk = (n: Node, marks: string[]) => {
    if (n.nodeType === 3) {
      const text = (n.textContent ?? '').replace(/\s+/g, ' ');
      const key = [...new Set(/\S/.test(text) ? marks : marks.filter((m) => !INVISIBLE_ON_SPACE.has(m)))].sort().join(' ');
      if (run && run.marks === key) run.text += text;
      else {
        flush();
        run = { text, marks: key };
      }
      return;
    }
    if (!(n instanceof Element)) return;
    const tag = n.tagName.toLowerCase();
    if (MARKS.has(tag) && !(tag === 'code' && n.parentElement?.tagName === 'PRE')) {
      const mark = tag === 'a' ? `a=${n.getAttribute('href') ?? ''}` : tag;
      return n.childNodes.forEach((c) => walk(c, [...marks, mark]));
    }
    flush();
    if (transparent(n)) {
      n.childNodes.forEach((c) => walk(c, []));
      return flush();
    }
    const attrs = [...n.attributes].filter((a) => KEEP.has(a.name) && a.value !== '').map((a) => `${a.name}=${a.value}`);
    const align = /text-align:\s*(\w+)/.exec(n.getAttribute('style') ?? '')?.[1];
    if (align) attrs.push(`align=${align}`);
    const language = tag === 'code' ? /language-(\S+)/.exec(n.getAttribute('class') ?? '')?.[1] : undefined;
    if (language) attrs.push(`language=${language}`);
    if (tag === 'img' || tag === 'br') attrs.push(...marks.map((m) => `in=${m}`));
    out.push(`<${tag}${attrs.length ? ` ${attrs.sort().join(' ')}` : ''}>`);
    n.childNodes.forEach((c) => walk(c, tag === 'img' || tag === 'br' ? marks : []));
    flush();
    out.push(`</${tag}>`);
  };
  root.childNodes.forEach((c) => walk(c, []));
  flush();
  return out.join('');
}

interface Check {
  saved: string;
  keepsMeaning: boolean;
  stable: boolean;
  shownAlike: boolean;
}

function check(markdown: string, note = noteEditor()): Check {
  setMarkdown(note, markdown);
  const inEditor = canon(note.getHTML());
  const saved = getMarkdown(note);
  const shown = canon(blockToHtml(markdown));
  return {
    saved,
    keepsMeaning: shown === canon(blockToHtml(saved)),
    stable: save(note, saved) === saved,
    shownAlike: shown === inEditor,
  };
}

/** Spec examples the editor can't hold exactly, and why. Every other example must pass. */
const KNOWN: Record<'keepsMeaning' | 'stable' | 'shownAlike', number[]> = {
  // "[](./target.md)": a link without text. It shows nothing either way, and the editor has no text to put a link on.
  keepsMeaning: [484],
  stable: [],
  shownAlike: [
    484,
    // "<irc://…>", "<a+b+c:d>", "<made-up-scheme://…>", "<localhost:5001/foo>": the editor shows these links without an
    // address, as the rendered note does once DOMPurify drops schemes it doesn't know. They are saved unchanged.
    596, 598, 599, 601,
  ],
};

describe('CommonMark spec examples in the note editor', () => {
  it('saving keeps the meaning, saving again changes nothing, and the editor shows what the rendered note shows', () => {
    const note = noteEditor();
    const failing: typeof KNOWN = { keepsMeaning: [], stable: [], shownAlike: [] };
    for (const example of specExamples) {
      const result = check(example.markdown, note);
      for (const key of ['keepsMeaning', 'stable', 'shownAlike'] as const) if (!result[key]) failing[key].push(example.number);
    }
    expect(failing).toEqual(KNOWN);
  });
});

describe('everyday notes in the note editor', () => {
  // What was typed, or [what was typed, what an edit saves] where the editor writes it its own way.
  const cases: (string | [string, string])[] = [
    // Stand-up notes: a quote of paragraphs that start in bold (tiptap-markdown merged them into "****Today:**").
    '> **Yesterday:** merged it.\n>\n> **Today:** review.\n>\n> **Blockers:** none',
    '> a\n>\n> *b* c',
    // Lines that are both bold stay two words (they used to become "**ab**"); a single line break reads as a space.
    ['**Owner**\n**Due**', '**Owner** **Due**'],
    ['*one*\n*two*', '*one* *two*'],
    // Bare links are saved as typed: a backslash inside one would cut the link short.
    'https://nextjs.org/_next/static/x.js',
    'see https://example.com/~user/page.',
    'https://en.wikipedia.org/wiki/Foo_(bar)',
    'https://x.dev/a*b and me@example.com',
    'Visit <https://example.com> now',
    // Code inside a link keeps the link.
    'Run [`npm install`](https://x.dev) first',
    '[**bold link**](https://x.dev)',
    // A code block holding a fence gets a longer fence.
    '````\n```\ninner\n```\n````',
    '````md\nUse:\n```js\nx()\n```\n````',
    '```ts\nconst a = 1;\n```',
    // List items that open with a block keep it inside the item.
    '- ```\n  code\n  ```',
    '- > quoted item',
    '- # heading item',
    ['- Foo\n- * * *', '- Foo\n- ___'],
    // Characters that only mean something in some places stay as typed elsewhere.
    'snake_case_name and a_b',
    'C:\\Users\\x and path/to/file.ts',
    'price is 5 * 3 = 15',
    '~/dev/aletheia and a ~ b, ~5 min',
    'Footnote[^1] and [1] and [x]',
    'a <div> tag and x < y > z, AT&T',
    'Emoji 🎉 and ‘smart’ “quotes” — dash',
    '#hashtag and +1 and -3 degrees',
    '\\# not a heading',
    '1\\. not a list',
    '**bold** *italic* ~~strike~~ `code` ***both***',
    'line one\\\nline two',
    ['line one  \nline two', 'line one\\\nline two'],
    // A line after a line break starts a line: "# b" there would be a heading.
    'a\\\n\\# b\\\n\\- c',
    // The editor can't nest a mark in itself: strikethrough inside strikethrough is one strikethrough.
    ['~~a ~~b~~ c~~', '~~a b c~~'],
    // A "~" right after strikethrough would join its "~~".
    '~~a~~ ~b and ~~a~~\\~b',
    ['&copy; and &#10;', '© and &#10;'],
    // Headings.
    '### **RX-2045**',
    '# One\n\n## Two\n\n###### Six',
    '## Ends in \\#',
    ['## Closed ##', '## Closed'],
    // Lists.
    '- a\n- b',
    '- a\n\n- b',
    '- a\n  - b\n    - c\n- d',
    ['1. first\n2. second\n\n   para in second', '1. first\n\n2. second\n\n   para in second'],
    '3. three\n4. four',
    '0. zero',
    ['1) paren\n2) list', '1. paren\n2. list'],
    ['* star\n* list', '- star\n- list'],
    '- a\n- b\n\n* c',
    '- [ ] todo\n- [x] done\n  - [ ] nested',
    '- [ ] a\n\n- [ ] b',
    ['- [ ] a\n- plain', '- \\[ ] a\n- plain'],
    // Tables.
    '| a | b |\n| --- | --- |\n| 1 | 2 |',
    ['| a | b |\n|:-|-:|\n| 1 | 2 |', '| a | b |\n| :--- | ---: |\n| 1 | 2 |'],
    '| a | b |\n| --- | --- |\n| `x\\|y` | **c** |',
    '| a |\n| --- |\n| 1 \\| 2 |',
    // Quotes, rules, images.
    ['> ## Title\n> text', '> ## Title\n>\n> text'],
    '> - one\n> - two',
    'a\n\n---\n\nb',
    '![alt](https://x.dev/a.png "t")',
    // Escapes are kept only where the character would otherwise mean something.
    '\\_a and b\\_',
    'a \\_b\\_ c',
    'x\\_ y',
    'a \\*b and \\*a\\*',
    'a\\~\\~b and ~a and a~',
    'a\\~~~s~~',
    'a\\\\#b and C:\\\\',
    ['C:\\ and C:\\\\ a', 'C:\\ and C:\\ a'],
    '\\[a\\](b) and \\[a\\]\\[b\\]',
    '\\[a\\]: b',
    'x [a]: b and a[x] b',
    'a[x]: b',
    '\\&amp; \\&#x41; \\&#169;',
    '& and \\&amp;',
    '\\<https://x.dev> and \\<a@b.co>',
    'x < y \\<https://x.dev>',
    // An autolink's address may hold any space but the plain one; an address that isn't an e-mail address is no link.
    '\\<foo:a\u00a0b>',
    '<a@b_c> and <a b@c.de>',
    'x <foo:bar and a < b \\<foo:bar>',
    '<a:b> and a | b and `a|b`',
    // At the start of a line, only what would start a block is escaped.
    '\\+ a',
    '\\-',
    '\\> a',
    '\\#',
    '1\\) a',
    '10\\. a',
    '\\===',
    '\\---',
    '\\- - -',
    '&#32;   a',
    '&#9;a',
    'x - y and a + b',
    'x- y',
    'a> b',
    'a# b',
    'a1. b',
    'x 1. y',
    'a--',
    'a -',
    'a    b',
    '**a** - b',
    'a\\\n\\\nb',
    '**a\\\nb**',
    // Headings.
    '## - a and 1. b',
    '## \\#',
    // Back-to-back lists alternate their markers; list items keep what they hold.
    ['- a\n* b\n- c', '- a\n\n* b\n\n- c'],
    ['1. a\n2) b\n3. c', '1. a\n\n2) b\n\n3. c'],
    ['9. nine\n10. ten', ' 9. nine\n10. ten'],
    '9. nine',
    ['- a\n1. b', '- a\n\n1. b'],
    ['- [ ] a\n* b', '- [ ] a\n\n* b'],
    ['-\n- a', '- \n- a'],
    '- > q\n- b',
    '- a\n  ```\n  x\n  ```\n- b',
    '- a\n\n  > q\n\n- b',
    ['- [ ] a\n  ***', '- [ ] a\n  ___'],
    '- [ ] a\n  - b\n- [ ] c',
    // Code blocks.
    ['~~~ a`b\nx\n~~~', '~~~a`b\nx\n~~~'],
    '```\n~~~~\n```',
    '```\na | b\n```',
    // Tables.
    ['| a | b | c |\n|:-|:-:|-:|\n| 1 | 2 | 3 |', '| a | b | c |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |'],
    ['| a | |\n| --- | --- |\n| | b |', '| a |  |\n| --- | --- |\n|  | b |'],
    '| ![i](x.png) | b |\n| --- | --- |\n| 1 | 2 |',
    '| a |\n| --- |\n\nb',
    '| a |\n| --- |\n\na | b',
    '| - a | # b |\n| --- | --- |\n| 1 | 2 |',
    // Links and images.
    '[a](https://x.dev "t")',
    '<mailto:a@b.co> and <a@b.co>',
    '[https://x.dev](https://x.dev "t")',
    '[**https://x.dev**](https://x.dev)',
    '[https://x.dev*a*](https://x.dev)',
    ['[a](b(c)) and [a](<b c>)', '[a](b\\(c\\)) and [a](b%20c)'],
    '[a](b "x \\"y\\"")',
    ['![a](b(c) "t \\"q\\"")', '![a](b\\(c\\) "t \\"q\\"")'],
    // A title reads escapes and entities: a backslash at its end would escape the closing quote.
    '[a](b "x\\\\") and ![a](b "y\\\\")',
    ['[a](b "\\\\* \\&copy; &copy; Q&A")', '[a](b "\\\\* \\&copy; © Q&A")'],
    ['![a [b] c](x.png) and ![# a](x.png)', '![a \\[b\\] c](x.png) and ![# a](x.png)'],
    '![a~](x.png)',
    '![a\nb](x.png)',
    ['![a ![b](c) d](e.png)', '![a b d](e.png)'],
    '[**a** b](x)',
    // Brackets around a bare link still make a reference definition; a "_" next to another one can still make emphasis.
    '\\[https://x.dev\\]: y',
    '\\_\\_init\\_\\_ and a\\_\\_b',
    // Not an e-mail address by CommonMark's rules, so not "<…>".
    '[x@a_b.com](mailto:x@a_b.com)',
    // In a table, GFM takes one backslash off "\|", also inside code.
    '| x |\n| --- |\n| `a\\\\|b` |',
    // A note shaped like the one where "### **RX-2045**" showed its hashes.
    '### Tasks\n\n### **RX-2045**\n\nSolicitors\n\n| Case | Home page |\n| --- | --- |\n| "I want to buy a house" | Works (Residential Conveyancing) |',
    // A loose item that opens with a table: the list stays loose.
    ['- | a |\n  |---|\n\n  para\n- b', '- | a |\n  | --- |\n\n  para\n\n- b'],
  ];

  it.each(cases.map((c): [string, string] => (typeof c === 'string' ? [c, c] : c)))('%j saves as %j', (typed, saved) => {
    const result = check(typed);
    expect(result).toEqual({ saved, keepsMeaning: true, stable: true, shownAlike: true });
  });
});

describe('what editing makes', () => {
  type MarkJSON = { type: string; attrs?: Record<string, unknown> };
  const text = (value: string, ...marks: MarkJSON[]): JSONContent => ({ type: 'text', text: value, ...(marks.length ? { marks } : {}) });
  const para = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content: [{ type: 'paragraph', content }] });
  const p = (value?: string): JSONContent => ({ type: 'paragraph', ...(value ? { content: [text(value)] } : {}) });
  const quote = (value: string): JSONContent => ({ type: 'blockquote', content: [p(value)] });
  const item = (...content: JSONContent[]): JSONContent => ({ type: 'listItem', content });
  const numbered = (start: number, ...content: JSONContent[]): JSONContent => ({ type: 'orderedList', attrs: { start }, content: [item(...content)] });
  const bulleted = (...content: JSONContent[]): JSONContent => ({ type: 'bulletList', content: [item(...content)] });
  const bold = { type: 'bold' };
  const italic = { type: 'italic' };
  const strike = { type: 'strike' };
  const link = (href: string) => ({ type: 'link', attrs: { href } });
  const tasks = (checked: boolean, ...content: JSONContent[]): JSONContent => ({
    type: 'doc',
    content: [{ type: 'taskList', attrs: { tight: true }, content: [{ type: 'taskItem', attrs: { checked }, content }] }],
  });

  // [the editor's content, what is saved]: formatting typed or applied in the editor, which Markdown can't always say the same way.
  const cases: [string | JSONContent, string][] = [
    // Formatting that ends in a space: the space goes outside, or "**a **" would not be bold.
    ['<p><strong>a </strong>b</p>', '**a** b'],
    ['<p><em>a </em>b</p>', '*a* b'],
    ['<p><s>a </s>b</p>', '~~a~~ b'],
    // Line breaks at the end of a paragraph mean nothing; in a table cell one is a space.
    ['<p>a<br><br></p>', 'a'],
    ['<p>a<br><br>b</p>', 'a\\\n\\\nb'],
    ['<table><tr><th><p>a<br>b</p></th></tr></table>', '| a b |\n| --- |'],
    // Formatting that overlaps closes and reopens where it must.
    [para(text('a ', bold), text('b', bold, italic), text(' c', italic)), '**a *b*** *c*'],
    [para(text('a ', strike), text('b', bold, strike), text(' c', bold)), '~~a **b**~~ **c**'],
    [para(text('a', link('x'), bold), text('b', bold)), '[**a**](x)**b**'],
    [para(text('a', bold), text('b', link('x'), bold)), '**a[b](x)**'],
    // Addresses with spaces, and links that can't be written as "<…>".
    [para(text('x', link('a b'))), '[x](a%20b)'],
    [para({ type: 'image', attrs: { src: 'a b.png', alt: 'i' } }), '![i](a%20b.png)'],
    [para(text('https://x.dev y', link('https://x.dev y'))), '[https://x.dev y](https://x.dev%20y)'],
    [para(text('a b@c.d', link('mailto:a b@c.d'))), '[a b@c.d](mailto:a%20b@c.d)'],
    // A checklist item with nothing on its first line: the box holds the line, and what follows goes below it.
    [tasks(false, p()), '- [ ]'],
    [tasks(true, p(), bulleted(p('b'))), '- [x]\n  - b'],
    [tasks(false, p(), p('b')), '- [ ]\n\n  b'],
    [tasks(false, p(), numbered(3, p('b'))), '- [ ]\n\n  3. b'],
    // Spaces at the start of a line (left after deleting the "5" of "5 * 3 = 15"): indented, the line would be a list, code or part of the list above.
    [para(text(' * 3 = 15')), '&#32;* 3 = 15'],
    [para(text('a'), { type: 'hardBreak' }, text(' * b')), 'a\\\n&#32;* b'],
    [para(text(' \tx')), '&#32;\tx'],
    [{ type: 'doc', content: [bulleted(p('a')), p('  b')] }, '- a\n\n&#32; b'],
    // A heading is one line.
    [{ type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [text('Title'), { type: 'hardBreak' }, text('sub')] }] }, '## Title sub'],
  ];

  it.each(cases)('%j saves as %j', (content, saved) => {
    const note = noteEditor();
    note.commands.setContent(content);
    expect(getMarkdown(note)).toBe(saved);
  });

  // In a tight list, an item's blocks go on the next line, unless the two would then run together (and the list turns loose).
  const items: [string, JSONContent[], string][] = [
    ['a paragraph after a heading', [p(), { type: 'heading', attrs: { level: 2 }, content: [text('a')] }, p('b')], '- ## a\n  b'],
    ['a paragraph after a code block', [p(), { type: 'codeBlock', content: [text('x')] }, p('b')], '- ```\n  x\n  ```\n  b'],
    ['a paragraph after a rule', [p('a'), { type: 'horizontalRule' }, p('b')], '- a\n  ___\n  b'],
    ['a quote after a paragraph', [p('a'), quote('q')], '- a\n  > q'],
    ['"1." after a paragraph', [p('a'), numbered(1, p('b'))], '- a\n  1. b'],
    ['a paragraph after a paragraph', [p('a'), p('b')], '- a\n\n  b'],
    ['a paragraph after a quote', [p(), quote('q'), p('b')], '- > q\n\n  b'],
    ['a quote after a quote', [p(), quote('a'), quote('b')], '- > a\n\n  > b'],
    ['"3." after a paragraph', [p('a'), numbered(3, p('b'))], '- a\n\n  3. b'],
    // An empty item under a paragraph's line would underline it as a heading ("-") or join it ("1.").
    ['an empty item after a paragraph', [p('a'), bulleted(p())], '- a\n\n  -'],
    ['an empty "1." after a paragraph', [p('a'), numbered(1, p())], '- a\n\n  1.'],
    // These items aren't empty: the box, or the list that opens the item, is on the marker's line.
    ['an empty checklist item after a paragraph', [p('a'), { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [p()] }] }], '- a\n  - [ ]'],
    ['an item opening with a list after a paragraph', [p('a'), bulleted(p(), bulleted(p('b')))], '- a\n  - - b'],
  ];

  it.each(items)('%s in a tight list item', (_name, blocks, saved) => {
    const note = noteEditor();
    note.commands.setContent({ type: 'doc', content: [{ type: 'bulletList', attrs: { tight: true }, content: [item(...blocks)] }] });
    expect(getMarkdown(note)).toBe(saved);
  });
});

describe('the note editor', () => {
  it('a link is written as "<…>" only where CommonMark reads it back as the same link', () => {
    const cases = ['[a:b](a:b)', '[x](x)', '[12ab:c](12ab:c)', '<ab1:x>', '<a.b+c@x-y.co>', '<a@b>', '<a@bc.d>', '[a@-b.co](mailto:a@-b.co)', '[a@b-.co](mailto:a@b-.co)', '[a@b..co](mailto:a@b..co)'];
    expect(cases.map((typed) => save(noteEditor(), typed))).toEqual(cases);
  });

  it('copies the selection as Markdown, rules and lists included', () => {
    const note = noteEditor();
    setMarkdown(note, '**a**\n\n---\n\n- b\n- c');
    note.commands.selectAll();
    expect(copied(note)).toBe('**a**\n\n---\n\n- b\n- c');
  });

  it('copies text from inside a code block as it is', () => {
    const note = noteEditor();
    caretAt(note, '```\nls -la\n```', 4, 7);
    expect(copied(note)).toBe('-la');
  });

  it('reads pasted text as Markdown, except a plain paste (Shift) or a paste into a code block', () => {
    const note = noteEditor();
    // What ProseMirror does with a pasted text: our parser, its opening of every edge, then our transform.
    const paste = (text: string) => {
      const opened = Slice.maxOpen(pastedText(note, text)!.content, true);
      note.view.dispatch(note.state.tr.replaceSelection(note.view.someProp('transformPasted', (f) => f(opened, note.view, true))!));
    };
    caretAt(note, 'ab', 2);
    paste('*x* and [y](https://x.dev)');
    expect(getMarkdown(note)).toBe('a*x* and [y](https://x.dev)b');
    setMarkdown(note, '');
    paste('## Plan\n\n- one\n- two');
    expect(getMarkdown(note)).toBe('## Plan\n\n- one\n- two');
    // A heading, code block or table stays whole; a pasted paragraph or list item joins the caret's.
    caretAt(note, 'Output:', 8);
    paste('```\nls -la\n```');
    expect(getMarkdown(note)).toBe('Output:\n\n```\nls -la\n```');
    caretAt(note, 'ab', 2);
    paste('| x |\n| --- |');
    expect(getMarkdown(note)).toBe('a\n\n| x |\n| --- |\n\nb');
    caretAt(note, 'ab', 2);
    paste('one\n\ntwo');
    expect(getMarkdown(note)).toBe('aone\n\ntwob');
    caretAt(note, '- a', 4);
    paste('- b\n- c');
    expect(getMarkdown(note)).toBe('- ab\n- c');
    caretAt(note, '- ab', 4);
    paste('- x\n- y');
    expect(getMarkdown(note)).toBe('- ax\n- yb');
    // Pasted HTML is left as ProseMirror makes it.
    const html = Slice.maxOpen(pastedText(note, '## h')!.content, true);
    expect(note.view.someProp('transformPasted', (f) => f(html, note.view, false))).toBe(html);
    expect(pastedText(note, '**x**', true)).toBeUndefined();
    caretAt(note, '```\ncode\n```', 2);
    expect(pastedText(note, '**x**')).toBeUndefined();
  });

  it('inserts Markdown at the caret, keeping blocks whole', () => {
    const note = noteEditor();
    caretAt(note, 'ab', 2);
    insertMarkdown(note, '*x* and `y`');
    expect(getMarkdown(note)).toBe('a*x* and `y`b');
    caretAt(note, 'Output:', 8);
    insertMarkdown(note, '## Plan\n\n- one');
    expect(getMarkdown(note)).toBe('Output:\n\n## Plan\n\n- one');
  });

  it('loading a note is not an edit', () => {
    const note = noteEditor();
    const onUpdate = vi.fn();
    note.on('update', onUpdate);
    setMarkdown(note, '# Title');
    expect(onUpdate).not.toHaveBeenCalled();
    expect(getMarkdown(note)).toBe('# Title');
  });

  it('writes each top-level block as it reads in place', () => {
    const note = noteEditor();
    setMarkdown(note, '# T\n\n- a\n\n* b\n\npara\n\n> q');
    expect(serializeBlocks(note.state.doc)).toEqual(['# T', '- a', '* b', 'para', '> q']);
  });

  it('keeps Markdown it cannot read as plain text', () => {
    // An editor without tables: a table can't be read into it.
    const editor = new Editor({ extensions: [StarterKit, MarkdownDoc] });
    errors.mockImplementation(() => {});
    setMarkdown(editor, '| a |\n| --- |\n\n| 1 |');
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockClear();
    expect(editor.state.doc.content.content.map((p) => `${p.type.name}: ${p.textContent}`)).toEqual(['paragraph: | a |', 'paragraph: | --- |', 'paragraph: | 1 |']);
    // Unless told otherwise, pasted text stays text.
    expect(pastedText(editor, '**x**')).toBeUndefined();
  });
});

describe('an item\'s line in the row editor', () => {
  // An item's text is one line of inline Markdown: block syntax is plain text there and stays as typed.
  const cases = [
    '1. Can it be done',
    '- not a list',
    '# not a heading',
    '> not a quote',
    '**bold** and *it* and `code` and ~~gone~~',
    'see [link](https://x.dev) and https://x.dev/_next/a',
    '#tag @person [1] [x]',
    '5 * 3 and a_b_c and ~/dev',
    'Run [`npm i`](https://x.dev)',
    '**Read** ![cover](https://x.dev/c.png) [link](https://x.dev)',
  ];

  it.each(cases)('%j saves as typed and shows as rendered', (typed) => {
    const line = lineEditor();
    expect(save(line, typed)).toBe(typed);
    expect(canon(line.getHTML())).toBe(canon(`<p>${inlineToHtml(typed)}</p>`));
  });

  it('keeps a multi-line paste on one line', () => {
    expect(['one\ntwo', 'one \n two', 'one\n two', 'one \ntwo'].map((text) => save(lineEditor(), text))).toEqual(['one two', 'one two', 'one two', 'one two']);
  });

  it('copies as Markdown but pastes text as it is', () => {
    const line = lineEditor();
    setMarkdown(line, '**a** b');
    line.commands.selectAll();
    expect(copied(line)).toBe('**a** b');
    expect(pastedText(line, '**x**')).toBeUndefined();
    const pasted = Slice.maxOpen(line.state.doc.content, true);
    expect(line.view.someProp('transformPasted', (f) => f(pasted, line.view, true))).toBe(pasted);
  });
});
