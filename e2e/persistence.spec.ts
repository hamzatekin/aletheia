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
