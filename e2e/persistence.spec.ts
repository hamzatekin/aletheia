import { expect, test } from '@playwright/test';
import { edit, gotoHome, nodeByText, outline, reloadApp, row, rowCount } from './helpers';

test('edits, structure and collapse state survive a reload', async ({ page }) => {
  await gotoHome(page);
  await edit(page, 'Plant a tree');
  await page.keyboard.type(' tomorrow');
  await page.keyboard.press('Tab');
  await row(page, 'Welcome').hover();
  await row(page, 'Welcome').getByRole('button', { name: 'Collapse', exact: true }).click();
  await expect.poll(() => rowCount(page)).toBe(13);
  await page.waitForTimeout(600); // idle-delay save
  await reloadApp(page);
  await expect.poll(() => rowCount(page)).toBe(13);
  expect(await outline(page, 'Someday')).toEqual([['Learn to juggle', ['Plant a tree tomorrow']]]);
});

test('a note typed as Markdown is saved while you type, so a reload keeps it', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('aletheia:notes', JSON.stringify({ v: 2, raw: true, collapsedByDefault: false })));
  await gotoHome(page);
  const note = async () => (await nodeByText(page, 'Plant a tree'))?.note;
  await edit(page, 'Plant a tree');
  await page.keyboard.press('Shift+Enter');
  const raw = page.locator('textarea[data-editor=note]');
  await expect(raw).toBeFocused();
  await page.keyboard.type('- in *spring*');
  await expect.poll(note).toBe('- in *spring*');
  // The save leaves the caret alone.
  await page.keyboard.type(' or fall');
  await expect(raw).toHaveValue('- in *spring* or fall');
  await expect.poll(note).toBe('- in *spring* or fall');
  await page.evaluate(() => (window as any).__aletheia.engine.flush());
  await reloadApp(page);
  expect(await note()).toBe('- in *spring* or fall');
});

for (const place of ['line', 'rendered note', 'Markdown note'] as const) {
  test(`a reload right after typing keeps it (${place})`, async ({ page }) => {
    await page.addInitScript((raw) => localStorage.setItem('aletheia:notes', JSON.stringify({ v: 2, raw, collapsedByDefault: false })), place === 'Markdown note');
    await gotoHome(page);
    await edit(page, 'Plant a tree');
    if (place !== 'line') {
      await page.keyboard.press('Shift+Enter');
      await expect(page.locator('[data-editor=note]')).toBeFocused();
    }
    await page.keyboard.type(place === 'line' ? ' soon' : 'soon');
    await reloadApp(page);
    const saved = await page.evaluate(() => {
      const n = [...(window as any).__aletheia.engine.tree.all()].find((n: any) => n.content.startsWith('Plant a tree'));
      return [n.content, n.note];
    });
    expect(saved).toEqual(place === 'line' ? ['Plant a tree soon', ''] : ['Plant a tree', 'soon']);
  });
}

test('the app opens and saves in a browser without localStorage', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get: () => null }));
  await gotoHome(page, { collapsedNotes: true });
  await edit(page, 'Plant a tree');
  await page.keyboard.type(' soon');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as any).__aletheia.engine.flush());
  await reloadApp(page);
  expect(await outline(page, 'Someday')).toEqual(['Learn to juggle', 'Plant a tree soon']);
});
