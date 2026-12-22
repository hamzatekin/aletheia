import { expect, test } from '@playwright/test';
import { edit, gotoHome, nodeByText } from './helpers';

for (const raw of [false, true]) {
  test(`a change from another device does not replace the note being typed (${raw ? 'Markdown' : 'rendered'} note)`, async ({ page }) => {
    await page.addInitScript((raw) => localStorage.setItem('aletheia:notes', JSON.stringify({ v: 2, raw, collapsedByDefault: false })), raw);
    // A sync server that takes everything, and hands out `incoming` once.
    let incoming: unknown[] = [];
    await page.route('**/api/sync/**', (route) => {
      const url = route.request().url();
      if (url.includes('/pull')) return route.fulfill({ json: { nodes: incoming.splice(0), cursor: 1, more: false } });
      return route.fulfill({ json: url.includes('/push') ? { seq: 1, rejected: [] } : {} });
    });
    await gotoHome(page);
    await page.evaluate(() => (window as any).__aletheia.sync.enable());

    // Another device changed this note, and another item, a moment ago.
    incoming = await page.evaluate(() => {
      const all = [...(window as any).__aletheia.engine.tree.all()];
      const t = { content: 0, note: 0, pos: 0, collapsed: 0, starred: 0, completed: 0, format: 0, deleted: 0 };
      const changed = (content: string, note: string) => ({ ...all.find((n: any) => n.content === content), note, seq: 1, t: { ...t, note: Date.now() } });
      return [changed('Plant a tree', 'from the phone'), changed('Learn to juggle', 'also from the phone')];
    });
    await edit(page, 'Plant a tree');
    await page.keyboard.press('Shift+Enter');
    const note = page.locator('[data-editor=note]');
    await expect(note).toBeFocused();
    await page.keyboard.type('in spring');
    await page.evaluate(() => (window as any).__aletheia.sync.sync());

    // The other item shows the change did arrive.
    expect((await nodeByText(page, 'Learn to juggle'))?.note).toBe('also from the phone');
    expect((await nodeByText(page, 'Plant a tree'))?.note).toBe('in spring');
    await expect(note).toBeFocused();
    await page.keyboard.type(' or fall');
    await expect.poll(async () => (await nodeByText(page, 'Plant a tree'))?.note).toBe('in spring or fall');
  });
}
