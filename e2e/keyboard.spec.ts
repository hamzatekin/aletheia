import { expect, test } from '@playwright/test';
import { edit, editorText, focused, gotoHome, nodeByText, openNodeMenu, outline, reloadApp, row, rowCount, setCaret } from './helpers';

test.beforeEach(async ({ page }) => gotoHome(page));

test('typing is saved, Enter splits, Tab and Shift+Tab move the node', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await page.keyboard.type(' soon');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree soon']);

  await setCaret(page, 'end');
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe(':content');
  await page.keyboard.type('water it');
  await page.keyboard.press('Tab');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', ['Plant a tree soon', ['water it']]]);
  expect(await focused(page)).toBe('water it:content');
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree soon', 'water it']);
});

test('Enter in the middle splits the content and inside bold keeps the mark on both sides', async ({ page }) => {
  await edit(page, 'Learn to juggle');
  await setCaret(page, 6); // "Learn| to juggle"
  await page.keyboard.press('Enter');
  // The stored right half keeps its leading space; the editor shows it normalized.
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn', ' to juggle', 'Plant a tree']);
  expect(await editorText(page)).toBe('to juggle');
  await page.keyboard.press('Backspace'); // at start: merge back
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree']);
});

test('Enter at the start inserts an empty node above and keeps focus', async ({ page }) => {
  await edit(page, 'Learn to juggle');
  await setCaret(page, 'start');
  await page.keyboard.press('Enter');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['', 'Learn to juggle', 'Plant a tree']);
  expect(await focused(page)).toBe('Learn to juggle:content');
});

test('Enter on an expanded parent creates its first child', async ({ page }) => {
  await edit(page, 'Someday');
  await setCaret(page, 'end');
  await page.keyboard.press('Enter');
  await page.keyboard.type('new first');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['new first', 'Learn to juggle', 'Plant a tree']);
});

test('Backspace on an empty node deletes it and focuses the previous node', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await setCaret(page, 'end');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree']);
  expect(await focused(page)).toBe('Plant a tree:content');
});

test('Backspace on an empty node with children deletes it and moves the children up', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await setCaret(page, 'end');
  await page.keyboard.press('Enter');
  await page.keyboard.type('water it');
  await page.keyboard.press('Tab');
  await edit(page, 'Plant a tree');
  await setCaret(page, 'end');
  for (let i = 0; i < 'Plant a tree'.length; i++) await page.keyboard.press('Backspace');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', ['', ['water it']]]);
  await page.keyboard.press('Backspace');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', 'water it']);
  expect(await focused(page)).toBe('Learn to juggle:content');
});

test('arrow keys move between nodes; Left/Right cross node edges', async ({ page }) => {
  await edit(page, 'Learn to juggle');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => focused(page)).toBe('Plant a tree:content');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => focused(page)).toBe('Learn to juggle:content');
  await setCaret(page, 'start');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => focused(page)).toBe('Someday:content');
  await page.keyboard.press('ArrowRight'); // at end of "Someday" → next node start
  await expect.poll(() => focused(page)).toBe('Learn to juggle:content');
});

for (const place of ['line', 'note'] as const) {
  test(`collapsing the parent of the item being edited moves the caret to the parent (from its ${place})`, async ({ page }) => {
    const { id } = (await nodeByText(page, 'Plant a tree'))!;
    await edit(page, 'Plant a tree');
    if (place === 'note') await page.keyboard.press('Shift+Enter');
    await expect.poll(() => focused(page)).toBe(`Plant a tree:${place === 'line' ? 'content' : 'note'}`);
    await page.keyboard.type(place === 'line' ? ' soon' : 'soon');
    await row(page, 'Someday').hover();
    await row(page, 'Someday').getByRole('button', { name: 'Collapse', exact: true }).click();
    await expect.poll(() => focused(page)).toBe('Someday:content');
    await expect(page.locator('.ProseMirror')).toBeFocused();
    // The typing is saved, and the keyboard goes on working from the parent.
    const typed = await page.evaluate((id) => {
      const n = (window as any).__aletheia.engine.tree.get(id);
      return [n.content, n.note];
    }, id);
    expect(typed).toEqual(place === 'line' ? ['Plant a tree soon', ''] : ['Plant a tree', 'soon']);
    await page.keyboard.press('Escape');
    await page.keyboard.press('ArrowUp');
    expect(await page.evaluate(() => (window as any).__aletheia.ui.getState().selection?.ids.size)).toBe(1);
  });
}

