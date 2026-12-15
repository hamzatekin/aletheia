import { Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { InlineCode, InlineImage, MarkdownDoc } from './markdown-doc';

/** Content is one paragraph of inline Markdown; no block structure. */
const SingleLineDocument = Node.create({ name: 'doc', topNode: true, content: 'paragraph' });

/** What an item's line can hold: one paragraph of inline Markdown. */
export const lineExtensions = [
  SingleLineDocument,
  StarterKit.configure({
    document: false,
    heading: false,
    bulletList: false,
    orderedList: false,
    listItem: false,
    listKeymap: false,
    blockquote: false,
    codeBlock: false,
    horizontalRule: false,
    hardBreak: false,
    undoRedo: false,
    dropcursor: false,
    gapcursor: false,
    trailingNode: false,
    underline: false,
    code: false,
    link: { openOnClick: false, autolink: false, linkOnPaste: true, markdownLinks: true },
  }),
  InlineCode,
  // Items show images too ("![alt](src)" in an item's text).
  InlineImage,
  // Pasting is the outline's (one item per line), not the editor's.
  MarkdownDoc.configure({ kind: 'line', pasteMarkdown: false }),
];
