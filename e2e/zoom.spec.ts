import { expect, test, type Page } from '@playwright/test';
import { edit, editorText, expectPageNoteStill, focused, gotoHome, nodeByText, openNodeMenu, outline, row, rowCount, setCaret } from './helpers';

test.beforeEach(async ({ page }) => gotoHome(page));

/** The zoom title, whether static or being edited. */
const title = (page: Page) => page.locator('header[data-title]');

test('bullet zooms in, breadcrumbs and back zoom out, title is editable', async ({ page }) => {
  await row(page, 'Write the outliner').getByRole('link', { name: 'Zoom in' }).click();
  await expect(page).toHaveURL(/\/n\//);
  await expect(title(page)).toHaveText('Write the outliner');
  await expect(page).toHaveTitle('Write the outliner');
  await expect.poll(() => rowCount(page)).toBe(4);
  await expect(page.locator('nav[aria-label=Breadcrumbs]')).toContainText('Home');
  await expect(page.locator('nav[aria-label=Breadcrumbs]')).toContainText('Projects');

  await title(page).click();
  await page.keyboard.type('!');
  await expect.poll(() => outline(page, 'Projects')).toContainEqual(['Write the outliner!', expect.anything()]);

  await page.locator('nav[aria-label=Breadcrumbs] a', { hasText: 'Projects' }).click();
  await expect(title(page)).toHaveText('Projects');
  await page.goBack();
  await expect(title(page)).toHaveText('Write the outliner!');
  await page.locator('nav[aria-label=Breadcrumbs] a', { hasText: 'Home' }).click();
  await expect(page).toHaveURL('/');
});

test('the back arrow goes up one level, and the crumbs sit in the top bar', async ({ page }) => {
  await row(page, 'Write the outliner').getByRole('link', { name: 'Zoom in' }).click();
  await expect(title(page)).toHaveText('Write the outliner');
  const textX = (selector: string) =>
    page.locator(selector).first().evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getBoundingClientRect().x;
    });
  // The crumbs sit up in the top bar, like WorkFlowy's, so nothing is above the title on the page.
  const bar = (await page.getByTestId('top-bar').boundingBox())!;
  const crumbs = (await page.locator('nav[aria-label=Breadcrumbs]').boundingBox())!;
  expect(crumbs.y + crumbs.height).toBeLessThanOrEqual(bar.y + bar.height);
  expect(await textX('nav[aria-label=Breadcrumbs] a')).toBeLessThan(await textX('header[data-title] h1'));

  const back = page.getByTestId('zoom-out');
  await expect(back).toBeVisible();
  await expect(back).toHaveAttribute('aria-label', 'Back to Projects');
  await back.click();
  await expect(title(page)).toHaveText('Projects');
  await expect(back).toHaveAttribute('aria-label', 'Back to Home');
  await back.click();
  await expect(page).toHaveURL('/');
  await expect(back).toHaveCount(0);
});

test('Home and zoomed pages put the title and list in the same place, with the star in the bullets\' column', async ({ page }) => {
  const box = (selector: string) => page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
  const centerX = (r: DOMRect) => Math.round(r.x + r.width / 2);

  await expect(page.getByTestId('home-title')).toHaveText('Home');
  const homeTitle = await box('[data-testid=home-title] h1');
  const homeList = await box('[data-testid=outline]');
  const homeBullet = await box('[data-testid=outline] .bullet-dot');

  await row(page, 'Projects').getByRole('link', { name: 'Zoom in' }).click();
  await expect(title(page)).toHaveText('Projects');
  // Clicks wait for the zoom animation to end (it covers the page while it runs).
  await expect(page.locator('html')).not.toHaveAttribute('data-zoom');
  await page.getByTestId('page-star').click();
  const zoomTitle = await box('header[data-title] h1');
  expect(Math.round(zoomTitle.top)).toBe(Math.round(homeTitle.top));
  expect(Math.round(zoomTitle.x)).toBe(Math.round(homeTitle.x));
  expect(Math.round((await box('[data-testid=outline]')).top)).toBe(Math.round(homeList.top));

  const bullet = centerX(await box('[data-testid=outline] .bullet-dot'));
  expect(bullet).toBe(centerX(homeBullet));
  expect(Math.abs(centerX(await box('[data-testid=page-star] svg')) - bullet)).toBeLessThanOrEqual(1);
});