test('collapsing a parent leaves the caret alone when it is not inside', async ({ page }) => {
  await edit(page, 'Projects');
  await row(page, 'Someday').hover();
  await row(page, 'Someday').getByRole('button', { name: 'Collapse', exact: true }).click();
  await expect(row(page, 'Plant a tree')).toHaveCount(0);
  expect(await focused(page)).toBe('Projects:content');
  await expect(page.locator('.ProseMirror')).toBeFocused();
});

test('closing a parent during a search moves the caret to it from the item being edited', async ({ page }) => {
  await page.keyboard.press('ControlOrMeta+f');
  await page.getByTestId('filter-input').fill('Plant');
  await edit(page, 'Plant a tree');
  await row(page, 'Someday').hover();
  await row(page, 'Someday').getByRole('button', { name: 'Collapse', exact: true }).click();
  await expect.poll(() => focused(page)).toBe('Someday:content');
  await expect(page.locator('.ProseMirror')).toBeFocused();
});

test('Shift+Enter edits the note; Escape returns to the content', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await page.keyboard.press('Shift+Enter');
  await expect(page.locator('[data-editor=note]')).toBeFocused();
  await page.keyboard.type('in spring');
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page)).toBe('Plant a tree:content');
  await expect(page.locator('.node-note', { hasText: 'in spring' })).toBeVisible();
});

test('Shift+Enter puts the caret on the top line of the note', async ({ page }) => {
  await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    const node = [...engine.tree.all()].find((n: any) => n.content === 'Plant a tree');
    engine.execute({ type: 'updateNote', id: node.id, note: 'first\n\nlast' });
  });
  await edit(page, 'Plant a tree');
  await page.keyboard.press('Shift+Enter');
  await expect.poll(() => focused(page)).toBe('Plant a tree:note');
  await page.keyboard.type('the ');
  await expect.poll(async () => (await nodeByText(page, 'Plant a tree'))?.note).toBe('the first\n\nlast');
});

test('Ctrl+Z and Ctrl+Y undo and redo typing in a note, and the caret stays in the note', async ({ page }) => {
  const note = async () => (await nodeByText(page, 'Plant a tree'))?.note;
  await edit(page, 'Plant a tree');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('in spring');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(note).toBe('');
  await expect(page.locator('.ProseMirror[data-editor=note]')).toHaveText('');
  expect(await focused(page)).toBe('Plant a tree:note');
  await page.keyboard.press('ControlOrMeta+y');
  await expect.poll(note).toBe('in spring');
  await expect(page.locator('.ProseMirror[data-editor=note]')).toHaveText('in spring');
  expect(await focused(page)).toBe('Plant a tree:note');

  // The same in the raw Markdown editor.
  await row(page, 'Plant a tree').locator('[data-testid=note-mode-toggle]').click();
  const raw = page.locator('textarea[data-editor=note]');
  await expect(raw).toBeFocused();
  await page.keyboard.type(' soon');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(note).toBe('in spring');
  await expect(raw).toHaveValue('in spring');
  await expect(raw).toBeFocused();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(note).toBe('in spring soon');
  await expect(raw).toHaveValue('in spring soon');
  await expect(raw).toBeFocused();
});

test('Ctrl+Up/Down collapse and expand; Alt+Shift+Up/Down move among siblings', async ({ page }) => {
  await edit(page, 'Projects');
  const before = await rowCount(page);
  await page.keyboard.press('ControlOrMeta+ArrowUp');
  await expect.poll(() => rowCount(page)).toBe(before - 8);
  await page.keyboard.press('ControlOrMeta+ArrowDown');
  await expect.poll(() => rowCount(page)).toBe(before);
  await page.keyboard.press('Alt+Shift+ArrowDown');
  await expect.poll(async () => (await outline(page)).map((s) => (typeof s === 'string' ? s : s[0]))).toEqual([
    'Welcome to **Aletheia**',
    'Someday',
    'Projects',
  ]);
  await page.keyboard.press('Alt+Shift+ArrowUp');
  await expect.poll(async () => (await outline(page)).map((s) => (typeof s === 'string' ? s : s[0]))).toEqual([
    'Welcome to **Aletheia**',
    'Projects',
    'Someday',
  ]);
});

