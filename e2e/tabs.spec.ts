import { expect, test, type Page } from '@playwright/test';
import { edit, gotoHome, nodeByText, outline, reloadApp, row } from './helpers';

// Two tabs share one IndexedDB but each keeps the tree in memory.
test('an edit in one tab shows in the other, and the other does not save over it', async ({ page, context }) => {
  await gotoHome(page);
  const other = await context.newPage();
  await gotoHome(other);

  await edit(page, 'Plant a tree');
  await page.keyboard.type(' tomorrow');
  await page.keyboard.press('Escape');
  await expect.poll(() => outline(other, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree tomorrow']);

  // The other tab edits a different node; the first tab's edit survives a reload.
  await edit(other, 'Learn to juggle');
  await other.keyboard.type(' well');
  await other.keyboard.press('Escape');
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle well', 'Plant a tree tomorrow']);
  await page.waitForTimeout(600);
  await reloadApp(page);
  expect(await outline(page, 'Someday')).toEqual(['Learn to juggle well', 'Plant a tree tomorrow']);
  await expect(row(other, 'Plant a tree tomorrow')).toBeVisible();
});

type Place = 'line' | 'rendered note' | 'Markdown note';

const editorOf = (page: Page, place: Place) => page.locator(place === 'line' ? '.ProseMirror' : '[data-editor=note]');

/** "Plant a tree" open for typing in its line or its note, which reads "in spring". */
async function openPlace(page: Page, place: Place): Promise<string> {
  await page.addInitScript((raw) => localStorage.setItem('aletheia:notes', JSON.stringify({ v: 2, raw, collapsedByDefault: false })), place === 'Markdown note');
  await gotoHome(page);
  const { id } = (await nodeByText(page, 'Plant a tree'))!;
  await page.evaluate((id) => (window as any).__aletheia.engine.execute({ type: 'updateNote', id, note: 'in spring' }), id);
  await edit(page, 'Plant a tree');
  if (place !== 'line') await page.evaluate((id) => (window as any).__aletheia.ui.focusNode(id, { kind: 'end' }, 'note'), id);
  await expect(editorOf(page, place)).toBeFocused();
  return id;
}

/** Type `text` (or delete with "\b"), then have another tab change the item's text, note and star before that typing is saved. */
async function typeThenOtherTab(page: Page, id: string, text: string): Promise<void> {
  await page.evaluate(
    async ({ id, text }) => {
      for (const ch of text) document.execCommand(ch === '\b' ? 'delete' : 'insertText', false, ch === '\b' ? undefined : ch);
      await new Promise((r) => setTimeout(r, 20)); // the editor reads what was typed from the page
      const { engine } = (window as any).__aletheia;
      const n = engine.tree.get(id);
      const after = { ...n, content: 'Their text', note: 'their note', starredAt: 5, updatedAt: n.updatedAt + 1 };
      new BroadcastChannel('aletheia-tabs').postMessage({ type: 'nodes', nodes: [{ id, after }], local: true });
    },
    { id, text },
  );
}

const fields = (page: Page, id: string) =>
  page.evaluate((id) => {
    const { content, note, starredAt } = (window as any).__aletheia.engine.tree.get(id);
    return { content, note, starredAt };
  }, id);

for (const place of ['line', 'rendered note', 'Markdown note'] as const) {
  test(`a change from another tab does not replace what is being typed (${place})`, async ({ page }) => {
    const id = await openPlace(page, place);
    await typeThenOtherTab(page, id, ' soon');
    // The typing is kept, and so is all the other tab changed elsewhere on the item.
    const kept = place === 'line' ? { content: 'Plant a tree soon', note: 'their note', starredAt: 5 } : { content: 'Their text', note: 'in spring soon', starredAt: 5 };
    await expect.poll(() => fields(page, id)).toEqual(kept);
    // And typing goes on where it was.
    await page.keyboard.type('er');
    await expect.poll(() => fields(page, id)).toEqual(place === 'line' ? { ...kept, content: 'Plant a tree sooner' } : { ...kept, note: 'in spring sooner' });
  });

  test(`typing that was taken back again gives way to a change from another tab (${place})`, async ({ page }) => {
    const id = await openPlace(page, place);
    await typeThenOtherTab(page, id, 'x\b');
    const editor = editorOf(page, place);
    const theirs = place === 'line' ? 'Their text' : 'their note';
    if (place === 'Markdown note') await expect(editor).toHaveValue(theirs);
    else await expect(editor).toHaveText(theirs);
    expect(await fields(page, id)).toEqual({ content: 'Their text', note: 'their note', starredAt: 5 });
  });
}

test('what a tab was typing when it closed is saved by a tab still open', async ({ page, context }) => {
  await gotoHome(page);
  const closing = await context.newPage();
  await gotoHome(closing);
  await edit(closing, 'Plant a tree');
  await closing.keyboard.type(' soon');
  await closing.goto('about:blank');
  // The open tab clears it from localStorage once it is in the database.
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aletheia:typing'))).toBeNull();
  await expect.poll(() => outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree soon']);
  await reloadApp(page);
  expect(await outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree soon']);
});