test('zooming in starts the new page at its top', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 400 });
  await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    for (let i = 1; i <= 30; i++) engine.execute({ type: 'createNode', id: `filler-${i}`, parentId: null, at: 'last', content: `Filler ${i}` });
  });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await row(page, 'Filler 30').getByRole('link', { name: 'Zoom in' }).click();
  await expect(title(page)).toHaveText('Filler 30');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test('a zoomed page with a long note and many items shows rows all down the screen as you scroll', async ({ page }) => {
  await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    const note = Array.from({ length: 60 }, (_, i) => `- note line ${i}`).join('\n');
    engine.execute({ type: 'createNode', id: 'long', parentId: null, at: 'first', content: 'Long page', note });
    for (let i = 0; i < 300; i++) engine.execute({ type: 'createNode', id: `long-${i}`, parentId: 'long', at: 'last', content: `Item ${i}` });
  });
  await row(page, 'Long page').getByRole('link', { name: 'Zoom in' }).click();
  await expect(page).toHaveURL(/\/n\/long$/);
  // The list now starts far lower than on Home (under the 60-line note): the rows shown must follow that.
  const blankBands = async () => {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return page.evaluate(() => {
      const rows = [...document.querySelector('[data-testid=outline]')!.children].map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
      const bands: [number, number][] = [];
      let y = 64; // below the top bar
      for (const r of rows) {
        if (r.bottom <= y) continue;
        if (r.top > y + 1 && y < innerHeight) bands.push([Math.round(y), Math.round(Math.min(r.top, innerHeight))]);
        y = Math.max(y, r.bottom);
      }
      if (y < innerHeight) bands.push([Math.round(y), innerHeight]);
      return bands;
    });
  };
  for (const scrollY of [2500, 4000, 6000]) {
    await page.evaluate((y) => window.scrollTo(0, y), scrollY);
    await expect.poll(blankBands).toEqual([]);
  }
});

test('Ctrl+. zooms into the focused node and Ctrl+, zooms out', async ({ page }) => {
  await edit(page, 'Reading list');
  await page.keyboard.press('ControlOrMeta+.');
  await expect(title(page)).toHaveText('Reading list');
  expect(await focused(page)).toBe('Reading list:content');
  await page.keyboard.press('ControlOrMeta+,');
  await expect(title(page)).toHaveText('Projects');
  await page.keyboard.press('ControlOrMeta+,');
  await expect(page).toHaveURL('/');
});

test('an empty zoomed page offers to create the first node; unknown ids show not found', async ({ page }) => {
  await row(page, 'Plant a tree').getByRole('link', { name: 'Zoom in' }).click();
  // The page has a title, so the line under it to click is there without the hint's words.
  await expect(page.getByTestId('empty-outline')).toHaveText('');
  await page.locator('[data-testid=empty-outline]').click();
  await page.keyboard.type('a child');
  await expect.poll(() => outline(page, 'Plant a tree')).toEqual(['a child']);
  await page.goto('/n/nope');
  await expect(page.locator('main')).toContainText('This node does not exist');
});