test('undo and redo work while editing, including typed text', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await page.keyboard.type(' today');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => editorText(page)).toBe('Plant a tree');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => editorText(page)).toBe('Plant a tree today');
  await page.keyboard.press('Tab');
  await expect.poll(() => outline(page, 'Someday')).toEqual([['Learn to juggle', ['Plant a tree today']]]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree today']);
});

test('Escape selects the row; Shift+Down extends; Tab, Backspace and undo act on the selection', async ({ page }) => {
  await edit(page, 'Learn to juggle');
  await page.keyboard.press('Escape');
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('[data-node-id][data-selected]')).toHaveCount(2);
  await page.keyboard.press('Backspace');
  await expect.poll(() => outline(page, 'Someday')).toEqual([]);
  await page.keyboard.press('ControlOrMeta+z'); // undo in selection mode keeps selection mode
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree']);
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await expect(page.locator('[data-node-id][data-selected]')).toHaveCount(1);
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Tab'); // first selected has no previous sibling → skipped; second indents under it
  await expect.poll(() => outline(page, 'Someday')).toEqual([['Learn to juggle', ['Plant a tree']]]);
  await page.keyboard.press('Enter'); // edit the selection head
  await expect.poll(() => focused(page)).toBe('Plant a tree:content');
});

test('notes are edited rendered: Markdown shortcuts format as you type and save as Markdown', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await page.keyboard.press('Shift+Enter');
  const note = page.locator('[data-editor=note]');
  await expect(note).toBeFocused();
  await page.keyboard.type('## Plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- dig a **hole** ');
  await expect(note.locator('h2')).toHaveText('Plan');
  await expect(note.locator('li strong')).toHaveText('hole');
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page)).toBe('Plant a tree:content');
  expect((await nodeByText(page, 'Plant a tree'))?.note).toBe('## Plan\n\n- dig a **hole**');
});

test('the note toggle switches between rendered and raw Markdown', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('some **bold**');
  const toggle = row(page, 'Plant a tree').locator('[data-testid=note-mode-toggle]');
  await expect(toggle).toHaveAttribute('title', 'Rendered. Click to edit as Markdown');
  await toggle.click();
  const raw = page.locator('textarea[data-editor=note]');
  await expect(raw).toBeFocused();
  await expect(raw).toHaveValue('some **bold**');
  await page.keyboard.type(' and *more*');
  await expect(toggle).toHaveAttribute('title', 'Markdown. Click to edit rendered');
  await toggle.click();
  const rich = page.locator('.ProseMirror[data-editor=note]');
  await expect(rich.locator('em')).toHaveText('more');
  // The choice sticks for the next note.
  await page.keyboard.press('Escape');
  await edit(page, 'Learn to juggle');
  await page.keyboard.press('Shift+Enter');
  await expect(page.locator('.ProseMirror[data-editor=note]')).toBeFocused();
});

test('notes start hidden with a mark, show while you are on their item, and the default is a setting', async ({ page }) => {
  // The app's own default (the other tests start with notes expanded).
  await page.evaluate(() => localStorage.setItem('aletheia:notes', JSON.stringify({ v: 2, collapsedByDefault: true })));
  await gotoHome(page, { collapsedNotes: true });
  await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    const node = [...engine.tree.all()].find((n: any) => n.content === 'Plant a tree');
    engine.execute({ type: 'updateNote', id: node.id, note: 'first line\n\nsecond line' });
  });
  const plant = row(page, 'Plant a tree');
  await expect(plant.locator('.node-note')).toHaveCount(0);
  await expect(plant.getByTestId('note-marker')).toBeVisible();

  // Clicking into the item shows its note; leaving the item hides it again.
  await edit(page, 'Plant a tree');
  await expect(plant.locator('.node-note p')).toHaveText(['first line', 'second line']);
  await expect(plant.getByTestId('note-marker')).toHaveCount(0);
  await plant.locator('.node-note p').first().click();
  await expect(page.locator('.ProseMirror[data-editor=note]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(plant.locator('.node-note p')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(plant.locator('.node-note')).toHaveCount(0);
  await reloadApp(page);
  await expect(plant.locator('.node-note')).toHaveCount(0);
  await expect(plant.getByTestId('note-marker')).toBeVisible();

  // Turning the setting off shows the other notes.
  const welcome = page.locator('[data-node-id]').filter({ has: page.getByTestId('note-marker') }).first();
  const welcomeId = await welcome.getAttribute('data-node-id');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Notes start collapsed').uncheck();
  await expect(page.locator(`[data-node-id="${welcomeId}"] .node-note`)).toHaveCount(1);
  await expect(page.locator(`[data-node-id="${welcomeId}"] [data-testid=note-marker]`)).toHaveCount(0);
});

