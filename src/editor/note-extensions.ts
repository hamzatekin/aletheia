import { Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { InlineCode, InlineImage, MarkdownDoc } from './markdown-doc';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { noteTableExtensions } from './note-table';

/** Lists remember whether they were tight (no blank lines between items), so they are saved the way they were written. */
const ListTightness = Extension.create({
  name: 'listTightness',
  addGlobalAttributes: () => [
    {
      types: ['bulletList', 'orderedList', 'taskList'],
      attributes: {
        tight: {
          default: true,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-tight') === 'true' || !element.querySelector('p'),
          renderHTML: (attributes: { tight?: boolean }) => (attributes.tight ? { 'data-tight': 'true' } : {}),
        },
      },
    },
  ],
});

/**
 * What a note's editor can hold: everything a rendered note shows, and
 * nothing Markdown can't write (no underline).
 */
export const noteExtensions = [
  StarterKit.configure({
    undoRedo: false,
    // No forced empty paragraph after a closing code block: the editor must
    // lay out exactly like the rendered note so nothing moves on click.
    trailingNode: false,
    dropcursor: false,
    // The gap cursor stays on: it lets the caret sit before or after a table with nothing beside it.
    heading: { levels: [1, 2, 3, 4, 5, 6] },
    link: { openOnClick: false, autolink: false, linkOnPaste: true },
    underline: false,
    code: false,
  }),
  InlineCode,
  InlineImage,
  ListTightness,
  MarkdownDoc.configure({ kind: 'note', pasteMarkdown: true }),
  ...noteTableExtensions,
  // Checklists, as on GitHub: "[ ] " or "[] " at the start of a line (or of a bulleted item) makes a checkbox,
  // "[x] " a ticked one, Enter adds the next unticked item, Tab nests it. Saved as "- [ ] ".
  TaskList,
  // data-type: the item's own view leaves it out, and the shared styles need it.
  TaskItem.configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } }),
];