test('the "start writing" hint shows only on a page with no title and no note', async ({ page }) => {
  const id = await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    const id = crypto.randomUUID();
    engine.execute({ type: 'createNode', id, parentId: null, at: 'last' });
    history.pushState({}, '', `/n/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
    return id as string;
  });
  const hint = page.getByTestId('empty-outline');
  await expect(hint).toHaveText('Click here or press Enter to start writing.');
  await page.evaluate((id) => (window as any).__aletheia.engine.execute({ type: 'updateNote', id, note: 'just a note' }), id);
  await expect(hint).toHaveText('');
  await page.evaluate((id) => (window as any).__aletheia.engine.execute({ type: 'updateNote', id, note: '' }), id);
  await expect(hint).toHaveText('Click here or press Enter to start writing.');
  await page.evaluate((id) => (window as any).__aletheia.engine.execute({ type: 'updateContent', id, content: 'Named' }), id);
  await expect(hint).toHaveText('');
});

test('the top-bar button and Ctrl+Shift+. collapse and expand everything on the page', async ({ page }) => {
  const toggle = page.getByTestId('toggle-all');
  await expect(toggle).toHaveAttribute('aria-label', 'Collapse all');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-label', 'Expand all');
  await expect(page.locator('[data-node-id]', { hasText: 'Write the outliner' })).toHaveCount(0);
  await toggle.click();
  await expect(page.locator('[data-node-id]', { hasText: 'Drag and drop' })).toHaveCount(1);

  // Collapsing a nested node first still expands everything below it again.
  await page.keyboard.press('ControlOrMeta+Shift+Period');
  await expect(toggle).toHaveAttribute('aria-label', 'Expand all');
  await page.keyboard.press('ControlOrMeta+Shift+Period');
  await expect(page.locator('[data-node-id]', { hasText: 'Drag and drop' })).toHaveCount(1);
});

test('the node menu collapses and expands everything inside one node', async ({ page }) => {
  await openNodeMenu(page, 'Projects');
  await page.getByTestId('node-menu-collapse-all').click();
  await expect(page.locator('[data-node-id]', { hasText: 'Write the outliner' })).toHaveCount(0);
  // Other top-level nodes stay open.
  await expect(page.locator('[data-node-id]', { hasText: 'Learn to juggle' })).toHaveCount(1);
  await openNodeMenu(page, 'Projects');
  await page.getByTestId('node-menu-expand-all').click();
  await expect(page.locator('[data-node-id]', { hasText: 'Drag and drop' })).toHaveCount(1);
});

test("clicking into a zoomed page's note moves nothing", async ({ page }) => {
  await expectPageNoteStill(page, (li) => li.click());
});

test("clicking high up in a page's long note puts the caret there and doesn't scroll to the note's end", async ({ page }) => {
  await page.evaluate(() => {
    const { engine } = (window as any).__aletheia;
    const note = Array.from({ length: 60 }, (_, i) => `- note line ${i}`).join('\n');
    engine.execute({ type: 'createNode', id: 'long', parentId: null, at: 'first', content: 'Long page', note });
  });
  await row(page, 'Long page').getByRole('link', { name: 'Zoom in' }).click();
  await expect(title(page).locator('.page-title')).toHaveText('Long page');
  // Until the zoom animation ends it takes the clicks, and Playwright would scroll to find the line.
  await expect(page.locator('html')).not.toHaveAttribute('data-zoom');
  // The note runs well past the bottom of the window; its end is out of sight.
  await title(page).locator('.prose-note li', { hasText: /^note line 3$/ }).click();
  await expect(page.locator('.ProseMirror[data-editor=note]')).toBeFocused();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await page.evaluate(() => [scrollY, document.getSelection()?.anchorNode?.textContent])).toEqual([0, 'note line 3']);
});

test('zooming in and out animates, and not when the system asks for reduced motion', async ({ page }) => {
  // Each zoom marks the page with its direction while the view transition runs.
  const directions = () => page.evaluate(() => (window as any).__zooms as string[]);
  await page.evaluate(() => {
    (window as any).__zooms = [];
    new MutationObserver(() => {
      const z = document.documentElement.dataset.zoom;
      if (z) (window as any).__zooms.push(z);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-zoom'] });
  });
  await row(page, 'Projects').getByRole('link', { name: 'Zoom in' }).click();
  await expect(title(page)).toHaveText('Projects');
  await expect(page.locator('html')).not.toHaveAttribute('data-zoom');
  await page.getByTestId('zoom-out').click();
  await expect(page).toHaveURL('/');
  await expect.poll(directions).toEqual(['in', 'out']);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await row(page, 'Projects').getByRole('link', { name: 'Zoom in' }).click();
  await expect(title(page)).toHaveText('Projects');
  expect(await directions()).toEqual(['in', 'out']);
});

test('a pause long enough to save the title leaves the caret where you are typing', async ({ page }) => {
  await row(page, 'Write the outliner').getByRole('link', { name: 'Zoom in' }).click();
  await title(page).click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  // Away from where the click put it (the end), as the arrow keys would.
  await setCaret(page, 'start');
  await page.keyboard.type('X');
  await expect.poll(async () => (await nodeByText(page, 'XWrite the outliner')) !== undefined).toBe(true);
  await page.keyboard.type('Y');
  expect(await editorText(page)).toBe('XYWrite the outliner');
});