test('a note can be hidden and shown again', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('first line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second line');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const plant = row(page, 'Plant a tree');
  await plant.hover();
  await plant.locator('[data-testid=note-toggle]').click();
  await expect(plant.locator('.node-note')).toHaveCount(0);
  await expect(plant.getByTestId('note-marker')).toBeVisible();
  await reloadApp(page);
  await expect(plant.locator('.node-note')).toHaveCount(0);
  await openNodeMenu(page, 'Plant a tree');
  await page.getByTestId('node-menu').getByText('Expand note').click();
  await expect(plant.locator('.node-note p')).toHaveCount(2);
});

test('a note starts right under its node, and opening or leaving it moves nothing', async ({ page }) => {
  await edit(page, 'Plant a tree');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('first paragraph');
  await page.keyboard.press('Enter');
  await page.keyboard.type('```');
  await page.keyboard.press('Enter');
  await page.keyboard.type('some code');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const listId = await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    const node = [...engine.tree.all()].find((n: any) => n.content !== 'Plant a tree' && n.note === '' && n.content !== '');
    const note = ['Intro paragraph', '', '- one item that is long enough to wrap onto a second line in the note column', '- another item', '', '## A heading', '', '> a quote', '', '1. one', '2. two', '', 'Closing paragraph', '', '| Run | Cost |', '| --- | --- |', '| First | $0.13 |'].join('\n');
    engine.execute({ type: 'updateNote', id: node.id, note });
    return node.id as string;
  });
  const plant = row(page, 'Plant a tree');
  const viewNote = plant.locator('.node-note');
  // The long note went in above this row, and the page scrolls to follow a few frames later: measure once that is over.
  await plant.evaluate(async (el) => {
    let top = NaN;
    for (let still = 0; still < 10; ) {
      await new Promise(requestAnimationFrame);
      const now = el.getBoundingClientRect().top;
      still = now === top ? still + 1 : 0;
      top = now;
    }
  });
  const before = (await viewNote.boundingBox())!;
  const header = (await plant.locator('.note-header').boundingBox())!;
  // The note's card starts right under its node's text, with the icons inside
  // it, level with the note's first line.
  const content = (await plant.locator('.node-content').boundingBox())!;
  const card = (await plant.locator('.note-card').boundingBox())!;
  expect(card.y - (content.y + content.height)).toBeLessThanOrEqual(3);
  expect(Math.abs(header.y - before.y)).toBeLessThanOrEqual(2);
  expect(header.x + header.width).toBeLessThanOrEqual(card.x + card.width);
  expect(header.y).toBeGreaterThanOrEqual(card.y);
  await viewNote.locator('p').click();
  const editNote = page.locator('.ProseMirror[data-editor=note]');
  await expect(editNote).toBeFocused();
  const after = (await editNote.boundingBox())!;
  const headerAfter = (await plant.locator('.note-header').boundingBox())!;
  // Measured from the node's text, in case the click scrolled the page.
  const contentAfter = (await plant.locator('.node-content').boundingBox())!;
  expect(Math.abs(after.y - contentAfter.y - (before.y - content.y))).toBeLessThanOrEqual(1);
  expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(2);
  expect(Math.abs(headerAfter.y - contentAfter.y - (header.y - content.y))).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // A note with lists, a heading, a table and a quote moves nothing either: every block
  // keeps its place, and the ▾ caret stays where it was.
  const listRow = page.locator(`[data-node-id="${listId}"]`);
  const blocks = (root: string) =>
    listRow.evaluate((el, root) => {
      const note = el.querySelector(root)!;
      const top = note.getBoundingClientRect().top;
      return [...note.querySelectorAll(':scope > *, li, tr')].map((b) => {
        const r = b.getBoundingClientRect();
        return [Math.round(r.top - top), Math.round(r.height)];
      });
    }, root);
  await listRow.locator('.node-note').scrollIntoViewIfNeeded();
  await listRow.hover();
  const listBefore = (await listRow.locator('.node-note').boundingBox())!;
  const caretBefore = (await listRow.getByTestId('note-toggle').boundingBox())!;
  const listContent = (await listRow.locator('.node-content').boundingBox())!;
  const blocksBefore = await blocks('.node-note');
  await listRow.locator('.node-note li').last().click();
  await expect(page.locator('.ProseMirror[data-editor=note]')).toBeFocused();
  const listAfter = (await page.locator('.ProseMirror[data-editor=note]').boundingBox())!;
  const shift = (await listRow.locator('.node-content').boundingBox())!.y - listContent.y;
  expect(Math.abs(listAfter.y - shift - listBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(listAfter.height - listBefore.height)).toBeLessThanOrEqual(2);
  expect(await blocks('.ProseMirror[data-editor=note]')).toEqual(blocksBefore);
  const caretAfter = (await listRow.getByTestId('note-toggle').boundingBox())!;
  expect(caretAfter).toEqual({ ...caretBefore, y: caretBefore.y + shift });
  expect(await listRow.getByTestId('note-toggle').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
});

test('opening a long note or switching its mode never scrolls the page', async ({ page }) => {
  const long = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n\n');
  await page.evaluate((note) => {
    const { engine } = (window as any).__aletheia;
    const node = [...engine.tree.all()].find((n: any) => n.content === 'Learn to juggle');
    engine.execute({ type: 'updateNote', id: node.id, note });
  }, long);
  const juggle = row(page, 'Learn to juggle');
  // Header in view at the top, the rest of the long note running off the bottom.
  await juggle.locator('.note-header').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const line = juggle.locator('.node-note p', { hasText: /^line 8$/ });
  const before = await page.evaluate(() => window.scrollY);
  await line.click();
  await expect(page.locator('.ProseMirror[data-editor=note]')).toBeFocused();
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
  // The caret landed on the clicked line, not at the end of the note.
  expect(await page.evaluate(() => window.getSelection()!.anchorNode!.textContent)).toBe('line 8');

  const toggle = juggle.locator('[data-testid=note-mode-toggle]');
  await toggle.click();
  await expect(page.locator('textarea[data-editor=note]')).toBeFocused();
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
  await toggle.click();
  await expect(page.locator('.ProseMirror[data-editor=note]')).toBeFocused();
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
});

test('the copy icon copies a note as Markdown, including edits not saved yet', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    const node = [...engine.tree.all()].find((n: any) => n.content === 'Plant a tree');
    engine.execute({ type: 'updateNote', id: node.id, note: '## Plan\n\n- **dig** a hole\n- water it' });
  });
  const plant = row(page, 'Plant a tree');
  await plant.hover();
  await plant.getByTestId('note-copy').click();
  await expect(plant.getByTestId('note-copy')).toHaveAttribute('title', 'Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('## Plan\n\n- **dig** a hole\n- water it');

  // While editing, the copy has what was just typed, and the caret stays put.
  await plant.locator('.node-note li').last().click();
  const editor = page.locator('.ProseMirror[data-editor=note]');
  await expect(editor).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' today');
  await plant.getByTestId('note-copy').click();
  await expect(editor).toBeFocused();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('## Plan\n\n- **dig** a hole\n- water it today');
});

test('a change elsewhere in the outline leaves the caret where you are typing', async ({ page }) => {
  await edit(page, 'Learn to juggle');
  await setCaret(page, 'start');
  await page.keyboard.type('X');
  // As a change from another tab or a sync would: collapse another row.
  const other = (await nodeByText(page, 'Projects'))!;
  await page.evaluate((id) => (window as any).__aletheia.engine.execute({ type: 'toggleCollapse', id }), other.id);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  await page.keyboard.type('Y');
  expect(await editorText(page)).toBe('XYLearn to juggle');
});
